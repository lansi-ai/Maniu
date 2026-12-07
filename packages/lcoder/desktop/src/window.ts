/** 主窗口：原生标题栏覆盖层、默认 1280×800、只加载本地渲染产物。 */

import {
  app, BrowserWindow, nativeTheme, WebContentsView, type TitleBarOverlay, type WebContents,
} from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { IPC_CHANNELS } from './contract.ts'
import type {
  PrototypeInteractionMode, PrototypeStudioFloatingBounds, PrototypeStudioHotPatchRequest,
  PrototypeStudioHtmlPayload, PrototypeStudioInspectControl, PrototypeStudioMode, PrototypeStudioOpenRequest,
  PrototypeStudioSelectedAnchor,
} from './contract.ts'
import { REPO_ROOT } from './profile.ts'

/**
 * 应用图标：发布态取 extraResources 里的 app.ico，开发态取本包 resources。
 * @returns 多尺寸 ICO 的绝对路径。
 */
export function appIconPath(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'app.ico')
    : join(import.meta.dirname, '..', '..', 'resources', 'maniu-windows.ico')
}

/** 渲染产物入口：开发态取本仓 client 包的 dist，发布态取安装包内的 client-dist。 */
export function clientIndex(): string {
  const override = process.env.LCODER_CLIENT_DIST
  if (override !== undefined && override !== '') return override
  return app.isPackaged
    ? join(process.resourcesPath, 'client-dist', 'index.html')
    : join(REPO_ROOT, 'packages', 'lcoder', 'client', 'lib', 'dist', 'index.html')
}

const DARK_WINDOW_BG = '#111111'
const LIGHT_WINDOW_BG = '#f3f6fc'

function themeWindowBackgroundColor(): string {
  return nativeTheme.shouldUseDarkColors ? DARK_WINDOW_BG : LIGHT_WINDOW_BG
}

/**
 * 原生标题栏覆盖层配色：底色全透明让页面自绘标题栏透出，符号色跟随原生外观。
 * @returns 交给 BrowserWindow 的 `titleBarOverlay` 选项。
 */
export function titleBarOverlayOptions(): TitleBarOverlay {
  return {
    color: '#00000000',
    symbolColor: nativeTheme.shouldUseDarkColors ? '#e4e4e7' : '#3f3f46',
    height: 52,
  }
}

/**
 * 随系统/应用外观变化同步窗口原生背景与覆盖层符号色，关窗时注销监听。
 * @param window - 目标窗口。
 * @param options - `hasTitleBarOverlay` 为 true 时才同步覆盖层；未开启覆盖层的窗口调用
 * `setTitleBarOverlay` 会抛 `Titlebar overlay is not enabled`。
 */
export function syncWindowThemeBackground(
  window: BrowserWindow,
  options?: { readonly hasTitleBarOverlay?: boolean },
): void {
  const hasTitleBarOverlay = options?.hasTitleBarOverlay === true
  const onThemeUpdated = (): void => {
    if (window.isDestroyed()) return
    window.setBackgroundColor(themeWindowBackgroundColor())
    if (hasTitleBarOverlay && typeof window.setTitleBarOverlay === 'function') {
      window.setTitleBarOverlay(titleBarOverlayOptions())
    }
  }
  nativeTheme.on('updated', onThemeUpdated)
  window.once('closed', () => {
    nativeTheme.removeListener('updated', onThemeUpdated)
  })
}

/** 创建唯一的 S1 主窗口。 */
export function createMainWindow(): BrowserWindow {
  const preload = join(import.meta.dirname, '..', 'preload.cjs')
  const index = clientIndex()
  if (!existsSync(index)) throw new Error(`lcoder desktop: 找不到渲染产物 ${index}`)
  const window = new BrowserWindow({
    width: 1280,
    height: 800,
    // 无边框窗口在 Windows 上仍带不可见缩放边，按内容区算才能让渲染端正好 1280×800。
    useContentSize: true,
    minWidth: 1100,
    minHeight: 660,
    resizable: true,
    // 隐藏默认标题栏但保留系统窗口按钮：overlay 只画右上的最小化/最大化/关闭。
    titleBarStyle: 'hidden',
    titleBarOverlay: titleBarOverlayOptions(),
    show: false,
    autoHideMenuBar: true,
    backgroundColor: themeWindowBackgroundColor(),
    title: 'Maniu',
    icon: appIconPath(),
    webPreferences: {
      preload,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // 窗口被遮挡或失焦时继续按真实帧率渲染，流式观察与 CDP 采样才不会被节流降频。
      backgroundThrottling: false,
    },
  })
  syncWindowThemeBackground(window, { hasTitleBarOverlay: true })
  window.once('ready-to-show', () => { window.show() })
  void window.loadFile(index)
  return window
}

/** 独立预览窗口标题；带上沙箱字样，避免被当成主窗内容。 */
export const PROTOTYPE_PREVIEW_TITLE = '原型预览（沙箱）'

/** 预览 HTML 的字节上限，与原型落盘上限一致。 */
export const MAX_PROTOTYPE_PREVIEW_BYTES = 512 * 1024

/**
 * 预览窗口允许加载的 URL：只放行内联 data、本地 file 与 about 地址。
 * 任何 http(s)、ws(s) 等外部网络地址都被拦截，原型无法访问网络。
 * @param url - `webRequest.onBeforeRequest` 捕获到的请求地址。
 * @returns 允许加载时为 true。
 */
export function isAllowedPrototypePreviewUrl(url: string): boolean {
  return url.startsWith('data:') || url.startsWith('file:') || url.startsWith('about:')
}

/**
 * 把原型 HTML 折成预览窗口的内联 data URL；不套主窗 CSP，内联脚本与 CSS 可运行。
 * @param html - 单文件原型 HTML。
 * @returns 可直接交给 BrowserWindow.loadURL 的地址。
 */
export function prototypePreviewDataUrl(html: string): string {
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`
}

/** 共享分区的 session 类型；预览窗口与 Studio 画布都用它安装同一套离线拦截。 */
type PrototypeSession = WebContents['session']

/**
 * 给原型 session 装离线拦截：只放行 data/file/about，外部网络请求一律取消。
 * 调用方按 session 各自安装一次；Studio 的 after/before 画布共用同一分区，只装一次。
 * @param session - 原型分区对应的 Electron session。
 */
export function installPrototypeOfflineGuard(session: PrototypeSession): void {
  session.webRequest.onBeforeRequest(
    { urls: ['<all_urls>'] },
    (details, callback) => { callback({ cancel: !isAllowedPrototypePreviewUrl(details.url) }) },
  )
}

/**
 * 创建独立、离线、无业务 IPC 的原型交互预览窗口。
 *
 * 它使用专用 preload（只暴露元素上报）、独立内存 session（离线拦截不污染主窗
 * 默认 session），不加载主窗 index.html，也不带主窗 CSP，因此原型自己的内联
 * 脚本与 CSS 可以运行。窗口本身不接主窗的关窗确认/退出逻辑。
 * @param html - 已读出的单文件原型 HTML。
 * @returns 预览窗口。
 */
export function createPrototypePreviewWindow(html: string): BrowserWindow {
  const preload = join(import.meta.dirname, '..', 'prototype-preview-preload.cjs')
  const window = new BrowserWindow({
    width: 1080,
    height: 760,
    minWidth: 640,
    minHeight: 480,
    resizable: true,
    autoHideMenuBar: true,
    backgroundColor: '#ffffff',
    title: PROTOTYPE_PREVIEW_TITLE,
    icon: appIconPath(),
    webPreferences: {
      preload,
      // 独立 partition：离线拦截只作用在本窗口，不影响主窗默认 session。
      partition: 'lcoder-prototype-preview',
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  })
  installPrototypeOfflineGuard(window.webContents.session)
  // 预览窗口没有菜单：Alt 组合键只属于原型自身，不弹出原生菜单栏。
  window.setMenu(null)
  window.setMenuBarVisibility(false)
  void window.loadURL(prototypePreviewDataUrl(html))
  return window
}

/** 视图矩形；x/y 为左上角，width/height 为尺寸。 */
export interface StudioRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** 一次布局的结果；before 为 undefined 表示并排对比左画布不参与当前模式。 */
export interface StudioLayout {
  readonly after: StudioRect
  readonly before: StudioRect | undefined
  readonly beforeVisible: boolean
  readonly ui: StudioRect
}

/** 分屏模式下原型画布占窗宽的比例。 */
export const STUDIO_CANVAS_RATIO = 0.68
/** 并排对比模式下左右画布之间的分隔缝宽度。 */
export const STUDIO_COMPARE_GAP = 4
const STUDIO_COMPARE_RATIO_MIN = 0.25
const STUDIO_COMPARE_RATIO_MAX = 0.75
/** 协作界面最小宽度，窄窗时优先保证它可读。 */
export const STUDIO_UI_MIN_WIDTH = 340
/** 拖拽调宽后的右栏上限；更宽会把左画布挤到 360px 以下。 */
export const STUDIO_UI_MAX_WIDTH = 640
/** 左画布保留的最小宽度：右栏再宽也不能把它压没。 */
export const STUDIO_CANVAS_MIN_WIDTH = 360
/** 全屏置顶浮窗与窗边的间距。 */
export const STUDIO_FLOATING_MARGIN = 24
/** 浮窗展开时的默认宽高。 */
export const STUDIO_FLOATING_WIDTH = 380
export const STUDIO_FLOATING_HEIGHT = 520
/** 折叠胶囊的高度。 */
export const STUDIO_COLLAPSED_HEIGHT = 48
/** 默认浮窗靠右上；x/y 为负表示自动贴右/贴上。 */
export const DEFAULT_FLOATING_BOUNDS: PrototypeStudioFloatingBounds = {
  x: -1, y: -1, width: STUDIO_FLOATING_WIDTH, height: STUDIO_FLOATING_HEIGHT, collapsed: false,
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

/**
 * 分屏右栏宽度：优先用户拖拽的覆盖值，否则按画布比例推；再钳进 340–640px，
 * 同时给左画布留出至少 360px。窄窗时下限优先，右栏仍保持可读。
 * @param width - 窗口内容宽度。
 * @param override - 用户拖拽后的期望宽度；未拖过时缺省。
 * @returns 右栏实际宽度。
 */
export function studioPanelWidth(width: number, override?: number): number {
  const w = Math.max(0, Math.floor(width))
  const max = Math.max(STUDIO_UI_MIN_WIDTH, Math.min(STUDIO_UI_MAX_WIDTH, w - STUDIO_CANVAS_MIN_WIDTH))
  const wanted = override !== undefined && Number.isFinite(override)
    ? override
    : w - Math.round(w * STUDIO_CANVAS_RATIO)
  return clamp(wanted, STUDIO_UI_MIN_WIDTH, max)
}

/** 算全屏置顶模式的协作浮窗矩形；负 x/y 由窗口尺寸推出贴右/贴上的坐标。 */
function floatingRect(width: number, height: number, bounds: PrototypeStudioFloatingBounds): StudioRect {
  const panelWidth = clamp(Math.round(bounds.width), 200, Math.max(200, width - 2 * STUDIO_FLOATING_MARGIN))
  const wantedHeight = bounds.collapsed === true ? STUDIO_COLLAPSED_HEIGHT : Math.round(bounds.height)
  const panelHeight = clamp(
    wantedHeight,
    bounds.collapsed === true ? STUDIO_COLLAPSED_HEIGHT : 120,
    Math.max(STUDIO_COLLAPSED_HEIGHT, height - 2 * STUDIO_FLOATING_MARGIN),
  )
  const maxX = Math.max(STUDIO_FLOATING_MARGIN, width - panelWidth - STUDIO_FLOATING_MARGIN)
  const maxY = Math.max(STUDIO_FLOATING_MARGIN, height - panelHeight - STUDIO_FLOATING_MARGIN)
  const rawX = bounds.x < 0 ? maxX : Math.round(bounds.x)
  const rawY = bounds.y < 0 ? STUDIO_FLOATING_MARGIN : Math.round(bounds.y)
  return {
    x: clamp(rawX, STUDIO_FLOATING_MARGIN, maxX),
    y: clamp(rawY, STUDIO_FLOATING_MARGIN, maxY),
    width: panelWidth,
    height: panelHeight,
  }
}

/**
 * 按窗口尺寸纯计算四模式的视图矩形；不触碰任何视图对象，便于确定性地验证布局。
 * @param mode - 当前视图模式。
 * @param width - 窗口内容宽度。
 * @param height - 窗口内容高度。
 * @param bounds - 全屏置顶模式的浮窗位置与尺寸。
 * @param compareRatio - 并排对比时左画布占对比总宽的比例，钳位在 `[0.25, 0.75]`。
 * @param panelWidthOverride - 用户拖拽后的右栏宽度；缺省按画布比例推算。
 * @returns 各视图的矩形与左画布可见性。
 */
export function studioLayout(
  mode: PrototypeStudioMode,
  width: number,
  height: number,
  bounds: PrototypeStudioFloatingBounds = DEFAULT_FLOATING_BOUNDS,
  compareRatio = 0.5,
  panelWidthOverride?: number,
): StudioLayout {
  const w = Math.max(0, Math.floor(width))
  const h = Math.max(0, Math.floor(height))
  const ratio = Number.isFinite(compareRatio)
    ? clamp(compareRatio, STUDIO_COMPARE_RATIO_MIN, STUDIO_COMPARE_RATIO_MAX)
    : 0.5
  if (mode === 'fullscreen-pinned') {
    return {
      after: { x: 0, y: 0, width: w, height: h },
      before: undefined,
      beforeVisible: false,
      ui: floatingRect(w, h, bounds),
    }
  }
  if (mode === 'compare-fullscreen-pinned') {
    const available = Math.max(0, w - STUDIO_COMPARE_GAP)
    const beforeWidth = Math.round(available * ratio)
    const afterWidth = available - beforeWidth
    return {
      before: { x: 0, y: 0, width: beforeWidth, height: h },
      after: { x: beforeWidth + STUDIO_COMPARE_GAP, y: 0, width: afterWidth, height: h },
      beforeVisible: true,
      ui: floatingRect(w, h, bounds),
    }
  }
  const uiWidth = studioPanelWidth(w, panelWidthOverride)
  const canvasWidth = w - uiWidth
  const ui: StudioRect = { x: canvasWidth, y: 0, width: uiWidth, height: h }
  if (mode === 'compare-side-by-side') {
    const available = Math.max(0, canvasWidth - STUDIO_COMPARE_GAP)
    const beforeWidth = Math.round(available * ratio)
    const afterWidth = available - beforeWidth
    return {
      before: { x: 0, y: 0, width: beforeWidth, height: h },
      after: { x: beforeWidth + STUDIO_COMPARE_GAP, y: 0, width: afterWidth, height: h },
      beforeVisible: true,
      ui,
    }
  }
  return {
    after: { x: 0, y: 0, width: canvasWidth, height: h },
    before: undefined,
    beforeVisible: false,
    ui,
  }
}

/** Prototype Studio 控制器：协调三块视图、下行检查器控制，并暴露点选转发目标。 */
export interface PrototypeStudioController {
  /** Studio 所在窗口；最小化停靠与关闭监听由 IPC 层挂在这上面。 */
  readonly window: BrowserWindow
  setMode(mode: PrototypeStudioMode): void
  setInteraction(mode: PrototypeInteractionMode): void
  loadHtml(payload: PrototypeStudioHtmlPayload): void
  highlightPaths(paths: readonly string[]): void
  /** 把本轮正在修改的 DOM 路径同步到 after/before 画布；空数组清除修改中覆盖层。 */
  setEditingPaths(paths: readonly string[]): void
  /** 把已选锚点编号同步到 after/before 画布。 */
  syncSelectedAnchors(anchors: readonly PrototypeStudioSelectedAnchor[]): void
  /** 胶囊悬停闪烁；null 清除。 */
  setHoveredAnchor(domPath: string | null): void
  /** 请求画布批量上抛指定元素的同类项。 */
  selectSimilarAnchors(domPath: string): void
  /** 请求画布居中定位并闪烁指定锚点元素。 */
  focusAnchor(domPath: string): void
  setFloatingBounds(bounds: PrototypeStudioFloatingBounds): void
  /** 按像素增量微调并排对比的左右比例，钳位在 `[0.25, 0.75]` 后重新布局。 */
  nudgeCompareRatio(deltaPx: number): void
  /** 按像素增量调整分屏右栏宽度；结果钳在 340–640px 并给左画布留足 360px。 */
  resizePanel(deltaX: number): void
  /** 全屏置顶时协作界面的实际矩形；其它模式或未布局过时为空。 */
  floatingRect(): StudioRect | undefined
  /** 协作界面 webContents；点选上报的转发目标，销毁后返回 undefined。 */
  uiWebContents(): WebContents | undefined
  /** 当前激活的预览画布 webContents；整页视觉复核的截图目标。 */
  previewWebContents(): WebContents | undefined
  /** 在预览画布上标红体检问题区域；空数组清除。 */
  markAuditPaths(paths: readonly string[]): void
  /** 移除子视图与 resize 监听；由窗口 closed 事件调用，不销毁协作界面视图。 */
  dispose(): void
}

/** 建一块离线、无业务 IPC 的原型画布视图（after/before 共用同一分区与 preload）。 */
function makePrototypeCanvas(): WebContentsView {
  const preload = join(import.meta.dirname, '..', 'prototype-preview-preload.cjs')
  return new WebContentsView({
    webPreferences: {
      preload,
      partition: 'lcoder-prototype-preview',
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  })
}

/** 建加载主窗标准 preload 的协作界面视图；query 让渲染端挂载 Studio 专用视图。 */
function makeStudioUiView(request: PrototypeStudioOpenRequest): WebContentsView {
  const preload = join(import.meta.dirname, '..', 'preload.cjs')
  const view = new WebContentsView({
    webPreferences: {
      preload,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  })
  void view.webContents.loadFile(clientIndex(), {
    query: {
      view: 'prototype-studio',
      requirementId: request.requirementId,
      ...(request.sessionId === undefined ? {} : { sessionId: request.sessionId }),
    },
  })
  return view
}

const STUDIO_COMPARE_ZOOM_BASE_WIDTH = 1120
const STUDIO_COMPARE_ZOOM_MIN = 0.45
/** 原地热更新的等待上限；超时即按失败回退整页加载，避免画布停在旧内容。 */
const STUDIO_HOT_PATCH_TIMEOUT_MS = 800

function isCompareMode(mode: PrototypeStudioMode): boolean {
  return mode === 'compare-side-by-side' || mode === 'compare-fullscreen-pinned'
}

function isFloatingMode(mode: PrototypeStudioMode): boolean {
  return mode === 'fullscreen-pinned' || mode === 'compare-fullscreen-pinned'
}

function zoomForComparePane(paneWidth: number): number {
  return clamp(paneWidth / STUDIO_COMPARE_ZOOM_BASE_WIDTH, STUDIO_COMPARE_ZOOM_MIN, 1)
}

/** 从画布 preload 的切页上报里取页面 id；非对象或空值一律丢弃。 */
function studioPageIdOf(value: unknown): string {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return ''
  const pageId: unknown = Reflect.get(value, 'pageId')
  return typeof pageId === 'string' ? pageId.trim() : ''
}

/** 从画布热更新回执里取请求号与是否生效；形状不对按无效回执丢弃。 */
function hotPatchResultOf(value: unknown): { readonly requestId: string; readonly applied: boolean } | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const requestId: unknown = Reflect.get(value, 'requestId')
  const applied: unknown = Reflect.get(value, 'applied')
  if (typeof requestId !== 'string' || requestId === '') return undefined
  return { requestId, applied: applied === true }
}

function compareControlFor(role: 'before' | 'after', active: boolean): PrototypeStudioInspectControl {
  if (!active) return { compareBadge: '' }
  return role === 'before'
    ? { compareBadge: '修改前 · 正式版', resizeEdge: 'right' }
    : { compareBadge: '修改后 · 待确认', resizeEdge: 'left' }
}

/** `before-input-event` 里只关心类型、键名与物理键位的子集；其余字段不参与判定。 */
interface StudioAltInput {
  readonly type?: string | undefined
  readonly key?: string | undefined
  readonly code?: string | undefined
}

/**
 * 读一次按键事件：只认 Alt 的按下与抬起，`char` 等其它类型与普通按键一律忽略。
 * @param input - Electron 的 before-input-event 载荷。
 * @returns 按下为 true、抬起为 false；不关心的事件为 undefined。
 */
function altPressedOf(input: StudioAltInput): boolean | undefined {
  if (input.type !== 'keyDown' && input.type !== 'keyUp') return undefined
  const key = input.key ?? ''
  const code = input.code ?? ''
  if (key !== 'Alt' && code !== 'AltLeft' && code !== 'AltRight') return undefined
  return input.type === 'keyDown'
}

/**
 * 创建 Prototype Studio 工作台：独立窗口 + 三块 WebContentsView。
 *
 * after 与按需创建的 before 画布只装原型 preload、共用离线分区；uiView 用主窗标准
 * preload 加载协作界面。所有模式切换只改矩形与可见性，协作界面视图始终保留。
 * @param request - 需求标识、暂存版/正式版 HTML 与初始模式。
 * @returns 工作台控制器。
 */
export function createPrototypeStudioWindow(request: PrototypeStudioOpenRequest): PrototypeStudioController {
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 680,
    useContentSize: true,
    resizable: true,
    autoHideMenuBar: true,
    backgroundColor: themeWindowBackgroundColor(),
    title: request.requirementId === '__template__'
      ? '模板精调模式 · 原型工作室'
      : `原型工作室 · ${request.requirementId}`,
    icon: appIconPath(),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  })
  syncWindowThemeBackground(window)
  const afterView = makePrototypeCanvas()
  const uiView = makeStudioUiView(request)
  // 工作台窗口同样不带原生菜单：Alt 点选元素时不能先弹菜单栏。
  window.setMenu(null)
  window.setMenuBarVisibility(false)
  installPrototypeOfflineGuard(afterView.webContents.session)

  let beforeView: WebContentsView | undefined
  let beforeHtml = request.beforeHtml
  /** before 画布最近一次真正 loadURL 的 HTML；同一份正式版不重复整页重载。 */
  let lastLoadedBeforeHtml: string | undefined
  /** after 画布最近一次真正生效的 HTML；同一份内容不重复热更新，避免重建 DOM 杀掉页内交互。 */
  let lastAppliedAfterHtml: string | undefined = request.html
  let mode: PrototypeStudioMode = request.mode ?? 'split'
  let interaction: PrototypeInteractionMode = 'interact'
  /** 画布重载后要补发的锚点编号；不补发会让右侧胶囊还在、画布标号消失。 */
  let selectedAnchors: readonly PrototypeStudioSelectedAnchor[] = []
  /** 本轮正在修改的 DOM 路径；画布重载后补发，让修改中覆盖层跟着恢复。 */
  let editingDomPaths: readonly string[] = []
  /** after 画布是否已有可热更新的页面；首轮或回退整页加载期间为 false。 */
  let afterLoaded = false
  /** 最近一次 after 载入请求序号；迟到的失败回退不能覆盖更新的内容。 */
  let afterLoadSeq = 0
  let hotPatchSeq = 0
  /** 等待回执的原地热更新；超时或画布回退时立即结算。 */
  const pendingHotPatches = new Map<string, {
    readonly resolve: (applied: boolean) => void
    readonly timer: ReturnType<typeof setTimeout>
  }>()
  /** 锚点定位请求要跨过一次画布重载：切页后新页面载入完成再补发一次。 */
  let pendingFocusDomPath: string | undefined
  let pendingFocusTimer: ReturnType<typeof setTimeout> | undefined
  let bounds: PrototypeStudioFloatingBounds = { ...DEFAULT_FLOATING_BOUNDS }
  let compareRatio = 0.5
  /** 用户拖拽后的右栏宽度；undefined 表示按画布比例推。 */
  let panelWidthOverride: number | undefined
  let afterZoom = 1
  let beforeZoom = 1
  let floating: StudioRect | undefined
  let disposed = false
  /**
   * 本窗口的 Alt 按压状态：焦点可能在协作界面或任意一块画布上，只有那个视图的
   * webContents 会收到按键；由主进程收敛成一份状态再下发给画布。
   */
  let altHeld = false
  /** 已挂 `before-input-event` 的视图；dispose 时逐个解绑，避免窗口销毁后仍被回调。 */
  const altInputBindings: Array<{
    readonly webContents: WebContents
    readonly listener: (event: unknown, input: StudioAltInput) => void
  }> = []

  syncCanvasControls(afterView, 'after')
  window.contentView.addChildView(afterView)
  window.contentView.addChildView(uiView)
  // 三块视图都可能拿到键盘焦点：协作界面在右栏打字时，主画布收不到 Alt 事件。
  watchAltInput(afterView.webContents)
  watchAltInput(uiView.webContents)
  // 画布内点导航切页：只转发 after 画布（before 是对照版本），由协作界面同步右侧页面胶囊。
  afterView.webContents.on('ipc-message', (_event, channel: string, ...args: unknown[]) => {
    if (disposed || window.isDestroyed()) return
    if (channel === IPC_CHANNELS.prototypeStudioHotPatchResult) {
      const result = hotPatchResultOf(args[0])
      if (result !== undefined) settleHotPatch(result.requestId, result.applied)
      return
    }
    if (channel !== IPC_CHANNELS.prototypeStudioPageChanged) return
    const pageId = studioPageIdOf(args[0])
    if (pageId === '') return
    const ui = uiView.webContents
    if (ui.isDestroyed()) return
    ui.send(IPC_CHANNELS.prototypeStudioPageChanged, { pageId })
  })

  function ensureBeforeView(): WebContentsView {
    if (beforeView !== undefined) return beforeView
    const view = makePrototypeCanvas()
    syncCanvasControls(view, 'before')
    watchAltInput(view.webContents)
    window.contentView.addChildView(view)
    // 后挂载的 beforeView 默认在栈顶，把 uiView 重新置顶以防悬浮浮窗被画布遮挡。
    window.contentView.addChildView(uiView)
    beforeView = view
    return view
  }

  function sendToCanvases(payload: PrototypeStudioInspectControl): void {
    if (disposed || window.isDestroyed()) return
    if (!afterView.webContents.isDestroyed()) {
      afterView.webContents.send(IPC_CHANNELS.prototypeStudioInspectControl, payload)
    }
    if (beforeView !== undefined && !beforeView.webContents.isDestroyed()) {
      beforeView.webContents.send(IPC_CHANNELS.prototypeStudioInspectControl, payload)
    }
  }

  /**
   * 更新本窗口的 Alt 状态并广播；状态没变不重复下发。
   * @param next - 是否按住 Alt。
   */
  function setAltHeld(next: boolean): void {
    if (disposed || altHeld === next) return
    altHeld = next
    sendToCanvases({ altPressed: altHeld })
  }

  /**
   * 让一块视图的键盘也计入 Alt 状态；每块视图各挂一个监听，状态收敛在本窗口闭包里。
   * @param webContents - 协作界面或任一画布的 webContents。
   */
  function watchAltInput(webContents: WebContents): void {
    const listener = (_event: unknown, input: StudioAltInput): void => {
      const pressed = altPressedOf(input)
      if (pressed === undefined) return
      setAltHeld(pressed)
    }
    webContents.on('before-input-event', listener)
    altInputBindings.push({ webContents, listener })
  }

  /** 失焦或最小化时收不到 keyUp：直接把 Alt 复位，画布不会一直停在准星上。 */
  const releaseAltOnWindowInactive = (): void => {
    setAltHeld(false)
  }

  /** 结算一次原地热更新；迟到或重复的回执按已结算忽略。 */
  function settleHotPatch(requestId: string, applied: boolean): void {
    const pending = pendingHotPatches.get(requestId)
    if (pending === undefined) return
    pendingHotPatches.delete(requestId)
    clearTimeout(pending.timer)
    pending.resolve(applied)
  }

  /** 整页加载 after 画布：加载期间禁发热更新，did-finish-load 后再恢复。 */
  function loadAfterHtml(html: string): void {
    afterLoaded = false
    lastAppliedAfterHtml = html
    if (afterView.webContents.isDestroyed()) return
    void afterView.webContents.loadURL(prototypePreviewDataUrl(html))
  }

  /**
   * 请求 after 画布原地应用新 HTML；画布回执 applied 或 800ms 超时后结算。
   * 画布未就绪、窗口销毁或发送失败都按失败处理，由调用方回退整页 loadURL。
   */
  function requestHotPatch(html: string): Promise<boolean> {
    if (disposed || window.isDestroyed() || afterView.webContents.isDestroyed()) return Promise.resolve(false)
    hotPatchSeq += 1
    const requestId = `hot-patch-${String(hotPatchSeq)}`
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        pendingHotPatches.delete(requestId)
        resolve(false)
      }, STUDIO_HOT_PATCH_TIMEOUT_MS)
      pendingHotPatches.set(requestId, { resolve, timer })
      const request: PrototypeStudioHotPatchRequest = { requestId, html }
      afterView.webContents.send(IPC_CHANNELS.prototypeStudioHotPatch, request)
    })
  }

  /**
   * 载入新版 after HTML：已验证过页面则先原地热更新，画布回执不可用才回退整页加载。
   * 首轮或画布正在整页加载时仍走 loadURL，避免向半成品页面打补丁。
   *
   * 同一份 HTML 已经在画布上生效时直接跳过：重复热更新只会重建整段 DOM，
   * 把页内脚本刚接好的交互再杀一遍。
   * @param html - 新版完整 HTML。
   */
  async function applyAfterHtml(html: string): Promise<void> {
    if (afterLoaded && html === lastAppliedAfterHtml) return
    afterLoadSeq += 1
    const seq = afterLoadSeq
    if (!afterLoaded) {
      loadAfterHtml(html)
      return
    }
    const applied = await requestHotPatch(html)
    if (applied && seq === afterLoadSeq) lastAppliedAfterHtml = html
    // 只有最新一次请求可以回退整页加载；迟到的失败不能覆盖后发的新内容。
    if (!applied && seq === afterLoadSeq) loadAfterHtml(html)
  }

  function syncCompareBadges(active: boolean): void {
    if (disposed || window.isDestroyed()) return
    if (!afterView.webContents.isDestroyed()) {
      afterView.webContents.send(IPC_CHANNELS.prototypeStudioInspectControl, compareControlFor('after', active))
    }
    if (beforeView !== undefined && !beforeView.webContents.isDestroyed()) {
      beforeView.webContents.send(IPC_CHANNELS.prototypeStudioInspectControl, compareControlFor('before', active))
    }
  }

  /**
   * 画布载入完成后补发当前交互模式、缩放因子与并排角标：切到选择模式或对比模式
   * 再重载画布时，preload 不会自己记住上一帧的状态，提示条与角标也要跟着这次控制。
   */
  function syncCanvasControls(view: WebContentsView, role: 'before' | 'after'): void {
    view.webContents.on('did-finish-load', () => {
      if (disposed || view.webContents.isDestroyed()) return
      if (role === 'after') afterLoaded = true
      view.webContents.setZoomFactor(role === 'before' ? beforeZoom : afterZoom)
      view.webContents.send(IPC_CHANNELS.prototypeStudioInspectControl, { interactionMode: interaction })
      // Alt 状态随重载补发：preload 不记得上一帧，切页后准星与点选要立刻可用。
      view.webContents.send(IPC_CHANNELS.prototypeStudioInspectControl, { altPressed: altHeld })
      if (selectedAnchors.length > 0) {
        view.webContents.send(IPC_CHANNELS.prototypeStudioInspectControl, { selectedAnchors })
      }
      if (editingDomPaths.length > 0) {
        view.webContents.send(IPC_CHANNELS.prototypeStudioInspectControl, { editingDomPaths })
      }
      if (isCompareMode(mode)) {
        view.webContents.send(IPC_CHANNELS.prototypeStudioInspectControl, compareControlFor(role, true))
      }
      if (pendingFocusDomPath !== undefined) {
        view.webContents.send(IPC_CHANNELS.prototypeStudioInspectControl, { focusDomPath: pendingFocusDomPath })
        if (role === 'after') pendingFocusDomPath = undefined
      }
    })
  }

  function layout(): void {
    if (disposed || window.isDestroyed()) return
    // 无边框窗口的 getSize 含不可见缩放边；按真实客户区算，画布底部才不被裁掉。
    const size = window.getContentSize()
    const rects = studioLayout(mode, size[0] ?? 0, size[1] ?? 0, bounds, compareRatio, panelWidthOverride)
    floating = isFloatingMode(mode) ? rects.ui : undefined
    const comparing = isCompareMode(mode)
    afterZoom = comparing ? zoomForComparePane(rects.after.width) : 1
    beforeZoom = comparing && rects.before !== undefined ? zoomForComparePane(rects.before.width) : 1
    afterView.setBounds(rects.after)
    if (!afterView.webContents.isDestroyed()) afterView.webContents.setZoomFactor(afterZoom)
    uiView.setBounds(rects.ui)
    uiView.setVisible(true)
    if (beforeView !== undefined) {
      beforeView.setVisible(rects.beforeVisible)
      if (rects.before !== undefined) beforeView.setBounds(rects.before)
      if (!beforeView.webContents.isDestroyed()) beforeView.webContents.setZoomFactor(beforeZoom)
    }
  }

  /**
   * Windows 最大化/还原时，Electron 的 resize 与最终客户区尺寸可能差一帧；
   * 因此除 resize 外再监听状态事件，并在最大化/还原后补一次下一帧重排。
   */
  const relayoutAfterStateChange = (): void => {
    layout()
    setImmediate(layout)
  }
  window.on('resize', layout)
  window.on('maximize', relayoutAfterStateChange)
  window.on('unmaximize', relayoutAfterStateChange)
  window.on('enter-full-screen', layout)
  window.on('leave-full-screen', layout)
  window.on('show', layout)
  window.on('blur', releaseAltOnWindowInactive)
  window.on('minimize', releaseAltOnWindowInactive)
  window.once('ready-to-show', () => { window.show() })
  void afterView.webContents.loadURL(prototypePreviewDataUrl(request.html))
  if (isCompareMode(mode) && beforeHtml !== undefined) {
    void ensureBeforeView().webContents.loadURL(prototypePreviewDataUrl(beforeHtml))
    lastLoadedBeforeHtml = beforeHtml
  }
  layout()
  if (isCompareMode(mode)) syncCompareBadges(true)

  return {
    window,
    setMode(next) {
      const wasCompare = isCompareMode(mode)
      const nowCompare = isCompareMode(next)
      mode = next
      if (nowCompare && beforeHtml !== undefined && beforeView === undefined) {
        void ensureBeforeView().webContents.loadURL(prototypePreviewDataUrl(beforeHtml))
        lastLoadedBeforeHtml = beforeHtml
      }
      layout()
      if (nowCompare) syncCompareBadges(true)
      else if (wasCompare) syncCompareBadges(false)
    },
    setInteraction(next) {
      interaction = next
      sendToCanvases({ interactionMode: next })
    },
    loadHtml(payload) {
      // 高亮先于新内容下发：热更新在同一帧应用覆盖层时能读到本轮改动路径。
      if (payload.highlightDomPaths !== undefined) {
        sendToCanvases({ highlightDomPaths: [...payload.highlightDomPaths] })
      }
      void applyAfterHtml(payload.html)
      // 正式版没变就不重复整页重载；before 画布只在并排对比时才有。
      if (payload.beforeHtml !== undefined && payload.beforeHtml !== '') {
        if (payload.beforeHtml !== lastLoadedBeforeHtml || beforeView === undefined) {
          beforeHtml = payload.beforeHtml
          lastLoadedBeforeHtml = payload.beforeHtml
          void ensureBeforeView().webContents.loadURL(prototypePreviewDataUrl(payload.beforeHtml))
        }
      }
      layout()
    },
    highlightPaths(paths) { sendToCanvases({ highlightDomPaths: [...paths] }) },
    setEditingPaths(paths) {
      editingDomPaths = paths
        .map(path => path.trim())
        .filter(path => path !== '')
        .slice(0, 200)
      sendToCanvases({ editingDomPaths })
    },
    syncSelectedAnchors(anchors) {
      selectedAnchors = anchors.map(anchor => ({ domPath: anchor.domPath, index: anchor.index }))
      sendToCanvases({ selectedAnchors })
    },
    setHoveredAnchor(domPath) { sendToCanvases({ hoveredDomPath: domPath }) },
    selectSimilarAnchors(domPath) { sendToCanvases({ selectSimilarDomPath: domPath }) },
    focusAnchor(domPath) {
      pendingFocusDomPath = domPath
      if (pendingFocusTimer !== undefined) clearTimeout(pendingFocusTimer)
      // 普通锚点定位不重载画布；只留很短窗口给紧随其后的切页重载。
      pendingFocusTimer = setTimeout(() => {
        pendingFocusDomPath = undefined
        pendingFocusTimer = undefined
      }, 2000)
      sendToCanvases({ focusDomPath: domPath })
    },
    setFloatingBounds(next) {
      bounds = { ...bounds, ...next }
      layout()
    },
    nudgeCompareRatio(deltaPx) {
      if (disposed || window.isDestroyed() || !Number.isFinite(deltaPx)) return
      const size = window.getContentSize()
      const w = Math.max(0, Math.floor(size[0] ?? 0))
      const totalCompareWidth = mode === 'compare-fullscreen-pinned'
        ? Math.max(1, w - STUDIO_COMPARE_GAP)
        : Math.max(1, w - studioPanelWidth(w, panelWidthOverride) - STUDIO_COMPARE_GAP)
      compareRatio = clamp(compareRatio + deltaPx / totalCompareWidth, STUDIO_COMPARE_RATIO_MIN, STUDIO_COMPARE_RATIO_MAX)
      layout()
    },
    resizePanel(deltaX) {
      if (disposed || window.isDestroyed() || !Number.isFinite(deltaX)) return
      const size = window.getContentSize()
      const w = Math.max(0, Math.floor(size[0] ?? 0))
      // deltaX 是向右为正的指针增量：右栏宽度反向变化，向左拖更宽。
      panelWidthOverride = studioPanelWidth(w, panelWidthOverride) - deltaX
      layout()
    },
    floatingRect() { return disposed ? undefined : floating },
    uiWebContents() { return disposed ? undefined : uiView.webContents },
    previewWebContents() { return disposed ? undefined : afterView.webContents },
    markAuditPaths(paths) {
      if (disposed || window.isDestroyed()) return
      for (const view of [afterView, ...(beforeView === undefined ? [] : [beforeView])]) {
        if (!view.webContents.isDestroyed()) view.webContents.send(IPC_CHANNELS.prototypeStudioAuditMarks, [...paths])
      }
    },
    dispose() {
      if (disposed) return
      disposed = true
      for (const pending of pendingHotPatches.values()) {
        clearTimeout(pending.timer)
        pending.resolve(false)
      }
      pendingHotPatches.clear()
      if (pendingFocusTimer !== undefined) {
        clearTimeout(pendingFocusTimer)
        pendingFocusTimer = undefined
      }
      // 键盘监听挂在三块视图上，窗口销毁后回调不会再需要；先解绑再处理窗口自身。
      for (const binding of altInputBindings) {
        if (!binding.webContents.isDestroyed()) {
          binding.webContents.removeListener('before-input-event', binding.listener)
        }
      }
      altInputBindings.length = 0
      // Electron 在 `closed` 回调里触发 dispose 时窗口已销毁，再碰监听或子视图会抛 Object has been destroyed。
      if (window.isDestroyed()) return
      window.removeListener('resize', layout)
      window.removeListener('maximize', relayoutAfterStateChange)
      window.removeListener('unmaximize', relayoutAfterStateChange)
      window.removeListener('enter-full-screen', layout)
      window.removeListener('leave-full-screen', layout)
      window.removeListener('show', layout)
      window.removeListener('blur', releaseAltOnWindowInactive)
      window.removeListener('minimize', releaseAltOnWindowInactive)
      for (const view of [afterView, uiView, ...(beforeView === undefined ? [] : [beforeView])]) {
        window.contentView.removeChildView(view)
      }
    },
  }
}
