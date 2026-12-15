# 上游基线

慢牛负责工作台、角色权限与 `.spec`。DeepSeek Harness（DSH）负责执行。当前源码仍在同一个仓库里，主线每次只维护一个引擎版本。模型目录是第一项通过慢牛接口隔离的能力。

## 1. 当前基线

| 项 | 值 |
|---|---|
| 上游仓库 | `https://github.com/deepseek-ai/deepseek-harness` |
| 版本 | `0.3.0-rc.2` |
| 上游提交 | `3c8592f5417a5cb74e52832ac656260f3a3b58ee` |
| 旧版保留分支 | `lcoder/engine-0.2.2-alpha.2`（`8bcbecaac8`） |
| Node 要求 | `>=24.9.0` |
| 登记日期 | `2026-12-15` |

[引擎配置](../packages/maniu/desktop/src/engine.ts)记录上游共同祖先、包版本和模型目录接口。包版本只标识发布系列，同版本的慢牛代码还包含本地修改。[依赖审计](scripts/engine-audit.mjs)另外输出慢牛 HEAD、工作区修改标记、依赖锁及 profile 的 SHA-256 摘要。工作区有修改时不能只靠提交号复现构建。

## 2. 版本和分支

- `origin/main` 对应本地 `lcoder/main`。主线只运行已验收的版本。
- `upstream` 指向官方仓库。检查更新只读官方版本标签，候选验证在隔离的开发分支进行。不要把上游整棵源码树合回慢牛。
- 切换前从旧主线保留版本分支。新主线仅保留新接口。旧分支保留代码，不包含聊天数据。此次升级从空白会话目录开始，原目录单独保留，不导入、覆盖或删除。
- [裁剪清单](pruned-packages.json)记录剪枝后已移除的包路径与名称。候选版本如需其中的依赖，应先评审其用途和体积。包装阶段拒绝重新引入清单内的组件。

## 3. 接触面清单

已有登记包含早期裁剪前的历史路径。当前实际依赖由第 4 节的审计列出。每个新接触点需登记并经人工评审。

### 慢牛自有目录

| 路径 | 内容 |
|---|---|
| `maniu/` | 本目录：基线登记、接触面清单、脚本、我们自己的说明 |
| `maniu/cordis.patch.yml` | 我们的 patch 层：只往浏览器插件清单里插一行工作台，不改上游 patch |
| `packages/maniu/kernel/` | 规格库、任务状态机、检查器、工具实现（原 Maniu 项目迁入） |
| `packages/maniu/client/` | 自研工作台与模型目录查询 |
| `packages/maniu/desktop/` | 自研桌面壳、宿主装配和运行时版本校验 |

> 目录必须放在 `packages/<组>/<包>` 两级下——`pnpm-workspace.yaml` 的 glob 是 `packages/*/*`。

### 修改的上游文件（冲突点）

| 文件 | 改什么 | 为什么必须改 |
|---|---|---|
| `tsdown.config.ts`、`tsconfig.client.json` | 延续客户端裁剪清单，移除旧 `apps/desktop-host` 打包入口，补上现有 API Gateway 的编译引用 | 旧入口依赖已裁掉的 Office 包。Gateway 在客户端打包阶段同时生成服务端入口，缺少编译引用时干净检出无法提供 RPC |
| `pnpm-lock.yaml` | 加依赖后由 `pnpm install` 重写 | 引入 workspace 外的包（`yaml`）必然改动 lock；不提交 lock 会让安装不可复现 |
| `tsconfig.client.json` | 两行：`references` 里加 `./packages/maniu/workspace`，`include` 里加 `packages/maniu/*/src/css-modules.d.ts` | client 聚合编译只扫被 reference 的工程。不加这两行，`pnpm typecheck` 根本看不到我们的 client 代码和测试，等于把验收门禁关掉一半；CSS 的模块声明也必须显式进 include，否则聚合程序读我们的 `.module.css` 导入会报错 |
| `tsconfig.host.json` | 一行：`references` 里加 `./packages/maniu/kernel` | 同理，host 聚合编译靠 references 把包划进工程边界。kernel 的测试被 `packages/*/*/tests/**/*.ts` 收进了 host 聚合，但 kernel 的 src 不在任何工程里，编译直接报 TS6307 |
| `AGENTS.md` | 顶部新增「Maniu 二次开发入口」两行：规则、看板、产品文档指针；2026-12-15 起三个指针指向中文权威版本 `docs/PROJECT-RULES.zh.md`、`docs/active-context.zh.md`、`docs/prd-and-design.zh.md` | 上游根入口是任何 AI 工具的第一落点；没有这段，工具不会自动读到 Maniu 的治理文件。指针指向英文镜像会让 AI 默认读到非权威版本。上游升级注意：这两行是慢牛自有段落，合并上游改动时保留并复核三个路径仍然存在，不要把指针改回英文镜像 |
| `apps/desktop/src/locale.ts` | 用户可见品牌串：welcomeTitle / welcomeBrand / welcomeTaglineBrand（加载与欢迎页）、关于菜单、隐藏/退出/打开应用、退出确认、启动失败、更新标题，`DeepSeek Harness` 全部改为 `Maniu`；中英的 welcomeKeyDescription 改成中性说法 | 这是产品品牌面：桌面端欢迎页与系统菜单直接显示上游产品名。该文件是桌面壳文案的单源，没有配置覆盖入口；欢迎页在主进程里先于插件树渲染，装配层换不掉 |
| `apps/desktop/tests/main-startup.spec.ts`、`quit-confirmation.spec.ts`、`tray.spec.ts`、`command-management.spec.ts` 与 `tests/expected/*.json` | 菜单、关于、退出确认、托盘文案与命令清单的期望从 DeepSeek Harness 改为 Maniu；`command-management.spec.ts` 的示例安装路径同步为 `%LOCALAPPDATA%\Programs\Maniu` | 文案单源改名后，行为期望与夹具必须跟着改，否则测试与产品不一致 |
| `apps/desktop/src/main.ts` | Windows 主窗改 `frame: false`，去掉原生 caption 与 `titleBarOverlay`；新增窗口最小化/最大化/关闭与状态查询 IPC，并在 maximize/unmaximize/fullscreen 时推状态；新增项目目录选择 IPC（`properties: ['openDirectory']`）；窗口创建补 `icon`（取 `applicationIconPath()`，关于面板与安装向导同源）；新增 `windowAttention` 处理器，按渲染端报来的等待数与自身焦点状态决定 `flashFrame`；首屏欢迎窗默认关闭（`WELCOME_ENABLED` 由 `DSH_DESKTOP_WELCOME=1` 开启），四处显示入口统一加闸；窗口创建补 `icon`（取新的 `applicationIconPath()`，关于面板与安装向导同源） | Maniu 要求自绘标题栏与项目目录选择。装配层（cordis patch / 插件配置）只能挂插件，改不了 `BrowserWindow` 选项；页面 CSS 也隐藏不了原生 caption。frameless 保留 `thickFrame`，拖边缩放与 Win+方向键不变。不显式给窗口 icon，Windows 任务栏与 Alt-Tab 就显示 Electron 默认图标 |
| `apps/desktop/src/ipc.ts` | 增加 windowCommand / windowState / windowStateChanged / windowAttention / projectDirectoryPick 五个私有通道与 DesktopWindowBridge 类型 | 窗口按钮、最大化态与目录选择需要 `ipcMain` 与 `BrowserWindow`；装配层拿不到这两样，必须由 Desktop 主进程提供通道 |
| `apps/desktop/src/preload-app.ts` | Windows app 文档下暴露 `dshDesktop.window`、标记 `data-lcoder-custom-chrome`，并停用 `syncWindowsAppearance` 的挂载；目录桥增加 `pickProjectDirectory`，窗口桥增加 `attention(awaiting)` | 该能力在隔离的 preload 上下文；profile/插件层无法向渲染进程注入 `contextBridge`，也卸不掉上游注入的 HTML menubar 与 40px 标题栏占位 |
| `packages/client/ui-layout/src/client/AppFrame.tsx` | 读取 `data-lcoder-custom-chrome`，把侧栏折叠宽度从 56px 收成 0 | 自绘标题栏后不再有 caption rail；不收起会留一条空轨道，外壳无法占满窗口 |
| `apps/desktop/tests/main-startup.spec.ts` | 窗口创建断言从 `titleBarOverlay` 改为 `frame: false`，补窗口命令/状态用例 | 行为变更必须由测试钉住 |
| `packages/client/ui-layout/src/client/AppFrame.tsx` | 自绘标题栏生效时（`data-lcoder-custom-chrome`）把左侧栏 rail 宽度归零、不再进 drawer 判定 | 壳自己画窗口按钮与顶部条后，上游那套 Windows caption 与图标 rail 的占位会让主面板缩进去；这是装配层无法覆盖的布局分支 |
| `packages/client/modules/src/assets.ts` | 资源 MIME 表增加 `.woff2` / `.woff` | 客户端资源路由原先只服务图片；Maniu 自托管的 Inter 字体必须由同一路由发出并带字体 MIME，插件/装配层改不了这张路由表 |
| `packages/client/modules/tests/assets.client.spec.ts` | 覆盖 `.woff2` / `.woff` 的 MIME 判定 | 新增字体资源类型必须有门禁钉住，防止路由回退 |
| `scripts/gen-third-party-notices.ts` | 生成物新增「Bundled font assets」段，登记 Inter 4.66、SIL OFL 1.1、来源与许可文件 | 生成器只扫 npm workspace 依赖，非 npm 的自托管字体不会被自动列出；装配层无法改仓库级声明生成器，字体又随包分发，必须在声明中体现 |
| `apps/desktop/tests/preload-app.spec.ts` | 删除 Windows appearance 挂载断言 | 该挂载已停用 |
| `apps/desktop/scripts/dev.ts` | 一行：`preparePrimaryRuntime()` 改成按 `DSH_DESKTOP_SKIP_RUNTIME_SMOKE=1` 传 `deferSmoke` | 运行时冒烟（打包 python 三条检查加 Office 往返）是发布验收口径，每次开发启动跑一遍要 100 到 143 秒；产物没变时的日常开窗需要一条跳过它的通道，装配层与 profile 都够不到 dev 脚本 |
| `apps/desktop/resources/icon.svg`、`icon-windows.svg`、`icon-macos.svg` 与对应 `icon.png`、`icon-windows.png`、`icon-macos.png`、`tray-windows.ico` | 上游鲸标整组换成 Maniu 标记（靛蓝渐变板 + 白色 L + 右上圆点）。`icon.svg` 保持 1104 画布、图块仍在 `translate(40 32)` 的 1024 位（web 侧 `apps/web/scripts/render-app-icons.ts` 按这套常量裁影）；`icon-windows.svg` 保持 1024 画布包 1104 空间并保留 `id="tray-glyph"` 组（托盘管线靠它注入放大） | 这是操作系统层面的产品品牌面：EXE 与任务栏图标、安装向导关于页、Windows 托盘 ICO、macOS dock 全部来自这几个文件。装配层与插件改不了 Electron 打包图标，也没有配置项能覆盖 |
| `apps/desktop/scripts/render-tray-icon.ts` | 只改措辞：文件头与一行注释里的 whale 改为 Maniu mark；管线、`TRAY_ICON_SIZES`、`tray-glyph` 注入与 1.2 倍放大全部不变 | 美术换掉后原措辞会误导下一次改图标的人去找鲸标 |
### T-183：Office 与 Python 载荷裁剪

产品在 2026-11-14 确认不做 Office 转换与数据分析，因此这两块载荷（解包 144.4 MiB Python + 181.7 MiB LibreOffice 引擎）不再随桌面端分发。改动只落在运行时准备、宿主启动检查与依赖边，不改 `.spec` 与 Maniu 自己的包。

| 文件 | 改什么 | 为什么必须改 |
|---|---|---|
| `scripts/primary-runtime/prepare.ts` | 新增 `nodeOnly` 选项：跳过 Python 归档与 wheel、不复制 `office-skills`；`pythonPackages` 为空、digest 格式升到 9；冒烟按「解释器是否存在」双侧校验 | 这个构建器同时服务 SDK/容器载体，不能整体删 Python；桌面载体需要一个显式、可校验的「只要 node+pnpm」形态 |
| `apps/desktop/scripts/prepare-primary-runtime.ts` | 传 `nodeOnly: true`；冒烟只要求 node+pnpm | 桌面载体声明自己的载荷组成，缺 node/pnpm 仍然报错 |
| `apps/desktop/scripts/prepare-development-runtime.ts` | 复用判据去掉 python/site-packages/office-skills 条目与 office 资产摘要 | 开发启动按实际载荷判断新鲜度，否则每次都全量重备 |
| `apps/desktop/scripts/prepare-dsh.ts`、`runtime-file-policy.ts` | 删除 Office 引擎选择与 prebuilds 校验；文件策略直接排除整族 `libreoffice-kit-*` | 引擎载荷不再随包；不改策略时打包会因找不到引擎直接失败 |
| `apps/desktop/scripts/electron-builder-config.mjs` | 去掉引擎的 asarUnpack 与 `beforePack` 里 `officePackageDirectories` 调用 | 同一原因：加载器会在缺引擎时抛错 |
| `apps/desktop/scripts/smoke-runtime.ts`、`smoke-prepared-runtime.ts`、`macos-runtime.ts` | 冒烟去掉 Python fixture 与 Office 往返，保留 CLI 装插件、宿主启动、前端与插件路由；`runtimeArchivePath` 迁到 `apps/desktop-host/src/runtime-archive.ts`；mac 签名去掉 LibreOffice JIT 授权规则 | 发布验收不应再要求已移除的载荷；ASAR 路径函数与 Office 无关，必须搬家 |
| `apps/desktop/src/main.ts`、`host-process.ts`、`scripts/dev.ts`、`scripts/test-workspace-updates.ts` | 删除 `primaryRuntime` 形参与 `DSH_DESKTOP_PRIMARY_RUNTIME_DIR` 通道 | 宿主只剩 node/pnpm 载荷，多传一个目录只会让启动检查重新长出 Office 耦合 |
| `apps/desktop-host/src/index.ts` | 不再安装 `desktop-office` 插件与引擎解析钩子；argv 前移一位 | 宿主启动检查原先强依赖 `office-skills` 与 Python 载荷 |
| `apps/desktop-host/src/office.ts`、`office-engine.ts`（删除） | 删掉 Office/Python 宿主插件与 ASAR 引擎解析 | 它们只为这两块载荷存在；保留即保留启动失败面 |
| `apps/desktop-host/src/cli.ts`、`runtime-archive.ts`（新增） | `runDesktopCli` 只接收 supportDir；保留 `runtimeArchivePath` | CLI 不再需要引擎解析，但打包后的 ASAR 定位仍要用 |
| `apps/desktop-host/package.json`、`apps/cli/package.json` | 去掉 `libreoffice-kit`、`skill-office`、`tool-workspace-dependencies` 三条/两条依赖边 | 代码不再引用；留着等于继续把载荷拉进闭包 |
| 相关 spec 与 fixture | 删除 `office*.spec.ts`，同步 host-process / main-startup / runtime-file-policy / prepare-development-runtime / macos-runtime / windows-asar-unpack 的期望 | 行为变了，测试必须跟着变 |

- 模型可见后果：桌面会话不再提供 `load_workspace_dependencies` 工具与 office 技能；`office-to-pdf` 插件行仍在 profile 里但保持禁用，引擎缺失时该能力不可用。
- 共享包 `packages/skill/tool-workspace-dependencies` 未改：它的 manifest 规范仍要求 `python` 字段，所以 node-only 载荷记录 lock 的版本号并声明空发行版映射，冒烟按「有解释器 ⇔ 有发行版记录」校验两侧一致。

规矩：改动写在文件里的 `lcoder:` 前缀注释下，方便 grep 定位，也方便升级时用 `git diff upstream/master...HEAD -- <文件>` 一眼看清。

### T-164 桌面欢迎鉴权清理旧 cookie（扩展 1 个已登记文件与其测试）

开发启动每次让宿主监听随机端口（`--port 0`），宿主按 `host:port` 命名签发 `dsh-auth-*` cookie；Chromium 的 cookie 库只按主机（`127.0.0.1`）归并，不按端口，因此每次启动都留下一个永不过期的新名字。累计约 70 次启动后 `Cookie` 头实测 16,188 字节，加上其余请求头超过 Node 默认 16 KiB 上限，宿主直接回 `431`；欢迎后端 `net.fetch` 的首个 GET 因此不是 2xx，桌面报 `desktop welcome: Web authentication failed` 并以失败退出。旧 authority 的 cookie 永远过不了校验（签名载荷绑定签发时的端口），只是死重。实测同一 profile 修前 71 个 cookie 必失败，修后降到 1 个、正常进页面。

| 文件 | 改什么 | 为什么必须改 |
|---|---|---|
| `apps/desktop/src/main.ts` | 宿主就绪后、`authenticateWebHost` 之前，清掉该 URL 下所有 `dsh-auth-*` cookie（`forgetPreviousHostCookies`）；随后的 token 交换会重新签发本次 authority 的 cookie | Chromium 会话罐由主进程持有（`web-document.ts` 头注写明 the shell owns it），装配层拿不到 `session.cookies`；真正需要的只有本次 authority 的 cookie，历史 cookie 既不能鉴权又只会把请求头顶过 16 KiB |
| `apps/desktop/tests/main-startup.spec.ts` | electron mock 的 `defaultSession.cookies` 接上可观测的 `get`/`remove`；新增用例断言鉴权前读取该 URL，并只按 `dsh-auth-` 前缀删除 | 清理必须钉住「只删自家前缀、且在鉴权前发生」，否则以后放宽前缀会误删同主机的其他本地服务 cookie |

### T-105 开发启动复用（修改 2 个、新增 6 个）

预热态 `start-desktop -NoBuild` 实测 37.4 秒，其中约 35 秒重复做三件与产品无关的事：重建 1572 个 junction 的开发项目目录（2.1–2.9 秒）、重装 254MB 运行时 payload（26–33 秒）、同步拉起 Electron 只问一句 Node 版本（48–395 毫秒）。三处都在 dev 脚本里，装配层与 profile 都在 Electron 起来之后才生效，够不到；运行时侧也没有可挂的插件位。复用判据必须与建链/装配逻辑同源，因此改动只能在脚本内部，不能靠外部开关。输入未变时启动降到 5.9 秒。

默认启动（`start-desktop` 不带 `-NoBuild`）另有一次 `build:artifacts` 加 Desktop bundle，实测 33–37 秒（Host bundle 15.7 秒、Client bundle 16.4 秒、Web 5.4 秒、Typert 7.8 秒）。判定仍然只能在 dev 脚本里做：产物由工作区源码、tsconfig、lock 与构建脚本决定，这两条命令在 profile 与装配层之外。输入未变时默认启动从 47.1 秒降到 6.5 秒；输入变了照旧全量构建，冷缓存（无记录或产物缺失）也全量构建。

| 文件 | 类型 | 改什么 | 为什么必须改 |
|---|---|---|---|
| `apps/desktop/scripts/development-project.ts` | 修改 | `DependencyLinkEntry` 与 `dependencyLinkEntries` 把链接枚举从建链逻辑里抽出来，建链与指纹共用一份；新增 `workspaceDependencyStamps`（workspace 依赖 realpath 与 package.json 戳）、`projectInputsDigest`（release、target、链接集合与链接戳、workspace 依赖戳、host 产物戳、生成器源码戳）、`projectReusable`（记录摘要 + 两处主链接 realpath 校验）；摘要命中直接返回，未命中才删目录重建并在末尾写 `.development-inputs.json`。CLI/Host 版本、`lib/index.js`、pnpm 链接目录的既有校验与报错原样保留 | 这个函数就是每次启动最贵的一步，判据必须与它自己建出来的东西同源（链接集合变了、workspace 依赖版本变了、生成器源码改了都要失效），放在调用方等于把同一套规则写两遍 |
| `apps/desktop/tests/development-project.spec.ts` | 修改 | 追加两个用例：输入未变时复用同一目录（目录 mtime 不变）、hoisted 依赖新增后重链并换摘要；`desktop-runtime.json` 或主链接被删后重建 | 复用是行为变更，没有测试钉住的话，以后改生成逻辑会静默留下过期目录，而开发启动看起来照常成功 |
| `apps/desktop/scripts/development-cache.ts` | 新增 | 缓存原语：`fileStamp`（mtime+大小）、`linkStamp`（不跟随 junction）、`treeDigest`、`inputsDigest`、`readCacheRecord`（缺失/截断/非对象一律当未命中）、`writeCacheRecord`（tmp+rename 原子写） | 三个复用点共用一套判据，避免各写一份戳格式；只服务 desktop 开发脚本，没有插件位可放 |
| `apps/desktop/scripts/electron-node-version.ts` | 新增 | 按 `electron.exe` 路径 + 大小 + mtime 缓存 `process.versions.node`，记录失效才同步拉起 Electron 探测，并对返回值做版本格式校验 | 这是远程模型/界面之外的纯本地探测，每次启动同步起一个 Electron 进程毫无收益；封装成独立函数才能让 dev.ts 少一个 `execFileSync` 依赖 |
| `apps/desktop/scripts/prepare-development-runtime.ts` | 新增 | `cacheInputs` 汇总 target、desktop 版本、pnpm 身份、`lock.json` 全文与戳、组装源码戳（`prepare.ts`、`prune-python-tests.ts`、`tool-workspace-dependencies/src/index.ts`、`prepare-primary-runtime.ts`）、Office 资产树摘要；`payloadReusable` 校验 `runtime.json` 六字段与 pythonPackages 并确认六处入口存在；未命中才动态导入 `prepare-primary-runtime.ts` 重建，`-Smoke` 时再动态导入 smoke 真实执行 payload | 原函数每次 rm 后重装整个 payload，是启动耗时的大头；复用记录放在 `.desktop-build/development/` 而不是 runtime 目录，避免多出一个文件进入打包产物；组装源码进摘要，上游改了装配逻辑会自动失效 |
| `apps/desktop/scripts/development-build-cache.ts` | 新增 | `workspaceInputsDigest` 对构建输入做内容摘要：`packages/`、`apps/`、`vendor/`、`native/`、`scripts/`、`patches/` 全树（跳过 `node_modules`/`lib`/`dist`/`build`/`coverage`/`.vite`/`.desktop-build`/`obj`/`bin`/`tests`、`apps/<app>/scripts`）加根级 `package.json`、`pnpm-lock.yaml`、`pnpm-workspace.yaml`、`tsdown.config.ts` 与五个 `tsconfig*.json`；`recordedBuildReusable` 要求记录格式与摘要一致且四处产物存在（`apps/web/dist/index.html`、`.dsh-build/client-build-environment.json`、两份 `lib` 入口）；`recordSuccessfulBuild` 在两条构建命令都成功后原子写记录 | 默认启动（`dev:desktop`）每次都跑 `build:artifacts` 加 Desktop bundle，实测 33–37 秒，其中 Host/Client bundle 各占 15–16 秒；这些产物只由工作区源码、tsconfig、lock 与构建脚本决定，装配层与 profile 拿不到这两条命令，dev 脚本是唯一能判断“能不能跳过”的地方。排除 tests 与 app 层 scripts 是因为它们不进产物（由 `typecheck`/`test` 覆盖），摘要用内容哈希而不是 mtime，改回同一内容能直接恢复跳过 |
| `apps/desktop/tests/development-build-cache.spec.ts` | 新增 | 覆盖内容摘要随源码变化、改回后恢复；tests/`lib`/app scripts 不算输入而 `apps/web/index.html` 算；无记录、摘要不符、任一产物缺失都不复用 | 这条捷径一旦误判就是“跑旧产物”，必须由测试钉住两侧：该变的重建、不该变的不重建 |
| `apps/desktop/tests/development-cache.spec.ts` | 新增 | 覆盖戳的缺失/链接语义、记录只认完整对象、原子替换、目录树摘要顺序无关与内容敏感 | 缓存判据错了只会表现为「少重建一次」，没有测试很难发现 |
| `apps/desktop/tests/electron-node-version.spec.ts` | 新增 | 覆盖记录命中只探测一次、可执行文件变化或记录删除后复探、不可用版本报错 | 同上，探测失效会导致 release 指纹写错 Node 版本 |
| `apps/desktop/tests/prepare-development-runtime.spec.ts` | 新增 | 覆盖 `payloadReusable`：清单与入口齐全才复用，版本/`pythonPackages` 不符、缺入口、缺清单、截断 JSON、空目录一律重建 | 复用判据必须证明会拒绝失效 payload，否则会把坏运行时当成就绪 |

`apps/desktop/scripts/dev.ts`（已登记）本次追加：Node 版本探测改用缓存函数、运行时准备改调 `prepareDevelopmentRuntime`，默认启动先用 `workspaceInputsDigest` 判断是否跳过 `build:artifacts` 与 Desktop bundle，并去掉对 `prepare-primary-runtime.ts` 的静态导入（命中路径不再加载 tar/extract-zip 链）。登记行不重复，改动见上表判据。

### T-120 登录页自绘拖拽（扩展 3 个已登记文件）

登录页标题栏原先用 `-webkit-app-region: drag`；drag 区不向页面派发鼠标事件，标题栏上的悬停装饰因此永远不出现。改为自绘拖拽后，工作台顶栏的原生 drag 区保持不变，只扩展已登记的主进程与 preload 接触面。

| 文件 | 扩展 | 为什么必须改 |
|---|---|---|
| `apps/desktop/src/main.ts` | Windows 分支新增 `windowDrag` 处理器：按下时记录窗口位置与屏幕坐标，按差值 `setPosition`；窗口已最大化时先还原再跟随 | 移动窗口只能由主进程做，装配层与页面都拿不到 `BrowserWindow` |
| `apps/desktop/src/ipc.ts` | 新增 `windowDrag` 私有通道、`DesktopWindowDragRequest` 类型与窗口桥上的 `drag(request)` | 通道名与消息类型是 preload 与页面共用的单一来源 |
| `apps/desktop/src/preload-app.ts` | Windows 窗口桥暴露 `drag(request)` | `contextBridge` 只能由 preload 注入，插件层无法补这一条 |

### T-203 品牌更名 Maniu / 慢牛（修改 1 个脚本、1 个欢迎页字标、安装器文案与快照）

产品口径：品牌名 Maniu，中文名慢牛，广告语中文「稳，才跑得远」/ 英文 Steady wins the long run.。内部标识（`ai.lansi.maniu`、`maniu` scheme、`@maniu/*`、`DSH_HOME`、更新缓存目录、下载/发布前缀）保持不变。

| 文件 | 改什么 | 为什么必须改 |
|---|---|---|
| `apps/desktop/scripts/desktop-product-identity.mjs` | `MANIU_RELEASE_IDENTITY` 的 `productName` 改为 `Maniu`、`artifactPrefix` 改为 `maniu-`、应用标识改为 `ai.lansi.maniu`、协议改为 `maniu`、更新缓存目录改为 `maniu-updater`；下载前缀、固定下载目录、更新前缀与 tag 前缀保持 `lcoder*` | 产品名决定 exe、安装目录、快捷方式、协议显示名与版权；产物前缀是发布文件名。下载与更新路径已接云端，不在本次改动面 |
| `apps/desktop/renderer/assets/welcome-brand.svg` | 上游 DeepSeek 字标矢量路径整份换成 Maniu 字标：`<text>` 自绘、宽 472 高 40、深浅色各自取色、无位图无外链；中文用页面字体族回退 | 欢迎页品牌图是主进程渲染的第一视觉面；装配层与 locale 只改 alt，不改 SVG 内容 |
| `apps/desktop/installer/locales/*.json`、`installer/extract-report.h` | 八种安装界面语言与解包错误报告里的 `DeepSeek Harness` 改为 `Maniu` | NSIS 安装器的运行中/启动失败/路径归属提示与错误报告都由这些文件直出，没有配置覆盖入口 |
| `apps/desktop/tests/desktop-product-identity.spec.ts`、`tests/desktop-package-environment.spec.ts` | 产品名、产物前缀、exe 名、卸载显示名与版权期望改为 Maniu / `maniu-` | 身份常量是发布产物名的单源；夹具不跟改会让测试与真实产物不一致 |
| `apps/desktop/tests/background-notice.spec.ts`、`tests/expected/fatal*.txt`、`tests/expected/welcome/*.txt` | 品牌文案与广告语期望改为 Maniu / 慢牛 Maniu；欢迎页快照同步新品牌与「稳，才跑得远」 | 这些快照原先仍写上游 `DeepSeek Harness`，是既有红项；本次改名一并把用户可见期望对齐 |

### 计划接触面（T-78 至 T-82）

以下文件已在 `contact-surface.txt` 登记。T-78 已落地的行标「已落地」；其余仍待对应任务。T-78 还会扩展上表已登记的 `apps/desktop/src/main.ts`、`ipc.ts`、`preload-app.ts`、`locale.ts`、`tests/main-startup.spec.ts` 与 `tests/expected/*.json`，不重复列行。

落地方式统一为「内部变量 + 上游默认值」：上游脚本读新的内部变量，读不到时保留上游字面量；Maniu 的值由 `apps/desktop/scripts/desktop-product-identity.mjs` 持有，由已登记的 `desktop-package-environment.mjs` 在加载发布配置时注入。这样上游 CI、更新资格自测与既有夹具都不必改动，同步上游时冲突面最小。代价是：只走 `pnpm package:desktop:*` 与 `upload:*` 这些经加载器的路径才拿到 Maniu 身份；绕过加载器直接调打包函数会得到上游身份。

| 文件 | 改什么 | 为什么必须改 |
|---|---|---|
| `apps/desktop/scripts/electron-builder-config.mjs` | 已落地：产品名、协议、产物前缀、更新缓存目录、打包后的产品名、麦克风说明、未签名更新开关 | 应用包身份与协议注册只在这里，插件与 profile 都改不了 |
| `apps/desktop/scripts/desktop-package-environment.mjs` | 已落地：把 `MANIU_*` 映射到内部变量并提供 Maniu 身份；本机默认应用标识改为 `ai.lansi.maniu` | 目标 dotenv 加载器是本地打包与上传的唯一入口 |
| `apps/desktop/scripts/desktop-auto-update-environment.mjs` | 已落地：生产源改由环境提供（写死的 `download.deepseek.com` 已移除）、`lcoder-desk` 前缀、Maniu 固定下载文件名 | 更新目标与固定下载名由它解析 |
| `apps/desktop/scripts/desktop-auto-update-environment.d.mts` | 已落地：固定下载名声明增加可选 `env` 参数 | 类型面必须与实现同步，否则调用方拿不到新参数 |
| `apps/desktop/scripts/desktop-build-version.mjs` | 已落地：接受不继承上游产品版本的独立 Maniu 发布版本 | 现有校验强制构建版本继承 `0.2.2-alpha.2` |
| `apps/desktop/scripts/desktop-build-version.d.mts` | 已落地：发布版本常量、校验与完整版本校验的声明 | 类型面必须与实现同步 |
| `apps/desktop/scripts/package-target.ts` | 已落地：`lcoder-` 产物名与 macOS 应用路径 | 它命名 DMG 并驱动目标构建 |
| `apps/desktop/scripts/package-macos.ts` | 已落地：`Maniu.app` 包名与产物基名 | 它按名字复制与提升已签名应用 |
| `apps/desktop/scripts/desktop-upload-plan.ts` | 已落地：`lcoder-` 产物基名与固定下载 key | 上传校验会把文件名与已打包发布对齐 |
| `apps/desktop/scripts/desktop-edgeone.ts` | 已落地：固定下载名接收发布环境 | 刷新 URL 必须指向上传的同一个对象 |
| `apps/desktop/scripts/desktop-publish-config.ts` | 已落地：生产源校验从写死的上游下载源改为环境配置的 Maniu 源 | 当前守卫写死上游生产源 |
| `apps/desktop/scripts/desktop-release-tag.ts` | 已落地：`lcoder-v` 发布标签前缀 | 生产上传会给打包提交打标签 |
| `apps/desktop/tests/desktop-auto-update-environment.spec.ts` | 已落地：生产部署改为必须提供公开源 | 行为变更必须由测试钉住 |
| `apps/desktop/tests/desktop-package-environment.spec.ts` | 已落地：本机默认身份与 `MANIU_*` 契约 | 行为变更必须由测试钉住 |
| `apps/desktop/tests/desktop-upload-plan.spec.ts` | 已落地：生产作业环境声明 `DOWNLOAD_PROD_ORIGIN` | 生产源改由环境提供后，上传计划不再有内建默认源 |
| `apps/desktop/tests/upload-target.spec.ts` | 已落地：生产环境与 purge 桩声明 `DOWNLOAD_PROD_ORIGIN` | 同上，缓存刷新 URL 依赖环境提供的生产源 |
| `apps/desktop/tests/desktop-edgeone.spec.ts` | 已落地：生产刷新环境声明 `DOWNLOAD_PROD_ORIGIN` | 同源缺口：生产源改由环境提供 |
| `apps/desktop/src/single-instance.ts` | 第二实例回调带上参数 | 协议 URL 通过第二实例参数到达 |
| `apps/desktop/src/update-presentation.ts` | 呈现已安装版本与通道 | 设置页要显示版本与通道 |
| `apps/desktop/.env.windows.example` | 已落地：`MANIU_*` 变量名与 Maniu 应用标识 | 操作者从示例起步 |
| `apps/desktop/.env.macos.example` | 已落地：`MANIU_*` 变量名、Maniu 应用标识与未签名说明 | 操作者从示例起步 |

T-81 的真实上传、CDN 刷新与 T-82 的签名公证都只改发布配置与打包脚本；上游 CI 工作流首期不动，macOS 打包在用户机器上完成。

只走上游 CI 的产物名解析仍写死上游前缀，本期未改：`desktop-build-version-discovery.ts` 的产物正则、`retain-desktop-ci.ts` 的基名、`smoke-packaged-runtime.ts` 与 `verify-retained-desktop.ts` 的 `DeepSeek Harness.app`、`installed-update-*` 自测命名空间。它们不在 T-78 打包路径上；要让 CI 发布 Maniu 产物时再逐个登记改动。运行时侧 `src/main.ts` 的 `setAsDefaultProtocolClient('dsh')` 与 `dsh://open` 判定也保持上游值：安装包已按 `lcoder` 注册协议，运行时的协议路由与参数转交属 T-79/T-80。

---

## 4. 检查和验证

从仓库根目录执行。检查依赖已安装的 Node 和 pnpm 工作区，不需要模型密钥。

| 命令 | 结果 |
|---|---|
| `node maniu/scripts/engine-audit.mjs` | 读取 Git 跟踪及未忽略的文件，列出导入、包声明、profile 插件、桌面白名单、上游源码改动和恢复的目录。发现恢复目录时退出码为 1 |
| `node maniu/scripts/engine-watch.mjs` | 查询官方 GitHub 标签，按语义版本比较，包含预发布。候选已缓存在本地时检查包和接口。未缓存时返回 `uncached`，不下载源码 |
| `node maniu/scripts/engine-watch.mjs --watch` | 在忽略的 `maniu/logs/engine-watch.json` 中覆盖最近一次状态。首次、状态变化、48 小时无成功检查后的下次执行才输出。失败为 `unknown`，退出码 2，不更新上次成功时间 |
| `node --test maniu/scripts/engine-check.test.mjs` | 离线验证版本排序、去重、过期、目录和安装包拦截 |
| `node maniu/scripts/engine-smoke.mjs` | 在构建产物上使用临时目录和测试凭据，启动实际 profile，读取模型、创建会话、选定模型、重启并读回会话。结束后删除本次临时目录 |

静态检查结果 `blocked` 列出已发现的阻塞项。`needs-runtime-tests` 仍需运行时验证。新工作树先按项目规则执行 `worktree.cmd -Action provision` 和 `-Action build -Full`，再执行 `pnpm run build:check`、慢牛测试、上述检查和真实安装包验证。验收还需覆盖流式响应、取消、权限、提问、工具、原型及角色配置。正式切换需人工确认。

监测会比对人才服务和策略直接调用的 `agentPresets` 方法与候选版注册表的公开实例方法。以 `0.3.0-rc.2` 为例，人才插件读取预设声明的 `definitionPlugins` 和检查工具权限的 `definitionScope` 都是慢牛本地扩展。候选版可用 `acquireScope` 在读取工具期间持有作用域，读取结束后必须释放。继承预设的插件配置仍需另行接入。

日常监测不运行 `git fetch`，也不自动安装或切换引擎。旧的 `upstream-sync-check.cmd` 仅用于检查分支提交和文件交集。

## 5. 演练记录

| 日期 | 从 → 到 | 上游动了几个我们碰过的文件 | 冲突 | 处理 |
|---|---|---|---|---|
| 2026-11-02 | — | — | — | 初始化，尚未同步过 |
| 2026-12-15 | `0.2.2-alpha.2` → `0.3.0-rc.2` | 0（按最小闭包独立同步，未整仓合并） | 0 | `engine-sync.mjs` 独立同步；移除 `dsh-api-account-controller`；人才插件改用 `acquireScope` + `readDocument` 去补丁；模型目录切至 `models/catalog`；宿主认证适配 `authentication.register`；旧版保留于 `lcoder/engine-0.2.2-alpha.2` |

---

## 6. 防漂移的三条硬约束

1. **不直接 import 上游内部路径。** 只用 `@deepseek-ai/*` 的包导出。中间隔一层 `lcoder-kernel` 自己的 adapter——上游重构时只改 adapter，不动业务代码。
2. **改上游只改装配层。** 例如在 `apps/desktop` 的 client 组合里加一行挂载，而不是改它组件的内部实现。
3. **新增接触点必须人工评审。** `upstream-diff.sh` 只能告诉你"上游动了你碰过的东西"，判断不了"你这次是不是改深了"。
