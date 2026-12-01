# LCoder 提示词规范化与大文档读写设计方案

> **适用范围**：`packages/lcoder/kernel`、`packages/lcoder/client`、`lcoder/desktop-profile.patch.yml`
> **核心理念**：一切可读文档只给路径、不内联正文；规范沉淀为项目级单一真相源；大文档读有熔断与索引，写有局部补丁与防误删护栏。

---

## 1. 背景与核心问题

在真实业务项目（例如多章节企业级 PRD）的评审、改稿、拆任务与原型生成流程中，当前实现暴露出三个结构性问题：

1. **同一份文档被重复消费（双倍 Token + 额外延迟）**
   - 前端提示词（`packages/lcoder/client/src/intake/prompts.ts` 与 `packages/lcoder/client/src/prototype/prompt.ts`）把整篇需求正文（甚至增量模式的整份 HTML 原型）全量内联拼进初始任务指令末尾。
   - 同时各岗位系统提示词（`lcoder/desktop-profile.patch.yml`）要求先调用 `file_list` 与 `file_read` 摸清现状。结果 AI 在初始消息里刚吃过一遍全文，思考后又调 `file_read` 把 `.spec/requirements/REQ-xx.md` 再完整读一遍。
2. **规范文档硬编码散落、多处重复、无法按项目定制**
   - 《统一 6 段式 Spec-Driven PRD 标准》、评审四维度、任务详细设计规范、原型铁律、视觉单一真相源等长段规范以字符串常量形式重复拼接在 10+ 个提示词函数和多个角色人设中，既让初始指令动辄上千字，又无法随具体项目定制。
3. **超大需求文档（500 KB–2 MB）读写缺少护栏**
   - **读**：`file_read` 在不传 `limit` 时默认全量返回整文件，缺乏熔断上限、单行截断、目录大纲与关键词定位工具。
   - **写**：`requirement_revise`、`requirement_patch_propose`、`requirement_amend` 强制要求提交完整新正文 `content`。大文档哪怕只改两段，全量重写也极易撞上单次输出 `maxTokens` 上限，或触发模型偷懒（如输出「其余章节同前」）导致未改动章节被静默删除。

---

## 2. 核心设计原则

1. **路径优先（Single Source of Truth）**：凡是磁盘上已存在或可落盘读取的文档（需求正文、规范文档、历史评审报告、技术方案、任务详情、原型基线），初始任务指令**只给路径，不内联正文**。
2. **零配置自动稳健**：单次读取上限采用行业验证的固定甜点值（`2,000 行 / 128 KB`，外加单行截断保护），既让 99% 的正常及大型 PRD 一次完整读完（零跳读风险），又能在遇到 500 KB–2 MB 文档或误读日志时稳稳熔断，**不要求用户手动配置参数**。
3. **写盘最小变更（Patch-First）**：需求修改工具原生支持局部精确替换（`edits`）并配套防骤降硬护栏，从物理上杜绝大文档改稿截断与误删未改章节。

---

## 3. 规范文档固化体系（`.spec/standards/`）

与已有的 `.spec/design-system/DESIGN.md` 同构，将系统内置的 5 份通用规范落盘为项目内可读、可改、可随 Git 版本控制的 Markdown 文档：

| 落盘路径 | 规范职责 | 消除的重复来源 |
|---|---|---|
| `.spec/standards/prd-standard.md` | 统一 6 段式 Spec-Driven PRD 结构、3 条正文红线（正文纯净 / 零模糊词 / What ≠ How）、排版规则 | `prompts.ts` 中 7 处 `REQUIREMENT_PRD_STANDARD` |
| `.spec/standards/review-standard.md` | 需求评审四维度（完备性 / 合理性 / 需求角度 / 技术实现角度）、初评 vs 复评回归口径、防范围蔓延与收敛门槛 | `buildReviewPrompt` 长段评审规则 |
| `.spec/standards/task-design-standard.md` | 任务拆解口径、「待确认」阶段 `## 详细设计` 五小节结构与 800 字限长（禁写路径/函数/接口/DDL）、交付轨与 `## 技术实施细节` 追加规则 | `prompts.ts` 中 5 个任务拆解/设计提示词 |
| `.spec/standards/prototype-standard.md` | 原型生成通用铁律（零外链、离线可交互、单文件 SPA 多视图、禁画 PRD 元信息、手机端 4–5 等分底栏、登录态入口、脚本判空防死循环、分片 `__lcoderStore`/`__lcoderModules` 契约、严禁空壳占位） | `prototype/prompt.ts` 与 `maniu-prototype` 人设两头重复 |
| `.spec/standards/visual-sync-standard.md` | 视觉单一真相源（开工必读 `.spec/design-system/` 的 `tokens.css` / `DESIGN.md` 与活原型、跨框架令牌映射、4 项视觉一致性检查清单） | `prompts.ts`（3 处）+ 实施/架构/评审人设（3 处） |

### 3.1 落盘与保护规则（`standards-store.ts`）
- **不破坏空仓判定**：`ensureStandardDocs(specRoot)` 先检查 `hasSpecRoot(specRoot)`；若 `.spec/` 目录尚不存在则直接返回，绝不提前创建 `.spec/`。
- **不覆盖用户定制**：仅当目标规范文件不存在时原子写入默认版；若已存在则跳过。团队如需自定义 PRD 模板或评审标准，直接编辑 `.spec/standards/*.md` 即可全岗位生效。
- **自动触发点**：
  1. `plugin.ts` 首次解析到已存在的 `specRoot` 时触发一次（进程内按 `root` 去重）；
  2. `project_draft`、`requirement_draft`、`requirement-import` 首次创建 `.spec/` 后同步补调。

### 3.2 必须留在人设与初始指令里的内容（防过度外置）
以下三类信息篇幅极短且直接关乎安全与流程闭环，**不外置**，始终保留在系统提示词或初始指令中：
1. **工具权限与写盘红线**（如「只出报告不改正文」「不改代码不跑命令」「只能调指定落盘工具」）；
2. **本次任务的动态上下文**（目标需求/任务编号与文件路径、评审轮次、上一轮报告路径、用户裁决 `decisions`、已排除清单 `dismissed`、用户补充说明）；
3. **关键交互门禁**（如「落盘前必须先用 `ask_user_question` 向用户确认」）。

---

## 4. 大文档读写架构

面对 1M 上下文模型与 8K–64K 单次输出上限并存的现实，读、查、写三层各司其职：

```mermaid
flowchart LR
  A["大文档 (.spec/requirements/REQ-xx.md)"] --> B{"体量 <= 128KB / 2000行?"}
  B -- "是（99% 场景）" --> C["file_read 一次完整读完"]
  B -- "否（500KB–2MB）" --> D["file_outline 抽章节目录+行号"]
  D --> E["file_search 关键词精准定位"]
  D --> F["file_read(offset, limit) 分段读"]
  E --> F
  C --> G{"需要修改正文?"}
  F --> G
  G -- "局部改动（推荐）" --> H["edits 局部精确替换 → 服务端合成"]
  G -- "全量提交" --> I["防缩水 30% 硬护栏校验"]
  H --> J["写入版本快照 / 提案 / 微调记录"]
  I --> J
```

### 4.1 读熔断与精准导航（`edit-tools.ts` + `surface.ts`）
1. **`file_read` 固定安全上限（零用户配置）**：
   - `DEFAULT_READ_MAX_LINES = 2000`、`DEFAULT_READ_MAX_BYTES = 128 * 1024`（128 KB，约 4 万汉字），并保留单行截断保护（如单行超 8,192 字符时截断并标记，防止压缩单行文本撑爆窗口）。
   - 触发截断时返回 `truncated: true`、`next_offset` 与中文续读提示。
2. **`file_outline`（只读 Markdown 大纲工具）**：
   - 解析 `#`–`####` 标题（跳过围栏代码块 ```` ``` ```` 内的 `#` 行），返回 `total_lines`、`total_chars` 以及每节 `level / title / start_line / end_line / chars`。
   - 1 秒即可掌握 1–2 MB 文档的全局结构与章节行号。
3. **`file_search`（只读文件关键词检索工具）**：
   - 参数：`path`、`query`、`context_lines`（默认 2，上限 5）、`max_matches`（默认 20，上限 50）。
   - 大小写不敏感子串检索，返回命中行号、命中行与上下文片段，用于超大文档中快速定位具体条款。
4. **全局任务 vs 局部任务的阅读口径区分**：
   - **全局任务（需求评审、全量拆任务、架构方案、原型蓝图）**：若 `file_read` 返回 `truncated: true`，提示词要求必须按 `next_offset` 连续读完直到 `truncated: false`（可先 `file_outline` 规划分段），严禁只读前半段就下结论。
   - **局部任务（改稿、草稿修改、S 级微调、M 级增量）**：鼓励先用 `file_outline` / `file_search` 精准定位目标章节，再分段 `file_read` 精读并局部修改。

### 4.2 写盘防截断与防静默删章（`requirement-tools.ts`）
1. **局部精确替换模式（`edits`）**：
   - `requirement_revise`、`requirement_patch_propose`、`requirement_amend` 的 `content` 改为可选，新增可选 `edits: Array<{ old_text: string; new_text: string }>`（与 `content` 二选一互斥）。
   - 内核通过纯函数 `applyRequirementTextEdits` 顺序校验并替换：`old_text` 命中 `0` 次或 `> 1` 次均直接抛出明确错误（指明第几条及原因），唯一命中时原地合成完整新正文，后续版本快照与审批流完全复用。
2. **防静默删章硬护栏**：
   - 走全量 `content` 模式且原文去空白长度 `>= 3000` 字符时，若新正文长度 `< 原长度 * 0.7` 且未显式传 `confirm_shrink: true`，工具直接拦截写盘并提示改用 `edits` 局部替换或显式确认删减。

---

## 5. 提示词与角色人设瘦身范围

1. **`packages/lcoder/client/src/intake/prompts.ts`**：
   - 9 个需求提示词（评审、改稿、草稿修改、S 级微调、M 级增量、PM 拆任务、架构方案、研发经理拆任务、补写详细设计）移除末尾全文内联，统一改为 `.spec/requirements/<id>.md` 路径指引；超过体量阈值（`> 2000` 行或 `> 128 KB`）时自动附加对应的全局/局部大文档读取提示。
   - 规范长文统一替换为 `.spec/standards/*.md` 路径指引（保留 1 行空仓兜底说明）。
   - 任务类提示词（修改任务、开发实施方案、开始开发）指向 `.spec/tasks/<id>.yaml` 并引导 `task_read`，长 `description` 不再全文重复内联。
2. **`packages/lcoder/client/src/prototype/prompt.ts`**：
   - `buildPrototypePrompt`、`buildProjectPrototypeRegeneratePrompt`、`buildBlueprintPrompt` 移除需求正文全文内联与增量模式 `currentHtml` 全量内联，改为路径引用；通用原型铁律指向 `.spec/standards/prototype-standard.md`，保留动态生成的端范围、功能蓝图清单与设计系统令牌复用硬约束。
3. **`lcoder/desktop-profile.patch.yml`**：
   - 所有拥有 `file_read` 的角色补充 `file_outline / file_search`；视觉规范与原型通用铁律收敛到 `.spec/standards/` 路径引用。

---

## 6. 后续演进方向（面向 1–2 MB 整本需求书）

本方案落地后，LCoder 已具备安全处理 1–2 MB 文档的底层能力；后续如高频出现整本系统规格书导入，可平滑叠加两项产品级增强（不阻塞本期落地）：
1. **导入超大文档拆分建议**：导入文档超过 `200 KB` 时，在界面给出非阻断提示，建议按业务域拆分为多条 `REQ-xx` 需求管理。
2. **按章并行子 Agent 评审**：面对超过 `500 KB` 的单篇巨型需求，由主评审按 `file_outline` 切分章节组，并发派发只读子 Agent 各自精读后，主 Agent 做跨章一致性交叉核对并汇总报告。
