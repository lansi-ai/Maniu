# 产品文档（product）

[English](README.md) | 中文

## 目录职责

存放已确认的产品定义、业务流程、用户场景基线与产品级变更规则，回答「产品是什么、用户怎么用、确认过的规则是什么」。

## 存放范围与禁止事项

- 应放入：已确认的产品定位与核心概念、已确认业务流程与场景、已批准的产品级规则。
- 不应放入：未批准或未开始的方案（放入 [roadmap](../roadmap/README.zh.md)）；项目硬红线与门禁（由 [PROJECT-RULES.zh.md](../../../docs/PROJECT-RULES.zh.md) 维护）；任务状态（由 [tasks.yaml](../../../docs/tasks.yaml) 维护）；模块实现细节（放入 [modules](../modules/README.zh.md)）。

## 文档索引

| 文档 | 用途 | 权威性 / 状态 |
|---|---|---|
| [lifecycle-scenarios.md](lifecycle-scenarios.md) | 全生命周期用户流程、状态机与场景分类基线 | 正式文档；历史覆盖度审计见 [archive/audits/requirement-and-prototype-coverage.md](../archive/audits/requirement-and-prototype-coverage.md) |
| [requirement-change-triage.md](requirement-change-triage.md) | 已确认需求 S/M/L 变更分流与 S 级微调规则 | 正式文档；来源为已归档演进报告 Phase 1（T-304、T-305 已收口） |
| [prd-and-design.zh.md](../../../docs/prd-and-design.zh.md) | 产品与设计文档（PRD） | 原位保留；受保护引用未解除；英文镜像为 `docs/prd-and-design.md` |

## 阅读时机

- 需要确认产品定位、五态流程、核心概念、数据面与工具面约束时，先读 PRD。
- 需要核对用户场景、需求 / 原型 / 任务 / 验收 / 迭代主流程时，读 `lifecycle-scenarios.md`。
- 需要处理 `confirmed` 需求的 S/M/L 级变更时，读 `requirement-change-triage.md`。
- 未批准的演进方案只作参考，不作为当前实现依据，见 [roadmap](../roadmap/README.zh.md)。

## 维护规则

- 产品规则变化时同步更新 PRD 与 [PROJECT-RULES.zh.md](../../../docs/PROJECT-RULES.zh.md)；只改一边即漂移。
- 新增、移动或归档产品文档时，同步更新本 README 与 [全局文档地图](../README.zh.md)。
