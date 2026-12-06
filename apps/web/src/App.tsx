import { type CSSProperties, type ReactElement, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { type Bootstrap, type CheckResult, type IntegrationInfo, type Theme, type Widget, type WidgetType, type Workspace, localized } from '@homelab/contracts';
import { call } from './admin';
import { AppIcon } from './appIcon';
import { AppPage } from './appPage';
import { NewAppDialog } from './newApp';
import { SettingsDialog } from './settings';
import { type AppContext, Ctx, makeTranslator, runContractCheck, useApp, useBootstrap, useLive, useNow } from './api';
import { Grid } from './grid';
import { LANGS, type Lang } from './i18n';
import { Icon } from './icons';
import { ActionButton, STATUS_COLOR, WidgetCard, integrationStatus } from './widgets';

// ───────────── Small persistent preferences (per browser until accounts exist) ─────────────

function usePreference(name: string): [string | null, (value: string) => void] {
  const [value, setValue] = useState<string | null>(() => {
    try {
      return localStorage.getItem(name);
    } catch {
      return null;
    }
  });
  const update = useCallback(
    (next: string) => {
      setValue(next);
      try {
        localStorage.setItem(name, next);
      } catch {
        // private mode — the choice lasts for this page only
      }
    },
    [name],
  );
  return [value, update];
}

function applyTheme(theme: Theme | undefined): void {
  if (!theme) return;
  const root = document.documentElement;
  for (const [token, color] of Object.entries(theme.tokens)) root.style.setProperty(`--${token}`, color);
  root.style.colorScheme = theme.mode;
  root.dataset.mode = theme.mode;
}

interface Route {
  dashboard?: string;
  app?: string;
}

/** #/d/<dashboard> and #/a/<app>; older links (#/<workspace>/<app>) still resolve. */
function readRoute(): Route {
  const [first, second] = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  if (first === 'a') return { app: second };
  if (first === 'd') return { dashboard: second };
  return second ? { app: second } : { dashboard: first };
}

// ───────────── Sidebar: dashboards, then applications by group ─────────────

function Sidebar({ workspace, route, onSettings, onAddApp }: { workspace: Workspace | undefined; route: Route; onSettings: () => void; onAddApp: () => void }): ReactElement {
  const { boot, states, tt, notify } = useApp();
  const [menuOpen, setMenuOpen] = useState(false);
  // Either section folds away; the choice is remembered in this browser.
  const [dashboardsFolded, setDashboardsFolded] = usePreference('homelab.menu.dashboards');
  const [appsFolded, setAppsFolded] = usePreference('homelab.menu.apps');
  const showDashboards = dashboardsFolded !== 'folded';
  const showApps = appsFolded !== 'folded';
  const needsSetup = useMemo(() => new Set(boot.issues.filter((issue) => issue.kind === 'setup').map((issue) => issue.app)), [boot.issues]);
  const groups = useMemo(() => {
    const byGroup = new Map<string, IntegrationInfo[]>();
    for (const integration of boot.integrations) byGroup.set(integration.group, [...(byGroup.get(integration.group) ?? []), integration]);
    return [...byGroup.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [boot.integrations]);

  const addDashboard = async (): Promise<void> => {
    const title = window.prompt(tt('dashboardName'))?.trim();
    if (!title) return;
    const outcome = (await call('POST', '/api/admin/workspaces', { title })) as { ok: boolean; message?: string; id?: string; data?: { id?: string } };
    if (!outcome.ok) return notify(outcome.message ?? tt('failed'), false);
    const id = outcome.id ?? outcome.data?.id;
    if (id) location.hash = `#/d/${id}`;
  };

  return (
    <aside className={`sidebar${menuOpen ? ' open' : ''}`} onClick={(event) => (event.target as HTMLElement).closest('a') && setMenuOpen(false)}>
      {/* Phones only: the tree is tucked behind this button. */}
      <button className="menu-toggle icon-button large" aria-label={tt('menu')} aria-expanded={menuOpen} onClick={() => setMenuOpen((open) => !open)}>
        <Icon name={menuOpen ? 'close' : 'list'} size={18} />
      </button>
      <a className="brand" href="#/">
        {/* Server rack: two lit units and one idle. Follows the theme's accent colour. */}
        <svg className="brand-mark" viewBox="0 0 64 64" aria-hidden="true">
          <rect width="64" height="64" rx="16" fill="var(--accent)" />
          <rect x="13" y="14" width="38" height="10" rx="3.5" fill="var(--onaccent)" />
          <rect x="13" y="27" width="38" height="10" rx="3.5" fill="var(--onaccent)" />
          <rect x="13" y="40" width="38" height="10" rx="3.5" fill="var(--onaccent)" />
          <circle cx="19.5" cy="19" r="2.2" fill="var(--brand-dot)" />
          <circle cx="19.5" cy="32" r="2.2" fill="var(--brand-dot)" />
          <circle cx="19.5" cy="45" r="2.2" fill="var(--accent)" />
        </svg>
        homelab
      </a>
      <nav className="tree">
        <div className="tree-section">
          <button className="tree-fold grow" aria-expanded={showDashboards} onClick={() => setDashboardsFolded(showDashboards ? 'folded' : 'open')}>
            <Icon name={showDashboards ? 'chevron-down' : 'chevron-right'} size={12} />
            {tt('dashboards')}
            {!showDashboards && <span className="tree-fold-count">{boot.workspaces.length}</span>}
          </button>
          {boot.settings.editing.enabled && (
            <button className="icon-button" aria-label={tt('newDashboard')} title={tt('newDashboard')} onClick={() => void addDashboard()}>
              <span aria-hidden="true">+</span>
            </button>
          )}
        </div>
        {showDashboards && boot.workspaces.map((item) => (
          <a key={item.id} className={`tree-row dashboard-row${!route.app && item.id === workspace?.id ? ' active' : ''}`} href={`#/d/${item.id}`}>
            <Icon name={item.icon} size={17} />
            <span className="ellipsis grow">{item.title}</span>
          </a>
        ))}

        <div className="tree-section">
          <button className="tree-fold grow" aria-expanded={showApps} onClick={() => setAppsFolded(showApps ? 'folded' : 'open')}>
            <Icon name={showApps ? 'chevron-down' : 'chevron-right'} size={12} />
            {tt('applications')}
            {!showApps && <span className="tree-fold-count">{boot.integrations.length}</span>}
          </button>
          {boot.settings.editing.enabled && (
            <button className="icon-button" aria-label={tt('addApp')} title={tt('addApp')} onClick={onAddApp}>
              <span aria-hidden="true">+</span>
            </button>
          )}
        </div>
        {showApps && groups.map(([group, items]) => (
          <div key={group}>
            <div className="tree-group">{group}</div>
            {items.map((integration) => {
              const status = integrationStatus(integration, states);
              return (
                <a key={integration.id} className={`tree-row app-row${route.app === integration.id ? ' active' : ''}`} href={`#/a/${integration.id}`}>
                  <AppIcon id={integration.id} adapter={integration.adapter} icon={integration.icon} size={17} />
                  <span className="ellipsis grow">{integration.title}</span>
                  {/* One marker per row: "needs a key" replaces the status dot. */}
                  {needsSetup.has(integration.id) ? (
                    <span className="setup-mark" title={tt('notConfigured')} aria-label={tt('notConfigured')}>
                      <Icon name="gear" size={13} />
                    </span>
                  ) : (
                    status && <span className="dot" style={{ background: STATUS_COLOR[status] }} aria-hidden="true" />
                  )}
                </a>
              );
            })}
          </div>
        ))}
      </nav>
      <button className="tree-row level0 settings-button" onClick={onSettings}>
        <Icon name="gear" size={17} />
        <span className="grow">{tt('settings')}</span>
        <span className="mono small muted">{boot.version}</span>
      </button>
    </aside>
  );
}

// ───────────── Shell ─────────────

function Shell({ boot, live }: { boot: Bootstrap; live: ReturnType<typeof useLive> }): ReactElement {
  const now = useNow(1000);
  const [route, setRoute] = useState<Route>(readRoute);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [addingApp, setAddingApp] = useState(false);
  const [editing, setEditing] = useState(false);
  const [toast, setToast] = useState<{ message: string; ok: boolean }>();
  const [storedLang, setStoredLang] = usePreference('homelab.lang');
  const [storedTheme, setStoredTheme] = usePreference('homelab.theme');

  const known = (id: string | null): id is string => id !== null && LANGS.some((item) => item.id === id);
  const lang: Lang = known(storedLang) ? storedLang : known(boot.settings.language) ? boot.settings.language : 'en';
  const theme = boot.themes.find((t) => t.id === storedTheme) ?? boot.themes.find((t) => t.id === boot.settings.defaultTheme) ?? boot.themes[0];

  useEffect(() => applyTheme(theme), [theme]);
  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);
  useEffect(() => {
    const onHash = (): void => setRoute(readRoute());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(undefined), 6000);
    return () => clearTimeout(timer);
  }, [toast]);

  const notify = useCallback((message: string, ok: boolean) => setToast({ message, ok }), []);
  const closeSettings = useCallback(() => setSettingsOpen(false), []);
  const tt = useMemo(() => makeTranslator(lang), [lang]);
  const context: AppContext = { boot, states: live.states, lang, now, tt, notify };

  // Unfilled keys are shown on the app they belong to, not as a page-wide error.
  const errors = boot.issues.filter((issue) => issue.kind !== 'setup');
  const workspace = boot.workspaces.find((w) => w.id === route.dashboard) ?? boot.workspaces[0];
  const integration = route.app ? boot.integrations.find((i) => i.id === route.app) : undefined;

  return (
    <Ctx.Provider value={context}>
      <div className="layout">
        <Sidebar workspace={workspace} route={route} onSettings={() => setSettingsOpen(true)} onAddApp={() => setAddingApp(true)} />
        <main className="main">
          {!live.connected && <div className="banner warn">{tt('connectionLost')}</div>}
          {errors.length > 0 && (
            <details className="banner bad">
              <summary>
                {tt('configIssues')} · {errors.length}
              </summary>
              <ul>
                {errors.map((issue, index) => (
                  <li key={index}>
                    <span className="mono">{issue.file}</span> — {issue.message}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {integration ? (
            <AppPage key={integration.id} integration={integration} />
          ) : workspace ? (
            <>
              <header className="page-head">
                <div>
                  <div className="eyebrow">{tt('dashboards')}</div>
                  <h1>{workspace.title}</h1>
                </div>
                {boot.settings.editing.enabled && workspace.widgets.length > 0 && (
                  <button className={editing ? 'button primary' : 'button'} aria-pressed={editing} onClick={() => setEditing((on) => !on)}>
                    <Icon name={editing ? 'check' : 'gear'} size={15} />
                    {editing ? tt('done') : tt('editLayout')}
                  </button>
                )}
              </header>
              {editing && <div className="edit-hint small muted">{tt('editLayoutHint')}</div>}
              <Grid
                saveUrl={`/api/admin/workspaces/${encodeURIComponent(workspace.id)}/layout`}
                removeUrl={(widgetId) => `/api/admin/workspaces/${encodeURIComponent(workspace.id)}/widgets/${encodeURIComponent(widgetId)}`}
                widgets={workspace.widgets}
                columns={workspace.columns}
                editing={editing && boot.settings.editing.enabled}
              />
            </>
          ) : (
            <div className="empty">{tt('noWidgets')}</div>
          )}
        </main>
      </div>
      {addingApp && (
        <NewAppDialog
          onClose={() => setAddingApp(false)}
          onCreated={(id) => {
            setAddingApp(false);
            location.hash = `#/a/${id}`;
          }}
        />
      )}
      {settingsOpen && (
        <SettingsDialog
          themeId={theme?.id ?? ''}
          onTheme={setStoredTheme}
          onLang={setStoredLang}
          onClose={closeSettings}
          onAddApp={() => {
            setSettingsOpen(false);
            setAddingApp(true);
          }}
        />
      )}
      {toast && (
        <div className={`toast ${toast.ok ? 'ok' : 'bad'}`} role="status">
          <Icon name={toast.ok ? 'check' : 'alert'} size={17} />
          {toast.message}
        </div>
      )}
    </Ctx.Provider>
  );
}

export function App(): ReactElement {
  const live = useLive();
  const { boot, error } = useBootstrap(live.epoch);
  // The server was rebuilt while this page was open: reload once to get the matching interface.
  const firstBuild = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!boot) return;
    if (firstBuild.current === undefined) firstBuild.current = boot.build;
    else if (firstBuild.current !== boot.build) location.reload();
  }, [boot]);
  if (!boot) return <div className="boot">{error ? `Cannot reach the server: ${error}` : 'Loading…'}</div>;
  return <Shell boot={boot} live={live} />;
}
