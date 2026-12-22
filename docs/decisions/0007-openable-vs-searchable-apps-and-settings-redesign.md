---
status: accepted
date: 2026-12-22
decision-makers:
  - janpuc
---

# Distinguish open-only apps from searchable apps and redesign Settings

## Context and Problem Statement

Treating every app bang the same as a search engine bang caused open-only services (such as OpenSpoolman or Home Assistant) to snap into an inline search chip and display fake query previews like `OpenSpoolman: test` before silently discarding the query. In addition, the initial Settings sheet stacked raw checkboxes and sliders in one long column.

## Decision Drivers

- Make open-only apps behave strictly as instant launchers while allowing apps with a search endpoint to support inline queries
- Never silently drop a user's search query on an open-only app bang
- Keep Settings calm, scannable, and consistent with the frosted glass design language on both desktop and mobile

## Considered Options

- Separate open-only bangs from searchable bangs (`searchUrl` / `{query}` template) and redesign Settings as a two-column frosted glass panel with section navigation and custom pill toggles
- Keep uniform bang chips for every app regardless of whether it supports search
- Disable bangs on discovered apps altogether

## Decision Outcome

Chosen option: "Separate open-only bangs from searchable bangs (`searchUrl` / `{query}` template) and redesign Settings as a two-column frosted glass panel with section navigation and custom pill toggles", because it makes bang behavior truthful and predictable while giving Settings clear visual hierarchy.

### Consequences

- Good, because typing `!o` for an open-only app shows `Open` and launches immediately, while searchable bangs (`!y`, `!g`, `!gh`, or apps configured with `getveranda.dev/search-url` or `VerandaEntry.spec.searchUrl`) show `Search` and promote into a `Search <Name>` chip
- Good, because typing `!o query` on an open-only app never drops the query in either the omnibox or `/go`
- Good, because Settings organizes Wallpaper, Clock, Dock, Bangs, and Extension or Sync into frosted cards with animated pill switches and depth badges
