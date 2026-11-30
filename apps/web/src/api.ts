// Talks to the server: bootstrap, the live event stream, history and commands.
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import type { Bootstrap, ChannelState, CheckResult, TimeseriesData } from '@homelab/contracts';
import { type Lang, type MessageKey, t } from './i18n';

export interface AppContext {
  boot: Bootstrap;
  states: Record<string, ChannelState>;
  lang: Lang;
  now: number;
  tt: (key: MessageKey, vars?: Record<string, string | number>) => string;
  notify: (message: string, ok: boolean) => void;
}

export const Ctx = createContext<AppContext | null>(null);

export function useApp(): AppContext {
  const value = useContext(Ctx);
  if (!value) throw new Error('App context is missing');
  return value;
}

export function makeTranslator(lang: Lang): AppContext['tt'] {
  return (key, vars) => t(lang, key, vars);
}

export function useBootstrap(epoch: number): { boot?: Bootstrap; error?: string } {
  const [boot, setBoot] = useState<Bootstrap>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let alive = true;
    fetch('/api/bootstrap')
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json() as Promise<Bootstrap>;
      })
      .then((data) => {
        if (!alive) return;
        setBoot(data);
        setError(undefined);
      })
      .catch((e: unknown) => {
        if (alive) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      alive = false;
    };
  }, [epoch]);
  return { boot, error };
}

/** Live channel states over server-sent events. `epoch` grows whenever the config must be re-read. */
export function useLive(): { states: Record<string, ChannelState>; connected: boolean; epoch: number } {
  const [states, setStates] = useState<Record<string, ChannelState>>({});
  const [connected, setConnected] = useState(true);
  const [epoch, setEpoch] = useState(0);
  const dropped = useRef(false);
  useEffect(() => {
    const source = new EventSource('/api/stream');
    source.onopen = () => {
      setConnected(true);
      // The server may have restarted with a new config while we were away.
      if (dropped.current) setEpoch((n) => n + 1);
      dropped.current = false;
    };
    source.onerror = () => {
      setConnected(false);
      dropped.current = true;
    };
    source.addEventListener('snapshot', (event) => {
      const list = JSON.parse((event as MessageEvent<string>).data) as ChannelState[];
      setStates(Object.fromEntries(list.map((state) => [state.key, state])));
    });
    source.addEventListener('update', (event) => {
      const state = JSON.parse((event as MessageEvent<string>).data) as ChannelState;
      setStates((previous) => ({ ...previous, [state.key]: state }));
    });
    source.addEventListener('reload', () => setEpoch((n) => n + 1));
    return () => source.close();
  }, []);
  return { states, connected, epoch };
}

export function useNow(everyMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs]);
  return now;
}

export interface HistoryOptions {
  period: string;
  buckets: number;
  /** Start at the first sample instead of padding a young series with empty buckets. */
  crop: boolean;
  /** Seconds; keeps buckets wider than the polling interval so they are not half empty. */
  minStep: number;
}

export function useHistory(key: string | undefined, options: HistoryOptions): TimeseriesData | undefined {
  const [data, setData] = useState<TimeseriesData>();
  const { period, buckets, crop, minStep } = options;
  useEffect(() => {
    if (!key) {
      setData(undefined);
      return;
    }
    let alive = true;
    const load = (): void => {
      const query = new URLSearchParams({ key, period, buckets: String(buckets), minStep: String(minStep), crop: crop ? '1' : '0' });
      fetch(`/api/history?${query}`)
        .then((response) => (response.ok ? (response.json() as Promise<TimeseriesData>) : undefined))
        .then((result) => {
          if (alive && result) setData(result);
        })
        .catch(() => undefined);
    };
    load();
    const timer = setInterval(load, 30_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [key, period, buckets, crop, minStep]);
  return data;
}

export async function refreshChannel(key: string): Promise<void> {
  await fetch('/api/refresh', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key }) });
}

export async function runAction(integration: string, action: string, params: Record<string, unknown>): Promise<{ ok: boolean; message?: string }> {
  try {
    const response = await fetch(`/api/actions/${encodeURIComponent(integration)}/${encodeURIComponent(action)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ params }),
    });
    return (await response.json()) as { ok: boolean; message?: string };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}

export async function runContractCheck(): Promise<CheckResult[]> {
  const response = await fetch('/api/check');
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return (await response.json()) as CheckResult[];
}
