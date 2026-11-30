// Metric history in SQLite: raw samples, 5-minute and hourly roll-ups.
// Missing buckets are returned as null so charts show honest gaps.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Settings, TimeseriesData } from '@homelab/contracts';
import type { AuditEntry, MetricStore } from '../domain/adapter';

interface Pending {
  key: string;
  t: number;
  v: number;
}

export class SqliteStore implements MetricStore {
  private readonly db: DatabaseSync;
  private pending: Pending[] = [];
  private readonly flushTimer: NodeJS.Timeout;
  private retention: Settings['history'] = { rawHours: 48, fiveMinuteDays: 30, hourlyDays: 365 };

  constructor(file: string) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS samples (key TEXT NOT NULL, t INTEGER NOT NULL, v REAL NOT NULL, PRIMARY KEY (key, t)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS rollup_5m (key TEXT NOT NULL, t INTEGER NOT NULL, avg REAL NOT NULL, min REAL NOT NULL, max REAL NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (key, t)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS rollup_1h (key TEXT NOT NULL, t INTEGER NOT NULL, avg REAL NOT NULL, min REAL NOT NULL, max REAL NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (key, t)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY AUTOINCREMENT, t INTEGER NOT NULL, actor TEXT NOT NULL, integration TEXT NOT NULL, action TEXT NOT NULL, params TEXT NOT NULL, ok INTEGER NOT NULL, message TEXT);
    `);
    // Samples are written in batches to spare the disk.
    this.flushTimer = setInterval(() => this.flush(), 5000);
    this.flushTimer.unref();
  }

  configure(history: Settings['history']): void {
    this.retention = history;
  }

  record(key: string, atMs: number, value: number): void {
    if (!Number.isFinite(value)) return;
    this.pending.push({ key, t: Math.floor(atMs / 1000), v: value });
  }

  flush(): void {
    if (this.pending.length === 0) return;
    const batch = this.pending;
    this.pending = [];
    const insert = this.db.prepare('INSERT OR REPLACE INTO samples (key, t, v) VALUES (?, ?, ?)');
    this.db.exec('BEGIN');
    try {
      for (const row of batch) insert.run(row.key, row.t, row.v);
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  history(key: string, fromMs: number, toMs: number, buckets: number, options: { minStepSec?: number; crop?: boolean } = {}): TimeseriesData {
    this.flush();
    let from = Math.floor(fromMs / 1000);
    const to = Math.ceil(toMs / 1000);
    if (options.crop) {
      // A young series starts at its first sample instead of showing a mostly empty period.
      const first = this.db.prepare('SELECT MIN(t) AS t FROM samples WHERE key = ? AND t >= ?').get(key, from) as { t: number | null } | undefined;
      const oldest = this.db.prepare('SELECT MIN(t) AS t FROM rollup_1h WHERE key = ? AND t >= ?').get(key, from) as { t: number | null } | undefined;
      const candidates = [first?.t, oldest?.t].filter((t): t is number => typeof t === 'number');
      if (candidates.length > 0) from = Math.max(from, Math.min(...candidates));
      else return { points: [] };
    }
    const span = Math.max(1, to - from);
    // Pick the finest tier that still covers the requested span.
    const tier =
      span <= this.retention.rawHours * 3600
        ? { table: 'samples', column: 'v', step: 1 }
        : span <= this.retention.fiveMinuteDays * 86_400
          ? { table: 'rollup_5m', column: 'avg', step: 300 }
          : { table: 'rollup_1h', column: 'avg', step: 3600 };
    const step = Math.max(tier.step, Math.ceil(span / Math.max(1, buckets)), Math.ceil(options.minStepSec ?? 1));
    const rows = this.db
      .prepare(`SELECT CAST((t - ?) / ? AS INTEGER) AS b, AVG(${tier.column}) AS v FROM ${tier.table} WHERE key = ? AND t >= ? AND t < ? GROUP BY b`)
      .all(from, step, key, from, to) as { b: number; v: number }[];
    const byBucket = new Map(rows.map((row) => [Number(row.b), Number(row.v)]));
    const points: TimeseriesData['points'] = [];
    for (let b = 0; b * step < span; b++) points.push({ t: (from + b * step) * 1000, v: byBucket.get(b) ?? null });
    return { points };
  }

  /** Recomputes recent roll-ups (idempotent) and drops data past its retention. */
  maintain(): void {
    this.flush();
    const now = Math.floor(Date.now() / 1000);
    this.db
      .prepare(
        `INSERT OR REPLACE INTO rollup_5m (key, t, avg, min, max, n)
         SELECT key, (t / 300) * 300, AVG(v), MIN(v), MAX(v), COUNT(*) FROM samples WHERE t >= ? GROUP BY key, t / 300`,
      )
      .run(now - 2 * 3600);
    this.db
      .prepare(
        `INSERT OR REPLACE INTO rollup_1h (key, t, avg, min, max, n)
         SELECT key, (t / 3600) * 3600, SUM(avg * n) / SUM(n), MIN(min), MAX(max), SUM(n) FROM rollup_5m WHERE t >= ? GROUP BY key, t / 3600`,
      )
      .run(now - 6 * 3600);
    this.db.prepare('DELETE FROM samples WHERE t < ?').run(now - this.retention.rawHours * 3600);
    this.db.prepare('DELETE FROM rollup_5m WHERE t < ?').run(now - this.retention.fiveMinuteDays * 86_400);
    this.db.prepare('DELETE FROM rollup_1h WHERE t < ?').run(now - this.retention.hourlyDays * 86_400);
  }

  audit(entry: AuditEntry): void {
    this.db
      .prepare('INSERT INTO audit (t, actor, integration, action, params, ok, message) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(Math.floor(entry.at / 1000), entry.actor, entry.integration, entry.action, JSON.stringify(entry.params), entry.ok ? 1 : 0, entry.message ?? null);
  }

  close(): void {
    clearInterval(this.flushTimer);
    try {
      this.flush();
    } finally {
      this.db.close();
    }
  }
}
