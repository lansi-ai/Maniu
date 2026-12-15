# Agent Note: Upgrade the DeepSeek Harness engine independently of Maniu

Status: proposed

English | [中文](2026-12-15-maniu-engine-upgrades.zh.md)

## Problem

Maniu ships its own desktop and client. Merging upstream into the trimmed source tree repeatedly brings back decisions about files Maniu removed. The [upstream check](../../../../maniu/scripts/upstream-sync-check.ps1) compares paths against a list. It cannot detect a changed remote operation when the caller and provider live in different files.

[Model catalog queries](../../../../packages/maniu/client/src/engine/models.ts) now use a named Maniu operation. The current and candidate engines use different host routes. Both require verification even after a clean text merge.

## Proposal

Maniu owns the workbench, desktop, role policy and `.spec` rules. A Maniu adapter translates product operations, events and errors to and from DeepSeek Harness (DSH). Host plugins retain access to Cordis through explicit integration modules. The [host process](../../../../packages/maniu/desktop/src/host-entry.ts) continues to launch a DSH profile. Product screens receive named operations and cannot forward arbitrary remote paths.

Build each candidate from a clean upstream revision with the [Maniu profile](../../../../packages/maniu/desktop/src/profile.ts) and a reviewed patch list. Select packages during packaging. Record the exact upstream commit, dependency lock, profile and patch digests, and runtime artifact digest for each tested build. Keep the shipped build pinned until a person approves a replacement.

## First migration

1. Inventory the actual imports, profile entries, remote calls and local extensions. Record the deployed fork revision separately from its upstream ancestor so a rebuild includes Maniu's changes.
2. Introduce one model catalog operation on the current engine. Migrate the main window, settings, prototype studio and resource extraction. Test the desktop allowlist, returned models, an empty catalog and a provider error. Select the remote name by engine revision. Retrying a different route on any failure could hide a permissions error.
3. Replace the engine, account provider and catalog route on the candidate branch. Check [talent scope lookup](../../../../packages/maniu/kernel/src/talents/service.ts) in a fresh store. Resuming sessions with retired role IDs is outside this migration.

## Alternatives considered

Whole-tree merges retain the existing build but repeatedly require decisions about removed components. Switching directly to published packages would simplify builds once they can support the required preset extensions. A small, reproducible patch list keeps those extensions reviewable in the meantime.

## Acceptance criteria

- Both branches pass the same client checks. Each branch supports one host version. Denied operations stay denied and checks reject screens calling the DSH catalog directly.
- Create a session in an empty store, select a model and read the session after restart. Verify streaming, cancellation, approvals, role permissions, `.spec` writes and prototype editing.
- A scheduled check reports a newly validated candidate, a new blocking failure or a stale check. Repeated identical results stay quiet. A fetch failure records an unknown upstream state. Candidate failure leaves the active engine unchanged.
- After acceptance retain the old release branch and keep only the new implementation on the main branch. Leave earlier sessions in their original directory without migrating or deleting them. Check both source and distribution against the [pruning policy](../../../../maniu/scripts/engine-footprint.mjs).

## Risks

An adapter cannot guarantee compatibility with changed storage or plugin lifecycles. Give every trial its own home, desktop data directory and disposable workspace. Keep real credentials and production writes out of the trial. A failed patch or a failure to recover a newly created session after restart blocks promotion even when the client compiles.
