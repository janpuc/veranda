---
status: accepted
date: 2026-12-22
decision-makers:
  - janpuc
---

# `VerandaEntry` CRD, secret-backed fields, `category` grouping, and route deduplication

## Context and Problem Statement

Auto-discovering `HTTPRoute`, `Ingress`, and `Service` resources covers in-cluster apps, but homelabbers also want external sites (routers, NAS boxes, SaaS tools) in the same GitOps workflow. Many users publish their cluster repositories publicly and cannot commit private internal names or URLs in plaintext. Additionally, split-horizon gateways (`envoy-external` and `envoy-internal`) produce duplicate routes for the same app, and grouping strictly by namespace fails when users place many apps in one namespace.

## Decision Drivers

- GitOps-native way to declare external sites alongside cluster-discovered apps
- Never force plaintext internal hostnames or service names into public Git repos
- Support Docker and static setups with the same schema in `veranda.yaml`
- Cleanly deduplicate split-horizon routes and group apps by logical category

## Considered Options

- Dedicated `VerandaEntry` CRD (`getveranda.dev/v1alpha1`) with `secretRef` and `*From.secretKeyRef`, optional `syncCrd` generation, `category` field, and canonical-URL deduplication
- Annotations on dummy `Service` or `ConfigMap` objects for external sites
- Storing all external entries only inside the SQLite database through the UI

## Decision Outcome

Chosen option: "Dedicated `VerandaEntry` CRD (`getveranda.dev/v1alpha1`) with `secretRef` and `*From.secretKeyRef`, optional `syncCrd` generation, `category` field, and canonical-URL deduplication", because it gives Kubernetes users a typed, GitOps-friendly resource while Docker users use matching `discovery.static` entries in `veranda.yaml`.

### Consequences

- Good, because sensitive `name`, `url`, `description`, `icon`, and `bang` values can live in Kubernetes Secrets or `${ENV_VAR}` placeholders
- Good, because `envoy-external` and `envoy-internal` routes pointing to the same canonical URL merge into a single app entry
- Good, because `category` defaults to title-cased namespace when omitted but can be overridden in CRDs, annotations, Docker labels, or UI settings
- Neutral, because enabling secret-backed CRD fields requires granting `get` on Secrets to the Veranda service account
