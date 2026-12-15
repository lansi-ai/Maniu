# 慢牛全生命周期流程与场景基线

本文件描述慢牛产品（需求 → 原型 → 任务 → 测试与验收 → 上线 → 持续迭代 → 平台底座）的已确认业务流程与场景分类，作为产品设计与验收的共同基线。具体实现与覆盖状态以当前代码和 [tasks.yaml](../../../docs/tasks.yaml) 为准；历史覆盖度审计快照见 [archive/audits/requirement-and-prototype-coverage.md](../archive/audits/requirement-and-prototype-coverage.md)。

## 1. 需求与原型主流程

```mermaid
flowchart TD
  Start["用户进入项目"] --> Entry{"项目入口形态"}
  Entry -- "全新空仓" --> IntakeFresh["7 问访谈立项 / 初步想法跳过第 1 问"]
  Entry -- "已有代码或文档仓" --> IntakeOnboard["读仓库结构与既有文档 → 访谈补齐"]
  Entry -- "直接导入文档" --> ImportDoc["导入外部 Markdown / PRD"]

  IntakeFresh --> ReqDraft["需求草稿 REQ-xx (draft)"]
  IntakeOnboard --> ReqDraft
  ImportDoc --> ReqDraft

  ReqDraft --> ReqAction{"草稿态操作"}
  ReqAction -- "发起评审" --> Review["独立评审 (R1/R2…) + 逐条确认或排除"]
  Review --> Decide["用户逐条裁决：采纳 / 疑问 / 拒绝"]
  Decide --> Revise["需求分析师改稿 → v(N+1) + 闭环评审"]
  Revise --> ReqDraft

  ReqAction -- "直接修改需求" --> PatchPropose["生成草稿修改提案 → 对比应用"]
  PatchPropose --> ReqDraft

  ReqAction -- "生成或查看原型" --> ProtoGen["原型生成引擎 (蓝图 → 外壳 → 分片 → 装配)"]
  ProtoGen --> LivePreview["边生成边预览 + 运行期自检"]
  LivePreview --> ProtoRefine{"原型验收与精修"}
  ProtoRefine -- "视觉精修 (visual)" --> ProtoCommit["设为正式版 + 自动归档快照"]
  ProtoRefine -- "业务口径变更 (business)" --> SyncCheck{"关联需求状态"}
  SyncCheck -- "draft 且无未决评审" --> SyncDraft["可选同步回写需求草稿"]
  SyncCheck -- "confirmed 已锁定" --> SyncProposal["不改正文 → 引导走 S/M 变更流程"]

  ReqDraft --> Approve["人工确认需求 (confirmed 锁定)"]
  Approve --> PostConfirm{"定稿后变更"}
  PostConfirm -- "S 级局部微调" --> Amend["requirement_amend（≤3 文件护栏）"]
  PostConfirm -- "M 级功能增量" --> Delta["增量修订提案 Feature Delta"]
  PostConfirm -- "L 级跨端或大模块" --> Milestone["新开独立需求 REQ-(N+1)"]
  Approve --> Downstream["架构技术方案 → 研发经理拆任务 → 开发与验收"]
```

## 2. 需求状态机与操作守卫

```mermaid
stateDiagram-v2
  [*] --> draft: 立项落盘 / 导入文档 / 确认新建提案
  draft --> draft: 评审 → 裁决 → 改稿 v(N+1)
  draft --> draft: 直接修改提案 → 应用修改
  draft --> confirmed: 人工点击「确认需求」(/requirement_approve)
  confirmed --> confirmed: S 级轻量微调 (requirement_amend，触发升级护栏则拦截)
  confirmed --> confirmed: M 级增量提案 / L 级派生新需求 REQ-(N+1)
  confirmed --> released: 交付发布 (/requirement_release)
  draft --> closed: 废弃关闭 (/requirement_close)
  confirmed --> closed: 终止关闭 (/requirement_close)
```

## 3. 场景分类（A–O）

以下类别用于组织用户场景与验收清单；每类包含若干细分场景，完整 93 项矩阵与历史覆盖结论见归档快照。

| 类别 | 阶段 | 主要场景 | 说明 |
|---|---|---|---|
| A | 需求入口与创建 | 全新空仓立项、带初步想法立项、已有项目立项、多岗位接续、外部文档导入、超大文档导入、非 6 段式 PRD、异常文件 | 入口校验、访谈、落盘与导入边界 |
| B | 需求评审与收敛 | 初评 R1、复评回归、无高优硬伤通过、逐条裁决、评审旁白混入、中途中断、未决评审阻止同步 | 评审产出与人工裁决闭环 |
| C | 需求修改、版本与定稿后演进 | 评审改稿、直接修改提案、大文档局部修改、基线漂移冲突、S 级微调、S 级累计提醒、M 级增量、L 级里程碑、并发操作锁 | 版本快照与 S/M/L 分流 |
| E / F | 原型生成与重做 | 单端 / 双端首次生成、边生成边预览、多窗口聚合、全量重做、增量补充、局部精修、双端改回单端 | 原型生成与迭代 |
| G / H | 原型验收与需求协同 | 预览自检、版本暂存与采纳、原型过期感知、验收清单追踪、业务口径变更回写需求 | 原型与需求双向协同 |
| I | 原型异常处理 | 生成失败续跑、切页保活、分片冲突与旧端残留清理 | 稳定性与异常恢复 |
| J | 任务规划与拆解 | 架构方案、研发经理拆任务、岗位建议、详细设计补写、批量推进待确认任务 | 从需求到任务 |
| K | 契约、开发与合并 | 契约签署、开始开发、提交验收、退回开发、视觉一致性对齐、Worktree 分支预览 | 实施与合并路径 |
| L | 测试、质量门禁与验收 | 验收证据、收口检查、结构化 AC 测试用例、端到端与视觉回归、缺陷转快修、命令超时清理 | 验收与收口 |
| M | 上线与发布 | 需求上线、部署人工命令、发布前预检与发布说明 | 发布边界 |
| N | 持续迭代与演进 | 线上热修闭环、增量需求叠加、S/M/L 变更入口、规范与成员沉淀、换机交接 | 迭代与沉淀 |
| O | 平台底座与协作 | 多项目切换、人才库、多窗口编排树、模型超时与限流、敏感文件隔离、退出确认、崩溃重连 | 平台能力与安全 |

## 4. 关键规则引用

- `confirmed` 需求的变更分流与 S 级微调见 [requirement-change-triage.md](requirement-change-triage.md)。
- 任务五态、契约、证据与收口检查以 [prd-and-design.zh.md](../../../docs/prd-and-design.zh.md) 与 `packages/maniu/kernel` 实现为准。
- 当前进度、开放事项与下一步以 [tasks.yaml](../../../docs/tasks.yaml) 为准；本文件不维护任务状态。
