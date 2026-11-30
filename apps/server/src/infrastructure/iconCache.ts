// Brand icons of applications, looked up by name.
// Order: the owner's own files in <data>/icons, then the on-disk cache, then the public
// icon sets (fetched once by the server, never by the browser, and kept in the cache).
import fs from 'node:fs';
import path from 'node:path';

const NAME = /^(?:si-|sh-)?[a-z0-9][a-z0-9-]*$/;
const MISSING_TTL_MS = 7 * 86_400_000;
const MAX_BYTES = 512 * 1024;
const TYPES: Record<string, string> = { '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp' };

export interface IconFile {
  file: string;
  type: string;
}

function sourceUrl(name: string): string {
  // sh- = selfh.st icons, si- = Simple Icons (in the brand's own colour), bare = Dashboard Icons.
  if (name.startsWith('sh-')) return `https://cdn.jsdelivr.net/gh/selfhst/icons/svg/${name.slice(3)}.svg`;
  if (name.startsWith('si-')) return `https://cdn.simpleicons.org/${name.slice(3)}`;
  return `https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons/svg/${name}.svg`;
}

export class IconCache {
  private readonly pending = new Map<string, Promise<IconFile | undefined>>();

  constructor(
    private readonly cacheDir: string,
    private readonly localDir: string,
    private readonly remoteAllowed: () => boolean,
  ) {}

  get(name: string): Promise<IconFile | undefined> {
    if (!NAME.test(name)) return Promise.resolve(undefined);
    for (const [extension, type] of Object.entries(TYPES)) {
      const local = path.join(this.localDir, name + extension);
      if (fs.existsSync(local)) return Promise.resolve({ file: local, type });
    }
    const cached = path.join(this.cacheDir, `${name}.svg`);
    if (fs.existsSync(cached)) return Promise.resolve({ file: cached, type: TYPES['.svg'] });
    const missing = path.join(this.cacheDir, `${name}.missing`);
    try {
      if (Date.now() - fs.statSync(missing).mtimeMs < MISSING_TTL_MS) return Promise.resolve(undefined);
    } catch {
      // never looked up before
    }
    if (!this.remoteAllowed()) return Promise.resolve(undefined);

    let request = this.pending.get(name);
    if (!request) {
      request = this.download(name, cached, missing).finally(() => this.pending.delete(name));
      this.pending.set(name, request);
    }
    return request;
  }

  private async download(name: string, target: string, missing: string): Promise<IconFile | undefined> {
    fs.mkdirSync(this.cacheDir, { recursive: true });
    try {
      const response = await fetch(sourceUrl(name), { signal: AbortSignal.timeout(8000), headers: { 'user-agent': 'homelab-dashboard' } });
      if (response.status === 404) {
        fs.writeFileSync(missing, '');
        return undefined;
      }
      if (!response.ok) return undefined;
      const body = Buffer.from(await response.arrayBuffer());
      const looksLikeSvg = body.subarray(0, 512).toString('utf8').includes('<svg');
      if (body.length === 0 || body.length > MAX_BYTES || !looksLikeSvg) {
        fs.writeFileSync(missing, '');
        return undefined;
      }
      fs.writeFileSync(target, body);
      return { file: target, type: TYPES['.svg'] };
    } catch {
      // Offline or the CDN is unreachable: try again on the next request.
      return undefined;
    }
  }
}
