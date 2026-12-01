# LCoder main-flow design read-only review

English | [中文](main-flow-design-review.zh.md)

Review date: 2026-11-26. This is a read-only analysis; no code was changed. The subject is the product task five-state main flow.

## 0. Scope and assumptions

The repository has several flows: the product task five-state lifecycle, requirements and proposals, prototypes, cloud talent, and deployment. This document takes the **product task five-state main flow** defined by `docs/prd-and-design.md` §5 (`drafting → contracted → implementing → verifying → closed`, including the upstream requirement/proposal steps and the downstream submit/flow steps) as the main flow. If you meant a different flow, restore it in the same format.

Terminology note: this system has no database. "Database write" below means a `writeFileSync` of YAML files under `.spec/`. The core flow has no HTTP route or controller layer; its entries are plugin tool registration, human-command registration, and the client's remote command execution.

## 1. Main-flow map

### 1.1 Flow name and trigger entries

| Item | Content |
|---|---|
| Name | Specification-driven task lifecycle: intake → contract → signature confirmation → implementation → verification → wrap-up |
| Kernel composition entry | `apply()` at `packages/lcoder/kernel/src/plugin.ts:124`: registers tools (evaluated `when`) and human commands |
| Model-side entry | `task_draft` (`tools/task-tools.ts:177`), `contract_draft` (`tools/spec-tools.ts:191`), `task_close` (`tools/task-tools.ts:355`) |
| Human-side entry | `/contract_sign` (`commands/contract-sign.ts:49`), `/task_contract` (`commands/task-contract.ts:48`), `/task_split_ready` (`commands/task-split-ready.ts:40`), `/task_bind`, `/task_assign`, `/flow_status`, `/flow_log` |
| UI entry | `runHumanCommand` at `packages/lcoder/workspace/src/client/index.ts:324-360` → `ctx.remote.commands.execute(sessionId, line, [])`; the batched "sign + advance" in `confirmPlan()` at `workspace/src/client/shell/plan-discussion.ts:906` |
| Launch entry | `DSH_HOME=... pnpm dsh web --patch lcoder/cordis.patch.yml` (`docs/PROJECT-RULES.md` §6, `lcoder/RUN.md`) |

### 1.2 Participants / system boundaries

| Participant | Boundary responsibility |
|---|---|
| Human (workbench) | Signs, claims, assigns, advances the contract, hand-edits YAML to advance intermediate states, and makes local commits and pushes |
| Model / Agent session | Sees only the tools of `allowedTools(state, role)`; never writes `.spec` state directly |
| Kernel plugin | Tools, commands, checkers, and the flow engine; the only writer of `.spec` |
| `.spec/` filesystem | Single source of truth; `writeFileSync` is the persistent write |
| Host Cordis | Tool registry, command registry, session log, and the `workspaceFiles` projection |
| External calls | `git` (local add/commit only); commands registered in `.spec/env.yaml` (only `exec: ai-auto` may run from the model); no push and no deployment tools |

### 1.3 Input / output / preconditions / postconditions

| Stage | Input | Output | Precondition | Postcondition |
|---|---|---|---|---|
| Task intake | title, grade, rules, scope, evidence_required, depends_on | `.spec/tasks/<ID>.yaml` with `state=drafting` | The session workspace resolves to a `.spec`; numbering/lane/dependency/rule validation passes | The task exists in `drafting` |
| Contract drafting | change, acceptance, not_change, fail_if | `.spec/contracts/<ID>.contract.yaml` with `sig: null`; returns the bodyHash | The task exists (not enforced in code) | The contract file exists |
| Signing | Task id | `sig` written (human signature, or AI self-sign with three gates satisfied), session log | The contract exists and is readable; a human signature may override an AI signature | The signature covers the current bodyHash |
| Contract advance | Task id | Task YAML `state → contracted` | `state=drafting`; non-empty `sig`; AI signatures need all three gates; hash matches | The tool surface opens `file_edit`, `cmd_run`, `evidence_attach` |
| Implementation | Code edits, command output | Repository files, `.spec/evidence/<ID>/*.log`, local git commit | The tool surface is open | Evidence files exist |
| Verification | Complete evidence | Checker violation list, or closed | `state=verifying` | `state=closed` only when everything passes |
| Wrap-up | Every task closed | `commit` → `external` (human) → `stop` | Flow-engine decision | No automatic state write |

### 1.4 Step sequence (reads, writes, external calls)

| # | Step | Reads | Writes | External/host call |
|---|---|---|---|---|
| 0 | Session binds a workspace | `agent.session.header.cwd` | None | Cordis session projection (`spec-root.ts:44`) |
| 1 | `task_draft` | Existing tasks, rules, proposals, requirements, project tracks | `.spec/tasks/<ID>.yaml` | None |
| 2 | `contract_draft` | None (does not look up the task) | `.spec/contracts/<ID>.contract.yaml` | None |
| 3 | `spec_bind` (optional) | `.spec/spec/rules.yaml`, code index | `rules.yaml.found_at` | None |
| 4 | `/contract_sign` | Task (for AI signing), contract, automation policy, evidence, review evidence | `contract.sig` | `command/run` and `command/done` into the session log |
| 5 | `/task_contract` | Task, contract, policy, evidence | Task `state → contracted` | Session log |
| 5′ | `/task_split_ready` (requirement-split branch) | Task (must be `drafting` with a proposal and a role) | Task `state → contracted` | Session log; skips signing |
| 6 | Human hand-edits YAML | Task file | `implementing` | None (no command, no event) |
| 7 | Implementation | Repository files, `env.yaml`, `allowed_paths` | Code files, evidence, local git commit | `spawn` shell, `spawn('git')` |
| 8 | Human hand-edits YAML | Task file | `verifying` | None (no command, no event) |
| 9 | `task_close` | All rules plus the code index, contract, evidence, deliverable | Task `state → closed` | Tool-result receipt (violations or success) |
| 10 | Flow wrap-up | All `.spec` facts plus runtime usage | None (decision only) | `flow_status` returns JSON; `flow_log` appends `evidence/<ID>/flow.jsonl` |

### 1.5 State transitions

The legal edges come from `TRANSITIONS` at `task-store.ts:21-31`.

| Edge | Trigger | Reversible | Evidence |
|---|---|---|---|
| `→ drafting` | `task_draft` (model) | — | `task-tools.ts:107,312` |
| `drafting → contracted` | `/task_contract` or `/task_split_ready` (human) | Yes: `contracted → drafting` | `task-contract.ts:121`, `task-split-ready.ts:91` |
| `contracted → implementing` | Human hand-edits YAML | Yes: `implementing → contracted` (re-sign) | `prd-and-design.md:116`; no tool call site |
| `implementing → verifying` | Human hand-edits YAML | Yes: `verifying → implementing` | Same as above |
| `verifying → closed` | `task_close` (model, constrained by four checkers) | No (closed is terminal) | `task-tools.ts:401` |
| `drafting → closed` / `contracted → closed` | Allowed by code, but no caller and not documented | — | `task-store.ts:22,24` |

`transition()` constructs a `task/transition` event each time (`task-store.ts:48-78`), but **no caller persists that event**.

### 1.6 Exception branches

| Branch | Current behavior | Evidence |
|---|---|---|
| Failure | A checker returns a violation list carrying `hint`, and the state is unchanged; commands return `kind:'error'` with readable text | `checkers/index.ts:23-39`, `task-tools.ts:385-398` |
| Timeout | `cmd_run` has a `timeout` (300s by default); on Windows `spawn` kills only the shell, so grandchildren may survive | `edit-tools.ts:40-63`, `schema/spec.ts:831` |
| Retry | `/contract_sign`, `/task_contract`, `/task_bind`, and `task_close` reject repeat calls explicitly; `flow_log` is append-only and allows repeats (audit) | `contract-sign.ts:94`, `task-contract.ts:82`, `task-bind.ts:85`, `task-store.ts:66` |
| Cancel / rollback | A failed `git_commit` keeps the index intact (no rollback); the multi-file `/proposal_approve` write compensates by hand and covers only "the proposal write failed" | `git-tools.ts:159-162`, `proposal-approve.ts:121-258` |
| Compensation failure | Reports "untrusted state, verify manually" as it is | `proposal-approve.ts:247-258` |
| Dependency blocking | `depends_on` is validated for existence and cycles only while drafting; the flow engine reports a `dependency` blocker only as advice and does not block advancement | `task-tools.ts:271-280`, `flow.ts:243-255` |

### 1.7 Permissions and data isolation

- **Tool surface**: `SURFACE[state] ∩ ROLE_TOOLS[role]`, an allow-list that fails closed; seven commands, including `contract_sign`, never enter the model tool surface (`surface.ts:30-125,188-252`, `plugin.ts:199-219`).
- **Command surface**: humans are warned; the session id is injected by the host, so `/task_bind` cannot claim another session (`task-bind.ts:57-60`).
- **Write scope**: `scope.allowed_paths` is a hard code limit; an empty list means no restriction (`edit-tools.ts:131-147`).
- **Specification-root isolation**: `session.header.cwd/.spec` wins, falling back to the configured root and then `process.cwd()/.spec` (`spec-root.ts:44-47`); the UI projection uses the same source (`prd-and-design.md:63`).
- **External irreversible actions**: push, deployment, and environment changes never enter the tool surface or the automation configuration (`schema/spec.ts:319-329`, `git-tools.ts:9-11`, `commands/deploy.ts`).
- **Weaknesses**: the model can write any `review*.log` through `evidence_attach` (`edit-tools.ts:310-340` plus `evidence-store.ts:46-48`); upstream bundle tools are not constrained by this package's `when` (pending T-11).

### 1.8 Key evidence

- Entry/composition: `kernel/src/plugin.ts:124-244`
- State and writes: `kernel/src/kernel/task-store.ts:21-78,216-232`
- Tools: `tools/task-tools.ts:177-419`, `tools/spec-tools.ts:191-227`, `tools/edit-tools.ts:311-340`
- Commands: `commands/contract-sign.ts:64-108,128-219`, `commands/task-contract.ts:60-131`, `commands/task-split-ready.ts:52-102`
- Checkers: `checkers/index.ts:48-236`
- Flow: `kernel/flow.ts:126-347`, `kernel/flow-store.ts:43-104`
- Tests: `tests/checkers.spec.ts`, `tests/contract-sign.spec.ts`, `tests/task-contract.spec.ts`, `tests/task-tools.spec.ts`, `tests/surface.spec.ts`, `tests/proposal-approve-rollback.spec.ts`

## 2. Review by dimension

| Dimension | Assessment | Evidence and notes |
|---|---|---|
| Goal alignment | At risk | The product goal (contract plus evidence plus auditable wrap-up) matches the main flow; but the implementation already carries requirement proposals, prototypes, AI self-signing, the flow engine, and cloud talent beyond MVP-0 (`prd §8` vs `plugin.ts:168-219`), and the main flow forks into ordinary signing and split-ready direct entry, so it is no longer a single chain. |
| Completeness | Problematic | `contracted→implementing` and `implementing→verifying` are hand-edited YAML only (`prd §11:116`); the `task/transition` event has no persistence point after construction; `task_close` does not check the current state and relies on the `when` mask (`task-tools.ts:364-402`). |
| Order and dependencies | At risk | Separating signing from advancement is deliberate and right; but `contract_draft` stays visible in contracted/implementing/verifying and overwrites unconditionally (`surface.ts:52,82,112`; `spec-tools.ts:205-217`), so a signature can be silently voided mid-implementation. `depends_on` does not block actual advancement. |
| Data consistency | Problematic | No database and no transactions; `/task_bind` releases and claims across several YAML files non-atomically (`task-bind.ts:91-93`); `/proposal_approve` writes the requirement triplet plus the proposal and relies on hand compensation, leaving the crash window uncovered (`proposal-approve.ts:121-187`); the signature hash covers only the contract's 6 fields, not the task's scope/evidence (`contract.ts:29-38`). |
| Idempotency and repeated submission | At risk | Signing/advancing/claiming/closing reject repeat calls explicitly, which is good; but if `/proposal_approve` is interrupted while "the requirement is written and the proposal is still draft", a retry creates another requirement (`requirement-store.ts:212-219`); unconditional `contract_draft` overwrites are not idempotent. |
| Concurrency and races | At risk | No file-level lock: concurrent `nextTaskId` plus `saveTask` can collide (`task-store.ts:138-145,216-221`); two sessions running `/task_bind` on the same task overwrite each other's claim; `evidence_attach` partitions by task rather than session, so same-named evidence can be overwritten across sessions. A single-machine desktop lowers the probability but there is no mechanism. |
| Failure recovery | At risk | Checkers give actionable hints, failures leave the state unchanged, and retry works — a strength; but the two hand-edited intermediate states have no rollback or audit; a failed `git_commit` keeps the index; compensation covers write failures only, not process crashes. |
| Permissions and security | Problematic | Strengths: fail-closed, state × role, human-signed commands, `allowed_paths`, no push. Problems: the model can author the third AI self-sign gate, "review evidence", through `evidence_attach` (`sign-gate.ts:17-19` plus `edit-tools.ts:310-340`); this is currently mitigated because `selfSignContract` has no production caller (`prd §11:114`), and wiring it turns the gate into a forgeable one; upstream bundle tools are not scoped by `when` (T-11). |
| User experience | At risk | The critical path has at least 9 steps and two hand-edited YAML files; `confirmPlan` signs and advances each task serially without letting one failure block the others, which is reasonable (`plan-discussion.ts:906-970`); error copy is readable, but hand-editing YAML is unfriendly. |
| Observability | At risk | Present: startup log, `command/run`/`done` session log, `flow.jsonl` audit, and violation detail. Missing: a persistent `task/transition` event, any metric or alert; state changes made by hand-edited YAML are invisible. |
| Acceptance readiness | Insufficient information / at risk | PRD §9 has only four MVP-level acceptance items; the tests are unit tests per command/checker, and no real-file test covering "intake → closed" exists, nor crash-consistency or concurrency acceptance criteria. This needs filling in. |

## 3. Issue list

| Severity | Issue | Step/evidence | Impact | Suggestion | Design/implementation | Fact/inference |
|---|---|---|---|---|---|---|
| High | The two intermediate states advance only by hand-edited YAML, with no tool, event, or audit | Steps 6/8; `prd §11:116`; `task-store.ts:21-31` | State facts are untraceable, easy to mis-edit, and cannot be recovered automatically | Add human commands, or explicitly accept that they cannot be automated and add a read/validate/log path | Design (deliberate) | Fact |
| High | The constructed `task/transition` event is never persisted | `task-store.ts:48-78`; dropped at `task-contract.ts:121`; `task-tools.ts:401` only returns a receipt | State changes have no durable evidence in either the session log or `.spec` | Have the commands write the event into the session log or `flow.jsonl` | Implementation (event model not wired) | Fact |
| High | The multi-file `/proposal_approve` write compensates only by hand, so the crash window leaves a half state and a retry creates a duplicate requirement | `proposal-approve.ts:121-187`; `requirement-store.ts:212-219`; the rollback test covers write failure only | Requirement and proposal disagree; duplicate requirements | Introduce an intermediate state or a "proposal ID → requirement ID" idempotent mapping and check it first on retry | Design | Fact plus inference (crash window) |
| Medium-high | The model can forge the third AI self-sign gate, "review recheck evidence", through `evidence_attach` | `sign-gate.ts:17-19`; `evidence-store.ts:46-48`; `edit-tools.ts:310-340` | Once an executor is wired, three gates degrade to two | Require an independent review session or command to produce the evidence and verify the signature | Design (currently mitigated by "no caller") | Fact plus inference |
| Medium | `contract_draft` does not validate the task and overwrites a signed contract unconditionally in contracted/implementing/verifying | `spec-tools.ts:191-226`; `surface.ts:32-122` | Signatures are silently voided mid-implementation, and P3 surfaces it only at wrap-up | Restrict it to `drafting`; overwriting a signed contract needs explicit re-sign confirmation | Design plus implementation | Fact |
| Medium | The signature hash covers only the contract body, not the task's scope/evidence/rules | `contract.ts:29-38`; `update_draft` at `task-tools.ts:288-311` | Changing key task fields after signing does not imply re-signing | Include the key fields in the hash, or forbid changing them after signing | Design | Fact |
| Medium | `task_close` does not check the state and relies on the `when` mask to stay visible only in verifying | `task-tools.ts:364-402`; `task-store.ts:22,24` allows drafting/contracted→closed | A stale tool surface or a direct call can close a task from a non-verifying state | Reject explicitly with `if (task.state !== 'verifying')` | Implementation | Fact |
| Medium | No file-level lock, so id allocation/claiming/closing/evidence writes race and lose updates | `task-store.ts:138-145,216-221`; `task-bind.ts:91-93` | Id collisions, claims overwriting each other, evidence overwritten across sessions | Serialize through a single writer, or use atomic writes plus conflict detection | Design plus implementation | Inference (code has no lock) |
| Medium | The flow engine is advisory and `selfSignContract` has no production caller, which disagrees with the "auto-advance/self-sign" framing | `flow.ts:98-101` STARTABLE_ACTIONS excludes sign; `prd §11:114`; no caller outside tests | The UI can only mark, not execute; the flow promise is unmet | Document it as advisory only, or wire an executor together with the three gates and audit | Design (documentation/implementation drift) | Fact |
| Medium | `depends_on` is validated only while drafting and does not block actual start or advancement | `task-tools.ts:271-280`; `flow.ts:243-255` | Hand-edited YAML or a direct model advance can bypass dependencies | Add dependency checks to the advancement commands, or declare it a soft constraint and label it | Implementation | Fact |
| Low | Upstream bundle tools (`read/write/edit/bash/pwsh`) are not constrained by this package's `when`, so the drafting state may still write code | `prd §6:57`, `§11:118`; active-context T-11 | The S1 premise "no code before signing" depends on the profile disabling them | Cover them with an Agent-scope `restrict`, or confirm and pin that the profile disables them | Design | Fact |
| Low | `TRANSITIONS` contains `drafting→closed` and `contracted→closed`, which the documentation omits and no caller uses | `task-store.ts:22,24` vs `prd §5` | The state diagram and the documentation drift, so maintainers misjudge legal paths | Align the documentation or remove them from the table | Documentation/design | Fact |
| Low | Acceptance stops at MVP granularity and lacks full-chain, crash, and concurrency acceptance | `prd §9`; tests are per-command unit tests | End-to-end correctness of the main flow cannot be shown | Add real-file full-chain tests and an acceptance matrix | Design | Fact plus insufficient information |

## 4. Design information gaps

1. **Main-flow boundary not specified**: this document reads "task five states"; if you mean the requirement-proposal flow, the prototype flow, the cloud-talent flow, or the deployment flow, it must be restored again.
2. **Product agreement on the two intermediate states**: why `contracted→implementing` and `implementing→verifying` insist on hand-edited YAML, and whether adding commands is acceptable, is documented only as "still hand-edited", with neither the reason nor the acceptance criteria.
3. **Owner of the AI self-sign executor**: the caller of `selfSignContract`, its trigger timing, and whether it may enter `STARTABLE_ACTIONS` — the documentation says it belongs to "the flow-control executor", but no such executor exists in code.
4. **Intended crash-consistency semantics**: do multi-file writes require all-or-nothing, or is a half state acceptable with manual checks? Only write-failure compensation exists today, with no process-crash specification.
5. **Concurrency model**: on a single-machine single-user desktop, is it promised that only one session advances a given task at a time? `/task_bind` allows preemption, but the task side has no inverse uniqueness constraint.
6. **Trust model for review evidence**: must `review*.log` come from an independent review session? Today it is judged only by filename prefix and byte count, with no signature verification requirement.
7. **Observability target**: are metrics or alerts needed, or is the session log plus `flow.jsonl` manual audit enough? There is no metric layer today.
8. **Actual runtime state of the upstream tool surface**: whether the desktop profile really disables the bundle's `edit/bash/pwsh` (which decides whether the drafting-state overreach risk is real) needs evidence from the launch configuration.
9. **Acceptance criteria**: the "pass/fail/retry" acceptance criteria for each critical step (especially contract advance, implementation, verification, and wrap-up) are not defined item by item.

This document is a read-only review; no code was changed.
