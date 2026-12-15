# Maniu 项目规则（PROJECT-RULES）

[English](PROJECT-RULES.md) | 中文

> 本文件是 Maniu 项目规则的唯一权威正文。`docs/PROJECT-RULES.md` 是保留原路径的同步英文镜像与兼容入口，非权威；两者不一致时以本文件为准。变更前的英文原文见 `maniu/docs/archive/engineering/PROJECT-RULES.en-original.md`。

> 本文件记录慢牛项目自有约束及其落点。通用纪律（红线、任务分级、提交纪律）由 dev-flow 的 `task-flow` 技能定义；本文只记录项目自有约束及其落点。

## 0. 项目快照（动工前先读）

- **产品**：Maniu，面向 Windows 与 macOS 桌面的规格驱动开发工作台，把 `.spec` 规格库、任务状态机与 agent 工具面控制打包成 DeepSeek Harness 插件层。
- **技术栈**：TypeScript (ESM) · Node ≥24.9 · pnpm workspaces · Cordis · React 19 · XState v5 · Zustand v5 · TanStack Query v5
- **基线**见[锁定的 DSH 包版本与上游提交](../packages/maniu/desktop/src/engine.ts)。
- **当前主线**：`lcoder/main` 上的桌面客户端与 Maniu 插件层；当前引擎基线与待办见 [UPSTREAM-BASELINE.md](../maniu/UPSTREAM-BASELINE.md) 与 `docs/tasks.yaml`
- **命名**采用 `@maniu/kernel`、`@maniu/client` 和 `@maniu/desktop`，主分支为 `lcoder/main`。
- **架构**：[UPSTREAM-BASELINE.md](../maniu/UPSTREAM-BASELINE.md)（上游关系与接触面）、`docs/architecture.md`（上游架构）

## 1. 硬红线（项目自有 · 永不可违）

- 🚫 不得修改任何上游文件。确需修改时，先把该文件加入 [contact-surface.txt](../maniu/contact-surface.txt)，并在 [UPSTREAM-BASELINE.md](../maniu/UPSTREAM-BASELINE.md) §3 记录改了什么、为什么。
- 🚫 `.spec` 下的任务与规格 YAML 是 **Maniu 产品数据**的唯一事实源；UI 只读它，状态机决策永不落在 UI 里。它不是本仓的开发任务账本。内核是唯一写入方：模型可以通过 `task_draft` 提交 `drafting` 任务，通过 `spec_draft` 创建 `draft` 规格条目，通过 `project_draft` 写入 `.spec/project.yaml`，通过 `proposal_draft` 记录 `draft` 提案，或通过 `requirement_propose` 提交 `draft` 需求变更提案；但不得推进任务状态、签署契约、批准或驳回提案、写入流程配置，也不得编辑已存在的规格条目。
- 🚫 目标平台是 Windows 与 macOS 桌面；按平台处理路径——Windows 盘符、反斜杠与大小写不敏感比较，macOS 用 POSIX 分隔符，且默认大小写不敏感的卷要先经原生 real path 规范化再比较。
- 🚫 `contract_sign`、`task_bind`、`task_contract`、`task_assign`、`task_split_ready`、`proposal_approve`、`proposal_reject` 与 `flow_save` 永不注册为模型工具：它们分别用于签署契约、把任务认领给某个会话、把已签署任务从 `drafting` 推进到 `contracted`、给任务分派岗位角色、让带角色的拆分任务以需求文档为契约依据直接进入 `contracted`、接受提案（把其 `requirement_change` 载荷并入需求正文）、驳回提案、写入项目流程配置。只有人才能调用它们。**签署也可在三个补偿门禁下委托给 AI，由用户于 2026-11-06 决定**：`.spec/automation.yaml` 中的 `sign: auto`、`Task.scope.irreversible` 为空、该契约的评审证据（`review*.log`）非空。三条必须同时成立；agent 签署会记录 `by: agent`、其 `actor` 预设，以及授权策略的路径、哈希与时间。含任何不可逆条目的任务始终由人签署——P3 会驳回所有门禁不成立的 agent 签名，并使哈希不再覆盖契约正文的签名失效。
- 🚫 `.spec/automation.yaml` 永不承载外部不可逆动作。`push`、部署、改注册表与外部环境变更始终由人执行；schema 会拒绝这类键，而不是忽略它们。
- 🚫 Git 最远只到本地提交。`git_commit` 只暂存传给它的路径，永不 amend、也不跳过 hooks；**没有 push 工具，`cmd_run` 的注册面里也没有 `git push`**——发布始终是人的动作，`git reset --hard` 与任何 force 操作同样如此。
- 🚫 部署只能由人触发。`/deploy` 只执行 `.spec/env.yaml` 中 `exec` 为 `human` 的那一条命令，并把输出归档为证据；`deploy` 永不是模型工具，而注册为 `ai-auto` 或 `ai-confirm` 的命令仍走 `cmd_run` 与审批。
- 🚫 `Task.scope.allowed_paths` 是 `file_edit` 的硬门禁：任务一旦声明范围，越界写入一律拒绝。空列表，或会话背后没有任务，表示没有额外限制——对运维与开发一视同仁，这道门禁是代码而不是提示词。
- 🚫 优先新增而非修改；上游改动只碰装配层（patch 层、聚合 tsconfig），绝不碰组件内部。
- 🚫 每个新接触点都必须人工评审；`upstream-diff.sh` 只报告冲突，无法判断改动有多深。
- ✅ 每个规格条目都需要来源与代码绑定；没有来源的条目不得为 `confirmed`。

## 1.1 前端状态分层（硬约束）

- **只读异步查询（IPC / 文件 / 云端）必须使用 TanStack Query v5**（`useQuery` 加 `packages/maniu/client/src/state/query-keys.ts` 中的键）。不要再新增 `useEffect` + `let disposed/active = true` 的手写拉取循环或手写 `Map` 缓存。
- **跨组件共享状态与宿主事件镜像**（`onEvent` / `onPendingInteractions` 之类）必须放进 Zustand v5 store（`packages/maniu/client/src/state/*-store.ts`）。不要再新增 `xxxRef.current = xxx` 来绕开过期闭包。
- **流式、多阶段或对顺序敏感的生命周期**必须建模为 XState v5 状态机（`*-machine.ts`），并配不依赖 DOM 的状态机单测。不要用多个布尔 `useState` 加 `useEffect` 拼状态机。
- 棘轮门禁：`maniu/scripts/verify-client-state-ratchet.mjs` 锁死 `packages/maniu/client/src` 的 `useEffect`/`useRef` 水位（当前 218/58，只降不升），并拦截绕过 `state/pending-store.ts`、`state/sessions-store.ts` 的直接订阅；快车道 `fast-check -Scope client` 会在 oxlint 之后执行它。

## 2. 目录放置

| 你要创建什么 | 放到哪里 |
|---|---|
| 规格条目 | `.spec/spec/rules.yaml` |
| 状态机定义 | `.spec/spec/states/*.yaml` |
| 产品任务数据（Maniu 运行时） | `.spec/tasks/T-xx.yaml` |
| 产品任务契约 | `.spec/contracts/<ID>.contract.yaml` |
| 产品自动化策略（逐动作开关、停止条件、任务范围） | `.spec/automation.yaml` |
| 常驻调度会话（每仓一个调度会话与一个流程控制会话） | `.spec/agents.yaml`（`schedulerSession`、`flowSession`） |
| 岗位名册（继承内置能力上限的轻量角色） | `.spec/roles.yaml` |
| 流程配置（内置节点、逐节点角色与节点内自动推进；人写，缺失时回退预设，保存与读取时校验节点能力） | `.spec/flow.yaml` |
| 产品提案（选项、推荐、决策） | `.spec/proposals/P-<nn>.yaml`；任务用 `proposal:` 指回 |
| 产品任务证据 | `.spec/evidence/<ID>/<name>.log` |
| 验收命令与环境 | `.spec/env.yaml`；敏感值放 `.spec/local.yaml`，该文件不提交 |
| 宿主插件（agent 工具） | `packages/maniu/kernel/src/` |
| 浏览器侧插件（工作台 UI） | `packages/maniu/workspace/src/client/` |
| 二开装配、基线、脚本 | `maniu/` |
| 角色预设（提交的装配源） | `maniu/desktop-profile.patch.yml`；运行副本位于 gitignore 的桌面 home |
| 仓库治理文档 | `docs/PROJECT-RULES.zh.md`（权威）、`docs/PROJECT-RULES.md`（镜像）、`docs/prd-and-design.md`（原位）、`docs/active-context.md`（原位）、`maniu/docs/README.zh.md`（文档地图，中文权威入口） |
| 开发账本（dev-flow） | `docs/tasks.yaml`（人维护，开发进度的唯一事实源） |
| 离线任务板 | `docs/tasks-html/index.html`（由 `docs/tasks.yaml` 生成，永不手改） |
| 包测试 | `packages/maniu/<package>/tests/` |
| 问题排查笔记 | `maniu/PITFALLS.md` |

- 包放在 `packages/<group>/<package>`；`pnpm-workspace.yaml` 只识别 `packages/*/*`。
- 跨包引用只走包名与 exports；永不 import 上游内部路径。

## 3. 工作流（任务分级）

### 任务分级

| 等级 | 范围 | 必需流程 |
|---|---|---|
| A | 契约/架构/规则变更（`!`）、里程碑、发布、上游升级 | 契约确认 → 全链门禁 → 账本登记 → 任务板更新 → 报告清单 |
| B | 普通功能开发（1–3 个文件） | 契约确认（已明确时降级为内部核对）→ 编码 → 门禁 → 任务板一行 |
| C | ≤3 文件的小修，无契约/架构变更 | 修复 → 门禁 → 提交；任务板更新非必需（除非触及里程碑，则按日终/发布批量补）；问题排查笔记可在日终批量补 |

等级对应开发账本 `docs/tasks.yaml` 中的 `grade` 字段。开发进度的唯一事实源是 `docs/tasks.yaml`；`.spec/tasks/*.yaml` 是产品数据。

### 门禁分层与快车道

| 等级 | 工作区 / 窗口 | 合并前 | 合并后 |
|---|---|---|---|
| A | 新 worktree + 新窗口 | build:artifacts、build:check、typecheck、packages/maniu vitest、i18n、文档变更时文档检查、M3 43/43、C4 12/12 | build:check + 定向 vitest；发布前跑一次全量 |
| B | 新 worktree + 新窗口 | build:artifacts、build:check、typecheck、packages/maniu vitest、i18n、文档变更时文档检查 | build:check + 定向 vitest |
| C | 复用热修复窗口，或树干净时的主检出 | 触及包的定向 spec + typecheck；消费构建产物时加 build:check | 仅定向 spec |

- C 级意味着最多三个文件，且不涉及契约、架构、持久化、包边界、宿主面、profile 或云端改动。文件数只是必要条件：即使只改一个文件，只要触及上述任一面，就不能归为 C 级。拿不准就升档。
- 同一条用户消息里的 C 级修复合并成一个任务、一次构建、一次合并；不要逐项开窗口。
- 永不跳过 typecheck、定向 spec 或触及面的检查。只砍重复的全量运行、与改动无关的产物重建，以及 M3/C4。
- **Maniu 单包快车道（未碰上游文件）：** C 级（≤3 文件，局限单包）运行 `maniu\scripts\fast-check.cmd -Specs <触及的 spec>`——单包 typecheck、`oxlint packages/maniu`、定向 spec 与单包重建；禁止全仓 build:artifacts、整仓 `pnpm typecheck`、整仓 `pnpm lint` 与全量 vitest。B 级（仅 `packages/maniu/*`，无跨包公共契约变更）运行 `maniu\scripts\fast-check.cmd`——触及包 typecheck、oxlint、触及包 vitest、单包重建；client 词典变更时加跑 `verify-client-ui-i18n`。
- **全仓门禁**（`build:artifacts` + `build:check` + 整仓 `pnpm typecheck`）只在 A 级里程碑或发布前、触及 `maniu/contact-surface.txt` 所列文件，或跨包构建导出面变化时运行。

### 启动流程（A/B 级）

1. 读 [active-context.zh.md](active-context.zh.md)，确认工作与当前焦点及下一步一致。
2. 读 `docs/tasks.yaml` 与 `docs/PROJECT-RULES.zh.md`；确认任务等级、范围与所需证据。只有开发 Maniu 的规格库功能时才读 `.spec`；示例任务 `DEMO-01` 不是开发任务。
3. 用一句话确认契约：输入/输出、失败边界、MVP 边界；用户已明确授权范围时，降级为内部核对。
4. 编码：契约先行 → 实现 → 测试；一个任务碰 1–3 个文件；不留 TODO 桩。

### 完成门禁（必须通过）

- [ ] `pnpm typecheck` 全绿
- [ ] `pnpm lint` 全绿
- [ ] `pnpm exec vitest run packages/maniu` 全绿；上游共享面变更时运行全仓 `pnpm test`
- [ ] 仅 Maniu 的改动走上面的单包快车道（`fast-check.cmd`），不走全仓门禁；全仓门禁只在上述 A 级、上游接触或导出面场景必需
- [ ] C 级走上面的快车道：定向 spec 取代全量 `packages/maniu` 运行
- [ ] 文档或包 README 变更时运行 `pnpm exec tsx scripts/run-gates.ts doc-quick`，并与改动前基线逐项对比，不得新增或加重失败
- [ ] 开发证据：门禁输出记入 `docs/tasks.yaml` 的任务备注或提交信息；`.spec/evidence` 只服务产品任务
- [ ] 改动同时触及产品任务（`.spec`）时，通过内核验证 P1/P3/P4；开发任务本身不写 `.spec` 契约
- [ ] **双源同步**：契约、计数规则、目录约定、失败策略或扫描范围变化时，同时更新 [prd-and-design.zh.md](prd-and-design.zh.md) 与 `docs/PROJECT-RULES.zh.md`；只改一边即漂移
- [ ] 更新开发账本：先改 `docs/tasks.yaml`，再跑 `python scripts/build-tasks-html.py`；`docs/active-context.zh.md` 只更新当前焦点。产品数据（`.spec`）走产品流程，不进开发账本
- [ ] Bug 修复始终更新问题排查笔记 [PITFALLS.md](../maniu/PITFALLS.md)（四段式，编号顺延）
- [ ] 最终报告：改动清单加提交说明

### 特例

- 上游发布后按[引擎验证流程](../maniu/UPSTREAM-BASELINE.md)第 4 节执行。每个分支只维护一版引擎，旧代码保留在独立分支。源码和分发包都不能恢复已裁剪模块。此次升级使用空白会话目录，原有会话保持不动。正式切换由人工确认。
- 规则演进：技术栈、目录或流程变化时更新本文件的对应小节。
- `maniu/docs/ai/` 下的角色提示词只描述角色职责、阅读顺序与操作方式，不得覆盖或降低本文件的硬红线与门禁；速度优化以 §3 的分档与快车道为准，未经批准不得跳过强制检查。
- 任务板增长：`docs/active-context.zh.md` 超过 100 行时，先归档已完成历史，再考虑拆分轨道。

## 4. 提交规范

- 格式：`<type>(<scope>): <summary>` ≤50 字符；破坏性契约变更在 type 后加 `!`。
- 类型：feat / fix / docs / refactor / style / chore / test / build。
- Scope：`kernel` / `workspace` / `lcoder` / `spec` / `docs`。
- 原子提交：一个任务板节点完成即提交（1–3 文件）；永不混入无关改动。
- 并行窗口：一条功能线 = 一个分支 + 一个 worktree 目录；最多 3 条线并行；共享契约文件只在基线上改。

## 5. 词典索引

| 文档 | 用途 |
|---|---|
| [maniu/docs/README.zh.md](../maniu/docs/README.zh.md) | 文档地图与按需阅读入口 |
| [maniu/docs/archive/README.zh.md](../maniu/docs/archive/README.zh.md) | 历史归档索引（仅追溯） |
| [active-context.zh.md](active-context.zh.md) | 历史看板快照，原位保留；当前进度以 `docs/tasks.yaml` 为准 |
| [prd-and-design.zh.md](prd-and-design.zh.md) | 产品与设计决策（原位；中文正文；英文镜像见 prd-and-design.md） |
| [desktop-release.zh.md](desktop-release.zh.md) | 桌面发布标识、更新源、签名缺口与 macOS 适配 |
| `docs/tasks.yaml` | 开发账本（dev-flow，唯一事实源） |
| `docs/tasks-html/index.html` | 离线任务板（由开发账本生成，永不手改） |
| `.spec/spec/rules.yaml` | 产品规格条目（Maniu 运行时） |
| `.spec/tasks/` | 产品任务数据（Maniu 运行时，不是开发账本） |
| `.spec/contracts/` | 任务契约 |
| `.spec/proposals/` | 待人工决策的产品提案 |
| `.spec/evidence/` | 完成证据 |
| `.spec/env.yaml` | 验收命令与环境 |
| `.spec/roles.yaml` | 岗位名册：显示名、继承的内置角色、可选人设 |
| `.spec/flow.yaml` | 流程配置：节点角色与节点内自动推进；文件缺失时用内核预设 |
| [UPSTREAM-BASELINE.md](../maniu/UPSTREAM-BASELINE.md) | 上游基线、接触面、升级演练 |
| [contact-surface.txt](../maniu/contact-surface.txt) | 已修改上游文件清单 |
| [RUN.md](../maniu/RUN.md) | 启动与验证手册 |
| [PITFALLS.md](../maniu/PITFALLS.md) | 问题排查笔记（按坑位编号 grep） |
| `docs/architecture.md` | 上游架构（改 `packages/` 前先读） |
| [AGENTS.md](AGENTS.md) | 上游文档标准 |

## 6. 环境说明

- **隔离是产品约束，不是偏好。** Maniu 的开发与验证不得依赖本机是否装有打包桌面应用或 `dsh` 安装，也不得改动这些安装。每次运行都把 `DSH_HOME` 指向仓库内目录（仓根 `.dsh-home/`，已忽略；worktree 使用自己的仓内 home），桌面 `userData` 保持在 `apps/desktop/.desktop-build/development/electron-user-data`，`apps/desktop/scripts/dev.ts` 已默认如此。禁止：写 `~/.dsh`、写 `AppData`、碰注册表、安装或卸载应用，以及杀掉不是本会话启动的进程。
- **本机上桌面 profile 必须设置 `documentsDirectory`。** Host 的系统 Documents 查询在本机会卡死，导致 `workspace/initializeDefault` 永久挂起，并让 `workspace/create` 堵在注册表队列后且各处无报错。在同一份代码与同一个仓内 home 上实测，只改这一行：不设时两个调用都无应答，`storages/workspace.json` 停在 227 字节且 `workspaceIds` 为空；设了之后 22 个调用全部应答，文件增长到 758 字节并注册默认工作区。这是针对特定机器卡死的绕行。命名空间不会自行恢复属于设计特性（`commands.ts` 未声明截止时间），10 秒查询超时能否兜住等待尚未证实；补丁片段见 `maniu/RUN.md`。
- Node 必须是 `>=24.9.0`；本机用 `pnpm env use --global 24`，不要改系统 Node。
- 首次安装：`pnpm install`；首次启动前先跑 `pnpm run build:artifacts`。
- 启动：`DSH_HOME='<repo>\.dsh-home' pnpm dsh web --patch maniu/cordis.patch.yml --no-open --port 3080`（Git Bash 需要路径的 Windows 形式，否则 profile 会静默解析失败）。
- `@maniu/*` 必须以 `link:` 链入仓内 profile（`<DSH_HOME>/profiles/web/package.json`）；永不链入 `~/.dsh`。重建 home 目录后要重做。
- Windows 上杀掉 `dev:web` 不会杀掉子进程；启动下一个实例前先清理进程树并确认端口空闲。
- 不要用管道接 `dev:web`；把输出重定向到文件再读，否则日志会缓冲到进程退出。
- 每个 worktree 一条桌面线：主窗口保留默认 Electron inspector 端口（9229/9222/9230），功能 worktree 把 `DSH_DESKTOP_MAIN_INSPECT_PORT`、`DSH_DESKTOP_RENDERER_DEBUG_PORT`、`DSH_DESKTOP_HOST_INSPECT_PORT` 设为一组保留端口并记入该任务的账本备注。`apps/desktop/scripts/dev.ts` 把 `DSH_HOME` 与 Electron `userData` 指向 `apps/desktop/.desktop-build/development/`，因此 worktree 永不写主窗口的 `~/.dsh`；这些默认值不要动——把 `DSH_HOME` 设成 `~/.dsh` 正是让一次验证运行变成对本机安装的写入。`@maniu/*` 链接指向 worktree 自己的包目录。
- **重活单车道运行。** 所有跨 worktree 的 `pnpm install` 与产物构建都走 `maniu/scripts/worktree.cmd -Action provision` 或 `-Action build`；脚本持有一把机器级命名互斥量，同一时刻只跑一条重命令。不要手工并发跑这些命令；测试可以限并发并行。
- **并行预算：最多两个 UI worktree。** 需要安装或构建的一波只留一条线在重车道，其余停靠；文档与契约线用 `-Action sparse` 并完全跳过安装。
- **共享运行时，隔离会话数据。** `-Action junction` 只共享 `.desktop-build/downloads` 与 `targets`；`electron-user-data` 与仓内 home 仍按 worktree 各自独立。
- **关闭即清理。** 合并后运行 `worktree.cmd -Action clean -Remove`；不要在工作区留下带 `node_modules` 或构建产物的 worktree。
- 插件路径是批量组合 URL，不是 `plugins/<name>/client.js`；单条请求会返回 404。
- 文档门禁：`pnpm exec tsx scripts/run-gates.ts doc-quick`；与已记录基线逐项对比，不得新增或加重失败；包 README 需要 `kind` / `description` frontmatter 与 `Summary` / `Table of Contents` / `Dev Note` 骨架。
- 任务板：先改 `docs/tasks.yaml`，再跑 `python scripts/build-tasks-html.py`；产物是 `docs/tasks-html/index.html`。`.spec` 不参与任务板生成。
- macOS 开发使用同样的仓内 home 与仓库本地 Electron user data。未签名的 macOS 构建是内部测试产物；它们的 Gatekeeper 与自动更新限制见 [desktop-release.zh.md](desktop-release.zh.md)。
- 上游文档标准要求每段一个物理行（`verify-md-wrap`）；新写的 `docs/` 文档照此办理。
