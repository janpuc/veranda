# Veranda

A calm, offline-first personal startpage and homelab portal (`getveranda.dev`) built to open in 0 ms on desktop and phone.

## Highlights

- **0 ms open, even offline**: Vanilla TypeScript and CSS with locally bundled fonts, Service Worker `Cache-First` shell and scenes, and `Stale-While-Revalidate` `/api/state.json`. Locked full-viewport canvas with zero page scroll.
- **Image-anchored depth scenes**: Five bundled atmospheric WebP scenes with alpha foreground cutout masks. The clock anchors directly to each scene skyline across desktop and phone aspect ratios so digits tuck cleanly behind mountains, pines, cliffs, and mesas. Configurable clock font (`Oswald`, `Instrument Serif`, `Inter Light`), depth toggle, vertical tuck, size, fade, and custom wallpaper uploads.
- **Zero-shift omnibox**: Bare domains and IPs open directly, frecency visit memory suggests previously opened sites and apps with favicons (plus optional filtered browser history and bookmarks in the extension), Kagi/DDG style bangs (`!g`, `!b`, `!gmap`, `!y`, `!yt`, `!gh`, `!w`, `!r`, and more) snap into visual inline chips, `?` button opens a shortcut cheatsheet, and AI stays strictly secondary (`Cmd+Enter` or `? <query>`) with app catalog context and live web search grounding.
- **Flexible profiles**: Define 1, 2, or 10+ profiles in `veranda.yaml` with time-based schedules, adaptive UI switching (hidden for 1, pill for 2 to 3, frosted dropdown for 4+), per-profile app rules, and browser-local default profiles in the extension.
- **Structured dock**: Uniformly sized pinned apps (`dock: include|exclude|auto`), configurable max pinned count, plus recent non-pinned apps separated by a clean vertical divider, with an uncluttered All Apps drawer and optional Edit mode.
- **Kubernetes `VerandaEntry` CRD**: Declare external sites or customize discovered services via `VerandaEntry` (`getveranda.dev/v1alpha1`), including `secretRef` and `*From.secretKeyRef` so private internal names and URLs stay out of plaintext GitOps repos. Split-horizon duplicate routes deduplicate automatically.
- **Lightweight opt-in plugin system**: Configured via a single `veranda.yaml` (with `${ENV_VAR}` secret substitution). Plugins only load when present in config.
  - Discovery: `kubernetes` (`HTTPRoute`, `Ingress`, `Service`, `VerandaEntry` CRD), `docker` (labels over Unix socket or proxy), `static` YAML
  - Auth: `none`, `forward_auth`, `oidc`
  - Curated plugins: `open-meteo` (with expandable 12-hour and 5-day forecast sheet), `gatus`, `uptime-kuma`, `karakeep`, `linkding`, `memos` (notes button appears only when a notes plugin is configured), `home-assistant`, `plex`, `jellyfin`, `immich`, `folder`, `openai`
  - Custom declarative plugins: `customCommands` and `customAmbient` HTTP rules right in `veranda.yaml`
- **Address-bar search engine**: Use `https://your-veranda-host/go?q=%s` and `/go/suggest?q=%s` (auto-discovered via `/opensearch.xml`) for instant 302 bang redirects without blocking on login.

## Quick Local Run

```bash
make build
VERANDA_DEMO_APPS=true VERANDA_DATA_DIR=./data ./bin/veranda
```

Open `http://localhost:8080`. See [veranda.example.yaml](veranda.example.yaml) and [deploy/crd-verandaentry.yaml](deploy/crd-verandaentry.yaml) for full configuration.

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
| `category` | `"Reading"` | Title-cased namespace or Compose project |
| `icon` | `"karakeep"` or `"si:apple"` | Auto-resolved and cached locally |
| `description` | `"Saved articles"` | Optional subtitle |
| `url` | `"https://keep.example.com"` | Derived from route or ingress host |
| `bang` | `"k"` | Auto-generated non-colliding trigger |
| `profiles` | `"chill,work"` | All configured profiles |
| `profile.<id>.dock` | `"exclude"` | Per-profile override (`dock`, `search`, `weight`, `hidden`) |
| `status-key` | `"apps_karakeep"` | Hostname match against status plugin |

## Architecture Decisions

Architectural decisions are recorded in [docs/decisions/](docs/decisions/README.md) using [MADR](https://adr.github.io/madr/).

## Browser Extension

```bash
make extension
```

Load `extension/chromium` unpacked in Chromium/Dia/Ardia, or `extension/firefox/manifest.json` in Firefox. Click the Veranda toolbar icon or `Extension options` to configure your Veranda URL, Personal API token, browser default profile, and optional browser history autocomplete.
