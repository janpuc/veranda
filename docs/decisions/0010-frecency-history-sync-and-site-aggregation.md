---
status: accepted
date: 2026-12-23
decision-makers:
  - janpuc
---

# Frecency site aggregation and sanitized cross-device history sync

## Context and Problem Statement

Previously, Veranda only remembered links clicked directly inside its own UI, and browser history in the extension was queried lazily after a 150 ms debounce sorted only by last visit time. As a result, typing a domain prefix like `git` or `you` often missed heavily visited websites, and phone PWAs or Safari had almost no remembered websites at all.

## Decision Drivers

- Instant 0 ms omnibox recall for frequently visited domains and bookmarks (including `www.`-stripped host prefix matching)
- Share remembered websites from the desktop browser extension to the phone PWA, Safari, and other devices via Veranda's own SQLite store
- Preserve privacy by stripping query strings, hash fragments, search pages, auth/OAuth callbacks, and localhost URLs before syncing
- Keep SQLite storage and `/api/state.json` compact within the 25 MB memory budget

## Considered Options

- Option 1: Aggregate browser history (90 days, up to 2,500 items) and bookmarks into the top 250 sanitized frecency sites (domain roots plus frequent subpages and cluster apps), cache locally for 0 ms matching, and sync idempotently via `POST /api/history/sync` plus debounced `history.onVisited` updates
- Option 2: Query `chrome.history.search` only on demand with no server sync
- Option 3: Sync raw full browser history URLs verbatim to the server

## Decision Outcome

Chosen option: "Option 1", because aggregating clean domain roots and frequent subpages delivers browser-grade instant autocomplete across every device while preventing sensitive tokens or query parameters from ever leaving the browser.

### Consequences

- Good, because typing `gi`, `you`, or `red` matches `github.com`, `youtube.com`, or `reddit.com` at rank 1 in 0 ms with zero debounce flash
- Good, because `POST /api/history/sync` uses idempotent `MAX(visit_count)` and `MAX(last_visited_at)` upserts in a single SQLite transaction, keeping up to 600 rows (400 most recent plus 200 most visited)
- Good, because `DELETE /api/history` and a Settings toggle let users pause sync or clear remembered websites at any time
- Good, because `/go/suggest` also surfaces remembered site hosts when authenticated
- Bad, because cross-device site population relies on at least one desktop Chromium or Firefox extension having optional history permission enabled

## Pros and Cons of the Options

### Option 1: Sanitized frecency aggregation and batch sync

- Good, because phone PWAs and Safari gain the same remembered websites as desktop
- Good, because stripping query parameters and auth paths eliminates credential leakage
- Bad, because deep URLs that rely on query parameters (such as specific document IDs) are not synced unless opened directly through Veranda

### Option 2: Local-only lazy browser history queries

- Good, because zero history data leaves the browser
- Bad, because phone PWAs and Safari remain empty and desktop typing suffers debounce lag

### Option 3: Verbatim full browser history sync

- Good, because every exact visited URL is preserved
- Bad, because OAuth tokens, search queries, and noisy one-off pages bloat SQLite and risk exposing secrets
