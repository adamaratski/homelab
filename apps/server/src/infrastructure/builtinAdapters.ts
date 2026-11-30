// Adapters written in code: Docker (via the engine socket) and the dashboard itself.
// They implement the same ports as YAML adapters.
import http from 'node:http';
import type { ContractKind } from '@homelab/contracts';
import { kindOf, metricType } from '@homelab/contracts';
import { type ActionSpec, type AdapterInstance, type ChannelSpec, type Params, errorMessage } from '../domain/adapter';

function channel(
  name: string,
  fetch: (params: Params) => Promise<unknown>,
  options: { refreshMs?: number; history?: boolean; title?: string; needsParams?: boolean; metric?: string; description?: string } = {},
): [string, ChannelSpec] {
  const refreshMs = options.refreshMs ?? 15_000;
  const kind: ContractKind = kindOf(name);
  return [
    name,
    {
      name,
      kind,
      title: options.title,
      metric: options.metric,
      description: options.description,
      refreshMs,
      minRefreshMs: 2000,
      history: options.history ?? metricType(options.metric)?.history ?? false,
      needsParams: options.needsParams ?? false,
      fetch,
    },
  ];
}

// ───────────── Docker ─────────────

interface DockerContainer {
  Id: string;
  Names: string[];
  Image: string;
  State: string;
  Status: string;
}

export function createDockerAdapter(integration: string, title: string, config: Record<string, unknown>): AdapterInstance {
  const socketPath = typeof config.socket === 'string' ? config.socket : '/var/run/docker.sock';

  function engine(method: string, path: string): Promise<{ status: number; body: unknown; latencyMs: number }> {
    return new Promise((resolve, reject) => {
      const started = performance.now();
      const request = http.request({ socketPath, path, method, headers: { host: 'docker' }, timeout: 8000 }, (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let body: unknown = text;
          try {
            body = text ? JSON.parse(text) : null;
          } catch {
            // plain text answer
          }
          resolve({ status: response.statusCode ?? 0, body, latencyMs: Math.round(performance.now() - started) });
        });
      });
      request.on('timeout', () => request.destroy(new Error('Docker engine did not answer in 8 s')));
      request.on('error', (e) => reject(new Error(`Docker socket ${socketPath} is not reachable: ${e.message}`)));
      request.end();
    });
  }

  // Several channels read the same list; share one request per couple of seconds.
  let cache: { at: number; value: Promise<DockerContainer[]> } | undefined;
  function containers(): Promise<DockerContainer[]> {
    if (cache && Date.now() - cache.at < 2000) return cache.value;
    const value = engine('GET', '/containers/json?all=1').then((result) => {
      if (result.status !== 200 || !Array.isArray(result.body)) throw new Error(`Docker engine answered HTTP ${result.status}`);
      return result.body as DockerContainer[];
    });
    cache = { at: Date.now(), value };
    value.catch(() => {
      cache = undefined;
    });
    return value;
  }

  const nameOf = (c: DockerContainer): string => (c.Names[0] ?? c.Id.slice(0, 12)).replace(/^\//, '');
  const count = async (state?: 'running' | 'stopped'): Promise<number> => {
    const all = await containers();
    if (!state) return all.length;
    return all.filter((c) => (c.State === 'running') === (state === 'running')).length;
  };

  const channels = new Map<string, ChannelSpec>([
    channel('health:engine', async () => {
      try {
        const result = await engine('GET', '/version');
        if (result.status !== 200) return { status: 'bad', message: `HTTP ${result.status}`, latencyMs: result.latencyMs };
        const version = (result.body as { Version?: string } | null)?.Version;
        return { status: 'ok', latencyMs: result.latencyMs, version };
      } catch (e) {
        return { status: 'bad', message: errorMessage(e) };
      }
    }),
    channel('stat:running', async () => ({ value: await count('running'), unit: 'count', label: 'Running' }), { title: 'Running containers', metric: 'containers' }),
    channel(
      'stat:stopped',
      async () => {
        const value = await count('stopped');
        return { value, unit: 'count', label: 'Stopped', status: value > 0 ? 'warn' : 'ok' };
      },
      { title: 'Stopped containers', metric: 'stopped' },
    ),
    channel('stat:total', async () => ({ value: await count(), unit: 'count', label: 'Containers' })),
    channel('gauge:running', async () => ({ value: await count('running'), max: await count(), unit: 'count' })),
    channel('breakdown:states', async () => {
      const totals = new Map<string, number>();
      for (const c of await containers()) totals.set(c.State, (totals.get(c.State) ?? 0) + 1);
      return { unit: 'count', items: [...totals].sort((a, b) => b[1] - a[1]).map(([label, value]) => ({ label, value })) };
    }),
    channel('list:containers', async () => {
      const all = await containers();
      const rank = (c: DockerContainer): number => (c.State === 'running' ? 1 : 0);
      return {
        items: [...all]
          .sort((a, b) => rank(a) - rank(b) || nameOf(a).localeCompare(nameOf(b)))
          .map((c) => ({
            id: c.Id.slice(0, 12),
            title: nameOf(c),
            detail: c.Image,
            value: c.Status,
            status: c.State === 'running' ? (c.Status.includes('unhealthy') ? 'warn' : 'ok') : c.State === 'exited' || c.State === 'dead' ? 'bad' : 'warn',
          })),
      };
    }),
  ]);

  const restart: ActionSpec = {
    name: 'restart',
    title: { en: 'Restart container', ru: 'Перезапустить контейнер' },
    role: 'admin',
    confirm: true,
    params: { type: 'object', required: ['container'], properties: { container: { type: 'string', title: 'Container name or id' } } },
    invalidates: ['list:containers', 'stat:running', 'stat:stopped', 'gauge:running', 'breakdown:states'],
    item: { channel: 'list:containers', param: 'container', field: 'title' },
    async run(params, { dryRun }) {
      const target = String(params.container ?? '');
      if (!target) return { ok: false, message: 'Missing parameter "container"' };
      if (dryRun) return { ok: true, message: 'dry run: request is well-formed' };
      const result = await engine('POST', `/containers/${encodeURIComponent(target)}/restart`);
      cache = undefined;
      if (result.status === 204) return { ok: true };
      const reason = (result.body as { message?: string } | null)?.message;
      return { ok: false, message: reason ?? `HTTP ${result.status}` };
    },
  };

  return { integration, adapter: 'docker', title, channels, actions: new Map([[restart.name, restart]]) };
}

// ───────────── The dashboard itself ─────────────

export function createSystemAdapter(integration: string, title: string, version: string, channelCount: () => number): AdapterInstance {
  const channels = new Map<string, ChannelSpec>([
    channel('health:self', async () => ({ status: 'ok', version }), { refreshMs: 30_000 }),
    channel('stat:uptime', async () => ({ value: Math.round(process.uptime()), unit: 's', label: 'Uptime' }), { refreshMs: 30_000 }),
    channel('stat:memory', async () => ({ value: process.memoryUsage().rss, unit: 'bytes', label: 'Memory' }), { refreshMs: 30_000, history: true }),
    channel('stat:channels', async () => ({ value: channelCount(), unit: 'count', label: 'Polled channels' }), { refreshMs: 30_000 }),
  ]);
  return { integration, adapter: 'system', title, channels, actions: new Map() };
}

export const BUILTIN_ADAPTERS = ['docker', 'system', 'demo'] as const;
