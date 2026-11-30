// Use cases behind the "Configure" dialog: edit one app's connection, keys and adapter.
// Everything is written to the app's own folder; secret values are write-only.
import fs from 'node:fs';
import path from 'node:path';
import { type Document, type YAMLMap, type YAMLSeq, isMap, isScalar, isSeq, parseDocument, parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import {
  Widget,
  PageLayout,
  AdapterManifest,
  type AdapterOption,
  type AdapterSource,
  type AppDocument,
  type ConfigField,
  Integration,
  type NewAppRequest,
  type SecretInfo,
  secretVariable,
} from '@homelab/contracts';
import { APP_ID, type ConfigDirs, appsDir, findAdapterFile, parseEnv, readEnvFile, secretNames, upsertEnv, yamlFiles } from '../infrastructure/configLoader';
import { APP_COLUMNS, widgetToYaml } from './appLayout';
import type { Runtime } from './runtime';

export interface AdminResult {
  ok: boolean;
  status: number;
  message?: string;
}

const done: AdminResult = { ok: true, status: 200 };
const fail = (status: number, message: string): AdminResult => ({ ok: false, status, message });
const SECRET_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const BUILTIN = new Set(['docker', 'system']);

function fieldsOf(schema: Record<string, unknown> | undefined): ConfigField[] {
  const properties = (schema?.properties ?? {}) as Record<string, Record<string, unknown> | null>;
  const required = Array.isArray(schema?.required) ? (schema.required as unknown[]).map(String) : [];
  return Object.entries(properties).map(([name, property]) => ({
    name,
    title: typeof property?.title === 'string' ? property.title : undefined,
    secret: property?.['x-secret'] === true,
    required: required.includes(name),
    format: typeof property?.format === 'string' ? property.format : undefined,
  }));
}

function addToTree(tree: YAMLSeq, document: Document, group: string, id: string): boolean {
  for (const node of tree.items) {
    if (!isMap(node) || node.get('group') !== group) continue;
    const items = node.get('items');
    if (isSeq(items)) {
      if (items.items.some((item) => (isScalar(item) ? item.value : item) === id)) return false;
      items.add(document.createNode(id));
    } else node.set('items', document.createNode([id]));
    return true;
  }
  tree.add(document.createNode({ group, items: [id] }));
  return true;
}

function removeFromTree(tree: YAMLSeq, id: string): boolean {
  let changed = false;
  const emptied = new Set<unknown>();
  for (const node of tree.items) {
    if (!isMap(node)) continue;
    const items = node.get('items');
    if (!isSeq(items)) continue;
    const before = items.items.length;
    items.items = items.items.filter((item) => (isScalar(item) ? item.value : item) !== id);
    if (items.items.length !== before) {
      changed = true;
      // A group that only held this app goes away with it.
      if (items.items.length === 0) emptied.add(node);
    }
  }
  if (emptied.size > 0) tree.items = tree.items.filter((node) => !emptied.has(node));
  return changed;
}

export class Admin {
  constructor(
    private readonly runtime: Runtime,
    private readonly dirs: ConfigDirs,
  ) {}

  get enabled(): boolean {
    return this.runtime.config.settings.editing.enabled;
  }

  private folder(id: string): string | undefined {
    if (!APP_ID.test(id)) return undefined;
    const folder = path.join(appsDir(this.dirs), id);
    return fs.existsSync(path.join(folder, 'app.yaml')) ? folder : undefined;
  }

  private secrets(folder: string, appYaml: string): SecretInfo[] {
    const local = readEnvFile(path.join(folder, '.env'));
    let referenced: string[] = [];
    try {
      referenced = secretNames(parseYaml(appYaml));
    } catch {
      // broken app.yaml — list only what the .env holds
    }
    const names = [...new Set([...referenced, ...Object.keys(local)])].sort();
    return names.map((name) => {
      const source = local[name] ? 'app' : process.env[name] ? 'env' : null;
      return { name, set: source !== null, source };
    });
  }

  read(id: string): AppDocument | undefined {
    const folder = this.folder(id);
    if (!folder) return undefined;
    const appYaml = fs.readFileSync(path.join(folder, 'app.yaml'), 'utf8');
    let adapterId = '';
    try {
      adapterId = String((parseYaml(appYaml) as { adapter?: unknown } | null)?.adapter ?? '');
    } catch {
      // shown as-is in the editor
    }
    const local = path.join(folder, 'adapter.yaml');
    const shared = findAdapterFile(path.join(this.dirs.dataDir, 'config', 'adapters'), adapterId);
    const preset = findAdapterFile(path.join(this.dirs.presetsDir, 'adapters'), adapterId);
    let adapterSource: AdapterSource = 'none';
    let adapterYaml = '';
    if (fs.existsSync(local)) [adapterSource, adapterYaml] = ['local', fs.readFileSync(local, 'utf8')];
    else if (BUILTIN.has(adapterId)) adapterSource = 'builtin';
    else if (shared) [adapterSource, adapterYaml] = ['shared', fs.readFileSync(shared, 'utf8')];
    else if (preset) [adapterSource, adapterYaml] = ['preset', fs.readFileSync(preset, 'utf8')];
    return { id, appYaml, adapterId, adapterSource, adapterYaml, secrets: this.secrets(folder, appYaml) };
  }

  saveApp(id: string, yaml: string): AdminResult {
    const folder = this.folder(id);
    if (!folder) return fail(404, `Unknown app "${id}"`);
    let raw: unknown;
    try {
      raw = parseYaml(yaml);
    } catch (e) {
      return fail(400, `YAML: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`);
    }
    const parsed = Integration.safeParse(raw ?? {});
    if (!parsed.success) return fail(400, parsed.error.issues.map((issue) => `${issue.path.join('.') || 'app'}: ${issue.message}`).join('; '));
    fs.writeFileSync(path.join(folder, 'app.yaml'), yaml.endsWith('\n') ? yaml : `${yaml}\n`);
    this.runtime.reload();
    return done;
  }

  /** Writes the page layout (what goes to the strip, the main column and the rail) into app.yaml. */
  savePage(id: string, page: unknown): AdminResult {
    const folder = this.folder(id);
    if (!folder) return fail(404, `Unknown app "${id}"`);
    const parsed = PageLayout.safeParse(page ?? {});
    if (!parsed.success) return fail(400, parsed.error.issues.map((issue) => `page.${issue.path.join('.')}: ${issue.message}`).join('; '));
    const file = path.join(folder, 'app.yaml');
    let document: Document;
    try {
      document = parseDocument(fs.readFileSync(file, 'utf8'));
    } catch (e) {
      return fail(400, `YAML: ${e instanceof Error ? e.message : String(e)}`);
    }
    // Only what was sent is written: defaults such as empty params stay out of the file.
    document.set('page', document.createNode(JSON.parse(JSON.stringify(page ?? {}))));
    fs.writeFileSync(file, document.toString({ lineWidth: 0 }));
    this.runtime.reload();
    return done;
  }

  /** Saves an adapter for this app only; it takes the place of the preset the app names. */
  saveAdapter(id: string, yaml: string): AdminResult {
    const folder = this.folder(id);
    if (!folder) return fail(404, `Unknown app "${id}"`);
    let raw: unknown;
    try {
      raw = parseYaml(yaml);
    } catch (e) {
      return fail(400, `YAML: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`);
    }
    const parsed = AdapterManifest.safeParse(raw ?? {});
    if (!parsed.success) return fail(400, parsed.error.issues.map((issue) => `${issue.path.join('.') || 'adapter'}: ${issue.message}`).join('; '));
    fs.writeFileSync(path.join(folder, 'adapter.yaml'), yaml.endsWith('\n') ? yaml : `${yaml}\n`);
    this.runtime.reload();
    return done;
  }

  /** Removes the app's own adapter so it falls back to the shared adapter or preset. */
  deleteAdapter(id: string): AdminResult {
    const folder = this.folder(id);
    if (!folder) return fail(404, `Unknown app "${id}"`);
    const file = path.join(folder, 'adapter.yaml');
    if (!fs.existsSync(file)) return fail(404, 'This app has no adapter of its own');
    fs.unlinkSync(file);
    this.runtime.reload();
    return done;
  }

  /** Adapters a new app can use, with the settings each one asks for. */
  adapters(): AdapterOption[] {
    const presets = new Set(
      yamlFiles(path.join(this.dirs.presetsDir, 'adapters')).map((file) => {
        try {
          return String((parseYaml(fs.readFileSync(file, 'utf8')) as { adapter?: unknown } | null)?.adapter ?? '');
        } catch {
          return '';
        }
      }),
    );
    const options: AdapterOption[] = [...this.runtime.config.manifests.values()].map((manifest) => ({
      id: manifest.adapter,
      title: manifest.title ?? manifest.adapter,
      icon: manifest.icon,
      source: findAdapterFile(path.join(this.dirs.dataDir, 'config', 'adapters'), manifest.adapter) ? 'shared' : presets.has(manifest.adapter) ? 'preset' : 'shared',
      fields: fieldsOf(manifest.config),
    }));
    options.push(
      { id: 'docker', title: 'Docker engine', icon: 'box', source: 'builtin', fields: [{ name: 'socket', title: 'Socket path (default /var/run/docker.sock)', secret: false, required: false }] },
      { id: 'system', title: 'Dashboard itself', icon: 'cpu', source: 'builtin', fields: [] },
    );
    return options.sort((a, b) => a.title.localeCompare(b.title));
  }

  /** Creates config/apps/<id>/ with app.yaml and .env, and puts the app into a workspace tree. */
  createApp(request: NewAppRequest): AdminResult {
    const id = String(request.id ?? '');
    if (!APP_ID.test(id)) return fail(400, 'The id uses lowercase letters, digits and hyphens');
    const folder = path.join(appsDir(this.dirs), id);
    if (fs.existsSync(folder)) return fail(409, `An app with the id "${id}" already exists`);
    const option = this.adapters().find((adapter) => adapter.id === request.adapter);
    if (!option) return fail(400, `Unknown adapter "${request.adapter}"`);

    const config: Record<string, string> = {};
    const secrets: Record<string, string> = {};
    for (const field of option.fields) {
      if (field.secret) {
        // The value goes to the app's .env; app.yaml only refers to it.
        const variable = secretVariable(field.name);
        config[field.name] = `\${${variable}}`;
        const value = request.secrets?.[field.name];
        if (typeof value === 'string' && value !== '') {
          if (/[\r\n]/.test(value) || value.length > 8192) return fail(400, `${field.name}: the value must be a single line`);
          secrets[variable] = value;
        }
      } else {
        const value = request.config?.[field.name];
        if (typeof value === 'string' && value.trim() !== '') config[field.name] = value.trim();
        else if (field.required) return fail(400, `${field.title ?? field.name} is required`);
      }
    }

    const app: Record<string, unknown> = { adapter: option.id, title: request.title?.trim() || option.title };
    if (option.icon) app.icon = option.icon;
    if (request.link?.trim()) app.link = request.link.trim();
    if (request.group?.trim()) app.group = request.group.trim();
    if (Object.keys(config).length > 0) app.config = config;
    const parsed = Integration.safeParse(app);
    if (!parsed.success) return fail(400, parsed.error.issues.map((issue) => `${issue.path.join('.') || 'app'}: ${issue.message}`).join('; '));

    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'app.yaml'), stringifyYaml(app));
    let env = '';
    for (const [name, value] of Object.entries(secrets)) env = upsertEnv(env, name, value);
    if (env) fs.writeFileSync(path.join(folder, '.env'), env, { mode: 0o600 });
    this.runtime.reload();
    return done;
  }

  /** Deletes the app's folder (settings, keys, adapter) and takes it out of every tree. */
  deleteApp(id: string): AdminResult {
    const folder = this.folder(id);
    if (!folder) return fail(404, `Unknown app "${id}"`);
    fs.rmSync(folder, { recursive: true, force: true });
    for (const workspace of this.runtime.config.workspaces) this.editTree(workspace.id, (tree) => removeFromTree(tree, id));
    this.runtime.reload();
    return done;
  }

  /**
   * Writes new positions and sizes of widgets into the workspace's YAML file — what dragging
   * and resizing in the UI ends in. Only the `layout` of the named widgets changes.
   */
  saveLayout(workspaceId: string, layouts: Record<string, { x: number; y: number; w: number; h: number }>): AdminResult {
    const workspace = this.runtime.config.workspaces.find((item) => item.id === workspaceId);
    if (!workspace) return fail(404, `Unknown workspace "${workspaceId}"`);
    for (const [id, layout] of Object.entries(layouts)) {
      const numbers = [layout?.x, layout?.y, layout?.w, layout?.h];
      if (!numbers.every((value) => Number.isInteger(value) && value >= 0) || layout.w < 1 || layout.h < 1 || layout.x + layout.w > workspace.columns) {
        return fail(400, `Widget "${id}": the position does not fit a grid of ${workspace.columns} columns`);
      }
    }
    for (const file of yamlFiles(path.join(this.dirs.dataDir, 'config', 'workspaces'))) {
      let document: Document;
      try {
        document = parseDocument(fs.readFileSync(file, 'utf8'));
      } catch {
        continue;
      }
      if (document.get('id') !== workspaceId) continue;
      const widgets = document.get('widgets');
      if (!isSeq(widgets)) return fail(400, 'The workspace file has no widgets list');
      let changed = 0;
      for (const node of widgets.items) {
        if (!isMap(node)) continue;
        const layout = layouts[String(node.get('id'))];
        if (!layout) continue;
        const written = document.createNode({ x: layout.x, y: layout.y, w: layout.w, h: layout.h }) as YAMLMap;
        written.flow = true;
        node.set('layout', written);
        changed++;
      }
      if (changed === 0) return fail(404, 'None of these widgets is in the workspace file');
      fs.writeFileSync(file, document.toString({ lineWidth: 0 }));
      this.runtime.reload();
      return done;
    }
    return fail(404, `No file defines workspace "${workspaceId}"`);
  }

  // ── The page of an app: the same grid as a dashboard, kept in app.yaml as `widgets`. ──

  /** Opens app.yaml and makes sure it lists its widgets: the automatic page is written out on the first edit. */
  private appPage(id: string): { file: string; document: Document; widgets: YAMLSeq } | AdminResult {
    const folder = this.folder(id);
    if (!folder) return fail(404, `Unknown app "${id}"`);
    const file = path.join(folder, 'app.yaml');
    let document: Document;
    try {
      document = parseDocument(fs.readFileSync(file, 'utf8'));
    } catch (e) {
      return fail(400, `YAML: ${e instanceof Error ? e.message : String(e)}`);
    }
    let widgets = document.get('widgets');
    if (!isSeq(widgets)) {
      const current = this.runtime.bootstrap().integrations.find((item) => item.id === id)?.widgets ?? [];
      const written = document.createNode(current.map(widgetToYaml)) as YAMLSeq;
      for (const item of written.items) if (isMap(item)) item.flow = true;
      document.set('widgets', written);
      widgets = written;
    }
    return { file, document, widgets: widgets as YAMLSeq };
  }

  saveAppLayout(id: string, layouts: Record<string, { x: number; y: number; w: number; h: number }>): AdminResult {
    const page = this.appPage(id);
    if ('status' in page) return page;
    for (const [widgetId, layout] of Object.entries(layouts)) {
      const numbers = [layout?.x, layout?.y, layout?.w, layout?.h];
      if (!numbers.every((value) => Number.isInteger(value) && value >= 0) || layout.w < 1 || layout.h < 1 || layout.x + layout.w > APP_COLUMNS) {
        return fail(400, `Widget "${widgetId}": the position does not fit a grid of ${APP_COLUMNS} columns`);
      }
    }
    for (const node of page.widgets.items) {
      if (!isMap(node)) continue;
      const layout = layouts[String(node.get('id'))];
      if (!layout) continue;
      const written = page.document.createNode({ x: layout.x, y: layout.y, w: layout.w, h: layout.h }) as YAMLMap;
      written.flow = true;
      node.set('layout', written);
    }
    fs.writeFileSync(page.file, page.document.toString({ lineWidth: 0 }));
    this.runtime.reload();
    return done;
  }

  deleteAppWidget(id: string, widgetId: string): AdminResult {
    const page = this.appPage(id);
    if ('status' in page) return page;
    const index = page.widgets.items.findIndex((node) => isMap(node) && String(node.get('id')) === widgetId);
    if (index < 0) return fail(404, `Widget "${widgetId}" is not on this page`);
    page.widgets.items.splice(index, 1);
    fs.writeFileSync(page.file, page.document.toString({ lineWidth: 0 }));
    this.runtime.reload();
    return done;
  }

  /** Forgets the hand-made page: the app goes back to the automatic layout. */
  resetAppLayout(id: string): AdminResult {
    const folder = this.folder(id);
    if (!folder) return fail(404, `Unknown app "${id}"`);
    const file = path.join(folder, 'app.yaml');
    const document = parseDocument(fs.readFileSync(file, 'utf8'));
    if (!document.has('widgets')) return done;
    document.delete('widgets');
    fs.writeFileSync(file, document.toString({ lineWidth: 0 }));
    this.runtime.reload();
    return done;
  }

  // ── Dashboards ──

  /** Copies a widget onto a dashboard, below what is already there. */
  addWidget(workspaceId: string, raw: unknown): AdminResult {
    const workspace = this.runtime.config.workspaces.find((item) => item.id === workspaceId);
    if (!workspace) return fail(404, `Unknown dashboard "${workspaceId}"`);
    const parsed = Widget.safeParse({ ...(raw as Record<string, unknown>), layout: { x: 0, y: 0, w: 1, h: 1, ...((raw as { layout?: object })?.layout ?? {}) } });
    if (!parsed.success) return fail(400, parsed.error.issues.map((issue) => `${issue.path.join('.') || 'widget'}: ${issue.message}`).join('; '));
    const widget = parsed.data;
    const taken = new Set(workspace.widgets.map((item) => item.id));
    const base = widget.id.replace(/[^a-z0-9-]+/g, '-') || 'widget';
    let id = base;
    for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
    const bottom = Math.max(0, ...workspace.widgets.map((item) => item.layout.y + item.layout.h));
    const placed = { ...widget, id, layout: { x: 0, y: bottom, w: Math.min(widget.layout.w, workspace.columns), h: widget.layout.h } };
    for (const file of yamlFiles(path.join(this.dirs.dataDir, 'config', 'workspaces'))) {
      let document: Document;
      try {
        document = parseDocument(fs.readFileSync(file, 'utf8'));
      } catch {
        continue;
      }
      if (document.get('id') !== workspaceId) continue;
      const node = document.createNode(widgetToYaml(placed)) as YAMLMap;
      node.flow = true;
      const widgets = document.get('widgets');
      if (isSeq(widgets)) widgets.add(node);
      else document.set('widgets', document.createNode([node]));
      fs.writeFileSync(file, document.toString({ lineWidth: 0 }));
      this.runtime.reload();
      return done;
    }
    return fail(404, `No file defines dashboard "${workspaceId}"`);
  }

  /** Creates an empty dashboard file. */
  createDashboard(title: string): AdminResult & { id?: string } {
    const name = String(title ?? '').trim();
    if (!name) return fail(400, 'A dashboard needs a name');
    const taken = new Set(this.runtime.config.workspaces.map((item) => item.id));
    const base = name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'dashboard';
    let id = base;
    for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
    const folder = path.join(this.dirs.dataDir, 'config', 'workspaces');
    fs.mkdirSync(folder, { recursive: true });
    const file = path.join(folder, `${id}.yaml`);
    if (fs.existsSync(file)) return fail(409, `The file ${id}.yaml already exists`);
    fs.writeFileSync(file, stringifyYaml({ id, title: name, icon: 'folder', columns: 6, widgets: [] }));
    this.runtime.reload();
    return { ...done, id };
  }

  /** Takes one widget off a workspace overview; the rest of the file stays as it was written. */
  deleteWidget(workspaceId: string, widgetId: string): AdminResult {
    for (const file of yamlFiles(path.join(this.dirs.dataDir, 'config', 'workspaces'))) {
      let document: Document;
      try {
        document = parseDocument(fs.readFileSync(file, 'utf8'));
      } catch {
        continue;
      }
      if (document.get('id') !== workspaceId) continue;
      const widgets = document.get('widgets');
      if (!isSeq(widgets)) return fail(400, 'The workspace file has no widgets list');
      const index = widgets.items.findIndex((node) => isMap(node) && String(node.get('id')) === widgetId);
      if (index < 0) return fail(404, `Widget "${widgetId}" is not in the workspace file`);
      widgets.items.splice(index, 1);
      fs.writeFileSync(file, document.toString({ lineWidth: 0 }));
      this.runtime.reload();
      return done;
    }
    return fail(404, `No file defines workspace "${workspaceId}"`);
  }

  /** Changes a workspace's `tree` in place, keeping the file's comments and formatting. */
  private editTree(workspaceId: string, change: (tree: YAMLSeq, document: Document) => boolean): void {
    for (const file of yamlFiles(path.join(this.dirs.dataDir, 'config', 'workspaces'))) {
      let document: Document;
      try {
        document = parseDocument(fs.readFileSync(file, 'utf8'));
      } catch {
        continue;
      }
      if (document.get('id') !== workspaceId) continue;
      if (!isSeq(document.get('tree'))) document.set('tree', document.createNode([]));
      // lineWidth 0: never re-wrap the user's one-line widget entries.
      if (change(document.get('tree') as YAMLSeq, document)) fs.writeFileSync(file, document.toString({ lineWidth: 0 }));
      return;
    }
  }

  setSecret(id: string, name: string, value: string | undefined): AdminResult {
    const folder = this.folder(id);
    if (!folder) return fail(404, `Unknown app "${id}"`);
    if (!SECRET_NAME.test(name)) return fail(400, 'Key names use letters, digits and underscores');
    if (value !== undefined && (value.length === 0 || value.length > 8192 || /[\r\n]/.test(value))) return fail(400, 'The value must be a single non-empty line');
    const file = path.join(folder, '.env');
    const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    if (value === undefined && !(name in parseEnv(current))) return fail(404, `${name} is not stored for this app`);
    const next = upsertEnv(current, name, value);
    if (next === '') fs.rmSync(file, { force: true });
    else fs.writeFileSync(file, next, { mode: 0o600 });
    this.runtime.reload();
    return done;
  }
}
