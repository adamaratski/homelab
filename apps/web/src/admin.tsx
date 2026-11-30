// The "Configure" dialog of one app: keys, adapter and connection settings.
// It edits the files in config/apps/<id>/ through the server.
import { type FormEvent, type ReactElement, useCallback, useEffect, useState } from 'react';
import type { AppDocument, SecretInfo } from '@homelab/contracts';
import { useApp } from './api';
import { Icon } from './icons';
import { useEscape } from './settings';

export interface Result {
  ok: boolean;
  message?: string;
}

export async function call(method: string, url: string, body?: unknown): Promise<Result & { data?: unknown }> {
  try {
    const response = await fetch(url, {
      method,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = (await response.json().catch(() => ({}))) as { ok?: boolean; message?: string };
    if (!response.ok) return { ok: false, message: data.message ?? `HTTP ${response.status}` };
    return { ok: true, data };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}

function Feedback({ result }: { result: Result | undefined }): ReactElement | null {
  const { tt } = useApp();
  if (!result) return null;
  return <div className={`banner ${result.ok ? 'ok' : 'bad'} small`}>{result.ok ? tt('saved') : result.message}</div>;
}

// ───────────── Keys ─────────────

function KeysPanel({ id, secrets, onChanged }: { id: string; secrets: SecretInfo[]; onChanged: () => void }): ReactElement {
  const { tt } = useApp();
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [newName, setNewName] = useState('');
  const [newValue, setNewValue] = useState('');
  const [result, setResult] = useState<Result>();
  const base = `/api/admin/apps/${encodeURIComponent(id)}/secrets/`;

  // One Save for everything that was typed, so no field is left behind.
  const pending = [...Object.entries(drafts).filter(([, value]) => value !== ''), ...(newName && newValue ? [[newName, newValue] as [string, string]] : [])];
  const saveAll = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    let outcome: Result = { ok: true };
    for (const [name, value] of pending) {
      outcome = await call('PUT', base + encodeURIComponent(name), { value });
      if (!outcome.ok) {
        outcome = { ok: false, message: `${name}: ${outcome.message ?? ''}` };
        break;
      }
      setDrafts((previous) => ({ ...previous, [name]: '' }));
      if (name === newName) {
        setNewName('');
        setNewValue('');
      }
    }
    setResult(outcome);
    onChanged();
  };
  // Addresses, logins and names are not secrets while being typed; everything else is masked.
  const inputType = (name: string): string => (/(EMAIL|USER|LOGIN|URL|HOST|NAME|DATABASE|_ID$)/.test(name) && !/(PASS|TOKEN|KEY|SECRET)/.test(name) ? 'text' : 'password');
  const remove = async (name: string): Promise<void> => {
    const outcome = await call('DELETE', base + encodeURIComponent(name));
    setResult(outcome);
    if (outcome.ok) onChanged();
  };

  return (
    <form className="panel" onSubmit={(event) => void saveAll(event)}>
      <p className="muted small">{tt('keysHint', { id })}</p>
      {secrets.map((secret) => (
        <div key={secret.name} className="key-row">
          <div className="key-name">
            <label htmlFor={`key-${secret.name}`} className="mono">
              {secret.name}
            </label>
            <span className={`badge ${secret.set ? 'ok' : 'warn'}`}>{secret.source === 'app' ? tt('setInApp') : secret.source === 'env' ? tt('setInEnv') : tt('notSet')}</span>
          </div>
          <input
            id={`key-${secret.name}`}
            className="input mono"
            type={inputType(secret.name)}
            autoComplete={inputType(secret.name) === 'password' ? 'new-password' : 'off'}
            placeholder={tt('newValue')}
            value={drafts[secret.name] ?? ''}
            onChange={(event) => {
              setResult(undefined);
              setDrafts((previous) => ({ ...previous, [secret.name]: event.target.value }));
            }}
          />
          <button type="button" className="button" disabled={secret.source !== 'app'} onClick={() => void remove(secret.name)}>
            {tt('remove')}
          </button>
        </div>
      ))}
      <div className="key-row">
        <input className="input mono" aria-label={tt('keyName')} placeholder={`${tt('addKey')}: ${tt('keyName')}`} value={newName} onChange={(event) => setNewName(event.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '_'))} />
        <input className="input mono" type={inputType(newName)} autoComplete="off" aria-label={tt('newValue')} placeholder={tt('newValue')} value={newValue} onChange={(event) => setNewValue(event.target.value)} />
        <span />
      </div>
      <div className="row wrap">
        <button type="submit" className="button primary" disabled={pending.length === 0}>
          <Icon name="check" size={15} />
          {tt('save')}
          {pending.length > 1 ? ` (${pending.length})` : ''}
        </button>
        {pending.length > 0 && <span className="muted small">{tt('unsaved')}</span>}
      </div>
      <Feedback result={result} />
    </form>
  );
}

// ───────────── YAML editor shared by "Adapter" and "Connection" ─────────────

function YamlPanel(props: { label: string; hint: string; initial: string; readOnly?: boolean; onSave: (yaml: string) => Promise<Result>; extra?: ReactElement }): ReactElement {
  const { tt } = useApp();
  const [text, setText] = useState(props.initial);
  const [result, setResult] = useState<Result>();
  const [busy, setBusy] = useState(false);
  useEffect(() => setText(props.initial), [props.initial]);
  const dirty = text !== props.initial;

  const save = async (): Promise<void> => {
    setBusy(true);
    setResult(await props.onSave(text));
    setBusy(false);
  };

  return (
    <div className="panel">
      <p className="muted small">{props.hint}</p>
      <textarea
        className="code"
        aria-label={props.label}
        spellCheck={false}
        readOnly={props.readOnly}
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          setResult(undefined);
        }}
        onKeyDown={(event) => {
          // Tab inserts two spaces instead of leaving the editor (Escape then Tab still moves focus).
          if (event.key === 'Tab' && !event.shiftKey) {
            event.preventDefault();
            const area = event.currentTarget;
            const { selectionStart, selectionEnd } = area;
            const next = `${text.slice(0, selectionStart)}  ${text.slice(selectionEnd)}`;
            setText(next);
            requestAnimationFrame(() => area.setSelectionRange(selectionStart + 2, selectionStart + 2));
          }
        }}
      />
      {!props.readOnly && (
        <div className="row wrap">
          <button className="button primary" disabled={busy || !dirty || text.trim() === ''} onClick={() => void save()}>
            <Icon name={busy ? 'refresh' : 'check'} size={15} className={busy ? 'spin' : undefined} />
            {tt('save')}
          </button>
          {props.extra}
          {dirty && <span className="muted small">{tt('unsaved')}</span>}
        </div>
      )}
      <Feedback result={result} />
    </div>
  );
}

const NEW_ADAPTER = (id: string): string => `adapter: ${id}
title: ${id}
http:
  baseUrl: "{{config.url}}"
channels:
  health:http:
    title: Availability
    anyStatus: true
    request: { method: GET, path: / }
    map:
      status: ok
      latencyMs: $latencyMs
`;

// ───────────── Dialog ─────────────

type Tab = 'keys' | 'adapter' | 'app';

export function AppConfigDialog({ id, title, onClose }: { id: string; title: string; onClose: () => void }): ReactElement {
  const { tt } = useApp();
  const [tab, setTab] = useState<Tab>('keys');
  useEscape(onClose);
  const [document, setDocument] = useState<AppDocument>();
  const [error, setError] = useState<string>();
  const base = `/api/admin/apps/${encodeURIComponent(id)}`;

  const load = useCallback(async () => {
    const outcome = await call('GET', base);
    if (outcome.ok) {
      setDocument(outcome.data as AppDocument);
      setError(undefined);
    } else setError(outcome.message);
  }, [base]);
  useEffect(() => void load(), [load]);

  const saveTo = (path: string) => async (yaml: string): Promise<Result> => {
    const outcome = await call('PUT', `${base}/${path}`, { yaml });
    if (outcome.ok) await load();
    return outcome;
  };
  const [removing, setRemoving] = useState(false);
  const remove = async (): Promise<void> => {
    const outcome = await call('DELETE', base);
    if (!outcome.ok) return setError(outcome.message);
    onClose();
    location.hash = '#/';
  };
  const revert = async (): Promise<void> => {
    const outcome = await call('DELETE', `${base}/adapter`);
    if (outcome.ok) await load();
    else setError(outcome.message);
  };

  const adapterHint = !document
    ? ''
    : document.adapterSource === 'local'
      ? tt('adapterOwn', { id })
      : document.adapterSource === 'builtin'
        ? tt('adapterBuiltin', { adapter: document.adapterId })
        : document.adapterSource === 'none'
          ? tt('adapterMissing', { adapter: document.adapterId })
          : tt('adapterShared', { adapter: document.adapterId, source: document.adapterSource });

  return (
    <div className="overlay" onClick={onClose}>
      <div className="dialog wide" role="dialog" aria-modal="true" aria-label={`${tt('configure')}: ${title}`} onClick={(event) => event.stopPropagation()}>
        <header className="dialog-head">
          <h2>
            {tt('configure')} · {title}
          </h2>
          <button className="icon-button large" aria-label={tt('close')} onClick={onClose}>
            <Icon name="close" size={18} />
          </button>
        </header>
        <div className="dialog-body stretch">
          <div className="segmented" role="tablist">
            {(['keys', 'adapter', 'app'] as Tab[]).map((item) => (
              <button key={item} role="tab" aria-selected={tab === item} className={tab === item ? 'on' : ''} onClick={() => setTab(item)}>
                {item === 'keys' ? tt('keys') : item === 'adapter' ? tt('adapter') : tt('connection')}
              </button>
            ))}
          </div>
          {error && <div className="banner bad small">{error}</div>}
          {!document && !error && <div className="muted small">{tt('loading')}…</div>}
          {document && tab === 'keys' && <KeysPanel id={id} secrets={document.secrets} onChanged={() => void load()} />}
          {document && tab === 'adapter' && (
            <YamlPanel
              label={tt('adapter')}
              hint={adapterHint}
              initial={document.adapterSource === 'none' ? NEW_ADAPTER(document.adapterId || id) : document.adapterYaml}
              readOnly={document.adapterSource === 'builtin'}
              onSave={saveTo('adapter')}
              extra={
                document.adapterSource === 'local' ? (
                  <button className="button" onClick={() => void revert()}>
                    {tt('revertAdapter')}
                  </button>
                ) : undefined
              }
            />
          )}
          {document && tab === 'app' && (
            <>
              <YamlPanel label={tt('connection')} hint={tt('connectionHint', { id })} initial={document.appYaml} onSave={saveTo('app')} />
              <div className="danger-zone">
                {removing ? (
                  <>
                    <span className="small grow">{tt('removeAppConfirm', { name: title })}</span>
                    <button className="button" onClick={() => setRemoving(false)}>
                      {tt('cancel')}
                    </button>
                    <button className="button danger" onClick={() => void remove()}>
                      {tt('removeApp')}
                    </button>
                  </>
                ) : (
                  <button className="button" onClick={() => setRemoving(true)}>
                    {tt('removeApp')}
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
