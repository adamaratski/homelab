// The page of one application: every widget it offers, on the same grid as a dashboard.
// The page is laid out automatically until it is rearranged; from then on it lives in the
// app's app.yaml as `widgets`. Any widget can be copied from here onto a dashboard.
import { type ReactElement, useState } from 'react';
import type { IntegrationInfo, Widget } from '@homelab/contracts';
import { AppConfigDialog, call } from './admin';
import { useApp } from './api';
import { AppIcon } from './appIcon';
import { Grid } from './grid';
import { Icon } from './icons';
import { PinDialog } from './pin';
import { STATUS_COLOR, integrationStatus } from './widgets';

export function AppPage({ integration }: { integration: IntegrationInfo }): ReactElement {
  const { boot, states, tt, notify } = useApp();
  const [configuring, setConfiguring] = useState(false);
  const [editing, setEditing] = useState(false);
  const [pinning, setPinning] = useState<Widget>();
  const status = integrationStatus(integration, states);
  const missing = boot.issues.filter((issue) => issue.kind === 'setup' && issue.app === integration.id).map((issue) => issue.secret ?? issue.message);
  const canEdit = integration.editable && boot.settings.editing.enabled;
  const arranging = editing && canEdit;
  const base = `/api/admin/apps/${encodeURIComponent(integration.id)}`;

  const reset = async (): Promise<void> => {
    if (!window.confirm(tt('resetLayoutConfirm'))) return;
    const outcome = await call('DELETE', `${base}/layout`);
    if (!outcome.ok) notify(outcome.message ?? tt('failed'), false);
  };

  return (
    <>
      <header className="page-head">
        <div className="row">
          <span className="app-icon" aria-hidden="true">
            <AppIcon id={integration.id} adapter={integration.adapter} icon={integration.icon} size={32} />
          </span>
          <div>
            <h1>{integration.title}</h1>
            <div className="row small muted">
              {status && (
                <span className="row tight" style={{ color: STATUS_COLOR[status] }}>
                  <span className="dot" style={{ background: STATUS_COLOR[status] }} aria-hidden="true" />
                  {{ ok: tt('online'), warn: tt('degraded'), bad: tt('offline'), unknown: tt('unknown') }[status]}
                </span>
              )}
              <span className="mono">{integration.adapter}</span>
              {integration.link && (
                <a className="mono" href={integration.link} target="_blank" rel="noreferrer">
                  {integration.link.replace(/^https?:\/\//, '')}
                </a>
              )}
              {arranging && !integration.customLayout && <span>· {tt('autoLayout')}</span>}
            </div>
          </div>
        </div>
        <div className="row wrap">
          {arranging && integration.customLayout && (
            <button className="button" onClick={() => void reset()}>
              <Icon name="refresh" size={15} />
              {tt('resetLayout')}
            </button>
          )}
          {canEdit && integration.widgets.length > 0 && (
            <button className={arranging ? 'button primary' : 'button'} aria-pressed={arranging} onClick={() => setEditing((on) => !on)}>
              <Icon name={arranging ? 'check' : 'grid'} size={15} />
              {arranging ? tt('done') : tt('editLayout')}
            </button>
          )}
          {integration.editable && (
            <button className="button" onClick={() => setConfiguring(true)}>
              <Icon name="gear" size={15} />
              {tt('configure')}
            </button>
          )}
          {integration.link && (
            <a className="button primary" href={integration.link} target="_blank" rel="noreferrer">
              {tt('open')}
              <Icon name="external" size={15} />
            </a>
          )}
        </div>
      </header>

      {missing.length > 0 && (
        <div className="setup-hint">
          <Icon name="gear" size={15} />
          <span className="grow">
            {tt('notConfigured')}: <span className="mono">{missing.join(', ')}</span>
          </span>
          {integration.editable && (
            <button className="button" onClick={() => setConfiguring(true)}>
              {tt('configure')}
            </button>
          )}
        </div>
      )}

      {arranging && <div className="edit-hint small muted">{tt('editLayoutHint')}</div>}
      <Grid
        className="single-app"
        saveUrl={`${base}/layout`}
        removeUrl={(widgetId) => `${base}/widgets/${encodeURIComponent(widgetId)}`}
        widgets={integration.widgets}
        columns={integration.columns}
        editing={arranging}
        onPin={boot.settings.editing.enabled ? setPinning : undefined}
      />

      {pinning && <PinDialog widget={pinning} onClose={() => setPinning(undefined)} />}
      {configuring && <AppConfigDialog id={integration.id} title={integration.title} onClose={() => setConfiguring(false)} />}
    </>
  );
}
