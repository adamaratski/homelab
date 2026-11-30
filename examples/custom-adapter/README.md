# Example: custom adapter

How to connect something the dashboard has no preset for, by writing a small YAML adapter. Nothing here needs a key.

What it shows:

- **weather** - an app with its own `adapter.yaml` that reads current weather from the public [Open-Meteo](https://open-meteo.com) API: one health channel and three stat channels (temperature, humidity, wind) with history.
- **github** - the ready-made `web` preset pointed at `https://www.githubstatus.com`: a reachability check with no adapter file at all.
- A dashboard with stat widgets, charts over the same channels, and a threshold.

## Use it

1. Copy the contents of `config/` into your `data/config/` folder.
2. In `apps/weather/app.yaml` replace the coordinates (Berlin: 52.52, 13.41) with your own.

Keys to fill: none. The dashboard container needs outbound internet access to reach both services.

## Files

```
config/apps/weather/app.yaml       the app: which adapter, its title, its config values
config/apps/weather/adapter.yaml   the adapter, used by this app only
config/apps/github/app.yaml        an app on the `web` preset
config/workspaces/custom.yaml      the dashboard with the widgets
```

An `adapter.yaml` inside an app folder is used for that app and wins over a preset of the same name. To share one adapter between several apps, put it in `config/adapters/` instead.

## adapter.yaml, section by section

### 1. Identity

```yaml
adapter: weather
title: Weather (Open-Meteo)
icon: chart
```

`adapter` is the id (lowercase letters, digits, hyphens); the app's `app.yaml` names it in its `adapter:` field. `title` and `icon` are defaults an app can override.

### 2. `config`

```yaml
config:
  type: object
  required: [latitude, longitude]
  properties:
    latitude:  { type: number, title: Latitude }
    longitude: { type: number, title: Longitude }
```

A JSON Schema of the settings the app must provide under `config:` in `app.yaml`. The adapter reads them as `{{config.latitude}}`. A secret would carry `x-secret: true`; in `app.yaml` you would then write `apiKey: ${API_KEY}` and put `API_KEY=...` in a `.env` file in the app folder.

### 3. `http`

```yaml
http:
  baseUrl: https://api.open-meteo.com
  timeout: 10s
```

The host every request goes to. Requests cannot leave it. For a self-hosted application write `baseUrl: "{{config.url}}"` and let `app.yaml` supply the address. Headers sent with every request go here too, e.g. `headers: { Authorization: "Bearer {{config.token}}" }`.

### 4. `channels`

A channel is one piece of data a widget can show. Its name is `<kind>:<name>` and the kind decides what `map` must produce:

| Kind | Shape |
|---|---|
| `health` | `status` (ok, warn, bad, unknown), optional `message`, `latencyMs`, `version` |
| `stat` | `value` (number), optional `unit`, `label` |

Other kinds: `gauge`, `timeseries`, `breakdown`, `list`, `meters`. The presets in `presets/adapters/` have examples of each.

```yaml
stat:temperature:
  title: Temperature
  refresh: 15m          # how often it is polled
  minRefresh: 5m        # the fastest a widget may ask for
  history: true         # store readings so a chart can draw them
  request:
    method: GET
    path: /v1/forecast
    query:
      latitude: "{{config.latitude}}"
      longitude: "{{config.longitude}}"
      current: temperature_2m,relative_humidity_2m,wind_speed_10m
  map:
    value: $.current.temperature_2m
    unit: "°C"
    label: Temperature
```

- `request` - method, `path` (must start with `/`), optional `query`, `headers`, `body`. `{{config.x}}` is replaced with the app's config value; `{{params.x}}` with a value from the widget's `params`, for channels that declare a `params` schema.
- `map` - builds the result from the JSON answer:
  - `$.current.temperature_2m` - a JSONPath into the answer;
  - `$latencyMs`, `$status` - request time and HTTP status code;
  - any other text (`"°C"`, `ok`) is used as written;
  - `{ $count: "$.items[*]" }` counts matches, `{ $each: "$.items[*]", ... }` builds a list, and `{ $path: $.state, $cases: { UP: ok }, $default: bad }` translates a value. This example does not need them; see the presets.
- A **health** channel never fails loudly: if the request errors or answers with a non-2xx status, the dashboard reports `bad` (or `warn` for a 401/403) by itself. `map` only describes the good case.

## From channel to widget

A widget's `source` is `<app id>.<channel>`:

```yaml
- id: weather-temperature-chart
  type: chart
  source: weather.stat:temperature
  period: 48h
  layout: { x: 0, y: 1, w: 2, h: 2 }
```

The app id is the folder name (`weather`), not the adapter id; here they happen to be the same. A `stat` widget needs a `stat:` channel, a `health` widget a `health:` channel, and a `chart` accepts `stat:`, `gauge:` or `timeseries:` and draws the stored history, so the channel needs `history: true`. Charts start empty and fill up as readings arrive.
