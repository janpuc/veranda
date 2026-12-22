---
status: accepted
date: 2026-12-22
decision-makers:
  - janpuc
---

# Register Veranda as a browser search engine in the extension with local DNR routing

## Context and Problem Statement

Browser extensions like Kagi Search register themselves automatically as the browser's default search engine via `chrome_settings_overrides.search_provider`. Unlike a hosted SaaS search engine with one fixed domain, Veranda is self-hosted, so each user's server URL is configured at runtime inside extension Settings rather than known at manifest build time.

## Decision Drivers

- Register Veranda automatically as a browser search engine (default or selectable, keyword `veranda`) on extension install in Chromium/Dia and Firefox
- Route address-bar searches and autocomplete suggestions to each user's self-hosted `/go` and `/go/suggest` endpoints (including Personal API token authentication when configured)
- Never send user search queries or keystrokes to `getveranda.dev`
- Work immediately in 0 ms for built-in bangs even before a server URL is configured

## Considered Options

- Option 1: Declare `chrome_settings_overrides.search_provider` targeting canonical placeholder URLs on `https://getveranda.dev/go` and `https://getveranda.dev/go/suggest`, and intercept them locally before any network request using Manifest V3 `declarativeNetRequest` rules
- Option 2: Require every user to configure custom search engine URLs manually in browser settings
- Option 3: Require users to edit `manifest.json` and rebuild the extension with their own domain

## Decision Outcome

Chosen option: "Option 1", because `declarativeNetRequest` evaluates redirects inside the browser network stack before any TCP connection opens, combining one-click search engine registration with full self-hosted URL flexibility and zero third-party telemetry.

### Consequences

- Good, because installing the extension registers Veranda in browser Search Engine settings immediately (just like Kagi)
- Good, because saving a Server URL and Personal API token in Settings -> Extension updates dynamic DNR rules (`[1, 2, 3]`) to redirect directly to `<serverUrl>/go` and `<serverUrl>/go/suggest`
- Good, because a static priority-1 `rules.json` blocks `/go/suggest` until a server is configured (also working around Firefox Bug 1921353 where dynamic DNR rules require a static ruleset on restart), and an extension-local `go.html` resolves built-in bangs and default search in 0 ms when no server is configured
- Good, because Chromium uses `https://getveranda.dev/assets/icon-48.png` (generated alongside extension icons) for `favicon_url` while Firefox uses local `icons/icon-48.png` per each browser's MV3 validator
- Good, because Safari (macOS and iOS/iPadOS) does not support `chrome_settings_overrides`, so `extension/manifest.safari.json` omits it, runs `background.scripts` (`persistent: false`) for WebKit reliability, and intercepts a configurable Safari built-in search engine (defaulting to Ecosia, matching Kagi for Safari) via DNR rule ID 4, packaged via `extension/build-safari-app.sh` and a tag-only `macos-15` CI job
- Bad, because adding `chrome_settings_overrides` and `declarativeNetRequest` triggers a browser confirmation prompt on first search ("Keep changes") in Chromium and an opt-in default search prompt in Firefox

## Pros and Cons of the Options

### Option 1: Canonical placeholder search_provider with local DNR routing

- Good, because one prebuilt extension zip works for every self-hosted Veranda instance
- Good, because zero queries ever leave the browser to `getveranda.dev`
- Bad, because browsers show an explicit search-override confirmation prompt on install

### Option 2: Manual browser search engine setup only

- Good, because no `chrome_settings_overrides` or `declarativeNetRequest` permission is required
- Bad, because users must manually copy `/go?q=%s` and `/go/suggest?q=%s` into each browser

### Option 3: Per-user custom manifest build

- Good, because `search_url` points directly at the user's host without DNR
- Bad, because prebuilt GitHub Release extension packages cannot be used
