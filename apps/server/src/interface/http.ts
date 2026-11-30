// HTTP interface: JSON API, a server-sent event stream and the static web app.
import fs from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { type NewAppRequest, parseDuration } from '@homelab/contracts';
import type { Admin } from '../application/admin';
import type { Runtime } from '../application/runtime';
import type { IconCache } from '../infrastructure/iconCache';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.webmanifest': 'application/manifest+json',
};

const EDITING_OFF = { ok: false, message: 'Editing is turned off (editing.enabled in settings.yaml)' };

export function createHttpServer(runtime: Runtime, admin: Admin, icons: IconCache, webDir: string): FastifyInstance {
  const app = Fastify({ logger: false });

  // Brand icons. An SVG is only ever shown through <img>, and the headers forbid it to run anything.
  app.get<{ Params: { name: string }; Querystring: { dark?: string } }>('/api/icons/:name', async (request, reply) => {
    // On a dark theme prefer the set's "-light" drawing (made for dark backgrounds) when it exists.
    const icon = (request.query.dark === '1' ? await icons.get(`${request.params.name}-light`) : undefined) ?? (await icons.get(request.params.name));
    if (!icon) return reply.code(404).header('cache-control', 'public, max-age=3600').send({ message: 'No such icon' });
    return reply
      .header('cache-control', 'public, max-age=604800')
      .header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox")
      .header('x-content-type-options', 'nosniff')
      .type(icon.type)
      .send(fs.createReadStream(icon.file));
  });

  // ── Editing one app: connection, keys, adapter. Accounts do not exist yet, so the
  // whole group is behind a setting; secret values go in and never come back out. ──
  type AppRoute = { Params: { id: string; name?: string }; Body: { yaml?: string; value?: string } };

  app.put<{ Params: { id: string }; Body: { layouts?: Record<string, { x: number; y: number; w: number; h: number }> } }>(
    '/api/admin/workspaces/:id/layout',
    async (request, reply) => {
      if (!admin.enabled) return reply.code(403).send(EDITING_OFF);
      const { status, ...result } = admin.saveLayout(request.params.id, request.body?.layouts ?? {});
      return reply.code(status).send(result);
    },
  );
  app.delete<{ Params: { id: string; widget: string } }>('/api/admin/workspaces/:id/widgets/:widget', async (request, reply) => {
    if (!admin.enabled) return reply.code(403).send(EDITING_OFF);
    const { status, ...result } = admin.deleteWidget(request.params.id, request.params.widget);
    return reply.code(status).send(result);
  });
  type Layouts = { layouts?: Record<string, { x: number; y: number; w: number; h: number }> };
  app.put<{ Params: { id: string }; Body: Layouts }>('/api/admin/apps/:id/layout', async (request, reply) => {
    if (!admin.enabled) return reply.code(403).send(EDITING_OFF);
    const { status, ...result } = admin.saveAppLayout(request.params.id, request.body?.layouts ?? {});
    return reply.code(status).send(result);
  });
  app.delete<{ Params: { id: string } }>('/api/admin/apps/:id/layout', async (request, reply) => {
    if (!admin.enabled) return reply.code(403).send(EDITING_OFF);
    const { status, ...result } = admin.resetAppLayout(request.params.id);
    return reply.code(status).send(result);
  });
  app.delete<{ Params: { id: string; widget: string } }>('/api/admin/apps/:id/widgets/:widget', async (request, reply) => {
    if (!admin.enabled) return reply.code(403).send(EDITING_OFF);
    const { status, ...result } = admin.deleteAppWidget(request.params.id, request.params.widget);
    return reply.code(status).send(result);
  });
  app.post<{ Params: { id: string }; Body: { widget?: unknown } }>('/api/admin/workspaces/:id/widgets', async (request, reply) => {
    if (!admin.enabled) return reply.code(403).send(EDITING_OFF);
    const { status, ...result } = admin.addWidget(request.params.id, request.body?.widget ?? {});
    return reply.code(status).send(result);
  });
  app.post<{ Body: { title?: string } }>('/api/admin/workspaces', async (request, reply) => {
    if (!admin.enabled) return reply.code(403).send(EDITING_OFF);
    const { status, ...result } = admin.createDashboard(String(request.body?.title ?? ''));
    return reply.code(status).send(result);
  });
  app.get('/api/admin/adapters', async (_request, reply) => {
    if (!admin.enabled) return reply.code(403).send(EDITING_OFF);
    return admin.adapters();
  });
  app.post<{ Body: NewAppRequest }>('/api/admin/apps', async (request, reply) => {
    if (!admin.enabled) return reply.code(403).send(EDITING_OFF);
    const { status, ...result } = admin.createApp(request.body ?? ({} as NewAppRequest));
    return reply.code(status).send(result);
  });
  app.delete<AppRoute>('/api/admin/apps/:id', async (request, reply) => {
    if (!admin.enabled) return reply.code(403).send(EDITING_OFF);
    const { status, ...result } = admin.deleteApp(request.params.id);
    return reply.code(status).send(result);
  });
  app.get<AppRoute>('/api/admin/apps/:id', async (request, reply) => {
    if (!admin.enabled) return reply.code(403).send(EDITING_OFF);
    const document = admin.read(request.params.id);
    return document ?? reply.code(404).send({ ok: false, message: `Unknown app "${request.params.id}"` });
  });
  app.put<AppRoute>('/api/admin/apps/:id/app', async (request, reply) => {
    if (!admin.enabled) return reply.code(403).send(EDITING_OFF);
    const { status, ...result } = admin.saveApp(request.params.id, String(request.body?.yaml ?? ''));
    return reply.code(status).send(result);
  });
  app.put<{ Params: { id: string }; Body: { page?: unknown } }>('/api/admin/apps/:id/page', async (request, reply) => {
    if (!admin.enabled) return reply.code(403).send(EDITING_OFF);
    const { status, ...result } = admin.savePage(request.params.id, request.body?.page);
    return reply.code(status).send(result);
  });
  app.put<AppRoute>('/api/admin/apps/:id/adapter', async (request, reply) => {
    if (!admin.enabled) return reply.code(403).send(EDITING_OFF);
    const { status, ...result } = admin.saveAdapter(request.params.id, String(request.body?.yaml ?? ''));
    return reply.code(status).send(result);
  });
  app.delete<AppRoute>('/api/admin/apps/:id/adapter', async (request, reply) => {
    if (!admin.enabled) return reply.code(403).send(EDITING_OFF);
    const { status, ...result } = admin.deleteAdapter(request.params.id);
    return reply.code(status).send(result);
  });
  app.put<AppRoute>('/api/admin/apps/:id/secrets/:name', async (request, reply) => {
    if (!admin.enabled) return reply.code(403).send(EDITING_OFF);
    const { status, ...result } = admin.setSecret(request.params.id, request.params.name ?? '', String(request.body?.value ?? ''));
    return reply.code(status).send(result);
  });
  app.delete<AppRoute>('/api/admin/apps/:id/secrets/:name', async (request, reply) => {
    if (!admin.enabled) return reply.code(403).send(EDITING_OFF);
    const { status, ...result } = admin.setSecret(request.params.id, request.params.name ?? '', undefined);
    return reply.code(status).send(result);
  });

  app.get('/api/health', async () => ({ status: 'ok' }));
  app.get('/api/bootstrap', async () => runtime.bootstrap());
  app.get('/api/check', async () => runtime.check());

  app.get('/api/stream', (request, reply) => {
    reply.hijack();
    const response = reply.raw;
    response.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    const send = (event: string, data: unknown): void => {
      response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    send('snapshot', runtime.poller.snapshot());
    const offUpdate = runtime.poller.subscribe((state) => send('update', state));
    const offReload = runtime.onReload(() => {
      send('reload', {});
      send('snapshot', runtime.poller.snapshot());
    });
    const heartbeat = setInterval(() => response.write(': ping\n\n'), 25_000);
    request.raw.on('close', () => {
      offUpdate();
      offReload();
      clearInterval(heartbeat);
    });
  });

  app.get<{ Querystring: { key?: string; period?: string; buckets?: string; minStep?: string; crop?: string } }>('/api/history', async (request, reply) => {
    const { key, period = '24h', buckets = '96', minStep, crop } = request.query;
    if (!key) return reply.code(400).send({ message: 'Query parameter "key" is required' });
    let spanMs: number;
    try {
      spanMs = parseDuration(period);
    } catch {
      return reply.code(400).send({ message: `Invalid period "${period}"` });
    }
    const now = Date.now();
    return runtime.store.history(key, now - spanMs, now, Math.min(Math.max(Number(buckets) || 96, 8), 500), {
      minStepSec: Math.max(1, Number(minStep) || 1),
      crop: crop === '1',
    });
  });

  app.post<{ Body: { key?: string } }>('/api/refresh', async (request, reply) => {
    const key = request.body?.key;
    if (!key) return reply.code(400).send({ message: 'Body field "key" is required' });
    return { refreshed: runtime.poller.refresh(key) };
  });

  app.post<{ Params: { integration: string; action: string }; Body: { params?: Record<string, unknown> } }>(
    '/api/actions/:integration/:action',
    async (request, reply) => {
      const { integration, action } = request.params;
      // Accounts and roles are not implemented yet; every caller is "local".
      const { status, ...outcome } = await runtime.runAction(integration, action, request.body?.params ?? {}, 'local');
      return reply.code(status).send(outcome);
    },
  );

  // Everything else is the web app: real files first, index.html for client-side routes.
  const root = path.resolve(webDir);
  app.setNotFoundHandler((request, reply) => {
    const url = request.raw.url ?? '/';
    if (url.startsWith('/api/')) return reply.code(404).send({ message: 'Not found' });
    const pathname = decodeURIComponent(url.split('?')[0]);
    let file = path.resolve(root, `.${pathname}`);
    if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(root, 'index.html');
    if (!fs.existsSync(file)) return reply.code(503).type('text/plain').send('The web app is not built.');
    const immutable = pathname.startsWith('/assets/');
    return reply
      .header('cache-control', immutable ? 'public, max-age=31536000, immutable' : 'no-cache')
      .type(MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream')
      .send(fs.createReadStream(file));
  });

  return app;
}
