---
status: accepted
date: 2026-12-22
decision-makers:
  - janpuc
---

# Flexible profiles, schedules, and structured dock schema

## Context and Problem Statement

Hardcoding two modes (`Chill` and `Work`) breaks down when a user wants only one profile or wants many profiles (personal, work, media, gaming, on-call, and more). Users also need deterministic dock ordering, per-profile visibility, and quick access to recently opened apps that are not pinned.

## Decision Drivers

- UI must look clean with 1, 2, 3, or 10+ profiles
- Allow time-based default profiles (for example weekdays 08:30 to 17:30) and per-browser default profile selection in the extension
- Keep the bottom dock compact, uniformly sized, and predictable with optional recent apps after a macOS-style divider
- Keep the All Apps drawer uncluttered by default while still allowing quick overrides

## Considered Options

- Configurable `profiles` list in `veranda.yaml` with schedule rules, per-profile app rules (`hidden`, `dock`, `search`, `weight`), adaptive switcher UI, and uniform dock with `|` recent apps
- Fixed two-mode `chill`/`work` toggle
- Separate Veranda deployments per profile

## Decision Outcome

Chosen option: "Configurable `profiles` list in `veranda.yaml` with schedule rules, per-profile app rules (`hidden`, `dock`, `search`, `weight`), adaptive switcher UI, and uniform dock with `|` recent apps", because it scales cleanly from a single zero-chrome profile to 10+ profiles without complicating everyday use.

### Consequences

- Good, because the profile switcher hides itself when only 1 profile exists, shows a segmented pill for 2 to 3, and switches to a frosted dropdown for 4+
- Good, because every dock tile has identical fixed dimensions (`74x64px` on desktop) and recent non-pinned apps appear cleanly after a vertical `|` separator
- Good, because the All Apps drawer hides edit controls behind an explicit **Edit** toggle so full app names and `!bang` tags stay readable
- Good, because work and personal laptops can each pin their own default profile in extension settings without fighting over synced server preferences
