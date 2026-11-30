// Application layer: turns loaded configuration into live adapter instances,
// and offers the use cases the HTTP interface and the CLI share.
import {
  type Bootstrap,
  type CheckResult,
  type ConfigIssue,
  type IntegrationInfo,
  type Widget,
  type Workspace,
  CONTRACT_VERSION,
  WIDGET_REQUIRES,
  channelKey,
  contracts,
  parseDuration,
} from '@homelab/contracts';
import { type ActionOutcome, type AdapterInstance, type ChannelSpec, type Params, errorMessage } from '../domain/adapter';
import { createDockerAdapter, createSystemAdapter } from '../infrastructure/builtinAdapters';
import { backfillDemo, createDemoAdapter } from '../infrastructure/demoAdapter';
import { type ConfigDirs, type LoadedConfig, loadConfig } from '../infrastructure/configLoader';
import { createDeclarativeAdapter } from '../infrastructure/declarativeAdapter';
import type { SqliteStore } from '../infrastructure/sqliteStore';
import { APP_COLUMNS, defaultAppWidgets } from './appLayout';
import { Poller } from './poller';

export const VERSION = '0.1.0';
/** Identifies this server process; a page loaded from an earlier one reloads itself. */
const BUILD = String(Date.now());

export class Runtime {
  config!: LoadedConfig;
  instances = new Map<string, AdapterInstance>();
  issues: ConfigIssue[] = [];
  /** The page of every app: its own widgets from app.yaml, or the automatic layout. */
  appWidgets = new Map<string, Widget[]>();
  readonly poller: Poller;
  private readonly reloadListeners = new Set<() => void>();

  constructor(
    private readonly dirs: ConfigDirs,
    readonly store: SqliteStore,
  ) {
    this.poller = new Poller(store);
  }

  onReload(listener: () => void): () => void {
    this.reloadListeners.add(listener);
    return () => this.reloadListeners.delete(listener);
  }

  private readonly demoFilled = new Set<string>();

  /** Reads every YAML file again and applies it. `poll: false` is for one-off CLI runs. */
  reload(options: { poll: boolean } = { poll: true }): void {
    const config = loadConfig(this.dirs);
    const issues = [...config.issues];
    const instances = new Map<string, AdapterInstance>();

    for (const [id, integration] of Object.entries(config.integrations)) {
      if (!integration.enabled) continue;
      // An adapter in the app's own folder wins over the shared adapter or preset it names.
      const manifest = config.localManifests.get(id) ?? config.manifests.get(integration.adapter);
      const title = integration.title ?? manifest?.title ?? id;
      const file = `config/apps/${id}/app.yaml`;
      if (integration.adapter === 'docker') instances.set(id, createDockerAdapter(id, title, integration.config));
      else if (integration.adapter === 'system') instances.set(id, createSystemAdapter(id, title, VERSION, () => this.poller.size));
      else if (integration.adapter === 'demo') {
        instances.set(id, createDemoAdapter(id, title, integration.config));
        // The invented past is written once per run; the keys make it harmless to repeat.
        if (options.poll && !this.demoFilled.has(id)) {
          this.demoFilled.add(id);
          backfillDemo(this.store, id, integration.config);
        }
      }
      else if (manifest) {
        if (manifest.contract !== CONTRACT_VERSION) {
          issues.push({ file, message: `adapter "${manifest.adapter}" targets contract v${manifest.contract}, this build supports v${CONTRACT_VERSION}` });
        }
        instances.set(id, createDeclarativeAdapter(id, title, manifest, integration.config));
      } else {
        issues.push({ file, message: `unknown adapter "${integration.adapter}"` });
      }
    }

    for (const workspace of config.workspaces) issues.push(...this.reviewWidgets(`config/workspaces/${workspace.id}.yaml`, workspace.widgets, instances));
    const appWidgets = new Map<string, Widget[]>();
    for (const instance of instances.values()) {
      const source = config.integrations[instance.integration];
      const own = source?.widgets as Widget[] | undefined;
      if (own) issues.push(...this.reviewWidgets(`config/apps/${instance.integration}/app.yaml`, own, instances));
      appWidgets.set(instance.integration, own ?? defaultAppWidgets(instance, source?.page ?? instance.page));
    }
    if (config.themes.length > 0 && !config.themes.some((theme) => theme.id === config.settings.defaultTheme)) {
      issues.push({ file: 'config/settings.yaml', message: `defaultTheme "${config.settings.defaultTheme}" has no file in themes/` });
    }

    this.config = config;
    this.instances = instances;
    this.issues = issues;
    this.appWidgets = appWidgets;
    this.store.configure(config.settings.history);
    // Whatever a dashboard or an app page shows is polled.
    const pages = [...appWidgets.values()].map((widgets) => ({ widgets }));
    if (options.poll) this.poller.sync(instances, [...config.workspaces, ...pages], parseDuration(config.settings.refresh.default));
    for (const listener of this.reloadListeners) listener();
  }

  /** Static widget checks: does the source exist and does its contract fit the widget type? */
  private reviewWidgets(file: string, widgets: Widget[], instances: Map<string, AdapterInstance>): ConfigIssue[] {
    const issues: ConfigIssue[] = [];
    for (const widget of widgets) {
      const reference = widget.type === 'action' ? widget.action : widget.source;
      if (!reference) continue;
      const dot = reference.indexOf('.');
      const instance = instances.get(reference.slice(0, dot));
      const name = reference.slice(dot + 1);
      if (!instance) {
        issues.push({ file, message: `widget "${widget.id}": integration "${reference.slice(0, dot)}" is not configured` });
      } else if (widget.type === 'action') {
        if (!instance.actions.has(name)) issues.push({ file, message: `widget "${widget.id}": ${instance.adapter} has no action "${name}"` });
      } else {
        const channel = instance.channels.get(name);
        if (!channel) issues.push({ file, message: `widget "${widget.id}": ${instance.adapter} has no channel "${name}"` });
        else if (!WIDGET_REQUIRES[widget.type].includes(channel.kind)) {
          issues.push({ file, message: `widget "${widget.id}": a ${widget.type} widget cannot show a ${channel.kind} channel` });
        }
      }
    }
    return issues;
  }

  bootstrap(): Bootstrap {
    // A list on an automatic page is as tall as the rows it holds right now.
    const rows = new Map<string, number>();
    for (const state of this.poller.snapshot()) {
      const items = (state.data as { items?: unknown[] } | undefined)?.items;
      if (state.kind === 'list' && Array.isArray(items)) rows.set(state.key, items.length);
    }
    const rowsOf = (integration: string) => (channel: string, params: Record<string, unknown>) => rows.get(channelKey(`${integration}.${channel}`, params));
    // Apps without a group of their own keep the one an older workspace tree gave them.
    const groups = new Map<string, string>();
    for (const workspace of this.config.workspaces) {
      for (const branch of workspace.tree) for (const id of branch.items) if (!groups.has(id)) groups.set(id, branch.group);
    }
    const integrations: IntegrationInfo[] = [...this.instances.values()].map((instance) => {
      const source = this.config.integrations[instance.integration];
      return {
        id: instance.integration,
        adapter: instance.adapter,
        title: instance.title,
        icon: source?.icon ?? this.config.localManifests.get(instance.integration)?.icon ?? this.config.manifests.get(instance.adapter)?.icon,
        link: source?.link,
        editable: this.config.settings.editing.enabled,
        group: source?.group ?? groups.get(instance.integration) ?? 'Apps',
        widgets: source?.widgets !== undefined ? (this.appWidgets.get(instance.integration) ?? []) : defaultAppWidgets(instance, source?.page ?? instance.page, rowsOf(instance.integration)),
        columns: APP_COLUMNS,
        customLayout: source?.widgets !== undefined,
        channels: [...instance.channels.values()].map((c) => ({
          name: c.name,
          kind: c.kind,
          title: c.title,
          description: c.description,
          link: c.link,
          metric: c.metric,
          refreshMs: c.refreshMs,
          history: c.history,
          needsParams: c.needsParams,
        })),
        actions: [...instance.actions.values()].map((a) => ({ name: a.name, title: a.title, confirm: a.confirm, role: a.role, params: a.params, invalidates: a.invalidates, item: a.item })),
      };
    });
    return { version: VERSION, build: BUILD, settings: this.config.settings, themes: this.config.themes, workspaces: this.config.workspaces, integrations, issues: this.issues };
  }

  async runAction(integration: string, action: string, params: Params, actor: string): Promise<ActionOutcome & { status: number }> {
    if (!this.config.settings.actions.enabled) {
      return { ok: false, status: 403, message: 'Actions are turned off (actions.enabled in settings.yaml)' };
    }
    const instance = this.instances.get(integration);
    const spec = instance?.actions.get(action);
    if (!instance || !spec) return { ok: false, status: 404, message: `Unknown action ${integration}.${action}` };
    let outcome: ActionOutcome;
    try {
      outcome = await spec.run(params, { dryRun: false });
    } catch (e) {
      outcome = { ok: false, message: errorMessage(e) };
    }
    this.store.audit({ at: Date.now(), actor, integration, action, params, ok: outcome.ok, message: outcome.message });
    if (outcome.ok) for (const channel of spec.invalidates) this.poller.refresh(`${integration}.${channel}`);
    return { ...outcome, status: outcome.ok ? 200 : 502 };
  }

  /** Contract check: calls every channel live and dry-runs every action. */
  async check(): Promise<CheckResult[]> {
    const results: CheckResult[] = [];
    const widgetParams = new Map<string, Params>();
    for (const widgets of [...this.config.workspaces.map((workspace) => workspace.widgets), ...this.appWidgets.values()]) {
      for (const widget of widgets) {
        if (widget.source && Object.keys(widget.params).length > 0 && !widgetParams.has(widget.source)) widgetParams.set(widget.source, widget.params);
      }
    }
    for (const issue of this.issues) {
      // An unfilled key already shows up as failing channels of that app.
      if (issue.kind === 'setup') continue;
      results.push({ integration: '-', adapter: '-', target: issue.file, kind: 'manifest', ok: false, message: issue.message });
    }
    for (const instance of this.instances.values()) {
      const base = { integration: instance.integration, adapter: instance.adapter };
      for (const channel of instance.channels.values()) {
        const params = widgetParams.get(`${instance.integration}.${channel.name}`) ?? {};
        if (channel.needsParams && Object.keys(params).length === 0) {
          results.push({ ...base, target: channel.name, kind: 'channel', ok: true, skipped: true, message: 'needs parameters — add a widget that uses it' });
          continue;
        }
        const started = performance.now();
        try {
          const raw = await channel.fetch(params);
          const ms = Math.round(performance.now() - started);
          const parsed = contracts[channel.kind].safeParse(raw);
          if (parsed.success) {
            const sample = JSON.stringify(parsed.data);
            results.push({ ...base, target: channel.name, kind: 'channel', ok: true, ms, sample: sample.length > 240 ? `${sample.slice(0, 240)}…` : sample });
          } else {
            const message = parsed.error.issues.map((issue) => `${issue.path.join('.') || 'data'}: ${issue.message}`).join('; ');
            results.push({ ...base, target: channel.name, kind: 'channel', ok: false, ms, message });
          }
        } catch (e) {
          results.push({ ...base, target: channel.name, kind: 'channel', ok: false, ms: Math.round(performance.now() - started), message: errorMessage(e) });
        }
      }
      for (const action of instance.actions.values()) {
        const properties = (action.params?.properties ?? {}) as Record<string, unknown>;
        const sample = Object.fromEntries(Object.keys(properties).map((name) => [name, 'example']));
        try {
          const outcome = await action.run(sample, { dryRun: true });
          results.push({ ...base, target: action.name, kind: 'action', ok: outcome.ok, message: outcome.message });
        } catch (e) {
          results.push({ ...base, target: action.name, kind: 'action', ok: false, message: errorMessage(e) });
        }
      }
    }
    return results;
  }
}
