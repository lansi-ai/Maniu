# 在办工单（work-items）

[English](README.md) | 中文

## 目录职责

存放尚未完成、需要持续跟踪的专项工单与跨仓交付说明，并指向开发台账；本目录不重复维护任务状态。

## 存放范围与禁止事项

- 应放入：服务端或跨仓等待验收的专项工单、待核验工单及其验收口径。
- 不应放入：已完成并应归档的历史文档（放入 [archive](../archive/README.zh.md)）；任务状态列表（由 [tasks.yaml](../../../docs/tasks.yaml) 维护）；项目规则与设计正文。
- 本目录不改变任务状态；状态、下一步与开放事项一律以 [tasks.yaml](../../../docs/tasks.yaml) 与离线看板 [tasks-html/index.html](../../../docs/tasks-html/index.html) 为准。

## 文档索引

| 文档 | 用途 | 状态 |
|---|---|---|
| [cloud-resources-server-ticket.md](cloud-resources-server-ticket.md) | 慢牛云官方资源托管服务端一期工单（数据模型、API、鉴权、验收与回滚） | 在办待服务端验收；客户端侧已实现，服务端缺口未验收 |

## 阅读时机

- 推进慢牛云官方资源托管服务端或联调验收时读取。
- 查看当前优先级、开放决策与下一步时，直接读 [tasks.yaml](../../../docs/tasks.yaml)；由 `docs/active-context.md` 迁入的开放事项见台账 T-473–T-478。

## 维护规则

- 工单完成并验收后，更新原文档状态说明并迁入 [archive](../archive/README.zh.md)，同步更新本 README 与归档索引。
- 不在此重复写任务状态；需要新增任务时按项目规则维护 `docs/tasks.yaml` 并重建看板。
