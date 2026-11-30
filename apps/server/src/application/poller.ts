// Polls channels on the server, once per channel regardless of how many widgets
// show it, validates every answer against its contract and keeps history.
import { type ChannelState, type Workspace, channelKey, contracts, parseDuration } from '@homelab/contracts';
import { type AdapterInstance, type ChannelSpec, type MetricStore, type Params, errorMessage } from '../domain/adapter';

interface Subscription {
  key: string;
  channel: ChannelSpec;
  params: Params;
  intervalMs: number;
  state: ChannelState;
  failures: number;
  running: boolean;
  timer?: NodeJS.Timeout;
}

const MAX_BACKOFF_MS = 5 * 60_000;
const HEALTH_SCORE: Record<string, number | undefined> = { ok: 1, warn: 0.5, bad: 0 };

export class Poller {
  private readonly subs = new Map<string, Subscription>();
  private readonly listeners = new Set<(state: ChannelState) => void>();

  constructor(private readonly store: MetricStore) {}

  get size(): number {
    return this.subs.size;
  }

  snapshot(): ChannelState[] {
    return [...this.subs.values()].map((sub) => sub.state);
  }

  subscribe(listener: (state: ChannelState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Rebuilds the set of polled channels after a config change, keeping state for the ones that stay. */
  sync(
    instances: Map<string, AdapterInstance>,
    workspaces: { widgets: Workspace['widgets'] }[],
    defaultMs: number,
    extra: { integration: string; channel: ChannelSpec; params: Params }[] = [],
  ): void {
    const wanted = new Map<string, { source: string; channel: ChannelSpec; params: Params; intervalMs: number }>();
    const want = (integration: string, channel: ChannelSpec, params: Params, refreshMs?: number): void => {
      const source = `${integration}.${channel.name}`;
      const key = channelKey(source, params);
      const intervalMs = Math.max(refreshMs ?? channel.refreshMs ?? defaultMs, channel.minRefreshMs, 1000);
      const existing = wanted.get(key);
      // Several widgets on one channel: the shortest interval wins.
      if (!existing || intervalMs < existing.intervalMs || (refreshMs !== undefined && existing.intervalMs === channel.refreshMs)) {
        wanted.set(key, { source, channel, params, intervalMs });
      }
    };

    for (const instance of instances.values()) {
      for (const channel of instance.channels.values()) if (!channel.needsParams) want(instance.integration, channel, {});
    }
    for (const workspace of workspaces) {
      for (const widget of workspace.widgets) {
        if (!widget.source) continue;
        const dot = widget.source.indexOf('.');
        const channel = instances.get(widget.source.slice(0, dot))?.channels.get(widget.source.slice(dot + 1));
        if (!channel) continue;
        if (channel.needsParams && Object.keys(widget.params).length === 0) continue;
        want(widget.source.slice(0, dot), channel, widget.params, widget.refresh ? parseDuration(widget.refresh) : undefined);
      }
    }

    for (const item of extra) want(item.integration, item.channel, item.params);

    for (const [key, sub] of this.subs) {
      if (!wanted.has(key)) {
        clearTimeout(sub.timer);
        this.subs.delete(key);
      }
    }
    let stagger = 0;
    for (const [key, target] of wanted) {
      const existing = this.subs.get(key);
      if (existing) {
        existing.channel = target.channel;
        existing.params = target.params;
        existing.intervalMs = target.intervalMs;
        existing.state = { ...existing.state, intervalMs: target.intervalMs };
        // The configuration just changed (new key, new address): a failing channel
        // retries right away instead of waiting out its back-off.
        if (existing.failures > 0) {
          existing.failures = 0;
          clearTimeout(existing.timer);
          existing.timer = setTimeout(() => void this.run(existing), (stagger += 40));
        }
        continue;
      }
      const sub: Subscription = {
        key,
        channel: target.channel,
        params: target.params,
        intervalMs: target.intervalMs,
        failures: 0,
        running: false,
        state: { key, source: target.source, kind: target.channel.kind, intervalMs: target.intervalMs },
      };
      this.subs.set(key, sub);
      sub.timer = setTimeout(() => void this.run(sub), (stagger += 40));
    }
  }

  /** Re-reads matching channels right away: an exact key, or every subscription of a source. */
  refresh(keyOrSource: string): number {
    let count = 0;
    for (const sub of this.subs.values()) {
      if (sub.key === keyOrSource || sub.state.source === keyOrSource) {
        count++;
        void this.run(sub);
      }
    }
    return count;
  }

  stop(): void {
    for (const sub of this.subs.values()) clearTimeout(sub.timer);
    this.subs.clear();
  }

  private async run(sub: Subscription): Promise<void> {
    clearTimeout(sub.timer);
    if (sub.running) return;
    sub.running = true;
    const { kind } = sub.channel;
    try {
      const raw = await sub.channel.fetch(sub.params);
      const parsed = contracts[kind].safeParse(raw);
      if (!parsed.success) {
        const detail = parsed.error.issues.map((issue) => `${issue.path.join('.') || 'data'}: ${issue.message}`).join('; ');
        throw new Error(`Answer does not match the ${kind} contract — ${detail}`);
      }
      const now = Date.now();
      sub.failures = 0;
      sub.state = { ...sub.state, data: parsed.data, at: now, error: undefined, errorAt: undefined };
      this.remember(sub, parsed.data as Record<string, unknown>, now);
    } catch (e) {
      sub.failures++;
      const now = Date.now();
      sub.state = { ...sub.state, error: errorMessage(e), errorAt: now };
      if (kind === 'health') this.store.record(sub.key, now, 0);
    } finally {
      sub.running = false;
      if (this.subs.get(sub.key) === sub) {
        // Back off while the source keeps failing.
        const delay = sub.failures ? Math.min(sub.intervalMs * 2 ** Math.min(sub.failures, 5), MAX_BACKOFF_MS) : sub.intervalMs;
        sub.timer = setTimeout(() => void this.run(sub), delay);
        for (const listener of this.listeners) listener(sub.state);
      }
    }
  }

  private remember(sub: Subscription, data: Record<string, unknown>, now: number): void {
    const { kind, history } = sub.channel;
    if (kind === 'health') {
      const score = HEALTH_SCORE[String(data.status)];
      if (score !== undefined) this.store.record(sub.key, now, score);
    } else if (history && (kind === 'stat' || kind === 'gauge') && typeof data.value === 'number') {
      this.store.record(sub.key, now, data.value);
    }
  }
}
