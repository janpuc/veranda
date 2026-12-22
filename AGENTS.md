# Veranda Agent Instructions

## Architectural Decision Records (MADR)

- Record every significant architectural, schema, plugin, or UX decision in `docs/decisions/` using [MADR](https://adr.github.io/madr/) format (`docs/decisions/adr-template.md`).
- Read existing ADRs in `docs/decisions/` before changing core architecture, discovery, plugins, or UI constraints.
- When reversing or changing an earlier decision, add a new numbered ADR and mark the previous ADR's frontmatter `status: superseded by ADR-NNNN`.
- Update `docs/decisions/README.md` whenever an ADR is added or superseded.

## Writing & Style Rules

- No em dashes, en dashes, semicolons, or ellipses in prose, docs, ADRs, UI copy, or commit messages.
- Keep responses and docs concise and scannable.
- Never hardcode personal domains or personal service names in code, defaults, or examples. Use `getveranda.dev` for project annotations, CRDs, and extension IDs.

## Build & Verification

- Frontend and extension: `(cd web && npx tsc --noEmit && npm run build) && rm -rf internal/webassets/dist && cp -R web/dist internal/webassets/dist && node extension/build.mjs`
- Go tests (no CGO): `CGO_ENABLED=0 go test -count=1 ./...`
- Keep plugins strictly opt-in (loaded only when present in `veranda.yaml`) and keep runtime memory under 25 MB.
