# Demo

A full dashboard with **invented data**: five made-up apps (a server, a container host, a reverse proxy, a photo library, a smart home) on two dashboards. Nothing is contacted and no keys are needed, so it is the quickest way to see what the dashboard looks like. The screenshots in the main README were taken from it.

```sh
HOMELAB_EXAMPLE=demo docker compose up -d --build
```

Every app uses the built-in `demo` adapter; `config.profile` picks which kind of app it pretends to be: `server`, `containers`, `proxy`, `media` or `home`. The numbers are functions of the clock, and the last week of history is written on first start, so charts are complete immediately.
