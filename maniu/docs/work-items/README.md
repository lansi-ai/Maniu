# Open work items (work-items)

English | [中文](README.zh.md)

## Responsibility

Holds unfinished special work items and cross-repository delivery notes, and points to the development ledger; this directory never duplicates task status.

## Scope and exclusions

- Include: server-side or cross-repository tickets awaiting acceptance, pending-verification tickets, and their acceptance criteria.
- Exclude: completed history that belongs in [archive](../archive/README.md); task status lists (owned by [tasks.yaml](../../../docs/tasks.yaml)); project rules and design bodies.
- This directory changes no task status; status, next actions, and open items are authoritative only in [tasks.yaml](../../../docs/tasks.yaml) and the offline board [tasks-html/index.html](../../../docs/tasks-html/index.html).

## Documentation index

| Document | Purpose | Status |
|---|---|---|
| [cloud-resources-server-ticket.md](cloud-resources-server-ticket.md) | Cloud official resource hosting server phase 1 ticket (data model, API, auth, acceptance, rollback) | Pending server-side acceptance; client side implemented, server gap unverified |

## When to read

- Read when advancing the cloud official resource hosting server or joint acceptance.
- For current priority, open decisions, and next actions, read [tasks.yaml](../../../docs/tasks.yaml) directly; open items migrated from `docs/active-context.md` are ledger entries T-473–T-478.

## Maintenance rules

- After a ticket completes and passes acceptance, update its status note, move it into [archive](../archive/README.md), and update this README and the archive index together.
- Do not repeat task status here; add tasks through `docs/tasks.yaml` per project rules and regenerate the board.
