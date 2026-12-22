---
status: accepted
date: 2026-12-22
decision-makers:
  - janpuc
---

# Use MADR for architectural decisions

## Context and Problem Statement

Veranda evolved quickly from a personal startpage into a general homelab portal with Kubernetes CRDs, browser extensions, opt-in plugins, and strict UX constraints. Without recorded decisions, future contributors and coding agents can accidentally undo deliberate trade-offs (such as reintroducing built-in notes or heavy SPA frameworks).

## Decision Drivers

- Keep architectural rationale versioned alongside code in Git
- Lightweight Markdown format that works in GitHub, editors, and agent workflows
- Clear record of rejected alternatives and constraints

## Considered Options

- MADR (Markdown Any Decision Records) in `docs/decisions/`
- Informal notes in `README.md`
- GitHub Wiki or external docs

## Decision Outcome

Chosen option: "MADR (Markdown Any Decision Records) in `docs/decisions/`", because it provides a standard, minimal Markdown structure right inside the repository.

### Consequences

- Good, because every significant architecture or UX trade-off is documented next to the code and reviewed in Git history
- Good, because coding agents can read `docs/decisions/` via `AGENTS.md` before changing core systems
- Neutral, because new architectural changes require adding or superseding an ADR file
