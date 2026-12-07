/** 主进程与渲染端共用的窄 IPC 契约（S1）。 */

import type { ScannedResourceCodeDir } from './resource-distill-scan.ts'

export type { ScannedResourceCodeDir } from './resource-distill-scan.ts'

/** 渲染端可见的 IPC 通道名；主进程与 preload 都从这里取，避免字面量漂移。 */
export const IPC_CHANNELS = {
  hostState: 'lcoder:host-state',
  hostStateNow: 'lcoder:host-state-now',
  call: 'lcoder:call',
  streamOpen: 'lcoder:stream-open',
  streamCancel: 'lcoder:stream-cancel',
  streamFrame: 'lcoder:stream-frame',
  events: 'lcoder:events',
  waterfall: 'lcoder:waterfall',
  waterfallCancel: 'lcoder:waterfall-cancel',
  eventResult: 'lcoder:event-result',
  window: 'lcoder:window',
  closeRequest: 'lcoder:close-request',
  confirmClose: 'lcoder:close-confirm',
  windowState: 'lcoder:window-state',
  windowStateNow: 'lcoder:window-state-now',
  appInfo: 'lcoder:app-info',
  update: 'lcoder:update',
  locale: 'lcoder:locale',
  preferencesRead: 'lcoder:preferences-read',
  preferencesWrite: 'lcoder:preferences-write',
  pickDirectory: 'lcoder:pick-directory',
  /** 选择代码目录并只读扫描，供资源库 AI 沉淀使用。 */
  pickAndScanResourceCodeDir: 'lcoder:pick-and-scan-resource-code-dir',
  /** 主窗请求打开独立原型预览窗口。 */
  prototypePreviewOpen: 'lcoder:prototype-preview-open',
  /** 预览窗口把点选元素上报给主进程。 */
  prototypeSelectionReport: 'lcoder:prototype-selection-report',
  /** 主进程把点选元素转发给主窗渲染端。 */
  prototypeSelection: 'lcoder:prototype-selection',
  /** 工作台请求截取当前激活预览的整页渲染图。 */
  prototypeStudioCapturePreview: 'lcoder:prototype-studio-capture-preview',
  /** 工作台请求跑一次 DOM 视觉体检并返回问题清单与整页图。 */
  prototypeStudioRunVisualAudit: 'lcoder:prototype-studio-run-visual-audit',
  /** 主进程下发到原型画布的体检标注路径；空数组清除红框。 */
  prototypeStudioAuditMarks: 'lcoder:prototype-studio-audit-marks',
  /** 主窗请求打开 Prototype Studio 多视图工作台。 */
  prototypeStudioOpen: 'lcoder:prototype-studio-open',
  /** 切换工作台的视图模式。 */
  prototypeStudioSetMode: 'lcoder:prototype-studio-set-mode',
  /** 切换原型画布的交互/选择模式。 */
  prototypeStudioSetInteraction: 'lcoder:prototype-studio-set-interaction',
  /** 重载工作台的暂存版与正式版 HTML。 */
  prototypeStudioLoadHtml: 'lcoder:prototype-studio-load-html',
  /** 给原型画布标记需要修改的 DOM 路径。 */
  prototypeStudioHighlightPaths: 'lcoder:prototype-studio-highlight-paths',
  /** 把本轮正在修改的 DOM 路径同步到画布，画布据此绘制流光覆盖层。 */
  prototypeStudioSetEditingPaths: 'lcoder:prototype-studio-set-editing-paths',
  /** 把已选锚点编号同步到画布，画布按编号绘制常驻选中态。 */
  prototypeStudioSyncAnchors: 'lcoder:prototype-studio-sync-anchors',
  /** 胶囊悬停时让画布闪烁对应元素；null 清除。 */
  prototypeStudioHoverAnchor: 'lcoder:prototype-studio-hover-anchor',
  /** 请求画布把指定元素的同类项一次性全部上抛。 */
  prototypeStudioSelectSimilar: 'lcoder:prototype-studio-select-similar',
  /** 请求画布居中定位并闪烁指定锚点元素。 */
  prototypeStudioFocusAnchor: 'lcoder:prototype-studio-focus-anchor',
  /** 设置全屏置顶模式下协作浮窗的位置与尺寸。 */
  prototypeStudioSetFloatingBounds: 'lcoder:prototype-studio-set-floating-bounds',
  /** 主进程下发到原型画布 preload 的检查器控制（交互模式与高亮路径）。 */
  prototypeStudioInspectControl: 'lcoder:prototype-studio-inspect-control',
  /** 主进程请求画布原地应用新 HTML；画布经结果通道回执。 */
  prototypeStudioHotPatch: 'lcoder:prototype-studio-hot-patch',
  /** 原型画布 preload 回执原地热更新是否生效。 */
  prototypeStudioHotPatchResult: 'lcoder:prototype-studio-hot-patch-result',
  /** 主进程把工作台的停靠状态推给主窗（最小化后显示恢复胶囊）。 */
  prototypeStudioDockState: 'lcoder:prototype-studio-dock-state',
  /** 主窗请求恢复或关闭停靠的工作台。 */
  prototypeStudioRestore: 'lcoder:prototype-studio-restore',
  /** 原型画布 preload 单向通知主进程微调并排对比的左右比例。 */
  prototypeStudioCompareResize: 'lcoder:prototype-studio-compare-resize',
  /** 协作界面单向通知主进程按像素增量调整分屏右栏宽度。 */
  prototypeStudioResizePanel: 'lcoder:prototype-studio-resize-panel',
  /** 原型画布 preload 单向通知主进程 body 激活页变化（画布内点导航切页）。 */
  prototypeStudioPageChanged: 'lcoder:prototype-studio-page-changed',
  /** 工作台请求主窗恢复并聚焦到指定会话。 */
  focusSessionInMainWindow: 'lcoder:focus-session-in-main-window',
  /** 主进程把「聚焦会话」请求转发给主窗渲染端。 */
  focusSession: 'lcoder:focus-session',
  /** 启动受控项目预览进程。 */
  projectRunnerStart: 'lcoder:project-runner-start',
  /** 停止受控项目预览进程。 */
  projectRunnerStop: 'lcoder:project-runner-stop',
  /** 查询受控项目预览进程当前快照。 */
  projectRunnerStatus: 'lcoder:project-runner-status',
  /** 主进程向渲染端推送受控项目预览进程状态与日志增量。 */
  projectRunnerState: 'lcoder:project-runner-state',
  /** 用系统默认浏览器打开受限本地预览地址。 */
  openExternalUrl: 'lcoder:open-external-url',
  /** 主进程向所有窗口广播权威 pending 快照。 */
  pendingSnapshot: 'lcoder:pending-snapshot',
  /** 渲染端首次加载时拉取当前 pending 快照。 */
  pendingNow: 'lcoder:pending-now',
  /** 回合结束/停跑后按会话清理 pending。 */
  pendingClearSession: 'lcoder:pending-clear-session',
  /** 会话目录被任一窗口改写后，主进程通知主窗刷新侧栏。 */
  sessionsChanged: 'lcoder:sessions-changed',
  /** 渲染端请求开启局域网手机预览服务。 */
  startMobilePreview: 'lcoder:mobile-preview-start',
  /** 渲染端请求替换手机预览的 HTML 并通知在线设备刷新。 */
  updateMobilePreview: 'lcoder:mobile-preview-update',
  /** 渲染端请求停止手机预览并释放端口。 */
  stopMobilePreview: 'lcoder:mobile-preview-stop',
  /** 新窗口补读当前手机预览状态。 */
  mobilePreviewStateNow: 'lcoder:mobile-preview-state-now',
  /** 主进程向全部窗口广播手机预览状态。 */
  mobilePreviewState: 'lcoder:mobile-preview-state',
} as const

/** 宿主子进程生命周期状态。 */
export type HostState =
  | { readonly kind: 'starting' }
  | { readonly kind: 'ready'; readonly url: string }
  | { readonly kind: 'fatal'; readonly detail: string }
  | { readonly kind: 'stopped' }

/** 宿主 Remote 失败字段。 */
export interface RemoteFailure {
  readonly code: string
  readonly message: string
  readonly details?: object
}

/** 一次一元调用的结果。 */
export type RemoteResult<T = unknown> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: RemoteFailure }

/** 一条逻辑流的帧。 */
export type StreamFrame =
  | { readonly kind: 'item'; readonly value: unknown }
  | { readonly kind: 'end' }
  | { readonly kind: 'error'; readonly error: RemoteFailure }

/** 宿主 `$events` 的普通事件。 */
export interface HostEvent {
  readonly name: string
  readonly args: readonly unknown[]
}

/** 宿主 `$events` 的 waterfall 事件；渲染端画卡并把 outcome 原样回执。 */
export interface HostWaterfall {
  readonly name: string
  readonly clientId: string
  readonly eventId: string
  /**
   * 发起这次交互的 agent 标识；与会话标识是同一个值，wire 上是普通字符串。
   * 渲染端用它做字符串相等归属，不从 clientId、问题内容或到达时间推断。
   */
  readonly agentId: string
  readonly request: object
}

/** 宿主撤回一条等待中的 waterfall（回合被停掉或请求超时）。 */
export interface HostWaterfallCancel {
  readonly eventId: string
}

/** 主进程权威 pending 快照里的一条交互；跨窗口只同步这些字段。 */
export interface PendingInteractionSnapshot {
  readonly eventId: string
  readonly clientId: string
  /** waterfall 事件名：`approval/request` 或 `user-questions/request`。 */
  readonly name: string
  readonly request: object
  /** 发起交互的 agent 标识，与会话标识同值；空串表示无关联会话。 */
  readonly agentId: string
}

/** 客户端对 waterfall 的回执。 */
export type EventOutcome =
  | { readonly kind: 'next' }
  | { readonly kind: 'result'; readonly value?: unknown }
  | {
    readonly kind: 'rejected'
    readonly error: { readonly name: string; readonly message: string; readonly code?: string }
  }

/** 自绘标题栏的窗口动作。 */
export type WindowAction = 'minimize' | 'toggle-maximize' | 'close'

/** 关窗确认请求：主进程判定有回合在跑时才下发。 */
export interface CloseRequest {
  /** 当前在跑的会话数。 */
  readonly running: number
}

/** 主窗口的最大化与全屏实况；自绘标题栏据此切换按钮语义。 */
export interface WindowStateInfo {
  readonly maximized: boolean
  readonly fullscreen: boolean
}

/** 界面语言；主进程菜单与托盘跟随同一个值。 */
export type DesktopLocaleId = 'zh' | 'en'

/** 三态外观；与渲染端三态取值同一组字面量，字段名 skin 保持 IPC 契约不变。 */
export const DESKTOP_SKINS = ['light', 'dark', 'system'] as const

/** 外观标识。 */
export type DesktopSkinId = (typeof DESKTOP_SKINS)[number]

/** 八套字体；与渲染端 `FontId` 同一组字面量。 */
export const DESKTOP_FONTS = ['system', 'modern', 'yahei', 'dengxian', 'noto', 'serif', 'kai', 'mono'] as const

/** 字体标识。 */
export type DesktopFontId = (typeof DESKTOP_FONTS)[number]

/** 四档界面字重；与渲染端 `FontWeightId` 同一组字面量。 */
export const DESKTOP_FONT_WEIGHTS = ['light', 'normal', 'medium', 'bold'] as const

/** 界面字重标识。 */
export type DesktopFontWeightId = (typeof DESKTOP_FONT_WEIGHTS)[number]

/** 界面字号下限。 */
export const MIN_DESKTOP_FONT_SIZE = 12

/** 界面字号上限。 */
export const MAX_DESKTOP_FONT_SIZE = 18

/** 默认界面字号。 */
export const DEFAULT_DESKTOP_FONT_SIZE = 14

/**
 * 跨重启保留的界面偏好。
 *
 * 写盘发生在主进程的每次用户选择，而不是退出时：确定性退出会直接终止
 * 进程，渲染端 localStorage 的末批写入可能来不及落盘。
 */
export interface DesktopPreferences {
  readonly skin: DesktopSkinId
  readonly font: DesktopFontId
  /** 界面字号，1 px 步进的 12–18 整数。 */
  readonly fontSize: number
  readonly fontWeight: DesktopFontWeightId
  readonly locale: DesktopLocaleId
  /** 上次成功选择的目录；取消对话框不更新，作为下次选择的起始目录。 */
  readonly lastPickedDirectory: string | null
}

/**
 * 一次更新检查的结果。
 *
 * 新壳当前没有接入更新源，`unavailable` 是正常空态而不是失败：界面必须
 * 解释「这个构建不能检查更新」，不能显示成网络错误或永远转圈。
 */
export type UpdateCheck =
  | { readonly kind: 'unavailable'; readonly version: string; readonly reason: 'no-feed' }
  | { readonly kind: 'checking'; readonly version: string }
  | { readonly kind: 'up-to-date'; readonly version: string }
  | { readonly kind: 'error'; readonly version: string; readonly detail: string }

/** 主进程目录选择的回执；失败带人能读的原因，不静默变成取消。 */
export type DirectoryPickResult =
  | { readonly ok: true; readonly path: string | null }
  | { readonly ok: false; readonly message: string }

/** 只读扫描的回执；失败带人能读的原因，不静默变成空结果。 */
export type ResourceCodeDirPickResult =
  | { readonly ok: true; readonly value: ScannedResourceCodeDir | null }
  | { readonly ok: false; readonly message: string }

/** 预览元素的视口矩形；坐标与尺寸均为整数像素。 */
export interface PrototypeSelectionRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** 点选元素时截下的局部渲染图；base64 不带 data URL 前缀。 */
export interface PrototypeSelectionSnapshot {
  readonly mediaType: 'image/png'
  readonly dataBase64: string
  readonly width: number
  readonly height: number
}

/** DOM 视觉体检能报出的问题类别。 */
export const PROTOTYPE_VISUAL_AUDIT_KINDS = ['low-contrast', 'overlap', 'overflow', 'runtime-error'] as const

/** 视觉体检问题类别。 */
export type PrototypeVisualAuditIssueKind = (typeof PROTOTYPE_VISUAL_AUDIT_KINDS)[number]

/** 一条视觉体检问题；message 是已算好数字的人话摘要。 */
export interface PrototypeVisualAuditIssue {
  readonly kind: PrototypeVisualAuditIssueKind
  readonly message: string
  /** 问题元素从 body 起的 DOM 路径。 */
  readonly domPath: string
  /** 关键计算样式摘要；便于模型定位。 */
  readonly css?: string
  /** 问题元素视口矩形；用于画红框与计算截图范围。 */
  readonly rect?: PrototypeSelectionRect
}

/** 一次视觉体检的结果；有异常时附整页渲染图。 */
export interface PrototypeVisualAuditResult {
  readonly issues: readonly PrototypeVisualAuditIssue[]
  /** 所有问题矩形的并集（外扩并裁剪到视口）；没有矩形时缺省。 */
  readonly unionRect?: PrototypeSelectionRect
  /** 整页截图；没有异常或截图失败时缺省。 */
  readonly snapshot?: PrototypeSelectionSnapshot
}

/** 独立预览窗口点选元素的上报信息；只含元素自身，不含宿主或页面外数据。 */
export interface PrototypeSelectionInfo {
  /** 从 body 到元素的 DOM 路径；元素级修改按它定位。 */
  readonly domPath: string
  /** 元素的 outerHTML（已剥掉脚本与事件属性并截断）。 */
  readonly html: string
  /** 关键计算样式，形如 `color: #333; font-size: 16px`。 */
  readonly css: string
  /** 元素的可读短名（aria-label、首段可见文本或标签标识），最多 80 字符。 */
  readonly label?: string
  /** 元素在视口中的外扩矩形；过小或不可截图时缺省。 */
  readonly rect?: PrototypeSelectionRect
  /** 点选时自动截下的局部渲染图；主进程截图失败时缺省。 */
  readonly snapshot?: PrototypeSelectionSnapshot
  /** 画布内同结构/同类元素的匹配数（含自身）；少于 2 处时缺省。 */
  readonly similarCount?: number
}

/** Prototype Studio 的视图模式：分屏、全屏置顶浮窗、并排对比、悬浮态并排对比。 */
export type PrototypeStudioMode =
  | 'split'
  | 'fullscreen-pinned'
  | 'compare-side-by-side'
  | 'compare-fullscreen-pinned'

/** 原型画布当前是普通交互还是元素选择。 */
export type PrototypeInteractionMode = 'interact' | 'select'

/** 全屏置顶模式下协作界面浮窗的位置与尺寸；x/y 为负表示靠右/靠上自动定位。 */
export interface PrototypeStudioFloatingBounds {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  /** 折叠后收缩为胶囊条，只保留标题高度。 */
  readonly collapsed?: boolean
}

/** 已应用的浮窗矩形：负坐标已解析成实际的贴边位置。 */
export interface PrototypeStudioFloatingRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** 打开 Prototype Studio 的请求；html 为暂存版，beforeHtml 为并排对比用的正式版。 */
export interface PrototypeStudioOpenRequest {
  readonly requirementId: string
  readonly sessionId?: string
  readonly html: string
  readonly beforeHtml?: string
  readonly mode?: PrototypeStudioMode
}

/** 重载工作台画布的内容；highlightDomPaths 是需要在暂存版上标记修改的 DOM 路径。 */
export interface PrototypeStudioHtmlPayload {
  readonly html: string
  readonly beforeHtml?: string
  readonly highlightDomPaths?: readonly string[]
}

/**
 * 主进程发给画布的原地热更新请求。
 *
 * `requestId` 原样带回结果通道，用来把并发请求和迟到的回执配对。
 */
export interface PrototypeStudioHotPatchRequest {
  readonly requestId: string
  readonly html: string
}

/** 画布对原地热更新的回执；`applied` 为 false 时主进程回退整页 loadURL。 */
export interface PrototypeStudioHotPatchResult {
  readonly requestId: string
  readonly applied: boolean
  readonly patchedPages: number
}

/** 画布上常驻的已选锚点：序号从 1 起，按 domPath 定位元素。 */
export interface PrototypeStudioSelectedAnchor {
  readonly domPath: string
  readonly index: number
}

/** 主进程下发到原型画布 preload 的检查器控制载荷。 */
export type PrototypeStudioInspectControl =
  | { readonly interactionMode: PrototypeInteractionMode }
  | {
    /**
     * 宿主键盘的 Alt 状态：按住 Alt 时工作室窗口里任何视图（协作界面或另一块画布）
     * 收到按键，都由主进程统一转发；画布以此为准，自己的键盘只服务独立预览窗口。
     */
    readonly altPressed: boolean
  }
  | { readonly highlightDomPaths: readonly string[] }
  | { readonly compareBadge: string; readonly resizeEdge?: 'left' | 'right' | undefined }
  | {
    /** 已选锚点编号；空数组清掉画布上的常驻选中态。 */
    readonly selectedAnchors?: readonly PrototypeStudioSelectedAnchor[]
    /** 胶囊悬停的目标元素；null 清除闪烁。 */
    readonly hoveredDomPath?: string | null
    /** 请求画布把该元素的同类项批量上抛。 */
    readonly selectSimilarDomPath?: string
    /** 请求画布居中定位并闪烁该元素。 */
    readonly focusDomPath?: string
    /** 本轮正在修改的 DOM 路径；画布据此绘制流光覆盖层，空数组清除。 */
    readonly editingDomPaths?: readonly string[]
  }

/**
 * Prototype Studio 在主窗上的停靠状态。
 *
 * 工作台最小化后不占系统任务栏条目：主窗右下角据此显示恢复胶囊，
 * `open` 为 false 表示工作台已关闭，胶囊随之消失。
 */
export interface PrototypeStudioDockState {
  readonly open: boolean
  readonly minimized: boolean
  /** 胶囊上显示的需求编号；工作台已关闭时缺省。 */
  readonly requirementId?: string
}

/** 主窗对停靠工作台的动作：恢复窗口或直接关闭。 */
export type PrototypeStudioDockAction = 'restore' | 'close'

/** 原型画布切页上报：只带新的激活页 id，不带任何页面内容。 */
export interface PrototypeStudioPageInfo {
  /** body[data-active-page] 的当前值。 */
  readonly pageId: string
}

/** 手机扫码预览下拉框里的一条局域网地址。 */
export interface LanAddressOption {
  /** 形如 `192.168.31.108` 的 IPv4 地址。 */
  readonly address: string
  readonly name: string
  /** 首块真实网卡；虚拟网卡永不推荐。 */
  readonly recommended: boolean
  /** WSL、Docker、VPN 等通常无法从真机访问。 */
  readonly virtual: boolean
}

/** 手机扫码预览服务的当前状态；主进程是唯一权威源。 */
export interface MobilePreviewState {
  readonly running: boolean
  /** 随机端口；停止后为 null。 */
  readonly port: number | null
  /** 12 字符访问令牌；停止后为 null。 */
  readonly token: string | null
  readonly addresses: readonly LanAddressOption[]
  /** 当前在线的 SSE 设备数。 */
  readonly connectedCount: number
  /** HTML 更新次数；每次推送自增。 */
  readonly version: number
}

/** 开启手机预览的请求；HTML 必须是非空原型文档。 */
export interface StartMobilePreviewRequest {
  readonly html: string
}

/** 替换手机预览 HTML 的请求。 */
export interface UpdateMobilePreviewRequest {
  readonly html: string
}

/** 受控项目启动器状态。 */
export type ProjectRunnerStatus = 'idle' | 'starting' | 'running' | 'stopped' | 'error'

/** 受控项目启动器的只读快照。 */
export interface ProjectRunnerSnapshot {
  readonly workspacePath: string
  readonly status: ProjectRunnerStatus
  readonly commandId?: string
  readonly commandLabel?: string
  readonly command?: string
  readonly pid?: number
  readonly previewUrl?: string
  readonly exitCode?: number | null
  readonly logs: readonly string[]
  readonly error?: string
  readonly updatedAt: number
}

/** preload 暴露给渲染端的完整面。 */
export interface LcoderApi {
  /** 订阅宿主状态；返回取消订阅函数。 */
  hostState(listener: (state: HostState) => void): () => void
  /** 拉取当前宿主状态；用于挂载时补读。 */
  hostStateNow(): Promise<HostState>
  /** 一元 Remote 调用。 */
  call(namespace: string, method: string, args: object): Promise<RemoteResult>
  /** 打开一条流；返回主进程分配的流标识。 */
  openStream(namespace: string, method: string, args: object): Promise<string>
  /** 取消一条流。 */
  cancelStream(streamId: string): Promise<void>
  /** 订阅流帧。 */
  onStreamFrame(listener: (streamId: string, frame: StreamFrame) => void): () => void
  /** 订阅宿主事件。 */
  onEvent(listener: (event: HostEvent) => void): () => void
  /** 订阅 waterfall 事件。 */
  onWaterfall(listener: (event: HostWaterfall) => void): () => void
  /** 订阅 waterfall 撤回。 */
  onWaterfallCancel(listener: (event: HostWaterfallCancel) => void): () => void
  /** 回执一个 waterfall。 */
  eventResult(clientId: string, eventId: string, outcome: EventOutcome): Promise<void>
  /** 自绘标题栏动作。 */
  window(action: WindowAction): Promise<void>
  /** 订阅关窗确认请求；只有存在运行中回合时才会到达。 */
  onCloseRequest(listener: (request: CloseRequest) => void): () => void
  /** 确认放弃运行中的回合并关窗。 */
  confirmClose(): Promise<void>
  /** 订阅最大化与全屏变化；返回取消订阅函数。 */
  windowState(listener: (state: WindowStateInfo) => void): () => void
  /** 拉取当前窗口状态；用于挂载时补读。 */
  windowStateNow(): Promise<WindowStateInfo>
  /** 应用版本与宿主地址，仅用于诊断展示。 */
  appInfo(): Promise<{ readonly version: string; readonly hostUrl?: string }>
  /** 检查更新；没有更新源时返回可解释的空态。 */
  update(): Promise<UpdateCheck>
  /** 同步界面语言到主进程菜单与托盘。 */
  setLocale(locale: DesktopLocaleId): Promise<void>
  /**
   * 按界面字号设置页面缩放；渲染进程内同步调用，不经过主进程。
   * @param factor - 缩放因子；preload 夹到 0.8–1.5 后交给 `webFrame.setZoomFactor`。
   */
  setUiScale(factor: number): void
  /** 读主进程保存的完整偏好；启动时由渲染端补读。 */
  readPreferences(): Promise<DesktopPreferences>
  /** 写一项或多项偏好；主进程负责落盘并返回合并后的完整值。 */
  writePreferences(patch: Partial<DesktopPreferences>): Promise<DesktopPreferences>
  /**
   * 弹出系统目录选择框。
   * @param defaultPath - 期望的起始目录；不是已存在目录时主进程退到最近的已存在祖先，再退到上次成功选择的目录。
   * @returns 选中的目录；取消返回 null，打不开时抛错而不是当作取消。
   */
  pickDirectory(defaultPath?: string): Promise<string | null>
  /**
   * 弹出系统目录选择框，并只读扫描选中的前端代码目录。
   * @returns 扫描结果；用户取消返回 null，打不开或扫描失败时抛错而不是当作取消。
   */
  pickAndScanResourceCodeDir(): Promise<ScannedResourceCodeDir | null>
  /** 在独立沙箱窗口里交互预览一份 HTML 原型；只由主窗口调用。 */
  openPrototypePreview(html: string): Promise<void>
  /** 订阅独立预览窗口的元素点选上报；返回取消订阅函数。 */
  onPrototypeSelection(listener: (info: PrototypeSelectionInfo) => void): () => void
  /** 截取当前工作台激活预览的整页渲染图；未打开或截图失败时返回 null。 */
  capturePrototypeStudioPreview(): Promise<PrototypeSelectionSnapshot | null>
  /**
   * 跑一次 DOM 视觉体检；有异常时附整页截图。
   * @param scopePaths - 只检查这些 DOM 路径的子树；空数组检查整页。
   * @returns 体检结果；工作台未打开或超时返回 null。
   */
  runPrototypeStudioVisualAudit(scopePaths?: readonly string[]): Promise<PrototypeVisualAuditResult | null>
  /** 在暂存画布上标红体检问题区域；空数组清除红框。 */
  markPrototypeStudioAuditPaths(paths: readonly string[]): Promise<void>
  /** 打开 Prototype Studio 多视图工作台；只由主窗口调用。 */
  openPrototypeStudio(request: PrototypeStudioOpenRequest): Promise<void>
  /** 切换工作台的视图模式。 */
  setPrototypeStudioMode(mode: PrototypeStudioMode): Promise<void>
  /** 切换原型画布的交互/选择模式。 */
  setPrototypeStudioInteraction(mode: PrototypeInteractionMode): Promise<void>
  /** 重载工作台暂存版与正式版 HTML。 */
  loadPrototypeStudioHtml(payload: PrototypeStudioHtmlPayload): Promise<void>
  /** 在暂存版画布上标记需要修改的 DOM 路径；空数组清除标记。 */
  highlightPrototypeStudioPaths(paths: readonly string[]): Promise<void>
  /** 把已选锚点编号同步到画布；空数组清除常驻选中态。 */
  syncSelectedAnchors(anchors: readonly PrototypeStudioSelectedAnchor[]): Promise<void>
  /** 把本轮正在修改的 DOM 路径同步到画布；空数组立即清除流光覆盖层。 */
  setEditingPaths(paths: readonly string[]): Promise<void>
  /** 让画布闪烁指定元素；传 null 清除闪烁。 */
  setHoveredAnchor(domPath: string | null): Promise<void>
  /** 请求画布把该元素的同类项批量上抛。 */
  selectSimilarAnchors(domPath: string): Promise<void>
  /** 请求画布居中定位并闪烁该元素。 */
  focusAnchor(domPath: string): Promise<void>
  /**
   * 设置全屏置顶模式下协作浮窗的位置与尺寸。
   * @param bounds - 期望的浮窗矩形；x/y 为负表示按窗口尺寸自动贴右/贴上。
   * @returns 应用后的实际矩形，负坐标已解析；工作台未打开时为空。
   */
  setPrototypeStudioFloatingBounds(bounds: PrototypeStudioFloatingBounds): Promise<PrototypeStudioFloatingRect | undefined>
  /**
   * 按像素增量拖动分屏右栏宽度；主进程把结果钳在 340–640px 内。
   * @param deltaX - 指针水平增量；向左拖动为负，右栏变宽。
   */
  resizePrototypeStudioPanel(deltaX: number): void
  /**
   * 订阅 Prototype Studio 的停靠状态；返回取消订阅函数。
   * @param listener - 收到最新停靠状态的渲染端回调。
   */
  onPrototypeStudioDockState(listener: (state: PrototypeStudioDockState) => void): () => void
  /**
   * 恢复或关闭最小化到主窗的工作台。
   * @param action - `restore` 唤醒窗口，`close` 直接关掉它。
   */
  controlPrototypeStudioDock(action: PrototypeStudioDockAction): Promise<void>
  /**
   * 订阅画布内切页上报；返回取消订阅函数。
   * @param listener - 收到最新激活页 id 的渲染端回调。
   */
  onPrototypeStudioPageChanged(listener: (info: PrototypeStudioPageInfo) => void): () => void
  /**
   * 恢复并聚焦主窗口，再请求主窗切换到指定会话。
   * @param sessionId - 要打开的会话标识；空白值由主进程拒绝。
   */
  focusSessionInMainWindow(sessionId: string): Promise<void>
  /** 订阅主窗聚焦会话请求；返回取消订阅函数。 */
  onFocusSession(listener: (sessionId: string) => void): () => void
  /** 启动指定工作目录在 `.spec/env.yaml` 中登记的预览命令。 */
  projectRunnerStart(workspacePath: string, commandId?: string): Promise<ProjectRunnerSnapshot>
  /** 停止指定工作目录的预览进程树。 */
  projectRunnerStop(workspacePath: string): Promise<ProjectRunnerSnapshot>
  /** 查询指定工作目录当前的预览进程快照。 */
  projectRunnerStatus(workspacePath: string): Promise<ProjectRunnerSnapshot>
  /** 订阅受控项目预览状态更新；返回取消订阅函数。 */
  onProjectRunnerState(listener: (snapshot: ProjectRunnerSnapshot) => void): () => void
  /** 用系统浏览器打开本地预览地址（仅限 localhost / 127.0.0.1 HTTP(S)）。 */
  openExternalUrl(url: string): Promise<void>
  /** 订阅主进程权威 pending 快照；返回取消订阅函数。 */
  onPendingInteractions(listener: (items: readonly PendingInteractionSnapshot[]) => void): () => void
  /** 拉取当前 pending 快照；新开或刷新的窗口首次加载时用。 */
  getPendingInteractions(): Promise<readonly PendingInteractionSnapshot[]>
  /** 回合结束/停跑后清掉该会话名下的 pending，并广播新快照。 */
  clearSessionPending(sessionId: string): Promise<void>
  /** 订阅会话目录变化（其它窗口 create/rename/delete/prompt 等写操作后）。 */
  onSessionsChanged(listener: () => void): () => void
  /**
   * 开启局域网手机预览，端口与令牌由主进程生成。
   * @param request - 当前要展示的原型 HTML。
   * @returns 开启后的权威状态。
   */
  startMobilePreview(request: StartMobilePreviewRequest): Promise<MobilePreviewState>
  /**
   * 替换预览 HTML 并让在线手机刷新。
   * @param request - 新的原型 HTML。
   */
  updateMobilePreview(request: UpdateMobilePreviewRequest): Promise<void>
  /** 停止预览、断开设备并释放端口。 */
  stopMobilePreview(): Promise<void>
  /** 拉取当前预览状态；新窗口挂载时补读。 */
  getMobilePreviewState(): Promise<MobilePreviewState>
  /** 订阅预览状态变化；返回取消订阅函数。 */
  onMobilePreviewState(listener: (state: MobilePreviewState) => void): () => void
}
