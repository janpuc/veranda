# Veranda

A calm, offline-first personal startpage and homelab portal (`getveranda.dev`) built to open in 0 ms on desktop and phone.

## Highlights

- **0 ms open, even offline**: Vanilla TypeScript and CSS with locally bundled fonts, Service Worker `Cache-First` shell and scenes, and `Stale-While-Revalidate` `/api/state.json`.
- **Curated photographic depth scenes**: Five bundled atmospheric WebP scenes with alpha foreground cutout masks so the clock tucks cleanly behind mountains, pines, cliffs, and mesas. Configurable clock font (`Oswald`, `Instrument Serif`, `Inter Light`), depth toggle, vertical tuck, size, fade, and custom wallpaper uploads.
- **Zero-shift omnibox**: Bare domains and IPs open directly, frecency visit memory suggests previously opened sites and apps (plus optional browser history and bookmarks in the extension), bangs snap into visual inline chips, and AI stays strictly secondary (`Cmd+Enter` or `? <query>`).
- **Structured dock**: Weight-sorted pinned apps (`dock: include|exclude|auto`), configurable max pinned count, plus recent non-pinned apps separated by a subtle divider, with per-user UI overrides in All Apps.
- **Lightweight opt-in plugin system**: Configured via a single `veranda.yaml` (with `${ENV_VAR}` secret substitution). Plugins only load when present in config.
  - Discovery: `kubernetes` (`HTTPRoute`, `Ingress`, `Service`), `docker` (labels over Unix socket or proxy), `static` YAML
  - Auth: `none`, `forward_auth`, `oidc`
  - Curated plugins: `open-meteo`, `gatus`, `uptime-kuma`, `karakeep`, `linkding`, `home-assistant`, `plex`, `jellyfin`, `immich`, `folder`, `openai`
  - Custom declarative plugins: `customCommands` and `customAmbient` HTTP rules right in `veranda.yaml`
- **Address-bar search engine**: Use `https://your-veranda-host/go?q=%s` and `/go/suggest?q=%s` (auto-discovered via `/opensearch.xml`) for instant 302 bang redirects without blocking on login.

## Quick Local Run

```bash
make build
VERANDA_DEMO_APPS=true VERANDA_DATA_DIR=./data ./bin/veranda
```

Open `http://localhost:8080`. See [veranda.example.yaml](veranda.example.yaml) for full configuration.

## App Annotations & Docker Labels (`getveranda.dev/*`)

Use `getveranda.dev/<key>` on Kubernetes `HTTPRoute`, `Ingress`, or `Service` annotations, or `getveranda.dev.<key>` on Docker container labels (containers require `getveranda.dev.enable=true`).

| Key | Example | Default |
| :--- | :--- | :--- |
| `enabled` / `enable` | `"true"` / `"false"` | Auto for K8s `HTTPRoute` and `Ingress`, opt-in for `Service` and Docker |
| `hidden` | `"true"` | Suppresses discovery |
| `dock` | `"include"` / `"exclude"` / `"auto"` | `"auto"` |
| `search` | `"include"` / `"exclude"` | `"include"` |
| `weight` | `"10"` | `"100"` (lower sorts earlier) |
| `name` | `"Karakeep"` | Title-cased resource name |
| `group` | `"Reading"` | Title-cased namespace or Compose project |
| `icon` | `"karakeep"` or `"si:apple"` | Auto-resolved and cached locally |
| `description` | `"Saved articles"` | Optional subtitle |
| `url` | `"https://keep.example.com"` | Derived from route or ingress host |
| `bang` | `"k"` | Auto-generated non-colliding trigger |
| `modes` | `"chill,work"` | `"chill,work"` |
| `status-key` | `"apps_karakeep"` | Hostname match against status plugin |

## Browser Extension

```bash
make extension
```

Load `extension/chromium` unpacked in Chromium/Dia/Ardia, or `extension/firefox/manifest.json` in Firefox. Click the Veranda toolbar icon or `Extension options` to configure your Veranda URL, Personal API token, and optional browser history autocomplete.
