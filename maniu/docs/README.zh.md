# 慢牛（Maniu）文档地图

[English](README.md) | 中文

本文件是慢牛自有文档的全局导航入口，只负责导航与说明，不复制项目规则、设计正文、任务状态或 API 契约。规则与红线以 [PROJECT-RULES.zh.md](../../docs/PROJECT-RULES.zh.md)（英文镜像位于 `docs/PROJECT-RULES.md`）为唯一权威正文；任务状态与下一步以 [tasks.yaml](../../docs/tasks.yaml) 为唯一事实源。

## 按需阅读顺序

1. 项目规则：[PROJECT-RULES.zh.md](../../docs/PROJECT-RULES.zh.md)（红线、目录约定、门禁分层）与根 [AGENTS.md](../../AGENTS.md)。
2. 文档总索引：本文件。
3. 与任务对应的分类索引：下表分类目录中与本次任务相关的一个 README。
4. 当前任务相关文档：只读取与当前任务直接相关的文档；不默认读取全部正式文档、全部模块设计或历史归档，归档只在需要追溯时读取。

## 分类目录

| 目录 | 职责 | 入口 |
|---|---|---|
| 产品 | 产品定义、已确认业务流程与场景 | [product/README.zh.md](product/README.zh.md) |
| 架构 | 慢牛技术架构、边界与技术机制 | [architecture/README.zh.md](architecture/README.zh.md) |
| 模块 | 各业务模块详细设计 | [modules/README.zh.md](modules/README.zh.md) |
| AI 角色 | 角色职责、协作方式与提示词入口 | [ai/README.zh.md](ai/README.zh.md) |
| 规划 | 未批准或未开始的未来演进方案，不是当前实现依据 | [roadmap/README.zh.md](roadmap/README.zh.md) |
| 在办工单 | 在办专项工单与开发台账入口，不重复维护任务状态 | [work-items/README.zh.md](work-items/README.zh.md) |
| 历史归档 | 已归档文档的历史快照与追溯入口，不进入默认阅读路径 | [archive/README.zh.md](archive/README.zh.md) |

## 原位保留的核心入口

| 文档 | 用途 | 状态 |
|---|---|---|
| [PROJECT-RULES.zh.md](../../docs/PROJECT-RULES.zh.md) | 项目规则唯一权威正文 | 权威正文；英文镜像为 `docs/PROJECT-RULES.md`，原文见 [archive/engineering/PROJECT-RULES.en-original.md](archive/engineering/PROJECT-RULES.en-original.md) |
| [desktop-release.zh.md](../../docs/desktop-release.zh.md) | 桌面发布事实中文权威正文 | 权威正文；英文镜像为 `docs/desktop-release.md` |
| `docs/web-styling.md` | Web UI 样式参考与慢牛客户端例外条款 | 共享工程参考 |
| [RUN.md](../RUN.md) | 启动与验证手册 | 核心运行入口 |
| [UPSTREAM-BASELINE.md](../UPSTREAM-BASELINE.md) | 上游基线、接触面与防漂移约束 | 核心入口 |
| [PITFALLS.md](../PITFALLS.md) | 问题排查笔记，保留历史编号与证据 | 核心入口 |
| [tasks.yaml](../../docs/tasks.yaml) | 开发台账（进度、下一步与开放事项） | 唯一事实源 |
| [tasks-html/index.html](../../docs/tasks-html/index.html) | 由开发台账生成的离线任务板 | 生成物；永不手改 |

## 暂留原位（受保护引用未解除，暂不搬迁）

| 文档 | 计划目标 | 阻塞原因 |
|---|---|---|
| [prd-and-design.zh.md](../../docs/prd-and-design.zh.md) / `docs/prd-and-design.md` | `maniu/docs/product/product-definition.md` | `.spec/project.yaml`、根 `AGENTS.md` 与测试夹具引用旧路径；按 2026-12-15 确认先留原位 |
| `docs/active-context.md` | `maniu/docs/archive/active-context.md` | 根 `AGENTS.md` 引用旧路径；有效决策与开放事项已提取，原文先留原位 |

## 上游与共享工程参考（原位保留，不改内容、双语关系、链接与生成器）

- 架构与机制：`docs/architecture.md`、`docs/capability-seams.md`、`docs/cordis-primer.md`、`docs/agent-lifecycle.md`、`docs/api-gateway.md`、`docs/tool-execution-pipeline.md`、`docs/event-producer-consumer.md`、`docs/glossary.md`
- 工程与测试：`docs/development.md`、`docs/testing.md`、`docs/AGENTS.md`
- 会话与持久化：`docs/session-format-status.md`、`docs/persistence-catalog.md`
- UI 样式：`docs/ui-radius.md`、`docs/defensive-patterns/README.md`、`docs/defensive-patterns/client-components.md`、`docs/defensive-patterns/conversation-and-session.md`、`docs/defensive-patterns/general.md`、`docs/defensive-patterns/package-surface.md`、`docs/defensive-patterns/remote-and-api.md`
- 排障与复盘：`docs/postmortem/README.md`、`docs/postmortem/0001-acp-default-export-drops-inject.md`、`docs/postmortem/0002-js-expression-disabled-filesystem-tools.md`、`docs/postmortem/0003-web-agent-gui-feedback-loop.md`、`docs/postmortem/0004-landlock-partial-notice-misclassified-child-failures.md`

## 维护规则

- 新增、移动、合并或归档文档时，必须在同一变更中更新对应分类 README 与本索引；归档条目同时更新 [archive/README.zh.md](archive/README.zh.md)。
- 本文件与各分类 README 只做导航与说明，不形成新的事实来源；同一事实只保留一个权威归属。
- 上游与共享工程参考文档保持原位，不改写其内容与双语配对关系。
- 本目录与各分类目录的 `README.md` / `README.zh.md` / `README.i18n.yaml` 三件套由仓库双语门禁强制：`scripts/translation-pairing.ts` 的 `README_ARTIFACT` 匹配任意目录下的 `readme.md`、`readme.zh.md` 与 `readme.i18n.yaml`，在范围内的文档必须同时具备两种语言与一致性记录，缺任一件即报错；按治理工单不得为减少文档数量而修改门禁或清单，因此保留双语结构——中文 `README.zh.md` 是权威导航入口，英文 `README.md` 是同步镜像，改动后用 `pnpm exec tsx scripts/verify-translation-pairing.ts --write <英文锚点路径>` 重录。
