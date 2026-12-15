# 业务模块设计（modules）

[English](README.md) | 中文

## 目录职责

存放各业务模块的详细设计，回答「这个模块负责什么、数据与接口怎么约定、和其他模块如何衔接」。

## 存放范围与禁止事项

- 应放入：原型、素材库、云资源托管等模块的现行设计与已实现的接口、数据、缓存和安全约定。
- 不应放入：项目规则与门禁（由 [PROJECT-RULES.zh.md](../../../docs/PROJECT-RULES.zh.md) 维护）；跨模块技术基础机制（放入 [architecture](../architecture/README.zh.md)）；未批准的演进方案（放入 [roadmap](../roadmap/README.zh.md)）；在办的服务端工单（放入 [work-items](../work-items/README.zh.md)）。

## 文档索引

| 文档 | 用途 | 权威性 / 状态 |
|---|---|---|
| [prototype-module-design.md](prototype-module-design.md) | 原型模块设计；含现行机制与「原型引擎 2.0 演进架构」区分 | 正式文档 |
| [design-system-library-design.md](design-system-library-design.md) | 组件素材库（设计系统包）模块设计 | 正式文档 |
| [cloud-resource-hosting-design.md](cloud-resource-hosting-design.md) | 慢牛云官方资源托管数据模型、安全、API 与缓存契约 | 正式文档；服务端落地状态见 [work-items/cloud-resources-server-ticket.md](../work-items/cloud-resources-server-ticket.md) |

## 阅读时机

- 修改原型生成、暂存、版本或预览行为前，读 `prototype-module-design.md` 与 `design-system-library-design.md`。
- 修改云资源、素材库或模板同步链路前，读 `cloud-resource-hosting-design.md` 与服务端工单。

## 维护规则

- 模块现行设计与后续 2.0 演进必须分段标明；已实现、待实现、未验证不得混写。
- 同一契约只在其中一个文档定义，其他文档链接过去，不重复正文。
- 新增、移动或归档模块文档时，同步更新本 README 与 [全局文档地图](../README.zh.md)。
