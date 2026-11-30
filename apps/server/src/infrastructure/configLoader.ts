// YAML files are the source of truth. A broken file never stops the dashboard:
// it is skipped and reported as an issue the UI shows.
//
// Layout of the data directory:
//   config/settings.yaml
//   config/workspaces/*.yaml
//   config/apps/<id>/app.yaml       one folder per application
//   config/apps/<id>/.env           its own secrets, referenced as ${NAME}
//   config/apps/<id>/adapter.yaml   optional adapter for this app only
//   config/adapters/*.yaml          adapters shared by several apps
//   themes/*.yaml
import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import type { ZodError, ZodTypeAny, z } from 'zod';
import { AdapterManifest, type ConfigIssue, Integration, IntegrationsFile, Settings, type Theme, ThemeFile, Workspace } from '@homelab/contracts';

export interface ConfigDirs {
  dataDir: string;
  presetsDir: string;
}

export interface LoadedConfig {
  settings: Settings;
  integrations: Record<string, Integration>;
  workspaces: Workspace[];
  themes: Theme[];
  /** Presets and shared adapters, by adapter id. */
  manifests: Map<string, AdapterManifest>;
  /** Adapters that belong to one app folder, by app id. */
  localManifests: Map<string, AdapterManifest>;
  /** ${NAME} references of every app, by app id. */
  secretRefs: Record<string, string[]>;
  issues: ConfigIssue[];
}

export const APP_ID = /^[a-z0-9][a-z0-9-]*$/;
const SECRET_REF = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

export function appsDir(dirs: ConfigDirs): string {
  return path.join(dirs.dataDir, 'config', 'apps');
}

function describe(error: ZodError): string {
  return error.issues.map((issue) => (issue.path.length ? `${issue.path.join('.')}: ${issue.message}` : issue.message)).join('; ');
}

export function yamlFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((name) => /\.ya?ml$/i.test(name))
    .sort()
    .map((name) => path.join(dir, name));
}

export function appFolders(dirs: ConfigDirs): string[] {
  const root = appsDir(dirs);
  if (!fs.existsSync(root)) return [];
  return fs
    .readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && APP_ID.test(entry.name))
    .map((entry) => entry.name)
    .sort();
}

// ───────────── .env files ─────────────

export function parseEnv(text: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match) continue;
    let value = match[2];
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1).replace(/\\(["\\])/g, '$1');
    else if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) value = value.slice(1, -1);
    values[match[1]] = value;
  }
  return values;
}

/** Sets or removes one variable, keeping comments and the other lines as they are. */
export function upsertEnv(text: string, name: string, value: string | undefined): string {
  const lines = text === '' ? [] : text.replace(/\r?\n$/, '').split(/\r?\n/);
  const written = value === undefined ? undefined : `${name}=${/^[\w.+/=:@-]*$/.test(value) ? value : `"${value.replace(/(["\\])/g, '\\$1')}"`}`;
  const pattern = new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=`);
  const index = lines.findIndex((line) => pattern.test(line));
  if (index >= 0) {
    if (written === undefined) lines.splice(index, 1);
    else lines[index] = written;
  } else if (written !== undefined) lines.push(written);
  return lines.length ? `${lines.join('\n')}\n` : '';
}

export function readEnvFile(file: string): Record<string, string> {
  try {
    return parseEnv(fs.readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
}

export function secretNames(value: unknown): string[] {
  const names = new Set<string>();
  for (const match of JSON.stringify(value ?? null).matchAll(SECRET_REF)) names.add(match[1]);
  return [...names];
}

/** Replaces ${NAME} from the app's own .env first, then from the container environment. */
function resolveSecrets(value: unknown, local: Record<string, string>, file: string, app: string, issues: ConfigIssue[]): unknown {
  if (typeof value === 'string') {
    return value.replace(SECRET_REF, (_, name: string) => {
      const found = local[name] || process.env[name];
      // A missing or empty secret is a setup step for that app, not a configuration error.
      if (!found && !issues.some((issue) => issue.app === app && issue.secret === name)) {
        issues.push({ file, message: `secret ${name} is not set`, kind: 'setup', app, secret: name });
      }
      return found ?? '';
    });
  }
  if (Array.isArray(value)) return value.map((item) => resolveSecrets(item, local, file, app, issues));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolveSecrets(v, local, file, app, issues)]));
  }
  return value;
}

// ───────────── Loading ─────────────

export function loadConfig(dirs: ConfigDirs): LoadedConfig {
  const issues: ConfigIssue[] = [];
  const configDir = path.join(dirs.dataDir, 'config');
  const relative = (file: string): string => path.relative(dirs.dataDir, file).replace(/\\/g, '/');

  function read<S extends ZodTypeAny>(file: string, schema: S, label = relative(file)): z.infer<S> | undefined {
    let raw: unknown;
    try {
      raw = parseYaml(fs.readFileSync(file, 'utf8')) ?? {};
    } catch (e) {
      issues.push({ file: label, message: `cannot read YAML: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}` });
      return undefined;
    }
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      issues.push({ file: label, message: describe(parsed.error) });
      return undefined;
    }
    return parsed.data;
  }

  const settingsFile = path.join(configDir, 'settings.yaml');
  const settings = (fs.existsSync(settingsFile) ? read(settingsFile, Settings) : undefined) ?? Settings.parse({});

  const integrations: Record<string, Integration> = {};
  const localManifests = new Map<string, AdapterManifest>();
  const secretRefs: Record<string, string[]> = {};
  for (const id of appFolders(dirs)) {
    const folder = path.join(appsDir(dirs), id);
    const appFile = path.join(folder, 'app.yaml');
    if (!fs.existsSync(appFile)) continue;
    const raw = read(appFile, Integration);
    if (!raw) continue;
    secretRefs[id] = secretNames(raw);
    integrations[id] = resolveSecrets(raw, readEnvFile(path.join(folder, '.env')), relative(appFile), id, issues) as Integration;
    const adapterFile = path.join(folder, 'adapter.yaml');
    if (fs.existsSync(adapterFile)) {
      const manifest = read(adapterFile, AdapterManifest);
      if (manifest) localManifests.set(id, manifest);
    }
  }

  const workspaces: Workspace[] = [];
  for (const file of yamlFiles(path.join(configDir, 'workspaces'))) {
    const workspace = read(file, Workspace);
    if (!workspace) continue;
    if (workspaces.some((w) => w.id === workspace.id)) issues.push({ file: relative(file), message: `duplicate workspace id "${workspace.id}"` });
    else workspaces.push(workspace);
  }

  const themes: Theme[] = [];
  for (const file of yamlFiles(path.join(dirs.dataDir, 'themes'))) {
    const theme = read(file, ThemeFile);
    if (theme) themes.push({ ...theme, id: path.basename(file).replace(/\.ya?ml$/i, '') });
  }

  // Presets ship with the image; a shared adapter with the same id replaces the preset.
  const manifests = new Map<string, AdapterManifest>();
  for (const file of yamlFiles(path.join(dirs.presetsDir, 'adapters'))) {
    const manifest = read(file, AdapterManifest, `presets/${path.basename(file)}`);
    if (manifest) manifests.set(manifest.adapter, manifest);
  }
  for (const file of yamlFiles(path.join(configDir, 'adapters'))) {
    const manifest = read(file, AdapterManifest);
    if (manifest) manifests.set(manifest.adapter, manifest);
  }

  return { settings, integrations, workspaces, themes, manifests, localManifests, secretRefs, issues };
}

/** Finds the file that defines the given adapter id in a directory of manifests. */
export function findAdapterFile(dir: string, adapterId: string): string | undefined {
  for (const file of yamlFiles(dir)) {
    try {
      const raw = parseYaml(fs.readFileSync(file, 'utf8')) as { adapter?: unknown } | null;
      if (raw?.adapter === adapterId) return file;
    } catch {
      // unreadable file — not the one we are looking for
    }
  }
  return undefined;
}

/** Cheap fingerprint of every config file — compared on a timer, because file events are unreliable on bind mounts. */
export function configSignature(dirs: ConfigDirs): string {
  const configDir = path.join(dirs.dataDir, 'config');
  const files = [
    path.join(configDir, 'settings.yaml'),
    ...yamlFiles(path.join(configDir, 'workspaces')),
    ...yamlFiles(path.join(configDir, 'adapters')),
    ...yamlFiles(path.join(dirs.dataDir, 'themes')),
    ...appFolders(dirs).flatMap((id) => ['app.yaml', 'adapter.yaml', '.env'].map((name) => path.join(appsDir(dirs), id, name))),
  ];
  return files
    .map((file) => {
      try {
        const stat = fs.statSync(file);
        return `${file}:${stat.mtimeMs}:${stat.size}`;
      } catch {
        return `${file}:missing`;
      }
    })
    .join('|');
}

/** On first start, copy the example config and themes into the data volume. */
export function ensureDefaults(dataDir: string, defaultsDir: string, exampleDir?: string): void {
  for (const name of ['config', 'themes']) {
    const target = path.join(dataDir, name);
    // A chosen example brings its own config; whatever it lacks (themes) comes from the defaults.
    const fromExample = exampleDir ? path.join(exampleDir, name) : undefined;
    const source = fromExample && fs.existsSync(fromExample) ? fromExample : path.join(defaultsDir, name);
    const empty = !fs.existsSync(target) || fs.readdirSync(target).length === 0;
    if (empty && fs.existsSync(source)) {
      fs.mkdirSync(target, { recursive: true });
      fs.cpSync(source, target, { recursive: true });
    }
  }
}

/** One-time move from the old single integrations.yaml to one folder per app. Returns how many apps were created. */
export function migrateIntegrationsFile(dirs: ConfigDirs): number {
  const legacy = path.join(dirs.dataDir, 'config', 'integrations.yaml');
  if (!fs.existsSync(legacy)) return 0;
  let created = 0;
  try {
    const parsed = IntegrationsFile.safeParse(parseYaml(fs.readFileSync(legacy, 'utf8')) ?? {});
    if (!parsed.success) return 0;
    const raw = (parseYaml(fs.readFileSync(legacy, 'utf8')) as { integrations?: Record<string, unknown> }).integrations ?? {};
    for (const [id, definition] of Object.entries(raw)) {
      if (!APP_ID.test(id)) continue;
      const folder = path.join(appsDir(dirs), id);
      if (fs.existsSync(path.join(folder, 'app.yaml'))) continue;
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, 'app.yaml'), stringifyYaml(definition));
      created++;
    }
    fs.renameSync(legacy, `${legacy}.migrated`);
  } catch (e) {
    console.error('could not migrate integrations.yaml:', e);
  }
  return created;
}
