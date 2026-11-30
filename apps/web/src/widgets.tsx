// Widgets depend on contracts only: any channel that fulfils the contract can feed them.
import { type CSSProperties, type ReactElement, useCallback, useState } from 'react';
import {
  parseDuration,
  type BreakdownData,
  type ChannelInfo,
  type ChannelState,
  type GaugeData,
  type HealthData,
  type IntegrationInfo,
  type ListData,
  type MetersData,
  type StatData,
  type Status,
  type ThresholdRule,
  evaluateThresholds,
  metricType,
  type TimeseriesData,
  type Widget,
  WIDGET_REQUIRES,
  channelKey,
  localized,
} from '@homelab/contracts';
import { refreshChannel, runAction, useApp, useHistory } from './api';
import { AppIcon } from './appIcon';
import { WidgetDetails } from './details';
import type { MessageKey } from './i18n';
import { HistoryChart } from './chart';
import { formatAgo, formatValue } from './format';
import { Icon } from './icons';

type Point = TimeseriesData['points'][number];

const STATUS_COLOR: Record<Status, string> = { ok: 'var(--ok)', warn: 'var(--warn)', bad: 'var(--bad)', unknown: 'var(--mu)' };
const SERIES = ['var(--d1)', 'var(--d2)', 'var(--d3)', 'var(--d4)', 'var(--mu)'];

function resolve(boot: { integrations: IntegrationInfo[] }, reference: string): { integration?: IntegrationInfo; name: string } {
  const dot = reference.indexOf('.');
  return { integration: boot.integrations.find((i) => i.id === reference.slice(0, dot)), name: reference.slice(dot + 1) };
}

// ───────────── Chart primitives ─────────────

/** Line/area chart; null points break the line so gaps stay visible. */
function Spark({ points, color, fill, marks = [] }: { points: Point[]; color: string; fill?: boolean; marks?: { v: number; color: string }[] }): ReactElement | null {
  const values = points.map((p) => p.v).filter((v): v is number => v !== null);
  if (values.length === 0) return null;
  // Threshold lines are part of the scale, so the chart shows how much headroom is left.
  const min = Math.min(...values, ...marks.map((m) => m.v));
  const max = Math.max(...values, ...marks.map((m) => m.v));
  const range = max - min || 1;
  const x = (i: number): number => (points.length === 1 ? 50 : (i / (points.length - 1)) * 100);
  const y = (v: number): number => 92 - ((v - min) / range) * 84;
  const segments: { i: number; v: number }[][] = [];
  let current: { i: number; v: number }[] = [];
  points.forEach((p, i) => {
    if (p.v === null) {
      if (current.length) segments.push(current);
      current = [];
    } else current.push({ i, v: p.v });
  });
  if (current.length) segments.push(current);
  return (
    <svg className="spark" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      {marks.map((mark) => (
        <line key={`${mark.v}-${mark.color}`} x1="0" x2="100" y1={y(mark.v)} y2={y(mark.v)} stroke={mark.color} strokeWidth={1} strokeDasharray="3 4" opacity={0.7} vectorEffect="non-scaling-stroke" />
      ))}
      {segments.map((segment, index) => {
        const line = segment.map((p, n) => `${n ? 'L' : 'M'}${x(p.i).toFixed(2)} ${y(p.v).toFixed(2)}`).join(' ');
        if (segment.length === 1) {
          return <line key={index} x1={x(segment[0].i)} x2={x(segment[0].i)} y1={y(segment[0].v)} y2={y(segment[0].v)} stroke={color} strokeWidth={5} strokeLinecap="round" vectorEffect="non-scaling-stroke" />;
        }
        return (
          <g key={index}>
            {fill && <path d={`${line} L${x(segment[segment.length - 1].i).toFixed(2)} 100 L${x(segment[0].i).toFixed(2)} 100 Z`} fill={color} opacity={0.14} />}
            <path d={line} fill="none" stroke={color} strokeWidth={1.8} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
          </g>
        );
      })}
    </svg>
  );
}

function Ring({ fraction, color, label }: { fraction: number; color: string; label: string }): ReactElement {
  const circumference = 2 * Math.PI * 27;
  const shown = Math.min(Math.max(fraction, 0), 1) * circumference;
  return (
    <svg className="ring" viewBox="0 0 64 64" role="img" aria-label={label}>
      <circle cx="32" cy="32" r="27" fill="none" stroke="var(--line)" strokeWidth="6" />
      <circle cx="32" cy="32" r="27" fill="none" stroke={color} strokeWidth="6" strokeLinecap="round" strokeDasharray={`${shown.toFixed(1)} ${circumference.toFixed(1)}`} transform="rotate(-90 32 32)" />
    </svg>
  );
}

// ───────────── Bodies, one per contract ─────────────

function useSeries(state: ChannelState, channel: ChannelInfo, period: string, enabled: boolean): Point[] {
  const fromStore = useHistory(enabled && channel.kind !== 'timeseries' ? state.key : undefined, {
    period,
    buckets: 120,
    crop: true,
    minStep: Math.ceil((state.intervalMs / 1000) * 2),
  });
  if (channel.kind === 'timeseries') return (state.data as TimeseriesData | undefined)?.points ?? [];
  return fromStore?.points ?? [];
}

type Level = 'ok' | 'warn' | 'bad';
const LEVEL_COLOR: Record<Level, string> = { ok: 'var(--ok)', warn: 'var(--warn)', bad: 'var(--bad)' };

/** Threshold rules with a numeric bound, as dashed lines for a chart. */
function thresholdMarks(rules: ThresholdRule[]): { v: number; color: string }[] {
  return rules.flatMap((rule) => {
    const bound = rule.gte ?? rule.gt ?? rule.lte ?? rule.lt;
    return bound === undefined || rule.level === 'ok' ? [] : [{ v: bound, color: LEVEL_COLOR[rule.level] }];
  });
}

function StatBody({ state, channel, level, title }: { state: ChannelState; channel: ChannelInfo; level?: Level; title: string }): ReactElement {
  const { lang } = useApp();
  const data = state.data as StatData;
  const shown = formatValue(data.value, data.unit, lang);
  const points = useSeries(state, channel, '24h', channel.history);
  // A threshold set on the widget wins over the status the adapter reported.
  const tone = level ?? (data.status && data.status !== 'unknown' ? data.status : undefined);
  return (
    <div className="stat">
      <div className="stat-value" style={tone && tone !== 'ok' ? { color: LEVEL_COLOR[tone] } : undefined}>
        {shown.text}
        {shown.unit && <span className="stat-unit">{shown.unit}</span>}
      </div>
      {/* A label that only repeats the card's title is noise. */}
      {data.label && !title.toLowerCase().includes(data.label.toLowerCase()) && <div className="muted small">{data.label}</div>}
      {/* A value that never changed draws a flat line that reads as an underline — show the chart only when it has a shape. */}
      {new Set(points.map((p) => p.v).filter((v) => v !== null)).size > 1 && (
        <div className="stat-spark">
          <Spark points={points} color={tone && tone !== 'ok' ? LEVEL_COLOR[tone] : 'var(--d1)'} fill />
        </div>
      )}
    </div>
  );
}

function GaugeBody({ state, level }: { state: ChannelState; level?: Level }): ReactElement {
  const { lang, tt } = useApp();
  const data = state.data as GaugeData;
  const fraction = data.max > 0 ? data.value / data.max : 0;
  const own = data.badAt !== undefined && data.value >= data.badAt ? 'var(--bad)' : data.warnAt !== undefined && data.value >= data.warnAt ? 'var(--warn)' : 'var(--d1)';
  const color = level === undefined ? own : level === 'ok' ? 'var(--d1)' : LEVEL_COLOR[level];
  const value = formatValue(data.value, data.unit, lang);
  const max = formatValue(data.max, data.unit, lang);
  return (
    <div className="gauge">
      <div className="gauge-ring">
        <Ring fraction={fraction} color={color} label={`${value.text} ${tt('of')} ${max.text}`} />
        <span className="gauge-percent">{Math.round(fraction * 100)}%</span>
      </div>
      <div>
        <div className="stat-value">{value.text}</div>
        <div className="muted small">
          {tt('of')} {max.text} {max.unit}
        </div>
      </div>
    </div>
  );
}

/** The current reading of a chart tile, shown in its header. */
function HeadValue({ state, level }: { state: ChannelState; level?: Level }): ReactElement | null {
  const { lang } = useApp();
  const data = state.data as Partial<StatData & GaugeData> | undefined;
  if (typeof data?.value !== 'number') return null;
  const shown = formatValue(data.value, data.unit, lang);
  return (
    <span className="head-value mono" style={level && level !== 'ok' ? { color: LEVEL_COLOR[level] } : undefined}>
      {shown.text}
      {shown.unit && <span className="head-unit">{shown.unit}</span>}
    </span>
  );
}

function ChartBody({ state, channel, period, level, rules }: { state: ChannelState; channel: ChannelInfo; period: string; level?: Level; rules: ThresholdRule[] }): ReactElement {
  const { lang, tt } = useApp();
  const points = useSeries(state, channel, period, true);
  const data = state.data as Partial<StatData & GaugeData> | undefined;
  let windowMs: number | undefined;
  try {
    windowMs = parseDuration(period);
  } catch {
    windowMs = undefined;
  }
  // The reading itself is in the tile's header, so the plot gets the whole body.
  return (
    <div className="chart">
      <div className="chart-area">
        <HistoryChart
          compact
          points={points}
          unit={data?.unit ?? metricType(channel.metric)?.unit}
          color={level && level !== 'ok' ? LEVEL_COLOR[level] : 'var(--d1)'}
          rules={rules}
          lang={lang}
          emptyLabel={tt('noHistory')}
          gapLabel={tt('noDataShort')}
          windowMs={channel.kind === 'timeseries' ? undefined : windowMs}
        />
      </div>
    </div>
  );
}

type ListItem = ListData['items'][number];

/** Status and right-hand text of a list row. A row with `expires` shows "in N d" and warns as the date gets close. */
export function listRow(item: ListItem, now: number, tt: (key: MessageKey, vars?: Record<string, string | number>) => string): { status: Status; text?: string; tone?: Level } {
  const date = item.expires ? new Date(item.expires.includes('T') ? item.expires : item.expires.replace(' ', 'T')) : undefined;
  if (!date || Number.isNaN(date.getTime())) return { status: item.status ?? 'unknown', text: item.value ?? item.time };
  const days = Math.ceil((date.getTime() - now) / 86_400_000);
  const tone: Level = days <= 7 ? 'bad' : days <= 30 ? 'warn' : 'ok';
  return { status: item.status ?? tone, text: days < 0 ? tt('expired') : tt('inDays', { n: days }), tone };
}

function ListBody({ state }: { state: ChannelState }): ReactElement {
  const { tt, now } = useApp();
  const data = state.data as ListData;
  if (data.items.length === 0) return <div className="muted small center">{tt('noData')}</div>;
  return (
    <ul className="list">
      {data.items.map((item, index) => {
        const row = listRow(item, now, tt);
        return (
          <li key={item.id ?? index}>
            <span className="dot" style={{ background: STATUS_COLOR[row.status] }} aria-hidden="true" />
            <span className="list-main">
              <span className="list-title">{item.title}</span>
              {item.detail && <span className="muted small mono ellipsis">{item.detail}</span>}
            </span>
            {row.text && (
              <span className="small mono nowrap" style={{ color: row.tone && row.tone !== 'ok' ? LEVEL_COLOR[row.tone] : 'var(--mu)' }} title={item.expires}>
                {row.text}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function HealthBody({ state }: { state: ChannelState }): ReactElement {
  const { tt } = useApp();
  const data = state.data as HealthData;
  // One tick per hour: wide enough to stay crisp even in a one-column card.
  const history = useHistory(state.key, { period: '24h', buckets: 24, crop: false, minStep: 1 });
  const label = { ok: tt('online'), warn: tt('degraded'), bad: tt('offline'), unknown: tt('unknown') }[data.status];
  const details = [data.version && `v${data.version}`, data.latencyMs !== undefined && `${data.latencyMs} ms`, data.message].filter(Boolean).join(' · ');
  return (
    <div className="health">
      <div className="health-status" style={{ color: STATUS_COLOR[data.status] }}>
        <span className="dot big" style={{ background: STATUS_COLOR[data.status] }} aria-hidden="true" />
        {label}
      </div>
      {details && <div className="muted small mono ellipsis">{details}</div>}
      <div className="ticks" role="img" aria-label={tt('lastDay')}>
        {(history?.points ?? []).map((p) => (
          <span key={p.t} style={{ background: p.v === null ? 'var(--line3)' : p.v >= 0.999 ? 'var(--okdim)' : p.v > 0 ? 'var(--warn)' : 'var(--bad)' }} />
        ))}
      </div>
    </div>
  );
}

function BreakdownBody({ state }: { state: ChannelState }): ReactElement {
  const { lang, tt } = useApp();
  const data = state.data as BreakdownData;
  const total = data.items.reduce((sum, item) => sum + item.value, 0);
  if (total <= 0) return <div className="muted small center">{tt('noData')}</div>;
  return (
    <div className="breakdown">
      <div className="segments" aria-hidden="true">
        {data.items.map((item, index) => (
          <span key={item.label} style={{ flexGrow: item.value, background: SERIES[index % SERIES.length] }} />
        ))}
      </div>
      <ul className="legend">
        {data.items.map((item, index) => {
          // Empty categories only add noise next to the ones that have something.
          if (item.value === 0) return null;
          const shown = formatValue(item.value, data.unit, lang);
          return (
            <li key={item.label}>
              <span className="dot" style={{ background: SERIES[index % SERIES.length] }} aria-hidden="true" />
              <span className="ellipsis">{item.label}</span>
              <span className="mono">
                {shown.text}
                {shown.unit && ` ${shown.unit}`}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Hosts (or any items) as concentric load rings: outer ring = first meter. */
function MetersBody({ state, rules }: { state: ChannelState; rules: ThresholdRule[] }): ReactElement {
  const { tt } = useApp();
  const data = state.data as MetersData;
  if (data.items.length === 0) return <div className="muted small center">{tt('noData')}</div>;
  const radii = [27, 20, 13, 6];
  return (
    <div className="meters">
      {data.items.map((item, index) => {
        const down = item.status === 'bad';
        return (
          <div key={item.id ?? index} className={`meter-item${down ? ' down' : ''}`}>
            <svg className="meter-rings" viewBox="0 0 64 64" role="img" aria-label={`${item.title}: ${item.meters.map((m) => `${m.label} ${m.value ?? '—'}`).join(', ')}`}>
              {item.meters.map((meter, ring) => {
                const radius = radii[ring];
                const circumference = 2 * Math.PI * radius;
                const fraction = meter.value == null || meter.max <= 0 ? 0 : Math.min(Math.max(meter.value / meter.max, 0), 1);
                // A ring always wears the colour of its line in the legend; how high it is
                // is told by the number beside it, which turns amber or red.
                const color = meter.value == null ? 'var(--line3)' : SERIES[ring % SERIES.length];
                return (
                  <g key={meter.label}>
                    <circle cx="32" cy="32" r={radius} fill="none" stroke="var(--line)" strokeWidth="5" />
                    {fraction > 0 && (
                      <circle cx="32" cy="32" r={radius} fill="none" stroke={color} strokeWidth="5" strokeLinecap="round" strokeDasharray={`${(fraction * circumference).toFixed(1)} ${circumference.toFixed(1)}`} transform="rotate(-90 32 32)" />
                    )}
                  </g>
                );
              })}
            </svg>
            <div className="meter-text">
              <div className="meter-title">
                <span className="dot" style={{ background: STATUS_COLOR[item.status ?? 'unknown'] }} aria-hidden="true" />
                <span className="ellipsis">{item.title}</span>
              </div>
              {item.meters.map((meter, ring) => {
                // The widget's own thresholds replace the default 80 % / 90 % steps.
                const level: Level =
                  meter.value == null
                    ? 'ok'
                    : rules.length > 0
                      ? (evaluateThresholds(meter.value, rules) ?? 'ok')
                      : meter.value >= (meter.badAt ?? meter.max * 0.9)
                        ? 'bad'
                        : meter.value >= (meter.warnAt ?? meter.max * 0.8)
                          ? 'warn'
                          : 'ok';
                return (
                  <div key={meter.label} className="meter-line mono">
                    <span className="meter-key">
                      <span className="meter-swatch" style={{ background: SERIES[ring % SERIES.length] }} aria-hidden="true" />
                      {meter.label}
                    </span>
                    <span className={level === 'ok' ? undefined : `meter-alert ${level}`}>{meter.value == null ? '—' : `${Math.round(meter.value)}${meter.unit === 'percent' ? '%' : ''}`}</span>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ───────────── Action button with confirmation and feedback ─────────────

/**
 * Runs an adapter action. Asks for any required parameter that was not supplied and,
 * for actions marked `confirm`, for a confirmation. `subject` names the thing acted on
 * (a container, an entity); `compact` is the small form used in list rows.
 */
export function ActionButton(props: { reference: string; params: Record<string, unknown>; label?: string; subject?: string; compact?: boolean }): ReactElement {
  const { reference, params, label, subject, compact } = props;
  const { boot, lang, tt, notify } = useApp();
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [values, setValues] = useState<Record<string, string>>({});
  const { integration, name } = resolve(boot, reference);
  const action = integration?.actions.find((a) => a.name === name);
  if (!integration || !action) return <div className="state-box bad small">{tt('unknownSource', { source: reference })}</div>;
  const title = label ?? localized(action.title, lang, name);
  const enabled = boot.settings.actions.enabled;
  const required = Array.isArray(action.params?.required) ? (action.params.required as unknown[]).map(String) : [];
  const needed = required.filter((key) => params[key] === undefined || params[key] === '');
  const properties = (action.params?.properties ?? {}) as Record<string, { title?: string } | undefined>;
  const target = subject ? `${integration.title} · ${subject}` : integration.title;

  const execute = async (): Promise<void> => {
    setAsking(false);
    setBusy(true);
    const outcome = await runAction(integration.id, action.name, { ...params, ...values });
    setBusy(false);
    notify(`${title}${subject ? ` (${subject})` : ''}: ${outcome.ok ? tt('done') : `${tt('failed')}${outcome.message ? ` — ${outcome.message}` : ''}`}`, outcome.ok);
  };

  return (
    <>
      <button
        className={compact ? 'button compact' : 'button'}
        disabled={!enabled || busy}
        title={enabled ? undefined : tt('actionsDisabled')}
        onClick={(event) => {
          event.stopPropagation();
          if (needed.length > 0 || action.confirm) setAsking(true);
          else void execute();
        }}
      >
        {!compact && <Icon name={busy ? 'refresh' : 'play'} size={15} className={busy ? 'spin' : undefined} />}
        {title}
      </button>
      {asking && (
        <div className="overlay top" onClick={() => setAsking(false)}>
          <form
            className="dialog small-dialog"
            role="dialog"
            aria-modal="true"
            aria-label={title}
            onClick={(event) => event.stopPropagation()}
            onSubmit={(event) => {
              event.preventDefault();
              void execute();
            }}
          >
            <h2>{needed.length > 0 ? tt('parametersFor', { name: title }) : tt('confirmTitle', { name: title })}</h2>
            <p className="muted">{tt('confirmBody', { target })}</p>
            {needed.map((key) => (
              <label key={key} className="field">
                <span>{properties[key]?.title ?? key}</span>
                <input className="input mono" required value={values[key] ?? ''} onChange={(event) => setValues((previous) => ({ ...previous, [key]: event.target.value }))} />
              </label>
            ))}
            <div className="row end">
              <button type="button" className="button" onClick={() => setAsking(false)}>
                {tt('cancel')}
              </button>
              <button type="submit" className={action.confirm ? 'button danger' : 'button primary'}>
                {tt('run')}
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}


// ───────────── The widget frame: title, freshness and the five states ─────────────

export function WidgetCard({ widget, style, onPin }: { widget: Widget; style?: CSSProperties; onPin?: () => void }): ReactElement {
  const { boot, states, now, tt } = useApp();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const closeDetails = useCallback(() => setDetailsOpen(false), []);

  if (widget.type === 'action') {
    return (
      <section className="card" style={style}>
        <header className="card-head">
          <h3>{widget.title ?? widget.action}</h3>
        </header>
        <div className="card-body">
          <ActionButton reference={widget.action ?? ''} params={widget.params} />
        </div>
      </section>
    );
  }

  const source = widget.source ?? '';
  const { integration, name } = resolve(boot, source);
  const channel = integration?.channels.find((c) => c.name === name);
  const key = channelKey(source, widget.params);
  const state = states[key];
  const title = widget.title ?? channel?.title ?? source;
  const missingKeys = boot.issues.filter((issue) => issue.kind === 'setup' && issue.app === integration?.id).map((issue) => issue.secret ?? '');

  let body: ReactElement;
  let badge: ReactElement | null = null;
  let dashed = false;
  let level: Level | undefined;
  let rules: ThresholdRule[] = [];
  const canExplain = Boolean(integration && channel && state?.data !== undefined);
  if (!integration || !channel) {
    dashed = true;
    body = <div className="state-box small">{tt('unknownSource', { source })}</div>;
    badge = <span className="badge">{tt('notConfigured')}</span>;
  } else if (!WIDGET_REQUIRES[widget.type].includes(channel.kind)) {
    body = <div className="state-box bad small">{tt('wrongContract', { type: widget.type, kind: channel.kind })}</div>;
    badge = <span className="badge bad">{tt('error')}</span>;
  } else if (channel.needsParams && Object.keys(widget.params).length === 0) {
    dashed = true;
    body = <div className="state-box small">{tt('missingParams')}</div>;
    badge = <span className="badge">{tt('notConfigured')}</span>;
  } else if (!state || (state.data === undefined && !state.error)) {
    body = (
      <div className="skeleton" aria-label={tt('loading')}>
        <span style={{ width: '45%', height: 14 }} />
        <span style={{ width: '70%', height: 32 }} />
        <span style={{ width: '100%', height: 36, marginTop: 'auto' }} />
      </div>
    );
  } else if (state.data === undefined && missingKeys.length > 0) {
    // The app still needs a key: a calm placeholder that leads to its page, not a red error.
    dashed = true;
    body = (
      <a className="setup-state" href={`#/${location.hash.replace(/^#\/?/, '').split('/')[0]}/${integration.id}`}>
        <span>{tt('notConfigured')}</span>
        <span className="mono">{missingKeys.join(', ')}</span>
      </a>
    );
  } else if (state.data === undefined) {
    badge = <span className="badge bad">{tt('error')}</span>;
    body = (
      // The retry control is the refresh button in the card header.
      <div className="state-box bad">
        <div className="small mono" title={state.error}>
          {state.error}
        </div>
      </div>
    );
  } else {
    const age = now - (state.at ?? now);
    const stale = Boolean(state.error) || age > state.intervalMs * 3 + 5000;
    if (stale) badge = <span className="badge warn" title={state.error}>{`${tt('stale')} · ${formatAgo(age)}`}</span>;
    // The widget's own thresholds, or the defaults of the channel's metric type (cpu, disk, …).
    rules = widget.thresholds?.length ? widget.thresholds : (metricType(channel.metric)?.thresholds ?? []);
    const reading = (state.data as { value?: unknown }).value;
    level = rules.length > 0 && (typeof reading === 'number' || typeof reading === 'string') ? evaluateThresholds(reading, rules) : undefined;
    const inner =
      widget.type === 'stat' ? (
        <StatBody state={state} channel={channel} level={level} title={title} />
      ) : widget.type === 'gauge' ? (
        <GaugeBody state={state} level={level} />
      ) : widget.type === 'chart' ? (
        <ChartBody state={state} channel={channel} period={widget.period} level={level} rules={rules} />
      ) : widget.type === 'list' ? (
        <ListBody state={state} />
      ) : widget.type === 'health' ? (
        <HealthBody state={state} />
      ) : widget.type === 'meters' ? (
        <MetersBody state={state} rules={rules} />
      ) : (
        <BreakdownBody state={state} />
      );
    body = <div className={stale ? 'faded fill' : 'fill'}>{inner}</div>;
  }

  // The title leads to the app's page in the dashboard; the arrow opens the app itself.
  const pageHref = integration ? `#/a/${integration.id}` : undefined;
  const openHref = widget.link ?? integration?.link;

  return (
    <section className={`card type-${widget.type}${dashed ? ' dashed' : ''}${level && level !== 'ok' ? ` level-${level}` : ''}`} style={style}>
      <header className="card-head">
        {integration &&<AppIcon id={integration.id} adapter={integration.adapter} icon={integration.icon} size={15} />}
        <h3 className="ellipsis" title={title}>
          {pageHref ? (
            <a className="card-title" href={pageHref}>
              {title}
            </a>
          ) : (
            title
          )}
        </h3>
        {widget.type === 'chart' && state && <HeadValue state={state} level={level} />}
        {widget.type === 'list' && Array.isArray((state?.data as ListData | undefined)?.items) && <span className="head-count mono">{(state!.data as ListData).items.length}</span>}
        {badge}
        <span className="card-tools">
        {onPin && (
          <button className="icon-button" aria-label={tt('addToDashboard')} title={tt('addToDashboard')} onClick={onPin}>
            <Icon name="grid" size={14} />
          </button>
        )}
        {canExplain && (
          <button className="icon-button" aria-label={tt('details')} title={tt('details')} onClick={() => setDetailsOpen(true)}>
            <Icon name="list" size={14} />
          </button>
        )}
        {state && (
          <button
            className="icon-button"
            aria-label={tt('refreshNow')}
            title={state.at !== undefined ? `${tt('updatedAgo', { time: formatAgo(now - state.at) })} · ${tt('refreshNow')}` : tt('refreshNow')}
            onClick={() => void refreshChannel(key)}
          >
            <Icon name="refresh" size={14} />
          </button>
        )}
        {openHref && (
          <a className="icon-button" href={openHref} target="_blank" rel="noreferrer" aria-label={`${tt('open')}: ${integration?.title ?? title}`} title={`${tt('open')}: ${integration?.title ?? title}`}>
            <Icon name="external" size={14} />
          </a>
        )}
        </span>
      </header>
      {/* Clicking the tile opens its details; the button in the header does the same for the keyboard. */}
      <div className={canExplain ? 'card-body clickable' : 'card-body'} onClick={canExplain ? () => setDetailsOpen(true) : undefined}>
        {body}
      </div>
      {detailsOpen && integration && channel && state && (
        <WidgetDetails widget={widget} integration={integration} channel={channel} state={state} title={title} level={level} rules={rules} onClose={closeDetails} />
      )}
    </section>
  );
}

/** Overall status of an integration, taken from its first health channel. */
export function integrationStatus(integration: IntegrationInfo, states: Record<string, ChannelState>): Status | undefined {
  const health = integration.channels.find((c) => c.kind === 'health' && !c.needsParams);
  if (!health) return undefined;
  const state = states[`${integration.id}.${health.name}`];
  if (!state) return undefined;
  if (state.data === undefined) return state.error ? 'bad' : undefined;
  return (state.data as HealthData).status;
}

export { BreakdownBody, HealthBody, LEVEL_COLOR, MetersBody, STATUS_COLOR, Spark, thresholdMarks };
export type { Level };
