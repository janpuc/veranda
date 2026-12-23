# Architectural Decision Records

This directory stores architectural decisions for Veranda using [MADR](https://adr.github.io/madr/) (Markdown Any Decision Records).

## Index

- [ADR-0000](0000-use-madr-for-architectural-decisions.md): Use MADR for architectural decisions
- [ADR-0001](0001-zero-ms-offline-first-dual-delivery.md): Zero-millisecond offline-first dual delivery (PWA and Manifest V3 extension)
- [ADR-0002](0002-declarative-opt-in-plugin-architecture.md): Declarative opt-in plugin architecture and `getveranda.dev` namespace
- [ADR-0003](0003-verandaentry-crd-and-secret-backed-discovery.md): `VerandaEntry` CRD, secret-backed fields, `category` grouping, and route deduplication
- [ADR-0004](0004-flexible-profiles-and-dock-schema.md): Flexible profiles, schedules, and structured dock schema
- [ADR-0005](0005-omnibox-ranking-bangs-and-grounded-ai.md): Omnibox ranking, bang chips, `/go` redirects, and grounded secondary AI
- [ADR-0006](0006-image-anchored-depth-clock-and-locked-viewport.md): Image-anchored depth clock and locked full-viewport canvas
- [ADR-0007](0007-openable-vs-searchable-apps-and-settings-redesign.md): Distinguish open-only apps from searchable apps and redesign Settings
- [ADR-0008](0008-oci-helm-chart-and-static-docs-site.md): Publish OCI Helm chart with bundled CRD and deploy static website/docs
- [ADR-0009](0009-extension-search-engine-override.md): Register Veranda as a browser search engine in the extension with local DNR routing
- [ADR-0010](0010-frecency-history-sync-and-site-aggregation.md): Frecency site aggregation and sanitized cross-device history sync

## Adding a New Decision

1. Copy [adr-template.md](adr-template.md) to `NNNN-short-kebab-title.md`.
2. Fill in the YAML frontmatter (`status`, `date`, `decision-makers`) and the decision sections.
3. Add a link to the index above.
4. Keep prose direct and scannable with no em dashes, en dashes, semicolons, or ellipses.
