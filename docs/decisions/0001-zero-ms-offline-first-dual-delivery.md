---
status: accepted
date: 2026-12-22
decision-makers:
  - janpuc
---

# Zero-millisecond offline-first dual delivery (PWA and Manifest V3 extension)

## Context and Problem Statement

A new-tab startpage is opened dozens of times per day on desktop and mobile. Any network round-trip, TLS handshake, auth redirect, or framework hydration delay makes opening a tab feel sluggish, especially on flaky mobile connections or airplane mode.

## Decision Drivers

- Instant 0 ms render on desktop (`Cmd+T`) and iOS/Android standalone PWA
- Works completely offline with cached apps, bangs, fonts, and wallpapers
- Single lightweight Go backend staying under 25 MB RAM on Kubernetes
- One frontend codebase serving both web/PWA and browser extensions

## Considered Options

- Vanilla TypeScript and CSS bundle delivered both via Service Worker PWA and a thin Manifest V3 extension, backed by a single Go binary with embedded SQLite
- Heavy SPA framework (React/Next.js) with server-side rendering
- Extension-only architecture with no web/PWA deployment

## Decision Outcome

Chosen option: "Vanilla TypeScript and CSS bundle delivered both via Service Worker PWA and a thin Manifest V3 extension, backed by a single Go binary with embedded SQLite", because it eliminates hydration overhead and guarantees 0 ms new-tab opens while keeping mobile Safari/Chrome first-class.

### Consequences

- Good, because the compiled frontend stays tiny (under 25 KB gzipped JS/CSS) with locally bundled fonts and zero network wait on open
- Good, because the Service Worker uses `Cache-First` for the shell, scenes, and icons (never caching fallback monograms) and `Stale-While-Revalidate` for `/api/state.json`
- Good, because the Chromium/Dia and Firefox Manifest V3 extension bundles the exact same static output and syncs in the background using Personal API tokens
- Bad, because DOM updates are written manually in TypeScript rather than using reactive framework abstractions
