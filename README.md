# Veranda

A calm, offline-first personal startpage and Kubernetes service portal designed to open in 0 ms on desktop and phone.

## Highlights

- **0 ms open, even offline**: Vanilla TypeScript and CSS with locally bundled fonts, Service Worker `Cache-First` shell and scenes, and `Stale-While-Revalidate` `/api/state.json`.
- **Dual delivery**: Single Go binary serving the installable standalone PWA, plus a Manifest V3 New-Tab browser extension (`extension/chromium` and `extension/firefox`) built from the exact same static bundle.
- **Calm layered visuals**: Four bundled depth-layered atmospheric scenes with foreground silhouettes overlapping the clock, automatic dark/light contrast, automatic late-night dimming, Chill and Work modes, plus Immich album and local custom wallpapers.
- **Kubernetes auto-discovery**: Read-only `client-go` informers watch Gateway API `HTTPRoute`, `Ingress`, and `Service` resources with `veranda.janpuc.com/*` annotations and locally cached SVG icons.
- **Unified command bar**: Type anywhere on desktop. Instant client-side `!bangs` (`!g`, `!b`, `!gmap`, `!gh`, `!yt`, `!w`, `!m`, `!r`, auto app bangs, custom bangs), `? <query>` streaming small-LLM answers, `> <scene>` Home Assistant triggers, and `!save <url>` for Karakeep.
- **Background-cached integrations**: Open-Meteo or Home Assistant weather, Gatus quiet status indicators, Home Assistant Now-Playing and scenes, Karakeep bookmark save and search, and Immich wallpaper albums.

## Quick Local Run

```bash
make build
VERANDA_AUTH_DISABLED=true VERANDA_K8S_DISABLED=true VERANDA_DEMO_APPS=true VERANDA_DATA_DIR=./data ./bin/veranda
```

Open `http://localhost:8080`.

## Address-Bar Search Engine (OpenSearch)

Set Veranda as your browser default search engine to use bangs directly from the address bar with instant 302 redirects:

- Search URL: `https://veranda.example.com/go?q=%s` (or append `&token=<api-token>` to keep private cluster bangs, custom bangs, `?` AI answers, and `!save` working even if your cookie expires)
- Suggestions URL: `https://veranda.example.com/go/suggest?q=%s`
- Auto-discovery descriptor: `GET /opensearch.xml` (linked in `index.html`)

Standard bangs and fallback search work without authentication. When `VERANDA_SEARCH_URL` points to a SearXNG `/search?q={query}` endpoint, `/go/suggest` automatically proxies `<origin>/autocompleter?q={query}` with a 250 ms timeout and falls back to local matches if upstream is slow.

## Browser Extension

```bash
make extension
```

Load `extension/chromium` as an unpacked extension in Chromium-based browsers, or load `extension/firefox/manifest.json` as a temporary add-on in Firefox. In Veranda web Settings, create a Personal API token, then paste your Veranda URL and token into Settings inside the extension.

## Kubernetes Annotations

All annotations use the `veranda.janpuc.com/` prefix. By default `VERANDA_DISCOVER_DEFAULT` is `httproute,ingress`. `Service` resources are opt-in with `enabled: "true"`.

| Annotation | Example | Notes |
| :--- | :--- | :--- |
| `enabled` | `"true"` / `"false"` | Explicit include or exclude |
| `hidden` | `"true"` | Suppresses auto-discovery |
| `name` | `"Karakeep"` | Display title |
| `group` | `"Reading"` | Defaults to title-cased namespace |
| `icon` | `"karakeep"` or `"si:grafana"` | Dashboard Icons, Simple Icons, URL, or favicon fallback |
| `description` | `"Saved articles"` | Indexed by fuzzy search and LLM matcher |
| `url` | `"https://keep.example.com"` | Defaults to route or ingress host |
| `bang` | `"k"` | Trigger without `!` |
| `dock` | `"true"` | Suggests default dock pin |
| `order` | `"10"` | Sort weight, default `100` |
| `modes` | `"chill,work"` | Visibility per mode |
| `gatus` | `"apps_karakeep"` | Optional Gatus endpoint key override |

## Environment Variables

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `VERANDA_LISTEN_ADDR` | `:8080` | HTTP bind address |
| `VERANDA_PUBLIC_URL` | `http://localhost:8080` | Public base URL for OIDC callback |
| `VERANDA_DATA_DIR` | `/data` | SQLite database, icon cache, wallpaper cache |
| `VERANDA_SEARCH_URL` | `https://www.google.com/search?q={query}` | Default search engine template |
| `VERANDA_SUGGEST_URL` | auto from SearXNG `/search` | Optional autocomplete template or `off` |
| `VERANDA_DISCOVER_DEFAULT` | `httproute,ingress` | Resource kinds auto-discovered without `enabled: "true"` |
| `VERANDA_AUTH_DISABLED` | `false` | Local dev bypass only |
| `VERANDA_OIDC_ISSUER` | empty | Pocket ID issuer URL |
| `VERANDA_OIDC_CLIENT_ID` | empty | OIDC client ID |
| `VERANDA_OIDC_CLIENT_SECRET` | empty | OIDC client secret |
| `VERANDA_OIDC_ALLOWED_GROUPS` | empty | Optional comma-separated allowed groups |
| `VERANDA_SESSION_SECRET` | empty | Required 32+ char secret when OIDC is enabled |
| `VERANDA_LLM_BASE_URL` | empty | OpenAI-compatible `/v1` base URL |
| `VERANDA_LLM_API_KEY` | empty | Optional LLM bearer key |
| `VERANDA_LLM_MODEL` | `local/qwen3-1.7b` | Model name |
| `VERANDA_WEATHER_LAT` / `VERANDA_WEATHER_LON` | empty | Open-Meteo coordinates (disabled when empty) |
| `VERANDA_WEATHER_LOCATION` | empty | Optional display label for weather |
| `VERANDA_GATUS_URL` | empty | Gatus base or `/api/v1/endpoints/statuses` URL |
| `VERANDA_KARAKEEP_URL` / `VERANDA_KARAKEEP_API_KEY` | empty | Karakeep bookmark integration |
| `VERANDA_IMMICH_URL` / `VERANDA_IMMICH_API_KEY` / `VERANDA_IMMICH_ALBUM_ID` | empty | Immich wallpaper album feed |
| `VERANDA_HA_URL` / `VERANDA_HA_TOKEN` | empty | Home Assistant base URL and token |
| `VERANDA_HA_WEATHER_ENTITY` | empty | Optional HA weather entity |
| `VERANDA_HA_MEDIA_ENTITIES` | empty | Comma-separated HA `media_player.*` entities |
| `VERANDA_HA_SCENES` | empty | Optional comma-separated HA `scene.*` filter |
| `VERANDA_NIGHT_START_HOUR` / `VERANDA_NIGHT_END_HOUR` | `22` / `6` | Late-night dim window |
