/** 沙箱 preload：只暴露窄 IPC，渲染端拿不到 Node、fetch 或宿主 cookie。 */

import { contextBridge, ipcRenderer, webFrame } from 'electron'
import { IPC_CHANNELS } from './contract.ts'
import type {
  CloseRequest, DesktopLocaleId, DesktopPreferences, DirectoryPickResult, EventOutcome, HostEvent, HostState,
  HostWaterfall, HostWaterfallCancel, LcoderApi, MobilePreviewState, PendingInteractionSnapshot, ProjectRunnerSnapshot,
  PrototypeSelectionInfo, PrototypeSelectionSnapshot, PrototypeStudioDockAction, PrototypeStudioDockState,
  PrototypeStudioFloatingRect, PrototypeStudioPageInfo, PrototypeStudioSelectedAnchor, PrototypeVisualAuditResult,
  RemoteResult, ResourceCodeDirPickResult, ScannedResourceCodeDir, StreamFrame, UpdateCheck, WindowStateInfo,
} from './contract.ts'

function onHostState(listener: (state: HostState) => void): () => void {
  const handler = (_event: Electron.IpcRendererEvent, state: HostState): void => { listener(state) }
  ipcRenderer.on(IPC_CHANNELS.hostState, handler)
  return () => { ipcRenderer.removeListener(IPC_CHANNELS.hostState, handler) }
}

function onStreamFrame(listener: (streamId: string, frame: StreamFrame) => void): () => void {
  const handler = (_event: Electron.IpcRendererEvent, streamId: string, frame: StreamFrame): void => { listener(streamId, frame) }
  ipcRenderer.on(IPC_CHANNELS.streamFrame, handler)
  return () => { ipcRenderer.removeListener(IPC_CHANNELS.streamFrame, handler) }
}

function onEvent(listener: (event: HostEvent) => void): () => void {
  const handler = (_event: Electron.IpcRendererEvent, event: HostEvent): void => { listener(event) }
  ipcRenderer.on(IPC_CHANNELS.events, handler)
  return () => { ipcRenderer.removeListener(IPC_CHANNELS.events, handler) }
}

function onWaterfall(listener: (event: HostWaterfall) => void): () => void {
  const handler = (_event: Electron.IpcRendererEvent, event: HostWaterfall): void => { listener(event) }
  ipcRenderer.on(IPC_CHANNELS.waterfall, handler)
  return () => { ipcRenderer.removeListener(IPC_CHANNELS.waterfall, handler) }
}

function onWaterfallCancel(listener: (event: HostWaterfallCancel) => void): () => void {
  const handler = (_event: Electron.IpcRendererEvent, event: HostWaterfallCancel): void => { listener(event) }
  ipcRenderer.on(IPC_CHANNELS.waterfallCancel, handler)
  return () => { ipcRenderer.removeListener(IPC_CHANNELS.waterfallCancel, handler) }
}

function onWindowState(listener: (state: WindowStateInfo) => void): () => void {
  const handler = (_event: Electron.IpcRendererEvent, state: WindowStateInfo): void => { listener(state) }
  ipcRenderer.on(IPC_CHANNELS.windowState, handler)
  return () => { ipcRenderer.removeListener(IPC_CHANNELS.windowState, handler) }
}

function onCloseRequest(listener: (request: CloseRequest) => void): () => void {
  const handler = (_event: Electron.IpcRendererEvent, request: CloseRequest): void => { listener(request) }
  ipcRenderer.on(IPC_CHANNELS.closeRequest, handler)
  return () => { ipcRenderer.removeListener(IPC_CHANNELS.closeRequest, handler) }
}

function onPrototypeSelection(listener: (info: PrototypeSelectionInfo) => void): () => void {
  const handler = (_event: Electron.IpcRendererEvent, info: PrototypeSelectionInfo): void => { listener(info) }
  ipcRenderer.on(IPC_CHANNELS.prototypeSelection, handler)
  return () => { ipcRenderer.removeListener(IPC_CHANNELS.prototypeSelection, handler) }
}

function onPrototypeStudioDockState(listener: (state: PrototypeStudioDockState) => void): () => void {
  const handler = (_event: Electron.IpcRendererEvent, state: PrototypeStudioDockState): void => { listener(state) }
  ipcRenderer.on(IPC_CHANNELS.prototypeStudioDockState, handler)
  return () => { ipcRenderer.removeListener(IPC_CHANNELS.prototypeStudioDockState, handler) }
}

function onPrototypeStudioPageChanged(listener: (info: PrototypeStudioPageInfo) => void): () => void {
  const handler = (_event: Electron.IpcRendererEvent, info: PrototypeStudioPageInfo): void => { listener(info) }
  ipcRenderer.on(IPC_CHANNELS.prototypeStudioPageChanged, handler)
  return () => { ipcRenderer.removeListener(IPC_CHANNELS.prototypeStudioPageChanged, handler) }
}

function onProjectRunnerState(listener: (snapshot: ProjectRunnerSnapshot) => void): () => void {
  const handler = (_event: Electron.IpcRendererEvent, snapshot: ProjectRunnerSnapshot): void => { listener(snapshot) }
  ipcRenderer.on(IPC_CHANNELS.projectRunnerState, handler)
  return () => { ipcRenderer.removeListener(IPC_CHANNELS.projectRunnerState, handler) }
}

function onFocusSession(listener: (sessionId: string) => void): () => void {
  const handler = (_event: Electron.IpcRendererEvent, sessionId: string): void => { listener(sessionId) }
  ipcRenderer.on(IPC_CHANNELS.focusSession, handler)
  return () => { ipcRenderer.removeListener(IPC_CHANNELS.focusSession, handler) }
}

function onPendingInteractions(
  listener: (items: readonly PendingInteractionSnapshot[]) => void,
): () => void {
  const handler = (_event: Electron.IpcRendererEvent, items: readonly PendingInteractionSnapshot[]): void => {
    listener(items)
  }
  ipcRenderer.on(IPC_CHANNELS.pendingSnapshot, handler)
  return () => { ipcRenderer.removeListener(IPC_CHANNELS.pendingSnapshot, handler) }
}

function onSessionsChanged(listener: () => void): () => void {
  const handler = (): void => { listener() }
  ipcRenderer.on(IPC_CHANNELS.sessionsChanged, handler)
  return () => { ipcRenderer.removeListener(IPC_CHANNELS.sessionsChanged, handler) }
}

function onMobilePreviewState(listener: (state: MobilePreviewState) => void): () => void {
  const handler = (_event: Electron.IpcRendererEvent, state: MobilePreviewState): void => { listener(state) }
  ipcRenderer.on(IPC_CHANNELS.mobilePreviewState, handler)
  return () => { ipcRenderer.removeListener(IPC_CHANNELS.mobilePreviewState, handler) }
}

/** 界面字号换算出的页面缩放下限；更小的值会让自绘标题栏命中区过窄。 */
const MIN_UI_SCALE = 0.8

/** 页面缩放上限；更大时 HeroUI 弹层容易超出窗口可视区。 */
const MAX_UI_SCALE = 1.5

const api: LcoderApi = {
  hostState: onHostState,
  hostStateNow: () => ipcRenderer.invoke(IPC_CHANNELS.hostStateNow) as Promise<HostState>,
  call: (namespace, method, args) =>
    ipcRenderer.invoke(IPC_CHANNELS.call, { namespace, method, args }) as Promise<RemoteResult>,
  openStream: (namespace, method, args) =>
    ipcRenderer.invoke(IPC_CHANNELS.streamOpen, { namespace, method, args }) as Promise<string>,
  cancelStream: streamId => ipcRenderer.invoke(IPC_CHANNELS.streamCancel, streamId) as Promise<void>,
  onStreamFrame,
  onEvent,
  onWaterfall,
  onWaterfallCancel,
  eventResult: (clientId, eventId, outcome: EventOutcome) =>
    ipcRenderer.invoke(IPC_CHANNELS.eventResult, { clientId, eventId, outcome }) as Promise<void>,
  window: action => ipcRenderer.invoke(IPC_CHANNELS.window, action) as Promise<void>,
  onCloseRequest,
  confirmClose: () => ipcRenderer.invoke(IPC_CHANNELS.confirmClose) as Promise<void>,
  windowState: onWindowState,
  windowStateNow: () => ipcRenderer.invoke(IPC_CHANNELS.windowStateNow) as Promise<WindowStateInfo>,
  appInfo: () => ipcRenderer.invoke(IPC_CHANNELS.appInfo) as Promise<{ readonly version: string; readonly hostUrl?: string }>,
  update: () => ipcRenderer.invoke(IPC_CHANNELS.update) as Promise<UpdateCheck>,
  setLocale: (locale: DesktopLocaleId) => ipcRenderer.invoke(IPC_CHANNELS.locale, locale) as Promise<void>,
  setUiScale: (factor) => {
    // 页面缩放替代 CSS zoom：弹层按真实视口定位；因子越界时先夹到安全范围。
    webFrame.setZoomFactor(Math.min(MAX_UI_SCALE, Math.max(MIN_UI_SCALE, factor)))
  },
  readPreferences: () => ipcRenderer.invoke(IPC_CHANNELS.preferencesRead) as Promise<DesktopPreferences>,
  writePreferences: (patch: Partial<DesktopPreferences>) =>
    ipcRenderer.invoke(IPC_CHANNELS.preferencesWrite, patch) as Promise<DesktopPreferences>,
  pickDirectory: async (defaultPath?: string) => {
    const answer = await ipcRenderer.invoke(IPC_CHANNELS.pickDirectory, defaultPath) as DirectoryPickResult
    if (!answer.ok) throw new Error(answer.message)
    return answer.path
  },
  pickAndScanResourceCodeDir: async (): Promise<ScannedResourceCodeDir | null> => {
    const answer = await ipcRenderer.invoke(IPC_CHANNELS.pickAndScanResourceCodeDir) as ResourceCodeDirPickResult
    if (!answer.ok) throw new Error(answer.message)
    return answer.value
  },
  openPrototypePreview: html => ipcRenderer.invoke(IPC_CHANNELS.prototypePreviewOpen, html) as Promise<void>,
  onPrototypeSelection,
  capturePrototypeStudioPreview: () =>
    ipcRenderer.invoke(IPC_CHANNELS.prototypeStudioCapturePreview) as Promise<PrototypeSelectionSnapshot | null>,
  runPrototypeStudioVisualAudit: (scopePaths?: readonly string[]) =>
    ipcRenderer.invoke(
      IPC_CHANNELS.prototypeStudioRunVisualAudit,
      scopePaths === undefined ? [] : [...scopePaths],
    ) as Promise<PrototypeVisualAuditResult | null>,
  markPrototypeStudioAuditPaths: (paths: readonly string[]) =>
    ipcRenderer.invoke(IPC_CHANNELS.prototypeStudioAuditMarks, [...paths]) as Promise<void>,
  openPrototypeStudio: request => ipcRenderer.invoke(IPC_CHANNELS.prototypeStudioOpen, request) as Promise<void>,
  setPrototypeStudioMode: mode => ipcRenderer.invoke(IPC_CHANNELS.prototypeStudioSetMode, mode) as Promise<void>,
  setPrototypeStudioInteraction: mode =>
    ipcRenderer.invoke(IPC_CHANNELS.prototypeStudioSetInteraction, mode) as Promise<void>,
  loadPrototypeStudioHtml: payload =>
    ipcRenderer.invoke(IPC_CHANNELS.prototypeStudioLoadHtml, payload) as Promise<void>,
  highlightPrototypeStudioPaths: paths =>
    ipcRenderer.invoke(IPC_CHANNELS.prototypeStudioHighlightPaths, paths) as Promise<void>,
  syncSelectedAnchors: (anchors: readonly PrototypeStudioSelectedAnchor[]) =>
    ipcRenderer.invoke(IPC_CHANNELS.prototypeStudioSyncAnchors, [...anchors]) as Promise<void>,
  setEditingPaths: (paths: readonly string[]) =>
    ipcRenderer.invoke(IPC_CHANNELS.prototypeStudioSetEditingPaths, [...paths]) as Promise<void>,
  setHoveredAnchor: (domPath: string | null) =>
    ipcRenderer.invoke(IPC_CHANNELS.prototypeStudioHoverAnchor, domPath) as Promise<void>,
  selectSimilarAnchors: (domPath: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.prototypeStudioSelectSimilar, domPath) as Promise<void>,
  focusAnchor: (domPath: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.prototypeStudioFocusAnchor, domPath) as Promise<void>,
  setPrototypeStudioFloatingBounds: bounds =>
    ipcRenderer.invoke(IPC_CHANNELS.prototypeStudioSetFloatingBounds, bounds) as Promise<PrototypeStudioFloatingRect | undefined>,
  // 拖拽调宽是高频单向通知：只认有限数字，非数字直接丢弃，不做往返等待。
  resizePrototypeStudioPanel: (deltaX: number) => {
    if (typeof deltaX !== 'number' || !Number.isFinite(deltaX)) return
    ipcRenderer.send(IPC_CHANNELS.prototypeStudioResizePanel, { deltaX })
  },
  onPrototypeStudioDockState,
  onPrototypeStudioPageChanged,
  controlPrototypeStudioDock: (action: PrototypeStudioDockAction) =>
    ipcRenderer.invoke(IPC_CHANNELS.prototypeStudioRestore, action) as Promise<void>,
  projectRunnerStart: (workspacePath, commandId) =>
    ipcRenderer.invoke(IPC_CHANNELS.projectRunnerStart, workspacePath, commandId) as Promise<ProjectRunnerSnapshot>,
  projectRunnerStop: workspacePath =>
    ipcRenderer.invoke(IPC_CHANNELS.projectRunnerStop, workspacePath) as Promise<ProjectRunnerSnapshot>,
  projectRunnerStatus: workspacePath =>
    ipcRenderer.invoke(IPC_CHANNELS.projectRunnerStatus, workspacePath) as Promise<ProjectRunnerSnapshot>,
  onProjectRunnerState,
  focusSessionInMainWindow: sessionId =>
    ipcRenderer.invoke(IPC_CHANNELS.focusSessionInMainWindow, sessionId) as Promise<void>,
  onFocusSession,
  openExternalUrl: url => ipcRenderer.invoke(IPC_CHANNELS.openExternalUrl, url) as Promise<void>,
  onPendingInteractions,
  getPendingInteractions: () =>
    ipcRenderer.invoke(IPC_CHANNELS.pendingNow) as Promise<readonly PendingInteractionSnapshot[]>,
  clearSessionPending: (sessionId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.pendingClearSession, sessionId) as Promise<void>,
  onSessionsChanged,
  startMobilePreview: request => ipcRenderer.invoke(IPC_CHANNELS.startMobilePreview, request) as Promise<MobilePreviewState>,
  updateMobilePreview: request => ipcRenderer.invoke(IPC_CHANNELS.updateMobilePreview, request) as Promise<void>,
  stopMobilePreview: () => ipcRenderer.invoke(IPC_CHANNELS.stopMobilePreview) as Promise<void>,
  getMobilePreviewState: () => ipcRenderer.invoke(IPC_CHANNELS.mobilePreviewStateNow) as Promise<MobilePreviewState>,
  onMobilePreviewState,
}

contextBridge.exposeInMainWorld('lcoder', api)
