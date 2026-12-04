/**
 * 独立原型预览窗口的极简 preload：向页面只暴露 `reportSelection`，不暴露
 * Node、cookie、文件系统、业务 IPC 或 window.lcoder。检查器挂在本 preload
 * 的隔离世界里，页面脚本拿不到它的函数引用，也读不到宿主能力。
 *
 * 原型默认完全可交互：普通点击、提交与悬停都不触发检查器，也不改变页面行为。
 * 按住 Alt 点击，或打开悬浮提示条上的「选择模式」开关后点击，才选中元素并
 * 上报；只有这类选择动作才拦截点击与随后的提交，原型自身的交互照常发生。
 */
import { contextBridge, ipcRenderer } from 'electron'
import { IPC_CHANNELS } from './contract.ts'
import type { PrototypeSelectionInfo, PrototypeSelectionRect, PrototypeVisualAuditIssue, PrototypeVisualAuditResult } from './contract.ts'
import {
  clearVisualAuditRuntimeErrors,
  prototypeDomPathOf,
  recordVisualAuditRuntimeError,
  runPrototypeVisualAudit,
} from './prototype-visual-audit.ts'

const MAX_HTML_CHARS = 8000
const MAX_CSS_CHARS = 4000
const MAX_LABEL_CHARS = 80
const LABEL_TEXT_CHARS = 24
/** 内层文字兜底只取首段前 18 字，够认元素又不把整段说明塞进胶囊。 */
const LABEL_FALLBACK_CHARS = 18
/** 元素自身没有直接文本时，先从这些标题/强调子节点里取可读名。 */
const LABEL_CHILD_SELECTOR = 'h1,h2,h3,h4,h5,h6,button,label,strong,th,td,span'
const HIGHLIGHT_OUTLINE = '2px solid #4f8cff'
const CHANGED_OUTLINE = '2px dashed rgba(245, 158, 11, .95)'
const HINT_TEXT = '按住 Alt 点击元素选中并交给 AI 修改 · 或直接点击操作原型'
/** 画布常驻选中态的序号上限：与一键「选中同类」的批量上限保持一致。 */
const MAX_SIMILAR = 20
/** 选中元素的序号、底色与浮标样式；挂到 documentElement 上，缩放后仍可读。 */
const SELECTED_STYLE_CSS = [
  '[data-lcoder-selected-index]{outline:2.5px solid #2563eb !important;outline-offset:0 !important;background-color:rgba(37,99,235,.14) !important;}',
  // 只给静态定位的选中元素补相对定位，浮标才有锚点；原本已定位的元素保持原样。
  '[data-lcoder-selected-relative]{position:relative !important;}',
  '[data-lcoder-canvas-flash]{box-shadow:0 0 0 5px rgba(37,99,235,.28) !important;transition:box-shadow .12s ease;}',
  '[data-lcoder-selected-badge]{position:absolute;top:-18px;left:-8px;z-index:20;box-sizing:border-box;min-width:44px;height:40px;padding:0 12px;border-radius:999px;background:#2563eb;color:#fff;font:700 24px/1 system-ui,sans-serif;display:inline-flex;align-items:center;justify-content:center;box-shadow:0 2px 6px rgba(37,99,235,.45);pointer-events:none;user-select:none;white-space:nowrap;}',
].join('\n')

/** 锚点定位高亮时长；与样式里的动画时长保持一致。 */
const FOCUS_FLASH_MS = 1200

/** 定位高亮样式：蓝色外扩光环，只作视觉提示，不改元素布局。 */
const FOCUS_STYLE_CSS = [
  '[data-lcoder-focus-flash]{outline:2px solid #2563eb !important;outline-offset:2px !important;animation:lcoder-focus-flash 1.2s ease-out !important;}',
  '@keyframes lcoder-focus-flash{0%{box-shadow:0 0 0 0 rgba(37,99,235,.55);}70%{box-shadow:0 0 0 14px rgba(37,99,235,0);}100%{box-shadow:0 0 0 0 rgba(37,99,235,0);}}',
].join('\n')

/** 准星光标只挂在根节点属性上；提示条整体恢复 auto，其中按钮保持 pointer。 */
const PICKER_CURSOR_STYLE = [
  'html[data-lcoder-picker-active="true"],',
  'html[data-lcoder-picker-active="true"] * { cursor: crosshair !important; }',
  '[data-testid="prototype-preview-hint"],',
  '[data-testid="prototype-preview-hint"] * { cursor: auto !important; }',
  '[data-testid="prototype-preview-hint"] button { cursor: pointer !important; }',
].join('\n')

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 页面唯一可见的上报口；把元素信息单向交给主进程，不回读任何宿主数据。 */
const api = {
  reportSelection: (info: PrototypeSelectionInfo): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.prototypeSelectionReport, info) as Promise<void>,
}
contextBridge.exposeInMainWorld('lcoderPrototypePreview', api)

/**
 * 视觉体检入口：只返回只读结果，不暴露删除/写入 DOM 的能力。
 * 页面与工作台都拿不到宿主的其它接口。
 */
const auditApi = {
  run: (scopePaths?: unknown): PrototypeVisualAuditResult => runAudit(scopePaths),
}
contextBridge.exposeInMainWorld('lcoderAudit', auditApi)

/** 收紧页面传入的体检范围；非数组按整页处理。 */
function runAudit(scopePaths: unknown): PrototypeVisualAuditResult {
  const paths: string[] = []
  if (Array.isArray(scopePaths)) {
    for (const path of scopePaths) {
      if (typeof path !== 'string') continue
      paths.push(path.slice(0, 2000))
    }
  }
  const result = runPrototypeVisualAudit(paths)
  lastAuditIssues = result.issues
  return result
}

// 工作台下行控制只进隔离世界，不进 contextBridge：原型页面拿不到这些能力。
ipcRenderer.on(IPC_CHANNELS.prototypeStudioInspectControl, (_event, payload: unknown) => {
  if (!isRecord(payload)) return
  if (typeof payload.focusDomPath === 'string' && payload.focusDomPath.trim() !== '') {
    focusDomPath(payload.focusDomPath.slice(0, 2000))
    return
  }
  if (typeof payload.compareBadge === 'string') {
    const edge = payload.resizeEdge === 'left' || payload.resizeEdge === 'right' ? payload.resizeEdge : undefined
    applyCompareOverlay(payload.compareBadge, edge)
    return
  }
  const interaction = payload.interactionMode
  if (interaction === 'select' || interaction === 'interact') {
    hideHintForStudio()
    setSelectionMode(interaction === 'select')
    return
  }
  let appliedAnchorControl = false
  if (Array.isArray(payload.selectedAnchors)) {
    applySelectedAnchors(payload.selectedAnchors)
    appliedAnchorControl = true
  }
  if (Object.hasOwn(payload, 'hoveredDomPath')) {
    const path = typeof payload.hoveredDomPath === 'string' ? payload.hoveredDomPath : null
    applyHoveredAnchor(path)
    appliedAnchorControl = true
  }
  if (typeof payload.selectSimilarDomPath === 'string' && payload.selectSimilarDomPath !== '') {
    selectSimilarByPath(payload.selectSimilarDomPath)
    appliedAnchorControl = true
  }
  if (appliedAnchorControl || !Array.isArray(payload.highlightDomPaths)) return
  const paths: string[] = []
  for (const path of payload.highlightDomPaths) {
    if (typeof path !== 'string') return
    paths.push(path.slice(0, 2000))
  }
  applyHighlightPaths(paths)
})

// 体检红框下行：只接受字符串数组，空数组清除全部标注。
ipcRenderer.on(IPC_CHANNELS.prototypeStudioAuditMarks, (_event, payload: unknown) => {
  if (!Array.isArray(payload)) return
  const paths: string[] = []
  for (const path of payload) {
    if (typeof path !== 'string') continue
    paths.push(path.slice(0, 2000))
  }
  applyAuditMarks(paths)
})

/** 去掉脚本与事件属性再截断：上报给模型的只有元素标记与样式，不带可执行内容。 */
function safeName(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]/g, '')
}

function safeHtml(html: string): string {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .slice(0, MAX_HTML_CHARS)
}

const CSS_PROPERTIES = [
  'display', 'position', 'color', 'background-color', 'font-size', 'font-family',
  'font-weight', 'border-radius', 'padding', 'margin', 'width', 'height',
  'box-shadow', 'text-align', 'border', 'opacity', 'overflow', 'z-index',
  'transform', 'gap', 'flex-direction', 'justify-content', 'align-items',
] as const

/** 抽取关键计算样式，作为元素级修改的视觉上下文。 */
function cssOf(element: Element): string {
  const style = window.getComputedStyle(element)
  const lines: string[] = []
  for (const property of CSS_PROPERTIES) {
    const value = style.getPropertyValue(property).trim()
    if (value !== '') lines.push(`${property}: ${value}`)
  }
  return lines.join('; ').slice(0, MAX_CSS_CHARS)
}

/** 去掉宿主 chrome 节点后的可见文本：常驻 #N 浮标不能污染元素名。 */
function textWithoutChrome(element: Element): string {
  const chunks: string[] = []
  for (const node of element.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) {
      chunks.push(node.textContent ?? '')
      continue
    }
    if (!(node instanceof Element)) continue
    if (node.hasAttribute('data-lcoder-canvas-chrome')) continue
    chunks.push(textWithoutChrome(node))
  }
  return chunks.join(' ')
}

/** 元素的可读短名：优先 aria-label/placeholder/alt，其次直接可见文本与内层标题，最后退回标签/id/类标识。 */
function labelOf(element: Element): string {
  const attributes = ['aria-label', 'placeholder', 'alt'] as const
  for (const name of attributes) {
    const value = (element.getAttribute(name) ?? '').trim().replace(/\s+/g, ' ')
    if (value !== '') return value.slice(0, MAX_LABEL_CHARS)
  }
  const textNode = Array.from(element.childNodes).find(
    node => node.nodeType === Node.TEXT_NODE && (node.textContent ?? '').trim() !== '',
  )
  if (textNode !== undefined) {
    const text = (textNode.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, LABEL_TEXT_CHARS)
    if (text !== '') return text
  }
  // 卡片容器常把文案放在内层标题里，自身只有空白文本；取首个标题/强调子节点的首段。
  const nested = Array.from(element.querySelectorAll(LABEL_CHILD_SELECTOR))
    .find(node => node.closest('[data-lcoder-canvas-chrome]') === null)
  if (nested !== undefined) {
    const text = firstSegmentOf(textWithoutChrome(nested), LABEL_TEXT_CHARS)
    if (text !== '') return text
  }
  const own = firstSegmentOf(textWithoutChrome(element), LABEL_FALLBACK_CHARS)
  if (own !== '') return own
  const tag = element.tagName.toLowerCase()
  const id = safeName(element.getAttribute('id') ?? '')
  const firstClass = safeName((element.getAttribute('class') ?? '').trim().split(/\s+/)[0] ?? '')
  return `${tag}${id === '' ? '' : `#${id}`}${firstClass === '' ? '' : `.${firstClass}`}`.slice(0, MAX_LABEL_CHARS)
}

/** 按换行与空白切出首段非空可见文本，再截到给定字数。 */
function firstSegmentOf(text: string, chars: number): string {
  for (const segment of text.split(/\s+/)) {
    const value = segment.trim()
    if (value !== '') return value.slice(0, chars)
  }
  return ''
}

/** 点选截图向四周外扩的像素：留一点上下文，但不把整屏带进去。 */
const SNAPSHOT_PADDING = 24
/** 小于这个尺寸的选中区域不值得截图，直接报纯文本锚点。 */
const MIN_SNAPSHOT_SIZE = 8

/**
 * 把元素矩形外扩一圈并裁剪到视口内；过小或数据异常时返回 undefined。
 * @param element - 被选中的元素。
 * @returns 整数矩形；不建议截图时为空。
 */
function selectionRectOf(element: Element): PrototypeSelectionRect | undefined {
  if (typeof element.getBoundingClientRect !== 'function') return undefined
  const box = element.getBoundingClientRect()
  const left = Math.max(0, Math.floor(box.left - SNAPSHOT_PADDING))
  const top = Math.max(0, Math.floor(box.top - SNAPSHOT_PADDING))
  const right = Math.min(window.innerWidth, Math.ceil(box.right + SNAPSHOT_PADDING))
  const bottom = Math.min(window.innerHeight, Math.ceil(box.bottom + SNAPSHOT_PADDING))
  const width = right - left
  const height = bottom - top
  if (!Number.isFinite(width) || !Number.isFinite(height)) return undefined
  if (width < MIN_SNAPSHOT_SIZE || height < MIN_SNAPSHOT_SIZE) return undefined
  return { x: left, y: top, width, height }
}

/** 剥离检查器临时挂上的选中属性、浮标与 chrome 节点，保证上报 HTML 不带 #N 标号。 */
function reportedHtmlOf(element: Element): string {
  const clone = element.cloneNode(true)
  if (!(clone instanceof Element)) return safeHtml(element.outerHTML)
  clone.removeAttribute('data-lcoder-selected-index')
  clone.removeAttribute('data-lcoder-selected-relative')
  clone.removeAttribute('data-lcoder-focus-flash')
  for (const node of clone.querySelectorAll('[data-lcoder-selected-index]')) {
    node.removeAttribute('data-lcoder-selected-index')
  }
  for (const node of clone.querySelectorAll('[data-lcoder-selected-relative]')) {
    node.removeAttribute('data-lcoder-selected-relative')
  }
  for (const node of clone.querySelectorAll('[data-lcoder-focus-flash]')) {
    node.removeAttribute('data-lcoder-focus-flash')
  }
  for (const node of clone.querySelectorAll('[data-lcoder-selected-badge],[data-lcoder-canvas-chrome]')) {
    node.remove()
  }
  return safeHtml(clone.outerHTML)
}

/** 组装一条元素级上报；rect 由调用方决定是否附带，批量同类只让首个带截图。 */
function selectionInfoOf(
  element: Element,
  includeRect: boolean,
  similarCount: number,
): PrototypeSelectionInfo {
  const rect = includeRect ? selectionRectOf(element) : undefined
  return {
    domPath: prototypeDomPathOf(element),
    html: reportedHtmlOf(element),
    css: cssOf(element),
    label: labelOf(element),
    ...(rect === undefined ? {} : { rect }),
    ...(similarCount >= 2 ? { similarCount } : {}),
  }
}

/** 把一次上报交给主进程；失败只丢这次点选，不把未处理拒绝抛回原型页面。 */
function sendSelection(info: PrototypeSelectionInfo): Promise<void> {
  return api.reportSelection(info).catch((error: unknown) => {
    void error
  })
}

/** 单元素点选：先撤掉临时描边再采样，截图回来后才恢复高亮。 */
function report(element: Element): void {
  const similar = findSimilarElements(element)
  // 蓝色选中描边会一起进截图与上报 HTML：先撤掉再读 outerHTML，主进程截完再恢复。
  const target = element instanceof HTMLElement ? element : undefined
  clearHighlight()
  if (target !== undefined && target.getAttribute('style') === '') target.removeAttribute('style')
  const info = selectionInfoOf(element, true, similar.length)
  void sendSelection(info).finally(() => {
    if (target !== undefined) setHighlight(target)
  })
}

/** 一键同类：首个带矩形截图，其余只报文本锚点，全部落定后再恢复悬停高亮。 */
function reportSimilar(elements: readonly Element[]): void {
  const first = elements[0]
  if (first === undefined) return
  const target = first instanceof HTMLElement ? first : undefined
  clearHighlight()
  if (target !== undefined && target.getAttribute('style') === '') target.removeAttribute('style')
  // 串行上报保证目标第一个到达协作界面，批量锚点的编号与画布标号一致。
  let pending = Promise.resolve()
  for (const element of elements) {
    const info = selectionInfoOf(element, element === first, elements.length)
    pending = pending.then(() => sendSelection(info))
  }
  void pending.finally(() => {
    if (target !== undefined) setHighlight(target)
  })
}

let highlighted: HTMLElement | undefined
let previousOutline = ''
let previousPriority = ''
let altHeld = false
let selectionMode = false
let pickerCursorStyle: HTMLStyleElement | undefined
let suppressSubmit = false
let hintBar: HTMLElement | undefined
/** 提示条顶部说明行；工作台画布有自己的交互条，这一行要收起。 */
let hintTopRow: HTMLElement | undefined
let selectModeToggle: HTMLButtonElement | undefined
let errorBanner: HTMLElement | undefined
let errorText: HTMLElement | undefined
let errorCount = 0
/** 当前是否露出一条运行时报错；有错误时提示条整体不能收起。 */
let errorVisible = false
let lastErrorPaintAt = 0
const ERROR_THROTTLE_MS = 200
let compareBadgeEl: HTMLElement | undefined
let resizeHandleEl: HTMLElement | undefined
let resizeGripEl: HTMLElement | undefined
let draggingResize = false
let lastResizeScreenX = 0
let pendingDeltaX = 0
let resizeRafId: number | null = null

const GRIP_IDLE_BG = 'rgba(148,163,184,.58)'
const GRIP_ACTIVE_BG = 'rgba(79,140,255,.9)'
const HANDLE_BORDER_IDLE = 'rgba(148,163,184,.28)'
const HANDLE_BORDER_ACTIVE = 'rgba(79,140,255,.65)'

function flushCompareResize(): void {
  if (resizeRafId !== null) {
    window.cancelAnimationFrame(resizeRafId)
    resizeRafId = null
  }
  if (pendingDeltaX === 0) return
  const deltaX = pendingDeltaX
  pendingDeltaX = 0
  ipcRenderer.send(IPC_CHANNELS.prototypeStudioCompareResize, { deltaX })
}

function resetCompareResizeState(): void {
  if (resizeRafId !== null) {
    window.cancelAnimationFrame(resizeRafId)
    resizeRafId = null
  }
  pendingDeltaX = 0
  draggingResize = false
  resizeHandleEl?.remove()
  resizeHandleEl = undefined
  resizeGripEl = undefined
}

function paintHandleActive(active: boolean): void {
  if (resizeGripEl !== undefined) {
    resizeGripEl.style.background = active ? GRIP_ACTIVE_BG : GRIP_IDLE_BG
  }
  if (resizeHandleEl !== undefined) {
    const edge = resizeHandleEl.getAttribute('data-edge')
    const borderColor = active ? HANDLE_BORDER_ACTIVE : HANDLE_BORDER_IDLE
    resizeHandleEl.style.borderLeft = edge === 'left' ? `1px solid ${borderColor}` : 'none'
    resizeHandleEl.style.borderRight = edge === 'right' ? `1px solid ${borderColor}` : 'none'
  }
}

/** 渲染或移除并排对比的版本角标与中缝拖拽抓手；挂在 documentElement 上防止被 body 重写清掉。 */
function applyCompareOverlay(badgeText: string, resizeEdge?: 'left' | 'right'): void {
  if (badgeText === '') {
    compareBadgeEl?.remove()
    compareBadgeEl = undefined
    resetCompareResizeState()
    return
  }
  if (compareBadgeEl === undefined) {
    const badge = document.createElement('div')
    badge.setAttribute('data-testid', 'prototype-compare-badge')
    badge.style.cssText = 'position:fixed;top:10px;left:10px;z-index:2147483646;pointer-events:none;padding:3px 10px;border-radius:999px;background:rgba(15,23,42,.68);color:#f8fafc;font:600 11px/1.4 system-ui,sans-serif;user-select:none'
    document.documentElement.append(badge)
    compareBadgeEl = badge
  }
  compareBadgeEl.textContent = badgeText
  if (resizeEdge === undefined) {
    resetCompareResizeState()
    return
  }
  if (resizeHandleEl === undefined) {
    const handle = document.createElement('div')
    handle.setAttribute('data-testid', 'prototype-compare-resize-handle')
    handle.title = '左右拖动调整对比宽度'
    handle.style.cssText = 'position:fixed;top:0;bottom:0;width:10px;z-index:2147483646;cursor:col-resize;background:transparent;touch-action:none;display:flex;align-items:center;justify-content:center;box-sizing:border-box'
    const grip = document.createElement('div')
    grip.setAttribute('data-testid', 'prototype-compare-resize-grip')
    grip.style.cssText = `width:4px;height:44px;border-radius:999px;background:${GRIP_IDLE_BG};pointer-events:none;transition:background .15s ease`
    handle.append(grip)
    resizeGripEl = grip

    handle.addEventListener('pointerenter', () => { paintHandleActive(true) })
    handle.addEventListener('pointerleave', () => { if (!draggingResize) paintHandleActive(false) })
    handle.addEventListener('pointerdown', (event: PointerEvent) => {
      if (event.button !== 0) return
      draggingResize = true
      lastResizeScreenX = event.screenX
      pendingDeltaX = 0
      paintHandleActive(true)
      event.preventDefault()
      event.stopPropagation()
      const capture: unknown = Reflect.get(handle, 'setPointerCapture')
      if (typeof capture === 'function') handle.setPointerCapture(event.pointerId)
    })
    handle.addEventListener('pointermove', (event: PointerEvent) => {
      if (!draggingResize) return
      const step = event.screenX - lastResizeScreenX
      if (step === 0) return
      lastResizeScreenX = event.screenX
      pendingDeltaX += step
      if (typeof window.requestAnimationFrame !== 'function') {
        flushCompareResize()
        return
      }
      if (resizeRafId !== null) return
      resizeRafId = window.requestAnimationFrame(() => {
        resizeRafId = null
        flushCompareResize()
      })
    })
    const stopResize = (event: PointerEvent): void => {
      if (!draggingResize) return
      draggingResize = false
      flushCompareResize()
      paintHandleActive(false)
      const release: unknown = Reflect.get(handle, 'releasePointerCapture')
      if (typeof release === 'function') handle.releasePointerCapture(event.pointerId)
    }
    handle.addEventListener('pointerup', stopResize)
    handle.addEventListener('pointercancel', stopResize)
    document.documentElement.append(handle)
    resizeHandleEl = handle
  }
  resizeHandleEl.setAttribute('data-edge', resizeEdge)
  if (resizeEdge === 'left') {
    resizeHandleEl.style.left = '0px'
    resizeHandleEl.style.right = 'auto'
  } else {
    resizeHandleEl.style.right = '0px'
    resizeHandleEl.style.left = 'auto'
  }
  paintHandleActive(draggingResize)
}

function clearHighlight(): void {
  if (highlighted === undefined) return
  if (previousOutline === '') highlighted.style.removeProperty('outline')
  else highlighted.style.setProperty('outline', previousOutline, previousPriority)
  highlighted = undefined
}

function setHighlight(target: HTMLElement): void {
  if (target === highlighted) return
  clearHighlight()
  highlighted = target
  previousOutline = target.style.getPropertyValue('outline')
  previousPriority = target.style.getPropertyPriority('outline')
  target.style.setProperty('outline', HIGHLIGHT_OUTLINE, 'important')
}

interface ChangedMark {
  readonly element: HTMLElement
  readonly hadAttribute: boolean
  readonly outline: string
  readonly priority: string
}
let changedMarks: ChangedMark[] = []

/** 清掉工作台高亮标记，恢复元素原有的属性与 outline。 */
function clearChangedMarks(): void {
  for (const mark of changedMarks) {
    if (!mark.hadAttribute) mark.element.removeAttribute('data-lcoder-changed')
    if (mark.outline === '') mark.element.style.removeProperty('outline')
    else mark.element.style.setProperty('outline', mark.outline, mark.priority)
  }
  changedMarks = []
}

/** 给单个匹配元素加修改标识；先存原样以便还原。 */
function markChanged(element: HTMLElement): void {
  if (changedMarks.some(mark => mark.element === element)) return
  changedMarks.push({
    element,
    hadAttribute: element.hasAttribute('data-lcoder-changed'),
    outline: element.style.getPropertyValue('outline'),
    priority: element.style.getPropertyPriority('outline'),
  })
  element.setAttribute('data-lcoder-changed', 'true')
  element.style.setProperty('outline', CHANGED_OUTLINE, 'important')
}

/** 按 DOM 路径集合标记待修改元素；空集合只清旧标记。 */
function applyHighlightPaths(paths: readonly string[]): void {
  clearChangedMarks()
  if (paths.length === 0) return
  const wanted = new Set(paths)
  for (const element of document.querySelectorAll('*')) {
    if (!(element instanceof HTMLElement)) continue
    if (wanted.has(prototypeDomPathOf(element))) markChanged(element)
  }
}

/** 找到路径对应的第一个元素；路径口径与上报一致。 */
function elementByDomPath(domPath: string): Element | undefined {
  for (const element of document.querySelectorAll('*')) {
    if (prototypeDomPathOf(element) === domPath) return element
  }
  return undefined
}

/** 模板页 section 的 DOM 路径前缀；用它从锚点路径反查目标页。 */
const PAGE_SECTION_PATTERN = /section\[data-tpl-page-id="([^"]+)"\]/

/**
 * 从上报的 DOM 路径里取模板页 id；普通原型没有该前缀时返回空串。
 * @param domPath - 锚点路径。
 * @returns 模板页 id 或空串。
 */
function pageIdOfDomPath(domPath: string): string {
  return PAGE_SECTION_PATTERN.exec(domPath)?.[1] ?? ''
}

let focusStyleEl: HTMLStyleElement | undefined
let focusFlashEl: HTMLElement | undefined
let focusFlashTimer: number | undefined

/** 注入定位高亮样式；挂 documentElement，原型重写 body 也不丢。 */
function ensureFocusStyle(): void {
  if (focusStyleEl !== undefined) return
  const style = document.createElement('style')
  style.setAttribute('data-lcoder-focus-style', '')
  style.textContent = FOCUS_STYLE_CSS
  document.documentElement.append(style)
  focusStyleEl = style
}

/** 给目标加一次蓝色外扩光环；超时自动移除，重复定位会续期。 */
function flashFocus(element: Element): void {
  if (!(element instanceof HTMLElement)) return
  ensureFocusStyle()
  if (focusFlashEl !== undefined && focusFlashEl !== element) {
    focusFlashEl.removeAttribute('data-lcoder-focus-flash')
  }
  if (focusFlashTimer !== undefined) window.clearTimeout(focusFlashTimer)
  element.setAttribute('data-lcoder-focus-flash', 'true')
  focusFlashEl = element
  focusFlashTimer = window.setTimeout(() => {
    element.removeAttribute('data-lcoder-focus-flash')
    if (focusFlashEl === element) focusFlashEl = undefined
    focusFlashTimer = undefined
  }, FOCUS_FLASH_MS)
}

/**
 * 定位锚点：画布模式把目标矩形交给无限画布居中；单页模式先切页，下一帧再滚到视口中心。
 * @param domPath - 上报过的锚点 DOM 路径。
 */
function focusDomPath(domPath: string): void {
  const target = elementByDomPath(domPath)
  if (target === undefined) return
  const pageId = pageIdOfDomPath(domPath)
  if (document.body.getAttribute('data-canvas-layout') === 'canvas') {
    const box = target.getBoundingClientRect()
    window.postMessage({
      type: 'lcoder-focus-element',
      pageId,
      rect: { x: box.left, y: box.top, width: box.width, height: box.height },
    }, '*')
    flashFocus(target)
    return
  }
  const activePageId = (document.body.getAttribute('data-active-page') ?? '').trim()
  const locate = (): void => {
    const current = elementByDomPath(domPath)
    if (current === undefined) return
    if (typeof current.scrollIntoView === 'function') {
      current.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' })
    }
    flashFocus(current)
  }
  if (pageId !== '' && pageId !== activePageId) {
    // 切页脚本在页面主世界监听消息；下一帧元素才可见，再滚动定位。
    window.postMessage({ type: 'lcoder-switch-page', pageId }, '*')
    if (typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => { window.requestAnimationFrame(locate) })
    } else {
      window.setTimeout(locate, 0)
    }
    return
  }
  locate()
}

/** 元素所属模板页 section；不在多页画布里时为空。 */
function templateSectionOf(element: Element): Element | null {
  let current: Element | null = element
  while (current !== null) {
    if (current.tagName.toLowerCase() === 'section' && current.hasAttribute('data-tpl-page-id')) return current
    current = current.parentElement
  }
  return null
}

/** section 内的短路径（与上报路径同口径）；section 自身为空串。 */
function sectionInnerPath(element: Element, section: Element): string {
  const pageId = (section.getAttribute('data-tpl-page-id') ?? '').trim()
  const prefix = `section[data-tpl-page-id="${pageId}"]`
  const full = prototypeDomPathOf(element)
  if (full === prefix) return ''
  return full.startsWith(`${prefix} > `) ? full.slice(prefix.length + 3) : full
}

/** 元素的首个类名；没有 class 时为空串。 */
function firstClassOf(element: Element): string {
  return (element.getAttribute('class') ?? '').trim().split(/\s+/)[0] ?? ''
}

/**
 * 找画布里的同类元素：同页内路径，或同标签 + 同首类名 + 同可读名。
 * 目标永远排第一；最多 20 个，避免一键选中把几百个节点塞给模型。
 * @param target - 用户点选的元素。
 * @returns 含目标自身的同类元素。
 */
function findSimilarElements(target: Element): Element[] {
  const targetSection = templateSectionOf(target)
  if (targetSection === null) return [target]
  const targetPath = sectionInnerPath(target, targetSection)
  const targetClass = firstClassOf(target)
  const targetLabel = labelOf(target)
  const matches: Element[] = []
  const seen = new Set<Element>()

  const accept = (candidate: Element): void => {
    if (candidate === target || seen.has(candidate)) return
    const samePath = targetPath !== '' && sectionInnerPath(candidate, templateSectionOf(candidate) ?? targetSection) === targetPath
    const sameShape = candidate.tagName === target.tagName
      && firstClassOf(candidate) === targetClass
      && labelOf(candidate) === targetLabel
    if (!samePath && !sameShape) return
    seen.add(candidate)
    matches.push(candidate)
  }

  for (const section of document.querySelectorAll('section[data-tpl-page-id]')) {
    accept(section)
    for (const element of section.querySelectorAll('*')) {
      if (element.hasAttribute('data-lcoder-canvas-chrome')) continue
      if (element.closest('[data-lcoder-canvas-chrome]') !== null) continue
      accept(element)
    }
  }
  return [target, ...matches].slice(0, MAX_SIMILAR)
}

/** 从画布一侧发起一键同类：找到同类后批量上抛。 */
function selectSimilarByPath(domPath: string): void {
  const target = elementByDomPath(domPath)
  if (target === undefined) return
  const similar = findSimilarElements(target)
  if (similar.length > 1) reportSimilar(similar)
  else report(target)
}

let selectionStyleEl: HTMLStyleElement | undefined

/** 注入常驻选中态样式；挂 documentElement，原型重写 body 也不丢。 */
function ensureSelectionStyle(): void {
  if (selectionStyleEl !== undefined) return
  const style = document.createElement('style')
  style.setAttribute('data-lcoder-canvas-selection', '')
  style.textContent = SELECTED_STYLE_CSS
  document.documentElement.append(style)
  selectionStyleEl = style
}

/** 清掉画布上旧的选中序号、相对定位与浮标。 */
function clearSelectedAnchors(): void {
  for (const element of document.querySelectorAll('[data-lcoder-selected-index]')) {
    element.removeAttribute('data-lcoder-selected-index')
  }
  for (const element of document.querySelectorAll('[data-lcoder-selected-relative]')) {
    element.removeAttribute('data-lcoder-selected-relative')
  }
  for (const badge of document.querySelectorAll('[data-lcoder-selected-badge]')) badge.remove()
}

/** 不能渲染子节点的标签：浮标改挂父节点，否则 input/img 上的 #N 不可见。 */
const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr',
])

/**
 * 按已选锚点重绘常驻选中态：外框 + 浅蓝底 + 左上 #N 浮标。
 * 浮标带 chrome 标记，上报前会被剥离，模型上下文里不会出现 #1 这类标号。
 * @param anchors - 下调的锚点编号；空数组只清旧标号。
 */
function applySelectedAnchors(anchors: readonly { readonly domPath: string; readonly index: number }[]): void {
  ensureSelectionStyle()
  clearSelectedAnchors()
  for (const anchor of anchors) {
    if (typeof anchor.domPath !== 'string' || !Number.isInteger(anchor.index)) continue
    const element = elementByDomPath(anchor.domPath)
    if (element === undefined) continue
    element.setAttribute('data-lcoder-selected-index', String(anchor.index))
    const mount = VOID_TAGS.has(element.tagName.toLowerCase()) ? element.parentElement : element
    if (mount === null) continue
    if (getComputedStyle(mount).position === 'static') mount.setAttribute('data-lcoder-selected-relative', 'true')
    const badge = document.createElement('span')
    badge.setAttribute('data-lcoder-selected-badge', 'true')
    badge.setAttribute('data-lcoder-canvas-chrome', 'true')
    badge.setAttribute('aria-hidden', 'true')
    badge.textContent = `#${String(anchor.index)}`
    mount.append(badge)
  }
}

let flashedAnchorEl: HTMLElement | undefined

/** 胶囊悬停时闪烁对应元素；null 清除。 */
function applyHoveredAnchor(domPath: string | null): void {
  if (flashedAnchorEl !== undefined) {
    flashedAnchorEl.removeAttribute('data-lcoder-canvas-flash')
    flashedAnchorEl = undefined
  }
  if (domPath === null || domPath === '') return
  const element = elementByDomPath(domPath)
  if (!(element instanceof HTMLElement)) return
  element.setAttribute('data-lcoder-canvas-flash', 'true')
  flashedAnchorEl = element
}

/** 最近一次视觉体检的问题；标注红框按它取矩形。 */
let lastAuditIssues: readonly PrototypeVisualAuditIssue[] = []
let auditMarkEls: HTMLElement[] = []

/** 清掉全部体检红框。 */
function clearAuditMarks(): void {
  for (const element of auditMarkEls) element.remove()
  auditMarkEls = []
}

/**
 * 给体检问题区域画红色虚线框；只挂视觉层，不拦截点击。
 * @param paths - 要标注的 DOM 路径；空数组清除。
 */
function applyAuditMarks(paths: readonly string[]): void {
  clearAuditMarks()
  if (paths.length === 0) return
  const wanted = new Set(paths)
  for (const issue of lastAuditIssues) {
    if (!wanted.has(issue.domPath) || issue.rect === undefined) continue
    const mark = document.createElement('div')
    mark.setAttribute('data-testid', 'lcoder-audit-mark')
    mark.setAttribute('data-lcoder-audit-mark', 'true')
    mark.setAttribute('data-dom-path', issue.domPath)
    mark.title = issue.message
    mark.style.cssText = [
      'position:fixed',
      `left:${String(issue.rect.x)}px`,
      `top:${String(issue.rect.y)}px`,
      `width:${String(issue.rect.width)}px`,
      `height:${String(issue.rect.height)}px`,
      'border:2px dashed #ef4444',
      'border-radius:8px',
      'background:rgba(239,68,68,.08)',
      'pointer-events:none',
      'z-index:2147483000',
      'box-sizing:border-box',
    ].join(';')
    document.documentElement.append(mark)
    auditMarkEls.push(mark)
  }
}

function onOver(event: MouseEvent): void {
  const target = event.target
  if (!(target instanceof HTMLElement) || target === highlighted) return
  if (!altHeld && !selectionMode) return
  setHighlight(target)
}

function onOut(event: MouseEvent): void {
  const next = event.relatedTarget
  if (highlighted !== undefined && next instanceof Node && highlighted.contains(next)) return
  clearHighlight()
}

/** Alt 键或持久选择模式下点击算一次选中；普通点击放行给原型。 */
function isSelectionClick(event: MouseEvent): boolean {
  return event.altKey || altHeld || selectionMode
}

/**
 * 选择态准星光标：Alt 按住或选择模式开启时注入样式并点亮根属性，退出后只撤属性。
 * 样式元素挂在 documentElement 上，原型重写 body 也不会丢。
 */
function syncPickerCursor(): void {
  const root = document.documentElement
  if (!altHeld && !selectionMode) {
    root.removeAttribute('data-lcoder-picker-active')
    return
  }
  if (pickerCursorStyle === undefined) {
    const style = document.createElement('style')
    style.setAttribute('data-lcoder-picker-cursor', '')
    style.textContent = PICKER_CURSOR_STYLE
    root.append(style)
    pickerCursorStyle = style
  }
  root.setAttribute('data-lcoder-picker-active', 'true')
}

function onKeyDown(event: KeyboardEvent): void {
  if (event.key !== 'Alt') return
  altHeld = true
  syncPickerCursor()
  // Alt 是选择元素的修饰键：按键本身不交给窗口，避免弹出原生菜单栏抢走焦点。
  event.preventDefault()
}

function onKeyUp(event: KeyboardEvent): void {
  if (event.key !== 'Alt') return
  event.preventDefault()
  altHeld = false
  syncPickerCursor()
  if (!selectionMode) clearHighlight()
}

/** Alt+Tab 等切换窗口可能收不到 keyup，失焦时重置按键态与高亮。 */
function onBlur(): void {
  altHeld = false
  syncPickerCursor()
  if (!selectionMode) clearHighlight()
}

function onClick(event: MouseEvent): void {
  const target = event.target
  if (!(target instanceof Element)) return
  // 提示条与中缝抓手自身的点击不参与元素选中，也不影响原型交互。
  if (hintBar !== undefined && hintBar.contains(target)) return
  if (resizeHandleEl !== undefined && resizeHandleEl.contains(target)) return
  // 每次点击先复位提交抑制，只有本次被判定为选中才重新置位。
  suppressSubmit = false
  if (!isSelectionClick(event)) return
  event.preventDefault()
  event.stopPropagation()
  suppressSubmit = true
  // 短生命周期：未被 submit 消费时也要复位，不抑制之后的普通提交。
  setTimeout(() => { suppressSubmit = false }, 0)
  // Shift+点击一步全选同类；普通 Alt 点击只报当前元素并附同类数量。
  if (event.shiftKey) {
    const similar = findSimilarElements(target)
    if (similar.length > 1) {
      reportSimilar(similar)
      return
    }
  }
  // report 内部先撤蓝色描边再上报，截图回来后才恢复高亮。
  report(target)
}

function onSubmit(event: Event): void {
  if (!suppressSubmit) return
  suppressSubmit = false
  event.preventDefault()
  event.stopPropagation()
}

function selectModeLabel(): string {
  return selectionMode ? '选择模式：开' : '选择模式：关'
}

/**
 * 把选择模式同步到页面根节点：画布里的切页脚本据此放行，不把点选当成跳页。
 * @param next - 是否处于元素选择模式。
 */
function paintSelectMode(next: boolean): void {
  const root = document.documentElement
  if (next) root.setAttribute('data-lcoder-select-mode', 'true')
  else root.removeAttribute('data-lcoder-select-mode')
}

/** 提示条按钮与工作台下行控制共用的选择模式切换；退出选择模式时清掉悬停高亮。 */
function setSelectionMode(next: boolean): void {
  selectionMode = next
  paintSelectMode(next)
  syncPickerCursor()
  if (selectModeToggle !== undefined) {
    selectModeToggle.textContent = selectModeLabel()
    selectModeToggle.setAttribute('aria-pressed', String(next))
  }
  if (!next) clearHighlight()
}

/**
 * 工作台画布自带交互条：收到下行控制后收起提示条，只在运行时报错时保留红色错误条。
 * DOM 节点保留，独立预览窗口没有下行控制时照常显示提示。
 */
function hideHintForStudio(): void {
  if (hintTopRow !== undefined) hintTopRow.style.display = 'none'
  if (hintBar !== undefined && !errorVisible) hintBar.style.display = 'none'
}

/** 把原型脚本的运行时报错节流展示到顶部提示条，避免点击无反应却静默无提示。 */
function recordRuntimeError(message: string): void {
  errorCount += 1
  // 体检也要看到同一批脚本报错；展示仍按原来的节流规则。
  recordVisualAuditRuntimeError(message)
  const now = Date.now()
  if (errorCount > 1 && now - lastErrorPaintAt < ERROR_THROTTLE_MS) return
  lastErrorPaintAt = now
  if (errorBanner === undefined || errorText === undefined) return
  const clean = message.trim() === '' ? '未知脚本错误' : message.trim().slice(0, 140)
  const suffix = errorCount > 1 ? `（已发生 ${String(errorCount)} 次）` : ''
  errorText.textContent = `原型脚本报错${suffix}：${clean}`
  errorVisible = true
  if (hintBar !== undefined) hintBar.style.display = 'flex'
  errorBanner.style.display = 'flex'
}

function onWindowError(event: ErrorEvent): void {
  const detail = event.message !== ''
    ? event.message
    : event.error instanceof Error
      ? event.error.message
      : '运行期异常'
  recordRuntimeError(detail)
}

function onUnhandledRejection(event: PromiseRejectionEvent): void {
  const reason: unknown = event.reason
  const detail = reason instanceof Error ? reason.message : String(reason)
  recordRuntimeError(detail)
}

/** 注入固定定位的提示条；挂在 documentElement 上，原型替换 body 内容也不会移除它。 */
function installHint(): HTMLElement {
  const bar = document.createElement('div')
  bar.setAttribute('data-testid', 'prototype-preview-hint')
  bar.style.cssText = 'position:fixed;top:12px;right:12px;z-index:2147483647;max-width:380px;padding:8px 12px;border-radius:8px;background:rgba(20,20,24,.92);color:#fff;font:13px/1.5 system-ui,sans-serif;box-shadow:0 2px 12px rgba(0,0,0,.3);display:flex;flex-direction:column;gap:6px'
  const topRow = document.createElement('div')
  topRow.style.cssText = 'display:flex;align-items:center;gap:8px'
  const text = document.createElement('span')
  text.textContent = HINT_TEXT
  const toggle = document.createElement('button')
  toggle.type = 'button'
  toggle.setAttribute('data-testid', 'prototype-preview-select-mode')
  toggle.setAttribute('aria-pressed', 'false')
  toggle.textContent = selectModeLabel()
  toggle.style.cssText = 'flex:none;border:1px solid rgba(255,255,255,.35);border-radius:6px;background:transparent;color:inherit;font:inherit;padding:2px 8px;cursor:pointer'
  toggle.addEventListener('click', () => { setSelectionMode(!selectionMode) })
  selectModeToggle = toggle
  hintTopRow = topRow
  topRow.append(text, toggle)

  const errRow = document.createElement('div')
  errRow.setAttribute('data-testid', 'prototype-preview-error')
  errRow.style.cssText = 'display:none;align-items:center;justify-content:space-between;gap:8px;padding:6px 8px;border-radius:6px;background:rgba(220,38,38,.25);border:1px solid rgba(248,113,113,.55);color:#fecaca;font-size:12px;word-break:break-word'
  const errMsg = document.createElement('span')
  errMsg.setAttribute('data-testid', 'prototype-preview-error-text')
  const errDismiss = document.createElement('button')
  errDismiss.type = 'button'
  errDismiss.setAttribute('data-testid', 'prototype-preview-error-dismiss')
  errDismiss.textContent = '×'
  errDismiss.style.cssText = 'flex:none;border:none;background:transparent;color:inherit;font-size:14px;line-height:1;padding:0 4px;cursor:pointer'
  errDismiss.addEventListener('click', () => {
    errorCount = 0
    errorVisible = false
    errRow.style.display = 'none'
    errMsg.textContent = ''
    // 错误条收起后，工作台画布仍不需要提示条；独立预览窗口保持原样。
    if (hintBar !== undefined && hintTopRow?.style.display === 'none') hintBar.style.display = 'none'
  })
  errRow.append(errMsg, errDismiss)
  errorBanner = errRow
  errorText = errMsg

  bar.append(topRow, errRow)
  const root = document.documentElement
  root.append(bar)
  return bar
}

/** 最近一次上报的激活页；同一页重复上报会让协作界面做无意义的重渲染。 */
let reportedPageId = ''
let pageObserver: MutationObserver | undefined

/** 读取 body 上的激活页并上行；没有激活页属性时不把空值当成一次切页。 */
function reportActivePage(): void {
  const pageId = (document.body.getAttribute('data-active-page') ?? '').trim()
  if (pageId === '' || pageId === reportedPageId) return
  reportedPageId = pageId
  // 换页后旧页的脚本报错不再算到新页头上。
  clearVisualAuditRuntimeErrors()
  ipcRenderer.send(IPC_CHANNELS.prototypeStudioPageChanged, { pageId })
}

/**
 * 只监听 body 的 `data-active-page`：画布内点导航切页后把它同步给协作界面。
 * 初始激活页由协作界面自己按上下文渲染，首帧不重复上行。
 */
function watchActivePage(): void {
  if (pageObserver !== undefined) return
  const body = document.body
  reportedPageId = (body.getAttribute('data-active-page') ?? '').trim()
  const observer = new MutationObserver(reportActivePage)
  observer.observe(body, { attributes: true, attributeFilter: ['data-active-page'] })
  pageObserver = observer
}

let installed = false
function install(): void {
  if (installed) return
  installed = true
  hintBar = installHint()
  watchActivePage()
  document.addEventListener('mouseover', onOver, true)
  document.addEventListener('mouseout', onOut, true)
  document.addEventListener('click', onClick, true)
  document.addEventListener('submit', onSubmit, true)
  window.addEventListener('keydown', onKeyDown, true)
  window.addEventListener('keyup', onKeyUp, true)
  window.addEventListener('blur', onBlur)
  window.addEventListener('error', onWindowError)
  window.addEventListener('unhandledrejection', onUnhandledRejection)
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install, { once: true })
else install()
