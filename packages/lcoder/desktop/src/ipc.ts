/** 窄 IPC 注册：校验载荷后转给 link / 窗口；渲染端拿不到宿主 cookie。 */

import {
  dialog, ipcMain, nativeTheme, shell, type BrowserWindow, type IpcMainInvokeEvent, type OpenDialogOptions,
  type WebContents,
} from 'electron'
import { Buffer } from 'node:buffer'
import { statSync } from 'node:fs'
import { dirname } from 'node:path'
import { IPC_CHANNELS } from './contract.ts'
import type {
  DesktopPreferences, DirectoryPickResult, EventOutcome, HostState, HostWaterfall, HostWaterfallCancel,
  PendingInteractionSnapshot, PrototypeInteractionMode,
  PrototypeSelectionInfo, PrototypeSelectionRect, PrototypeSelectionSnapshot, PrototypeStudioDockAction,
  PrototypeStudioDockState, PrototypeStudioFloatingBounds, PrototypeStudioHtmlPayload, PrototypeStudioMode,
  PrototypeStudioOpenRequest, PrototypeStudioSelectedAnchor, PrototypeVisualAuditResult, ResourceCodeDirPickResult,
  UpdateCheck, WindowAction, WindowStateInfo,
} from './contract.ts'
import { createSharedState } from './shared-state.ts'
import { mobilePreviewServer } from './mobile-preview-server.ts'
import { parseVisualAuditResult } from './prototype-visual-audit.ts'
import { scanResourceCodeDirectory } from './resource-distill-scan.ts'
import { DESKTOP_MESSAGES, fillDesktop, readDesktopPreferences, writeDesktopPreferences } from './desktop-locale.ts'
import { isDesktopLocale, preferencePatchOf } from './preferences.ts'
import type { HostLink } from './link.ts'
import type { ProjectRunnerManager } from './runner.ts'
import {
  createPrototypePreviewWindow, createPrototypeStudioWindow, MAX_PROTOTYPE_PREVIEW_BYTES, prototypePreviewDataUrl,
  type PrototypeStudioController,
} from './window.ts'

interface IpcDependencies {
  readonly link: () => HostLink | undefined
  readonly runner?: ProjectRunnerManager
  readonly appInfo: () => { readonly version: string; readonly hostUrl?: string }
  readonly window: () => BrowserWindow | undefined
  readonly hostState: () => HostState
  readonly windowState: () => WindowStateInfo
  readonly update: () => UpdateCheck
  /** 主进程文案当前语言。 */
  readonly locale: () => DesktopPreferences['locale']
  /** 渲染端确认放弃运行中的回合；由调用方关窗。 */
  readonly confirmClose: () => void
  /** 只切换菜单与托盘语言；落盘由调用方先做。 */
  readonly applyLocale: (locale: DesktopPreferences['locale']) => void
}

interface CallRequest {
  readonly namespace: string
  readonly method: string
  readonly args: object
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 工作台协作界面的读取器；未打开或已销毁时返回 undefined。 */
export interface StudioUiReader {
  studioUiWebContents(): WebContents | undefined
  /** 主窗重载完成后补发最新停靠状态，避免刷新后胶囊消失。 */
  replayStudioDock(): void
  /** 宿主 waterfall：折进主进程权威 pending 并广播给所有窗口。 */
  noteWaterfall(event: HostWaterfall): void
  /** 宿主撤回 waterfall：从权威 pending 移除并广播。 */
  noteWaterfallCancel(event: HostWaterfallCancel): void
  /** 会话停跑：清掉该会话名下全部 pending 并广播。 */
  clearSessionPending(sessionId: string): void
}

/**
 * 除主窗外也要送到工作台协作界面的广播通道：事件、流帧、提问撤回与宿主状态。
 * Studio 的对话流只经这些通道拿回显，漏一个就只剩空进度条。
 */
export const STUDIO_BROADCAST_CHANNELS: ReadonlySet<string> = new Set([
  IPC_CHANNELS.events,
  IPC_CHANNELS.waterfall,
  IPC_CHANNELS.waterfallCancel,
  IPC_CHANNELS.streamFrame,
  IPC_CHANNELS.hostState,
  IPC_CHANNELS.mobilePreviewState,
])

function callRequest(value: unknown): CallRequest | undefined {
  if (!isRecord(value) || typeof value.namespace !== 'string' || typeof value.method !== 'string' || !isRecord(value.args)) {
    return undefined
  }
  return { namespace: value.namespace, method: value.method, args: value.args }
}

function outcomeOf(value: unknown): EventOutcome | undefined {
  if (!isRecord(value)) return undefined
  if (value.kind === 'next') return { kind: 'next' }
  if (value.kind === 'result') {
    return Object.hasOwn(value, 'value') ? { kind: 'result', value: value.value } : { kind: 'result' }
  }
  if (value.kind === 'rejected' && isRecord(value.error)
    && typeof value.error.name === 'string' && typeof value.error.message === 'string') {
    return {
      kind: 'rejected',
      error: {
        name: value.error.name,
        message: value.error.message,
        ...(typeof value.error.code === 'string' ? { code: value.error.code } : {}),
      },
    }
  }
  return undefined
}

/** 会话服务的写操作；成功后才通知主窗刷新目录，读接口不触发以免自激。 */
const SESSION_WRITE_METHODS: ReadonlySet<string> = new Set([
  'create', 'rename', 'delete', 'remove', 'archive', 'unarchive', 'restore', 'fork', 'prompt', 'cancel', 'stop', 'compact',
])

/**
 * 把宿主 waterfall 折成权威 pending 快照；不是审批/提问时返回 undefined。
 * @param event - 宿主推来的 waterfall。
 * @returns 跨窗口同步的 pending 项。
 */
function pendingSnapshotOf(event: HostWaterfall): PendingInteractionSnapshot | undefined {
  if (event.name !== 'approval/request' && event.name !== 'user-questions/request') return undefined
  if (event.eventId === '' || event.clientId === '') return undefined
  return {
    eventId: event.eventId,
    clientId: event.clientId,
    name: event.name,
    request: event.request,
    agentId: typeof event.agentId === 'string' ? event.agentId : '',
  }
}

function windowAction(value: unknown): WindowAction | undefined {
  return value === 'minimize' || value === 'toggle-maximize' || value === 'close' ? value : undefined
}

/** 点选与整页截图单张上限；超过就缩放一次，再超就放弃截图只保文本锚点。 */
const MAX_SNAPSHOT_BYTES = 512 * 1024
/** 点选局部截图最大宽度；太小看不清，太宽会拖垮模型侧。 */
const SELECTION_SNAPSHOT_MAX_WIDTH = 768
/** 整页视觉复核截图最大宽度。 */
const PREVIEW_SNAPSHOT_MAX_WIDTH = 960
/** 二次缩放宽度：首次 768 仍超限时再压到这一档。 */
const SNAPSHOT_RETRY_WIDTH = 512
/** 视觉体检执行脚本的超时；超时按 null 返回，不阻塞协作界面。 */
const VISUAL_AUDIT_TIMEOUT_MS = 2000

/** 只读截图所需的 NativeImage 面；测试用结构替身，不依赖 Electron 实例。 */
interface SnapshotImage {
  getSize(): { readonly width: number; readonly height: number }
  resize(options: { readonly width: number }): SnapshotImage
  toPNG(): Buffer
}

/** 能截图的 webContents 面；主进程与测试替身共用。 */
interface CaptureSource {
  capturePage(rect?: PrototypeSelectionRect): Promise<SnapshotImage>
}

function isSnapshotImage(value: unknown): value is SnapshotImage {
  if (!isRecord(value)) return false
  return typeof value.getSize === 'function' && typeof value.resize === 'function' && typeof value.toPNG === 'function'
}

function isCaptureSource(value: unknown): value is CaptureSource {
  return isRecord(value) && typeof value.capturePage === 'function'
}

/** 按目标宽度等比缩放一张截图；宽度本来就够窄时原样返回。 */
function fitSnapshot(image: SnapshotImage, maxWidth: number): SnapshotImage {
  const size = image.getSize()
  if (size.width <= maxWidth || size.width <= 0) return image
  const width = Math.max(1, Math.round(maxWidth))
  return image.resize({ width })
}

/**
 * 截一次图并折成契约里的快照。
 * 宽度超限先缩到目标宽度；字节仍超限再压到 512 重试；第二次仍超或异常时返回 undefined。
 * @param source - 截图来源 webContents。
 * @param rect - 局部矩形；缺省截整页。
 * @param maxWidth - 首次截图的最大宽度。
 * @returns 可直接交给渲染端的快照；失败为空。
 */
async function captureSnapshot(
  source: CaptureSource,
  rect: PrototypeSelectionRect | undefined,
  maxWidth: number,
): Promise<PrototypeSelectionSnapshot | undefined> {
  try {
    const raw = rect === undefined ? await source.capturePage() : await source.capturePage(rect)
    if (!isSnapshotImage(raw)) return undefined
    let image = fitSnapshot(raw, maxWidth)
    let png = image.toPNG()
    if (!Buffer.isBuffer(png)) return undefined
    if (png.length > MAX_SNAPSHOT_BYTES) {
      image = fitSnapshot(raw, SNAPSHOT_RETRY_WIDTH)
      png = image.toPNG()
      if (!Buffer.isBuffer(png) || png.length > MAX_SNAPSHOT_BYTES) return undefined
    }
    const size = image.getSize()
    if (size.width <= 0 || size.height <= 0) return undefined
    return {
      mediaType: 'image/png',
      dataBase64: png.toString('base64'),
      width: size.width,
      height: size.height,
    }
  } catch {
    // 截图失败不阻断点选：保留文本锚点，模型仍能按 DOM 路径改。
    return undefined
  }
}

/**
 * 给一次渲染进程脚本加超时；超时或抛错都返回 undefined。
 * @param promise - executeJavaScript 的返回值。
 * @param ms - 最长等待毫秒数。
 * @returns 脚本结果；超时或失败为空。
 */
async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => { resolve(undefined) }, ms)
    void promise.then((value) => {
      clearTimeout(timer)
      resolve(value)
    }).catch(() => {
      clearTimeout(timer)
      resolve(undefined)
    })
  })
}
/**
 * 校验预览窗口的元素上报：只收 domPath/html/css 三个受限长度的字符串，以及可选矩形。
 * @param value - `lcoder:prototype-selection-report` 的载荷。
 * @returns 规格化后的元素信息；非法载荷返回 undefined。
 */
function selectionInfoOf(value: unknown): PrototypeSelectionInfo | undefined {
  if (!isRecord(value)
    || typeof value.domPath !== 'string' || value.domPath === ''
    || typeof value.html !== 'string' || typeof value.css !== 'string') {
    return undefined
  }
  let rect: PrototypeSelectionRect | undefined
  if (value.rect !== undefined) {
    if (!isRecord(value.rect)) return undefined
    const { x, y, width, height } = value.rect
    if (typeof x !== 'number' || !Number.isFinite(x) || x < 0
      || typeof y !== 'number' || !Number.isFinite(y) || y < 0
      || typeof width !== 'number' || !Number.isFinite(width) || width <= 0
      || typeof height !== 'number' || !Number.isFinite(height) || height <= 0) {
      return undefined
    }
    rect = {
      x: Math.floor(x),
      y: Math.floor(y),
      width: Math.max(1, Math.round(width)),
      height: Math.max(1, Math.round(height)),
    }
  }
  return {
    domPath: value.domPath.slice(0, 2000),
    html: value.html.slice(0, 8000),
    css: value.css.slice(0, 4000),
    ...(typeof value.label === 'string' && value.label.trim() !== ''
      ? { label: value.label.trim().slice(0, 80) }
      : {}),
    ...(rect === undefined ? {} : { rect }),
    ...(typeof value.similarCount === 'number' && Number.isFinite(value.similarCount) && value.similarCount >= 2
      ? { similarCount: Math.min(20, Math.floor(value.similarCount)) }
      : {}),
  }
}

/** 工作台 HTML 必须是非空字符串且不超过预览字节上限。 */
function validStudioHtml(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '' && Buffer.byteLength(value, 'utf8') <= MAX_PROTOTYPE_PREVIEW_BYTES
}

function isStudioMode(value: unknown): value is PrototypeStudioMode {
  return value === 'split'
    || value === 'fullscreen-pinned'
    || value === 'compare-side-by-side'
    || value === 'compare-fullscreen-pinned'
}

function isInteractionMode(value: unknown): value is PrototypeInteractionMode {
  return value === 'interact' || value === 'select'
}

/** 校验锚点编号列表：每条都得有受限长度的 domPath 与正整数序号。 */
function selectedAnchorsOf(value: unknown): readonly PrototypeStudioSelectedAnchor[] | undefined {
  if (!Array.isArray(value)) return undefined
  const anchors: PrototypeStudioSelectedAnchor[] = []
  for (const item of value) {
    if (!isRecord(item) || typeof item.domPath !== 'string' || item.domPath === '') return undefined
    if (typeof item.index !== 'number' || !Number.isInteger(item.index) || item.index < 1) return undefined
    anchors.push({ domPath: item.domPath.slice(0, 2000), index: item.index })
  }
  return anchors
}

function isDockAction(value: unknown): value is PrototypeStudioDockAction {
  return value === 'restore' || value === 'close'
}

/** 校验打开工作台的请求；只接受已知字段与受限长度的 HTML。 */
function studioOpenRequestOf(value: unknown): PrototypeStudioOpenRequest | undefined {
  if (!isRecord(value)
    || typeof value.requirementId !== 'string' || value.requirementId.trim() === ''
    || !validStudioHtml(value.html)) return undefined
  if (value.sessionId !== undefined && typeof value.sessionId !== 'string') return undefined
  if (value.beforeHtml !== undefined && !validStudioHtml(value.beforeHtml)) return undefined
  if (value.mode !== undefined && !isStudioMode(value.mode)) return undefined
  return {
    requirementId: value.requirementId,
    html: value.html,
    ...(typeof value.sessionId === 'string' ? { sessionId: value.sessionId } : {}),
    ...(typeof value.beforeHtml === 'string' ? { beforeHtml: value.beforeHtml } : {}),
    ...(isStudioMode(value.mode) ? { mode: value.mode } : {}),
  }
}

/** 校验工作台 HTML 重载载荷；highlightDomPaths 每条路径都受限长度。 */
function studioHtmlPayloadOf(value: unknown): PrototypeStudioHtmlPayload | undefined {
  if (!isRecord(value) || !validStudioHtml(value.html)) return undefined
  if (value.beforeHtml !== undefined && !validStudioHtml(value.beforeHtml)) return undefined
  let highlightDomPaths: string[] | undefined
  if (value.highlightDomPaths !== undefined) {
    if (!Array.isArray(value.highlightDomPaths)) return undefined
    highlightDomPaths = []
    for (const path of value.highlightDomPaths) {
      if (typeof path !== 'string') return undefined
      highlightDomPaths.push(path.slice(0, 2000))
    }
  }
  return {
    html: value.html,
    ...(typeof value.beforeHtml === 'string' ? { beforeHtml: value.beforeHtml } : {}),
    ...(highlightDomPaths === undefined ? {} : { highlightDomPaths }),
  }
}

/** 校验浮窗位置；四个坐标/尺寸都必须是有限数，collapsed 必须是布尔。 */
function floatingBoundsOf(value: unknown): PrototypeStudioFloatingBounds | undefined {
  if (!isRecord(value)) return undefined
  const { x, y, width, height, collapsed } = value
  if (typeof x !== 'number' || !Number.isFinite(x)
    || typeof y !== 'number' || !Number.isFinite(y)
    || typeof width !== 'number' || !Number.isFinite(width)
    || typeof height !== 'number' || !Number.isFinite(height)) return undefined
  if (collapsed !== undefined && typeof collapsed !== 'boolean') return undefined
  return {
    x, y, width, height,
    ...(typeof collapsed === 'boolean' ? { collapsed } : {}),
  }
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch (error: unknown) {
    // 不存在、无权限或非法路径一律按「不是目录」处理，交给回退链。
    void error
    return false
  }
}

/** 从路径向上找最近的已存在目录；直到根都不存在时为 undefined。 */
function nearestExistingDirectory(path: string): string | undefined {
  let current = path
  for (;;) {
    if (isDirectory(current)) return current
    const parent = dirname(current)
    if (parent === current) return undefined
    current = parent
  }
}

/**
 * 折出对话框的起始目录：先取渲染端期望路径的最近已存在目录，再退到上次成功选择的目录。
 * @param value - `lcoder:pick-directory` 的载荷；非字符串或空白视为未指定。
 * @returns 已存在目录；没有可用起点时为 undefined。
 */
function pickerDefaultPath(value: unknown): string | undefined {
  const requested = typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
  const remembered = readDesktopPreferences().lastPickedDirectory
  for (const candidate of [requested, remembered]) {
    if (candidate === null || candidate === undefined) continue
    const directory = nearestExistingDirectory(candidate)
    if (directory !== undefined) return directory
  }
  return undefined
}


/**
 * 注册 S1 的 IPC 面。
 * @param deps - 当前连接、应用信息与主窗口读取器。
 * @returns 当前工作台协作界面的读取器；主进程用它把事件与流广播给 Studio。
 */
export function registerIpc(deps: IpcDependencies): StudioUiReader {
  /** 当前独立预览窗口；元素级修改后复用它重载，不堆积多个窗口。 */
  let prototypePreview: BrowserWindow | undefined
  /** 当前 Prototype Studio；重新打开时复用，关闭时随事件清理。 */
  let prototypeStudio: PrototypeStudioController | undefined
  /** 当前工作台需求编号；停靠胶囊上要显示它，窗口关掉后清空。 */
  let studioRequirementId: string | undefined
  /** 最新停靠状态；主窗重载后补发，胶囊不会因为一次刷新就消失。 */
  let dockState: PrototypeStudioDockState = { open: false, minimized: false }
  /** 主窗只挂一次关闭联动；重建的主窗是新对象，各挂各的。 */
  const parentCloseWired = new WeakSet<BrowserWindow>()
  /** 主进程唯一的 pending 快照；每次变化广播给主窗与全部 Studio 存活窗口。 */
  const shared = createSharedState((pending) => { broadcast(IPC_CHANNELS.pendingSnapshot, pending) })
  /** 手机预览服务启停与设备连入都广播给所有窗口，状态只由主进程维护。 */
  mobilePreviewServer.onState((state) => { broadcast(IPC_CHANNELS.mobilePreviewState, state) })

  /**
   * 广播给主窗与所有 Studio 存活窗口；任一目标已销毁时跳过。
   * @param channel - 通道名。
   * @param args - 随通道下发的载荷。
   */
  function broadcast(channel: string, ...args: readonly unknown[]): void {
    const main = deps.window()
    if (main !== undefined && !main.isDestroyed()) main.webContents.send(channel, ...args)
    const studioUi = prototypeStudio?.uiWebContents()
    if (studioUi !== undefined && !studioUi.isDestroyed()) studioUi.send(channel, ...args)
  }

  /** 只通知主窗：会话目录变化由侧栏消费，Studio 不需要重复拉列表。 */
  function notifySessionsChanged(): void {
    const main = deps.window()
    if (main === undefined || main.isDestroyed()) return
    main.webContents.send(IPC_CHANNELS.sessionsChanged)
  }

  /** 送出当前停靠状态；主窗未就绪时交给 replayStudioDock 补发。 */
  function sendDockState(): void {
    const target = deps.window()
    if (target === undefined || target.isDestroyed()) return
    target.webContents.send(IPC_CHANNELS.prototypeStudioDockState, dockState)
  }

  /** 提交并推送停靠状态；只在状态真正改变后调用。 */
  function publishDockState(next: PrototypeStudioDockState): void {
    dockState = next
    sendDockState()
  }

  /**
   * 主窗关闭时一并关掉独立窗口：它们不再设父窗，生命周期只靠这一条监听联动。
   * @param parent - 发起预览或工作台的主窗。
   */
  function wireParentClose(parent: BrowserWindow): void {
    if (parentCloseWired.has(parent)) return
    parentCloseWired.add(parent)
    parent.once('closed', () => {
      if (prototypePreview !== undefined && !prototypePreview.isDestroyed()) prototypePreview.close()
      if (prototypeStudio !== undefined && !prototypeStudio.window.isDestroyed()) prototypeStudio.window.close()
    })
  }

  ipcMain.handle(IPC_CHANNELS.call, async (_event: IpcMainInvokeEvent, value: unknown) => {
    const request = callRequest(value)
    if (request === undefined) return { ok: false, error: { code: 'lcoder/bad-request', message: '调用参数不合法' } }
    const link = deps.link()
    if (link === undefined) return { ok: false, error: { code: 'lcoder/host-not-ready', message: '宿主尚未就绪' } }
    const answer = await link.call(request.namespace, request.method, request.args)
    // 任意窗口的会话写操作成功都通知主窗刷新侧栏；读接口不触发，避免自激循环。
    if (answer.ok && request.namespace === 'session' && SESSION_WRITE_METHODS.has(request.method)) {
      notifySessionsChanged()
    }
    return answer
  })
  ipcMain.handle(IPC_CHANNELS.streamOpen, (_event: IpcMainInvokeEvent, value: unknown) => {
    const request = callRequest(value)
    if (request === undefined) throw new Error('lcoder: 流参数不合法')
    const link = deps.link()
    if (link === undefined) throw new Error('lcoder: 宿主尚未就绪')
    return link.openStream(request.namespace, request.method, request.args)
  })
  ipcMain.handle(IPC_CHANNELS.streamCancel, (_event: IpcMainInvokeEvent, value: unknown) => {
    if (typeof value !== 'string') throw new Error('lcoder: 流标识不合法')
    deps.link()?.cancelStream(value)
  })
  ipcMain.handle(IPC_CHANNELS.eventResult, async (_event: IpcMainInvokeEvent, value: unknown) => {
    if (!isRecord(value) || typeof value.clientId !== 'string' || typeof value.eventId !== 'string') {
      throw new Error('lcoder: 回执参数不合法')
    }
    const outcome = outcomeOf(value.outcome)
    if (outcome === undefined) throw new Error('lcoder: 回执结果不合法')
    const answer = await deps.link()?.eventResult(value.clientId, value.eventId, outcome)
    if (answer !== undefined && !answer.ok) throw new Error(`lcoder: 回执失败 ${answer.error.code}`)
    // 回执成功：任意窗口提交后，权威快照都移除该条并统一广播。
    shared.resolvePending(value.eventId)
  })
  ipcMain.handle(IPC_CHANNELS.pendingNow, () => shared.snapshot())
  ipcMain.handle(IPC_CHANNELS.pendingClearSession, (_event: IpcMainInvokeEvent, value: unknown) => {
    if (typeof value !== 'string' || value.trim() === '') throw new Error('lcoder: 会话标识不合法')
    shared.clearSessionPending(value)
  })
  ipcMain.handle(IPC_CHANNELS.window, (_event: IpcMainInvokeEvent, value: unknown) => {
    const action = windowAction(value)
    const window = deps.window()
    if (action === undefined || window === undefined) return
    if (action === 'minimize') window.minimize()
    else if (action === 'toggle-maximize') {
      if (window.isMaximized()) window.unmaximize()
      else window.maximize()
    } else window.close()
  })
  ipcMain.handle(IPC_CHANNELS.appInfo, () => deps.appInfo())
  ipcMain.handle(IPC_CHANNELS.confirmClose, () => { deps.confirmClose() })
  ipcMain.handle(IPC_CHANNELS.hostStateNow, () => deps.hostState())
  ipcMain.handle(IPC_CHANNELS.windowStateNow, () => deps.windowState())
  ipcMain.handle(IPC_CHANNELS.update, () => deps.update())
  ipcMain.handle(IPC_CHANNELS.pickDirectory, async (_event: IpcMainInvokeEvent, value: unknown): Promise<DirectoryPickResult> => {
    const window = deps.window()
    const messages = DESKTOP_MESSAGES[deps.locale()]
    const defaultPath = pickerDefaultPath(value)
    const options: OpenDialogOptions = {
      properties: ['openDirectory'],
      title: messages.pickDirectoryTitle,
      ...(defaultPath === undefined ? {} : { defaultPath }),
    }
    try {
      const result = window === undefined ? await dialog.showOpenDialog(options) : await dialog.showOpenDialog(window, options)
      const picked = result.canceled ? null : (result.filePaths[0] ?? null)
      if (picked !== null) writeDesktopPreferences({ lastPickedDirectory: picked })
      return { ok: true, path: picked }
    } catch (cause: unknown) {
      return {
        ok: false,
        message: fillDesktop(messages.pickDirectoryFailed, {
          detail: cause instanceof Error ? cause.message : String(cause),
        }),
      }
    }
  })
  ipcMain.handle(IPC_CHANNELS.pickAndScanResourceCodeDir, async (): Promise<ResourceCodeDirPickResult> => {
    const window = deps.window()
    const messages = DESKTOP_MESSAGES[deps.locale()]
    const options: OpenDialogOptions = {
      properties: ['openDirectory'],
      title: messages.pickDirectoryTitle,
    }
    try {
      const result = window === undefined ? await dialog.showOpenDialog(options) : await dialog.showOpenDialog(window, options)
      const picked = result.canceled ? null : (result.filePaths[0] ?? null)
      return { ok: true, value: picked === null ? null : scanResourceCodeDirectory(picked) }
    } catch (cause: unknown) {
      return {
        ok: false,
        message: fillDesktop(messages.pickDirectoryFailed, {
          detail: cause instanceof Error ? cause.message : String(cause),
        }),
      }
    }
  })
  ipcMain.handle(IPC_CHANNELS.locale, (_event: IpcMainInvokeEvent, value: unknown) => {
    if (!isDesktopLocale(value)) throw new Error('lcoder: 界面语言不合法')
    const next = writeDesktopPreferences({ locale: value })
    deps.applyLocale(next.locale)
  })
  ipcMain.handle(IPC_CHANNELS.preferencesRead, () => readDesktopPreferences())
  ipcMain.handle(IPC_CHANNELS.preferencesWrite, (_event: IpcMainInvokeEvent, value: unknown) => {
    const next = writeDesktopPreferences(preferencePatchOf(value))
    deps.applyLocale(next.locale)
    nativeTheme.themeSource = next.skin === 'light' ? 'light' : 'dark'
    return next
  })
  ipcMain.handle(IPC_CHANNELS.prototypePreviewOpen, (_event: IpcMainInvokeEvent, value: unknown) => {
    if (typeof value !== 'string' || value.trim() === '') throw new Error('lcoder: 预览 HTML 不合法')
    if (Buffer.byteLength(value, 'utf8') > MAX_PROTOTYPE_PREVIEW_BYTES) {
      throw new Error('lcoder: 预览 HTML 超过上限')
    }
    const parent = deps.window()
    if (prototypePreview !== undefined && !prototypePreview.isDestroyed()) {
      // 原型被元素级修改后，渲染端重开同一窗口即可看到最新 HTML。
      void prototypePreview.loadURL(prototypePreviewDataUrl(value))
      return
    }
    const preview = createPrototypePreviewWindow(value)
    // 不设主窗子窗：子窗会跟着主窗最小化并留下系统标题栏残条；关主窗时显式关掉它。
    if (parent !== undefined && !parent.isDestroyed()) wireParentClose(parent)
    prototypePreview = preview
    preview.once('closed', () => { prototypePreview = undefined })
  })
  ipcMain.handle(IPC_CHANNELS.prototypeSelectionReport, async (event: IpcMainInvokeEvent, value: unknown) => {
    const info = selectionInfoOf(value)
    if (info === undefined) throw new Error('lcoder: 选中元素信息不合法')
    // 有矩形时顺手截一张局部渲染图；失败只丢图，不丢文本锚点。
    let forwarded: PrototypeSelectionInfo = info
    if (info.rect !== undefined && isCaptureSource(event.sender)) {
      const snapshot = await captureSnapshot(event.sender, info.rect, SELECTION_SNAPSHOT_MAX_WIDTH)
      if (snapshot !== undefined) forwarded = { ...info, snapshot }
    }
    const target = deps.window()
    if (target !== undefined && !target.isDestroyed()) {
      target.webContents.send(IPC_CHANNELS.prototypeSelection, forwarded)
    }
    // 工作台打开时，选中元素也要送到协作界面，让同一需求下的模型侧看到同一份上报。
    const studioUi = prototypeStudio?.uiWebContents()
    if (studioUi !== undefined && !studioUi.isDestroyed()) {
      studioUi.send(IPC_CHANNELS.prototypeSelection, forwarded)
    }
  })
  ipcMain.handle(IPC_CHANNELS.prototypeStudioCapturePreview, async (): Promise<PrototypeSelectionSnapshot | null> => {
    const studio = prototypeStudio
    if (studio === undefined || studio.window.isDestroyed()) return null
    const source = studio.previewWebContents()
    if (source === undefined || source.isDestroyed() || !isCaptureSource(source)) return null
    const snapshot = await captureSnapshot(source, undefined, PREVIEW_SNAPSHOT_MAX_WIDTH)
    return snapshot ?? null
  })
  ipcMain.handle(IPC_CHANNELS.prototypeStudioRunVisualAudit, async (
    _event: IpcMainInvokeEvent,
    value: unknown,
  ): Promise<PrototypeVisualAuditResult | null> => {
    const studio = prototypeStudio
    if (studio === undefined || studio.window.isDestroyed()) return null
    const source = studio.previewWebContents()
    if (source === undefined || source.isDestroyed()) return null
    const scope: string[] = []
    if (Array.isArray(value)) {
      for (const path of value) {
        if (typeof path !== 'string') continue
        scope.push(path.slice(0, 2000))
      }
    }
    const script = `window.lcoderAudit && window.lcoderAudit.run(${JSON.stringify(scope)})`
    let raw: unknown
    try {
      raw = await withTimeout(source.executeJavaScript(script, true), VISUAL_AUDIT_TIMEOUT_MS)
    } catch {
      return null
    }
    const parsed = parseVisualAuditResult(raw)
    if (parsed === undefined) return null
    if (parsed.issues.length === 0) return parsed
    // 截图范围优先用问题并集；没有矩形时退回整页。
    const snapshot = await captureSnapshot(
      source,
      parsed.unionRect,
      SELECTION_SNAPSHOT_MAX_WIDTH,
    )
    return snapshot === undefined ? parsed : { ...parsed, snapshot }
  })
  ipcMain.handle(IPC_CHANNELS.prototypeStudioAuditMarks, (_event: IpcMainInvokeEvent, value: unknown) => {
    if (!Array.isArray(value)) throw new Error('lcoder: 体检标注路径不合法')
    const paths: string[] = []
    for (const path of value) {
      if (typeof path !== 'string') throw new Error('lcoder: 体检标注路径不合法')
      paths.push(path.slice(0, 2000))
    }
    prototypeStudio?.markAuditPaths(paths)
  })
  ipcMain.handle(IPC_CHANNELS.prototypeStudioOpen, (_event: IpcMainInvokeEvent, value: unknown) => {
    const request = studioOpenRequestOf(value)
    if (request === undefined) throw new Error('lcoder: 工作台参数不合法')
    if (prototypeStudio !== undefined && !prototypeStudio.window.isDestroyed()) {
      prototypeStudio.loadHtml(request)
      prototypeStudio.setMode(request.mode ?? 'split')
      // 最小化进主窗后再次打开等于恢复：唤醒窗口并撤掉停靠胶囊。
      prototypeStudio.window.show()
      prototypeStudio.window.focus()
      studioRequirementId = request.requirementId
      publishDockState({ open: true, minimized: false, requirementId: request.requirementId })
      return
    }
    const studio = createPrototypeStudioWindow(request)
    const parent = deps.window()
    // 不设主窗子窗：子窗最小化后会在屏幕角落留下空标题栏；关主窗时由 wireParentClose 联动关闭。
    if (parent !== undefined && !parent.isDestroyed()) wireParentClose(parent)
    prototypeStudio = studio
    studioRequirementId = request.requirementId
    studio.window.on('minimize', (event?: { readonly preventDefault: () => void }) => {
      // 最小化改成隐藏：任务栏不占新条目，改由主窗右下角的停靠胶囊接管恢复。
      // Electron 在 minimize 上实发事件对象，类型声明却写成无参，这里按可选事件读取。
      event?.preventDefault()
      studio.window.hide()
      publishDockState({ open: true, minimized: true, requirementId: request.requirementId })
    })
    studio.window.once('closed', () => {
      if (prototypeStudio !== studio) return
      studio.dispose()
      prototypeStudio = undefined
      studioRequirementId = undefined
      publishDockState({ open: false, minimized: false })
    })
    publishDockState({ open: true, minimized: false, requirementId: request.requirementId })
  })
  ipcMain.handle(IPC_CHANNELS.prototypeStudioSetMode, (_event: IpcMainInvokeEvent, value: unknown) => {
    if (!isStudioMode(value)) throw new Error('lcoder: 工作台模式不合法')
    prototypeStudio?.setMode(value)
  })
  ipcMain.handle(IPC_CHANNELS.prototypeStudioSetInteraction, (_event: IpcMainInvokeEvent, value: unknown) => {
    if (!isInteractionMode(value)) throw new Error('lcoder: 交互模式不合法')
    prototypeStudio?.setInteraction(value)
  })
  ipcMain.handle(IPC_CHANNELS.prototypeStudioLoadHtml, (_event: IpcMainInvokeEvent, value: unknown) => {
    const payload = studioHtmlPayloadOf(value)
    if (payload === undefined) throw new Error('lcoder: 工作台 HTML 不合法')
    prototypeStudio?.loadHtml(payload)
  })
  ipcMain.handle(IPC_CHANNELS.prototypeStudioHighlightPaths, (_event: IpcMainInvokeEvent, value: unknown) => {
    if (!Array.isArray(value)) throw new Error('lcoder: 高亮路径不合法')
    const paths: string[] = []
    for (const path of value) {
      if (typeof path !== 'string') throw new Error('lcoder: 高亮路径不合法')
      paths.push(path.slice(0, 2000))
    }
    prototypeStudio?.highlightPaths(paths)
  })
  ipcMain.handle(IPC_CHANNELS.prototypeStudioSyncAnchors, (_event: IpcMainInvokeEvent, value: unknown) => {
    const anchors = selectedAnchorsOf(value)
    if (anchors === undefined) throw new Error('lcoder: 锚点编号不合法')
    prototypeStudio?.syncSelectedAnchors(anchors)
  })
  ipcMain.handle(IPC_CHANNELS.prototypeStudioSetEditingPaths, (_event: IpcMainInvokeEvent, value: unknown) => {
    if (!Array.isArray(value)) throw new Error('lcoder: 编辑路径不合法')
    const paths: string[] = []
    for (const path of value) {
      if (typeof path !== 'string') throw new Error('lcoder: 编辑路径不合法')
      const trimmed = path.trim()
      if (trimmed !== '') paths.push(trimmed.slice(0, 2000))
    }
    prototypeStudio?.setEditingPaths(paths)
  })
  ipcMain.handle(IPC_CHANNELS.prototypeStudioHoverAnchor, (_event: IpcMainInvokeEvent, value: unknown) => {
    if (value !== null && typeof value !== 'string') throw new Error('lcoder: 锚点悬停路径不合法')
    prototypeStudio?.setHoveredAnchor(value === null ? null : value.slice(0, 2000))
  })
  ipcMain.handle(IPC_CHANNELS.prototypeStudioSelectSimilar, (_event: IpcMainInvokeEvent, value: unknown) => {
    if (typeof value !== 'string' || value.trim() === '') throw new Error('lcoder: 同类选择路径不合法')
    prototypeStudio?.selectSimilarAnchors(value.slice(0, 2000))
  })
  ipcMain.handle(IPC_CHANNELS.prototypeStudioFocusAnchor, (_event: IpcMainInvokeEvent, value: unknown) => {
    if (typeof value !== 'string' || value.trim() === '') throw new Error('lcoder: 锚点定位路径不合法')
    prototypeStudio?.focusAnchor(value.slice(0, 2000))
  })
  ipcMain.handle(IPC_CHANNELS.prototypeStudioSetFloatingBounds, (_event: IpcMainInvokeEvent, value: unknown) => {
    const bounds = floatingBoundsOf(value)
    if (bounds === undefined) throw new Error('lcoder: 浮窗位置不合法')
    prototypeStudio?.setFloatingBounds(bounds)
    return prototypeStudio?.floatingRect()
  })
  ipcMain.on(IPC_CHANNELS.prototypeStudioCompareResize, (_event, value: unknown) => {
    if (!isRecord(value) || typeof value.deltaX !== 'number' || !Number.isFinite(value.deltaX)) return
    prototypeStudio?.nudgeCompareRatio(value.deltaX)
  })
  ipcMain.on(IPC_CHANNELS.prototypeStudioResizePanel, (_event, value: unknown) => {
    if (!isRecord(value) || typeof value.deltaX !== 'number' || !Number.isFinite(value.deltaX)) return
    prototypeStudio?.resizePanel(value.deltaX)
  })
  ipcMain.handle(IPC_CHANNELS.prototypeStudioRestore, (_event: IpcMainInvokeEvent, value: unknown) => {
    const action = isDockAction(value) ? value : undefined
    if (action === undefined) throw new Error('lcoder: 停靠动作不合法')
    const studio = prototypeStudio
    if (studio === undefined || studio.window.isDestroyed()) {
      publishDockState({ open: false, minimized: false })
      return
    }
    if (action === 'close') {
      studio.window.close()
      return
    }
    studio.window.show()
    studio.window.focus()
    publishDockState({
      open: true,
      minimized: false,
      ...(studioRequirementId === undefined ? {} : { requirementId: studioRequirementId }),
    })
  })
  ipcMain.handle(IPC_CHANNELS.focusSessionInMainWindow, (_event: IpcMainInvokeEvent, value: unknown) => {
    if (typeof value !== 'string' || value.trim() === '') throw new Error('lcoder: 会话标识不合法')
    // 工作台可能盖住主窗：先恢复并前置主窗，再让渲染端切换会话。
    const target = deps.window()
    if (target === undefined || target.isDestroyed()) return
    if (target.isMinimized()) target.restore()
    target.show()
    target.focus()
    target.webContents.send(IPC_CHANNELS.focusSession, value)
  })
  ipcMain.handle(IPC_CHANNELS.projectRunnerStart, (_event: IpcMainInvokeEvent, workspacePath: unknown, commandId?: unknown) => {
    if (typeof workspacePath !== 'string' || workspacePath.trim() === '') {
      throw new Error('lcoder: 项目目录不合法')
    }
    if (commandId !== undefined && typeof commandId !== 'string') {
      throw new Error('lcoder: 启动命令标识不合法')
    }
    if (deps.runner === undefined) throw new Error('lcoder: 运行器尚未初始化')
    return deps.runner.start(workspacePath, commandId)
  })
  ipcMain.handle(IPC_CHANNELS.projectRunnerStop, (_event: IpcMainInvokeEvent, workspacePath: unknown) => {
    if (typeof workspacePath !== 'string' || workspacePath.trim() === '') {
      throw new Error('lcoder: 项目目录不合法')
    }
    if (deps.runner === undefined) throw new Error('lcoder: 运行器尚未初始化')
    return deps.runner.stop(workspacePath)
  })
  ipcMain.handle(IPC_CHANNELS.projectRunnerStatus, (_event: IpcMainInvokeEvent, workspacePath: unknown) => {
    if (typeof workspacePath !== 'string' || workspacePath.trim() === '') {
      throw new Error('lcoder: 项目目录不合法')
    }
    if (deps.runner === undefined) throw new Error('lcoder: 运行器尚未初始化')
    return deps.runner.status(workspacePath)
  })
  ipcMain.handle(IPC_CHANNELS.startMobilePreview, async (_event: IpcMainInvokeEvent, value: unknown) => {
    if (!isRecord(value) || !validStudioHtml(value.html)) throw new Error('lcoder: 手机预览 HTML 不合法')
    return mobilePreviewServer.start(value.html)
  })
  ipcMain.handle(IPC_CHANNELS.updateMobilePreview, (_event: IpcMainInvokeEvent, value: unknown) => {
    if (!isRecord(value) || !validStudioHtml(value.html)) throw new Error('lcoder: 手机预览 HTML 不合法')
    mobilePreviewServer.updateHtml(value.html)
  })
  ipcMain.handle(IPC_CHANNELS.stopMobilePreview, () => { mobilePreviewServer.stop() })
  ipcMain.handle(IPC_CHANNELS.mobilePreviewStateNow, () => mobilePreviewServer.getState())
  ipcMain.handle(IPC_CHANNELS.openExternalUrl, async (_event: IpcMainInvokeEvent, rawUrl: unknown) => {
    if (typeof rawUrl !== 'string' || rawUrl.trim() === '') {
      throw new Error('lcoder: 预览地址不合法')
    }
    let parsed: URL
    try {
      parsed = new URL(rawUrl)
    } catch {
      throw new Error('lcoder: 预览地址格式错误')
    }
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
      || (parsed.hostname !== 'localhost' && parsed.hostname !== '127.0.0.1')) {
      throw new Error('lcoder: 仅允许在系统浏览器打开 localhost / 127.0.0.1 预览地址')
    }
    await shell.openExternal(parsed.href)
  })

  return {
    studioUiWebContents() {
      const ui = prototypeStudio?.uiWebContents()
      return ui === undefined || ui.isDestroyed() ? undefined : ui
    },
    replayStudioDock() { sendDockState() },
    noteWaterfall(event) {
      const pending = pendingSnapshotOf(event)
      if (pending !== undefined) shared.upsertPending(pending)
    },
    noteWaterfallCancel(event) { shared.resolvePending(event.eventId) },
    clearSessionPending(sessionId) { shared.clearSessionPending(sessionId) },
  }
}

/** 宿主状态推送面。 */
export interface StatePublisher {
  publish(state: HostState): void
  /** 页面加载完成后补发最新状态。 */
  replay(): void
  /** 当前最新状态；新挂载的渲染端主动拉取。 */
  current(): HostState
}

/**
 * 建一个会记住最新状态、并在页面加载完成后补发的推送器。
 * @param window - 主窗口读取器。
 * @param extras - 额外接收同一份状态的 webContents 读取器；工作台协作界面也在其中。
 * @returns 推送器。
 */
export function createStatePublisher(
  window: () => BrowserWindow | undefined,
  extras: () => readonly (WebContents | undefined)[] = () => [],
): StatePublisher {
  let latest: HostState = { kind: 'starting' }
  const send = (): void => {
    const target = window()
    // 加载期也发送：丢失由渲染端挂载时的 hostStateNow 补读，而不是永久停在 starting。
    if (target !== undefined && !target.isDestroyed()) {
      target.webContents.send(IPC_CHANNELS.hostState, latest)
    }
    for (const extra of extras()) {
      if (extra !== undefined && !extra.isDestroyed()) extra.send(IPC_CHANNELS.hostState, latest)
    }
  }
  return {
    publish(state) {
      latest = state
      send()
    },
    replay: send,
    current: () => latest,
  }
}

/**
 * 建一个会记住最新窗口状态、并在页面加载完成后补发的推送器。
 * @param window - 主窗口读取器。
 * @returns 推送器。
 */
export function createWindowStatePublisher(window: () => BrowserWindow | undefined): {
  publish(state: WindowStateInfo): void
  replay(): void
  current(): WindowStateInfo
} {
  let latest: WindowStateInfo = { maximized: false, fullscreen: false }
  const send = (): void => {
    const target = window()
    if (target !== undefined && !target.isDestroyed()) {
      target.webContents.send(IPC_CHANNELS.windowState, latest)
    }
  }
  return {
    publish(state) {
      latest = state
      send()
    },
    replay: send,
    current: () => latest,
  }
}
