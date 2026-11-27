# LCoder 主流程设计审查（只读）

- 审查日期：2026-11-26
- 审查基线：`lcoder/main`，`5210845de8`（T-335 收口后）
- 审查方式：静态代码与文档阅读；未修改代码，未运行测试或构建
- 审查对象：当前桌面主线的端到端流程「需求 → 评审 → 定稿 → 拆分 → 任务签约/推进 → 实施 → 验收收口 → 需求上线」
- 主要代码面：`packages/lcoder/client`、`packages/lcoder/kernel`、`packages/lcoder/desktop`、`lcoder/desktop-profile.patch.yml`
- 旧客户端 `@maniu/workspace` 只在与主线语义冲突时提及

> 说明：本文是内部审查记录，不是产品文档，也不是 Agent Note。文中“推断”表示基于调用路径或使用方式的判断，需实测确认；“需补充”表示当前代码与文档都无法回答，必须由产品或架构决策。

---

## 目录

1. 结论摘要
2. 审查范围与假设
3. 主流程地图
   - 3.1 名称与触发入口
   - 3.2 参与者与系统边界
   - 3.3 输入、输出、前置条件、后置条件
   - 3.4 步骤序列
   - 3.5 状态流转
   - 3.6 异常分支
   - 3.7 权限与数据隔离
   - 3.8 关键证据
4. 按维度评审
5. 问题清单
6. 主流程设计信息缺口
7. 建议的修复顺序

---

## 1. 结论摘要

主流程的设计意图是成立的：把「需求 → 契约 → 实施 → 证据 → 收口」做成可审计的状态机，并用“人机命令”隔离签署与拍板，用哈希签名防止签后改文。这些是正确的基础。

但当前实现存在三处会让主流程实际走不通或安全边界失效的 P0：

1. **`implementing` / `verifying` 两个状态没有写入口。** 全仓库只有三处 `transition()` 调用，分别写 `closed` 和 `contracted`；任务是“待开发”之后只能靠人手改 YAML。
2. **`file_edit` 可以写 `.spec`。** 模型能直接改任务状态、需求、契约、`automation.yaml`、`roles.yaml`，绕过状态机、签署和检查器。
3. **后台会话不认领目标任务，工具面回落到 `tasks[0]`。** 第一条任务收口后，新建的评审/拆分/架构师会话可能拿到 `closed` 工具面，无法写需求或任务。

在此之上，还有一组 P1：拆分推进门禁用旧字段 `proposal`、`task_draft` 全局按标题去重、文件存储无锁/无原子写、收口 P1 全库检查、实施者可自证收口、敏感文件可被模型读取、契约签后可被重写、评审逐条裁决未持久化。

建议不要把这套流程当作“已经闭环”对外承诺。先修三个 P0，再修拆分门禁与并发，再补收口独立性与审计。

---

## 2. 审查范围与假设

本次按当前桌面主线的端到端流程审查：

```
需求 → 评审 → 定稿 → 拆分 → 任务签约/推进 → 实施 → 验收收口 → 需求上线
```

对应实现是 `@maniu/client` + `@maniu/kernel` + `@maniu/desktop`。云端开通、原型设计、人才库、调度建议只作为边界参与者提及，不展开。

`@maniu/workspace` 里还保留一套旧的拆分/签约流程，但桌面实际加载的是 `@maniu/client`；两套语义不同，本文在“双客户端”问题里单独列出。

如果实际要审查的是另一条流程（例如云端开通或原型交付），需要指出对应设计文档，再按同一模板重做。

---

## 3. 主流程地图

### 3.1 主流程名称和触发入口

**名称**：需求驱动交付主流程。

| 入口 | 位置 | 触发方式 |
|---|---|---|
| 打开项目 | `packages/lcoder/client/src/app.tsx`、`workspace/use-workspaces.ts` | 选择/新建 workspace，创建 scope session |
| 立项 | 需求页“从想法开始” → `intake-wizard.tsx`，preset `maniu-intake` | 后台会话发立项提示词，最多 7 问 |
| 新建需求 | 需求页“+ 新建需求” → `buildRequirementCreatePrompt` | 后台分析师会话生成 `requirement_propose` 提案 |
| 需求修改/评审/定稿 | `requirements.tsx`、`requirement-detail.tsx` | 后台会话 + 人机命令 `/requirement_approve`、`/requirement_review_decide`、`/requirement_release`、`/requirement_close` |
| 拆分任务 | 需求详情“拆分任务” → `requirements.tsx:342-376` | 按 `.spec/flow.yaml` 的 `split` 节点逐岗发起；默认 `maniu-architect` → `maniu-manager` |
| 任务推进/签约 | `tasks.tsx`、`task-detail.tsx` | `/task_assign`、`/contract_sign`、`/task_contract`、`/task_split_ready`、`/task_bind`、`/task_discard` |
| 实施/验收 | 任务详情、对话页 | 模型工具 `file_edit`、`cmd_run`、`evidence_attach`、`deliverable_draft`、`task_close` |
| 流程诊断 | `/flow_status`、`/flow_log` | 只读求值；没有执行器自动推进 |

### 3.2 参与者 / 系统边界

| 参与者 | 职责 | 边界 |
|---|---|---|
| 人（项目所有者/审批人） | 确认需求、签署契约、分配岗位、批准提案、上线/关闭 | 通过人机命令，不经过模型回合 |
| `@maniu/client` | 读 `.spec` 投影、展示、发起后台会话、执行命令 | 浏览器不直接写 `.spec`；`workspaceFiles` 是只读面 |
| 桌面宿主 | `session/create`、`session/prompt`、`commands/execute`、`workspaceFiles`、`agentPresets` | 负责会话与命令通道 |
| `@maniu/kernel` | 工具注册、状态机、文件存储、检查器、角色/流程配置 | `.spec` 的事实源与写入口 |
| 模型/LLM 供应商 | 对话、起草、评审、拆分、实施 | 只能看到当前状态 × 角色允许的工具 |
| 外部云 | 登录、人才库 | 客户端启动门禁的一部分 |
| 本机文件系统 | 仓库 + `.spec` + 证据 | 主事实存储，无数据库 |
| Git | 本地提交，无 push | `git_commit` 只提交指定路径 |
| 原型 Remote/沙箱 | HTML 原型预览与元素级修改 | 旁路能力，不在主状态机内 |

### 3.3 输入、输出、前置条件、后置条件

**输入**：

- 用户的一句话想法或需求描述。
- 仓库现有文档、代码、`.spec` 事实。
- `.spec/flow.yaml`、`automation.yaml`、`roles.yaml`、`project.yaml`。
- 人机命令参数（需求编号、任务编号、岗位 id）。

**输出**：

- `.spec/requirements/<ID>.yaml` + 同名 `.md` + `versions/v<n>.md` + `reviews/R<n>.md`。
- `.spec/proposals/P-<n>.yaml`。
- `.spec/tasks/<ID>.yaml`、`.spec/contracts/<ID>.contract.yaml`。
- `.spec/evidence/<ID>/*.log`、`.spec/deliverables/<ID>.yaml`。
- 本地 git commit（可选）。
- 会话日志（`command/run`、`command/done`、tool 调用）。

**前置条件**：

- 宿主就绪（`host.kind === 'ready'`）。
- 云端已登录；未登录/云端不可用时整个工作台被 gate 挡住（`app.tsx:754-761`）。
- 已选项目 workspace，存在 scope session。
- 模型可用（provider catalog 非空、凭据存在）。
- 角色 preset 已挂载；`.spec` 可以不存在（空看板/立项面）。

**后置条件**：

- 需求进入 `confirmed` / `released` / `closed`。
- 任务进入 `closed`；需求上线要求其关联任务全部 `closed`。
- 契约有合法签名且哈希覆盖当前正文（至少对声明了不可逆项的任务）。
- 收口证据非空、交付索引完整（若任务必须交付）。

### 3.4 步骤序列

| # | 步骤 | 做什么 | 读/写数据 | 外部依赖 |
|---|---|---|---|---|
| 0 | 打开项目 | 选择/创建 workspace，创建 scope session | 读 workspace 注册表、session 列表；写 session | 宿主 IPC、云端登录状态 |
| 1 | 立项/新建需求 | 后台分析师访谈或生成需求提案 | 读仓库文档；写 `requirements/<ID>.yaml|md`、`versions/v1.md` 或 `proposals/P-xx.yaml` | LLM、宿主 session |
| 2 | 草稿修改 | 生成 patch 提案；人批准后原地更新草稿 | 读当前 `.md`；写 `proposals/P-xx.yaml`；批准时写 `.md` | LLM、`/proposal_approve` |
| 3 | 评审 | 评审岗位落报告；人处置轮次；改稿生成新版本 | 读正文；写 `reviews/R<n>.md` + YAML `reviews`；改稿写 `v<n>.md` + YAML | LLM、人机命令 |
| 4 | 定稿 | 人确认需求 | 读正文、评审、`flow.yaml`；写 `state: confirmed`、`approved_version`、快照 | `/requirement_approve` |
| 5 | 拆分任务 | 架构师可选方案；研发经理建任务并写岗位建议 | 读需求、方案、角色；写 `tasks/*.yaml`、`split-plan.yaml` | LLM、宿主后台会话 |
| 6 | 分配/推进 | 人确认岗位；架构师补技术实施细节；推进到 `contracted` | 写 `Task.role`、任务描述；写契约签名；写 `state` | LLM、`/task_assign`、`/contract_sign`、`/task_contract` 或 `/task_split_ready` |
| 7 | 实施 | 开发会话改代码、跑登记命令、挂证据、登记交付 | 读仓库；写仓库文件、`.spec/evidence`、`.spec/deliverables` | LLM、`cmd_run` 子进程、Git |
| 8 | 验收/收口 | 评审角色或开发会话调用 `task_close` | 读规格、契约、证据、交付索引；写 `state: closed`、`closed_at` | 无外部调用 |
| 9 | 上线/关闭 | 人确认需求上线或取消 | 读关联任务；写 `released` / `closed` | `/requirement_release`、`/requirement_close` |

### 3.5 状态流转

#### 需求

| 从 | 到 | 谁触发 | 是否可逆 |
|---|---|---|---|
| `draft` | `confirmed` | 人机命令 `/requirement_approve` | 命令层面不可逆；只能手改 YAML |
| `confirmed` | `released` | 人机命令 `/requirement_release`，要求至少一条关联任务且全部 `closed` | 终态，不可关闭 |
| `draft` / `confirmed` | `closed` | 人机命令 `/requirement_close` | 终态，无 reopen |
| `released` | — | 不可关闭 | 终态 |

#### 方案 / 评审

| 对象 | 状态 | 谁触发 | 可逆性 |
|---|---|---|---|
| 提案 | `draft` → `approved` / `rejected` | 人机命令 | 命令拒绝重复决定；改结论要手改 YAML |
| 评审轮 | 缺省/`pending` → `accepted` / `rejected` | 人机命令或 `requirement_revise` 自动 | 同一轮可再次 `review_decide` 覆盖 |

#### 任务

代码里的合法边（`task-store.ts:21-31`）：

```
drafting     → contracted / closed
contracted   → implementing / drafting / closed
implementing → verifying / contracted
verifying    → closed / implementing
closed       → （终态）
```

但实际写入口只有三处：`task_close`（→ closed）、`task_contract` / `task_split_ready`（→ contracted）。**没有代码写 `implementing` 或 `verifying`。**

| 从 | 到 | 谁触发 | 是否可逆 |
|---|---|---|---|
| `drafting` | `contracted` | 人机命令 `/task_contract` 或 `/task_split_ready` | `contracted → drafting` 图上有边，但没有命令 |
| `contracted` | `implementing` | **无写入口** | 只能手改 YAML |
| `implementing` | `verifying` | **无写入口** | 只能手改 YAML |
| `verifying` | `closed` | 模型工具 `task_close` | 终态，无 reopen |
| `verifying` | `implementing` | **无写入口** | 只能手改 YAML |
| `drafting` | `closed` | 图中允许，但无命令 | 只能手改 YAML |

### 3.6 异常分支

| 分支 | 当前行为 | 证据 |
|---|---|---|
| 工具参数/业务校验失败 | 抛错，模型看到错误文本；命令返回 `{kind:'error'}` | `requirement-tools.ts`、`task-tools.ts` 各 execute |
| 后台会话报错/提前结束 | UI watch 在轮询中判 `error` / `ended`，两次宽限后标失败 | `requirements.tsx:967-1046` |
| 后台操作超时 | 默认 5 分钟；仍有活跃输出或等待用户回答时延长 | `requirements.tsx:51-53,999-1007` |
| 拆分超时 | 旧流程 180 秒；失败卡保留已拆出的任务 | `workspace/.../requirement-split.ts:27,304-317` |
| 部分拆分 | 不整体回滚；已落盘任务保留，用户重试 | 同上 |
| 多文件写入失败 | create/revise/review/approve 有补偿清理；但写盘本身不是原子操作 | `requirement-store.ts:212-259,343-380,525-576` |
| 提案批准写失败 | 回滚需求改动；回滚也失败则报“人工核对” | `proposal-approve.ts:121-187,247-258` |
| 契约签署后正文被改 | P3 用复算哈希判签名失效 | `checkers/index.ts:144-151` |
| 取消 | 旧 `runRequirementSplit` 有 `AbortSignal`；新客户端后台操作没有显式取消/续跑 | `requirement-split.ts:240-243`；`requirements.tsx` |
| 重试 | 基本靠用户重新点；`task_draft` 有标题去重，`task_split_ready` 状态幂等 | 各命令的 state 检查 |
| 外部调用失败 | 云端 gate、模型会话、`cmd_run` 子进程失败都直接反映在 UI/工具错误 | `app.tsx`、`edit-tools.ts` |

### 3.7 权限与数据隔离

**已有的边界**：

- 工具面 = `SURFACE[任务状态] ∩ ROLE_TOOLS[角色]`，allow-list，fail-closed；`when` 每个 model step 求值一次（`surface.ts`、`plugin.ts:184-190`）。
- `contract_sign`、`task_contract`、`task_assign`、`task_bind`、`task_split_ready`、`proposal_approve`、`proposal_reject`、`requirement_approve`、`requirement_release`、`requirement_close`、`requirement_review_decide`、`flow_save`、`agent_bind` 只进命令面，不进模型工具面（`plugin.ts:199-224`）。
- `file_edit` 只接受仓库内相对路径，`allowed_paths` 非空时按前缀拦（`edit-tools.ts:66-76,136-147`）。
- `cmd_run` 只接受 `.spec/env.yaml` 登记且 `exec: ai-auto` 的命令（`edit-tools.ts:273-307`）。
- `evidence_attach` 只写 `.spec/evidence/<task>`，文件名白名单（`edit-tools.ts:310-338`）。
- `task_bind` 一条会话只认领一条任务，释放旧认领（`task-bind.ts:85-93`）。
- 规格根按 `session.header.cwd/.spec` 解析，UI 与工具共用同一来源（`spec-root.ts:44-47`）。

**缺口**：

- `file_edit` 的根是仓库根，没有排除 `.spec`，因此模型可写任务状态、需求、契约、`automation.yaml`、`roles.yaml`、`flow.yaml`（`plugin.ts:134,179`；`edit-tools.ts:263-269`）。
- `file_read` 可读 `.spec/local.yaml`，但 UI 文案宣称敏感值“不进模型”（`spec/load.ts:192-194`；`locale-*.ts:986-990`）。
- `Task.role` 在 kernel 的会话绑定/工具面中没有被校验；旧 workspace 的 `scheduling.ts` 只做建议。文档所说“分配是硬约束”在新主线不成立。
- `task_close`、`evidence_attach`、`task_draft`、`contract_draft` 都接受任意 task id，不要求等于当前会话认领的任务。

### 3.8 关键证据

**入口/界面**

- `packages/lcoder/client/src/app.tsx:53-80`（页面导航）、`:552-613`（后台会话创建/发送）、`:754-761`（云端 gate）。
- `packages/lcoder/client/src/pages/requirements.tsx:51-53`（轮询/超时）、`:342-376`（拆分提示词）、`:940-1050`（后台操作轮询）。
- `packages/lcoder/client/src/pages/task-detail.tsx:583,771`（`/task_split_ready`）、`:1108-1215`（只有 drafting 与签约按钮）。
- `packages/lcoder/client/src/intake/prompts.ts:229-277`（研发经理拆分提示词）。

**内核状态与存储**

- `packages/lcoder/kernel/src/kernel/task-store.ts:21-31,65-78,216-256`。
- `packages/lcoder/kernel/src/kernel/requirement-store.ts:212-259,343-380,525-576,715-740,936-1008`。
- `packages/lcoder/kernel/src/kernel/proposal-store.ts:38-68`。
- `packages/lcoder/kernel/src/kernel/contract.ts:29-73`。
- `packages/lcoder/kernel/src/kernel/evidence-store.ts:26-47`。

**门禁/检查器**

- `packages/lcoder/kernel/src/checkers/index.ts:48-76`（P1）、`:99-154`（P3）、`:164-187`（P4）、`:201-235`（D1）。
- `packages/lcoder/kernel/src/tools/task-tools.ts:355-416`（`task_close`）。
- `packages/lcoder/kernel/src/commands/task-split-ready.ts:74-92`。
- `packages/lcoder/kernel/src/commands/contract-sign.ts:94-105,128-219`。
- `packages/lcoder/kernel/src/commands/requirement-approve.ts:89-135`。
- `packages/lcoder/kernel/src/commands/requirement-release.ts:80-101`。
- `packages/lcoder/kernel/src/commands/requirement-close.ts:81-92`。

**测试**

- `packages/lcoder/kernel/tests/task-split-ready.spec.ts`
- `packages/lcoder/kernel/tests/requirement-commands.spec.ts`
- `packages/lcoder/kernel/tests/proposal-approve-rollback.spec.ts`
- `packages/lcoder/kernel/tests/surface.spec.ts`
- `packages/lcoder/kernel/tests/edit-tools.spec.ts`
- `packages/lcoder/client/tests/requirements-flow.client.spec.tsx`
- `packages/lcoder/client/tests/requirement-gate.client.spec.ts`
- `packages/lcoder/client/tests/task-detail.client.spec.tsx`

---

## 4. 按维度评审

### 4.1 目标对齐：有风险

主流程的核心目标——需求、契约、证据、收口可审计——是成立的，状态机 + 人机命令 + 哈希签名 + 检查器的组合方向正确。

但有三处对齐风险：

- 主流程的中间段没有产品入口。实现态/验收态只能手改 YAML，和“工作台驱动交付”的目标不一致；`docs/prd-and-design.md` §11 也承认这一点。
- PRD/MVP 口径落后于代码。PRD §8 仍把“工作台推进任务状态”“权限模型”列为 out of scope，但代码已经有角色、流程配置、需求状态机、云端、人才库、原型、调度。当前 scope 实际由 `docs/tasks.yaml` 决定，PRD 不再是当前事实源。
- 存在非 MVP 步骤挤进主路径。云端登录是启动硬门禁；默认拆分节点包含架构师和研发经理两岗；原型/人才库/办公室是旁路，但都增加了主流程的心智负担。是否属于 MVP 需要产品确认。

### 4.2 完整性：有问题

明确存在“入口无出口”和“状态死角”：

- `contracted → implementing`、`implementing → verifying` 没有写入口。全仓库只有三处 `transition()` 调用：`task_close`、`task_contract`、`task_split_ready`。没有命令或工具写 `implementing` / `verifying`。
- `task_close` 在 `implementing` 不可见，只在 `verifying` 可见。因此不手改 YAML 就无法进入可收口状态。
- `verifying → implementing` 也没有写入口。验收不过时只能手改。
- `contracted → drafting` 图上有边，没有命令。
- `drafting → closed` 图上有边，没有命令。
- 需求没有 reopen 路径。`confirmed`、`released`、`closed` 都不能回到 `draft`；误确认只能靠手改或新开需求。
- `requirement_close` 不检查在途任务。已确认需求可以在任务未收口时关闭，留下孤儿任务。
- 文档声称有 `blocked / cancelled` 任务态，代码只有 5 态。`lcoder/product-report-current.md:20` 与 `schema/spec.ts:105-112` 不一致。

### 4.3 顺序与依赖：有风险

正常顺序大体成立：评审 → 处置 → 过审 → 拆分 → 分配 → 推进。但有几个顺序/依赖问题：

- 后台会话不认领任务，工具面回落到 `tasks[0]`。这是最隐蔽的顺序问题：任务按 id 排序，T-01 收口后，新建的评审/拆分/架构师会话会拿到 `closed` 工具面，写不了需求或任务。
- 拆分推进门禁用旧字段 `proposal`。需求拆出的任务通常只写 `requirement`，`/task_split_ready` 会拒绝。
- `task_draft` 不校验需求已确认，`task_split_ready` 也不校验。只有 `requirement_split_plan` 检查 `confirmed`。因此“确认需求后才能拆任务”实际上不是硬约束。
- `task_draft` 全局按标题去重。不同需求下的同名任务会被误判为重复，返回别的任务。
- 架构师补技术细节在 `task_split_ready` 之前，但该会话没有绑定目标任务。如果目标任务不是 `tasks[0]`，它可能改错任务或改不动。

### 4.4 数据一致性：有问题

`.spec` 是文件存储，没有数据库事务，也没有跨文件原子性：

- 所有 YAML 都是 `writeFileSync` 直接覆盖。没有 temp + rename，没有 fsync，没有写锁。进程崩溃或断电可能留下截断的 YAML。
- 需求起草是三次写：正文 → v1 快照 → YAML。有补偿清理，但清理本身也可能失败；如果崩溃在写正文之后，会留下没有 YAML 的 `.md`，`createRequirement` 之后会认为编号被占用，形成永久阻塞。
- 提案批准是“先写需求，再写提案”。有回滚逻辑，但仍然是补偿事务，不是原子事务；两个文件之间崩溃会留下“需求已落、提案还是 draft”或反过来。
- 并发写同一任务会丢更新。`task_assign`、`task_contract`、`task_bind`、`contract_sign` 都是“读整个 YAML → 改一个字段 → 整体覆盖”。两个会话同时操作时，后写者覆盖前写者。
- 编号分配是读后写。`nextTaskId`、`nextRequirementId`、`nextProposalId`、评审轮号都可能并发取到同一个号；没有 `O_EXCL` 或锁。

### 4.5 幂等与重复提交：有风险

- 状态机命令大多有幂等保护：重复 `/task_contract`、`/requirement_approve`、`/requirement_release` 会因状态不符被拒绝；`contract_sign` 对同一哈希的重复人签会拒绝。
- `/proposal_approve` 的并发重复提交不安全。两个调用可以同时读到 `decision: draft`，各自创建需求，最后都写 `approved`，产生两条同内容需求。顺序调用第二次会被 `decision !== draft` 拦住，但并发窗口存在。
- 模型侧写入没有幂等键。`requirement_draft`、`requirement_propose`、`requirement_split_plan` 都是“算下一个号/覆盖文件”，重试会新增或覆盖。
- `evidence_attach` 覆盖同名证据，重跑会丢掉上一次结果；没有 run id、命令 id、退出码、时间。
- `task_draft` 的标题去重是全局的，不是幂等，而是“误判重复”。

### 4.6 并发与竞争：有问题

产品设计 D9 是“一个 workspace 多个会话并行”，但存储层没有相应的并发控制：

- 同一任务：`task_assign` / `task_contract` / `task_bind` / `contract_sign` 互相覆盖字段。
- 同一需求：两个评审会话可能同时算出 R1，一个报告覆盖另一个；YAML 里只留一轮。
- 同一编号空间：两个 `task_draft` / `requirement_propose` 同时取下一个号，一个文件覆盖另一个。
- UI 的 `watches` 只防同一窗口内的重复点击，不防两个窗口、两个进程或后台会话与人工命令并发。

### 4.7 失败恢复：有风险

好的部分：后台操作有失败卡、超时、重试；拆分失败保留已落盘任务；提案批准有回滚；契约哈希能发现“签后改文”。

不足：

- 没有取消/续跑。新客户端后台操作只有超时判失败；用户不能取消，也不能从已落盘的部分继续（只能重新发起）。
- 5 分钟超时可能误报。长评审、慢模型、等待用户回答的边界靠“活跃输出/待答问题”延长，但模型长时间思考时可能被当成失败。
- 崩溃恢复没有设计。没有启动时的孤儿文件扫描、临时文件清理、半截 YAML 修复。
- 失败后的手工修复成本高。例如需求正文已写、YAML 没写时，用户需要自己判断删哪个文件；任务状态卡住时需要手改 YAML。
- `cmd_run` 在 Windows 上超时只杀 shell，孙进程可能残留（`edit-tools.ts:45-49` 的注释已承认）。

### 4.8 权限与安全：有问题

这是最需要优先处理的一组：

- 模型可以写 `.spec`。`file_edit` 的根是仓库根，`.spec` 在仓库根下；`allowed_paths` 为空时不设限。模型可以直接改任务状态、需求状态、契约、`automation.yaml`、`roles.yaml`，绕过所有命令和状态机。
- 模型可以读 `.spec/local.yaml`。UI 文案说敏感值“不进模型”，但 `file_read` 没有排除；模型可以把本机密码/令牌读进上下文。
- 角色分配不是硬约束。`Task.role` 只被读侧展示和旧 workspace 的建议函数使用；`task_bind` 不校验会话角色与任务岗位是否匹配。文档 D11 的“硬约束”在新主线没有落地。
- 任务级工具不绑定任务。`task_close`、`evidence_attach`、`task_draft`、`contract_draft` 接受任意 task id；一个会话可以给别的任务挂证据或收口。
- 实施者可以自己收口。`dev` 角色的工具表包含 `task_close`，`verifying` 状态面也包含 `task_close`；证据由模型通过 `evidence_attach` 自由撰写，P4 只检查非空。这削弱了“独立评审”的初衷。
- S 级补丁的升级护栏是模型自报。`requirement_amend` 的 `affected_files`、`irreversible`、`schema_or_permission_change` 都由模型传入；传空数组/`false` 就绕过护栏，直接改已确认正文。
- 契约可在签署后被重写。`contract_draft` 在 `contracted` / `implementing` / `verifying` 都可见，且不检查签名状态；模型可以覆盖契约正文让签名失效，但任务状态不变，继续实施。
- 云端登录是硬门禁。云端不可用时本地工作台完全打不开；这是外部依赖，也是一种可用性风险。

### 4.9 用户体验：有问题

- 关键路径过长且不透明。用户要经历：项目 → 立项/新建 → 草稿修改 → 评审 → 逐条裁决 → 定稿 → 拆分 → 逐个确认岗位 → 确认推进 → 架构师补细节 → 签约 → 认领会话 → 开发 → 验收 → 上线。中间还有“手改 YAML”这种界面外步骤。
- 任务详情只对 `drafting` 提供推进按钮。进入 `contracted` 后，界面只剩“签署契约/认领/确认签约”，没有“开始开发”“提交验收”“收口”。用户不知道下一步该做什么。
- 过审/上线没有二次确认。需求详情直接 `execute` 命令；`confirmed` / `released` 都是终态，误点后只能手改或新开需求。
- 失败提示有的可行动，有的不可行动。命令错误通常带下一步；但超时/会话结束只给“失败”，用户需要自己判断是重试、改提示词还是检查凭据。
- 概念暴露过多。契约、签署、认领、P1/P3/P4、岗位、轨、方案、提案、版本、评审轮次同时出现在主路径上，对非工程用户不友好。

### 4.10 可观测性：有风险

- 需求侧有较好的持久化历史：版本快照、评审轮次、审批时刻、`approved_version`、提案决定。
- 任务侧没有状态历史。`transition()` 返回的 `task/transition` 事件只回给模型，不落盘；`Task` 只有 `closed_at`。谁在何时把任务从 `contracted` 推到 `implementing`，无法从 `.spec` 回答；手改 YAML 更无记录。
- 命令有会话日志（`command/run` / `command/done`），但任务文件本身没有 actor/reason。
- 没有指标/告警。桌面应用可以接受，但“主流程卡住”只能靠用户发现。
- 证据没有结构化元数据：没有命令 id、退出码、耗时、commit、环境。收口时只能看“非空”。

### 4.11 可验收性：有风险

- 需求过审/上线有客观门禁：至少一轮评审、未决轮次、正文非空、流程岗位配齐、关联任务全部收口。
- 拆分完成没有客观验收标准：UI 主要看“新任务出现 + 会话结束”或“split-plan 时间戳变化”；没有要求必须有岗位建议、每条任务必须有轨（旧流程要求轨，新客户端部分路径不要求）。
- 收口检查器没有校验契约的 `acceptance` / `fail_if` / `not_change`。只校验 P1 条目落点、P3 签名/不可逆、P4 证据非空、D1 交付索引。也就是说，“契约里写的验收标准”不是机器验收的一部分。
- 证据是自由文本。模型可以写一段“测试通过”，P4 就通过；没有绑定实际命令输出。
- `task_close` 的 P1 是全库检查，不是本任务检查；一个无关条目的绑定坏了，所有任务都收不了口。

---

## 5. 问题清单

> 级别：P0 = 主流程走不通或安全边界失效；P1 = 高概率造成错误/绕过；P2 = 中；P3 = 低。

| 严重级别 | 问题 | 所在步骤/证据 | 影响 | 建议 | 设计/实现 | 事实/推断 |
|---|---|---|---|---|---|---|
| P0 | 实施/验收两态没有写入口 | `task-store.ts:21-31` 定义边；全仓库只有 `task-tools.ts:401`、`task-contract.ts:121`、`task-split-ready.ts:91` 调用 `transition()`；`client/task-detail.tsx:1108-1215` 只有 drafting/签约按钮；PRD §11 承认手改 YAML | 任务停在 `contracted`，`task_close` 在 `implementing` 不可见，证据链无法闭环 | 增加人机 `/task_start`、`/task_verify`（或统一 `/task_advance` 按图校验），UI 加对应按钮；补状态快照/e2e | 设计 | 事实 |
| P0 | `file_edit` 可写 `.spec` | `edit-tools.ts:263-269`；`plugin.ts:134,179`；`resolveInsideRoot` 只拦仓库外 | 模型可改任务状态、需求、契约、automation/roles，绕过全部门禁 | `file_edit` 拒绝 `.spec`（白名单仅附件等），或 `.spec` 只允许专用工具写；加拒绝测试 | 设计/安全 | 事实 |
| P0 | 后台会话未认领任务，工具面取 `tasks[0]` | `task-store.ts:246-256`；`app.tsx:552-613` 无 `/task_bind`；profile 无 `taskId` | T-01 收口后，新建评审/拆分/架构师会话拿到 `closed` 面，无法写需求/任务；多任务时按错任务装面 | 创建会话时写 taskId/需求上下文并立即绑定；用“T-01 closed + 新需求”做 e2e | 设计/实现 | 事实（机制）/推断（触发面） |
| P1 | 拆分推进用 `proposal`，需求拆分只写 `requirement` | `task-split-ready.ts:80-88`；`task-tools.ts:269,324`；`intake/prompts.ts:238,261`；`task-detail.tsx:583,771` | 只回指 requirement 的合法拆分任务点“确认推进”必失败 | 接受 `task.requirement` 并校验需求 `confirmed`；proposal 仅兼容旧数据；补 requirement-only 测试 | 实现 | 事实 |
| P1 | `task_draft` 全局按标题去重 | `task-tools.ts:220-238`；`task-store.ts:207-210` | 不同需求/轨的同名任务被误判重复，返回别的任务，拆分缺任务或错链 | 去重限定在同 requirement/track，或要求显式 task_id；补跨需求同名测试 | 设计 | 事实 |
| P1 | 无锁、无原子写、无事务 | `task-store.ts:216-221`；`requirement-store.ts:129-144`；`proposal-store.ts:63-68`；`next*Id` 读后写；`reviseRequirement` 读改写 | 并行会话同号覆盖、丢更新、半写；崩溃留半截 | 按规格根串行化写队列/文件锁；temp+rename；版本号/CAS；启动修复孤儿文件 | 设计 | 事实 |
| P1 | `task_close` 的 P1 是全库检查 | `task-tools.ts:375-383`；`checkers/index.ts:48-76` | 任一无关 confirmed 条目缺落点，所有任务都不能收口 | P1 限定到 `task.rules`，全库一致性另设项目级 gate；补隔离测试 | 设计（可能刻意） | 事实（行为）/推断（影响） |
| P1 | 实施者可自证收口 | `surface.ts:196-215`（dev 含 `task_close`）；`verifying` 面含 `task_close`；`edit-tools.ts:310-338`；P4 只看非空 | 开发者自己写证据并关自己的任务；契约 acceptance/fail_if 不参与判定 | 收口只给 review/独立角色，或要求独立 reviewer 证据；证据绑定命令/退出码/commit；验收标准纳入检查 | 设计 | 事实 |
| P1 | `.spec/local.yaml` 可被模型读 | `edit-tools.ts:154-180`；`spec/load.ts:192-194`；`locale-*.ts:986-990` 宣称“不进模型” | 数据库密码等本机敏感值可进入模型上下文 | `file_read` 拒绝 `local.yaml`/密钥路径；只允许 UI 读取；改文案或实现 | 设计/安全 | 事实 |
| P1 | 契约可在签署后被重写 | `spec-tools.ts:191-227` 无状态检查；`surface.ts` 在 contracted/implementing/verifying 均暴露 `contract_draft`；P3 只看 hash | 模型改契约正文使签名失效，任务仍继续实施，人类看不到阻断 | `contract_draft` 仅 drafting；签后改写必须走“作废→重签”；UI 提示 | 设计 | 事实 |
| P1 | 并发 `/proposal_approve` 可生成重复需求 | `proposal-approve.ts:83-105,121-149`；`createRequirement` 分配下号；无锁 | 双击/两窗口同时批准，可能生成两条同内容需求 | 锁/事务/原子抢占 `decision`；幂等键；补并发测试 | 设计/实现 | 推断（并发窗口） |
| P1 | 评审逐条裁决未持久化，整轮自动 accepted | `requirement-store.ts:367-371`；`intake/prompts.ts:529-580`；`requirement-review-decide.ts:109-130` | 用户拒绝的条目在 YAML 里仍显示“采纳”；审计无法复原真实决定 | 持久化逐条 verdict；`requirement_revise` 只应用 accepted；approve 校验 accepted 轮有版本 | 设计 | 事实 |
| P1 | 拆分/推进不校验需求已确认 | `task-tools.ts:98-107` 只查存在；`task-split-ready.ts:80-88` 只看 proposal/role；只有 `requirement-tools.ts:750` 查 confirmed | 起草态需求的拆分任务可被推进到 contracted，跳过定稿门禁 | `task_draft`/`task_split_ready` 校验需求状态；补测试 | 设计 | 事实 |
| P2 | S 级补丁升级护栏靠模型自报 | `requirement-tools.ts:830-855`；`evaluateAmendEscalation` 只读入参，无 diff/文件核验 | 传空数组/`false` 即可绕过不可逆、3 文件、schema 限制 | 从实际 diff/命令结果推导 affected_files；高风险变更强制 M/L；审批留痕 | 设计 | 事实 |
| P2 | `requirement_close` 不检查在途任务 | `requirement-close.ts:81-92` | 关闭需求后任务仍可开发/收口，形成孤儿；与上线口径不一致 | 关闭时列出并阻断在途任务，或显式级联/迁移 | 设计 | 事实 |
| P2 | 过审/上线不可逆但无二次确认 | `requirement-detail.tsx:846,861` 直接 `execute` | 误点进入 confirmed/released，无 reopen | 加确认弹窗/影响面提示；明确“基于此版本新建”而非回退 | 设计（UX） | 事实（无确认）/推断（误点） |
| P2 | 任务状态历史不落盘 | `task-store.ts:65-78` 只返回事件；`task-tools.ts:400-415` 只回给模型；`Task` 只有 `closed_at` | 无法回答“谁何时把任务从 A 推到 B”；手改 YAML 不可见 | 追加 `.spec/evidence/<task>/transitions.jsonl` 或 session event；记录 actor/command/reason | 设计 | 事实 |
| P2 | 双客户端/双流程语义 | `window.ts:28-29` 加载 `@maniu/client`；`desktop-profile.patch.yml:710-713` 仍挂 `@maniu/workspace`；`workspace/.../requirement-split.ts:5-9` 不走 `task_split_ready`，`client/task-detail.tsx:583,771` 走 | 两套拆分/签约语义、两套测试与心智，升级时漂移 | 明确唯一主线；旧包下线或 feature flag；共享 flow 纯函数 | 设计/架构 | 事实 |
| P2 | `canModifyDraft` 用版本号比评审轮次 | `client/pages/requirement-gate.ts:117`：`versions.some(version => version.n > latest.round)` | 多轮 rejected/无版本递增等序列下，明明有新版本仍禁用“修改需求” | 改为比较 `applied_version` 或时间戳；补边界测试 | 实现 | 事实 |
| P2 | 5 分钟超时/无取消/无续跑 | `requirements.tsx:51-53,940-1050`；旧 `requirement-split.ts:27` 180 秒 | 长评审/慢模型被误报失败；用户需重发；部分写入仍在 | 可配置超时；增加取消/继续；失败卡保留 session 与已落盘产物 | 设计（UX/实现） | 事实 |
| P3 | 证据覆盖写、无命令/退出码 | `edit-tools.ts:327-330` | 重跑覆盖旧证据；证据可由模型自由撰写，验收不可复核 | 按 run id 追加；记录 command id、exit code、时间、hash | 设计 | 事实 |
| P3 | 云端登录是硬门禁 | `app.tsx:754-761,802-823` | 云端不可用时本地工作台完全打不开；与“本地优先”存在张力 | 明确是否必须；提供离线/本地模式或明确错误与重试 | 设计 | 事实（行为）/需产品确认 |

---

## 6. 主流程设计信息缺口

以下不是“我认为应该怎样”，而是当前代码/文档无法回答、需要产品/架构补充的决策点：

1. **哪套客户端是唯一主线？** 桌面实际加载 `@maniu/client`，但 profile 仍挂 `@maniu/workspace`，两套拆分/签约语义不同。需明确是否退休旧包，或什么条件下使用。
2. **`implementing` / `verifying` 到底由谁推进？** 是产品命令、流程执行器，还是明确允许人手改 YAML？当前 PRD 说“手改”，PROJECT-RULES 说“内核是唯一写者”，两者冲突。
3. **是否允许模型写 `.spec`？** 如果允许，允许哪些子路径？如果禁止，`file_edit` 需要排除列表和测试；当前没有。
4. **`.spec/local.yaml` 是否在模型可读范围内？** UI 文案说“不进模型”，代码没有拦。需明确安全承诺。
5. **`Task.role` 是硬约束还是建议？** 新主线没有按角色拒绝会话；旧 `scheduling.ts` 只做建议。文档 D11 与实现不一致。
6. **谁有权收口？** dev 能否关自己的任务？review 是否是唯一收口角色？证据是否必须由独立 reviewer 挂？
7. **“证据”的最小语义是什么？** 只要非空文本，还是必须绑定命令 id、退出码、时间、commit、环境？当前是前者。
8. **契约的 `acceptance` / `fail_if` 是否参与机器验收？** 当前完全不参与，只参与 P3 签名。
9. **需求关闭时在途任务怎么办？** 阻断、级联关闭、迁移到新需求，还是允许孤儿？当前允许孤儿。
10. **`approved_version` 在 S 级补丁后如何解释？** `requirement_amend` 保持 confirmed、不增版本，`approved_version` 不再指向当前正文；这是否可接受？
11. **评审的逐条裁决是否必须持久化？** 当前只持久化整轮 accepted/rejected，逐条采纳/拒绝只在提示词里。
12. **并发模型是什么？** 一个 workspace 是否允许多个写者？如果允许，锁/队列/CAS 方案是什么？当前没有。
13. **后台操作超时/取消/续跑的语义。** 5 分钟是否产品承诺？超时后已落盘部分如何继续？
14. **云端登录是否必须？** 如果本地工作台应离线可用，当前 gate 是阻断性的；如果必须，需明确错误与降级策略。
15. **`blocked` / `cancelled` 是否要落地？** 文档声称有，代码没有；要么实现，要么从文档删除。
16. **流程引擎是“建议”还是“执行器”？** `/flow_status` 只读；`selfSignContract` 没有调用方。若主流程依赖自动推进，需要补执行器和审计。

---

## 7. 建议的修复顺序

如果目标是让主流程真正闭环，建议按这个顺序处理：

1. **先修 P0-1：补 `implementing` / `verifying` 的产品入口**，否则后面的证据/收口都不可达。
2. **再修 P0-2：禁止 `file_edit` 写 `.spec`**，否则所有状态机/签署门禁都可以被绕过。
3. **再修 P0-3：会话创建时绑定目标任务/需求**，否则多任务场景下工具面会按错对象装配。
4. **然后处理 P1 的拆分门禁（requirement vs proposal、需求 confirmed 校验）和标题去重**，这是最容易在真实拆分中复现的路径错误。
5. **最后做并发/原子写与收口独立性**：文件锁、temp+rename、独立评审、证据结构化。这些是长期正确性，不是单次演示能暴露的。

**总体判断**：主流程的“设计意图”是成立的，状态机、人机命令隔离、哈希签名、补偿回滚都是好基础；但当前实现存在三处会让主流程实际走不通或边界失效的 P0，以及一组高概率的并发/门禁问题。建议不要把它当成“已经闭环”的流程对外承诺，先把 P0 和拆分门禁修掉，再补并发与审计。
