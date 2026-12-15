# LCoder 主流程设计只读评审

[English](main-flow-design-review.md) | 中文

评审日期：2026-11-26。本次为纯只读分析，未改动任何代码。分析对象为产品任务五态主流程。

## 0. 范围与假设

本仓库存在多条流程：产品任务五态生命周期、需求/提案、原型、云人才、部署。本文把 `docs/prd-and-design.md` §5 定义的**产品任务五态主流程**（`drafting → contracted → implementing → verifying → closed`，含需求/提案上游与提交/流程下游）作为主流程。若你实际指的是别的流程，应按同一格式重新还原。

术语说明：本系统没有数据库。文中的“数据库写入”指对 `.spec/` 下 YAML 文件的 `writeFileSync`。核心流程没有 HTTP 路由/控制器层，入口是插件工具注册、人机命令注册，以及客户端的远程命令执行。

## 1. 主流程地图

### 1.1 流程名称与触发入口

| 项目 | 内容 |
|---|---|
| 名称 | 规范驱动的任务生命周期：立项 → 契约 → 签约确认 → 实施 → 验证 → 收口 |
| 内核装配入口 | `packages/lcoder/kernel/src/plugin.ts:124` 的 `apply()`：注册工具（`when` 求值）与人机命令 |
| 模型侧入口 | `task_draft`（`tools/task-tools.ts:177`）、`contract_draft`（`tools/spec-tools.ts:191`）、`task_close`（`tools/task-tools.ts:355`） |
| 人侧入口 | `/contract_sign`（`commands/contract-sign.ts:49`）、`/task_contract`（`commands/task-contract.ts:48`）、`/task_split_ready`（`commands/task-split-ready.ts:40`）、`/task_bind`、`/task_assign`、`/flow_status`、`/flow_log` |
| UI 入口 | `packages/lcoder/workspace/src/client/index.ts:324-360` 的 `runHumanCommand` → `ctx.remote.commands.execute(sessionId, line, [])`；`workspace/src/client/shell/plan-discussion.ts:906` 的 `confirmPlan()` 批量“签署+推进” |
| 启动入口 | `DSH_HOME=... pnpm dsh web --patch lcoder/cordis.patch.yml`（`docs/PROJECT-RULES.md` §6、`lcoder/RUN.md`） |

### 1.2 参与者 / 系统边界

| 参与者 | 边界职责 |
|---|---|
| 人（工作台） | 签署、认领、分配、签约推进、手写 YAML 推进中间状态、本地提交与推送 |
| 模型 / Agent 会话 | 只能看到 `allowedTools(state, role)` 的工具；不直接写 `.spec` 状态 |
| Kernel 插件 | 工具、命令、检查器、流程引擎；`.spec` 的唯一写入方 |
| `.spec/` 文件系统 | 唯一事实源；`writeFileSync` 即持久化写入 |
| 宿主 Cordis | 工具注册表、命令注册表、会话日志、workspaceFiles 投影 |
| 外部调用 | `git`（仅本地 add/commit）；`.spec/env.yaml` 登记的命令（只有 `exec: ai-auto` 可被模型跑）；无 push、无部署工具 |

### 1.3 输入 / 输出 / 前置 / 后置

| 阶段 | 输入 | 输出 | 前置条件 | 后置条件 |
|---|---|---|---|---|
| 立项 | title、grade、rules、scope、evidence_required、depends_on | `.spec/tasks/<ID>.yaml`，state=`drafting` | 会话工作区解析出 `.spec`；编号/轨/依赖/规则校验通过 | 任务存在且为 drafting |
| 起草契约 | change、acceptance、not_change、fail_if | `.spec/contracts/<ID>.contract.yaml`，`sig: null`，返回 bodyHash | 任务已存在（代码未强制校验） | 契约文件存在 |
| 签署 | 任务编号 | 写入 `sig`（人签或三闸成立的 AI 自签），会话日志 | 契约存在且可读；人签可覆盖 AI 签 | 签名覆盖当前 bodyHash |
| 签约推进 | 任务编号 | task YAML state → `contracted` | state=drafting；sig 非空；AI 签需三闸成立；hash 匹配 | 工具面放开 `file_edit`、`cmd_run`、`evidence_attach` |
| 实施 | 代码改动、命令输出 | 仓库文件、`.spec/evidence/<ID>/*.log`、本地 git commit | 工具面已放开 | 证据文件存在 |
| 验证 | 证据齐备 | 检查器违规清单或 closed | state=verifying | 全部通过才 state=closed |
| 收尾 | 全部任务 closed | `commit` → `external`（人）→ `stop` | 流程引擎判定 | 无自动状态写入 |

### 1.4 步骤序列（读写与外部调用）

| # | 步骤 | 读 | 写 | 外部/宿主调用 |
|---|---|---|---|---|
| 0 | 会话绑定工作区 | `agent.session.header.cwd` | 无 | Cordis 会话投影（`spec-root.ts:44`） |
| 1 | `task_draft` | 既有任务、rules、proposals、requirements、project tracks | `.spec/tasks/<ID>.yaml` | 无 |
| 2 | `contract_draft` | 无（不查任务） | `.spec/contracts/<ID>.contract.yaml` | 无 |
| 3 | `spec_bind`（可选） | `.spec/spec/rules.yaml`、代码索引 | `rules.yaml.found_at` | 无 |
| 4 | `/contract_sign` | task（AI 签时）、contract、automation policy、evidence、review 证据 | `contract.sig` | `command/run` / `command/done` 进会话日志 |
| 5 | `/task_contract` | task、contract、policy、evidence | task state → contracted | 会话日志 |
| 5′ | `/task_split_ready`（需求拆分分支） | task（要求 drafting + 有 proposal + 有 role） | task state → contracted | 会话日志；跳过签署 |
| 6 | 人手写 YAML | task file | `implementing` | 无（无命令、无事件） |
| 7 | 实施 | 仓库文件、env.yaml、allowed_paths | 代码文件、evidence、本地 git commit | `spawn` shell、`spawn('git')` |
| 8 | 人手写 YAML | task file | `verifying` | 无（无命令、无事件） |
| 9 | `task_close` | 全量 rules + 代码索引、contract、evidence、deliverable | task state → closed | 工具结果回执（违规或成功） |
| 10 | 流程收尾 | `.spec` 全量事实 + 运行时用量 | 无（只输出判定） | `flow_status` 返回 JSON；`flow_log` 追加 `evidence/<ID>/flow.jsonl` |

### 1.5 状态流转

合法边来自 `task-store.ts:21-31` 的 `TRANSITIONS`。

| 边 | 触发者 | 可逆 | 证据 |
|---|---|---|---|
| `→ drafting` | `task_draft`（模型） | — | `task-tools.ts:107,312` |
| `drafting → contracted` | `/task_contract` 或 `/task_split_ready`（人） | 是：`contracted → drafting` | `task-contract.ts:121`、`task-split-ready.ts:91` |
| `contracted → implementing` | 人手写 YAML | 是：`implementing → contracted`（重签） | `prd-and-design.md:116`；无工具调用点 |
| `implementing → verifying` | 人手写 YAML | 是：`verifying → implementing` | 同上 |
| `verifying → closed` | `task_close`（模型，受四检查器约束） | 否（closed 终态） | `task-tools.ts:401` |
| `drafting → closed` / `contracted → closed` | 代码允许但无调用者、文档未列 | — | `task-store.ts:22,24` |

`transition()` 每次构造 `task/transition` 事件（`task-store.ts:48-78`），但**调用方均未持久化该事件**。

### 1.6 异常分支

| 分支 | 现状 | 证据 |
|---|---|---|
| 失败 | 检查器返回带 `hint` 的违规清单，状态不变；命令返回 `kind:'error'` 人话 | `checkers/index.ts:23-39`、`task-tools.ts:385-398` |
| 超时 | `cmd_run` 有 `timeout`（默认 300s）；Windows 上 `spawn` 只杀 shell，孙进程可能存活 | `edit-tools.ts:40-63`、`schema/spec.ts:831` |
| 重试 | `/contract_sign`、`/task_contract`、`/task_bind`、`task_close` 对重复调用有显式拒绝；`flow_log` 追加式允许重复（审计） | `contract-sign.ts:94`、`task-contract.ts:82`、`task-bind.ts:85`、`task-store.ts:66` |
| 取消 / 回滚 | `git_commit` 失败保留暂存区（不回滚）；`/proposal_approve` 多文件写入用手工补偿，仅覆盖“提案写失败” | `git-tools.ts:159-162`、`proposal-approve.ts:121-258` |
| 补偿失效 | 如实报“未可信状态，请人工核对” | `proposal-approve.ts:247-258` |
| 依赖阻塞 | `depends_on` 只在起草时校验存在/成环；流程引擎只 advisory 地报 `dependency` blocker，不强制拦截推进 | `task-tools.ts:271-280`、`flow.ts:243-255` |

### 1.7 权限与数据隔离

- **工具面**：`SURFACE[state] ∩ ROLE_TOOLS[role]`，allow-list、fail-closed；含 `contract_sign` 在内的 7 条命令永不进模型工具面（`surface.ts:30-125,188-252`、`plugin.ts:199-219`）。
- **命令面**：人告警；会话号由宿主注入，`/task_bind` 不能认别人的会话（`task-bind.ts:57-60`）。
- **写入范围**：`scope.allowed_paths` 是代码硬闸；空列表表示不设限（`edit-tools.ts:131-147`）。
- **规格根隔离**：`session.header.cwd/.spec` 优先，回落配置根、`process.cwd()/.spec`（`spec-root.ts:44-47`）；UI 投影同一来源（`prd-and-design.md:63`）。
- **外部不可逆动作**：push、部署、环境变更永不进工具面和 automation 配置（`schema/spec.ts:319-329`、`git-tools.ts:9-11`、`commands/deploy.ts`）。
- **弱点**：模型可用 `evidence_attach` 写任意 `review*.log`（`edit-tools.ts:310-340` + `evidence-store.ts:46-48`）；上游 bundle 工具不受本包 `when` 约束（待办 T-11）。

### 1.8 关键证据

- 入口/装配：`kernel/src/plugin.ts:124-244`
- 状态与写入：`kernel/src/kernel/task-store.ts:21-78,216-232`
- 工具：`tools/task-tools.ts:177-419`、`tools/spec-tools.ts:191-227`、`tools/edit-tools.ts:311-340`
- 命令：`commands/contract-sign.ts:64-108,128-219`、`commands/task-contract.ts:60-131`、`commands/task-split-ready.ts:52-102`
- 检查器：`checkers/index.ts:48-236`
- 流程：`kernel/flow.ts:126-347`、`kernel/flow-store.ts:43-104`
- 测试：`tests/checkers.spec.ts`、`tests/contract-sign.spec.ts`、`tests/task-contract.spec.ts`、`tests/task-tools.spec.ts`、`tests/surface.spec.ts`、`tests/proposal-approve-rollback.spec.ts`

## 2. 按维度评审

| 维度 | 判断 | 证据与说明 |
|---|---|---|
| 目标对齐 | 有风险 | 产品目标（契约+证据+可审计收口）与主流程一致；但实现已包含需求提案、原型、AI 自签、流程引擎、云人才等超出 MVP-0 的分支（`prd §8` vs `plugin.ts:168-219`），主流程分叉为正常签约与 split-ready 直进，不再是单一链。 |
| 完整性 | 有问题 | `contracted→implementing`、`implementing→verifying` 只能人手写 YAML（`prd §11:116`）；`task/transition` 事件构造后无持久化点；`task_close` 不校验当前 state，仅靠 `when` 掩码（`task-tools.ts:364-402`）。 |
| 顺序与依赖 | 有风险 | 签名与推进刻意分离是对的；但 `contract_draft` 在 contracted/implementing/verifying 仍可见且无条件覆盖（`surface.ts:52,82,112`；`spec-tools.ts:205-217`），实施中可静默作废签名。`depends_on` 不阻断实际推进。 |
| 数据一致性 | 有问题 | 无数据库、无事务；`/task_bind` 释放+认领写多份 YAML 非原子（`task-bind.ts:91-93`）；`/proposal_approve` 写需求三件套 + 提案靠手工补偿，崩溃窗口无覆盖（`proposal-approve.ts:121-187`）；签名哈希只覆盖契约 6 字段，不覆盖 task 的 scope/evidence（`contract.ts:29-38`）。 |
| 幂等与重复提交 | 有风险 | 签署/推进/认领/收口对重复调用有显式拒绝，良好；但 `/proposal_approve` 若在“需求已落、提案仍 draft”时中断，重试会再建一条需求（`requirement-store.ts:212-219`）；`contract_draft` 无条件覆盖不幂等。 |
| 并发与竞争 | 有风险 | 文件层无锁：`nextTaskId`+`saveTask` 并发可撞号（`task-store.ts:138-145,216-221`）；两会话并发 `/task_bind` 同一任务会互相覆盖认领；`evidence_attach` 按 task 分目录而非 session，可跨会话覆盖同名证据。单机桌面降低概率，但缺机制。 |
| 失败恢复 | 有风险 | 检查器给可行动 hint、失败不改状态、可重试，这是强项；但中间两态手改 YAML 无回滚/审计；`git_commit` 失败保留暂存区；补偿只覆盖写失败不覆盖进程崩溃。 |
| 权限与安全 | 有问题 | 强项：fail-closed、状态×角色、人签命令、allowed_paths、无 push。问题：AI 自签第三闸“评审证据”可被模型用 `evidence_attach` 自写（`sign-gate.ts:17-19` + `edit-tools.ts:310-340`）；当前因 `selfSignContract` 无生产调用者被缓解（`prd §11:114`），一旦接线即成为可伪造闸门；上游 bundle 工具不受 `when` 收放（T-11）。 |
| 用户体验 | 有风险 | 关键路径至少 9 步且含两次手写 YAML；`confirmPlan` 对每条任务串行“签署+推进”，单条失败不阻断其余，设计合理（`plan-discussion.ts:906-970`）；错误文案可读，但手改 YAML 不友好。 |
| 可观测性 | 有风险 | 有：启动日志、`command/run`/`done` 会话日志、`flow.jsonl` 审计、违规明细。缺：常驻的 `task/transition` 事件、任何指标/告警；手写 YAML 的状态变更不可见。 |
| 可验收性 | 信息不足 / 有风险 | PRD §9 只有 4 条 MVP 级验收；测试是按命令/检查器的单元测试，未发现“立项→closed”的全链路真实文件测试，也没有崩溃一致性/并发验收标准。需补充。 |

## 3. 问题清单

| 严重级别 | 问题 | 所在步骤/证据 | 影响 | 建议 | 设计/实现 | 事实/推断 |
|---|---|---|---|---|---|---|
| 高 | 中间两态靠手改 YAML 推进，无工具、无事件、无审计 | 步骤 6/8；`prd §11:116`；`task-store.ts:21-31` | 状态事实不可追溯、易误操作、无法自动恢复 | 增加人机命令，或显式承认不可自动化并补“读取+校验+日志”路径 | 设计（刻意保留） | 事实 |
| 高 | `task/transition` 事件构造后从未落盘 | `task-store.ts:48-78`；`task-contract.ts:121` 丢弃；`task-tools.ts:401` 仅回执 | 状态变更在会话日志和 `.spec` 中都无持久证据 | 由命令把 event 写入会话日志或 `flow.jsonl` | 实现（事件模型未接线） | 事实 |
| 高 | `/proposal_approve` 多文件写入仅手工补偿，崩溃窗口留下半截且重试会重复建需求 | `proposal-approve.ts:121-187`；`requirement-store.ts:212-219`；回滚测试仅覆盖写失败 | 需求与提案不一致、重复需求 | 引入中间态或“提案 ID → 需求 ID”幂等映射，重试先查 | 设计 | 事实 + 推断（崩溃窗口） |
| 中高 | AI 自签第三闸的“评审复核证据”可被模型用 `evidence_attach` 伪造 | `sign-gate.ts:17-19`；`evidence-store.ts:46-48`；`edit-tools.ts:310-340` | 执行器一旦接线，三闸退化为两闸 | 评审证据必须由独立评审会话/命令产出并校验署名 | 设计（当前被“无调用者”缓解） | 事实 + 推断 |
| 中 | `contract_draft` 不校验任务，且在签约/实施/验证态均可无条件覆盖已签契约 | `spec-tools.ts:191-226`；`surface.ts:32-122` | 实施中签名静默作废，P3 到收口才暴露 | 限制为 drafting 态；覆盖已签契约需显式重签确认 | 设计 + 实现 | 事实 |
| 中 | 签名哈希只覆盖契约正文，不覆盖 task 的 scope/evidence/rules | `contract.ts:29-38`；`task-tools.ts:288-311` 的 `update_draft` | 签约后改任务关键字段不触发重签语义 | 把关键字段纳入哈希，或禁止签约后改这些字段 | 设计 | 事实 |
| 中 | `task_close` 不校验 state，依赖 `when` 掩码保证只在 verifying 可见 | `task-tools.ts:364-402`；`task-store.ts:22,24` 允许 drafting/contracted→closed | 陈旧工具面或直调可从非 verifying 关单 | 显式 `if (task.state !== 'verifying')` 拒绝 | 实现 | 事实 |
| 中 | 文件层无锁，编号分配/认领/收口/证据写入存在竞态与丢失更新 | `task-store.ts:138-145,216-221`；`task-bind.ts:91-93` | 撞号、认领互覆、证据被跨会话覆盖 | 单写者串行化或原子写 + 冲突检测 | 设计 + 实现 | 推断（代码无锁） |
| 中 | 流程引擎是建议型、`selfSignContract` 无生产调用者，与“自动推进/自签”口径不一致 | `flow.ts:98-101` STARTABLE_ACTIONS 排除 sign；`prd §11:114`；测试外无调用 | UI 只能标记不能执行；流程承诺落空 | 明确文档为“只建议”，或接执行器并补齐三闸与审计 | 设计（文档/实现漂移） | 事实 |
| 中 | `depends_on` 仅起草时校验，实际开工/推进不拦截 | `task-tools.ts:271-280`；`flow.ts:243-255` | 人手写 YAML 或模型直推可绕过依赖 | 在推进命令中加依赖校验，或明确为软约束并标注 | 实现 | 事实 |
| 低 | 上游 bundle 工具（`read/write/edit/bash/pwsh`）不受本包 `when` 收放，drafting 态仍可能有写代码能力 | `prd §6:57`、`§11:118`；active-context T-11 | S1“未签不能改代码”的前提依赖 profile 禁用配置 | 用 Agent 作用域 `restrict` 覆盖，或确认 profile 已禁用并写死验证 | 设计 | 事实 |
| 低 | `TRANSITIONS` 含 `drafting→closed`、`contracted→closed` 但文档未列且无调用者 | `task-store.ts:22,24` vs `prd §5` | 状态图与文档漂移，维护者误判合法路径 | 对齐文档或从表中移除 | 文档/设计 | 事实 |
| 低 | 验收只到 MVP 粗粒度，缺全链路与崩溃/并发验收 | `prd §9`；测试为按命令单测 | 无法证明端到端主流程正确 | 补 real-file 全链路测试与验收矩阵 | 设计 | 事实 + 信息不足 |

## 4. 主流程设计信息缺口

1. **主流程边界未指定**：本文按“任务五态”理解；若你指的是需求提案流程、原型流程、云人才流程或部署流程，需要重新还原。
2. **中间两态的产品约定**：`contracted→implementing`、`implementing→verifying` 为何坚持手改 YAML、是否接受补命令，文档只说“仍手改”，未给出理由与验收口径。
3. **AI 自签执行器归属**：`selfSignContract` 的调用方、触发时机、是否允许进入 `STARTABLE_ACTIONS`，文档说“属于流程控制执行器”但代码无此执行器。
4. **崩溃一致性的期望语义**：多文件写入要求“全部成功或全部不发生”，还是允许半截并靠人工核对？目前只有写失败补偿，没有进程崩溃规范。
5. **并发模型**：单机单用户桌面场景下，是否承诺同一任务同一时刻只有一个会话推进？`/task_bind` 允许抢占，但任务侧无反向唯一约束。
6. **评审证据的信任模型**：`review*.log` 是否必须由独立评审会话产出？目前仅按文件名前缀+字节数判定，无署名校验要求。
7. **可观测性目标**：是否需要指标/告警，还是仅需会话日志 + `flow.jsonl` 的人工审计？当前无指标层。
8. **上游工具面的实际运行态**：桌面 profile 是否确实禁用了 bundle 的 `edit/bash/pwsh`（决定 drafting 越权风险是否真实存在），需启动配置证据确认。
9. **验收标准**：每个关键步骤（尤其签约推进、实施、验证、收口）的“通过/失败/重试”验收标准未逐条定义。

本文为纯只读评审，未修改任何代码。
