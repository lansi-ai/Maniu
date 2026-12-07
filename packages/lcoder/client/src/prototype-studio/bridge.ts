/**
 * Prototype Studio 协作端访问宿主面的窄桥接。
 * 与 prototype-panel 的本地 lcoderBridge 同语义，但只列工作室用到的方法，便于注入测试替身。
 *
 * 工作室的方法与字段来自桌面契约源码；这里按结构声明，避免渲染端依赖滞后的构建产物类型。
 */

import type {
  EventOutcome,
  HostEvent,
  HostWaterfall,
  HostWaterfallCancel,
  LcoderApi,
  PendingInteractionSnapshot,
  PrototypeSelectionRect,
  PrototypeSelectionSnapshot,
  PrototypeVisualAuditResult,
  RemoteResult,
  StreamFrame,
} from '@maniu/desktop/contract'

/** 工作室收到的元素点选信息；label 缺省时用 DOM 路径展示。 */
export interface StudioSelectionInfo {
  readonly domPath: string
  readonly html: string
  readonly css: string
  readonly label?: string
  /** 点选元素的外扩矩形；preload 判定不值得截图时缺省。 */
  readonly rect?: PrototypeSelectionRect
  /** 点选时自动截下的局部渲染图。 */
  readonly snapshot?: PrototypeSelectionSnapshot
  /** 画布内同结构/同类元素的匹配数（含自身）；少于 2 处时缺省。 */
  readonly similarCount?: number
}

/** 原型画布当前是普通交互还是元素选择。 */
export type StudioInteractionMode = 'interact' | 'select'

/** Prototype Studio 的视图模式。 */
export type StudioViewMode = 'split' | 'fullscreen-pinned' | 'compare-side-by-side' | 'compare-fullscreen-pinned'

/** 全屏置顶模式下协作浮窗的位置与尺寸；x/y 为负表示靠右/靠上自动定位。 */
export interface StudioFloatingBounds {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly collapsed?: boolean
}

/** 宿主应用后的浮窗矩形；负坐标已解析成实际的贴边位置。 */
export interface StudioFloatingRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** 重载工作台画布的内容。 */
export interface StudioHtmlPayload {
  readonly html: string
  readonly beforeHtml?: string
  readonly highlightDomPaths?: readonly string[]
}

/** 打开 Prototype Studio 的请求。 */
export interface StudioOpenRequest {
  readonly requirementId: string
  readonly sessionId?: string
  readonly html: string
  readonly beforeHtml?: string
  readonly mode?: StudioViewMode
}

/** 原型画布切页上报：只带新的激活页 id。 */
export interface StudioPageChangeInfo {
  readonly pageId: string
}

/** 画布上常驻的已选锚点编号；index 从 1 起。 */
export interface StudioSelectedAnchor {
  readonly domPath: string
  readonly index: number
}

/** 手机预览下拉项；按桌面契约源码结构声明，不依赖构建产物类型。 */
export interface MobilePreviewAddress {
  readonly address: string
  readonly name: string
  readonly recommended: boolean
  readonly virtual: boolean
}

/** 手机预览状态；主进程是唯一权威源。 */
export interface MobilePreviewState {
  readonly running: boolean
  readonly port: number | null
  readonly token: string | null
  readonly addresses: readonly MobilePreviewAddress[]
  readonly connectedCount: number
  readonly version: number
}

/** 手机扫码预览的宿主桥；三个入口共用同一份窄接口。 */
export interface MobilePreviewBridge {
  /**
   * 开启局域网服务。
   * @param request - 当前原型 HTML。
   * @returns 开启后的权威状态。
   */
  startMobilePreview(request: { readonly html: string }): Promise<MobilePreviewState>
  /**
   * 替换预览 HTML 并让在线手机刷新。
   * @param request - 新的原型 HTML。
   */
  updateMobilePreview(request: { readonly html: string }): Promise<void>
  /** 停止服务并释放端口。 */
  stopMobilePreview(): Promise<void>
  /** 补读当前状态。 */
  getMobilePreviewState(): Promise<MobilePreviewState>
  /**
   * 订阅状态变化。
   * @param listener - 收到新状态的回调。
   * @returns 取消订阅函数。
   */
  onMobilePreviewState(listener: (state: MobilePreviewState) => void): () => void
}

/** 宿主实际暴露的工作室方法；用结构类型描述，与桌面契约源码一致。 */
export interface StudioHostApi {
  openPrototypeStudio(request: StudioOpenRequest): Promise<void>
  setPrototypeStudioMode(mode: StudioViewMode): Promise<void>
  setPrototypeStudioInteraction(mode: StudioInteractionMode): Promise<void>
  loadPrototypeStudioHtml(payload: StudioHtmlPayload): Promise<void>
  highlightPrototypeStudioPaths(paths: readonly string[]): Promise<void>
  syncSelectedAnchors(anchors: readonly StudioSelectedAnchor[]): Promise<void>
  /** 把本轮正在修改的 DOM 路径同步到画布；空数组立即清除流光覆盖层。 */
  setEditingPaths?(paths: readonly string[]): Promise<void>
  setHoveredAnchor(domPath: string | null): Promise<void>
  selectSimilarAnchors(domPath: string): Promise<void>
  focusAnchor(domPath: string): Promise<void>
  setPrototypeStudioFloatingBounds(bounds: StudioFloatingBounds): Promise<StudioFloatingRect | undefined>
  /** 按像素增量拖动分屏右栏宽度；向左为负，宿主钳在 340–640px 内。 */
  resizePrototypeStudioPanel(deltaX: number): void
  capturePrototypeStudioPreview(): Promise<PrototypeSelectionSnapshot | null>
  runPrototypeStudioVisualAudit(scopePaths?: readonly string[]): Promise<PrototypeVisualAuditResult | null>
  markPrototypeStudioAuditPaths(paths: readonly string[]): Promise<void>
  onPrototypeSelection(listener: (info: StudioSelectionInfo) => void): () => void
  onPrototypeStudioPageChanged(listener: (info: StudioPageChangeInfo) => void): () => void
  /** 请求主窗恢复并切到指定会话。 */
  focusSessionInMainWindow(sessionId: string): Promise<void>
  /** 开启手机预览。 */
  startMobilePreview(request: { readonly html: string }): Promise<MobilePreviewState>
  /** 推送最新 HTML 到手机。 */
  updateMobilePreview(request: { readonly html: string }): Promise<void>
  /** 停止手机预览。 */
  stopMobilePreview(): Promise<void>
  /** 补读手机预览状态。 */
  getMobilePreviewState(): Promise<MobilePreviewState>
  /** 订阅手机预览状态。 */
  onMobilePreviewState(listener: (state: MobilePreviewState) => void): () => void
}

/** 工作室需要的宿主方法；全部可选，宿主缺项时界面按不可用降级。 */
export interface StudioBridge {
  readonly call?: (namespace: string, method: string, args: object) => Promise<RemoteResult>
  readonly openStream?: (namespace: string, method: string, args: object) => Promise<string>
  readonly cancelStream?: (streamId: string) => Promise<void>
  readonly onStreamFrame?: (listener: (streamId: string, frame: StreamFrame) => void) => () => void
  readonly onEvent?: (listener: (event: HostEvent) => void) => () => void
  readonly onWaterfall?: (listener: (event: HostWaterfall) => void) => () => void
  readonly onWaterfallCancel?: (listener: (event: HostWaterfallCancel) => void) => () => void
  readonly eventResult?: (clientId: string, eventId: string, outcome: EventOutcome) => Promise<void>
  /** 订阅主进程权威 pending 快照。 */
  readonly onPendingInteractions?: (listener: (items: readonly PendingInteractionSnapshot[]) => void) => () => void
  /** 新开/刷新的窗口首次拉取 pending 快照。 */
  readonly getPendingInteractions?: () => Promise<readonly PendingInteractionSnapshot[]>
  /** 回合结束/停跑后清该会话残留 pending。 */
  readonly clearSessionPending?: (sessionId: string) => Promise<void>
  readonly onPrototypeSelection?: StudioHostApi['onPrototypeSelection']
  readonly onPrototypeStudioPageChanged?: StudioHostApi['onPrototypeStudioPageChanged']
  readonly openPrototypeStudio?: StudioHostApi['openPrototypeStudio']
  readonly setPrototypeStudioInteraction?: StudioHostApi['setPrototypeStudioInteraction']
  readonly setPrototypeStudioMode?: StudioHostApi['setPrototypeStudioMode']
  readonly loadPrototypeStudioHtml?: StudioHostApi['loadPrototypeStudioHtml']
  readonly highlightPrototypeStudioPaths?: StudioHostApi['highlightPrototypeStudioPaths']
  readonly syncSelectedAnchors?: StudioHostApi['syncSelectedAnchors']
  readonly setEditingPaths?: StudioHostApi['setEditingPaths']
  readonly setHoveredAnchor?: StudioHostApi['setHoveredAnchor']
  readonly selectSimilarAnchors?: StudioHostApi['selectSimilarAnchors']
  readonly focusAnchor?: StudioHostApi['focusAnchor']
  readonly setPrototypeStudioFloatingBounds?: StudioHostApi['setPrototypeStudioFloatingBounds']
  readonly resizeStudioPanel?: StudioHostApi['resizePrototypeStudioPanel']
  readonly capturePreview?: StudioHostApi['capturePrototypeStudioPreview']
  readonly runVisualAudit?: StudioHostApi['runPrototypeStudioVisualAudit']
  readonly markAuditPaths?: StudioHostApi['markPrototypeStudioAuditPaths']
  readonly focusSessionInMainWindow?: StudioHostApi['focusSessionInMainWindow']
  readonly startMobilePreview?: MobilePreviewBridge['startMobilePreview']
  readonly updateMobilePreview?: MobilePreviewBridge['updateMobilePreview']
  readonly stopMobilePreview?: MobilePreviewBridge['stopMobilePreview']
  readonly getMobilePreviewState?: MobilePreviewBridge['getMobilePreviewState']
  readonly onMobilePreviewState?: MobilePreviewBridge['onMobilePreviewState']
}

/**
 * 取手机预览宿主桥；缺少任一能力时按不可用降级，不让旧宿主在订阅时抛错。
 * @returns 手机预览桥或 undefined。
 */
export function mobilePreviewBridge(): MobilePreviewBridge | undefined {
  if (!('lcoder' in window)) return undefined
  const host = window.lcoder as LcoderApi & Partial<MobilePreviewBridge>
  const start = host.startMobilePreview
  const update = host.updateMobilePreview
  const stop = host.stopMobilePreview
  const current = host.getMobilePreviewState
  const subscribe = host.onMobilePreviewState
  if (typeof start !== 'function' || typeof update !== 'function' || typeof stop !== 'function'
    || typeof current !== 'function' || typeof subscribe !== 'function') return undefined
  return {
    startMobilePreview: request => start(request),
    updateMobilePreview: request => update(request),
    stopMobilePreview: () => stop(),
    getMobilePreviewState: () => current(),
    onMobilePreviewState: listener => subscribe(listener),
  }
}

/**
 * 取当前渲染端的宿主桥；没有 preload 时返回 undefined。
 * @returns 宿主桥或 undefined。
 */
export function studioBridge(): StudioBridge | undefined {
  if (!('lcoder' in window)) return undefined
  const host = window.lcoder as LcoderApi & StudioHostApi
  return {
    call: (namespace, method, args) => host.call(namespace, method, args),
    openStream: (namespace, method, args) => host.openStream(namespace, method, args),
    cancelStream: streamId => host.cancelStream(streamId),
    onStreamFrame: listener => host.onStreamFrame(listener),
    onEvent: listener => host.onEvent(listener),
    onWaterfall: listener => host.onWaterfall(listener),
    onWaterfallCancel: listener => host.onWaterfallCancel(listener),
    eventResult: (clientId, eventId, outcome) => host.eventResult(clientId, eventId, outcome),
    onPendingInteractions: listener => host.onPendingInteractions(listener),
    getPendingInteractions: () => host.getPendingInteractions(),
    clearSessionPending: sessionId => host.clearSessionPending(sessionId),
    onPrototypeSelection: listener => host.onPrototypeSelection(listener),
    onPrototypeStudioPageChanged: listener => host.onPrototypeStudioPageChanged(listener),
    openPrototypeStudio: request => host.openPrototypeStudio(request),
    setPrototypeStudioInteraction: mode => host.setPrototypeStudioInteraction(mode),
    setPrototypeStudioMode: mode => host.setPrototypeStudioMode(mode),
    loadPrototypeStudioHtml: payload => host.loadPrototypeStudioHtml(payload),
    highlightPrototypeStudioPaths: paths => host.highlightPrototypeStudioPaths(paths),
    syncSelectedAnchors: anchors => host.syncSelectedAnchors(anchors),
    setEditingPaths: paths => host.setEditingPaths(paths),
    setHoveredAnchor: domPath => host.setHoveredAnchor(domPath),
    selectSimilarAnchors: domPath => host.selectSimilarAnchors(domPath),
    focusAnchor: domPath => host.focusAnchor(domPath),
    setPrototypeStudioFloatingBounds: bounds => host.setPrototypeStudioFloatingBounds(bounds),
    // 只把有限数字交给宿主：拖拽过程中的异常坐标直接丢弃，不让主进程收到 NaN。
    resizeStudioPanel: (deltaX) => {
      if (!Number.isFinite(deltaX)) return
      host.resizePrototypeStudioPanel(deltaX)
    },
    capturePreview: () => host.capturePrototypeStudioPreview(),
    runVisualAudit: scopePaths => host.runPrototypeStudioVisualAudit(scopePaths),
    markAuditPaths: paths => host.markPrototypeStudioAuditPaths(paths),
    focusSessionInMainWindow: sessionId => host.focusSessionInMainWindow(sessionId),
    startMobilePreview: request => host.startMobilePreview(request),
    updateMobilePreview: request => host.updateMobilePreview(request),
    stopMobilePreview: () => host.stopMobilePreview(),
    getMobilePreviewState: () => host.getMobilePreviewState(),
    onMobilePreviewState: listener => host.onMobilePreviewState(listener),
  }
}
