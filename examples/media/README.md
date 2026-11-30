# Example: media

A "Media" dashboard (6 columns) for a photo library, a document archive and a media server.

What it shows:

- **Immich** (`immich` preset) - server health, photo and video counts, library size with a 30-day chart, storage by user.
- **Paperless-ngx** (`paperless-ngx` preset) - API health, document, inbox, tag and correspondent counts, a document chart, documents by file type.
- **Jellyfin** (`web` preset) - a plain reachability check. Use `web` for any application without a dedicated preset; it needs no key.

## Use it

1. Copy the contents of `config/` into your `data/config/` folder.
2. Replace `http://192.168.1.10:<port>` in each `apps/<id>/app.yaml` with your addresses.
3. In each app folder that has a `.env.example`, copy it to `.env` and fill in the value.

## Keys to fill

| App | File | Variable | Where to create it |
|---|---|---|---|
| Immich | `apps/immich/.env` | `API_KEY` | Immich -> Account Settings -> API Keys -> New API Key. Must belong to an admin user. |
| Paperless-ngx | `apps/paperless/.env` | `TOKEN` | Paperless-ngx -> user menu -> My Profile -> API token. |
| Jellyfin | - | - | none |
