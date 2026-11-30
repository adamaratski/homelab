# Example: smart home

A "Smart home" dashboard (4 columns) built on Home Assistant, plus the Kokoro text-to-speech server.

What it shows:

- **Widgets with `params`.** `home-assistant.stat:entity` and `home-assistant.gauge:entity` are generic channels: the widget says which entity to read.

  ```yaml
  source: home-assistant.stat:entity
  params: { entity: sensor.living_room_temperature }
  ```

  ```yaml
  source: home-assistant.gauge:entity
  params: { entity: sensor.phone_battery_level, max: 100 }
  ```

  The same channel backs several widgets (a stat and a chart of the same sensor, a second sensor with thresholds).
- Channels without params: lights on, persons at home, unavailable entities, pending updates, core health.
- An **action** widget (`home-assistant.toggle` with `params: { entity: light.kitchen }`). Actions stay disabled until `actions.enabled: true` in `settings.yaml`; read the warning there before turning it on.
- **Kokoro TTS** (`kokoro` preset) - health, number of voices and a chart of synthesis time. No key.

## Use it

1. Copy the contents of `config/` into your `data/config/` folder.
2. Replace `http://192.168.1.10:<port>` in each `apps/<id>/app.yaml`.
3. In `workspaces/smart-home.yaml` replace the placeholder entity ids (`sensor.living_room_temperature`, `sensor.living_room_humidity`, `sensor.phone_battery_level`, `light.kitchen`) with your own. `stat:entity` and `gauge:entity` need entities whose state is a number.
4. Copy `apps/home-assistant/.env.example` to `.env` and fill in the token.

## Keys to fill

| App | File | Variable | Where to create it |
|---|---|---|---|
| Home Assistant | `apps/home-assistant/.env` | `TOKEN` | Home Assistant -> your profile -> Security -> Long-lived access tokens -> Create token. Use an administrator account. |
| Kokoro TTS | - | - | none |
