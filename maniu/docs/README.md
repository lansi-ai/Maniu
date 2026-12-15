# Maniu documentation map

English | [中文](README.zh.md)

This file is the global navigation entry for Maniu-owned documentation. It only routes readers and explains scope; it does not copy project rules, design bodies, task status, or API contracts. Project rules and red lines are authoritative only in [PROJECT-RULES.md](../../docs/PROJECT-RULES.md) (Chinese authoritative body at `docs/PROJECT-RULES.zh.md`); task status and next actions are authoritative only in [tasks.yaml](../../docs/tasks.yaml).

## Reading order

1. Project rules: [PROJECT-RULES.md](../../docs/PROJECT-RULES.md) (red lines, directory conventions, gate tiers) and the root [AGENTS.md](../../AGENTS.md).
2. Documentation map: this file.
3. Category index for the task: the one README in the category table below that matches the task.
4. Task-relevant documents only: read only what the current task needs; never default to all formal documents, all module designs, or the archive, and open archived documents only for traceability.

## Categories

| Directory | Responsibility | Entry |
|---|---|---|
| Product | Product definition, confirmed flows and scenarios | [product/README.md](product/README.md) |
| Architecture | Maniu technical architecture, boundaries, mechanisms | [architecture/README.md](architecture/README.md) |
| Modules | Detailed business module designs | [modules/README.md](modules/README.md) |
| AI roles | Role duties, collaboration, prompt entry points | [ai/README.md](ai/README.md) |
| Roadmap | Future plans not approved or not started; not a basis for current implementation | [roadmap/README.md](roadmap/README.md) |
| Work items | Open special work items and ledger entry; does not duplicate task status | [work-items/README.md](work-items/README.md) |
| Archive | Historical snapshots and traceability only; not in the default reading path | [archive/README.md](archive/README.md) |

## Core entries kept in place

| Document | Purpose | Status |
|---|---|---|
| [PROJECT-RULES.md](../../docs/PROJECT-RULES.md) | Project rules (Chinese authoritative body at `docs/PROJECT-RULES.zh.md`) | English mirror / compatibility entry; original in [archive/engineering/PROJECT-RULES.en-original.md](archive/engineering/PROJECT-RULES.en-original.md) |
| [desktop-release.md](../../docs/desktop-release.md) | Desktop release facts (Chinese authoritative body at `docs/desktop-release.zh.md`) | English mirror; Chinese body is authoritative |
| `docs/web-styling.md` | Web UI style reference and the Maniu client exception clause | Shared engineering reference |
| [RUN.md](../RUN.md) | Startup and verification manual | Core runtime entry |
| [UPSTREAM-BASELINE.md](../UPSTREAM-BASELINE.md) | Upstream baseline, contact surface, anti-drift constraints | Core entry |
| [PITFALLS.md](../PITFALLS.md) | Troubleshooting notebook with stable historical numbering | Core entry |
| [tasks.yaml](../../docs/tasks.yaml) | Development ledger (progress, next actions, open items) | Single source of truth |
| [tasks-html/index.html](../../docs/tasks-html/index.html) | Offline task board generated from the ledger | Generated; never hand-edit |

## Kept in place for now (protected references not released)

| Document | Planned target | Blocker |
|---|---|---|
| [prd-and-design.md](../../docs/prd-and-design.md) | `maniu/docs/product/product-definition.md` | `.spec/project.yaml`, root `AGENTS.md`, and test fixtures reference the old path; kept in place by the 2026-12-15 decision |
| `docs/active-context.md` | `maniu/docs/archive/active-context.md` | Root `AGENTS.md` references the old path; valid decisions and open items were extracted, and the original stays in place for now |

## Upstream and shared engineering references (in place, not governed by Maniu)

- Architecture and mechanisms: `docs/architecture.md`, `docs/capability-seams.md`, `docs/cordis-primer.md`, `docs/agent-lifecycle.md`, `docs/api-gateway.md`, `docs/tool-execution-pipeline.md`, `docs/event-producer-consumer.md`, `docs/glossary.md`
- Engineering and testing: `docs/development.md`, `docs/testing.md`, `docs/AGENTS.md`
- Session and persistence: `docs/session-format-status.md`, `docs/persistence-catalog.md`
- UI style: `docs/ui-radius.md`, `docs/defensive-patterns/README.md`, `docs/defensive-patterns/client-components.md`, `docs/defensive-patterns/conversation-and-session.md`, `docs/defensive-patterns/general.md`, `docs/defensive-patterns/package-surface.md`, `docs/defensive-patterns/remote-and-api.md`
- Postmortems: `docs/postmortem/README.md`, `docs/postmortem/0001-acp-default-export-drops-inject.md`, `docs/postmortem/0002-js-expression-disabled-filesystem-tools.md`, `docs/postmortem/0003-web-agent-gui-feedback-loop.md`, `docs/postmortem/0004-landlock-partial-notice-misclassified-child-failures.md`

## Maintenance rules

- Adding, moving, merging, or archiving a document requires updating the matching category README and this map in the same change; archive changes also update [archive/README.md](archive/README.md).
- This file and category READMEs only navigate; they never create a new source of truth.
- Upstream and shared engineering references stay in place; their bodies and bilingual pairing are not rewritten.
- The `README.md` / `README.zh.md` / `README.i18n.yaml` trio in this directory and every category directory is required by the repository bilingual gate: `README_ARTIFACT` in `scripts/translation-pairing.ts` matches `readme.md`, `readme.zh.md`, and `readme.i18n.yaml` under any directory, and an in-scope document must ship both languages plus its consistency record, so a missing member fails the gate. The gate and its manifest may not be changed to reduce document count, so the bilingual structure stays: the Chinese `README.zh.md` is the authoritative navigation entry and the English `README.md` is its synchronized mirror; re-record after edits with `pnpm exec tsx scripts/verify-translation-pairing.ts --write <english anchor path>`.
