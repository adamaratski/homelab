// The history chart of the details view: value and time axes, a grid, threshold lines,
// and a crosshair that projects the value under the pointer. Drawn in real pixels so
// text and dots keep their shape (the tile sparkline stretches a 100×100 box instead).
import { type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactElement, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ThresholdRule } from '@homelab/contracts';
import { formatValue } from './format';
import { LEVEL_COLOR } from './widgets';

interface Point {
  t: number;
  v: number | null;
}

const FULL_MARGIN = { top: 12, right: 14, bottom: 24, left: 50 };
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const TIME_STEPS = [5 * MINUTE, 15 * MINUTE, 30 * MINUTE, HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR, DAY, 2 * DAY, 7 * DAY];

function niceStep(range: number, target: number): number {
  const raw = range / target;
  if (!(raw > 0)) return 1;
  const power = 10 ** Math.floor(Math.log10(raw));
  const n = raw / power;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * power;
}

/** A value axis with round ticks: from zero when the data sits near it, tight otherwise. */
function valueScale(unit: string | undefined, min: number, max: number): { lo: number; hi: number; ticks: number[] } {
  const percent = unit === 'percent' || unit === '%';
  if (percent && min >= 0 && max > 50 && max <= 100) return { lo: 0, hi: 100, ticks: [0, 25, 50, 75, 100] };
  let lo = min;
  let hi = max;
  if (min === max) {
    lo = Math.min(0, min);
    hi = max > 0 ? max * 2 : max < 0 ? 0 : 1;
  } else if (percent || (min >= 0 && min <= 0.5 * max)) {
    lo = Math.min(0, min);
    hi = max + (max - lo) * 0.08;
  } else {
    lo = min - (max - min) * 0.1;
    hi = max + (max - min) * 0.1;
  }
  // Bytes get round ticks in their own unit (2 GB, not 2 000 000 000 B).
  const base = unit === 'bytes' && hi >= 1024 ? 1024 ** Math.min(4, Math.floor(Math.log(hi) / Math.log(1024))) : 1;
  let step = niceStep((hi - lo) / base, 4) * base;
  if (unit === 'count' || unit === undefined || unit === '') step = Math.max(step, 1);
  lo = Math.floor(lo / step) * step;
  hi = Math.ceil(hi / step) * step;
  if (percent) hi = Math.min(hi, Math.max(100, max));
  const ticks: number[] = [];
  for (let value = lo; value <= hi + step / 1000; value += step) ticks.push(Number(value.toPrecision(12)));
  return { lo, hi, ticks };
}

/** Round local times between the two ends: at most six of them. */
function timeTicks(from: number, to: number, most = 6): { at: number[]; step: number } {
  const step = TIME_STEPS.find((candidate) => (to - from) / candidate <= most) ?? 7 * DAY;
  const at: number[] = [];
  const cursor = new Date(from);
  cursor.setHours(0, 0, 0, 0);
  for (let guard = 0; cursor.getTime() <= to && guard < 2000; guard++) {
    if (cursor.getTime() >= from) at.push(cursor.getTime());
    // Whole days are stepped on the calendar so a clock change does not shift them.
    if (step >= DAY) cursor.setDate(cursor.getDate() + step / DAY);
    else cursor.setTime(cursor.getTime() + step);
  }
  return { at, step };
}

function timeFormat(lang: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  try {
    return new Intl.DateTimeFormat(lang || 'en', options);
  } catch {
    return new Intl.DateTimeFormat('en', options);
  }
}

const bound = (rule: ThresholdRule): number | undefined => {
  const value = rule.gte ?? rule.gt ?? rule.lte ?? rule.lt ?? rule.eq;
  return typeof value === 'number' ? value : undefined;
};

export function HistoryChart({
  points: raw,
  unit,
  color,
  rules,
  lang,
  emptyLabel,
  gapLabel,
  height: fixedHeight = 210,
  compact = false,
  windowMs,
}: {
  points: Point[];
  unit?: string;
  color: string;
  rules: ThresholdRule[];
  lang: string;
  emptyLabel: string;
  /** Written inside a wide stretch of missing samples. */
  gapLabel?: string;
  height?: number;
  /** For tiles: fills the space it is given, small margins, percentages on a fixed 0–100 scale. */
  compact?: boolean;
  /** The time axis spans exactly this long and ends now, whatever the samples cover. */
  windowMs?: number;
}): ReactElement {
  const boxRef = useRef<HTMLDivElement>(null);
  const gradientId = useId();
  const [width, setWidth] = useState(0);
  const [measured, setMeasured] = useState(0);
  const [hover, setHover] = useState<number>();

  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const measure = (): void => {
      setWidth(box.clientWidth);
      setMeasured(box.clientHeight);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    measure();
    return () => observer.disconnect();
  }, []);

  // Timestamps in seconds are brought to milliseconds.
  const points = useMemo(() => raw.map((point) => ({ t: point.t < 1e11 ? point.t * 1000 : point.t, v: point.v })), [raw]);
  useEffect(() => setHover(undefined), [points]);

  const values = points.map((point) => point.v).filter((value): value is number => value !== null);
  const height = compact ? measured : fixedHeight;
  const boxStyle = compact ? undefined : { height };
  const className = compact ? 'history-chart compact' : 'history-chart';

  if (values.length === 0 || width === 0 || height < 30) {
    return (
      <div ref={boxRef} className={className} style={boxStyle}>
        {values.length === 0 && <div className="muted small center">{emptyLabel}</div>}
      </div>
    );
  }

  // A narrow tile has no room for the value axis; a tall one can name every line.
  const narrow = compact && width < 300;
  const tall = !compact || height >= 150;
  const MARGIN = !compact ? FULL_MARGIN : narrow ? { top: 4, right: 4, bottom: 14, left: 4 } : { top: 4, right: 4, bottom: 14, left: 26 };
  const plotW = Math.max(width - MARGIN.left - MARGIN.right, 10);
  const plotH = height - MARGIN.top - MARGIN.bottom;
  const bottom = MARGIN.top + plotH;

  const lastPoint = points[points.length - 1];
  const to = windowMs ? Math.max(Date.now(), lastPoint.t) : Math.max(lastPoint.t, points[0].t + 1);
  const from = windowMs ? to - windowMs : points[0].t;

  const low = Math.min(...values);
  const high = Math.max(...values);
  const percent = unit === 'percent' || unit === '%';
  // On a tile a percentage is drawn against the whole 0–100, as any CPU monitor does:
  // the height of the line then means the same on every tile.
  const fixed = compact && percent && low >= 0 && high <= 100;
  const scale = fixed ? { lo: 0, hi: 100, ticks: [0, 25, 50, 75, 100] } : valueScale(unit, low, high);
  const middle = scale.ticks[Math.floor((scale.ticks.length - 1) / 2)];
  const top = scale.ticks[scale.ticks.length - 1];
  const gridTicks = narrow ? scale.ticks.filter((tick) => tick === scale.lo || tick === middle || tick === top) : scale.ticks;
  const labelTicks = narrow ? [] : tall ? scale.ticks : plotH < 50 ? [scale.lo, top] : [scale.lo, middle, top];

  const px = (t: number): number => MARGIN.left + ((t - from) / (to - from)) * plotW;
  const py = (v: number): number => MARGIN.top + (1 - (v - scale.lo) / (scale.hi - scale.lo)) * plotH;
  const show = (value: number): string => {
    const formatted = formatValue(value, unit, lang);
    return formatted.unit ? `${formatted.text} ${formatted.unit}` : formatted.text;
  };
  // On a tile the unit is in the header already; the axis carries bare numbers.
  const axisLabel = (value: number): string => (value === 0 ? '0' : compact && percent ? String(value) : show(value));

  // The line breaks where samples are missing; a long break is shown as a band.
  const step = points.length > 1 ? Math.max(points[1].t - points[0].t, 1) : 60_000;
  const runs: { t: number; v: number }[][] = [];
  const gaps: { from: number; to: number }[] = [];
  let run: { t: number; v: number }[] = [];
  let gapStart: number | undefined;
  let previous: number | undefined;
  for (const point of points) {
    if (point.v === null) {
      if (run.length) runs.push(run);
      run = [];
      if (gapStart === undefined && previous !== undefined) gapStart = previous;
    } else {
      if (gapStart !== undefined && point.t - gapStart > 2 * step) gaps.push({ from: gapStart, to: point.t });
      gapStart = undefined;
      previous = point.t;
      run.push({ t: point.t, v: point.v });
    }
  }
  if (run.length) runs.push(run);
  const line = (segment: { t: number; v: number }[]): string => segment.map((point, index) => `${index ? 'L' : 'M'}${px(point.t).toFixed(1)} ${py(point.v).toFixed(1)}`).join(' ');
  const visible = (t: number): boolean => t >= from && t <= to;

  const allTicks = timeTicks(from, to, compact ? (narrow ? 3 : tall && width >= 400 ? 9 : 5) : 6);
  const ticks = { step: allTicks.step, at: allTicks.at };
  const labelled = narrow && ticks.at.length > 2 ? [ticks.at[0], ticks.at[ticks.at.length - 1]] : ticks.at;
  const long = to - from > DAY + HOUR;
  const clock = timeFormat(lang, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const day = timeFormat(lang, { day: 'numeric', month: 'short' });
  const tickLabel = (t: number): string => {
    const date = new Date(t);
    if (ticks.step >= DAY) return day.format(date);
    // A tile shows clock times only; the big chart names the day at midnight.
    return !compact && date.getHours() === 0 && date.getMinutes() === 0 ? day.format(date) : clock.format(date);
  };
  const moment = (t: number): string => (long ? `${day.format(new Date(t))}, ${clock.format(new Date(t))}` : clock.format(new Date(t)));

  // Thresholds inside the axis. On a tile they are a quiet rail on the right edge;
  // a line across the plot appears only when the data comes near.
  const levels = rules
    .flatMap((rule) => {
      const value = bound(rule);
      return value !== undefined && value > scale.lo && value <= scale.hi ? [{ value, level: rule.level }] : [];
    })
    .sort((a, b) => a.value - b.value);
  const near = (scale.hi - scale.lo) * 0.15;
  const lines = compact ? levels.filter((item) => high >= item.value - near) : levels;

  const nearest = (clientX: number): number => {
    const left = boxRef.current?.getBoundingClientRect().left ?? 0;
    const t = from + ((clientX - left - MARGIN.left) / plotW) * (to - from);
    let best = 0;
    for (let index = 1; index < points.length; index++) if (Math.abs(points[index].t - t) < Math.abs(points[best].t - t)) best = index;
    return best;
  };
  const onMove = (event: ReactPointerEvent): void => {
    if (compact && event.pointerType !== 'mouse') return;
    setHover(nearest(event.clientX));
  };
  const onKey = (event: KeyboardEvent): void => {
    const jump = event.shiftKey ? 10 : 1;
    const at = hover ?? points.length - 1;
    const next = event.key === 'ArrowLeft' ? at - jump : event.key === 'ArrowRight' ? at + jump : event.key === 'Home' ? 0 : event.key === 'End' ? points.length - 1 : undefined;
    if (next === undefined) return;
    event.preventDefault();
    setHover(Math.min(Math.max(next, 0), points.length - 1));
  };

  const focus = hover !== undefined ? points[hover] : undefined;
  const focusX = focus ? px(focus.t) : 0;
  const flip = focusX > MARGIN.left + plotW / 2;
  const lastRun = runs[runs.length - 1];
  const lastSample = lastRun?.[lastRun.length - 1];

  return (
    <div
      ref={boxRef}
      className={className}
      style={boxStyle}
      tabIndex={compact ? undefined : 0}
      onPointerMove={onMove}
      onPointerDown={compact ? undefined : onMove}
      onPointerLeave={(event) => event.pointerType === 'mouse' && setHover(undefined)}
      onBlur={() => setHover(undefined)}
      onKeyDown={compact ? undefined : onKey}
    >
      <svg width={width} height={height} aria-hidden="true">
        <defs>
          <linearGradient id={gradientId} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor={color} stopOpacity={0.24} />
            <stop offset="1" stopColor={color} stopOpacity={0.04} />
          </linearGradient>
        </defs>
        {gaps.map((gap) => {
          const x = px(Math.max(gap.from, from));
          const span = px(Math.min(gap.to, to)) - x;
          return span <= 0 ? null : (
            <g key={`g${gap.from}`}>
              <rect x={x} y={MARGIN.top} width={span} height={plotH} className="gap-band" />
              {gapLabel && span >= 70 && (
                <text x={x + span / 2} y={MARGIN.top + plotH / 2 + 3} textAnchor="middle" className="axis-text">
                  {gapLabel}
                </text>
              )}
            </g>
          );
        })}
        {ticks.at.map((tick) => (
          <line key={`x${tick}`} x1={px(tick)} x2={px(tick)} y1={MARGIN.top} y2={compact ? bottom : bottom + 4} className="grid-line" />
        ))}
        {gridTicks.map((tick) => (
          <line key={`y${tick}`} x1={MARGIN.left} x2={MARGIN.left + plotW} y1={py(tick)} y2={py(tick)} className={tick === scale.lo ? 'axis-line' : 'grid-line'} />
        ))}
        {labelTicks.map((tick) => (
          <text key={`ly${tick}`} x={MARGIN.left - (compact ? 5 : 8)} y={Math.min(py(tick) + 3.5, bottom + 1)} textAnchor="end" className="axis-text">
            {axisLabel(tick)}
          </text>
        ))}
        {labelled.map((tick) => {
          const x = px(tick);
          const anchor = x < MARGIN.left + 20 ? 'start' : x > MARGIN.left + plotW - 20 ? 'end' : 'middle';
          return (
            <text key={`lx${tick}`} x={x} y={bottom + (compact ? 11 : 16)} textAnchor={anchor} className="axis-text">
              {tickLabel(tick)}
            </text>
          );
        })}
        {compact &&
          levels.map((item, index) => {
            // Each level keeps at least 4px of the rail, taken from the one below it.
            const edge = (at: number): number => {
              const above = levels.length - 1 - at;
              return Math.max(py(levels[at + 1]?.value ?? scale.hi), MARGIN.top + above * 4);
            };
            const y = edge(index);
            const end = index === 0 ? Math.max(py(item.value), y + 4) : Math.max(py(item.value), edge(index) + 4);
            return (
              <g key={`r${item.value}`}>
                <rect x={MARGIN.left + plotW - 3} y={y} width={3} height={Math.max(end - y, 1)} fill={LEVEL_COLOR[item.level]} opacity={0.55} />
                {tall && !narrow && (
                  <text x={MARGIN.left + plotW - 7} y={py(item.value) - 3} textAnchor="end" className="axis-text halo" fill={LEVEL_COLOR[item.level]}>
                    {axisLabel(item.value)}
                  </text>
                )}
              </g>
            );
          })}
        {lines.map((item) => (
          <g key={`${item.level}${item.value}`}>
            <line x1={MARGIN.left} x2={MARGIN.left + plotW} y1={py(item.value)} y2={py(item.value)} stroke={LEVEL_COLOR[item.level]} strokeDasharray={compact ? '2 3' : '3 4'} opacity={compact ? 0.5 : 0.75} />
            {!compact && (
              <text x={MARGIN.left + plotW - 2} y={py(item.value) - 4} textAnchor="end" className="axis-text halo" fill={LEVEL_COLOR[item.level]}>
                {show(item.value)}
              </text>
            )}
          </g>
        ))}
        {runs.map((all, index) => {
          const segment = all.filter((point) => visible(point.t));
          if (segment.length === 0) return null;
          if (segment.length === 1) return <circle key={index} cx={px(segment[0].t)} cy={py(segment[0].v)} r={2} fill={color} />;
          const first = segment[0];
          const end = segment[segment.length - 1];
          return (
            <g key={index}>
              <path d={`${line(segment)} L${px(end.t).toFixed(1)} ${bottom} L${px(first.t).toFixed(1)} ${bottom} Z`} fill={`url(#${gradientId})`} />
              <path d={line(segment)} fill="none" stroke={color} strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" />
              {/* Where a run stops or resumes beside a break, a dot marks the end. */}
              {index > 0 && <circle cx={px(first.t)} cy={py(first.v)} r={1.5} fill={color} />}
              {index < runs.length - 1 && <circle cx={px(end.t)} cy={py(end.v)} r={1.5} fill={color} />}
            </g>
          );
        })}
        {lastSample && visible(lastSample.t) && <circle cx={px(lastSample.t)} cy={py(lastSample.v)} r={2.5} fill={color} stroke="var(--card)" strokeWidth={1.5} />}
        {focus && (
          <>
            <line x1={focusX} x2={focusX} y1={MARGIN.top} y2={bottom} className="cross-line" />
            {focus.v !== null && (
              <>
                {/* The projection onto the value axis. */}
                {!compact && <line x1={MARGIN.left} x2={focusX} y1={py(focus.v)} y2={py(focus.v)} className="cross-line dashed" />}
                <circle cx={focusX} cy={py(focus.v)} r={compact ? 3 : 4} fill={color} stroke="var(--inset)" strokeWidth={compact ? 1.5 : 2} />
              </>
            )}
          </>
        )}
      </svg>
      {focus && (
        <div className="chart-tip" role="status" style={{ top: compact ? 0 : MARGIN.top + 4, left: flip ? focusX - 10 : focusX + 10, transform: flip ? 'translateX(-100%)' : undefined }}>
          <div className="chart-tip-value mono">{focus.v !== null ? show(focus.v) : '—'}</div>
          <div className="chart-tip-time">{moment(focus.t)}</div>
        </div>
      )}
    </div>
  );
}
