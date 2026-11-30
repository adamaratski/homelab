# HomeLab Dashboard

A self-hosted dashboard for a home server. It polls your apps (Docker, Immich, Home Assistant, Beszel, …) through small adapters, turns what they answer into a handful of data contracts, and shows it as widgets on dashboards and per-application pages. Configuration is plain YAML that can also be edited from the browser; history is kept in SQLite, so charts have no gaps after a restart.

- **Dashboards** — thematic pages of widgets; make as many as you like.
- **Applications** — every app has a page of its own with all of its widgets, laid out automatically from what the adapter provides. Any tile can be copied to a dashboard.
- **Presets** — ready adapters for popular apps; add an app by entering its address and key.
- **Your own adapters** — a YAML file describing HTTP requests and how to map the answer. No code.
- **Edit with the mouse** — drag, resize and remove tiles on a dashboard or an application page; changes are written back to YAML.
- **Themes and languages** — five colour themes loaded from files, 22 interface languages.
- **One container** — no database server, no external services.

![Overview dashboard](docs/screenshots/overview.png)

| App page | Details of a tile |
| --- | --- |
| ![App page](docs/screenshots/app-page-sand.png) | ![Details with history chart](docs/screenshots/details.png) |

| Another app page (Clay theme) | A dashboard in the Light theme |
| --- | --- |
| ![App page, dark](docs/screenshots/app-page.png) | ![Light theme](docs/screenshots/workspace-light.png) |

The screenshots show the [`demo`](examples/demo) example: invented data, no real services. Try it yourself with `HOMELAB_EXAMPLE=demo docker compose up -d --build`.

## Quick start

You need Docker (Docker Desktop on Windows and macOS, Docker Engine with the compose plugin on Linux).

### Option 1 — from the source (works right away)

```sh
git clone https://github.com/adamaratski/homelab.git
cd homelab
docker compose up -d --build
```

Open <http://localhost:8090>.

### Option 2 — the published image, no source needed

```sh
mkdir homelab && cd homelab
curl -fsSLO https://raw.githubusercontent.com/adamaratski/homelab/main/deploy/docker-compose.yml
docker compose up -d
```

The image `ghcr.io/adamaratski/homelab` is built for `amd64` and `arm64` by the GitHub Actions workflow in this repository on every push to `main`.

### Option 3 — a single command, nothing on disk

```sh
docker run -d --name homelab -p 8090:8080 -v homelab-data:/data -v /var/run/docker.sock:/var/run/docker.sock:ro ghcr.io/adamaratski/homelab:latest
```

Everything, config included, lives in the `homelab-data` volume; you set the dashboard up from the browser.

### What happens on first start

An empty `./data` is filled with a starting config (`./data/config`) and the themes (`./data/themes`). The default one shows the Docker engine of the machine it runs on and the dashboard's own state, so there is something to look at immediately.

To start from one of the [examples](#examples) instead, name it before the first start:

```sh
HOMELAB_EXAMPLE=monitoring docker compose up -d --build
```

On Windows PowerShell: `$env:HOMELAB_EXAMPLE = 'monitoring'; docker compose up -d --build`. The variable only matters while `./data/config` is empty.

### Connect your own apps

1. Open `data/config/settings.yaml` and set `editing: enabled: true` (see [Security](#security) first).
2. In the menu, under **Applications**, press **+**, pick a preset and enter the address. The app gets its own page right away.
3. On the app's page press **Configure → Keys** and paste the API key. It is written to `data/config/apps/<id>/.env` and never sent back to the browser.
4. Press **Edit layout** on the app's page to arrange its tiles, or press **Add to dashboard** on a tile to copy it to a dashboard (**+** under **Dashboards** creates a new one).

Everything the interface does is also a file you can edit by hand; changes are picked up within a few seconds without a restart. A broken file never stops the dashboard: it is skipped and listed under **Settings → Diagnostics**.

## Examples

Ready-made configurations in [`examples/`](examples). Each has a README, the app folders, a dashboard and `.env.example` files naming the keys it needs.

| Example | Shows |
| --- | --- |
| *(default)* `data-example` | Docker and the dashboard itself — works with no keys |
| [`demo`](examples/demo) | A full dashboard with invented data (five made-up apps, two dashboards) — works with no keys and no services |
| [`media`](examples/media) | Immich, Paperless-ngx, a plain reachability check |
| [`monitoring`](examples/monitoring) | Docker, Beszel, Grafana, Nginx Proxy Manager, Arcane; thresholds |
| [`smart-home`](examples/smart-home) | Home Assistant entities with widget parameters, Kokoro TTS |
| [`custom-adapter`](examples/custom-adapter) | Writing your own adapter against a public API — works with no keys |

Use one either with `HOMELAB_EXAMPLE=<name>` on the first start, or by copying its `config` folder into `data/config`. Then replace the placeholder addresses in each `app.yaml` and fill in the keys (copy `.env.example` to `.env` in the same folder, or use **Configure → Keys**).

## Deploying on a server

The same compose file works on a NAS, a mini PC or an ARM board.

```sh
git clone https://github.com/adamaratski/homelab.git && cd homelab
cp .env.example .env        # optional: port, bind address, starting example
docker compose up -d --build
```

| Variable (`.env`) | Default | Meaning |
| --- | --- | --- |
| `HOMELAB_PORT` | `8090` | Host port |
| `HOMELAB_BIND` | `0.0.0.0` | `127.0.0.1` makes the dashboard reachable from that machine only (e.g. behind a reverse proxy) |
| `HOMELAB_EXAMPLE` | empty | Config an empty `./data` starts with |

**Updating:** `git pull && docker compose up -d --build`, or `docker compose pull && docker compose up -d` with the published image. Your `./data` is not touched.

**Backup:** copy `./data` (config, keys, themes). History is in the `homelab-db` volume: `docker run --rm -v homelab_homelab-db:/db -v "$PWD":/out alpine tar czf /out/homelab-db.tgz -C /db .`

**Behind a reverse proxy:** proxy to port 8090 and keep buffering off for `/api/stream` (server-sent events). The server already sends `X-Accel-Buffering: no` for nginx.

**Docker socket:** the built-in `docker` adapter reads the engine through `/var/run/docker.sock`, mounted read-only. Remove that line from the compose file if you do not want it; the Docker tiles then show an error and can be deleted.

## Security

There are **no user accounts yet**. Anyone who can open the dashboard sees everything on it. Because of that, two switches in `settings.yaml` are off by default:

- `editing.enabled` — lets the browser change config, adapters and keys. Keys are write-only (never returned by the API), but an adapter can be pointed anywhere.
- `actions.enabled` — lets tiles run actions (restart a container, toggle a light, …).

Turn them on only on a network you trust, and do not expose the dashboard to the internet without an authenticating reverse proxy in front of it.

Secrets never live in YAML. An `app.yaml` refers to them as `${NAME}`; the value is looked up in the app's own `.env`, then in the container environment. The whole `data/` folder and every `.env` are git-ignored and excluded from the image.

## Configuration

All under `./data`:

| Path | Purpose |
| --- | --- |
| `config/settings.yaml` | Default theme and language, refresh interval, history retention, the two security switches |
| `config/apps/<id>/app.yaml` | One app: `adapter`, `title`, `icon`, `link`, the adapter's `config`, optional `group`, `page` hints, `widgets` (the page layout written by **Edit layout**) |
| `config/apps/<id>/.env` | That app's secrets |
| `config/apps/<id>/adapter.yaml` | Optional adapter for this app only; replaces the preset `app.yaml` names |
| `config/adapters/*.yaml` | Your own adapters shared by several apps |
| `config/workspaces/*.yaml` | One file per dashboard: its title, icon and widgets with their grid layout |
| `themes/*.yaml` | Colour themes; add a file to add a theme |
| `icons/` | Your own app icons (`<app id>.svg` / `.png`) |

### An app

```yaml
# data/config/apps/immich/app.yaml
adapter: immich
title: Immich
icon: image
link: https://photos.example.com        # where the "Open" button leads
group: Media                           # heading in the menu under "Applications" (default: Apps)
config:
  url: http://192.168.1.10:2283
  apiKey: ${IMMICH_API_KEY}
```

```sh
# data/config/apps/immich/.env
IMMICH_API_KEY=your-key
```

### A dashboard

A file in `config/workspaces/` is a dashboard (the folder keeps its old name). Dashboards are listed in the menu under **Dashboards**; applications are not listed in them.

```yaml
# data/config/workspaces/home.yaml
id: home
title: Home
icon: home
columns: 6
widgets:
  - id: photos
    type: stat
    title: Photos
    source: immich.stat:photos                 # <app id>.<channel>
    layout: { x: 0, y: 0, w: 1, h: 1 }
  - id: cpu
    type: chart
    title: Server CPU
    source: beszel.stat:cpu
    params: { system: my-server }              # channel parameters, when it has any
    period: 24h
    refresh: 30s
    thresholds: [{ gte: 80, level: warn }, { gte: 95, level: bad }]
    layout: { x: 1, y: 0, w: 2, h: 1 }
```

**Edit layout** on a dashboard lets you drag tiles, resize them by the corner and remove them; the `layout` values in this file are rewritten as you go.

### An application page

Each app has its own page at `#/a/<app id>`: all of its widgets on the same 6-column grid as a dashboard. Nothing needs to be written for it. The page is laid out automatically from the adapter's channels: numbers first, long lists wide, small things narrow.

The optional `page:` block in `app.yaml` (or in the adapter) is only a hint for that automatic page: which channels come first, which are wide (`main`, 4 columns) or narrow (`rail`, 2 columns), parameters for channels that need them, and which to hide:

```yaml
page:
  summary: ["health:server", "stat:photos", "stat:storage"]
  main:
    - { channel: "stat:cpu", params: { system: my-server }, type: chart, title: Server CPU }
    - "list:systems"
  rail: ["breakdown:storage-by-user"]
  hide: ["stat:videos"]
```

**Edit layout** works as on a dashboard: drag a tile, pull its corner to resize, × removes it. When you save, the result is written to the app's `app.yaml` as a `widgets:` list in exactly the dashboard format (`source: "<app id>.<channel>"`, `layout`, `params`, `period`, `thresholds`). From then on `widgets:` is the page and `page:` is ignored. **Reset layout** deletes that list and returns to the automatic page.

**Add to dashboard** on any tile (needs `editing.enabled: true`) lets you pick a dashboard, or create a new one, and appends a copy of the widget to that dashboard's YAML.

## Contracts and widgets

An adapter exposes **channels** named `<kind>:<name>`. The kind fixes the shape of the data:

| Kind | Data | Meaning |
| --- | --- | --- |
| `health` | `status` (ok/warn/bad/unknown), `message?`, `latencyMs?`, `version?` | Is the service alive |
| `stat` | `value`, `unit?`, `label?` | A single number |
| `gauge` | `value`, `max`, `unit?` | A number against a maximum |
| `timeseries` | `unit?`, `points: [{ t, v }]` | A ready-made series |
| `breakdown` | `unit?`, `items: [{ label, value }]` | Parts of a whole |
| `list` | `items: [{ title, id?, detail?, status?, time?, value?, expires? }]` | Rows |
| `meters` | several hosts or items, each with a few gauges | Load of many systems at once |

| Widget | Accepts |
| --- | --- |
| `stat` | `stat` |
| `gauge` | `gauge` |
| `chart` | the recorded history of a `stat` or `gauge`, or a `timeseries` |
| `list` | `list` |
| `health` | `health` |
| `breakdown` | `breakdown` |
| `meters` | `meters` |
| `action` | an adapter action (`action: <app id>.<action>` instead of `source`) |

A channel can name a **metric type** (`metric: cpu`, `memory`, `disk`, `temperature`, `uptime`, `latency`, `storage`, `containers`, `updates`, `errors`, `alerts`, …). The type brings an icon, a unit, an explanation in the details view, default thresholds and whether history is recorded, so CPU looks and behaves the same whichever app reports it.

Clicking a tile opens its details: the explanation, a history chart with axes and a crosshair (1h / 24h / 7d / 30d), the thresholds, related actions and a link into the app.

## Presets

`docker`, `system` and `demo` (invented data for trying the dashboard out) are built into the server. The YAML presets are in [`presets/adapters/`](presets/adapters):

| Preset | Provides | Checked against a live server |
| --- | --- | --- |
| `web` | Any web app: does the address answer, how fast | yes |
| `immich` | Health, photos, videos, storage, usage per user | yes |
| `home-assistant` | Health, entity states, toggle / turn on / turn off / scene actions | yes |
| `beszel` | Load of every system (CPU, memory, disk), per-system charts, systems up / down | yes |
| `arcane` | Containers, image updates, restart / stop / start a container | yes |
| `nginx-proxy-manager` | Proxy hosts, certificates with expiry, enable / disable a host, renew a certificate | yes |
| `qdrant` | Health, version, collections, points per collection | yes |
| `kokoro` | Health, real synthesis time, voices, models (Kokoro-FastAPI) | yes |
| `grafana` | Health, dashboards, firing and silenced alerts | no |
| `n8n` | Health, active workflows, failed and running executions | no |
| `paperless-ngx` | Health, documents, inbox, tags, breakdowns by type | no |
| `elasticsearch` | Cluster health, nodes, shards, documents, store size | no |
| `couchdb` | Server and database health, documents, sizes | no |
| `litellm` | Liveliness and readiness | no |

Presets marked "no" were written from the project's API documentation. Run the [contract check](#contract-check) after connecting one, and fix what differs in the app's own `adapter.yaml` (**Configure → Adapter**).

## Writing an adapter

Put the file in `data/config/apps/<id>/adapter.yaml` (that app only) or `data/config/adapters/` (shared). The [`custom-adapter`](examples/custom-adapter) example is a complete, working one.

```yaml
adapter: myapp
title: My App
config:                       # JSON Schema of the app's `config`
  type: object
  required: [url, apiKey]
  properties:
    url: { type: string, format: uri }
    apiKey: { type: string, x-secret: true }
http:
  baseUrl: "{{config.url}}"
  headers:
    x-api-key: "{{config.apiKey}}"
  timeout: 10s
channels:
  health:server:
    request: { method: GET, path: /api/ping }
    map:
      status: { $path: $.res, $cases: { pong: ok }, $default: bad }
      latencyMs: $latencyMs
  stat:items:
    title: Items
    description: "What the number means; shown in the details view."
    refresh: 5m
    history: true             # keep history so it can be charted
    request: { path: /api/stats }
    map:
      value: $.total
      unit: count
  list:jobs:
    request: { path: /api/jobs }
    map:
      items: { $each: "$.data[*]", id: $.id, title: $.name, detail: $.state }
actions:
  restart-job:
    title: Restart job
    confirm: true
    item: { channel: "list:jobs", param: id, field: id }   # a button on every row of the list
    params: { type: object, required: [id], properties: { id: { type: string } } }
    steps:
      - request: { method: POST, path: "/api/jobs/{{params.id}}/restart" }
    invalidates: ["list:jobs"]
```

Templates work in `baseUrl`, headers, `path`, `query` and `body`:

- `{{config.x}}` — a value from the app's `config`;
- `{{params.x}}` — a widget or action parameter;
- `{{auth.basic}}` — base64 of `username:password` when `config` has both;
- `{{auth.token}}` — the token obtained by `http.login` (a request that signs in, the path to the token in its answer, and how long to keep it — see `beszel.yaml`).

`map` is shaped like the contract's data. Inside it:

- a string starting with `$` is a JSONPath against the response body (`$`, `.key`, `['key']`, `[0]`, `[*]`, `.*`); `$status` and `$latencyMs` give the HTTP status and the request time;
- `{ $path, $cases, $default, $number, $string }` transforms a value;
- `{ $each: <path to array>, field: <path within each element>, … }` produces an array;
- `{ $count: <jsonpath> }` counts matches; `{ $join: [...] }` glues strings;
- anything else is a literal.

Health channels report failure as data, not as an error: 401/403 gives `warn` ("credentials missing or rejected"), other failures give `bad`; `anyStatus: true` counts every answer below HTTP 500 as reachable.

## Contract check

Calls every channel of every app and validates the answer against its contract:

```sh
docker compose exec homelab node dist/server.cjs check
```

The same report is under **Settings → Diagnostics** and as JSON at `GET /api/check`.

## Development

Everything runs in Docker; no local Node.js is needed.

```sh
docker compose up -d --build                                              # typecheck, build, run
docker run --rm -v ${PWD}:/app -w /app node:26-alpine npm install         # after changing dependencies
docker run --rm -v ${PWD}:/app -w /app node:26-alpine npm run typecheck
```

| Path | What it is |
| --- | --- |
| `packages/contracts` | Shared zod schemas: data contracts, config and adapter formats |
| `apps/server` | Fastify server: config loading, adapters, polling, history, API (domain / application / infrastructure / interface) |
| `apps/web` | React interface |
| `presets/adapters` | Adapters shipped in the image |
| `data-example` | Config and themes an empty `./data` starts with |
| `examples` | Other starting configs |
| `deploy` | Compose file for the published image |

## Not implemented yet

- User accounts and roles
- Notifications and a problems page
- Built-in MCP server
- Creating a new widget from scratch in the interface (you can copy an app's tile to a dashboard, but a custom widget is written in the dashboard YAML)
- Database adapters, auto-discovery of services

## License

[MIT](LICENSE)
