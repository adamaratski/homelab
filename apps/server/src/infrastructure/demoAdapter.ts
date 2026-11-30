// The `demo` adapter: invented but believable data, so the dashboard can be tried (and
// photographed) without a single real service. Every number is a function of the clock,
// which lets the past be filled in as well: charts are complete from the first minute.
import { type ContractKind, kindOf, metricType } from '@homelab/contracts';
import type { AdapterInstance, ChannelSpec, MetricStore, Params } from '../domain/adapter';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** A repeatable pseudo-random number in 0..1 for a whole-number seed. */
function noise(seed: number): number {
  const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

/** A smooth daily wave with a little jitter and an occasional spike. */
function wave(t: number, base: number, swing: number, salt: number, options: { spike?: number; step?: number } = {}): number {
  const step = options.step ?? 5 * MINUTE;
  const slot = Math.floor(t / step);
  const daily = Math.sin((2 * Math.PI * (t % DAY)) / DAY - Math.PI / 2);
  const slow = Math.sin((2 * Math.PI * t) / (3.3 * HOUR) + salt);
  const jitter = (noise(slot + salt * 1000) - 0.5) * swing * 0.35;
  const spike = options.spike && noise(Math.floor(t / (20 * MINUTE)) + salt * 77) > 0.94 ? options.spike * noise(slot + salt) : 0;
  return base + daily * swing * 0.6 + slow * swing * 0.25 + jitter + spike;
}

/** A total that only grows, e.g. photos in a library. */
const growing = (t: number, start: number, perDay: number): number => Math.round(start + ((t - Date.UTC(2025, 0, 1)) / DAY) * perDay);

const round = (value: number, digits = 1): number => Number(value.toFixed(digits));
const clamp = (value: number, low: number, high: number): number => Math.min(Math.max(value, low), high);
const GB = 1024 ** 3;

interface DemoChannel {
  name: string;
  title: string;
  description?: string;
  metric?: string;
  history?: boolean;
  /** The number at a moment in time, for channels that have one; used for the live value and the back-filled history. */
  at?: (t: number) => number;
  data: (t: number) => unknown;
}

const number = (name: string, title: string, at: (t: number) => number, extra: { unit?: string; max?: number; metric?: string; description?: string; history?: boolean } = {}): DemoChannel => ({
  name,
  title,
  metric: extra.metric,
  description: extra.description,
  history: extra.history ?? true,
  at,
  data: (t) => ({ value: at(t), unit: extra.unit, label: title, ...(extra.max !== undefined ? { max: extra.max } : {}) }),
});

const health = (name: string, title: string, version: string, salt: number): DemoChannel => ({
  name,
  title,
  at: () => 1,
  data: (t) => ({ status: 'ok', version, latencyMs: Math.round(wave(t, 14, 8, salt)) }),
});

const cpu = (salt: number, base = 22) => (t: number) => round(clamp(wave(t, base, 16, salt, { spike: 45 }), 1, 100));
const memoryOf = (salt: number, base: number) => (t: number) => round(clamp(wave(t, base, 6, salt), 5, 99));

const PROFILES: Record<string, { page?: AdapterInstance['page']; channels: DemoChannel[] }> = {
  // One machine and the fleet around it.
  server: {
    page: {
      summary: ['health:agent', 'stat:cpu', 'gauge:memory', 'gauge:disk', 'stat:temperature', 'stat:uptime'],
      main: ['meters:systems', { channel: 'stat:cpu', type: 'chart', period: '24h', height: 260, params: {} }],
      rail: ['list:services'],
      hide: [],
    },
    channels: [
      health('health:agent', 'Agent', '0.12.3', 1),
      number('stat:cpu', 'CPU', cpu(1), { unit: 'percent', metric: 'cpu' }),
      number('gauge:memory', 'Memory', memoryOf(2, 61), { unit: 'percent', max: 100, metric: 'memory' }),
      number('gauge:disk', 'Disk', (t) => round(clamp(47 + ((t % (30 * DAY)) / (30 * DAY)) * 6, 0, 100)), { unit: 'percent', max: 100, metric: 'disk' }),
      number('stat:temperature', 'Temperature', (t) => round(wave(t, 48, 9, 3)), { unit: '°C', metric: 'temperature' }),
      number('stat:uptime', 'Uptime', (t) => Math.round((t - Date.UTC(2025, 8, 14)) / 1000), { unit: 's', metric: 'uptime', history: false }),
      number('stat:network', 'Network', (t) => Math.round(clamp(wave(t, 18, 14, 4, { spike: 60 }), 0.5, 200) * 1024 * 1024), { unit: 'bytes', description: 'Bytes sent and received per second across all interfaces.' }),
      {
        name: 'meters:systems',
        title: 'Systems load',
        data: (t) => ({
          items: [
            { id: 'atlas', title: 'atlas', detail: 'mini PC · 8 cores', salt: 1, memory: 61, disk: 49 },
            { id: 'vega', title: 'vega', detail: 'NAS · 4 cores', salt: 5, memory: 38, disk: 72 },
            { id: 'orion', title: 'orion', detail: 'ARM board · 8 cores', salt: 9, memory: 54, disk: 33 },
            { id: 'lyra', title: 'lyra', detail: 'VPS · 2 cores', salt: 13, memory: 71, disk: 58 },
          ].map((host) => ({
            id: host.id,
            title: host.title,
            detail: host.detail,
            status: 'ok',
            meters: [
              { label: 'CPU', value: cpu(host.salt, 18 + host.salt)(t), max: 100, unit: 'percent', warnAt: 80, badAt: 95 },
              { label: 'Mem', value: memoryOf(host.salt + 1, host.memory)(t), max: 100, unit: 'percent', warnAt: 85, badAt: 95 },
              { label: 'Disk', value: host.disk, max: 100, unit: 'percent', warnAt: 80, badAt: 92 },
            ],
          })),
        }),
      },
      {
        name: 'list:services',
        title: 'Services',
        data: () => ({
          items: [
            { id: 'ssh', title: 'sshd', detail: 'active · since 14 Sep', status: 'ok' },
            { id: 'docker', title: 'docker', detail: 'active · 31 containers', status: 'ok' },
            { id: 'backup', title: 'backup.timer', detail: 'last run 03:00 · 12 min', status: 'ok' },
            { id: 'smart', title: 'smartd', detail: '1 disk reports reallocated sectors', status: 'warn' },
          ],
        }),
      },
    ],
  },

  // A photo and video library.
  media: {
    page: {
      summary: ['health:server', 'stat:photos', 'stat:videos', 'stat:storage', 'stat:queue'],
      main: [
        { channel: 'stat:storage', type: 'chart', period: '7d', height: 260, params: {} },
        'list:recent',
      ],
      rail: ['breakdown:users', 'breakdown:types'],
      hide: [],
    },
    channels: [
      health('health:server', 'Server', '2.4.1', 21),
      number('stat:photos', 'Photos', (t) => growing(t, 38_400, 21), { unit: 'count' }),
      number('stat:videos', 'Videos', (t) => growing(t, 1_260, 0.6), { unit: 'count' }),
      number('stat:storage', 'Storage', (t) => growing(t, 412 * GB, 0.19 * GB), { unit: 'bytes', metric: 'storage' }),
      number('stat:queue', 'Jobs in queue', (t) => Math.max(0, Math.round(wave(t, 3, 9, 22, { spike: 40 }))), { unit: 'count', description: 'Thumbnails, transcodes and face recognition waiting to run.' }),
      {
        name: 'breakdown:users',
        title: 'Storage by user',
        data: () => ({ unit: 'bytes', items: [{ label: 'anna', value: 214 * GB }, { label: 'mark', value: 131 * GB }, { label: 'family', value: 58 * GB }, { label: 'guest', value: 9 * GB }] }),
      },
      {
        name: 'breakdown:types',
        title: 'By type',
        data: () => ({ unit: 'count', items: [{ label: 'JPEG', value: 29_800 }, { label: 'HEIC', value: 7_900 }, { label: 'RAW', value: 2_100 }, { label: 'Video', value: 1_480 }] }),
      },
      {
        name: 'list:recent',
        title: 'Recent albums',
        data: () => ({
          items: [
            { id: 'a1', title: 'Autumn in the mountains', detail: '184 items · anna', value: '3.1 GB', status: 'ok' },
            { id: 'a2', title: 'Workshop build log', detail: '67 items · mark', value: '1.4 GB', status: 'ok' },
            { id: 'a3', title: 'Birthday', detail: '212 items · family', value: '5.8 GB', status: 'ok' },
            { id: 'a4', title: 'Scanned documents', detail: '39 items · anna', value: '210 MB', status: 'ok' },
            { id: 'a5', title: 'Garden timelapse', detail: '12 items · mark', value: '9.6 GB', status: 'warn' },
          ],
        }),
      },
    ],
  },

  // A reverse proxy in front of everything.
  proxy: {
    page: {
      summary: ['health:api', 'stat:hosts', 'stat:requests', 'stat:errors', 'stat:latency'],
      main: [{ channel: 'stat:requests', type: 'chart', period: '24h', height: 260, params: {} }, 'list:hosts'],
      rail: ['list:certificates', 'breakdown:status'],
      hide: [],
    },
    channels: [
      health('health:api', 'API', '2.12.6', 31),
      number('stat:hosts', 'Proxy hosts', () => 18, { unit: 'count', history: false }),
      number('stat:requests', 'Requests per minute', (t) => Math.round(clamp(wave(t, 240, 190, 32, { spike: 420 }), 12, 2000)), { unit: 'count', description: 'Requests passing through the proxy, per minute.' }),
      number('stat:errors', 'Errors (5xx)', (t) => Math.max(0, Math.round(wave(t, 0.4, 2.2, 33, { spike: 9 }))), { unit: 'count', metric: 'errors' }),
      number('stat:latency', 'Median latency', (t) => Math.round(clamp(wave(t, 42, 22, 34, { spike: 120 }), 6, 900)), { unit: 'ms', metric: 'latency' }),
      {
        name: 'breakdown:status',
        title: 'Responses',
        data: () => ({ unit: 'count', items: [{ label: '2xx', value: 91_300 }, { label: '3xx', value: 6_200 }, { label: '4xx', value: 2_900 }, { label: '5xx', value: 140 }] }),
      },
      {
        name: 'list:hosts',
        title: 'Proxy hosts',
        data: () => ({
          items: [
            { id: 'h1', title: 'photos.example.com', detail: 'http://192.168.1.10:2283', status: 'ok' },
            { id: 'h2', title: 'docs.example.com', detail: 'http://192.168.1.10:8000', status: 'ok' },
            { id: 'h3', title: 'home.example.com', detail: 'http://192.168.1.10:8123', status: 'ok' },
            { id: 'h4', title: 'git.example.com', detail: 'http://192.168.1.10:3000', status: 'ok' },
            { id: 'h5', title: 'status.example.com', detail: 'http://192.168.1.10:3001', status: 'ok' },
            { id: 'h6', title: 'old-wiki.example.com', detail: 'http://192.168.1.10:8081', status: 'bad' },
          ],
        }),
      },
      {
        name: 'list:certificates',
        title: 'Certificates',
        data: (t) => {
          const inDays = (days: number): string => new Date(t + days * DAY).toISOString();
          return {
            items: [
              { id: 'c1', title: '*.example.com', detail: "Let's Encrypt", expires: inDays(71), status: 'ok' },
              { id: 'c2', title: 'git.example.com', detail: "Let's Encrypt", expires: inDays(23), status: 'ok' },
              { id: 'c3', title: 'old-wiki.example.com', detail: "Let's Encrypt", expires: inDays(6), status: 'warn' },
            ],
          };
        },
      },
    ],
  },

  // A container host.
  containers: {
    page: {
      summary: ['health:engine', 'gauge:running', 'stat:stopped', 'stat:updates', 'stat:images'],
      main: ['list:containers'],
      rail: ['breakdown:states', 'breakdown:stacks'],
      hide: [],
    },
    channels: [
      health('health:engine', 'Engine', '28.3.2', 41),
      number('gauge:running', 'Running', (t) => 29 + (noise(Math.floor(t / (6 * HOUR)) + 5) > 0.7 ? 1 : 0), { unit: 'count', max: 31, metric: 'containers' }),
      number('stat:stopped', 'Stopped', (t) => 2 - (noise(Math.floor(t / (6 * HOUR)) + 5) > 0.7 ? 1 : 0), { unit: 'count', metric: 'stopped' }),
      number('stat:updates', 'Image updates', (t) => 3 + Math.floor(noise(Math.floor(t / DAY) + 3) * 5), { unit: 'count', metric: 'updates' }),
      number('stat:images', 'Images', () => 47, { unit: 'count', history: false }),
      { name: 'breakdown:states', title: 'Container states', data: () => ({ unit: 'count', items: [{ label: 'running', value: 29 }, { label: 'exited', value: 2 }] }) },
      {
        name: 'breakdown:stacks',
        title: 'By stack',
        data: () => ({ unit: 'count', items: [{ label: 'media', value: 9 }, { label: 'monitoring', value: 7 }, { label: 'home', value: 6 }, { label: 'dev', value: 5 }, { label: 'other', value: 4 }] }),
      },
      {
        name: 'list:containers',
        title: 'Containers',
        data: () => ({
          items: [
            ['photos-server', 'ghcr.io/example/photos:2.4.1', 'Up 6 days (healthy)', 'ok'],
            ['photos-ml', 'ghcr.io/example/photos-ml:2.4.1', 'Up 6 days (healthy)', 'ok'],
            ['postgres', 'postgres:17-alpine', 'Up 3 weeks (healthy)', 'ok'],
            ['redis', 'redis:8-alpine', 'Up 3 weeks', 'ok'],
            ['proxy', 'example/proxy:2.12.6', 'Up 3 weeks', 'ok'],
            ['grafana', 'grafana/grafana:12.1', 'Up 9 days', 'ok'],
            ['prometheus', 'prom/prometheus:v3.5', 'Up 9 days', 'ok'],
            ['home-automation', 'example/home:2025.11', 'Up 2 days', 'ok'],
            ['mqtt', 'eclipse-mosquitto:2', 'Up 3 weeks', 'ok'],
            ['git', 'example/git:1.24', 'Up 12 days', 'ok'],
            ['paperless', 'example/paperless:2.18', 'Up 4 hours (unhealthy)', 'warn'],
            ['old-wiki', 'example/wiki:1.9', 'Exited (1) 2 days ago', 'bad'],
            ['backup-job', 'example/backup:3', 'Exited (0) 9 hours ago', 'warn'],
          ].map(([title, detail, value, status]) => ({ id: title, title, detail, value, status })),
        }),
      },
    ],
  },

  // A smart home.
  home: {
    page: {
      summary: ['health:core', 'stat:temperature', 'stat:humidity', 'stat:power', 'stat:lights-on'],
      main: [
        { channel: 'stat:power', type: 'chart', period: '24h', height: 260, params: {} },
        { channel: 'stat:temperature', type: 'chart', period: '24h', height: 260, params: {} },
      ],
      rail: ['list:rooms', 'breakdown:energy'],
      hide: [],
    },
    channels: [
      health('health:core', 'Core', '2025.11.3', 51),
      number('stat:temperature', 'Living room', (t) => round(wave(t, 21.4, 1.8, 52)), { unit: '°C' }),
      number('stat:humidity', 'Humidity', (t) => Math.round(wave(t, 46, 7, 53)), { unit: 'percent' }),
      number('stat:power', 'Power draw', (t) => Math.round(clamp(wave(t, 620, 380, 54, { spike: 1900 }), 140, 4200)), { unit: 'W', description: 'Electricity the whole house is drawing right now.' }),
      number('stat:lights-on', 'Lights on', (t) => {
        const hour = new Date(t).getUTCHours();
        return hour >= 17 || hour < 1 ? 4 + Math.floor(noise(Math.floor(t / HOUR)) * 5) : Math.floor(noise(Math.floor(t / HOUR)) * 2);
      }, { unit: 'count' }),
      {
        name: 'list:rooms',
        title: 'Rooms',
        data: (t) => ({
          items: [
            { id: 'r1', title: 'Living room', detail: `${round(wave(t, 21.4, 1.8, 52))} °C · 2 lights on`, status: 'ok' },
            { id: 'r2', title: 'Kitchen', detail: `${round(wave(t, 22.1, 1.5, 55))} °C · 1 light on`, status: 'ok' },
            { id: 'r3', title: 'Bedroom', detail: `${round(wave(t, 19.2, 1.2, 56))} °C · lights off`, status: 'ok' },
            { id: 'r4', title: 'Garage', detail: 'door open for 42 min', status: 'warn' },
          ],
        }),
      },
      {
        name: 'breakdown:energy',
        title: 'Energy today',
        data: () => ({ unit: 'kWh', items: [{ label: 'Heating', value: 6.8 }, { label: 'Kitchen', value: 3.1 }, { label: 'Server rack', value: 2.4 }, { label: 'Lights', value: 1.2 }, { label: 'Other', value: 1.9 }] }),
      },
    ],
  },
};

export const DEMO_PROFILES = Object.keys(PROFILES);

export function createDemoAdapter(integration: string, title: string, config: Record<string, unknown>): AdapterInstance {
  const profile = PROFILES[String(config.profile ?? 'server')] ?? PROFILES.server;
  const channels = new Map<string, ChannelSpec>(
    profile.channels.map((item) => {
      const kind: ContractKind = kindOf(item.name);
      const spec: ChannelSpec = {
        name: item.name,
        kind,
        title: item.title,
        description: item.description,
        metric: item.metric,
        refreshMs: 15_000,
        minRefreshMs: 5000,
        history: kind === 'health' ? false : (item.history ?? metricType(item.metric)?.history ?? false),
        needsParams: false,
        fetch: async (_params: Params) => item.data(Date.now()),
      };
      return [item.name, spec];
    }),
  );
  return { integration, adapter: 'demo', title, page: profile.page, channels, actions: new Map() };
}

/** Writes the last week of every demo number into the store, so charts are full from the first start. */
export function backfillDemo(store: MetricStore, integration: string, config: Record<string, unknown>, now = Date.now()): void {
  const profile = PROFILES[String(config.profile ?? 'server')] ?? PROFILES.server;
  const step = 5 * MINUTE;
  const start = Math.floor((now - 7 * DAY) / step) * step;
  for (const item of profile.channels) {
    const kind = kindOf(item.name);
    if (!item.at || (kind !== 'health' && item.history === false)) continue;
    for (let t = start; t < now; t += step) store.record(`${integration}.${item.name}`, t, item.at(t));
  }
}
