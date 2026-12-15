# 慢牛桌面发布

[English](desktop-release.md) | 中文

> 本文是 Maniu 桌面发布事实的中文权威正文；`docs/desktop-release.md` 是保留原路径的同步英文镜像与兼容入口，两者不一致时以中文正文为准。合并前的原始英文版本见 [desktop-release.en-original.md](../maniu/docs/archive/release/desktop-release.en-original.md)。

## 0. 目的与权威

本文件是 Maniu 桌面发布事实的唯一来源：产品身份、版本方案、用户数据、Windows 现行打包链、更新源规划、签名缺口、macOS 适配待办、发布步骤与未验边界。代码、打包脚本与发布配置按这些事实实现；上游发布文档若写了不同的目标地址或身份，以本文件为准约束 Maniu 发布。

开发台账仍是 [tasks.yaml](tasks.yaml)，产品数据仍是 `.spec/`。当前发布实现以 `packages/maniu/desktop` 与 `packages/maniu/client` 为准；旧上游壳的 `apps/desktop` 已随剪枝移除，本文件不再把它的文件清单当作现行事实。下文所有主机名、桶名、账号 ID 与证书主体都是占位值；真实值只存在被忽略的发布配置里，绝不进入本仓库。

## 1. 产品身份

### 1.1 应用身份

| 字段 | Maniu 取值 |
|---|---|
| 产品名 | Maniu |
| Windows 可执行文件 | Maniu.exe |
| macOS 应用包 | Maniu.app（待 T-80） |
| 应用标识 | ai.lansi.maniu |
| URL 协议 | maniu |
| Windows 安装目录 | %LOCALAPPDATA%\Programs\Maniu |
| macOS 包标识 | ai.lansi.maniu（待 T-80） |
| 图标 | `packages/maniu/desktop/resources/` 下的 Maniu 图标组 |
| 更新缓存目录 | maniu-updater |
| 版权行 | Copyright © 2026 Maniu |

应用标识、产品名、协议与产物前缀由 `packages/maniu/desktop/scripts/package-config.mjs` 的 `IDENTITY` 持有，并可通过 `MANIU_APP_ID` 等经校验的环境输入覆盖。Windows 安装器、开始菜单项、卸载项、托盘与可执行文件身份从同一组身份值派生，不在多处重复写死。

### 1.2 版本方案

Maniu 发布版本独立于上游引擎基线；当前主线引擎基线是 `0.3.0-rc.2`，见 [UPSTREAM-BASELINE.md](../maniu/UPSTREAM-BASELINE.md)。源码清单保留包自身版本，发布版本在打包时由 `MANIU_RELEASE_VERSION` 提供，并成为已安装应用版本与产物版本；当前默认值由 `packages/maniu/desktop/scripts/package-win.mjs` 决定。

```
0.1.0
0.1.1
0.1.1-nightly.20261106.1
```

版本号永不复用，在同一通道内永不回退。nightly 通道接受稳定版本或预发布版本；latest 通道只接受稳定版本。通道在打包时封入安装包，已安装应用保持自己的通道、不切换。

### 1.3 用户数据、日志与迁移

| 平台 | 应用数据（Electron userData） | 日志 |
|---|---|---|
| Windows | %APPDATA%\Maniu | 由宿主与桌面输出位置决定，未验独立日志目录 |
| macOS | ~/Library/Application Support/Maniu（未验，待 T-80） | 未验 |

Maniu 从全新的应用数据开始；它不迁移、不复制、不重命名、不删除 DeepSeek Harness 数据、`~/.dsh` 或任何机器级安装。发布态宿主 home 固定为 `~/.dsh`，开发态使用仓库内 `.dsh-home`（可由显式 `DSH_HOME` 覆盖），见 `packages/maniu/desktop/src/home.ts`。

偏好文件位于 Electron userData 下的 `lcoder-preferences.json`；从旧应用目录手工拷贝不受支持，也未验证。

### 1.4 深链接与单实例

- 安装包通过 electron-builder `protocols` 注册 `maniu` 协议，但应用层尚未注册 `maniu://` 路由，也不解析路径或参数。
- 单实例锁是生命周期第一步：拿不到锁的第二个进程退出，已有实例在 `second-instance` 事件里聚焦主窗口。
- Windows 与 Linux 通过 `second-instance` 交付后续启动参数，当前监听不接收参数，因此只聚焦持有者；协议参数转交与路由属于后续工作。
- 应用侧 `maniu://` 路由与任务级路由尚未实现，已列入 T-80 / 后续待办；不得在发布说明中描述为已支持。

## 2. 当前 Windows 打包链

状态：首版**未签名** Windows 打包链已落地（T-197 C3）；产物是 NSIS 按用户安装包与 `win-unpacked`。首版**不带自动更新**：`publish` 为 `null`，不引入 `electron-updater`，也不是可发布 feed 的产物。

### 2.1 命令

```sh
export pnpm_config_verify_deps_before_run=false
pnpm --filter @maniu/desktop run build
pnpm --filter @maniu/client run build
node packages/maniu/desktop/scripts/package-win.mjs
```

- 版本由 `MANIU_RELEASE_VERSION` 决定（默认 `0.1.0`）；不改上游包版本，也不改 `packages/maniu/desktop` 的 `0.0.0`。
- 宿主依赖树由 `pnpm --filter @maniu/desktop deploy --prod --legacy` 产出；`MANIU_SKIP_DEPLOY=1` 可复用已有树。
- 产物在 `packages/maniu/desktop/.desktop-build/artifacts/`：`maniu-<version>-win-x64-unsigned.exe` 与 `win-unpacked/`；称重写到 `maniu/logs/`。

### 2.2 产物布局与依赖收敛

| 位置 | 内容 |
| --- | --- |
| `app.asar` | 壳的 `lib/`（主进程、preload）与 `package.json` |
| `resources/dsh/` | `pnpm deploy` 出来的宿主依赖树（含 `host-entry.js` 与 `@maniu/kernel`） |
| `resources/profile/` | 发布 profile 装配源 |
| `resources/client-dist/` | 新客户端 Vite 产物 |
| `resources/runtime/` | T-183 node-only 运行时载荷（`primary-runtime/` 与 `runtime/bin/node.exe`） |
| `resources/app.ico`、`tray.ico` | 应用与托盘图标 |
| `resources/dsh` 之外 | 不在包内放置 libreoffice-kit、Python 运行时或实验包 |

发布态 home 是 `~/.dsh`；开发态仍是仓内 `.dsh-home`。壳不解析仓库相对路径：`app.isPackaged` 时客户端、profile、宿主入口、托盘与运行时全部走 `process.resourcesPath`。

打包脚本对 `pnpm deploy` 的 hoisted 树做依赖收敛：只保留 `@maniu/desktop` 依赖闭包里的 workspace 链接并复制成实体目录，删除发布 profile 不 import 的载荷，并从仓内源码刷新 `@maniu/kernel` 与 `@maniu/desktop`。硬断言在 `assertDeployClean`：出现 `libreoffice-kit*`、`dsh-desktop`、实验包、任何符号链接，或部署树内出现 `node.exe` / `electron.exe` 时打包直接失败并打印路径。

| 项 | 收敛前 | 收敛后（2026-11-15 本树实测） |
| --- | ---: | ---: |
| 宿主依赖树 | 803,464,611 B | 264,974,028 B |
| win-unpacked | 1,405,675,142 B | 867,184,778 B |
| 安装包 | 441,893,637 B | 235,168,904 B |

`@deepseek-ai/dsh` 与 `@deepseek-ai/dsh-web-app` 仍留在 `@maniu/desktop` 依赖里：宿主启动与 API 行需要它们；把两者拆成独立 host 包尚未做，本轮通过上面的依赖收敛排除无关载荷。

### 2.3 安装与验包

```powershell
.\maniu-0.1.0-win-x64-unsigned.exe /S
```

静默安装落到 `%LOCALAPPDATA%\Programs\Maniu\Maniu.exe`；不装也能直接起 `win-unpacked\Maniu.exe`。安装包是每用户安装（`oneClick:false`、`allowToChangeInstallationDirectory:false`），实测 `FileVersion=0.1.0`、`ProductName=Maniu`，安装态可跑通探针。

- 在 Git Bash 里调用安装包要用 `//S`：`/S` 会被 MSYS 路径转换改写成 `S:/`，安装器会长时间占用 CPU 而不是静默结束。
- 打包态探针使用 `MANIU_PROBE_EXECUTABLE` 指向 `win-unpacked\Maniu.exe`、`MANIU_PROBE_PACKAGED=1` 去掉开发期参数，并保持仓内 home 不写 `%APPDATA%`。

### 2.4 必须人工执行的环节

以下步骤不能由本机脚本代替；未签名产物不得进生产 feed。

| # | 环节 | 交付物 |
| ---: | --- | --- |
| 1 | 插 SafeNet EV USB 令牌、输入 PIN | 签名成功的安装包 |
| 2 | 填写 Windows 签名环境变量，证书的 `publisherName` 与包一致 | 可签名环境 |
| 3 | 在生产机跑签名打包，核对签名时间戳与 `publisherName` | 归档包与校验记录 |
| 4 | 配置下载前缀与 feed（`lcoder-desk/...`）；首版未接 feed，接之前不要上传 | feed 对象与固定下载名 |
| 5 | GitHub workflow dispatch 与发布审批 | 发布记录 |
| 6 | 安装 → 起窗 → 登录 → 发一条 → 重启读历史，在签名包上重做一次 | 人工验收记录 |

安装器自定义件（`installer.nsh`、8 语言自定义文案、侧边图）尚未迁入新壳；当前 8 种语言走 electron-builder 内置翻译。需要旧壳的安装目录切换与品牌文案时，按归档方案 `maniu/docs/archive/client/client-cutover-plan.md` §6.1 补齐。

### 2.5 已知限制

- 宿主依赖树按系统 Node 构建（N-API 模块与 Electron 的 Node 共用 ABI）；如出现 ABI 报错，按旧壳方式用 Electron 二进制跑 `pnpm deploy` 重建。
- 运行时载荷来自旧壳 T-183 的 `win-x64` 准备结果，`runtime.json` 仍写 `0.2.2-alpha.2`；新壳不校验该版本字段，正式发布前应改为本产品版本。
- 自动更新、安装期锁、退出确认的宿主侧控制面仍未移植；首版关窗即退出。
- macOS 未打包；本轮只发 Windows。
- 上述命令与字节基线来自 T-197；后续引擎升级或依赖变化后需重新称重并更新本表。

## 3. 更新源与更新体验

现状：新壳的 `checkUpdate` 返回 `unavailable` / `no-feed`，`electron-updater` 不在依赖里；以下为已确定的规划事实，不是已接通的现状。

- **更新源**：计划使用 COS 桶与 CDN 公开源，生产对象前缀为 `lcoder-desk/`，测试批次追加 `lcoder-desk/<release-id>/`；目标覆盖 win-x64、mac-arm64、mac-x64。客户端只读 CDN 源，不读 COS 端点。
- **通道**：`latest` 只收稳定版，`nightly` 收稳定版或预发布版；通道封入安装包，切换通道需要重装。
- **回滚**：重新发布上一通道 YAML、重指固定下载并提交 CDN 刷新；不删除失败版本；客户端永不降级，已升级用户靠更高热修版本修复。
- **未验**：真实 COS 上传、CDN 缓存与刷新、DNS/TLS、签名包自动更新与从旧版本升级均未验证（T-81、T-82）。

## 4. 签名缺口

### 4.1 Windows 未签名

- 未签名的 NSIS 安装器与可执行文件没有 Authenticode 签名；Windows SmartScreen 会显示未知发布者警告，部分受管机器会按策略阻止下载或启动。
- 安装器是每用户安装、不需要提权，用户接受警告后仍可安装并运行未签名构建。
- 未签名 Windows 构建是内部测试产物，不是公开分发产物，也不得被描述成公开分发产物。
- 签名后的发布路径、SmartScreen 声誉与签名更新均未验证（T-82）。

### 4.2 macOS 未签名

- 当前 macOS 尚未打包（T-80）；实现后未签名构建也无法通过 Gatekeeper 校验。
- 从 DMG 直接打开应用可能触发 App Translocation，应用从随机只读路径运行；用户必须先把应用移入 `/Applications`。
- 用户可以用访达「打开」绕过 Gatekeeper，或移除 quarantine 属性，但发布说明必须讲清安全后果，且不得把构建说成已公证。
- 未签名 macOS 构建只能是内部测试产物；公开分发所需的 Developer ID 与公证由 T-82 负责。

### 4.3 T-82 退出条件

- Windows 需要代码签名证书、对安装器与可执行文件的 Authenticode 签名，以及更新元数据里可验证的发布者名。
- macOS 需要 Developer ID Application 证书、强化运行时、公证，以及分发 DMG 与应用上的已 stapling 票据。
- 验收要求 `codesign --verify --deep --strict`、`spctl -a -vv`、`xcrun stapler validate` 全过，带 quarantine 的下载在干净机器上首次启动成功，并从上一个已签名版本升级成功。
- 在 T-82 收口前，所有 Maniu 构建只在内部流转，设置页必须如实写明。

## 5. macOS 适配（T-80）

T-80 尚未实施；旧壳的适配矩阵已随剪枝失效，下表只保留现行新壳需要补齐的范围，验收均在真实 Mac 上完成。

- 应用菜单与快捷键：macOS 应用、文件、编辑与窗口菜单需本地化，保留 Cmd+C/V/A/Z/W/Q；当前菜单实现面向 Windows，需逐项核验。
- 窗口与 Dock：frameless 窗口需保留 macOS 交通灯留位与拖拽；关闭最后窗口保持应用运行；Dock 图标使用 Maniu 图标。
- 目录选择与路径：项目选择需使用原生目录 sheet，接受 POSIX 路径；路径比较用原生 realpath 归一，不全局小写化 POSIX 路径。
- 打包与更新格式：使用 `*-mac.yml`，ZIP 作更新载荷、DMG 作安装包；arm64 与 x64 都需产出并记录构建机实际覆盖。
- 数据与权限：验证 `~/Library/Application Support/Maniu` 数据目录、日志目录，以及麦克风、录屏与辅助功能权限弹窗。

## 6. 发布流程与回滚

### 6.1 发布前检查

- 发布提交上 `pnpm typecheck`、`pnpm lint`、`pnpm exec vitest run packages/maniu` 与 `pnpm run build` 全绿；文档变更还须按项目规则的文档检查命令逐项对比基线，不得新增或加重失败。
- 一台干净的 Windows 机器安装候选包，打开仓库、跑一次对话、执行一条已登记命令；macOS 候选由 T-80 验收。
- 上一个已发布版本在同通道升级到候选版本，或在发布说明里注明升级路径未演练。
- 宣布发布前，从公开源读回 feed 文件、blockmap、校验和与固定下载。
- 包记录写明源码提交以及工作区是否脏；脏工作区打出的包永远不发布到 latest。

### 6.2 发布步骤

1. 选定通道与发布版本，并在打包前把两者记入发布历史。
2. 用 Maniu 构建版本与目标通道打包一个目标；不得复用为其他通道打出的产物。
3. T-82 可用时签名并公证；否则把产物标为未签名、仅内部使用。
4. macOS 打包用于安装的 DMG 与用于更新的 ZIP，Windows 打包 NSIS 可执行文件，并把 blockmap 放在更新载荷旁边。
5. 先传二进制与 blockmap，再传通道 YAML；逐个校验公开 URL 与 feed 内容。
6. 在干净机器上安装已发布产物；通道已有用户时，完成一次从上一版本的升级。
7. 最后发布或重指固定下载，提交生产 CDN 刷新，并在公开读回成功后打发布标签。

### 6.3 回滚

- 重新发布上一个通道 YAML，并确认它仍指向可读的二进制；较新的对象原样保留。
- 把固定下载重指到上一个安装器，并对该 URL 提交 CDN 刷新。
- 不删除失败版本。它是下一次修复的证据，也保留诊断已安装客户端的可能。
- 已安装新版本的客户端不能降级。发布更高的热修版本；回滚只服务尚未更新的客户端。

## 7. 未验边界

- 未签名 Windows 自动更新未验证；受管机器上的 SmartScreen 行为未知。
- macOS 打包、两个架构的启动与未签名分发全部未验证（T-80）。
- 真实 COS 上传、CDN 缓存、CDN 刷新、DNS、TLS 与桶权限在发布凭据和生产源就绪前未验证（T-81）。
- 已签名的 Windows 与 macOS 分发被证书与公证工作阻塞（T-82）。
- 从 DeepSeek Harness 安装迁移数据到 Maniu 不受支持且未验证。
- macOS 麦克风、录屏与辅助功能权限弹窗未验证。
- 打包产物使用 `runtime.json` 中旧引擎版本字段的兼容性未验证。
- 从上一签名版本升级与干净机器首次启动的签名验收未验证。
