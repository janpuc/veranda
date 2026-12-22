---
status: accepted
date: 2026-12-22
decision-makers:
  - janpuc
---

# Declarative opt-in plugin architecture and `getveranda.dev` namespace

## Context and Problem Statement

Veranda needs to work cleanly for any homelabber, not only one personal setup. Hardcoding personal services (like Karakeep, Gatus, or a personal domain) adds bloat, confuses users who run different stacks, and leaks unused UI controls such as a built-in scratchpad.

## Decision Drivers

- Keep the binary small and idle memory low by only running configured plugins
- Support common homelab services without overbuilding a runtime WASM or scripting engine
- Avoid built-in feature duplication (for example no built-in notes store)
- Use a neutral project domain (`getveranda.dev`) with zero personal domain fallbacks

## Considered Options

- Single `veranda.yaml` with curated Go adapters loaded strictly on config presence, plus declarative HTTP `customCommands` and `customAmbient` rules
- Runtime plugin system (WASM, Lua, or external plugin processes)
- Hardcoded built-in integrations toggled via environment variables

## Decision Outcome

Chosen option: "Single `veranda.yaml` with curated Go adapters loaded strictly on config presence, plus declarative HTTP `customCommands` and `customAmbient` rules", because it stays lightweight, easy to audit, and extensible without runtime plugin complexity.

### Consequences

- Good, because unconfigured plugins start zero goroutines and render zero UI clutter (the Notes button only appears when `plugins.notes` is configured for Karakeep or Memos)
- Good, because users can add custom webhooks or status pills declaratively in `veranda.yaml` with `${ENV_VAR}` secret expansion
- Good, because all annotations, CRDs, and extension IDs use `getveranda.dev` consistently
- Bad, because adding a brand-new complex provider with custom pagination or OAuth requires a small Go adapter in `internal/plugins/`
