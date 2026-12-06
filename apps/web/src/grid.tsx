// The widget grid of a workspace overview. In edit mode the tiles can be dragged and
// resized with the mouse; letting go writes the new positions to the workspace's YAML.
//
// While a tile is dragged it follows the pointer freely, a highlighted cell shows where it
// will snap to, and the tiles in the way step aside as it passes — each one glides to its
// new place (a FLIP animation: measured before and after the change, then the difference
// is played back as a transform). Letting go glides the tile into the highlighted cell;
// Escape puts everything back.
import { type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactElement, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Widget } from '@homelab/contracts';
import { call } from './admin';
import { useApp } from './api';
import { Icon } from './icons';
import { WidgetCard } from './widgets';

type Layout = Widget['layout'];
type Layouts = Record<string, Layout>;
const ROW = 124;
const GAP = 12;
const MAX_ROWS = 8;
/** Tiles making room. */
const GLIDE = 'transform 220ms cubic-bezier(0.2, 0.8, 0.3, 1)';
/** The dropped tile settling into its cell. */
const DROP = 'transform 160ms cubic-bezier(0.2, 0.8, 0.3, 1)';
/** The snap target moving to the next cell. */
const GHOST = 'transform 120ms ease-out';
/** How far past a cell boundary the tile has to go before the target follows, so it does not flicker at an edge. */
const HYSTERESIS = 12;
/** Near the top or bottom of the window the page scrolls by itself while dragging. */
const SCROLL_ZONE = 48;
const SCROLL_SPEED = 18;

const overlaps = (a: Layout, b: Layout): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const same = (a: Layout, b: Layout): boolean => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
const clamp = (value: number, low: number, high: number): number => Math.min(Math.max(value, low), high);

/** Whole cells moved, changing only once the pointer is clearly past the boundary. */
function snap(raw: number, current: number, step: number): number {
  return Math.abs(raw - current) > 0.5 + HYSTERESIS / step ? Math.round(raw) : current;
}

/**
 * Makes room for the tile that was just moved. A tile it lands on takes the vacated place
 * when it fits there (a swap); otherwise it is pushed down, and so on.
 */
function settle(layouts: Layouts, movedId: string, origin: Layout): Layouts {
  const next = Object.fromEntries(Object.entries(layouts).map(([id, layout]) => [id, { ...layout }]));
  const free = (id: string, place: Layout): boolean => Object.entries(next).every(([other, layout]) => other === id || !overlaps(place, layout));
  const queue = [movedId];
  for (let guard = 0; queue.length > 0 && guard < 500; guard++) {
    const id = queue.shift()!;
    for (const [other, layout] of Object.entries(next)) {
      if (other === id || other === movedId || !overlaps(next[id], layout)) continue;
      const swapped = { ...layout, x: origin.x, y: origin.y };
      if (id === movedId && layout.w <= origin.w && layout.h <= origin.h && free(other, swapped)) {
        layout.x = swapped.x;
        layout.y = swapped.y;
        continue;
      }
      layout.y = next[id].y + next[id].h;
      queue.push(other);
    }
  }
  return next;
}

interface Drag {
  id: string;
  mode: 'move' | 'resize';
  startX: number;
  startY: number;
  scrollY: number;
  /** The pointer's latest position, for scrolling by itself while it rests near an edge. */
  pointerX: number;
  pointerY: number;
  origin: Layout;
  /** The cell the tile will snap to. */
  target: Layout;
  /** Every position as it was when the drag began; each step is worked out from these. */
  start: Layouts;
  /** The edits in progress before this drag, restored by Escape. */
  previous: Layouts | undefined;
  columnStep: number;
  /** The tile and the grid on the page when the drag began; the tile stays within the grid. */
  tile: DOMRect;
  grid: DOMRect;
}

const placement = ({ x, y, w, h }: Layout, columns: number): CSSProperties =>
  // --mw: on a phone the grid has two columns; anything wider than one cell takes both.
  ({ '--mw': w > 1 ? 2 : 1, gridColumn: `${x + 1} / span ${Math.min(w, columns)}`, gridRow: `${y + 1} / span ${h}`, '--h': h }) as CSSProperties;

export function Grid({
  saveUrl,
  removeUrl,
  widgets,
  columns,
  editing,
  className,
  onPin,
}: {
  /** Where changed positions are PUT as { layouts }. */
  saveUrl: string;
  /** Where a widget is DELETEd from. */
  removeUrl: (widgetId: string) => string;
  widgets: Widget[];
  columns: number;
  editing: boolean;
  className?: string;
  /** Offers "add to a dashboard" on every tile. */
  onPin?: (widget: Widget) => void;
}): ReactElement {
  const { tt, notify } = useApp();
  const gridRef = useRef<HTMLDivElement>(null);
  const ghostRef = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | undefined>(undefined);
  const slots = useRef(new Map<string, HTMLElement>());
  // Where every tile (and the snap target) was on screen just before a change, for the glide that follows it.
  const before = useRef<{ slots: Map<string, DOMRect>; ghost?: DOMRect } | undefined>(undefined);
  // The tile just let go of; it settles a little faster than the ones making room.
  const dropped = useRef<string | undefined>(undefined);
  // Positions being edited; they replace the ones from the config until the server confirms.
  const [draft, setDraft] = useState<Layouts | undefined>(undefined);
  const [active, setActive] = useState<{ id: string; mode: Drag['mode'] }>();

  // The config changed (our own save came back, or the file was edited): start from it again.
  useEffect(() => setDraft(undefined), [widgets]);
  useEffect(() => {
    if (!editing) setDraft(undefined);
  }, [editing]);

  const current = (): Layouts => draft ?? Object.fromEntries(widgets.map((widget) => [widget.id, widget.layout]));

  const snapshot = (): void => {
    before.current = {
      slots: new Map([...slots.current].map(([id, element]) => [id, element.getBoundingClientRect()])),
      ghost: ghostRef.current?.getBoundingClientRect(),
    };
  };

  const glide = (element: HTMLElement, was: DOMRect | undefined, transition: string, still: boolean): void => {
    element.style.transition = 'none';
    element.style.transform = '';
    if (!was || still) return;
    const now = element.getBoundingClientRect();
    const dx = was.left - now.left;
    const dy = was.top - now.top;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
    element.style.transform = `translate(${dx}px, ${dy}px)`;
    void element.offsetWidth; // apply the starting point before the transition begins
    element.style.transition = transition;
    element.style.transform = '';
  };

  // Plays back the change: every tile that moved starts where it was and glides to its new cell.
  // The dragged tile is left alone — it is under the pointer.
  useLayoutEffect(() => {
    const previous = before.current;
    if (!previous) return;
    before.current = undefined;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    for (const [id, element] of slots.current) {
      if (id === drag.current?.id) continue;
      glide(element, previous.slots.get(id), id === dropped.current ? DROP : GLIDE, still);
    }
    dropped.current = undefined;
    if (ghostRef.current) glide(ghostRef.current, previous.ghost, GHOST, still);
  });

  /** Moves the tile with the pointer and, once it crosses into another cell, makes room there. */
  const follow = (): void => {
    const state = drag.current;
    const slot = state && slots.current.get(state.id);
    if (!state || !slot) return;
    const { origin, tile, grid, columnStep } = state;
    const scrolled = window.scrollY - state.scrollY;
    const rawX = state.pointerX - state.startX;
    const rawY = state.pointerY - state.startY + scrolled;
    let target: Layout;
    if (state.mode === 'move') {
      // Free movement, kept inside the grid…
      const offsetX = clamp(rawX, grid.left - tile.left, grid.right - tile.right);
      const offsetY = Math.max(rawY, grid.top - tile.top);
      slot.style.transform = `translate(${offsetX}px, ${offsetY}px)`;
      // …and a target that moves a whole cell at a time.
      const dx = snap(offsetX / columnStep, state.target.x - origin.x, columnStep);
      const dy = snap(offsetY / (ROW + GAP), state.target.y - origin.y, ROW + GAP);
      target = { ...origin, x: clamp(origin.x + dx, 0, columns - origin.w), y: Math.max(origin.y + dy, 0) };
    } else {
      // Between one cell and the grid's right edge, at most MAX_ROWS rows tall.
      const width = clamp(tile.width + rawX, columnStep - GAP, grid.right - tile.left);
      const height = clamp(tile.height + rawY, ROW, MAX_ROWS * (ROW + GAP) - GAP);
      slot.style.width = `${width}px`;
      slot.style.height = `${height}px`;
      const dw = snap((width - tile.width) / columnStep, state.target.w - origin.w, columnStep);
      const dh = snap((height - tile.height) / (ROW + GAP), state.target.h - origin.h, ROW + GAP);
      target = { ...origin, w: clamp(origin.w + dw, 1, columns - origin.x), h: clamp(origin.h + dh, 1, MAX_ROWS) };
    }
    if (same(state.target, target)) return;
    state.target = target;
    snapshot();
    setDraft(settle({ ...state.start, [state.id]: target }, state.id, origin));
  };

  // Near the top or bottom of the window the page scrolls by itself, so far cells can be reached.
  useEffect(() => {
    if (!active) return;
    let frame = 0;
    const tick = (): void => {
      const state = drag.current;
      if (!state) return;
      const y = state.pointerY;
      const speed = y < SCROLL_ZONE ? -(SCROLL_ZONE - y) : y > window.innerHeight - SCROLL_ZONE ? y - (window.innerHeight - SCROLL_ZONE) : 0;
      if (speed !== 0) {
        const top = window.scrollY;
        window.scrollBy(0, (speed / SCROLL_ZONE) * SCROLL_SPEED);
        if (window.scrollY !== top) follow();
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') cancel();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('keydown', onKey);
    };
  });

  const begin = (event: ReactPointerEvent, id: string, mode: Drag['mode']): void => {
    const grid = gridRef.current;
    const slot = slots.current.get(id);
    if (!grid || !slot || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    const start = current();
    drag.current = {
      id,
      mode,
      startX: event.clientX,
      startY: event.clientY,
      scrollY: window.scrollY,
      pointerX: event.clientX,
      pointerY: event.clientY,
      origin: { ...start[id] },
      target: { ...start[id] },
      start,
      previous: draft,
      columnStep: (grid.clientWidth + GAP) / columns,
      tile: slot.getBoundingClientRect(),
      grid: grid.getBoundingClientRect(),
    };
    slot.style.transition = 'none';
    slot.style.transform = '';
    setActive({ id, mode });
  };

  const move = (event: ReactPointerEvent): void => {
    const state = drag.current;
    if (!state) return;
    state.pointerX = event.clientX;
    state.pointerY = event.clientY;
    follow();
  };

  /** Ends the drag: the tile is measured where it is, so the next render glides it into place. */
  const release = (): Drag | undefined => {
    const state = drag.current;
    if (!state) return undefined;
    snapshot();
    drag.current = undefined;
    dropped.current = state.id;
    const slot = slots.current.get(state.id);
    if (slot) {
      slot.style.width = '';
      slot.style.height = '';
    }
    setActive(undefined);
    return state;
  };

  const cancel = (): void => {
    const state = release();
    if (!state) return;
    dropped.current = undefined; // back where it came from, at the same pace as the others
    setDraft(state.previous);
  };

  const finish = async (): Promise<void> => {
    if (!release()) return;
    const settled = draft;
    if (!settled) return;
    // Send only what actually differs from the config.
    const changed = Object.fromEntries(widgets.filter((widget) => settled[widget.id] && !same(widget.layout, settled[widget.id])).map((widget) => [widget.id, settled[widget.id]]));
    if (Object.keys(changed).length === 0) return;
    const outcome = await call('PUT', saveUrl, { layouts: changed });
    if (!outcome.ok) {
      notify(outcome.message ?? tt('failed'), false);
      snapshot();
      setDraft(undefined);
    }
  };

  const remove = async (widget: Widget): Promise<void> => {
    if (!window.confirm(tt('removeWidgetConfirm', { name: widget.title ?? widget.id }))) return;
    const outcome = await call('DELETE', removeUrl(widget.id));
    if (!outcome.ok) notify(outcome.message ?? tt('failed'), false);
  };

  if (widgets.length === 0) {
    return (
      <div className="empty">
        <div>{tt('noWidgets')}</div>
        <div className="muted small">{tt('addWidgetsHint')}</div>
      </div>
    );
  }

  const layouts = current();
  const dragging = active ? drag.current : undefined;
  const lastRow = Math.max(...Object.values(layouts).map((layout) => layout.y + layout.h));
  return (
    <div
      ref={gridRef}
      className={`grid${editing ? ' editing' : ''}${dragging ? ' dragging' : ''}${className ? ` ${className}` : ''}`}
      // In edit mode a few spare rows give somewhere to drop a tile.
      style={{ '--cols': columns, minHeight: editing ? (lastRow + 2) * (ROW + GAP) : undefined } as CSSProperties}
      onPointerMove={editing ? move : undefined}
      onPointerUp={editing ? () => void finish() : undefined}
      onPointerCancel={editing ? cancel : undefined}
    >
      {/* Where the dragged tile will land. */}
      {dragging && layouts[dragging.id] && <div ref={ghostRef} className="edit-ghost" style={placement(layouts[dragging.id], columns)} aria-hidden="true" />}
      {widgets.map((widget) => {
        const layout = layouts[widget.id] ?? widget.layout;
        if (!editing) return <WidgetCard key={widget.id} widget={widget} style={placement(layout, columns)} onPin={onPin ? () => onPin(widget) : undefined} />;
        const isActive = active?.id === widget.id;
        // The dragged tile keeps its starting cell and is carried by a transform, so it moves with the pointer, not in steps.
        const shown = dragging?.id === widget.id ? dragging.origin : layout;
        return (
          <div
            key={widget.id}
            ref={(element) => {
              if (element) slots.current.set(widget.id, element);
              else slots.current.delete(widget.id);
            }}
            className={`edit-slot${isActive ? ` active ${active.mode === 'move' ? 'moving' : 'resizing'}` : ''}`}
            style={placement(shown, columns)}
          >
            <WidgetCard widget={widget} />
            {/* The veil takes the pointer so the tile underneath does not react while it is arranged. */}
            <div className="edit-veil" onPointerDown={(event) => begin(event, widget.id, 'move')} title={widget.title ?? widget.id}>
              <span className="edit-grip" aria-hidden="true" />
              <span className="edit-size mono">
                {layout.w}×{layout.h}
              </span>
            </div>
            <button className="edit-remove" title={tt('remove')} aria-label={`${tt('remove')}: ${widget.title ?? widget.id}`} onPointerDown={(event) => event.stopPropagation()} onClick={() => void remove(widget)}>
              <Icon name="close" size={13} />
            </button>
            <div className="edit-handle" onPointerDown={(event) => begin(event, widget.id, 'resize')} aria-hidden="true" />
          </div>
        );
      })}
    </div>
  );
}
