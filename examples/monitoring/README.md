# Example: monitoring

An "Infrastructure" dashboard (6 columns) that watches the hosts and the services around them.

What it shows:

- **Docker** (built-in `docker` adapter) - engine health, running gauge, stopped count, container list. No key; it reads the Docker socket mounted into the dashboard container.
- **Beszel** - a `meters` widget with CPU, memory and disk of every host, plus a CPU chart and memory/disk gauges for one host chosen with `params: { system: ... }`.
- **Arcane** - server health, image updates, unhealthy containers.
- **Grafana** - health, dashboard count, firing alerts (count and list).
- **Nginx Proxy Manager** - API health, host counts, certificates with their expiry dates.
- Two app groups in the menu (Hosts, Services), set with `group:` in each `app.yaml`.
- `thresholds` on several stat widgets, e.g. `thresholds: [{ gte: 1, level: warn }]`. Every rule is checked in order and the last matching rule wins.

## Use it

1. Copy the contents of `config/` into your `data/config/` folder.
2. Replace `http://192.168.1.10:<port>` and `admin@example.com` in each `apps/<id>/app.yaml`.
3. In `workspaces/infrastructure.yaml` (the dashboard) replace `my-server` (three widgets) with a system name exactly as Beszel shows it.
4. In each app folder that has a `.env.example`, copy it to `.env` and fill in the value.

## Keys to fill

| App | File | Variable | Where it comes from |
|---|---|---|---|
| Docker | - | - | none |
| Beszel | `apps/beszel/.env` | `PASSWORD` | Password of the Beszel user set as `username` in app.yaml. Create a read-only user under Beszel -> Users and share your systems with it. |
| Grafana | `apps/grafana/.env` | `TOKEN` | Grafana -> Administration -> Users and access -> Service accounts -> Add service account token (Viewer role). |
| Nginx Proxy Manager | `apps/nginx-proxy-manager/.env` | `PASSWORD` | Password of the NPM account set as `email` in app.yaml. The account must not use two-factor authentication. |
| Arcane | `apps/arcane/.env` | `API_KEY` | Arcane -> Settings -> API Keys -> Add API Key. |
