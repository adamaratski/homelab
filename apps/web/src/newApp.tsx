// "New app" dialog: pick an adapter, fill in the settings its config schema asks for.
// The server creates config/apps/<id>/ and files the app under the chosen group.
import { type FormEvent, type ReactElement, useEffect, useMemo, useState } from 'react';
import type { AdapterOption, NewAppRequest } from '@homelab/contracts';
import { type Result, call } from './admin';
import { useApp } from './api';
import { Icon } from './icons';
import { useEscape } from './settings';

export function NewAppDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }): ReactElement {
  const { boot, tt } = useApp();
  const [adapters, setAdapters] = useState<AdapterOption[]>();
  const [adapterId, setAdapterId] = useState('');
  const [id, setId] = useState('');
  const [idTouched, setIdTouched] = useState(false);
  const [title, setTitle] = useState('');
  const [link, setLink] = useState('');
  const groups = useMemo(() => [...new Set(boot.integrations.map((integration) => integration.group))].sort(), [boot.integrations]);
  const [group, setGroup] = useState(groups[0] ?? 'Apps');
  const [values, setValues] = useState<Record<string, string>>({});
  const [result, setResult] = useState<Result>();
  const [busy, setBusy] = useState(false);
  useEscape(onClose);

  const taken = useMemo(() => new Set(boot.integrations.map((integration) => integration.id)), [boot.integrations]);
  const adapter = adapters?.find((option) => option.id === adapterId);

  const choose = (option: AdapterOption): void => {
    setAdapterId(option.id);
    setTitle(option.title);
    setValues({});
    if (!idTouched) {
      let candidate = option.id;
      for (let n = 2; taken.has(candidate); n++) candidate = `${option.id}-${n}`;
      setId(candidate);
    }
  };

  useEffect(() => {
    void call('GET', '/api/admin/adapters').then((outcome) => {
      if (!outcome.ok) return setResult(outcome);
      const list = outcome.data as AdapterOption[];
      setAdapters(list);
      const first = list.find((option) => option.id === 'web') ?? list[0];
      if (first) choose(first);
    });
    // Runs once: the adapter list does not change while the dialog is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (!adapter) return;
    const request: NewAppRequest = {
      id,
      adapter: adapter.id,
      title,
      link,
      group: group.trim(),
      config: Object.fromEntries(adapter.fields.filter((field) => !field.secret).map((field) => [field.name, values[field.name] ?? ''])),
      secrets: Object.fromEntries(adapter.fields.filter((field) => field.secret).map((field) => [field.name, values[field.name] ?? ''])),
    };
    setBusy(true);
    const outcome = await call('POST', '/api/admin/apps', request);
    setBusy(false);
    setResult(outcome);
    if (outcome.ok) onCreated(id);
  };

  return (
    <div className="overlay" onClick={onClose}>
      <form className="dialog" role="dialog" aria-modal="true" aria-label={tt('newApp')} onClick={(event) => event.stopPropagation()} onSubmit={(event) => void submit(event)}>
        <header className="dialog-head">
          <h2>
            {tt('newApp')}
          </h2>
          <button type="button" className="icon-button large" aria-label={tt('close')} onClick={onClose}>
            <Icon name="close" size={18} />
          </button>
        </header>
        <div className="dialog-body stretch">
          <div className="form">
            <label className="field">
              <span>{tt('adapter')}</span>
              <select className="input" value={adapterId} onChange={(event) => {
                const option = adapters?.find((item) => item.id === event.target.value);
                if (option) choose(option);
              }}>
                {(adapters ?? []).map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.title} ({option.id})
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>{tt('appTitle')}</span>
              <input className="input" required value={title} onChange={(event) => setTitle(event.target.value)} />
            </label>
            <label className="field">
              <span>{tt('appId')}</span>
              <input
                className="input mono"
                required
                pattern="[a-z0-9][a-z0-9\-]*"
                value={id}
                onChange={(event) => {
                  setIdTouched(true);
                  setId(event.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-'));
                }}
              />
            </label>
            <label className="field">
              <span>{tt('group')}</span>
              <input className="input" required list="new-app-groups" value={group} onChange={(event) => setGroup(event.target.value)} />
              <datalist id="new-app-groups">
                {groups.map((item) => (
                  <option key={item} value={item} />
                ))}
              </datalist>
            </label>
            <label className="field wide">
              <span>{tt('appLink')}</span>
              <input className="input mono" type="url" placeholder="http://" value={link} onChange={(event) => setLink(event.target.value)} />
            </label>
          </div>

          {adapter && (
            <>
              <h3>{tt('adapterSettings', { adapter: adapter.id })}</h3>
              {adapter.fields.length === 0 && <p className="muted small">{tt('noSettings')}</p>}
              <div className="form">
                {adapter.fields.map((field) => (
                  <label key={field.name} className="field wide">
                    <span>
                      {field.title ?? field.name}
                      {(field.secret || !field.required) && <span className="muted"> · {field.secret ? tt('secretField') : tt('optional')}</span>}
                    </span>
                    <input
                      className="input mono"
                      type={field.secret ? 'password' : field.format === 'uri' ? 'url' : 'text'}
                      autoComplete={field.secret ? 'new-password' : 'off'}
                      placeholder={field.format === 'uri' ? 'http://192.168.1.10:8080' : undefined}
                      required={field.required && !field.secret}
                      value={values[field.name] ?? ''}
                      onChange={(event) => setValues((previous) => ({ ...previous, [field.name]: event.target.value }))}
                    />
                  </label>
                ))}
              </div>
            </>
          )}

          {result && !result.ok && <div className="banner bad small">{result.message}</div>}
          <div className="row end">
            <button type="button" className="button" onClick={onClose}>
              {tt('cancel')}
            </button>
            <button type="submit" className="button primary" disabled={busy || !adapter}>
              <Icon name={busy ? 'refresh' : 'check'} size={15} className={busy ? 'spin' : undefined} />
              {tt('create')}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
