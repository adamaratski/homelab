// "Details" of one tile: what the value means, its history, where it comes from,
// and what can be done about it — the related actions and a link into the app.
// The explanation and default thresholds come from the channel's metric type, so the
// same view serves CPU from Beszel, Docker or any other source.
import { type ReactElement, useState } from 'react';
import {
  type ChannelInfo,
  type ChannelState,
  type GaugeData,
  type IntegrationInfo,
  type ListData,
  type StatData,
  type ThresholdRule,
  type Widget,
  localized,
  metricType,
} from '@homelab/contracts';
import { refreshChannel, useApp, useHistory } from './api';
import { AppIcon } from './appIcon';
import { HistoryChart } from './chart';
import { formatAgo, formatDuration, formatValue } from './format';
import type { MessageKey } from './i18n';
import { Icon } from './icons';
import { useEscape } from './settings';
import { ActionButton, BreakdownBody, HealthBody, LEVEL_COLOR, type Level, MetersBody, STATUS_COLOR, listRow } from './widgets';

const PERIODS = ['1h', '24h', '7d', '30d'];

function describeRule(rule: ThresholdRule): string {
  const parts: string[] = [];
  if (rule.gte !== undefined) parts.push(`≥ ${rule.gte}`);
  if (rule.gt !== undefined) parts.push(`> ${rule.gt}`);
  if (rule.lte !== undefined) parts.push(`≤ ${rule.lte}`);
  if (rule.lt !== undefined) parts.push(`< ${rule.lt}`);
  if (rule.eq !== undefined) parts.push(`= ${rule.eq}`);
  return parts.join(' ');
}

function NumericHistory({ state, channel, unit, level, rules }: { state: ChannelState; channel: ChannelInfo; unit?: string; level?: Level; rules: ThresholdRule[] }): ReactElement {
  const { lang, tt } = useApp();
  const [period, setPeriod] = useState('24h');
  const history = useHistory(channel.history ? state.key : undefined, { period, buckets: 160, crop: true, minStep: Math.ceil((state.intervalMs / 1000) * 2) });
  if (!channel.history) return <p className="muted small">{tt('historyOff')}</p>;
  const points = history?.points ?? [];
  const values = points.map((p) => p.v).filter((v): v is number => v !== null);
  const show = (value: number): string => {
    const formatted = formatValue(value, unit, lang);
    return formatted.unit ? `${formatted.text} ${formatted.unit}` : formatted.text;
  };
  return (
    <section className="details-section">
      <div className="row between">
        <h3>{tt('history')}</h3>
        <div className="segmented small-seg" role="radiogroup">
          {PERIODS.map((item) => (
            <button key={item} role="radio" aria-checked={item === period} className={item === period ? 'on' : ''} onClick={() => setPeriod(item)}>
              {item}
            </button>
          ))}
        </div>
      </div>
      <HistoryChart points={points} unit={unit} color={level && level !== 'ok' ? LEVEL_COLOR[level] : 'var(--d1)'} rules={rules} lang={lang} emptyLabel={tt(history ? 'noHistory' : 'loading')} gapLabel={tt('noDataShort')} />
      {values.length > 1 && (
        <div className="details-stats mono">
          <span>
            <span className="muted">{tt('statMin')}</span> {show(Math.min(...values))}
          </span>
          <span>
            <span className="muted">{tt('statAvg')}</span> {show(values.reduce((sum, v) => sum + v, 0) / values.length)}
          </span>
          <span>
            <span className="muted">{tt('statMax')}</span> {show(Math.max(...values))}
          </span>
        </div>
      )}
    </section>
  );
}

export function WidgetDetails(props: {
  widget: Widget;
  integration: IntegrationInfo;
  channel: ChannelInfo;
  state: ChannelState;
  title: string;
  level?: Level;
  rules: ThresholdRule[];
  onClose: () => void;
}): ReactElement {
  const { widget, integration, channel, state, title, level, rules, onClose } = props;
  const { lang, now, tt } = useApp();
  useEscape(onClose);

  // A translation that does not exist comes back as the key itself.
  const optional = (key: string): string | undefined => {
    const text = tt(key as MessageKey);
    return text === key ? undefined : text;
  };
  const metric = metricType(channel.metric);
  const metricName = channel.metric ? optional(`metric_${channel.metric}`) : undefined;
  const help = channel.description ?? (channel.metric ? optional(`metric_${channel.metric}_help`) : undefined);

  const numeric = channel.kind === 'stat' || channel.kind === 'gauge';
  const data = state.data as (Partial<StatData> & Partial<GaugeData>) | undefined;
  const reading = typeof data?.value === 'number' ? formatValue(data.value, data.unit, lang) : undefined;
  const max = typeof data?.max === 'number' ? formatValue(data.max, data.unit, lang) : undefined;

  // Actions that change this channel are offered here; per-row actions go into the list below.
  const related = integration.actions.filter((action) => !action.item && action.invalidates.includes(channel.name));
  const rowActions = integration.actions.filter((action) => action.item?.channel === channel.name);

  const base = widget.link ?? integration.link;
  let openHref: string | undefined = base;
  if (channel.link) {
    try {
      openHref = /^https?:\/\//.test(channel.link) ? channel.link : base ? new URL(channel.link, base).toString() : undefined;
    } catch {
      openHref = base;
    }
  }

  return (
    <div className="overlay" onClick={onClose}>
      <div className="dialog details" role="dialog" aria-modal="true" aria-label={`${tt('details')}: ${title}`} onClick={(event) => event.stopPropagation()}>
        <header className="dialog-head">
          <div className="row">
            <span className="details-icon" aria-hidden="true">
              {metric ? <Icon name={metric.icon} size={20} /> : <AppIcon id={integration.id} adapter={integration.adapter} icon={integration.icon} size={22} />}
            </span>
            <div>
              <h2>{title}</h2>
              <div className="muted small">{[integration.title, metricName].filter(Boolean).join(' · ')}</div>
            </div>
          </div>
          <button className="icon-button large" aria-label={tt('close')} onClick={onClose}>
            <Icon name="close" size={18} />
          </button>
        </header>

        <div className="details-body">
          {reading && (
            <div className="details-value" style={level && level !== 'ok' ? { color: LEVEL_COLOR[level] } : undefined}>
              {reading.text}
              {reading.unit && <span className="stat-unit">{reading.unit}</span>}
              {max && (
                <span className="stat-unit">
                  {tt('of')} {max.text} {max.unit}
                </span>
              )}
            </div>
          )}
          {help && <p className="details-help">{help}</p>}

          {numeric && <NumericHistory state={state} channel={channel} unit={data?.unit ?? metric?.unit} level={level} rules={rules} />}

          {channel.kind === 'list' && (
            <ul className="details-list">
              {(state.data as ListData).items.map((item, index) => {
                const row = listRow(item, now, tt);
                return (
                <li key={item.id ?? index}>
                  <span className="dot" style={{ background: STATUS_COLOR[row.status] }} aria-hidden="true" />
                  <span className="list-main">
                    <span className="list-title">{item.title}</span>
                    <span className="muted small mono ellipsis">{[item.detail, row.text, item.expires].filter(Boolean).join(' · ')}</span>
                  </span>
                  <span className="row tight">
                    {rowActions.map((action) => {
                      const target = action.item!.field === 'title' ? item.title : item.id;
                      return target ? (
                        <ActionButton key={action.name} reference={`${integration.id}.${action.name}`} params={{ [action.item!.param]: target }} subject={item.title} compact />
                      ) : null;
                    })}
                  </span>
                </li>
                );
              })}
            </ul>
          )}
          {channel.kind === 'health' && (
            <div className="details-embed">
              <HealthBody state={state} />
            </div>
          )}
          {channel.kind === 'meters' && (
            <div className="details-embed tall">
              <MetersBody state={state} rules={rules} />
            </div>
          )}
          {channel.kind === 'breakdown' && (
            <div className="details-embed">
              <BreakdownBody state={state} />
            </div>
          )}

          {related.length > 0 && (
            <section className="details-section">
              <h3>{tt('actions')}</h3>
              <div className="row wrap">
                {related.map((action) => (
                  <ActionButton key={action.name} reference={`${integration.id}.${action.name}`} params={{}} label={localized(action.title, lang, action.name)} />
                ))}
              </div>
            </section>
          )}

          <dl className="settings-facts">
            <dt>{tt('source')}</dt>
            <dd className="mono small">{state.key}</dd>
            {rules.length > 0 && (
              <>
                <dt>{tt('thresholdsLabel')}</dt>
                <dd className="row tight wrap end">
                  {rules.map((rule, index) => (
                    <span key={index} className={`badge ${rule.level}`}>
                      {describeRule(rule)}
                    </span>
                  ))}
                </dd>
              </>
            )}
          </dl>
          <p className="muted small">
            {state.at !== undefined && `${tt('updatedAgo', { time: formatAgo(now - state.at) })} · `}
            {tt('refreshEvery', { time: formatDuration(Math.round(state.intervalMs / 1000)) })}
          </p>
          {state.error && <div className="banner bad small">{state.error}</div>}

          <div className="row end wrap">
            <button className="button" onClick={() => void refreshChannel(state.key)}>
              <Icon name="refresh" size={15} />
              {tt('refreshNow')}
            </button>
            {openHref && (
              <a className="button primary" href={openHref} target="_blank" rel="noreferrer">
                {tt('openInApp', { app: integration.title })}
                <Icon name="external" size={15} />
              </a>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
