// The page of an application is a grid of widgets, like a dashboard. When app.yaml does
// not list them, this builds a sensible page from what the adapter offers: health and the
// numbers on top, then history, lists and breakdowns. Tiles are sized by what they hold
// (a list by its rows), and holes are closed by widening the tile beside them. The adapter's
// `page` hints (which channels lead, which sit aside, parameters) are honoured.
import type { PageItem, PageLayout, Widget, WidgetType } from '@homelab/contracts';
import type { AdapterInstance, ChannelSpec } from '../domain/adapter';

export const APP_COLUMNS = 6;
const ROW = 136; // one grid row with its gap, px
const LIST_HEAD = 40;
const LIST_ROW = 42;

type Role = 'top' | 'main' | 'rail' | 'band' | 'auto';
interface Entry {
  channel: ChannelSpec;
  params: Record<string, unknown>;
  role: Role;
  type: WidgetType;
  title?: string;
  period?: string;
  w: number;
  h: number;
  /** Keeps its width when holes are closed (an empty list has nothing to show in more room). */
  fixed?: boolean;
}

const NATURAL: Record<string, WidgetType> = { health: 'health', stat: 'stat', gauge: 'gauge', list: 'list', meters: 'meters', breakdown: 'breakdown', timeseries: 'chart' };
/** Order of the top band: is it alive, the plain numbers, the gauges, then small charts. */
const TOP_ORDER: Record<string, number> = { health: 0, stat: 1, gauge: 2, chart: 3 };

type Cell = { x: number; y: number; w: number; h: number };

/** Places rectangles one after another into the first free spot, reading the grid row by row. */
class Packer {
  private readonly taken = new Set<string>();

  place(w: number, h: number, fromRow = 0): Cell {
    const width = Math.min(w, APP_COLUMNS);
    for (let y = fromRow; ; y++) {
      for (let x = 0; x + width <= APP_COLUMNS; x++) {
        if (this.free(x, y, width, h)) {
          this.mark(x, y, width, h);
          return { x, y, w: width, h };
        }
      }
    }
  }

  /** Widens a placed tile over the free cells to its right, as far as they go. */
  stretch(cell: Cell): void {
    while (cell.x + cell.w < APP_COLUMNS && this.free(cell.x + cell.w, cell.y, 1, cell.h)) {
      this.mark(cell.x + cell.w, cell.y, 1, cell.h);
      cell.w++;
    }
  }

  get bottom(): number {
    let bottom = 0;
    for (const key of this.taken) bottom = Math.max(bottom, Number(key.split(':')[1]) + 1);
    return bottom;
  }

  private mark(x: number, y: number, w: number, h: number): void {
    for (let dy = 0; dy < h; dy++) for (let dx = 0; dx < w; dx++) this.taken.add(`${x + dx}:${y + dy}`);
  }

  private free(x: number, y: number, w: number, h: number): boolean {
    for (let dy = 0; dy < h; dy++) for (let dx = 0; dx < w; dx++) if (this.taken.has(`${x + dx}:${y + dy}`)) return false;
    return true;
  }
}

/**
 * @param rowsOf how many rows a list channel holds right now, when known: a list is as tall as its content.
 */
export function defaultAppWidgets(instance: AdapterInstance, page: PageLayout | undefined, rowsOf: (channel: string, params: Record<string, unknown>) => number | undefined = () => undefined): Widget[] {
  const hidden = new Set(page?.hide ?? []);
  const mentioned = new Set<string>();
  const top: Entry[] = [];
  const main: Entry[] = [];
  const rail: Entry[] = [];
  const rest: Entry[] = [];

  const listHeight = (channel: ChannelSpec, params: Record<string, unknown>): number => {
    const rows = rowsOf(channel.name, params);
    if (rows === undefined) return 2;
    return Math.min(Math.max(Math.ceil((LIST_HEAD + rows * LIST_ROW) / ROW), 1), 4);
  };
  const make = (channel: ChannelSpec, params: Record<string, unknown>, role: Role, hint: { type?: WidgetType; title?: string; period?: string } = {}): Entry => {
    const natural = NATURAL[channel.kind] ?? 'stat';
    // In the body of the page a number is shown as its history; on top, as itself.
    const type = hint.type ?? ((role === 'main' || role === 'rail') && (natural === 'stat' || natural === 'gauge') ? 'chart' : natural);
    const wide = role === 'main' ? 4 : 2;
    const size =
      type === 'meters'
        ? { w: APP_COLUMNS, h: 1 }
        : type === 'list'
          ? { w: role === 'auto' ? 3 : wide, h: listHeight(channel, params) }
          : type === 'chart'
            ? { w: role === 'main' ? 4 : 2, h: role === 'main' ? 2 : 1 }
            : type === 'breakdown'
              ? { w: 2, h: 1 }
              : { w: 1, h: 1 };
    return { channel, params, role, type, title: hint.title, period: hint.period, ...size };
  };

  const take = (items: PageItem[] | undefined, role: Role, into: Entry[]): void => {
    for (const item of items ?? []) {
      const entry = typeof item === 'string' ? { channel: item, params: {} as Record<string, unknown> } : item;
      const channel = instance.channels.get(entry.channel);
      if (!channel || (channel.needsParams && Object.keys(entry.params).length === 0)) continue;
      mentioned.add(channel.name);
      const hint = typeof item === 'string' ? {} : { type: item.type, title: item.title, period: item.period };
      // A gauge reads best as a tile among the numbers, wherever the hints listed it.
      if (channel.kind === 'gauge' && !hint.type && role !== 'top') top.push(make(channel, entry.params, 'top', hint));
      else into.push(make(channel, entry.params, role, hint));
    }
  };
  take(page?.summary, 'top', top);
  take(page?.main, 'main', main);
  take(page?.rail, 'rail', rail);

  const others = [...instance.channels.values()].filter((channel) => !channel.needsParams && !mentioned.has(channel.name) && !hidden.has(channel.name));
  for (const channel of others) {
    if (channel.kind === 'health' || channel.kind === 'stat' || channel.kind === 'gauge') top.push(make(channel, {}, 'top'));
    else rest.push(make(channel, {}, 'auto'));
  }

  // A list with nothing in it is a small card aside, never a blank strip across the page.
  const isEmpty = (entry: Entry): boolean => entry.type === 'list' && rowsOf(entry.channel.name, entry.params) === 0;
  for (const group of [main, rest]) {
    for (const entry of group.filter(isEmpty)) {
      group.splice(group.indexOf(entry), 1);
      rail.push({ ...entry, role: 'rail', w: 2, h: 1, fixed: main.length === 0 });
    }
  }
  // A count that a list on the same page already shows in its header is not repeated as a tile.
  const lists = new Set([...main, ...rail, ...rest].filter((entry) => entry.type === 'list').map((entry) => entry.channel.name.split(':')[1]));
  const tiles = top.filter((entry) => !(entry.channel.kind === 'stat' && entry.type === 'stat' && lists.has(entry.channel.name.split(':')[1])));
  tiles.sort((a, b) => (TOP_ORDER[a.type] ?? 9) - (TOP_ORDER[b.type] ?? 9));

  // With no layout hints, every recorded number also gets its history as a small chart.
  if (main.length === 0 && rail.length === 0) {
    for (const entry of tiles.slice()) {
      if (entry.type !== 'chart' && entry.channel.history && (entry.channel.kind === 'stat' || entry.channel.kind === 'gauge')) {
        rest.unshift({ ...make(entry.channel, entry.params, 'auto', { type: 'chart', period: '7d' }), title: entry.title });
      }
    }
  }

  // A rail much shorter than the main column would leave a blank column beside it:
  // such a rail becomes one row across the page, above the main cards, which then take the full width.
  const columnHeight = (entries: Entry[]): number => entries.filter((entry) => entry.type !== 'meters').reduce((sum, entry) => sum + entry.h, 0);
  let band: Entry[] = [];
  if (rail.length > 0 && rail.length <= 3 && columnHeight(rail) < columnHeight(main) - 1) {
    const width = Math.floor(APP_COLUMNS / rail.length);
    const height = Math.min(...rail.map((entry) => entry.h));
    band = rail.map((entry, index) => ({ ...entry, role: 'band' as Role, w: index === rail.length - 1 ? APP_COLUMNS - width * (rail.length - 1) : width, h: height }));
    rail.length = 0;
    for (const entry of main) entry.w = APP_COLUMNS;
  }

  const packer = new Packer();
  const used = new Set<string>();
  const widgets: Widget[] = [];
  const uniqueId = (base: string): string => {
    let id = base;
    for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
    used.add(id);
    return id;
  };
  const pinned = new Set<string>();
  const natural = (entry: Entry): boolean => entry.type === (NATURAL[entry.channel.kind] ?? 'stat');
  const put = (entries: Entry[], fromRow: number): void => {
    for (const entry of entries) {
      const slug = entry.channel.name.replace(/[^a-z0-9]+/g, '-');
      widgets.push({
        id: uniqueId(natural(entry) ? slug : `${slug}-${entry.type}`),
        type: entry.type,
        title: entry.title ?? entry.channel.title ?? entry.channel.name,
        source: `${instance.integration}.${entry.channel.name}`,
        params: entry.params,
        thresholds: [],
        period: entry.period ?? '24h',
        layout: packer.place(entry.w, entry.h, fromRow),
      });
      if (entry.fixed) pinned.add(widgets[widgets.length - 1].id);
    }
  };

  // Each part of the page starts on a fresh row, so a tile never climbs into the part above.
  // Spare columns in the top band: two or more bring up the first small chart or breakdown;
  // what is still left goes to the health tile. Plain numbers and gauges stay one cell wide.
  const spare = (): number => (APP_COLUMNS - (tiles.reduce((sum, entry) => sum + entry.w, 0) % APP_COLUMNS)) % APP_COLUMNS;
  if (tiles.length > 0) {
    for (const group of [band, rail, rest]) {
      const small = group.find((entry) => (entry.type === 'chart' || entry.type === 'breakdown') && entry.h === 1 && (entry.w === 2 || entry.role === 'band'));
      if (spare() >= 2 && small) {
        group.splice(group.indexOf(small), 1);
        tiles.push({ ...small, role: 'top', w: 2 });
      }
    }
    const health = tiles.find((entry) => entry.type === 'health');
    if (health) health.w = Math.min(1 + spare(), 3);
  }
  // What is left of the band shares the row equally.
  band.forEach((entry, index) => {
    const width = Math.floor(APP_COLUMNS / band.length);
    entry.w = index === band.length - 1 ? APP_COLUMNS - width * (band.length - 1) : width;
  });
  put(tiles, 0);
  put(band, packer.bottom);
  const body = packer.bottom;
  put(main, body);
  put(rail, body);
  put(rest, main.length + rail.length > 0 ? body : packer.bottom);

  // Close the holes: a tile with free cells on its right takes them.
  for (const widget of [...widgets].sort((a, b) => b.layout.x - a.layout.x)) {
    if (widget.type !== 'health' && widget.type !== 'stat' && widget.type !== 'gauge' && !pinned.has(widget.id)) packer.stretch(widget.layout);
  }

  // Actions that do not belong to a list row get a button tile each.
  const actionRow = packer.bottom;
  for (const action of instance.actions.values()) {
    if (action.item) continue;
    widgets.push({
      id: uniqueId(`action-${action.name}`),
      type: 'action',
      title: typeof action.title === 'string' ? action.title : (action.title.en ?? action.name),
      action: `${instance.integration}.${action.name}`,
      params: {},
      thresholds: [],
      period: '24h',
      layout: packer.place(1, 1, actionRow),
    });
  }
  return widgets;
}

/** A widget as it is written to YAML: without the fields that only repeat the defaults. */
export function widgetToYaml(widget: Widget): Record<string, unknown> {
  const out: Record<string, unknown> = { id: widget.id, type: widget.type };
  if (widget.title) out.title = widget.title;
  if (widget.source) out.source = widget.source;
  if (widget.action) out.action = widget.action;
  if (Object.keys(widget.params).length > 0) out.params = widget.params;
  if (widget.thresholds.length > 0) out.thresholds = widget.thresholds;
  if (widget.link) out.link = widget.link;
  if (widget.refresh) out.refresh = widget.refresh;
  if (widget.period !== '24h') out.period = widget.period;
  out.layout = { x: widget.layout.x, y: widget.layout.y, w: widget.layout.w, h: widget.layout.h };
  return out;
}
