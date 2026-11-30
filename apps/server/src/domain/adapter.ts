// Domain ports. The core knows contracts and these interfaces only —
// never a concrete application, HTTP client or database.
import type { ContractKind, LocalizedText, PageLayout, TimeseriesData } from '@homelab/contracts';

export type Params = Record<string, unknown>;

export interface ChannelSpec {
  /** "<contract>:<name>", e.g. stat:photos */
  name: string;
  kind: ContractKind;
  title?: string;
  description?: string;
  link?: string;
  metric?: string;
  refreshMs: number;
  minRefreshMs: number;
  /** Keep numeric history for charts (health channels are always recorded). */
  history: boolean;
  needsParams: boolean;
  /** Returns raw data; the caller validates it against the contract. */
  fetch(params: Params): Promise<unknown>;
}

export interface ActionOutcome {
  ok: boolean;
  message?: string;
}

export interface ActionSpec {
  name: string;
  title: LocalizedText;
  role: 'admin' | 'user';
  confirm: boolean;
  params?: Record<string, unknown>;
  /** Channel names of the same integration to re-read after a successful run. */
  invalidates: string[];
  item?: { channel: string; param: string; field: 'id' | 'title' };
  run(params: Params, options: { dryRun: boolean }): Promise<ActionOutcome>;
}

export interface AdapterInstance {
  integration: string;
  adapter: string;
  title: string;
  /** Page layout suggested by the adapter. */
  page?: PageLayout;
  channels: Map<string, ChannelSpec>;
  actions: Map<string, ActionSpec>;
}

export interface AuditEntry {
  at: number;
  actor: string;
  integration: string;
  action: string;
  params: Params;
  ok: boolean;
  message?: string;
}

export interface MetricStore {
  record(key: string, atMs: number, value: number): void;
  history(key: string, fromMs: number, toMs: number, buckets: number, options?: { minStepSec?: number; crop?: boolean }): TimeseriesData;
  audit(entry: AuditEntry): void;
}

export function errorMessage(e: unknown): string {
  if (e instanceof Error) {
    const cause = (e as { cause?: unknown }).cause;
    if (cause instanceof Error && cause.message && cause.message !== e.message) return `${e.message}: ${cause.message}`;
    return e.message;
  }
  return String(e);
}
