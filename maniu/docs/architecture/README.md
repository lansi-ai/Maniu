# Architecture documentation (architecture)

English | [中文](README.zh.md)

## Responsibility

Holds Maniu-owned technical architecture, system boundaries, and mechanism designs, answering how Maniu extends the host, constrains the tool surface and data plane, and which long-lived mechanisms exist.

## Scope and exclusions

- Include: Maniu-owned mechanism designs and boundaries, clearly separating implemented current behavior from later evolution.
- Exclude: hard project red lines and gates (owned by [PROJECT-RULES.md](../../../docs/PROJECT-RULES.md)); detailed design of a single business module (see [modules](../modules/README.md)); product positioning and flows (see [product](../product/README.md)); upstream architecture (see `docs/architecture.md`, kept in place).

## Documentation index

| Document | Purpose | Authority / status |
|---|---|---|
| [prompt-and-large-doc-design.md](prompt-and-large-doc-design.md) | Prompt normalization and large-document read/write design (externalized standards, read circuit breaker, localized edits, shrink guard) | Formal document; separates current implementation from later evolution |
| `docs/architecture.md` | Upstream DeepSeek Harness architecture map | Upstream reference kept in place |

## When to read

- Read `prompt-and-large-doc-design.md` before changing prompt assembly, standard document materialization, or large-document read/write tools.
- Read `docs/architecture.md` and [UPSTREAM-BASELINE.md](../../UPSTREAM-BASELINE.md) before changing upstream packages under `packages/`.

## Maintenance rules

- Update the matching document when a mechanism changes, and state the boundary between implemented behavior and later evolution; never present unimplemented plans as current facts.
- Adding, moving, or archiving an architecture document requires updating this README and the [global documentation map](../README.md) in the same change.
