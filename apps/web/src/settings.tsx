// Settings window: appearance, the list of apps, diagnostics and system facts.
import { type CSSProperties, type ReactElement, useEffect, useMemo, useState } from 'react';
import type { CheckResult } from '@homelab/contracts';
import { runContractCheck, useApp } from './api';
import { AppIcon } from './appIcon';
import { LANGS, type Lang } from './i18n';
import { Icon } from './icons';
import { STATUS_COLOR, integrationStatus } from './widgets';

/** Closes a dialog on Escape while it is open. */
export function useEscape(onClose: () => void): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
}

type Section = 'look' | 'apps' | 'diagnostics' | 'about';

export function SettingsDialog(props: { themeId: string; onTheme: (id: string) => void; onLang: (lang: Lang) => void; onAddApp: () => void; onClose: () => void }): ReactElement {
  const { boot, states, lang, tt } = useApp();
  const [section, setSection] = useState<Section>('look');
  const [results, setResults] = useState<CheckResult[]>();
  const [checking, setChecking] = useState(false);
  useEscape(props.onClose);

  const errors = boot.issues.filter((issue) => issue.kind !== 'setup');
  const setup = boot.issues.filter((issue) => issue.kind === 'setup');
  const setupByApp = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const issue of setup) if (issue.app) map.set(issue.app, [...(map.get(issue.app) ?? []), issue.secret ?? '']);
    return map;
  }, [setup]);
  // An app page lives under a workspace: use the one whose tree lists the app.
  const pageOf = (id: string): string => {
    const home = boot.workspaces.find((workspace) => workspace.tree.some((group) => group.items.includes(id))) ?? boot.workspaces[0];
    return `#/${home?.id ?? ''}/${id}`;
  };

  const check = async (): Promise<void> => {
    setChecking(true);
    try {
      setResults(await runContractCheck());
    } catch (e) {
      setResults([{ integration: '-', adapter: '-', target: 'check', kind: 'manifest', ok: false, message: e instanceof Error ? e.message : String(e) }]);
    }
    setChecking(false);
  };
  const failed = results?.filter((result) => !result.ok) ?? [];
  const passed = results?.filter((result) => result.ok && !result.skipped) ?? [];

  const sections: { id: Section; label: string; icon: string; count?: number }[] = [
    { id: 'look', label: tt('appearance'), icon: 'palette' },
    { id: 'apps', label: tt('apps'), icon: 'grid', count: boot.integrations.length },
    { id: 'diagnostics', label: tt('diagnostics'), icon: 'alert', count: errors.length + setupByApp.size || undefined },
    { id: 'about', label: tt('about'), icon: 'cpu' },
  ];

  return (
    <div className="overlay" onClick={props.onClose}>
      <div className="dialog wide settings" role="dialog" aria-modal="true" aria-label={tt('settings')} onClick={(event) => event.stopPropagation()}>
        <header className="dialog-head">
          <h2>{tt('settings')}</h2>
          <button className="icon-button large" aria-label={tt('close')} onClick={props.onClose}>
            <Icon name="close" size={18} />
          </button>
        </header>
        <div className="settings-body">
          <nav className="settings-nav" aria-label={tt('settings')}>
            {sections.map((item) => (
              <button key={item.id} className={`tree-row${section === item.id ? ' active' : ''}`} aria-current={section === item.id} onClick={() => setSection(item.id)}>
                <Icon name={item.icon} size={17} />
                <span className="grow">{item.label}</span>
                {item.count !== undefined && <span className="mono small muted">{item.count}</span>}
              </button>
            ))}
          </nav>

          <div className="settings-pane">
            {section === 'look' && (
              <>
                <section className="settings-block">
                  <h3>{tt('theme')}</h3>
                  <div className="themes">
                    {boot.themes.map((theme) => {
                      const vars = Object.fromEntries(Object.entries(theme.tokens).map(([token, color]) => [`--${token}`, color])) as CSSProperties;
                      const selected = theme.id === props.themeId;
                      return (
                        <button key={theme.id} className={`theme-card${selected ? ' selected' : ''}`} style={vars} aria-pressed={selected} onClick={() => props.onTheme(theme.id)}>
                          <span className="theme-preview" aria-hidden="true">
                            <span className="theme-top">
                              <i style={{ background: 'var(--accent)' }} />
                              <b />
                            </span>
                            <span className="theme-bars">
                              {['d1', 'd2', 'd3', 'd4', 'ok', 'bad'].map((token, index) => (
                                <i key={token} style={{ background: `var(--${token})`, height: `${[40, 70, 55, 100, 30, 60][index]}%` }} />
                              ))}
                            </span>
                          </span>
                          <span className="row between">
                            <span className="ellipsis">{theme.name}</span>
                            {selected && <Icon name="check" size={15} />}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </section>
                <section className="settings-block">
                  <div className="settings-row">
                    <label htmlFor="settings-language">
                      <span className="settings-label">{tt('language')}</span>
                      <span className="muted small">{tt('languageHint')}</span>
                    </label>
                    <select id="settings-language" className="input" value={lang} onChange={(event) => props.onLang(event.target.value)}>
                      {LANGS.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </section>
              </>
            )}

            {section === 'apps' && (
              <section className="settings-block">
                <div className="row between">
                  <h3>
                    {tt('apps')} · {boot.integrations.length}
                  </h3>
                  {boot.settings.editing.enabled && (
                    <button className="button" onClick={props.onAddApp}>
                      + {tt('addApp')}
                    </button>
                  )}
                </div>
                <ul className="settings-list">
                  {boot.integrations.map((integration) => {
                    const status = integrationStatus(integration, states);
                    const missing = setupByApp.get(integration.id);
                    return (
                      <li key={integration.id}>
                        <a className="settings-app" href={pageOf(integration.id)} onClick={props.onClose}>
                          <AppIcon id={integration.id} adapter={integration.adapter} icon={integration.icon} size={20} />
                          <span className="grow ellipsis">
                            <span className="settings-label">{integration.title}</span>
                            <span className="muted small mono"> {integration.adapter}</span>
                          </span>
                          {missing && <span className="badge warn">{tt('notConfigured')}</span>}
                          {status && <span className="dot" style={{ background: STATUS_COLOR[status] }} aria-hidden="true" />}
                          <Icon name="chevron-right" size={15} />
                        </a>
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}

            {section === 'diagnostics' && (
              <>
                <section className="settings-block">
                  <h3>{tt('configIssues')}</h3>
                  {errors.length === 0 ? (
                    <div className="settings-ok">
                      <Icon name="check" size={16} />
                      {tt('noProblems')}
                    </div>
                  ) : (
                    <ul className="settings-list">
                      {errors.map((issue, index) => (
                        <li key={index} className="settings-issue">
                          <span className="mono small">{issue.file}</span>
                          <span className="small">{issue.message}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
                <section className="settings-block">
                  <h3>{tt('keysMissing')}</h3>
                  {setupByApp.size === 0 ? (
                    <div className="settings-ok">
                      <Icon name="check" size={16} />
                      {tt('allKeysSet')}
                    </div>
                  ) : (
                    <ul className="settings-list">
                      {[...setupByApp].map(([id, names]) => {
                        const integration = boot.integrations.find((item) => item.id === id);
                        return (
                          <li key={id}>
                            <a className="settings-app" href={pageOf(id)} onClick={props.onClose}>
                              <AppIcon id={id} adapter={integration?.adapter} icon={integration?.icon} size={20} />
                              <span className="settings-label">{integration?.title ?? id}</span>
                              <span className="grow mono small muted ellipsis">{names.join(', ')}</span>
                              <Icon name="chevron-right" size={15} />
                            </a>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>
                <section className="settings-block">
                  <div className="settings-row">
                    <div>
                      <span className="settings-label">{tt('contractCheck')}</span>
                      <span className="muted small">{tt('checkHint')}</span>
                    </div>
                    <button className="button" disabled={checking} onClick={() => void check()}>
                      <Icon name={checking ? 'refresh' : 'play'} size={15} className={checking ? 'spin' : undefined} />
                      {tt('runCheck')}
                    </button>
                  </div>
                  {results && (
                    <>
                      <div className="row wrap">
                        <span className="badge ok">
                          {passed.length} {tt('passed')}
                        </span>
                        <span className={`badge ${failed.length ? 'bad' : ''}`}>
                          {failed.length} {tt('failed').toLowerCase()}
                        </span>
                        <span className="badge">
                          {results.length - passed.length - failed.length} {tt('skipped')}
                        </span>
                      </div>
                      <ul className="check-list">
                        {[...failed, ...results.filter((result) => result.ok)].map((result, index) => (
                          <li key={index}>
                            <span className={`badge ${result.skipped ? '' : result.ok ? 'ok' : 'bad'}`}>{result.skipped ? tt('skipped') : result.ok ? tt('passed') : tt('failed')}</span>
                            <span className="mono small nowrap">
                              {result.integration}.{result.target}
                            </span>
                            <span className="muted small ellipsis grow">{result.message ?? (typeof result.sample === 'string' ? result.sample : '')}</span>
                            {result.ms !== undefined && <span className="mono small muted nowrap">{result.ms} ms</span>}
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                </section>
              </>
            )}

            {section === 'about' && (
              <section className="settings-block">
                <h3>homelab</h3>
                <dl className="settings-facts">
                  <dt>{tt('version')}</dt>
                  <dd className="mono">{boot.version}</dd>
                  <dt>{tt('apps')}</dt>
                  <dd className="mono">{boot.integrations.length}</dd>
                  <dt>{tt('workspaces')}</dt>
                  <dd className="mono">{boot.workspaces.length}</dd>
                  <dt>{tt('themes')}</dt>
                  <dd className="mono">{boot.themes.length}</dd>
                  <dt>{tt('channels')}</dt>
                  <dd className="mono">{Object.keys(states).length}</dd>
                  <dt>{tt('editingFromUi')}</dt>
                  <dd>{boot.settings.editing.enabled ? tt('on') : tt('off')}</dd>
                  <dt>{tt('actions')}</dt>
                  <dd>{boot.settings.actions.enabled ? tt('on') : tt('off')}</dd>
                  <dt>{tt('remoteIcons')}</dt>
                  <dd>{boot.settings.icons.remote ? tt('on') : tt('off')}</dd>
                </dl>
                <p className="muted small">{tt('settingsFile')}</p>
              </section>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
