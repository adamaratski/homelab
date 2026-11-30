// Composition root: wires infrastructure to the application and starts it.
import fs from 'node:fs';
import path from 'node:path';
import { Admin } from './application/admin';
import { Runtime, VERSION } from './application/runtime';
import { type ConfigDirs, configSignature, ensureDefaults, migrateIntegrationsFile } from './infrastructure/configLoader';
import { IconCache } from './infrastructure/iconCache';
import { SqliteStore } from './infrastructure/sqliteStore';
import { createHttpServer } from './interface/http';

const env = process.env;
const dataDir = path.resolve(env.DATA_DIR ?? './data');
const dirs: ConfigDirs = { dataDir, presetsDir: path.resolve(env.PRESETS_DIR ?? './presets') };
const dbDir = path.resolve(env.DB_DIR ?? path.join(dataDir, 'db'));
const webDir = path.resolve(env.WEB_DIR ?? './dist/web');
const port = Number(env.PORT ?? 8080);

async function runCheck(runtime: Runtime): Promise<number> {
  runtime.reload({ poll: false });
  const results = await runtime.check();
  let failed = 0;
  for (const result of results) {
    const mark = result.skipped ? 'SKIP' : result.ok ? ' OK ' : 'FAIL';
    if (!result.ok) failed++;
    const timing = result.ms !== undefined ? ` ${result.ms} ms` : '';
    const detail = result.message ?? (typeof result.sample === 'string' ? result.sample : '');
    console.log(`[${mark}] ${result.integration}.${result.target} (${result.kind})${timing}${detail ? ` — ${detail}` : ''}`);
  }
  console.log(`\n${results.length - failed} passed or skipped, ${failed} failed`);
  return failed === 0 ? 0 : 1;
}

async function main(): Promise<void> {
  // HOMELAB_EXAMPLE picks which ready-made config an empty data folder starts with.
  const example = /^[a-z0-9-]+$/.test(env.HOMELAB_EXAMPLE ?? '') ? path.resolve(env.EXAMPLES_DIR ?? './examples', env.HOMELAB_EXAMPLE!) : undefined;
  if (env.HOMELAB_EXAMPLE && (!example || !fs.existsSync(example))) console.warn(`HOMELAB_EXAMPLE: no example named "${env.HOMELAB_EXAMPLE}", starting with the default config`);
  ensureDefaults(dataDir, path.resolve(env.DEFAULTS_DIR ?? './data-example'), example);
  const migrated = migrateIntegrationsFile(dirs);
  if (migrated > 0) console.log(`moved ${migrated} app(s) from integrations.yaml into config/apps/<id>/app.yaml`);
  const store = new SqliteStore(path.join(dbDir, 'homelab.db'));
  const runtime = new Runtime(dirs, store);

  if (process.argv[2] === 'check') {
    const code = await runCheck(runtime);
    store.close();
    process.exit(code);
  }

  runtime.reload();
  const icons = new IconCache(path.join(dbDir, 'icons'), path.join(dataDir, 'icons'), () => runtime.config.settings.icons.remote);
  const app = createHttpServer(runtime, new Admin(runtime, dirs), icons, webDir);
  await app.listen({ port, host: '0.0.0.0' });
  console.log(`HomeLab Dashboard ${VERSION} listening on :${port} (data: ${dataDir})`);
  for (const issue of runtime.issues) console.warn(`config: ${issue.file}: ${issue.message}`);

  // Pick up YAML edits without a restart.
  let signature = configSignature(dirs);
  const watcher = setInterval(() => {
    const next = configSignature(dirs);
    if (next === signature) return;
    signature = next;
    try {
      runtime.reload();
      console.log(`config reloaded (${runtime.issues.length} issue${runtime.issues.length === 1 ? '' : 's'})`);
    } catch (e) {
      console.error('config reload failed:', e);
    }
  }, 3000);

  const maintenance = setInterval(() => {
    try {
      store.maintain();
    } catch (e) {
      console.error('history maintenance failed:', e);
    }
  }, 10 * 60_000);

  const shutdown = (): void => {
    clearInterval(watcher);
    clearInterval(maintenance);
    runtime.poller.stop();
    void app.close().finally(() => {
      store.close();
      process.exit(0);
    });
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
