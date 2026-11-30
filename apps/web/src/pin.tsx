// "Add to dashboard" dialog: copies a widget onto one of the dashboards, or onto a new one.
import { type FormEvent, type ReactElement, useState } from 'react';
import type { Widget } from '@homelab/contracts';
import { call } from './admin';
import { useApp } from './api';
import { Icon } from './icons';
import { useEscape } from './settings';

const NEW = '\u0000new';

export function PinDialog({ widget, onClose }: { widget: Widget; onClose: () => void }): ReactElement {
  const { boot, tt, notify } = useApp();
  const [choice, setChoice] = useState(boot.workspaces[0]?.id ?? NEW);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  useEscape(onClose);

  const creating = choice === NEW;
  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    setBusy(true);
    let id = choice;
    let dashboard = boot.workspaces.find((item) => item.id === choice)?.title ?? name.trim();
    if (creating) {
      const created = await call('POST', '/api/admin/workspaces', { title: name.trim() });
      const createdId = (created.data as { id?: string } | undefined)?.id;
      if (!created.ok || !createdId) {
        setBusy(false);
        return notify(created.message ?? tt('failed'), false);
      }
      id = createdId;
      dashboard = name.trim();
    }
    const outcome = await call('POST', `/api/admin/workspaces/${encodeURIComponent(id)}/widgets`, {
      widget: {
        id: widget.id,
        type: widget.type,
        title: widget.title,
        source: widget.source,
        action: widget.action,
        params: widget.params,
        thresholds: widget.thresholds,
        link: widget.link,
        refresh: widget.refresh,
        period: widget.period,
        layout: { w: widget.layout.w, h: widget.layout.h },
      },
    });
    setBusy(false);
    if (!outcome.ok) return notify(outcome.message ?? tt('failed'), false);
    notify(tt('addedToDashboard', { name: dashboard }), true);
    onClose();
  };

  return (
    <div className="overlay" onClick={onClose}>
      <form className="dialog pin" role="dialog" aria-modal="true" aria-label={tt('addToDashboard')} onClick={(event) => event.stopPropagation()} onSubmit={(event) => void submit(event)}>
        <header className="dialog-head">
          <div>
            <h2>{tt('addToDashboard')}</h2>
            <div className="pin-sub">{widget.title}</div>
          </div>
          <button type="button" className="icon-button large" aria-label={tt('close')} onClick={onClose}>
            <Icon name="close" size={18} />
          </button>
        </header>
        <div className="dialog-body stretch">
          <div className="pin-list" role="radiogroup" aria-label={tt('addToDashboard')}>
            {boot.workspaces.map((workspace) => (
              <button key={workspace.id} type="button" role="radio" aria-checked={choice === workspace.id} className="pin-row" onClick={() => setChoice(workspace.id)}>
                <Icon name={workspace.icon} size={16} />
                <span className="pin-title">{workspace.title}</span>
                <span className="pin-count">{tt('widgetsCount', { n: workspace.widgets.length })}</span>
              </button>
            ))}
            <button type="button" role="radio" aria-checked={creating} className="pin-row" onClick={() => setChoice(NEW)}>
              <Icon name="grid" size={16} />
              <span className="pin-title">{tt('newDashboard')}</span>
            </button>
          </div>
          {creating && <input className="input" autoFocus required aria-label={tt('dashboardName')} placeholder={tt('dashboardName')} value={name} onChange={(event) => setName(event.target.value)} />}
          <div className="row end">
            <button type="button" className="button" onClick={onClose}>
              {tt('cancel')}
            </button>
            <button type="submit" className="button primary" disabled={busy || (creating && name.trim() === '')}>
              {tt('add')}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
