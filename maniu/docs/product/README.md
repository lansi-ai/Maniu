# Product documentation (product)

English | [中文](README.zh.md)

## Responsibility

Holds confirmed product definition, business flows, user scenario baselines, and product-level change rules, answering what the product is, how users use it, and which rules are confirmed.

## Scope and exclusions

- Include: confirmed product positioning and core concepts, confirmed flows and scenarios, approved product-level rules.
- Exclude: unapproved or not-started plans (see [roadmap](../roadmap/README.md)); hard project red lines and gates (owned by [PROJECT-RULES.md](../../../docs/PROJECT-RULES.md)); task status (owned by [tasks.yaml](../../../docs/tasks.yaml)); module implementation detail (see [modules](../modules/README.md)).

## Documentation index

| Document | Purpose | Authority / status |
|---|---|---|
| [lifecycle-scenarios.md](lifecycle-scenarios.md) | Full lifecycle user flows, state machine, and scenario categories | Formal document; historical coverage audit at [archive/audits/requirement-and-prototype-coverage.md](../archive/audits/requirement-and-prototype-coverage.md) |
| [requirement-change-triage.md](requirement-change-triage.md) | S/M/L change triage and S-level patch rules for confirmed requirements | Formal document; derived from archived evolution report Phase 1 (T-304, T-305 done) |
| [prd-and-design.md](../../../docs/prd-and-design.md) | Product and design document (PRD) | Kept in place; protected references not released; Chinese body at `docs/prd-and-design.zh.md` |

## When to read

- Read the PRD to confirm product positioning, the five-state flow, core concepts, data plane, and tool surface constraints.
- Read `lifecycle-scenarios.md` to check user scenarios and the requirement / prototype / task / acceptance / iteration main flows.
- Read `requirement-change-triage.md` when handling S/M/L changes to a `confirmed` requirement.
- Unapproved evolution plans are for reference only and never a basis for current implementation; see [roadmap](../roadmap/README.md).

## Maintenance rules

- When product rules change, update the PRD and [PROJECT-RULES.md](../../../docs/PROJECT-RULES.md) together; changing only one is drift.
- Adding, moving, or archiving a product document requires updating this README and the [global documentation map](../README.md) in the same change.
