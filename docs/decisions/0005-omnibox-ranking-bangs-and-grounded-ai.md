---
status: accepted
date: 2026-12-22
decision-makers:
  - janpuc
---

# Omnibox ranking, bang chips, `/go` redirects, and grounded secondary AI

## Context and Problem Statement

The command bar is the primary way users navigate from a new tab or the browser address bar. Earlier prototypes suffered from layout shift when suggestions opened, literal URLs not opening directly, missing visit memory and favicons, bangs like `!y` falling through to SearXNG, overlapping AI/bang popovers, and ungrounded AI answers that hallucinated about local apps and lacked web search.

## Decision Drivers

- Zero layout shift when typing or opening suggestions
- Predictable navigation order: direct URLs and local apps/history first, search engine next, AI strictly secondary
- Instant Kagi/DDG-style bangs in both the command bar and browser address bar (`/go?q=%s`) without blocking public bangs behind OIDC login
- Useful AI answers grounded in the user's discovered apps and live web search snippets

## Considered Options

- Floating upward mutually exclusive popovers (`suggestions`, `ai`, `help`), inline visual bang chips with aliases, local/cached favicons, unauthenticated public `/go` redirects, and SearXNG-grounded AI streaming
- Primary AI-first omnibox with inline expanding page layout
- Pure static link list without visit history or `/go` search endpoint

## Decision Outcome

Chosen option: "Floating upward mutually exclusive popovers (`suggestions`, `ai`, `help`), inline visual bang chips with aliases, local/cached favicons, unauthenticated public `/go` redirects, and SearXNG-grounded AI streaming", because it keeps navigation fast and deterministic while making AI genuinely helpful when explicitly requested.

### Consequences

- Good, because only one command popover can be open at a time and stale AI answers or `?` help cards dismiss automatically on typing, `Esc`, or clicking outside
- Good, because typing or pasting `!y test` or `!gmap coffee` immediately promotes to an inline service chip and `/go?q=!y+test` returns an instant `302` even when an OIDC session expires
- Good, because history suggestions filter out search-result pages and render real favicons (discovered app icon, Chromium MV3 `/_favicon/`, or cached `/api/favicon`)
- Good, because AI queries inject the user's app catalog plus SearXNG JSON search snippets and render clickable source links below the answer
