// Общий язык дашборда: контракты данных, схемы конфигурации и типы обмена
// между сервером и интерфейсом. Ничего не знает о конкретных приложениях.
import { z } from 'zod';

// ───────────── Контракты данных ─────────────

export const Status = z.enum(['ok', 'warn', 'bad', 'unknown']);
export type Status = z.infer<typeof Status>;

export const HealthData = z.object({
  status: Status,
  message: z.string().optional(),
  latencyMs: z.number().optional(),
  version: z.string().optional(),
});

export const StatData = z.object({
  value: z.number(),
  unit: z.string().optional(),
  label: z.string().optional(),
  status: Status.optional(),
});

export const GaugeData = z.object({
  value: z.number(),
  max: z.number(),
  unit: z.string().optional(),
  warnAt: z.number().optional(),
  badAt: z.number().optional(),
});

export const TimeseriesData = z.object({
  unit: z.string().optional(),
  points: z.array(z.object({ t: z.number(), v: z.number().nullable() })),
});

export const BreakdownData = z.object({
  unit: z.string().optional(),
  items: z.array(z.object({ label: z.string(), value: z.number() })),
});

export const ListData = z.object({
  items: z.array(
    z.object({
      id: z.string().optional(),
      title: z.string(),
      detail: z.string().optional(),
      status: Status.optional(),
      time: z.string().optional(),
      value: z.string().optional(),
      /** A date the item runs out on (a certificate, a licence): shown as "in N days" and coloured as it gets close. */
      expires: z.string().optional(),
    }),
  ),
});

/** Several items, each with a few load meters — e.g. hosts with CPU, memory and disk. */
export const MetersData = z.object({
  items: z.array(
    z.object({
      id: z.string().optional(),
      title: z.string(),
      detail: z.string().optional(),
      status: Status.optional(),
      meters: z
        .array(
          z.object({
            label: z.string(),
            /** Missing when the source has no reading (a host that is down). */
            value: z.number().nullable().optional(),
            max: z.number().default(100),
            unit: z.string().optional(),
            warnAt: z.number().optional(),
            badAt: z.number().optional(),
          }),
        )
        .max(4),
    }),
  ),
});
export type MetersData = z.infer<typeof MetersData>;

export const contracts = {
  meters: MetersData,
  health: HealthData,
  stat: StatData,
  gauge: GaugeData,
  timeseries: TimeseriesData,
  breakdown: BreakdownData,
  list: ListData,
} as const;

export type ContractKind = keyof typeof contracts;
export const CONTRACT_KINDS = Object.keys(contracts) as ContractKind[];
export const CONTRACT_VERSION = 1;

export type HealthData = z.infer<typeof HealthData>;
export type StatData = z.infer<typeof StatData>;
export type GaugeData = z.infer<typeof GaugeData>;
export type TimeseriesData = z.infer<typeof TimeseriesData>;
export type BreakdownData = z.infer<typeof BreakdownData>;
export type ListData = z.infer<typeof ListData>;

/** Имя канала: «<контракт>:<имя>», например stat:photos. */
export const ChannelName = z
  .string()
  .regex(/^(health|stat|gauge|timeseries|breakdown|list|meters):[a-z0-9][a-z0-9_.-]*$/, 'expected "<contract>:<name>", for example stat:photos');

export function kindOf(channel: string): ContractKind {
  return channel.split(':')[0] as ContractKind;
}

// ───────────── Длительности ─────────────

export const Duration = z.string().regex(/^\d+(ms|s|m|h|d)$/, 'expected a duration such as 15s, 5m or 1h');

const UNIT_MS: Record<string, number> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };

export function parseDuration(value: string): number {
  const m = /^(\d+)(ms|s|m|h|d)$/.exec(value);
  if (!m) throw new Error(`Invalid duration: ${value}`);
  return Number(m[1]) * UNIT_MS[m[2]];
}

// ───────────── Адаптер (YAML) ─────────────

const JsonSchema = z.record(z.string(), z.unknown());

export const HttpRequest = z.object({
  method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']).default('GET'),
  path: z.string().startsWith('/', 'path must start with /'),
  query: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
  headers: z.record(z.string(), z.string()).optional(),
  body: z.unknown().optional(),
});
export type HttpRequest = z.infer<typeof HttpRequest>;

export const ChannelDef = z.object({
  title: z.string().optional(),
  /** One or two sentences for the details view: what the number means and what to do about it. */
  description: z.string().optional(),
  /** Where in the application this is managed: a path such as /containers (joined to the app's link) or a full URL. */
  link: z.string().optional(),
  /** What the value is (cpu, memory, disk, uptime, updates, …) — see METRIC_TYPES. Brings shared help, thresholds and history. */
  metric: z.string().optional(),
  refresh: Duration.default('30s'),
  minRefresh: Duration.optional(),
  /** Keep numeric history. When omitted, the metric type decides (cpu, memory, disk… are recorded). */
  history: z.boolean().optional(),
  /** Health channels only: any answer below HTTP 500 counts as "reachable" (e.g. a 401 login wall). */
  anyStatus: z.boolean().default(false),
  params: JsonSchema.optional(),
  request: HttpRequest,
  map: z.unknown(),
});
export type ChannelDef = z.infer<typeof ChannelDef>;

const LocalizedText = z.union([z.string(), z.record(z.string(), z.string())]);
export type LocalizedText = z.infer<typeof LocalizedText>;

export const ActionDef = z.object({
  title: LocalizedText,
  contract: z.literal('action.trigger').default('action.trigger'),
  role: z.enum(['admin', 'user']).default('admin'),
  confirm: z.boolean().default(false),
  params: JsonSchema.optional(),
  steps: z
    .array(z.object({ request: HttpRequest, success: z.string().optional() }))
    .min(1, 'at least one step is required'),
  invalidates: z.array(z.string()).default([]),
  /** Makes this a per-row action of a list channel: `param` is filled from the row's `field`. */
  item: z.object({ channel: z.string(), param: z.string(), field: z.enum(['id', 'title']).default('id') }).optional(),
});
export type ActionDef = z.infer<typeof ActionDef>;

// ───────────── Layout of an application's page ─────────────
// By default the page arranges itself. `page` — in an adapter, or in one app's app.yaml,
// which wins — says what goes where instead of leaving it to the automatic rules:
//
//   page:
//     summary: [health:api, stat:proxy-hosts, stat:certificates]   # the strip of numbers, in order
//     main:    [list:proxy-hosts]                                   # main column, top to bottom
//     rail:    [list:certificates, breakdown:hosts]                 # side column
//     hide:    [stat:streams]
//
// An entry is a channel name, or an object when it needs parameters or another look:
//     - { channel: "stat:cpu", params: { system: my-server }, type: chart, title: Server CPU, height: 220 }
// Channels that are not mentioned are still placed automatically, after the listed ones.

export const PageItem = z.union([
  z.string(),
  z.object({
    channel: z.string(),
    type: z.enum(['stat', 'gauge', 'chart', 'list', 'health', 'breakdown', 'meters']).optional(),
    title: z.string().optional(),
    params: z.record(z.string(), z.unknown()).default({}),
    period: Duration.optional(),
    /** Card height in pixels (main and rail only). */
    height: z.number().int().min(60).max(1200).optional(),
  }),
]);
export type PageItem = z.infer<typeof PageItem>;

export const PageLayout = z.object({
  summary: z.array(PageItem).optional(),
  main: z.array(PageItem).optional(),
  rail: z.array(PageItem).optional(),
  hide: z.array(z.string()).default([]),
});
export type PageLayout = z.infer<typeof PageLayout>;

export const AdapterManifest = z.object({
  page: PageLayout.optional(),
  adapter: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'lowercase letters, digits and hyphens only'),
  title: z.string().optional(),
  contract: z.number().int().default(CONTRACT_VERSION),
  icon: z.string().optional(),
  config: JsonSchema.optional(),
  http: z.object({
    baseUrl: z.string(),
    headers: z.record(z.string(), z.string()).optional(),
    timeout: Duration.default('10s'),
    /** Optional sign-in step: its token is available to every other request as {{auth.token}}. */
    login: z
      .object({
        request: HttpRequest,
        /** JSONPath to the token in the login response. */
        token: z.string().startsWith('$', 'expected a JSONPath such as $.token'),
        ttl: Duration.default('1h'),
      })
      .optional(),
  }),
  channels: z.record(ChannelName, ChannelDef).default({}),
  actions: z.record(z.string().regex(/^[a-z0-9][a-z0-9-]*$/), ActionDef).default({}),
});
export type AdapterManifest = z.infer<typeof AdapterManifest>;

// ───────────── Конфигурация ─────────────

export const Integration = z.object({
  adapter: z.string(),
  title: z.string().optional(),
  icon: z.string().optional(),
  link: z.string().optional(),
  enabled: z.boolean().default(true),
  /** Layout hints for the automatic page (which channels lead, which sit aside). Ignored once `widgets` is set. */
  page: PageLayout.optional(),
  /** Group the app is listed under in the Applications menu. */
  group: z.string().optional(),
  /** The app's own page: widgets on a grid, exactly as on a dashboard. Written by "Edit layout". */
  widgets: z.array(z.lazy((): z.ZodTypeAny => Widget)).optional(),
  config: z.record(z.string(), z.unknown()).default({}),
});
export type Integration = z.infer<typeof Integration>;

export const IntegrationsFile = z.object({ integrations: z.record(z.string().regex(/^[a-z0-9][a-z0-9-]*$/), Integration).default({}) });

export const WIDGET_TYPES = ['stat', 'gauge', 'chart', 'list', 'health', 'breakdown', 'meters', 'action'] as const;
export type WidgetType = (typeof WIDGET_TYPES)[number];

/** Какой контракт нужен виджету. chart строится по истории stat/gauge или по каналу timeseries. */
export const WIDGET_REQUIRES: Record<WidgetType, ContractKind[]> = {
  stat: ['stat'],
  gauge: ['gauge'],
  chart: ['stat', 'gauge', 'timeseries'],
  list: ['list'],
  health: ['health'],
  breakdown: ['breakdown'],
  meters: ['meters'],
  action: [],
};

/** One threshold step: when the value matches, the widget takes this level. Later rules win. */
export const ThresholdRule = z
  .object({
    gte: z.number().optional(),
    gt: z.number().optional(),
    lte: z.number().optional(),
    lt: z.number().optional(),
    eq: z.union([z.number(), z.string()]).optional(),
    level: z.enum(['ok', 'warn', 'bad']),
  })
  .refine((rule) => ['gte', 'gt', 'lte', 'lt', 'eq'].some((key) => rule[key as 'gte'] !== undefined), {
    message: 'a threshold needs one of gte, gt, lte, lt or eq',
  });
export type ThresholdRule = z.infer<typeof ThresholdRule>;

/** Level of a value under a list of threshold rules, or undefined when none applies. */
export function evaluateThresholds(value: number | string | null | undefined, rules: ThresholdRule[] | undefined): 'ok' | 'warn' | 'bad' | undefined {
  if (value === null || value === undefined || !rules) return undefined;
  let level: 'ok' | 'warn' | 'bad' | undefined;
  for (const rule of rules) {
    const number = typeof value === 'number' ? value : Number.NaN;
    const hit =
      (rule.eq === undefined || rule.eq === value || String(rule.eq) === String(value)) &&
      (rule.gte === undefined || number >= rule.gte) &&
      (rule.gt === undefined || number > rule.gt) &&
      (rule.lte === undefined || number <= rule.lte) &&
      (rule.lt === undefined || number < rule.lt);
    if (hit) level = rule.level;
  }
  return level;
}

// ───────────── Metric types ─────────────
// What a number *is*, independent of which application reports it. A channel tagged
// `metric: cpu` gets the same explanation, default thresholds, history and details view
// whether it comes from Beszel, Docker or anything else.

export interface MetricType {
  icon: string;
  unit?: string;
  /** Keep history for charts unless the channel says otherwise. */
  history?: boolean;
  /** Used when the widget defines no thresholds of its own. */
  thresholds?: ThresholdRule[];
}

export const METRIC_TYPES: Record<string, MetricType> = {
  cpu: { icon: 'cpu', unit: 'percent', history: true, thresholds: [{ gte: 80, level: 'warn' }, { gte: 95, level: 'bad' }] },
  memory: { icon: 'chart', unit: 'percent', history: true, thresholds: [{ gte: 80, level: 'warn' }, { gte: 92, level: 'bad' }] },
  disk: { icon: 'database', unit: 'percent', history: true, thresholds: [{ gte: 85, level: 'warn' }, { gte: 95, level: 'bad' }] },
  temperature: { icon: 'alert', history: true, thresholds: [{ gte: 70, level: 'warn' }, { gte: 85, level: 'bad' }] },
  uptime: { icon: 'clock', unit: 's' },
  latency: { icon: 'clock', unit: 'ms', history: true },
  storage: { icon: 'database', unit: 'bytes', history: true },
  containers: { icon: 'box', unit: 'count', history: true },
  stopped: { icon: 'power', unit: 'count', history: true, thresholds: [{ gte: 1, level: 'warn' }] },
  updates: { icon: 'refresh', unit: 'count', history: true, thresholds: [{ gte: 1, level: 'warn' }] },
  errors: { icon: 'alert', unit: 'count', history: true, thresholds: [{ gte: 1, level: 'warn' }] },
  alerts: { icon: 'alert', unit: 'count', history: true, thresholds: [{ gte: 1, level: 'bad' }] },
};

export function metricType(name: string | undefined): MetricType | undefined {
  return name ? METRIC_TYPES[name] : undefined;
}

export const Widget = z
  .object({
    id: z.string(),
    type: z.enum(WIDGET_TYPES),
    title: z.string().optional(),
    source: z.string().regex(/^[a-z0-9-]+\.[a-z]+:[a-z0-9_.-]+$/, 'expected "<integration>.<channel>", for example docker.stat:running').optional(),
    action: z.string().regex(/^[a-z0-9-]+\.[a-z0-9-]+$/, 'expected "<integration>.<action>"').optional(),
    params: z.record(z.string(), z.unknown()).default({}),
    /** Colour rules for the widget's value, e.g. [{ gte: 80, level: warn }, { gte: 90, level: bad }]. */
    thresholds: z.array(ThresholdRule).default([]),
    /** Where the widget's "open" button leads; defaults to the app's own link. */
    link: z.string().optional(),
    refresh: Duration.optional(),
    period: Duration.default('24h'),
    layout: z.object({
      x: z.number().int().min(0),
      y: z.number().int().min(0),
      w: z.number().int().min(1).default(1),
      h: z.number().int().min(1).default(1),
    }),
  })
  .superRefine((w, ctx) => {
    if (w.type === 'action' && !w.action) ctx.addIssue({ code: 'custom', message: 'an action widget needs the "action" field' });
    if (w.type !== 'action' && !w.source) ctx.addIssue({ code: 'custom', message: `a ${w.type} widget needs the "source" field` });
  });
export type Widget = z.infer<typeof Widget>;

export const Workspace = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  title: z.string(),
  icon: z.string().default('folder'),
  columns: z.number().int().min(1).max(12).default(4),
  tree: z
    .array(z.object({ group: z.string(), items: z.array(z.string()).default([]) }))
    .default([]),
  widgets: z.array(Widget).default([]),
});
export type Workspace = z.infer<typeof Workspace>;

export const Settings = z.object({
  defaultTheme: z.string().default('clay'),
  /** Interface language tag (en, ru, de, …); an unknown one falls back to English. */
  language: z.string().default('en'),
  refresh: z.object({ default: Duration.default('30s') }).prefault({}),
  history: z
    .object({
      rawHours: z.number().int().min(1).default(48),
      fiveMinuteDays: z.number().int().min(1).default(30),
      hourlyDays: z.number().int().min(1).default(365),
    })
    .prefault({}),
  actions: z.object({ enabled: z.boolean().default(false) }).prefault({}),
  /** Brand icons: `remote` lets the server download missing ones from the public icon sets (once, then cached). */
  icons: z.object({ remote: z.boolean().default(true) }).prefault({}),
  /** Allows changing keys, adapters and connection settings from the web UI. */
  editing: z.object({ enabled: z.boolean().default(false) }).prefault({}),
});
export type Settings = z.infer<typeof Settings>;

export const THEME_TOKENS = [
  'bg', 'card', 'inset', 'line', 'line2', 'chip', 'line3', 'tx', 'tx2', 'mu',
  'accent', 'onaccent', 'd1', 'd2', 'd3', 'd4',
  'ok', 'warn', 'bad', 'okbg', 'oktx', 'warnbg', 'warntx', 'badbg', 'badtx', 'okdim',
] as const;

const Color = z.string().regex(/^#[0-9a-fA-F]{3,8}$/, 'expected a colour such as #RRGGBB');

export const ThemeFile = z.object({
  name: z.string(),
  mode: z.enum(['dark', 'light']).default('dark'),
  tokens: z.object(Object.fromEntries(THEME_TOKENS.map((k) => [k, Color])) as Record<(typeof THEME_TOKENS)[number], typeof Color>),
});
export type Theme = z.infer<typeof ThemeFile> & { id: string };

// ───────────── Обмен сервер ↔ интерфейс ─────────────

/** Ключ подписки на канал: источник плюс параметры в стабильном порядке. */
export function channelKey(source: string, params?: Record<string, unknown>): string {
  const keys = params ? Object.keys(params).sort() : [];
  if (keys.length === 0) return source;
  return `${source}?${JSON.stringify(Object.fromEntries(keys.map((k) => [k, params![k]])))}`;
}

export interface ChannelState {
  key: string;
  source: string;
  kind: ContractKind;
  intervalMs: number;
  /** Последние успешно полученные данные (уже проверенные по контракту). */
  data?: unknown;
  /** Время последнего успеха, мс. */
  at?: number;
  error?: string;
  errorAt?: number;
}

export interface ChannelInfo {
  name: string;
  kind: ContractKind;
  title?: string;
  description?: string;
  link?: string;
  metric?: string;
  /** Default polling interval of the channel, ms. */
  refreshMs: number;
  history: boolean;
  needsParams: boolean;
}

export interface ActionInfo {
  name: string;
  title: LocalizedText;
  confirm: boolean;
  role: 'admin' | 'user';
  params?: Record<string, unknown>;
  /** Channels this action changes — it is offered wherever one of them is shown. */
  invalidates: string[];
  item?: { channel: string; param: string; field: 'id' | 'title' };
}

export interface IntegrationInfo {
  id: string;
  adapter: string;
  title: string;
  icon?: string;
  link?: string;
  /** True when the app lives in its own folder (config/apps/<id>) and can be edited from the UI. */
  editable: boolean;
  /** Group in the Applications menu. */
  group: string;
  /** The app's page: its widgets on a grid of `columns` cells. */
  widgets: Widget[];
  columns: number;
  /** True when the page comes from app.yaml rather than being laid out automatically. */
  customLayout: boolean;
  channels: ChannelInfo[];
  actions: ActionInfo[];
}

/** A secret an app refers to as ${NAME}. Values are write-only and never leave the server. */
export interface SecretInfo {
  name: string;
  set: boolean;
  /** "app" = the app's own .env file, "env" = the container environment. */
  source: 'app' | 'env' | null;
}

export type AdapterSource = 'local' | 'shared' | 'preset' | 'builtin' | 'none';

/** One setting of an adapter, taken from its `config` JSON Schema; drives the "New app" form. */
export interface ConfigField {
  name: string;
  title?: string;
  secret: boolean;
  required: boolean;
  format?: string;
}

export interface AdapterOption {
  id: string;
  title: string;
  icon?: string;
  source: AdapterSource;
  fields: ConfigField[];
}

export interface NewAppRequest {
  id: string;
  adapter: string;
  title?: string;
  link?: string;
  /** Group in the Applications menu. */
  group?: string;
  /** Plain settings, written to app.yaml. */
  config: Record<string, string>;
  /** Secret settings by field name; written to the app's .env and referenced from app.yaml. */
  secrets: Record<string, string>;
}

/** apiKey → API_KEY: the .env variable a secret field is stored under. */
export function secretVariable(field: string): string {
  return field.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[^A-Za-z0-9]+/g, '_').toUpperCase();
}

/** Everything the UI edits for one app: config/apps/<id>/{app.yaml, adapter.yaml, .env}. */
export interface AppDocument {
  id: string;
  appYaml: string;
  adapterId: string;
  adapterSource: AdapterSource;
  adapterYaml: string;
  secrets: SecretInfo[];
}

export interface ConfigIssue {
  file: string;
  message: string;
  /** "setup" = something the owner still has to fill in (shown on that app only), not a broken file. */
  kind?: 'setup';
  /** App the issue belongs to, when there is one. */
  app?: string;
  /** For setup issues: the name of the missing secret. */
  secret?: string;
}

export interface Bootstrap {
  version: string;
  /** Changes whenever the server is rebuilt or restarted; an open page reloads itself to pick up the new interface. */
  build: string;
  settings: Settings;
  themes: Theme[];
  workspaces: Workspace[];
  integrations: IntegrationInfo[];
  issues: ConfigIssue[];
}

export interface CheckResult {
  integration: string;
  adapter: string;
  target: string;
  kind: 'channel' | 'action' | 'manifest';
  ok: boolean;
  skipped?: boolean;
  ms?: number;
  message?: string;
  sample?: unknown;
}

export function localized(text: LocalizedText | undefined, lang: string, fallback = ''): string {
  if (text === undefined) return fallback;
  if (typeof text === 'string') return text;
  return text[lang] ?? text.en ?? Object.values(text)[0] ?? fallback;
}
