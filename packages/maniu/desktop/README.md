---
description: "Maniu's Electron shell for T-187 S1, T-190 M3, and T-191 M1: a frameless window with synchronized maximize state and drag regions, a supervised host profile process, a self-written token-to-cookie/unary-POST/WS-mux/$events link layer with waterfall outcomes, a localized menu and tray, and a narrow renderer IPC surface."
kind: "package-reference"
---

# @maniu/desktop

English | [中文](README.zh.md)

<a id="summary"></a>
## Summary

主进程内的 S1 竖切，只覆盖「起宿主 → 登录门禁 → 列会话 → 发一条 → 流式正文 → 重启读历史」：

- `src/host-entry.ts` / `src/profile.ts`: run `runProfile` on `<DSH_HOME>/profiles/lcoder`, composed from four patch layers; packaged mode links `resources/dsh/node_modules` so plugin names resolve.
- `src/host-supervisor.ts`：拉起/关停宿主子进程，读 `ready`/`fatal` IPC。
- `src/link.ts`：主进程内协议适配层——launch token 换 cookie（`interactions=answer`）、一元 `POST /api/<ns>/<method>`、WS `/api/remote.mux`、`$events`；流白名单含 `session/follow`、`session/control`、`workspace/follow`；waterfall 请求与撤回都转发给渲染端。
- `src/preload.ts` / `src/ipc.ts`：只暴露 call/stream/events/waterfall/window 的窄 IPC；审批与提问的回执经 `maniu:event-result` 原样带回宿主。
- `src/main.ts` / `src/window.ts`：单实例、frameless 主窗口（最小 520×600）、渲染产物加载、最大化/全屏状态推送。
- `src/menu.ts` / `src/tray.ts` / `src/desktop-locale.ts` / `src/preferences.ts`：本地化应用菜单（含缩放与全屏快捷键）、托盘打开/退出；皮肤、字体、字号、字重与语言由渲染端经 `maniu:preferences-write` 交给主进程同步写入 userData 的 `lcoder-preferences.json`，启动时由 `maniu:preferences-read` 下发。用户选择的落盘不依赖退出流程，确定性退出的 SIGKILL 不会丢偏好。
- `src/home.ts`：宿主 home 解析——发布态固定 `~/.dsh`，开发态用仓内 `.dsh-home`；显式 `DSH_HOME` 优先，启动器与探针不受影响。
- 关窗即退出；主进程按 `api-session/status` 维护在跑会话，空闲直接退出，有回合在跑时经 `maniu:close-request` 交给渲染端确认，确认后同一条关窗再放行。托盘只在运行期提供「回到窗口 / 退出」；关停有 12 秒硬上限，超时先杀宿主再强制退出，绝不静默驻留。

<a id="table-of-contents"></a>
## Table of Contents

- [Summary](#summary)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="model-experience"></a>
## Model Experience

### Session transport

#### What the model sees

Nothing of its own: the shell only carries `session.prompt` text into the Host and renders `session.follow` frames back; every tool and prompt comes from the Host profile.

#### Token effect

Only the text submitted through `session.prompt` enters the request; the window, IPC, and link layers add no tokens.

#### KV Cache effect

One follow stream per selected session leaves the Host's request prefix reusable across consecutive prompts until the preset or tool set changes.

## Known Limitations and Deferred Work

- 更新尚未接入 `electron-updater`；设置页与菜单只给「当前版本 + 手动下载说明」，安装入口不可用。
- 托盘只提供打开与退出；关闭窗口仍直接退出，没有「最小化到托盘」。
- 运行中关窗确认只在渲染端可用时生效；渲染进程异常时关窗被拒绝，需要强制结束进程。
- Windows 首版只产未签名安装包，不含自动更新、安装期锁与深链处理；签名与 feed 步骤见 [maniu/windows-packaging.md](../../../maniu/windows-packaging.md)。

### Dev Note

Before launch the desktop checks the DSH version resolved from the host entry against the [engine configuration](src/engine.ts). A mismatch stops startup. The renderer requests the catalog through `maniuModels/list` and the main process selects the pinned route. Windows packaging [checks the distribution](../../../maniu/scripts/engine-footprint.mjs) after copying the host.

构建与启动见 [maniu/s1.md](../../../maniu/s1.md)；Windows 打包见 [maniu/windows-packaging.md](../../../maniu/windows-packaging.md)。

The browse button's directory picker goes through the main process `maniu:pick-directory` and `dialog.showOpenDialog` (cancel returns null, failures report the reason); it starts at the current project path, falls back to the nearest existing ancestor and then the last successful pick, and persists successful picks in desktop preferences. The host `directory-picker` stays disabled in the release profile; do not mix the two.
