// Runs an adapter described in YAML: HTTP requests + response mapping.
// The core never learns what application is behind it.
import { type AdapterManifest, type HttpRequest, kindOf, metricType, parseDuration } from '@homelab/contracts';
import { type ActionSpec, type AdapterInstance, type ChannelSpec, type Params, errorMessage } from '../domain/adapter';
import { applyMap, isSuccess, jsonPath, render, type ResponseContext } from './mapping';

interface HttpResult extends ResponseContext {
  ok: boolean;
  label: string;
}

function requiredParams(schema: Record<string, unknown> | undefined): boolean {
  return Array.isArray(schema?.required) && schema.required.length > 0;
}

export function createDeclarativeAdapter(
  integration: string,
  title: string,
  manifest: AdapterManifest,
  config: Record<string, unknown>,
): AdapterInstance {
  const timeoutMs = parseDuration(manifest.http.timeout);
  // {{auth.basic}} is the ready-made Basic credential when the config has a username and password.
  const auth: Record<string, string> =
    config.username !== undefined && config.password !== undefined
      ? { basic: Buffer.from(`${String(config.username)}:${String(config.password)}`).toString('base64') }
      : {};

  // Set by the last prepare(): a header was left out because its key is not filled in yet.
  let skippedCredentials = false;

  // Sign-in flow: one token shared by all channels, renewed when it expires or is refused.
  const login = manifest.http.login;
  let session: { token: string; expires: number } | undefined;
  let signingIn: Promise<string> | undefined;
  function signIn(): Promise<string> {
    if (!login) return Promise.reject(new Error('This adapter has no login step'));
    if (session && session.expires > Date.now()) return Promise.resolve(session.token);
    signingIn ??= (async () => {
      try {
        const result = await perform(login.request, {}, true, auth);
        if (!result.ok) throw new Error(`Sign-in failed: HTTP ${result.status} · ${result.label}`);
        const token = jsonPath(result.body, login.token)[0];
        if (typeof token !== 'string' || token === '') throw new Error(`Sign-in answered without a token at ${login.token}`);
        session = { token, expires: Date.now() + parseDuration(login.ttl) };
        return token;
      } finally {
        signingIn = undefined;
      }
    })();
    return signingIn;
  }

  function prepare(request: HttpRequest, params: Params, lenientHeaders = false, authVars: Record<string, string> = auth): { url: URL; init: RequestInit; label: string } {
    const vars = { config, params, auth: authVars };
    const base = String(render(manifest.http.baseUrl, vars)).replace(/\/+$/, '');
    if (!/^https?:\/\//.test(base)) throw new Error(`baseUrl must start with http:// or https:// (got "${base}")`);
    const path = String(render(request.path, vars, true));
    const url = new URL(base + path);
    // Requests may only go to the adapter's own host.
    if (url.origin !== new URL(base).origin) throw new Error(`Request path escapes the adapter host: ${path}`);
    for (const [name, value] of Object.entries(request.query ?? {})) url.searchParams.set(name, String(render(value, vars)));
    const headers: Record<string, string> = { accept: 'application/json' };
    skippedCredentials = false;
    for (const source of [manifest.http.headers, request.headers]) {
      for (const [name, value] of Object.entries(source ?? {})) {
        try {
          headers[name.toLowerCase()] = String(render(value, vars));
        } catch (e) {
          // An availability check must work before the API key is filled in.
          if (!lenientHeaders) throw e;
          skippedCredentials = true;
        }
      }
    }
    let body: string | undefined;
    if (request.body !== undefined && request.body !== null) {
      body = JSON.stringify(render(request.body, vars));
      headers['content-type'] ??= 'application/json';
    }
    return { url, init: { method: request.method, headers, body }, label: `${request.method} ${path}` };
  }

  async function send(request: HttpRequest, params: Params, lenientHeaders = false): Promise<HttpResult> {
    if (!login) return perform(request, params, lenientHeaders, auth);
    const withToken = async (): Promise<Record<string, string>> => {
      try {
        return { ...auth, token: await signIn() };
      } catch (e) {
        // An availability check still runs when sign-in is impossible (no credentials yet).
        if (lenientHeaders) return auth;
        throw e;
      }
    };
    const first = await perform(request, params, lenientHeaders, await withToken());
    if (first.status !== 401 || !session) return first;
    session = undefined;
    return perform(request, params, lenientHeaders, await withToken());
  }

  async function perform(request: HttpRequest, params: Params, lenientHeaders: boolean, authVars: Record<string, string>): Promise<HttpResult> {
    const { url, init, label } = prepare(request, params, lenientHeaders, authVars);
    const started = performance.now();
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    const text = await response.text();
    const latencyMs = Math.round(performance.now() - started);
    let body: unknown = text;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      // not JSON — keep the text
    }
    return { status: response.status, ok: response.ok, latencyMs, body, label };
  }

  const channels = new Map<string, ChannelSpec>();
  for (const [name, def] of Object.entries(manifest.channels)) {
    const kind = kindOf(name);
    const refreshMs = parseDuration(def.refresh);
    channels.set(name, {
      name,
      kind,
      title: def.title,
      description: def.description,
      link: def.link,
      metric: def.metric,
      refreshMs,
      minRefreshMs: def.minRefresh ? parseDuration(def.minRefresh) : Math.min(refreshMs, 5000),
      history: def.history ?? metricType(def.metric)?.history ?? false,
      needsParams: requiredParams(def.params),
      async fetch(params) {
        if (kind === 'health') {
          // A health channel reports failure as data instead of throwing.
          try {
            const result = await send(def.request, params, true);
            const reachable = result.ok || (def.anyStatus && result.status < 500);
            // The service answers but refuses us: it is up, the credentials are not.
            const refused = result.status === 401 || result.status === 403 || (skippedCredentials && result.status >= 400 && result.status < 500);
            if (!reachable && refused) {
              return { status: 'warn', message: `HTTP ${result.status} — credentials missing or rejected`, latencyMs: result.latencyMs };
            }
            if (!reachable) return { status: 'bad', message: `HTTP ${result.status}`, latencyMs: result.latencyMs };
            return applyMap(def.map, result);
          } catch (e) {
            return { status: 'bad', message: errorMessage(e) };
          }
        }
        const result = await send(def.request, params);
        if (!result.ok) throw new Error(`HTTP ${result.status} · ${result.label}`);
        return applyMap(def.map, result);
      },
    });
  }

  const actions = new Map<string, ActionSpec>();
  for (const [name, def] of Object.entries(manifest.actions)) {
    actions.set(name, {
      name,
      title: def.title,
      role: def.role,
      confirm: def.confirm,
      params: def.params,
      invalidates: def.invalidates,
      item: def.item,
      async run(params, { dryRun }) {
        for (const step of def.steps) {
          if (dryRun) {
            // Nothing is sent, so a stand-in token is enough to check that the request is well-formed.
            prepare(step.request, params, false, { ...auth, token: 'dry-run' });
            isSuccess(step.success, 200);
            continue;
          }
          const result = await send(step.request, params);
          if (!isSuccess(step.success, result.status)) return { ok: false, message: `HTTP ${result.status} · ${result.label}` };
        }
        return { ok: true, message: dryRun ? 'dry run: requests are well-formed' : undefined };
      },
    });
  }

  return { integration, adapter: manifest.adapter, title, page: manifest.page, channels, actions };
}
