# Maniu project rules (PROJECT-RULES)

English | [中文](PROJECT-RULES.zh.md)

> English mirror kept at the original path as a compatibility entry; it is not authoritative. The sole authoritative body is `docs/PROJECT-RULES.zh.md`; where the two differ, the Chinese text governs. The pre-change English original is archived at `maniu/docs/archive/engineering/PROJECT-RULES.en-original.md`.

> This compatibility mirror records project-specific constraints and where they land. The generic discipline (red lines, task grading, commit discipline) is defined by the `task-flow` skill from dev-flow; this document records only project-specific constraints and where they land.

## 0. Project snapshot (read before starting)

- **Product**: Maniu, a specification-driven development workbench for Windows and macOS desktop, packaging the `.spec` specification library, task state machine, and agent tool-surface control as a DeepSeek Harness plugin layer.
- **Stack**: TypeScript (ESM) · Node ≥24.9 · pnpm workspaces · Cordis · React 19 · XState v5 · Zustand v5 · TanStack Query v5
- **Baseline** — [Pinned DSH package and revision](../packages/maniu/desktop/src/engine.ts).
- **Current main line**: desktop client and Maniu plugin layer on `lcoder/main`; the current engine baseline and open work are tracked in [UPSTREAM-BASELINE.md](../maniu/UPSTREAM-BASELINE.md) and `docs/tasks.yaml`
- **Naming** — `@maniu/kernel`, `@maniu/client` and `@maniu/desktop` on `lcoder/main`.
- **Architecture**: [UPSTREAM-BASELINE.md](../maniu/UPSTREAM-BASELINE.md) (upstream relationship and contact surface), `docs/architecture.md` (upstream architecture)

## 1. Hard red lines (project-specific · never violate)

- 🚫 Do not modify any upstream file. When a modification is genuinely required, first add the file to [contact-surface.txt](../maniu/contact-surface.txt) and record what and why in [UPSTREAM-BASELINE.md](../maniu/UPSTREAM-BASELINE.md) §3.
- 🚫 The task and specification YAML under `.spec` is the single source of truth for **Maniu product data**; the UI only reads it, and state-machine decisions never live in the UI. It is not this repository's development task ledger. The kernel is the only writer: a model may file a `drafting` task through `task_draft`, may create a `draft` specification entry through `spec_draft`, may write `.spec/project.yaml` through `project_draft`, and may record a `draft` proposal through `proposal_draft` or a `draft` requirement-change proposal through `requirement_propose`; it may not advance task state, sign a contract, approve or reject a proposal, write the flow configuration, or edit a specification entry that already exists.
- 🚫 The target platforms are Windows and macOS desktop; handle paths per platform — Windows drive letters, backslashes, and case-insensitive comparison, macOS POSIX separators and default case-insensitive volumes canonicalized through the native real path before comparison.
- 🚫 `contract_sign`, `task_bind`, `task_contract`, `task_assign`, `task_split_ready`, `proposal_approve`, `proposal_reject` and `flow_save` are never registered as model tools: they sign a contract, claim a task for a session, advance a signed task from `drafting` to `contracted`, assign a job role to a task, advance a split task with a role straight to `contracted` using the requirement document as its contract basis, accept a proposal (applying its `requirement_change` payload into the requirement body), reject a proposal, and write the project flow configuration. Only a human may invoke them. **Signing may also be delegated to AI under three compensating gates, decided by the user on 2026-11-06**: `sign: auto` in `.spec/automation.yaml`, an empty `Task.scope.irreversible`, and non-empty review evidence for that contract (`review*.log`). All three must hold; an agent signature records `by: agent`, its `actor` preset, and the authorizing policy path, hash, and time. A task with any irreversible item is always signed by a human — P3 rejects every agent signature whose gates do not hold, and invalidates a signature whose hash no longer covers the contract body.
- 🚫 `.spec/automation.yaml` never carries external irreversible actions. `push`, deployment, registry edits, and external-environment changes are always human; the schema rejects such keys instead of ignoring them.
- 🚫 Git goes as far as a local commit. `git_commit` stages only the paths it is given and never amends or skips hooks; **there is no push tool and no `git push` in `cmd_run`'s registered surface** — publishing stays a human action, as does `git reset --hard` and any force operation.
- 🚫 Deployment is triggered by a human only. `/deploy` runs exactly one command whose `exec` is `human` in `.spec/env.yaml` and files its output as evidence; `deploy` is never a model tool, and commands registered as `ai-auto` or `ai-confirm` keep going through `cmd_run` and approval instead.
- 🚫 `Task.scope.allowed_paths` is a hard gate on `file_edit`: once a task declares a range, writes outside it are refused. An empty list, or no task behind the session, means no extra limit — the gate is code, not a prompt, for ops and development alike.
- 🚫 Prefer adding over modifying; upstream changes touch only the assembly layer (patch layer, aggregate tsconfig), never component internals.
- 🚫 Every new contact point requires human review; `upstream-diff.sh` reports conflicts but cannot judge how deep a change goes.
- ✅ Every specification entry needs a source and a code binding; an entry without a source may not be `confirmed`.

## 1.1 Front-end state layering (hard rules)

- **Read-only async queries (IPC / files / cloud) must use TanStack Query v5** (`useQuery` plus the keys in `packages/maniu/client/src/state/query-keys.ts`). Do not add new `useEffect` + `let disposed/active = true` hand-rolled fetch loops or hand-written `Map` caches.
- **Cross-component shared state and host-event mirrors** (`onEvent` / `onPendingInteractions` and the like) must live in a Zustand v5 store (`packages/maniu/client/src/state/*-store.ts`). Do not add `xxxRef.current = xxx` to bypass a stale closure.
- **Streaming, multi-stage, or order-sensitive lifecycles** must be modeled as an XState v5 machine (`*-machine.ts`) with DOM-free machine unit tests. Do not assemble a state machine from several boolean `useState` values plus `useEffect`.
- Ratchet gate: `maniu/scripts/verify-client-state-ratchet.mjs` locks the `useEffect`/`useRef` ceilings in `packages/maniu/client/src` (currently 218/58, ratchet-only) and blocks direct subscriptions that bypass `state/pending-store.ts` and `state/sessions-store.ts`; the `fast-check -Scope client` fast lane runs it after oxlint.

## 2. Directory placement

| What you create | Where it goes |
|---|---|
| Specification entries | `.spec/spec/rules.yaml` |
| State-machine definitions | `.spec/spec/states/*.yaml` |
| Product task data (Maniu runtime) | `.spec/tasks/T-xx.yaml` |
| Product task contracts | `.spec/contracts/<ID>.contract.yaml` |
| Product automation policy (per-action switches, stop conditions, task scope) | `.spec/automation.yaml` |
| Resident scheduler sessions (one scheduler and one flow-control session per repository) | `.spec/agents.yaml` (`schedulerSession`, `flowSession`) |
| Job-role roster (lightweight roles inheriting a built-in ceiling) | `.spec/roles.yaml` |
| Flow configuration (built-in nodes, per-node roles and intra-node auto-advance; human-written, preset fallback when absent, node capability checked on save and read) | `.spec/flow.yaml` |
| Product proposals (options, recommendation, decision) | `.spec/proposals/P-<nn>.yaml`; tasks point back with `proposal:` |
| Product task evidence | `.spec/evidence/<ID>/<name>.log` |
| Acceptance commands and environment | `.spec/env.yaml`; sensitive values go in `.spec/local.yaml`, which is not committed |
| Host plugin (agent tools) | `packages/maniu/kernel/src/` |
| Browser-side plugin (workbench UI) | `packages/maniu/workspace/src/client/` |
| Second-development assembly, baseline, and scripts | `maniu/` |
| Role presets (committed assembly source) | `maniu/desktop-profile.patch.yml`; the running copy lives in the gitignored desktop home |
| Repository governance documents | `docs/PROJECT-RULES.zh.md` (authoritative), `docs/PROJECT-RULES.md` (mirror), `docs/prd-and-design.md` (in place), `docs/active-context.md` (in place), `maniu/docs/README.zh.md` (authoritative document map; English mirror `maniu/docs/README.md`) |
| Development ledger (dev-flow) | `docs/tasks.yaml` (human-maintained, the single source of development progress) |
| Offline task board | `docs/tasks-html/index.html` (generated from `docs/tasks.yaml`, never edited by hand) |
| Package tests | `packages/maniu/<package>/tests/` |
| Troubleshooting notebook | `maniu/PITFALLS.md` |

- Packages live at `packages/<group>/<package>`; `pnpm-workspace.yaml` only recognizes `packages/*/*`.
- Cross-package references use package names and exports only; never import upstream internal paths.

## 3. Workflow (task grading)

### Task grading

| Grade | Scope | Required process |
|---|---|---|
| A | Contract/architecture/rule changes (`!`), milestones, releases, upstream upgrades | contract confirmation → full-chain gates → ledger entry → board update → report checklist |
| B | Ordinary feature work (1–3 files) | contract confirmation (or an internal check when already explicit) → coding → gates → one board line |
| C | Small fix ≤3 files, no contract/architecture change | fix → gates → commit; board update not mandatory (unless it touches a milestone, then batched at day end/release); the pitfalls notebook may be batched at day end |

The grade matches the `grade` field in the development ledger `docs/tasks.yaml`. The single source of development progress is `docs/tasks.yaml`; `.spec/tasks/*.yaml` is product data.

### Gate tiers and fast lane

| Grade | Worktree / window | Before merge | After merge |
|---|---|---|---|
| A | new worktree + new window | build:artifacts, build:check, typecheck, packages/maniu vitest, i18n, doc check when docs change, M3 43/43, C4 12/12 | build:check + targeted vitest; full suite once before release |
| B | new worktree + new window | build:artifacts, build:check, typecheck, packages/maniu vitest, i18n, doc check when docs change | build:check + targeted vitest |
| C | reuse the warm fix window, or the main checkout when its tree is clean | targeted specs for touched packages + typecheck; build:check when built output is consumed | targeted specs only |

- C grade means at most three files and no contract, architecture, persistence, package boundary, host surface, profile, or cloud change. The file count is only a necessary condition: a change that touches any of those surfaces is not grade C even when it edits a single file. Grade up when in doubt.
- Batch the C fixes from one user message into one task, one build, and one merge; do not open a window per item.
- Never skip typecheck, targeted specs, or the check for the touched surface. Only duplicated full-suite runs, artifact rebuilds unrelated to the change, and M3/C4 are dropped.
- **Maniu single-package fast lane (no upstream file touched):** grade C (≤3 files, local to one package) runs `maniu\scripts\fast-check.cmd -Specs <touched spec>` — single-package typecheck, `oxlint packages/maniu`, the targeted spec, and the single-package rebuild; full-repo build:artifacts, whole-repo `pnpm typecheck`, whole-repo `pnpm lint`, and full vitest are forbidden. Grade B (only `packages/maniu/*`, no cross-package public contract change) runs `maniu\scripts\fast-check.cmd` — touched-package typecheck, oxlint, touched-package vitest, single-package rebuild; add `verify-client-ui-i18n` when client dictionaries change.
- **Full-repo gate** (`build:artifacts` + `build:check` + whole-repo `pnpm typecheck`) runs only before an A-grade milestone or release, when a file listed in `maniu/contact-surface.txt` is touched, or when the cross-package build export surface changes.

### Start process (grades A/B)

1. Read [active-context.md](active-context.md) and confirm the work matches the current focus and next step.
2. Read `docs/tasks.yaml` and `docs/PROJECT-RULES.md`; confirm the task's grade, scope, and required evidence. Read `.spec` only when developing Maniu's specification-library features; the example task `DEMO-01` is not a development task.
3. Confirm the contract in one sentence: input/output, failure boundaries, MVP boundary; when the user has explicitly authorized the scope, downgrade to an internal check.
4. Code: contract first → implementation → tests; one task touches 1–3 files; no TODO stubs.

### Completion gates (must pass)

- [ ] `pnpm typecheck` is green
- [ ] `pnpm lint` is green
- [ ] `pnpm exec vitest run packages/maniu` is green; run the repository-wide `pnpm test` when an upstream shared surface changes
- [ ] Maniu-only changes follow the single-package fast lane above (`fast-check.cmd`), not the full-repo gates; the full-repo gate is required only for the A-grade, upstream-contact, or export-surface cases listed there
- [ ] Grade C follows the fast lane above: targeted specs replace the full `packages/maniu` run
- [ ] When documents or package READMEs change, run `pnpm exec tsx scripts/run-gates.ts doc-quick` and compare item by item with the pre-change baseline; do not add new failures or worsen existing ones
- [ ] Development evidence: gate output is recorded in the `docs/tasks.yaml` task note or the commit message; `.spec/evidence` serves product tasks only
- [ ] When the change also touches a product task (`.spec`), verify P1/P3/P4 through the kernel; the development task itself does not write a `.spec` contract
- [ ] **Dual-source sync**: when a contract, counting rule, directory convention, failure policy, or scan scope changes, update [prd-and-design.md](prd-and-design.md) and `docs/PROJECT-RULES.md` together; changing only one is drift
- [ ] Update the development ledger: edit `docs/tasks.yaml` first, then run `python scripts/build-tasks-html.py`; `docs/active-context.md` updates only the current focus. Product data (`.spec`) follows the product process and does not enter the development ledger
- [ ] Bug fixes always update the pitfalls notebook [PITFALLS.md](../maniu/PITFALLS.md) (four-part form, next number in sequence)
- [ ] Final report: change list plus commit instructions

### Special cases

- Follow [engine verification](../maniu/UPSTREAM-BASELINE.md) §4 for upstream releases. Keep one engine per branch, retain the previous code on a separate branch and keep pruned modules out of source and distribution. Use a fresh session directory for this migration. Leave earlier sessions untouched. Only a person approves a release switch.
- Rule evolution: stack, directory, or process changes update the matching section of this file.
- Role prompts under `maniu/docs/ai/` describe only role duties, reading order, and operating method; they must not override or lower the red lines and gates in this file. Speed optimizations follow the gate tiers and fast lanes in §3; mandatory checks may not be skipped without approval.
- Board growth: when `docs/active-context.md` exceeds 100 lines, archive completed history first, then consider splitting tracks.

## 4. Commit conventions

- Format: `<type>(<scope>): <summary>` ≤50 characters; destructive contract changes add `!` after the type.
- Types: feat / fix / docs / refactor / style / chore / test / build.
- Scopes: `kernel` / `workspace` / `lcoder` / `spec` / `docs`.
- Atomic commits: commit as soon as one board node is complete (1–3 files); never mix unrelated changes.
- Parallel windows: one feature line = one branch + one worktree directory; at most 3 lines in parallel; shared contract files change only on the baseline.

## 5. Dictionary index

| Document | Purpose |
|---|---|
| [maniu/docs/README.md](../maniu/docs/README.md) | Document map and on-demand reading entry |
| [maniu/docs/archive/README.md](../maniu/docs/archive/README.md) | Historical archive index (traceability only) |
| [active-context.md](active-context.md) | Legacy board snapshot kept in place; current progress is `docs/tasks.yaml` |
| [prd-and-design.md](prd-and-design.md) | Product and design decisions (in place; English mirror; Chinese body in prd-and-design.zh.md) |
| [desktop-release.md](desktop-release.md) | Desktop release identity, update source, signing gap, and macOS adaptation |
| `docs/tasks.yaml` | Development ledger (dev-flow, single source) |
| `docs/tasks-html/index.html` | Offline task board (generated from the development ledger, never edited by hand) |
| `.spec/spec/rules.yaml` | Product specification entries (Maniu runtime) |
| `.spec/tasks/` | Product task data (Maniu runtime, not the development ledger) |
| `.spec/contracts/` | Task contracts |
| `.spec/proposals/` | Product proposals awaiting a human decision |
| `.spec/evidence/` | Completion evidence |
| `.spec/env.yaml` | Acceptance commands and environment |
| `.spec/roles.yaml` | Job-role roster: display name, inherited built-in role, optional persona |
| `.spec/flow.yaml` | Flow configuration: node roles and intra-node auto-advance; a missing file uses the kernel preset |
| [UPSTREAM-BASELINE.md](../maniu/UPSTREAM-BASELINE.md) | Upstream baseline, contact surface, upgrade drill |
| [contact-surface.txt](../maniu/contact-surface.txt) | List of modified upstream files |
| [RUN.md](../maniu/RUN.md) | Startup and verification manual |
| [PITFALLS.md](../maniu/PITFALLS.md) | Troubleshooting notebook (grep the pitfall number) |
| `docs/architecture.md` | Upstream architecture (read before changing `packages/`) |
| [AGENTS.md](AGENTS.md) | Upstream documentation standard |

## 6. Environment notes

- **Isolation is a product constraint, not a preference.** Maniu development and verification must not depend on whether this machine has the packaged desktop app or a `dsh` install, and must not change those installs either. Every run points `DSH_HOME` at a directory inside the repository (`.dsh-home/` at the repo root, ignored; a worktree uses its own in-repo home), and desktop `userData` stays on `apps/desktop/.desktop-build/development/electron-user-data`, which `apps/desktop/scripts/dev.ts` already defaults to. Forbidden: writing `~/.dsh`, writing `AppData`, touching the registry, installing or uninstalling an application, and killing a process this session did not start.
- **On this machine the desktop profile must set `documentsDirectory`.** The Host's system-Documents lookup wedges here, which parks `workspace/initializeDefault` forever and blocks `workspace/create` behind the registry queue with no error anywhere. Measured on one code base and one in-repo home, changing only that line: without it both calls stay unanswered and `storages/workspace.json` holds at 227 bytes with `workspaceIds` empty; with it all 22 calls answer and the file grows to 758 bytes with the default workspace registered. This is a workaround for a machine-specific hang. The namespace not recovering on its own is a design characteristic (`commands.ts` declares no deadline), and whether the 10 s lookup timeout bounds the wait is unproven; see `maniu/RUN.md` for the patch snippet.
- Node must be `>=24.9.0`; on this machine use `pnpm env use --global 24` and do not change the system Node.
- First install: `pnpm install`; before the first launch run `pnpm run build:artifacts`.
- Launch: `DSH_HOME='<repo>\.dsh-home' pnpm dsh web --patch maniu/cordis.patch.yml --no-open --port 3080` (Git Bash needs the Windows form of the path, or the profile silently fails to resolve).
- `@maniu/*` must be linked with `link:` into the in-repo profile (`<DSH_HOME>/profiles/web/package.json`); it is never linked into `~/.dsh`. Repeat after rebuilding the home directory.
- On Windows, killing `dev:web` does not kill child processes; clean the process tree and confirm the port is free before starting another instance.
- Do not pipe `dev:web`; redirect output to a file and read it, or the log stays buffered until the process exits.
- One desktop line per worktree: the main window keeps the default Electron inspector ports (9229/9222/9230), and a feature worktree sets `DSH_DESKTOP_MAIN_INSPECT_PORT`, `DSH_DESKTOP_RENDERER_DEBUG_PORT`, and `DSH_DESKTOP_HOST_INSPECT_PORT` to a reserved triple recorded in that task's ledger note. `apps/desktop/scripts/dev.ts` points `DSH_HOME` and Electron `userData` into `apps/desktop/.desktop-build/development/`, so a worktree never writes the main window's `~/.dsh`; leave those defaults alone — setting `DSH_HOME` to `~/.dsh` is what turns a verification run into a write against the machine's install. `@maniu/*` links point at the worktree's own package directories.
- **Heavy work runs single-lane.** Every `pnpm install` and artifact build across worktrees goes through `maniu/scripts/worktree.cmd -Action provision` or `-Action build`; the script holds one machine-level named mutex, so only one heavy command runs at a time. Do not run those commands concurrently by hand; tests may run in parallel with capped workers.
- **Parallel budget: at most two UI worktrees.** A wave that needs install or build keeps only one line in the heavy lane and parks the rest; documentation and contract lines use `-Action sparse` and skip installation entirely.
- **Share runtime, isolate session data.** `-Action junction` shares only `.desktop-build/downloads` and `targets`; `electron-user-data` and the in-repo home stay per worktree.
- **Clean on close.** After a merge, run `worktree.cmd -Action clean -Remove`; do not leave worktrees with `node_modules` or build outputs under `.worktrees`.
- Plugin paths are batch combo URLs, not `plugins/<name>/client.js`; a single request returns 404.
- Documentation gate: `pnpm exec tsx scripts/run-gates.ts doc-quick`; compare against the recorded baseline item by item and do not add or worsen failures; package READMEs need the `kind` / `description` frontmatter and the `Summary` / `Table of Contents` / `Dev Note` skeleton.
- Board: edit `docs/tasks.yaml` first, then run `python scripts/build-tasks-html.py`; the artifact is `docs/tasks-html/index.html`. `.spec` does not participate in board generation.
- macOS development uses the same in-repo home and repository-local Electron user data. Unsigned macOS builds are internal test artifacts; their Gatekeeper and automatic-update limits live in [desktop-release.md](desktop-release.md).
- The upstream documentation standard requires one physical line per paragraph (`verify-md-wrap`); write new `docs/` documents the same way.
