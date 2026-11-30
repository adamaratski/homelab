// The small declarative language YAML adapters use: {{templates}} for requests
// and a JSONPath-based mapping from a response to contract-shaped data.

const WILDCARD = Symbol('*');
type Token = string | number | typeof WILDCARD;

/** JSONPath subset (RFC 9535): `$`, `.key`, `['key']`, `[0]`, `[*]`, `.*`. Returns all matches. */
export function jsonPath(root: unknown, path: string): unknown[] {
  if (!path.startsWith('$')) throw new Error(`JSONPath must start with $: ${path}`);
  const tokens: Token[] = [];
  const re = /\.([A-Za-z_][\w-]*)|\[(\d+)\]|\['([^']+)'\]|\["([^"]+)"\]|(\[\*\]|\.\*)/y;
  let i = 1;
  while (i < path.length) {
    re.lastIndex = i;
    const m = re.exec(path);
    if (!m) throw new Error(`Cannot parse JSONPath "${path}" at position ${i}`);
    if (m[1] !== undefined) tokens.push(m[1]);
    else if (m[2] !== undefined) tokens.push(Number(m[2]));
    else if (m[3] !== undefined) tokens.push(m[3]);
    else if (m[4] !== undefined) tokens.push(m[4]);
    else tokens.push(WILDCARD);
    i = re.lastIndex;
  }
  let current: unknown[] = [root];
  for (const token of tokens) {
    const next: unknown[] = [];
    for (const node of current) {
      if (node === null || typeof node !== 'object') continue;
      if (token === WILDCARD) next.push(...(Array.isArray(node) ? node : Object.values(node)));
      else {
        const value = (node as Record<string | number, unknown>)[token];
        if (value !== undefined) next.push(value);
      }
    }
    current = next;
  }
  return current;
}

export interface ResponseContext {
  status: number;
  latencyMs: number;
  body: unknown;
}

/** Builds contract data from a response using the adapter's `map` template. */
export function applyMap(template: unknown, ctx: ResponseContext, scope: unknown = ctx.body): unknown {
  if (typeof template === 'string') {
    if (template === '$status') return ctx.status;
    if (template === '$latencyMs') return ctx.latencyMs;
    if (template.startsWith('$')) return jsonPath(scope, template)[0];
    return template;
  }
  if (Array.isArray(template)) return template.map((item) => applyMap(item, ctx, scope));
  if (template !== null && typeof template === 'object') {
    const node = template as Record<string, unknown>;
    if ('$each' in node) {
      const { $each, ...rest } = node;
      return jsonPath(scope, String($each)).map((element) => applyMap(rest, ctx, element));
    }
    if ('$count' in node) return jsonPath(scope, String(node.$count)).length;
    if (Array.isArray(node.$join)) {
      // Glue several values into one string, e.g. host + ":" + port. A missing part is skipped.
      const parts = node.$join.map((part) => applyMap(part, ctx, scope)).filter((part) => part !== undefined && part !== null);
      return parts.length > 0 ? parts.join('') : undefined;
    }
    if ('$path' in node) {
      let value = applyMap(node.$path, ctx, scope);
      if (node.$cases !== null && typeof node.$cases === 'object') {
        const hit = (node.$cases as Record<string, unknown>)[String(value)];
        value = hit !== undefined ? hit : node.$default;
      } else if (value === undefined || value === null) {
        value = node.$default;
      }
      if (node.$number && value !== undefined) value = Number(value);
      if (node.$string && value !== undefined) value = String(value);
      return value;
    }
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node)) {
      const mapped = applyMap(value, ctx, scope);
      if (mapped !== undefined && mapped !== null) out[key] = mapped;
    }
    return out;
  }
  return template;
}

function lookup(vars: Record<string, unknown>, path: string): unknown {
  let node: unknown = vars;
  for (const part of path.split('.')) {
    if (node === null || typeof node !== 'object') return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

const TEMPLATE = /\{\{\s*([\w.-]+)\s*\}\}/g;

/** Replaces {{config.x}} / {{params.x}} in strings, arrays and objects. A string that is exactly one placeholder keeps the value's type. */
export function render(value: unknown, vars: Record<string, unknown>, encode = false): unknown {
  if (typeof value === 'string') {
    const single = /^\{\{\s*([\w.-]+)\s*\}\}$/.exec(value);
    const resolve = (name: string): unknown => {
      const found = lookup(vars, name);
      if (found === undefined || found === null || found === '') throw new Error(`Missing value for {{${name}}}`);
      return found;
    };
    if (single && !encode) return resolve(single[1]);
    return value.replace(TEMPLATE, (_, name: string) => {
      const text = String(resolve(name));
      return encode ? encodeURIComponent(text) : text;
    });
  }
  if (Array.isArray(value)) return value.map((item) => render(item, vars, encode));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, render(v, vars, encode)]));
  }
  return value;
}

/** Evaluates a step's success criterion, e.g. "$status == 200". Defaults to any 2xx. */
export function isSuccess(expression: string | undefined, status: number): boolean {
  if (!expression) return status >= 200 && status < 300;
  const m = /^\$status\s*(==|!=|>=|<=|>|<)\s*(\d+)$/.exec(expression.trim());
  if (!m) throw new Error(`Unsupported success expression "${expression}" (use e.g. "$status == 200")`);
  const expected = Number(m[2]);
  switch (m[1]) {
    case '==': return status === expected;
    case '!=': return status !== expected;
    case '>=': return status >= expected;
    case '<=': return status <= expected;
    case '>': return status > expected;
    default: return status < expected;
  }
}
