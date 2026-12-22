<div align="center">
  <img src="web/public/icons/veranda.svg" alt="Veranda" width="76" height="76" />
  <h1>Veranda</h1>
  <p><strong>A quiet, 0 ms startpage and homelab portal for desktop and phone.</strong></p>
  <p>
    Opens instantly from local cache (even offline), discovers your Kubernetes and Docker services automatically, and stays calm until you start typing.
  </p>
  <p>
    <a href="https://github.com/janpuc/veranda/releases/latest"><img src="https://img.shields.io/github/v/release/janpuc/veranda?style=flat-square&color=95bee6&labelColor=131d2e" alt="Latest Release" /></a>
    <a href="https://github.com/janpuc/veranda/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/janpuc/veranda/ci.yml?style=flat-square&label=CI&labelColor=131d2e" alt="CI Status" /></a>
    <a href="https://github.com/janpuc/veranda/pkgs/container/veranda"><img src="https://img.shields.io/badge/GHCR-amd64%20%7C%20arm64-95bee6?style=flat-square&labelColor=131d2e" alt="Multi-arch Container" /></a>
    <a href="https://getveranda.dev/docs/"><img src="https://img.shields.io/badge/Helm-OCI%20Chart-95bee6?style=flat-square&labelColor=131d2e" alt="OCI Helm Chart" /></a>
    <a href="https://getveranda.dev"><img src="https://img.shields.io/badge/RAM-%3C25%20MB-95bee6?style=flat-square&labelColor=131d2e" alt="Under 25 MB RAM" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-95bee6?style=flat-square&labelColor=131d2e" alt="MIT License" /></a>
  </p>
  <p>
    <a href="https://getveranda.dev"><strong>Website</strong></a> ·
    <a href="https://getveranda.dev/docs/"><strong>Docs</strong></a> ·
    <a href="https://github.com/janpuc/veranda/releases"><strong>Releases &amp; Extensions</strong></a> ·
    <a href="docs/decisions/README.md"><strong>Architecture ADRs</strong></a>
  </p>
  <br />
  <img src="docs/images/alpine-dusk.webp" alt="Veranda Alpine Dusk depth scene with dock and command bar" width="100%" />
</div>

## Gallery

| Light Auto-Contrast (`Misty Pines` + Editorial Clock) | Inline Bang Search (`Golden Mesa` + `!y`) | Frosted Settings (`Coastal Twilight`) |
| :---: | :---: | :---: |
| ![Misty Pines light depth scene](docs/images/misty-pines.webp) | ![Golden Mesa with YouTube bang chip](docs/images/golden-mesa.webp) | ![Settings wallpaper gallery](docs/images/settings-coastal.webp) |

## Why Veranda

- **True 0 ms open, even offline**: Compiled to ~27 KB gzipped vanilla TypeScript and CSS with locally bundled fonts, Service Worker `Cache-First` shell and scenes, and a matching Manifest V3 browser extension for instant `Cmd+T` tabs.
- **Depth-layered wallpapers**: Five bundled photographic WebP scenes with alpha foreground cutouts so the clock tucks cleanly behind peaks, pines, cliffs, and mesas across desktop and mobile. Upload your own wallpapers or pull from Immich or a local folder.
- **Smart, zero-shift command bar**: Start typing anywhere on the page. Direct URLs open immediately, visited sites and apps rank by frecency with real favicons, and bangs snap into inline chips.
- **Open-only vs searchable apps**: Apps without a search URL open immediately (`!ha`, `!p`), while searchable bangs (`!g`, `!y`, `!gh`, `!gmap`) and apps configured with `searchUrl` promote into a `Search <App>` chip.
- **Secondary AI with context**: Press `Cmd+Enter` or type `? <question>` to stream a brief inline answer grounded with your discovered app catalog and live web search snippets. Never blocks page load and never jumps ahead of regular search.
- **Flexible profiles**: Works cleanly with 1 profile (zero switcher chrome), 2 to 3 profiles (frosted pill), or 10+ profiles (frosted dropdown), with time-based schedules, per-profile app rules, and browser-local extension defaults.
- **Opt-in lightweight plugins**: Every integration runs only when present in `veranda.yaml`. Unused plugins start zero background goroutines and render zero UI clutter (for example the Notes drawer appears only when a notes plugin is enabled).

## Quick Start

### Docker Compose

Create a `veranda.yaml` from [veranda.example.yaml](veranda.example.yaml), then run:

```yaml
services:
  veranda:
    image: ghcr.io/janpuc/veranda:latest
    restart: unless-stopped
    ports:
      - "8080:8080"
    environment:
      VERANDA_CONFIG: /config/veranda.yaml
    volumes:
      - ./veranda.yaml:/config/veranda.yaml:ro
      - veranda_data:/data
      # Optional: mount Docker socket for container label discovery
      # - /var/run/docker.sock:/var/run/docker.sock:ro

volumes:
  veranda_data:
```

### Kubernetes (Helm OCI Chart)

The Helm chart bundles the `VerandaEntry` CRD (`charts/veranda/crds/verandaentry.yaml`), a hardened non-root Deployment, RBAC, PVC, and optional Gateway API `HTTPRoute`, `Ingress`, and `ServiceMonitor`:

```bash
helm install veranda oci://ghcr.io/janpuc/charts/veranda \
  --namespace veranda --create-namespace \
  --set config.server.publicUrl="https://veranda.example.com" \
  --set route.enabled=true \
  --set route.hostnames[0]="veranda.example.com"
```

Plain manifests remain available in [deploy/crd-verandaentry.yaml](deploy/crd-verandaentry.yaml) and [deploy/kubernetes.yaml](deploy/kubernetes.yaml). Veranda watches Gateway API `HTTPRoute`, `Ingress`, `Service`, and `VerandaEntry` resources across namespaces, deduplicates split-horizon routes automatically, and caches brand icons locally on `/data`.

### Try Locally with Demo Apps

```bash
make build
VERANDA_DEMO_APPS=true VERANDA_DATA_DIR=./data ./bin/veranda
```

Open `http://localhost:8080`.

## Command Bar Shortcuts

Click the subtle `?` button inside the command bar at any time to view active shortcuts.

| Input | Action |
| :--- | :--- |
| `github.com/org` or `192.168.1.1` | Open URL directly |
| `!g`, `!b`, `!gmap`, `!y`, `!gh`, `!w`, `!r` | Search with built-in Kagi/DDG style bangs |
| `!app` | Open a discovered app (or search inside it if `searchUrl` is set) |
| `? <question>` or `Cmd+Enter` | Ask the optional AI assistant (grounded with apps and web search) |
| `!save <url>` | Save a link to Karakeep or Linkding (when bookmarks plugin is enabled) |
| `> <scene>` | Trigger a Home Assistant scene (when actions plugin is enabled) |

## Address Bar Search Engine (`/go`)

Set Veranda as your browser's default search engine to use your bangs and app shortcuts from the address bar:

- **Search URL**: `https://your-veranda-host/go?q=%s`
- **Suggestions URL**: `https://your-veranda-host/go/suggest?q=%s`

Browsers also auto-detect Veranda via `/opensearch.xml`. Public bangs and default search work immediately even if your session cookie expires.

## Browser Extension (0 ms New Tab)

Download `veranda-extension-chromium.zip`, `veranda-extension-firefox.zip`, or `veranda-safari-macos.zip` from [GitHub Releases](https://github.com/janpuc/veranda/releases), or build locally:

```bash
make extension
# Optional: wrap extension/safari into a macOS and iOS Xcode project on macOS
./extension/build-safari-app.sh --open
```

Load `extension/chromium` unpacked in Chrome, Dia, Ardia, or Brave (or `extension/firefox/manifest.json` in Firefox). Installing the extension registers **Veranda** as a browser search engine automatically (just like Kagi) and routes address-bar searches straight to your server's `/go` endpoint via local Manifest V3 redirect rules (or resolves bangs locally in 0 ms before a server is configured). On Safari (which does not support `chrome_settings_overrides`), Veranda intercepts your chosen Safari fallback engine (default: Ecosia, just like Kagi for Safari) and routes queries to `/go`. Click the Veranda toolbar icon or open Settings to configure:

1. Your Veranda server URL and a Personal API token (created in Veranda web Settings -> **Sync & Account**).
2. Optional browser-local default profile (for example pinning Work on a work laptop).
3. Optional browser history and bookmark autocomplete with local favicons.

## Discovering Apps & External Sites

### Kubernetes Annotations & Docker Labels

Add `getveranda.dev/<key>` annotations to any `HTTPRoute`, `Ingress`, or `Service` (or `getveranda.dev.<key>` labels to Docker containers with `getveranda.dev.enable=true`):

| Key | Example | Default |
| :--- | :--- | :--- |
| `enabled` / `enable` | `"true"` / `"false"` | Auto for K8s `HTTPRoute` and `Ingress`, opt-in for `Service` and Docker |
| `hidden` | `"true"` | Suppresses discovery |
| `name` | `"Karakeep"` | Title-cased resource name |
| `category` | `"Reading"` | Title-cased namespace or Compose project |
| `url` | `"https://keep.example.com"` | Derived from route or ingress host |
| `search-url` | `"https://keep.example.com/search?q={query}"` | Empty (open-only app unless set) |
| `icon` | `"karakeep"` or `"si:apple"` | Auto-resolved and cached locally |
| `bang` | `"k"` | Auto-generated non-colliding trigger |
| `dock` | `"include"` / `"exclude"` / `"auto"` | `"auto"` |
| `search` | `"include"` / `"exclude"` | `"include"` |
| `weight` | `"10"` | `"100"` (lower sorts earlier) |
| `profiles` | `"chill,work"` | All configured profiles |
| `profile.<id>.dock` | `"exclude"` | Per-profile override (`dock`, `search`, `weight`, `hidden`) |
| `status-key` | `"apps_karakeep"` | Hostname match against status plugin |

### `VerandaEntry` CRD (External & Secret-Backed Apps)

Add external sites (routers, NAS devices, SaaS tools) directly in GitOps.

**Plain entry (inline fields):**

```yaml
apiVersion: getveranda.dev/v1alpha1
kind: VerandaEntry
metadata:
  name: github-org
  namespace: work
spec:
  name: GitHub
  url: https://github.com/my-org
  searchUrl: https://github.com/search?q={query}
  category: Development
  icon: github
  bang: org
  dock: include
  weight: 20
  profiles: ["work"]
```

**Secret-backed entry (keeps private names and URLs out of public repositories):**

```yaml
apiVersion: getveranda.dev/v1alpha1
kind: VerandaEntry
metadata:
  name: router
  namespace: network
spec:
  category: Network
  icon: unifi
  dock: include
  weight: 10
  profiles: ["chill", "work"]
  profileRules:
    work:
      dock: exclude
  # Bulk secret keys: name, url, description, icon, bang, searchUrl
  secretRef:
    name: router-veranda-secret
```

You can also reference individual keys via `urlFrom.secretKeyRef` or `nameFrom.secretKeyRef` (enable `rbac.readSecrets=true` in the Helm chart when using Secrets). Set `discovery.kubernetes.syncCrd: true` in `veranda.yaml` if you also want Veranda to auto-generate owned `VerandaEntry` resources from discovered routes. Non-Kubernetes users declare the exact same fields under `discovery.static` in `veranda.yaml` using `${ENV_VAR}` placeholders.

## Plugins

All plugins are strictly opt-in in [veranda.example.yaml](veranda.example.yaml):

| Slot | Built-in Providers | What It Adds |
| :--- | :--- | :--- |
| `weather` | `open-meteo`, `home-assistant` | Date/weather pill and clickable 12-hour and 5-day forecast sheet |
| `status` | `gatus`, `uptime-kuma` | Quiet muted dot on dock/app cards only when degraded or down |
| `media` | `home-assistant`, `plex`, `jellyfin` | Dismissible frosted now-playing pill only while media is playing |
| `wallpapers` | `immich`, `folder` | Extra wallpapers synced into the Settings gallery |
| `bookmarks` | `karakeep`, `linkding` | `!save <url>` quick-save and inline bookmark search |
| `notes` | `karakeep`, `memos` | Shows the Notes drawer button and saves notes directly to your provider |
| `actions` | `home-assistant` | `> <scene>` quick scene triggers in the command bar |
| `ai` | `openai` (OpenAI-compatible) | Secondary `? <query>` answers grounded with app context and SearXNG search |
| `customCommands` | Declarative HTTP | Add custom `!trigger` webhook actions right in `veranda.yaml` |
| `customAmbient` | Declarative HTTP | Show conditional quiet status pills above the clock |

## Architecture Decisions

All architectural, plugin, CRD, and UX decisions are recorded in [docs/decisions/](docs/decisions/README.md) using [MADR](https://adr.github.io/madr/).
