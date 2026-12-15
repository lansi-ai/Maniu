# Maniu · 慢牛

[English](README.md) | 中文

Maniu 是面向小团队的 AI 原生交付工作台：你说清一个需求，agent 会起草规格与契约，原型工作室把要做的页面真正渲染出来，任务再以绑定证据和会话日志收口——过程看得见，交付后可追溯。

## 为什么选 Maniu

- **设计与交付在一处。** 需求、原型、任务、执行历史、人才角色与共享资源库都在同一个桌面端里，不用在五个浏览器页签和聊天窗口之间来回搬。
- **可以直接拿给客户看的原型。** 工作室在无限画布上渲染真实页面，一边改需求一边原地精调，再用二维码把当前页面推到手机上——局域网或云端链接都行，改了不用重扫。
- **agent 不会越权。** 模型只能看到任务状态与角色允许的工具面；契约签署是永不进入模型工具面的人工命令。
- **设计系统会越用越厚。** 指向一个前端源码目录或拖入截图，agent 把设计系统、页面模板或两者直接沉淀进资源库。
- **离线能用，上云更强。** 内置资源与本机会话保证不登录也能干活；登录慢牛云后增加模型路由、额度、官方发布资源与可分享的预览链接。

## 你能做什么

| 界面 | 它带来什么 |
|---|---|
| **总览** | 从需求或原型开始；首屏是项目的入口，不是一个聊天框。 |
| **需求** | 每条需求都有版本；改动以提案落地，人工批准或驳回前可逐段对比当前正文。 |
| **原型** | 多页模板在无限画布上以真实设备框渲染；任意页原地精调，`Alt + 点击` 点选元素，`Alt + ↑ / ↓` 逐级框住父容器，正在修改的目标整块可见。 |
| **手机预览** | 扫码在真机打开当前原型，走局域网或云端短链；改动数秒内热同步，停止预览即销毁链接。 |
| **任务** | drafting → contracted → implementing → verifying → closed 五态流转；工具权限跟随状态，收口必须带契约与证据。 |
| **执行历史** | 回看每个会话做了什么：回合、工具调用、失败与任务留下的证据。 |
| **资源库** | 设计系统、页面模式与原型模板，内置或云端发布，也能用 AI 沉淀新条目。 |
| **人才库与办公室** | 项目自定义岗位与分配规则、可解释的岗位建议，以及维持流转的常驻调度会话。 |
| **设置** | 账号与额度、云端模型目录、外观、语言与对话排版。 |

## 它是怎么工作的

产品数据放在工作仓库的 `.spec` 目录：规格条目、任务状态机、任务、契约与证据都是 YAML。内核读取这些数据，决定模型能调用哪些工具，并把只属于人的命令——签署契约、绑定任务、批准提案——挡在模型之外。桌面宿主负责多窗口、原型工作室与手机预览服务，客户端就是工作台本身。

开发 Maniu 自身用的台账是 `docs/tasks.yaml`，与客户仓库里产品自己的 `.spec` 数据彼此独立。

## 快速开始

环境要求 Node `>=24.9.0` 与 pnpm。

```sh
pnpm install
pnpm run build:artifacts
maniu\启动Maniu.cmd
```

启动器会停掉本检出的旧实例、复用当前构建、拉起桌面端，并就绪后打印带 token 的地址。它会把 `MANIU_CLOUD_BASE_URL` 注入 Web 与桌面子进程；不沿用默认地址时，把它指向你的慢牛云部署（例如 `https://<host>/v1`）。改过源码后，用 `maniu\scripts\rebuild.cmd` 只重建受影响的层（`client`、`kernel`、`desktop`、`profile` 或 `all`），按输出提示重启或刷新窗口。

完整步骤见 [RUN.md](maniu/RUN.md)：仓内 `DSH_HOME`、把 `@maniu/*` 接进 profile、模型凭据、就绪判据，以及 Web UI 调试入口 `pnpm dsh web --patch maniu/cordis.patch.yml`。运行前请阅读[安全说明](SAFETY.zh.md)。

根命令：`pnpm run build` 构建全部产物并跑聚合检查，`pnpm run build:check` 只跑聚合检查；`pnpm run typecheck`、`pnpm run lint`、`pnpm exec vitest run packages/maniu`、`pnpm exec tsx scripts/run-gates.ts doc-quick`（与已记录基线逐项对比）为收口门禁。

## 仓库结构

| 路径 | 用途 |
|---|---|
| `packages/maniu/kernel/` | 宿主插件：规格与任务工具、按任务状态收敛的工具面、`.spec` 解析、契约与证据的人工命令，以及账号、模型、资源与临时预览的云端客户端。 |
| `packages/maniu/client/` | 工作台 UI：总览、需求、原型、任务、执行历史、办公室、人才库、资源库、项目、设置，以及原型工作室、手机预览弹窗与 AI 沉淀弹窗。 |
| `packages/maniu/desktop/` | Electron 宿主：多窗口与 preload 桥接、原型原地热更新、局域网手机预览服务、只读源码扫描、打包与 profile 物化。 |
| `maniu/` | 装配层：patch 层、桌面 profile、启动器、分层重建脚本、上游基线与接触面登记、坑档。 |
| `docs/` | 治理与产品文档，包括 [PROJECT-RULES.zh.md](docs/PROJECT-RULES.zh.md)、`docs/active-context.md`（历史快照，中文配对 `docs/active-context.zh.md`）、[tasks.yaml](docs/tasks.yaml) 与 `docs/desktop-release.zh.md`（中文权威，英文镜像 `docs/desktop-release.md`）。 |
| `.spec/` | 产品示例数据：规格条目、示例任务与证据；属于产品数据，不是开发台账。 |
| `packages/` 与 `apps/` | 上游 DeepSeek Harness 的组件包与应用外壳。 |

## 与上游的关系

Maniu 是 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的桌面端二开，跟踪的上游基线为 `0.2.2-alpha.2`（2026-10-30）；基线提交、分支规则与升级演练见 [UPSTREAM-BASELINE.md](maniu/UPSTREAM-BASELINE.md)。改动集中在装配层与插件层（`packages/maniu/*`）；确需改动的少量上游文件在落地前登记到 [contact-surface.txt](maniu/contact-surface.txt)。

## 平台与发布状态

桌面目标平台为 Windows x64 与 macOS arm64 和 x64；Windows 按用户安装，不需要提权。数据与日志目录、版本与通道见 `docs/desktop-release.zh.md`（中文权威，英文镜像 `docs/desktop-release.md`）。

首期所有构建都是未签名的内测产物：Windows 会触发未知发布者的 SmartScreen 警告，macOS 使用 ad-hoc 签名、首次启动被 Gatekeeper 拦下需显式放行；自动更新尚未实现，不要把任何构建说成可公开发布或已公证。开发与验证一律使用仓内的 `DSH_HOME` 与 Electron userData 目录，不写已安装应用的数据与注册表。

## 许可证

Maniu 以 [MIT](LICENSE) 许可分发。第三方依赖及其许可证见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)；上游的版权与许可声明保留。
