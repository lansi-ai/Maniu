# 需求变更分流与 S 级微调（S / M / L）

本文件记录已确认需求的变更分流规则：用户通过统一入口描述变更，系统按客观维度判定 S / M / L 级别并按级别选择流程。本规则来自已归档的演进报告 Phase 1，对应开发台账 T-304、T-305（均为 `done`）；实现细节以代码为准。

## 1. 适用范围

- 面向 `draft` 之外已确认需求（`confirmed`、`released`）发起的小修、功能扩充或新端 / 新模块扩展。
- 对应模型工具 `requirement_amend`（S 级微调）与界面分流弹窗；实现落点为 `packages/maniu/kernel/src/tools/requirement-tools.ts`、`packages/maniu/kernel/src/kernel/requirement-store.ts`、`packages/maniu/kernel/src/kernel/surface.ts`、`packages/maniu/client/src/intake/change-triage.ts`、`packages/maniu/client/src/pages/change-triage-modal.tsx`。

## 2. 四维分级标尺

1. **技术轨维度**：是否引入 `project.yaml` 中尚未启用的新端、新轨或外部依赖；是则判 L 级。
2. **验收契约维度**：是否改变已确认需求的核心计费、权限模型或主状态机；是则至少 M 级。
3. **影响范围维度**：是否仅在既有页面或表单内做非破坏性字段增删、交互微调，预计触及 ≤3 个文件且 `irreversible` 为空；是则判 S 级。
4. **生命周期维度**：目标需求处于 `draft` 时直接走草稿修改；处于 `confirmed` 或 `released` 时走 S / M / L 演进通道。

## 3. 三级通道

| 级别 | 典型场景 | 流程 | 文档与产物变化 |
|---|---|---|---|
| S 级（局部微调 / 补漏） | 表单加非破坏性字段、文案或排序调整、小缺陷修复 | 免重审；走 `requirement_amend` 轻量微调，不改变需求状态、不新建需求、不重跑评审；正在进行的相关任务追加要求，已收口任务新开关联快修任务 | 需求正文轻量更新并在末尾追加 `[S级微调]` 变更记录；历史评审报告封存不动 |
| M 级（功能扩充 / 规则变更） | 新增预算提醒、调整统计口径 | 生成仅含差异章节的增量修订提案，只对增量做快速风险评审；确认后需求升级版本，只对差异拆 1–2 条增量任务 | 需求版本升级并保留历史快照；已完成任务不动，新增增量任务与契约 |
| L 级（新端 / 新大模块 / 架构演进） | 开发中途新增桌面端、接入团队协作与云端同步 | 作为独立里程碑需求立项，架构师先在 `project.yaml` 登记新轨，再走独立需求的原型、评审与任务拆解 | 新需求与新轨独立于原需求，不打断在途开发 |

## 4. 防呆护栏

- **运行时升级（Escalation）**：S 级准入预判若在起草契约或实施阶段触发红线（超出原定范围、`irreversible` 非空、涉及持久化 schema / 权限模型变更、自测连续失败），内核熔断 S 级并提示升级到 M 级。
- **文件数上限**：`requirement-store.ts` 的 `S_GRADE_MAX_FILES = 3`；预计影响文件数超过上限时返回升级提示，转 M / L 通道评估。
- **累计补丁一致性**：同一 `confirmed` 需求的 `requirement_amend` 达到 `REQUIREMENT_AMEND_CONSISTENCY_THRESHOLD = 5` 次时给出轻量一致性核对提醒。

## 5. 未纳入本文件的后续阶段

演进报告中的 Phase 3a（任务看板 4 列降噪、安全任务自动流转、熔断与安全点）、Phase 2（图文双生立项与原型修改受控回写需求）、Phase 3b（一键实窗试玩与验收打回重修）尚未开始，对应台账 T-306–T-309 为 `todo`，仅记录在 [roadmap/evolution-roadmap.md](../roadmap/evolution-roadmap.md)，不是当前实现依据。
