# 架构文档（architecture）

[English](README.md) | 中文

## 目录职责

存放慢牛自有技术架构、系统边界与技术机制说明，回答「慢牛如何扩展宿主、如何约束工具面与数据面、有哪些长期机制」。

## 存放范围与禁止事项

- 应放入：慢牛自有的技术机制设计与边界约定，以及已确认、已实现部分与后续演进的区分。
- 不应放入：项目硬红线与门禁（由 [PROJECT-RULES.zh.md](../../../docs/PROJECT-RULES.zh.md) 维护）；单个业务模块的详细设计（放入 [modules](../modules/README.zh.md)）；产品定位与流程（放入 [product](../product/README.zh.md)）；上游架构说明（见 `docs/architecture.md`，原位保留）。

## 文档索引

| 文档 | 用途 | 权威性 / 状态 |
|---|---|---|
| [prompt-and-large-doc-design.md](prompt-and-large-doc-design.md) | 提示词规范化与大文档读写设计（规范外置、读熔断、局部替换与防删章） | 正式文档；区分现行实现与后续演进 |
| `docs/architecture.md` | 上游 DeepSeek Harness 架构地图 | 上游参考，原位保留 |

## 阅读时机

- 修改提示词拼装、规范文档落盘或大文档读写工具前，读 `prompt-and-large-doc-design.md`。
- 修改 `packages/` 下的上游包前，先读 `docs/architecture.md` 与 [UPSTREAM-BASELINE.md](../../UPSTREAM-BASELINE.md)。

## 维护规则

- 技术机制设计变化时同步更新本目录对应文档，并标明已实现与后续演进的界限；未实现的计划不放成现行结论。
- 新增、移动或归档架构文档时，同步更新本 README 与 [全局文档地图](../README.zh.md)。
