# Business module design (modules)

English | [中文](README.zh.md)

## Responsibility

Holds detailed designs of business modules, answering what a module owns, how its data and interfaces are defined, and how it connects to other modules.

## Scope and exclusions

- Include: current designs and implemented interface, data, cache, and security contracts for prototype, design-system library, cloud resource hosting, and related modules.
- Exclude: project rules and gates (owned by [PROJECT-RULES.md](../../../docs/PROJECT-RULES.md)); cross-module technical foundations (see [architecture](../architecture/README.md)); unapproved evolution plans (see [roadmap](../roadmap/README.md)); open server-side tickets (see [work-items](../work-items/README.md)).

## Documentation index

| Document | Purpose | Authority / status |
|---|---|---|
| [prototype-module-design.md](prototype-module-design.md) | Prototype module design, separating current mechanics from the prototype engine 2.0 evolution architecture | Formal document |
| [design-system-library-design.md](design-system-library-design.md) | Design-system library module design | Formal document |
| [cloud-resource-hosting-design.md](cloud-resource-hosting-design.md) | Official cloud resource hosting data model, security, API, and cache contracts | Formal document; server-side status is tracked in [work-items/cloud-resources-server-ticket.md](../work-items/cloud-resources-server-ticket.md) |

## When to read

- Read `prototype-module-design.md` and `design-system-library-design.md` before changing prototype generation, staging, versioning, or preview behavior.
- Read `cloud-resource-hosting-design.md` and the server ticket before changing cloud resources, libraries, or template sync.

## Maintenance rules

- Mark current design and 2.0 evolution separately; never mix implemented, pending, and unverified statements.
- Define each contract in one owning document and link from others instead of duplicating prose.
- Adding, moving, or archiving a module document requires updating this README and the [global documentation map](../README.md) in the same change.
