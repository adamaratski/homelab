// The widget grid of a workspace overview. In edit mode the tiles can be dragged and
// resized with the mouse; letting go writes the new positions to the workspace's YAML.
import { type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactElement, useEffect, useRef, useState } from 'react';
import type { Widget } from '@homelab/contracts';
import { call } from './admin';
import { useApp } from './api';
import { Icon } from './icons';
import { WidgetCard } from './widgets';

type Layout = Widget['layout'];
const ROW = 124;
const GAP = 12;

const overlaps = (a: Layout, b: Layout): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/**
 * Makes room for the tile that was just moved. A tile it lands on takes the vacated place
 * when it fits there (a swap); otherwise it is pushed down, and so on.
 */
function settle(layouts: Record<string, Layout>, movedId: string, origin: Layout): Record<string, Layout> {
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
  origin: Layout;
  columnStep: number;
}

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
  const drag = useRef<Drag | undefined>(undefined);
  // Positions being edited; they replace the ones from the config until the server confirms.
  const [draft, setDraft] = useState<Record<string, Layout> | undefined>(undefined);
  const [activeId, setActiveId] = useState<string>();

  // The config changed (our own save came back, or the file was edited): start from it again.
  useEffect(() => setDraft(undefined), [widgets]);
  useEffect(() => {
    if (!editing) setDraft(undefined);
  }, [editing]);

  const current = (): Record<string, Layout> => draft ?? Object.fromEntries(widgets.map((widget) => [widget.id, widget.layout]));

  const begin = (event: ReactPointerEvent, id: string, mode: Drag['mode']): void => {
    const grid = gridRef.current;
    if (!grid || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    drag.current = { id, mode, startX: event.clientX, startY: event.clientY, origin: { ...current()[id] }, columnStep: (grid.clientWidth + GAP) / columns };
    setActiveId(id);
  };

  const move = (event: ReactPointerEvent): void => {
    const active = drag.current;
    if (!active) return;
    const dx = Math.round((event.clientX - active.startX) / active.columnStep);
    const dy = Math.round((event.clientY - active.startY) / (ROW + GAP));
    const origin = active.origin;
    const layout: Layout =
      active.mode === 'move'
        ? { ...origin, x: Math.min(Math.max(origin.x + dx, 0), columns - origin.w), y: Math.max(origin.y + dy, 0) }
        : { ...origin, w: Math.min(Math.max(origin.w + dx, 1), columns - origin.x), h: Math.min(Math.max(origin.h + dy, 1), 8) };
    const base = current();
    const previous = base[active.id];
    if (previous.x === layout.x && previous.y === layout.y && previous.w === layout.w && previous.h === layout.h) return;
    setDraft({ ...base, [active.id]: layout });
  };

  const finish = async (): Promise<void> => {
    const active = drag.current;
    drag.current = undefined;
    setActiveId(undefined);
    if (!active || !draft) return;
    const settled = settle(draft, active.id, active.origin);
    setDraft(settled);
    // Send only what actually differs from the config.
    const changed = Object.fromEntries(
      widgets.filter((widget) => JSON.stringify(widget.layout) !== JSON.stringify(settled[widget.id])).map((widget) => [widget.id, settled[widget.id]]),
    );
    if (Object.keys(changed).length === 0) return;
    const outcome = await call('PUT', saveUrl, { layouts: changed });
    if (!outcome.ok) {
      notify(outcome.message ?? tt('failed'), false);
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
  const lastRow = Math.max(...Object.values(layouts).map((layout) => layout.y + layout.h));
  return (
    <div
      ref={gridRef}
      className={`grid${editing ? ' editing' : ''}${className ? ` ${className}` : ''}`}
      // In edit mode a few spare rows give somewhere to drop a tile.
      style={{ '--cols': columns, minHeight: editing ? (lastRow + 2) * (ROW + GAP) : undefined } as CSSProperties}
      onPointerMove={editing ? move : undefined}
      onPointerUp={editing ? () => void finish() : undefined}
      onPointerCancel={editing ? () => void finish() : undefined}
    >
      {widgets.map((widget) => {
        const { x, y, w, h } = layouts[widget.id] ?? widget.layout;
        const span = Math.min(w, columns);
        // --mw: on a phone the grid has two columns; anything wider than one cell takes both.
        const style = { '--mw': w > 1 ? 2 : 1, gridColumn: `${x + 1} / span ${span}`, gridRow: `${y + 1} / span ${h}`, '--h': h } as CSSProperties;
        if (!editing) return <WidgetCard key={widget.id} widget={widget} style={style} onPin={onPin ? () => onPin(widget) : undefined} />;
        return (
          <div key={widget.id} className={`edit-slot${activeId === widget.id ? ' active' : ''}`} style={style}>
            <WidgetCard widget={widget} />
            {/* The veil takes the pointer so the tile underneath does not react while it is arranged. */}
            <div className="edit-veil" onPointerDown={(event) => begin(event, widget.id, 'move')} title={widget.title ?? widget.id}>
              <span className="edit-grip" aria-hidden="true" />
              <span className="edit-size mono">
                {w}×{h}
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
