---
status: accepted
date: 2026-12-22
decision-makers:
  - janpuc
---

# Publish OCI Helm chart with bundled CRD and deploy static website/docs

## Context and Problem Statement

Users installing Veranda on Kubernetes previously had to apply raw YAML manifests and install the `VerandaEntry` CRD manually. At the same time, Veranda lacked a minimalist landing page and structured documentation site outside the repository README.

## Decision Drivers

- Bundle `VerandaEntry` CRD installation directly inside the Kubernetes package so `helm install` and Flux `HelmRelease` work out of the box
- Keep RBAC least-privilege by gating optional ClusterRole rules (`readSecrets` and `manageVerandaEntries`) behind opt-in values
- Follow hardened container and homelab standards (non-root `1000:1000`, `readOnlyRootFilesystem: true`, `GOMEMLIMIT`, `Recreate` strategy for RWO SQLite PVC, optional Gateway API `HTTPRoute` and `ServiceMonitor`)
- Keep the showcase website and docs site minimalist, zero-framework, fast to build, and portable across GitHub Pages and Cloudflare Pages/Workers

## Considered Options

- Option 1: Native OCI Helm chart in `charts/veranda/` published to `oci://ghcr.io/janpuc/charts/veranda`, paired with a zero-dependency static HTML/CSS/JS showcase and docs site in `site/` deployed via GitHub Pages
- Option 2: Separate Helm chart repository and a Node-heavy documentation generator (Docusaurus or Astro)
- Option 3: Keep raw YAML manifests only and rely solely on `README.md`

## Decision Outcome

Chosen option: "Option 1", because keeping the Helm chart and static site inside the main repository keeps CRD schemas, config examples, screenshots, and releases synchronized in one CI pipeline without adding framework bloat.

### Consequences

- Good, because `charts/veranda/crds/verandaentry.yaml` installs the `VerandaEntry` CRD automatically on `helm install` and updates cleanly with Flux `crds: CreateReplace`
- Good, because `.github/workflows/ci.yml` lints, renders, and pushes the OCI chart to `ghcr.io/janpuc/charts` on every `v*` tag alongside container images and extension archives
- Good, because `site/build.mjs` reuses `docs/images/*.webp` and `web/public/icons/veranda.svg` directly with zero binary duplication and zero npm dependencies
- Good, because relative asset links let `site/dist` run unchanged on GitHub Pages (`janpuc.github.io/veranda`), a custom domain (`getveranda.dev`), or Cloudflare Pages/Workers
- Bad, because `charts/veranda/crds/verandaentry.yaml` must stay in sync with `deploy/crd-verandaentry.yaml` whenever the CRD schema evolves

## Pros and Cons of the Options

### Option 1: In-repo OCI Helm chart and zero-framework static site

- Good, because single-repo releases tag app image, extension zips, and Helm chart version together
- Good, because zero-dependency site builds run in milliseconds in GitHub Actions
- Bad, because docs pages are authored in plain HTML instead of Markdown with a theme plugin

### Option 2: Separate chart repo and SPA docs framework

- Good, because built-in full-text search and versioning widgets come out of the box
- Bad, because extra Node dependency trees, lockfiles, and cross-repo release automation add maintenance overhead for a lean tool

### Option 3: Raw YAML manifests and README only

- Good, because zero extra packaging or site files to maintain
- Bad, because users cannot consume Veranda cleanly via Flux `HelmRelease` or browse focused setup guides
