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
import { computeRulerMeasurements } from './prototype-ruler-geometry.ts'
import type { RulerGuide, RulerMeasurement, RulerRect } from './prototype-ruler-geometry.ts'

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

/** 覆盖层根节点标记：固定定位、不拦截指针；所有修改中覆盖块都挂在它下面。 */
const OVERLAY_LAYER_ATTR = 'data-lcoder-overlay-node'
/** 单个覆盖块的标记；移除时先标记 leaving 淡出再删。 */
const OVERLAY_BLOCK_ATTR = 'data-lcoder-overlay-block'
/** 覆盖块的裁剪变量：内层填色与描边按它裁剪，块本身不裁剪（父层裁剪会让背影模糊失效）。 */
const OVERLAY_CLIP_VAR = '--lcoder-overlay-clip'
/** 覆盖层样式表标记；注入到 documentElement，原型重写 body/head 也不会丢。 */
const OVERLAY_STYLE_ATTR = 'data-lcoder-overlay-style'
/** 测距层标记：同为覆盖节点，但独立一层，清空标尺不影响编辑覆盖块。 */
const RULER_LAYER_ATTR = 'data-lcoder-ruler-layer'
/** 标尺线段、端头、距离胶囊与参照虚线框的视觉标记。 */
const RULER_LINE_ATTR = 'data-lcoder-ruler-line'
const RULER_CAP_ATTR = 'data-lcoder-ruler-cap'
const RULER_PILL_ATTR = 'data-lcoder-ruler-pill'
const RULER_FRAME_ATTR = 'data-lcoder-ruler-frame'
/** Alt+方向键扩选时允许停下的页面内容容器，越过它们就进到画布壳或 html。 */
const STEP_BOUNDARY_SELECTOR = 'section[data-tpl-page-id],.lcoder-phone-body,.lcoder-desktop-body'
/** 扩选层级标签与专用覆盖层标记；不进锚点路径，也不进页面序列化。 */
const STEP_BADGE_ATTR = 'data-lcoder-step-badge'
const STEP_BADGE_LAYER_ATTR = 'data-lcoder-step-badge-layer'
/** 珊瑚红主色；线与胶囊共用，虚线框用 42% 透明度。 */
const RULER_COLOR = '#f43f5e'
/** 胶囊定高；W × H 胶囊贴右下角时按它上翻。 */
const RULER_PILL_HEIGHT = 16
/** 编辑中根属性：让既有 #N 选中标号整体降透明度。 */
const EDITING_ROOT_ATTR = 'data-lcoder-editing'
const OVERLAY_FADE_IN_MS = 180
const OVERLAY_FADE_OUT_MS = 200
const OVERLAY_FLASH_MS = 650
const OVERLAY_MAX_PATHS = 200
/** 呼吸周期：原型关键帧 0/12/90/100% 清晰、46%–60% 峰值，整段 3.2s 一轮。 */
const OVERLAY_BREATH_MS = 3200
/** 峰值背影模糊半径；正文与按钮文字在这一段读不清。 */
const OVERLAY_BREATH_BLUR_PX = 8

/**
 * 覆盖层样式：填色与背影模糊在内层，描边单独一层，只有「修改中」的块循环呼吸。
 *
 * 裁剪由块的 `--lcoder-overlay-clip` 变量下发到内层，而不是裁块本身：带 clip-path 或
 * opacity 的祖先会成为背影根，让内层的 `backdrop-filter` 只看到自己而失去模糊。
 */
const OVERLAY_STYLE_CSS = [
  `[${OVERLAY_LAYER_ATTR}="true"]{position:fixed;inset:0;z-index:2147483600;pointer-events:none;overflow:hidden;contain:layout style;}`,
  `[${OVERLAY_LAYER_ATTR}="true"] [${OVERLAY_BLOCK_ATTR}]{position:absolute;box-sizing:border-box;pointer-events:none;}`,
  // 淡入淡出挂在内层：块本身保持不透明，内层的背影模糊一直在同一棵合成树上。
  `[${OVERLAY_LAYER_ATTR}="true"] [data-lcoder-overlay-surface],`,
  `[${OVERLAY_LAYER_ATTR}="true"] [data-lcoder-overlay-outline],`,
  `[${OVERLAY_LAYER_ATTR}="true"] [data-lcoder-overlay-flash]{position:absolute;inset:0;box-sizing:border-box;border-radius:inherit;pointer-events:none;opacity:0;transition:opacity ${String(OVERLAY_FADE_IN_MS)}ms ease-out;clip-path:var(${OVERLAY_CLIP_VAR}, none);}`,
  `[${OVERLAY_LAYER_ATTR}="true"] [${OVERLAY_BLOCK_ATTR}][data-lcoder-overlay-ready="true"] > *{opacity:1;}`,
  `[${OVERLAY_LAYER_ATTR}="true"] [${OVERLAY_BLOCK_ATTR}][data-lcoder-overlay-leaving="true"] > *{opacity:0 !important;transition:opacity ${String(OVERLAY_FADE_OUT_MS)}ms ease-in !important;}`,
  // 内层半透明填色 + 背影模糊；只有修改中的块开循环，静态反馈块不动。
  `[${OVERLAY_LAYER_ATTR}="true"] [data-lcoder-overlay-surface]{background-color:rgba(79,140,255,.12);backdrop-filter:blur(0px);-webkit-backdrop-filter:blur(0px);}`,
  `[${OVERLAY_LAYER_ATTR}="true"] [${OVERLAY_BLOCK_ATTR}][data-lcoder-overlay-kind="editing"] [data-lcoder-overlay-surface]{animation:lcoder-overlay-breathe ${String(OVERLAY_BREATH_MS)}ms ease-in-out infinite;}`,
  // 描边独立绘制，不参与呼吸：覆盖范围与轮廓始终清晰。
  `[${OVERLAY_LAYER_ATTR}="true"] [data-lcoder-overlay-outline]{border:1.5px solid rgba(79,140,255,.92);box-shadow:inset 0 0 0 1px rgba(79,140,255,.18);}`,
  `[${OVERLAY_LAYER_ATTR}="true"][data-lcoder-overlay-theme="light"] [data-lcoder-overlay-surface]{background-color:rgba(59,130,246,.10);}`,
  `[${OVERLAY_LAYER_ATTR}="true"][data-lcoder-overlay-theme="light"] [data-lcoder-overlay-outline]{border-color:rgba(59,130,246,.92);box-shadow:inset 0 0 0 1px rgba(59,130,246,.16);}`,
  // 热更新微闪：静态绿色反馈，同一套裁剪规则，不参与呼吸。
  `[${OVERLAY_LAYER_ATTR}="true"] [data-lcoder-overlay-flash]{border:1.5px solid rgba(34,197,94,.65);background-color:rgba(34,197,94,.10);}`,
  // 测距层：独立固定层，永远在编辑覆盖层之上，但同样不拦截指针。
  `[${OVERLAY_LAYER_ATTR}="true"][${RULER_LAYER_ATTR}="true"]{z-index:2147483601;overflow:visible;}`,
  `[${RULER_LAYER_ATTR}="true"] [${RULER_LINE_ATTR}]{position:absolute;margin:0;padding:0;background:${RULER_COLOR};pointer-events:none;}`,
  `[${RULER_LAYER_ATTR}="true"] [${RULER_LINE_ATTR}][data-lcoder-ruler-axis="h"]{height:1px;}`,
  `[${RULER_LAYER_ATTR}="true"] [${RULER_LINE_ATTR}][data-lcoder-ruler-axis="v"]{width:1px;}`,
  // 端头：水平线的两端是 1×7 短竖线，垂直线反之。
  `[${RULER_LAYER_ATTR}="true"] [${RULER_CAP_ATTR}]{position:absolute;background:${RULER_COLOR};pointer-events:none;}`,
  `[${RULER_LAYER_ATTR}="true"] [${RULER_CAP_ATTR}][data-lcoder-ruler-axis="h"]{width:1px;height:7px;}`,
  `[${RULER_LAYER_ATTR}="true"] [${RULER_CAP_ATTR}][data-lcoder-ruler-axis="v"]{width:7px;height:1px;}`,
  `[${RULER_LAYER_ATTR}="true"] [${RULER_PILL_ATTR}]{position:absolute;box-sizing:border-box;font:700 10px/16px system-ui,-apple-system,"Segoe UI",sans-serif;font-variant-numeric:tabular-nums;height:${String(RULER_PILL_HEIGHT)}px;padding:0 5px;border-radius:4px;background:${RULER_COLOR};color:#fff;white-space:nowrap;pointer-events:none;}`,
  `[${RULER_LAYER_ATTR}="true"] [${RULER_FRAME_ATTR}]{position:absolute;box-sizing:border-box;border:1px dashed rgba(244,63,94,0.42);pointer-events:none;}`,
  `html[${EDITING_ROOT_ATTR}="true"] [data-lcoder-selected-index],html[${EDITING_ROOT_ATTR}="true"] [data-lcoder-selected-badge]{opacity:.35 !important;}`,
  `@keyframes lcoder-overlay-breathe{0%,12%,90%,100%{background-color:rgba(79,140,255,.12);backdrop-filter:blur(0px);-webkit-backdrop-filter:blur(0px);}46%,60%{background-color:rgba(79,140,255,.36);backdrop-filter:blur(${String(OVERLAY_BREATH_BLUR_PX)}px);-webkit-backdrop-filter:blur(${String(OVERLAY_BREATH_BLUR_PX)}px);}}`,
  // 减少动态效果：静态蓝色填充 + 描边，正文保持清晰。
  '@media (prefers-reduced-motion: reduce){',
  `[${OVERLAY_LAYER_ATTR}="true"] [${OVERLAY_BLOCK_ATTR}][data-lcoder-overlay-kind="editing"] [data-lcoder-overlay-surface]{animation:none !important;background-color:rgba(79,140,255,.20) !important;backdrop-filter:none !important;-webkit-backdrop-filter:none !important;}`,
  '}',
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
  if (typeof payload.altPressed === 'boolean') {
    applyHostAlt(payload.altPressed)
    return
  }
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
  if (Array.isArray(payload.editingDomPaths)) {
    applyEditingOverlays(document, payload.editingDomPaths)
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

// 原地热更新下行：画布同步应用新 HTML 并回执结果；失败由主进程回退整页加载。
ipcRenderer.on(IPC_CHANNELS.prototypeStudioHotPatch, (_event, payload: unknown) => {
  if (!isRecord(payload)) return
  const requestId = typeof payload.requestId === 'string' ? payload.requestId : ''
  const html = typeof payload.html === 'string' ? payload.html : ''
  if (requestId === '' || html === '') return
  const result = applyHotPatchHtml(document, html)
  ipcRenderer.send(IPC_CHANNELS.prototypeStudioHotPatchResult, {
    requestId,
    applied: result.applied,
    patchedPages: result.patchedPages,
  })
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
/** Alt+方向键逐级扩选的回退栈；鼠标换元素、松开 Alt 或失焦都清空。 */
let selectionTrail: HTMLElement[] = []
let steppedByKeyboard = false
let stepBadgeLayer: HTMLElement | undefined
let stepBadge: HTMLElement | undefined
let altHeld = false
/**
 * 工作室（宿主）下发的 Alt 状态：画布被托管后以它为准，本地键盘只服务独立预览。
 * undefined 表示还没收到过宿主载荷，退回本地按键状态。
 */
let hostAltPressed: boolean | undefined
/** 指针最后指向的元素：Alt 由键盘按下时鼠标可能完全静止，靠它立刻补高亮与标尺。 */
let pointerTarget: HTMLElement | undefined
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

/** 把高亮描边恢复到高亮前的内联值。 */
function restoreHighlightOutline(): void {
  if (highlighted === undefined) return
  if (previousOutline === '') highlighted.style.removeProperty('outline')
  else highlighted.style.setProperty('outline', previousOutline, previousPriority)
}

/** 给新目标描边并记录原值；调用方负责先撤销旧描边。 */
function paintHighlight(target: HTMLElement): void {
  highlighted = target
  previousOutline = target.style.getPropertyValue('outline')
  previousPriority = target.style.getPropertyPriority('outline')
  target.style.setProperty('outline', HIGHLIGHT_OUTLINE, 'important')
}

/** 清掉扩选回退栈与层级标签，保留当前高亮不动。 */
function resetStepSelection(): void {
  selectionTrail = []
  steppedByKeyboard = false
  clearStepBadge()
}

/** 移除扩选标签并撤掉它的专用覆盖层。 */
function clearStepBadge(): void {
  stepBadge?.remove()
  stepBadge = undefined
  stepBadgeLayer?.remove()
  stepBadgeLayer = undefined
}

/** 取或建扩选标签的独立覆盖层，不与编辑覆盖层和标尺层共用节点。 */
function ensureStepBadgeLayer(doc: Document): HTMLElement {
  ensureOverlayStyle(doc)
  if (stepBadgeLayer !== undefined && stepBadgeLayer.ownerDocument === doc && doc.documentElement.contains(stepBadgeLayer)) {
    return stepBadgeLayer
  }
  stepBadgeLayer?.remove()
  const layer = doc.createElement('div')
  layer.setAttribute(OVERLAY_LAYER_ATTR, 'true')
  layer.setAttribute(STEP_BADGE_LAYER_ATTR, 'true')
  layer.setAttribute('aria-hidden', 'true')
  layer.style.zIndex = '2147483602'
  layer.style.overflow = 'visible'
  doc.documentElement.append(layer)
  stepBadgeLayer = layer
  return layer
}

/** 仅在键盘扩选期间于目标框左上角画深色小标签；覆盖节点不进入页面 DOM 上报。 */
function syncStepBadge(): void {
  const target = highlighted
  if (!steppedByKeyboard || target === undefined || !target.isConnected || (!altActive() && !selectionMode)) {
    clearStepBadge()
    return
  }
  const doc = target.ownerDocument
  const layer = ensureStepBadgeLayer(doc)
  if (stepBadge === undefined || stepBadge.ownerDocument !== doc || !layer.contains(stepBadge)) {
    const badge = doc.createElement('div')
    badge.className = 'tpl-dt-sheet'
    badge.setAttribute(OVERLAY_LAYER_ATTR, 'true')
    badge.setAttribute(STEP_BADGE_ATTR, 'true')
    badge.setAttribute('aria-hidden', 'true')
    // 覆盖层基础样式给所有覆盖节点设了 fixed/inset，这里覆盖回绝对定位的小标签。
    badge.style.cssText = 'position:absolute;top:auto;right:auto;bottom:auto;left:auto;box-sizing:border-box;pointer-events:none;user-select:none;white-space:nowrap;padding:0 4px;border-radius:0 0 4px 0;background:#1f2430;color:#fff;font:10px/14px system-ui,sans-serif'
    layer.append(badge)
    stepBadge = badge
  }
  // 标签写当前框住元素的标签名与首个类名，例如 div.tpl-dt-sheet，便于确认层级。
  const firstClass = target.classList.item(0)
  stepBadge.textContent = (target.tagName.toLowerCase() + (firstClass === null ? '' : `.${firstClass}`)).slice(0, 40)
  const rect = target.getBoundingClientRect()
  stepBadge.style.left = rulerPx(rect.left)
  stepBadge.style.top = rulerPx(rect.top)
}

function clearHighlight(): void {
  resetStepSelection()
  clearRuler()
  restoreHighlightOutline()
  highlighted = undefined
}

function setHighlight(target: HTMLElement): void {
  if (target === highlighted) return
  clearHighlight()
  paintHighlight(target)
}

/** 键盘逐级扩选只换描边，不调用 clearHighlight，否则会丢掉回退栈。 */
function stepHighlight(target: HTMLElement): void {
  if (target === highlighted) return
  restoreHighlightOutline()
  paintHighlight(target)
}

/** 当前元素所在的最内层页面内容容器；页面外（含 html）返回 undefined。 */
function stepBoundaryOf(target: HTMLElement): HTMLElement | undefined {
  const found = target.closest(STEP_BOUNDARY_SELECTOR)
  if (found instanceof HTMLElement) return found
  return target.ownerDocument.body.contains(target) ? target.ownerDocument.body : undefined
}

/** Alt+ArrowUp：框住父容器；已到内容容器边界或父级属于画布 chrome 时不动。 */
function stepUp(): void {
  const current = highlighted
  if (current === undefined) return
  const parent = current.parentElement
  if (parent === null || parent === current || parent === document.documentElement) return
  const boundary = stepBoundaryOf(current)
  if (boundary === undefined || current === boundary || !boundary.contains(parent)) return
  if (parent.closest(lcoderChromeSelector()) !== null) return
  selectionTrail.push(current)
  stepHighlight(parent)
  steppedByKeyboard = true
  syncRuler()
}

/** Alt+ArrowDown：退回栈里的子元素；栈空时退出扩选并撤掉层级标签。 */
function stepDown(): void {
  const child = selectionTrail.pop()
  if (child === undefined || !child.isConnected) {
    resetStepSelection()
    syncRuler()
    return
  }
  stepHighlight(child)
  if (selectionTrail.length === 0) resetStepSelection()
  syncRuler()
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
  lastHighlightDomPaths = paths.length > 0 ? [...paths] : []
  // 清空高亮且当前没有编辑覆盖层时，上一轮的编辑路径不再算“刚结束”，避免下次热更新误闪。
  if (paths.length === 0 && overlayPaths.length === 0) recentEditingDomPaths = []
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
/** 最近一次锚点选中里最后落地的元素：同层测距拿它当参照。 */
let lastSelectedAnchorEl: HTMLElement | undefined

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
  lastSelectedAnchorEl = undefined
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
    lastSelectedAnchorEl = element instanceof HTMLElement ? element : undefined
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
  // 锚点变化会改变同层测距的参照，立即重绘当前悬停标尺。
  syncRuler()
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

/** 当前覆盖层宿主文档与路径；同一时刻只服务一个画布文档。 */
let overlayDoc: Document | undefined
let overlayLayer: HTMLElement | undefined
let overlayRaf: number | null = null
let overlayPaths: readonly string[] = []
let overlayBlocks = new Map<string, HTMLElement>()
/** 编辑覆盖块当前定位到的元素；滚动只改矩形，不必每帧重新按路径找元素。 */
let overlayTargets = new Map<string, Element>()
/** 热更新微闪块与它的路径：只活 650ms，但同样按滚动可视区裁剪。 */
const flashBlocks = new Map<HTMLElement, string>()
/** 最近一次非空的编辑路径：热更新收尾微闪在没有 highlightDomPaths 时兜底。 */
let recentEditingDomPaths: readonly string[] = []
/** 最近一次高亮路径：本轮暂存改动区域，热更新生效后用它做绿色微闪。 */
let lastHighlightDomPaths: readonly string[] = []

function lcoderChromeSelector(): string {
  return `[data-lcoder-canvas-chrome],[${OVERLAY_LAYER_ATTR}="true"]`
}

function hasLcoderAttribute(element: Element): boolean {
  for (const attribute of element.attributes) {
    if (attribute.name.startsWith('data-lcoder-')) return true
  }
  return false
}

/** 注入覆盖层样式；挂 documentElement，原型换 head/body 都不会丢掉。 */
function ensureOverlayStyle(doc: Document): void {
  if (doc.querySelector(`style[${OVERLAY_STYLE_ATTR}]`) !== null) return
  const style = doc.createElement('style')
  style.setAttribute(OVERLAY_STYLE_ATTR, '')
  style.textContent = OVERLAY_STYLE_CSS
  doc.documentElement.append(style)
}

/** 取或建覆盖层根节点；切换文档时丢掉旧层，避免节点挂错 document。 */
function ensureOverlayLayer(doc: Document): HTMLElement {
  ensureOverlayStyle(doc)
  if (overlayLayer !== undefined && overlayLayer.ownerDocument === doc && doc.documentElement.contains(overlayLayer)) {
    return overlayLayer
  }
  overlayLayer?.remove()
  const layer = doc.createElement('div')
  layer.setAttribute(OVERLAY_LAYER_ATTR, 'true')
  layer.setAttribute('aria-hidden', 'true')
  doc.documentElement.append(layer)
  overlayLayer = layer
  overlayDoc = doc
  overlayBlocks = new Map()
  overlayTargets = new Map()
  overlayFactsCache.clear()
  return layer
}

/** 画布主题：模板壳在 body 写 data-stage-theme，浅色主题走更淡的蓝。 */
function overlayThemeOf(doc: Document): 'light' | 'dark' {
  const theme = doc.body.getAttribute('data-stage-theme')
    ?? doc.documentElement.getAttribute('data-stage-theme')
  return theme === 'light' ? 'light' : 'dark'
}

/** 目标元素的计算圆角；取不到或为 0 时用 6px，避免直角覆盖块太硬。 */
function borderRadiusOf(element: Element): string {
  const view = element.ownerDocument.defaultView
  if (view === null) return '6px'
  try {
    const value = view.getComputedStyle(element).borderRadius.trim()
    if (value === '' || value === '0px' || value === '0') return '6px'
    return value
  } catch {
    return '6px'
  }
}

/** 归一化下行路径：去空白、去重、限长限数量。 */
function normalizeOverlayPaths(paths: readonly unknown[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const value of paths) {
    if (typeof value !== 'string') continue
    const path = value.trim().slice(0, 2000)
    if (path === '' || seen.has(path)) continue
    seen.add(path)
    result.push(path)
    if (result.length >= OVERLAY_MAX_PATHS) break
  }
  return result
}

/** 下一帧回调；测试文档没有 defaultView 时退回宏任务。 */
function nextOverlayFrame(doc: Document, callback: () => void): void {
  const view = doc.defaultView
  if (view !== null && typeof view.requestAnimationFrame === 'function') {
    view.requestAnimationFrame(callback)
    return
  }
  setTimeout(callback, 0)
}

/** 建一个覆盖块；外层只负责定位，内层分开画填色/模糊与描边，淡入淡出也挂在内层。 */
function createOverlayBlock(doc: Document, layer: HTMLElement, kind: 'editing' | 'flash'): HTMLElement {
  const block = doc.createElement('div')
  block.setAttribute(OVERLAY_BLOCK_ATTR, 'true')
  block.setAttribute('data-lcoder-overlay-kind', kind)
  if (kind === 'flash') {
    const flash = doc.createElement('div')
    flash.setAttribute('data-lcoder-overlay-flash', 'true')
    block.append(flash)
  } else {
    const surface = doc.createElement('div')
    surface.setAttribute('data-lcoder-overlay-surface', 'true')
    block.append(surface)
    const outline = doc.createElement('div')
    outline.setAttribute('data-lcoder-overlay-outline', 'true')
    block.append(outline)
  }
  layer.append(block)
  nextOverlayFrame(doc, () => {
    if (block.isConnected) block.setAttribute('data-lcoder-overlay-ready', 'true')
  })
  return block
}

/** 屏幕坐标矩形；覆盖层只按它定位和裁剪，不写回目标元素。 */
interface OverlayRect {
  readonly left: number
  readonly top: number
  readonly right: number
  readonly bottom: number
}

/** 覆盖块可绘制的屏幕窗口；`radius` 是设备/画板画框的内圆角，屏幕像素。 */
interface OverlayWindow {
  readonly rect: OverlayRect
  readonly radius: number
}

/** 元素或画框的屏幕/布局宽度比；拿不到可用比例时按 1 处理（未缩放的文档）。 */
function overlayLayoutScaleOf(element: Element): number {
  if (!(element instanceof HTMLElement)) return 1
  const layoutWidth = element.offsetWidth
  if (layoutWidth <= 0) return 1
  const scale = element.getBoundingClientRect().width / layoutWidth
  return Number.isFinite(scale) && scale > 0 ? scale : 1
}

/** 目标的屏幕矩形；隐藏、零尺寸或不在文档里时返回 undefined。 */
function overlayScreenRectOf(element: Element): OverlayRect | undefined {
  if (!element.isConnected) return undefined
  const rect = element.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return undefined
  return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }
}

/** 元素扣掉边框与滚动条后的可视内容盒；量不到布局时退回整块矩形。 */
function overlayClientRectOf(element: Element): OverlayRect | undefined {
  const rect = element.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return undefined
  if (!(element instanceof HTMLElement) || element.clientWidth <= 0 || element.clientHeight <= 0) {
    return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }
  }
  const scale = overlayLayoutScaleOf(element)
  const left = rect.left + element.clientLeft * scale
  const top = rect.top + element.clientTop * scale
  return {
    left,
    top,
    right: left + element.clientWidth * scale,
    bottom: top + element.clientHeight * scale,
  }
}

function intersectOverlayRect(current: OverlayRect, next: OverlayRect): OverlayRect | undefined {
  const left = Math.max(current.left, next.left)
  const top = Math.max(current.top, next.top)
  const right = Math.min(current.right, next.right)
  const bottom = Math.min(current.bottom, next.bottom)
  if (right <= left || bottom <= top) return undefined
  return { left, top, right, bottom }
}

/** 设备画框与画板画框：它们裁掉画框之外的内容，圆角也要由覆盖层继承。 */
const OVERLAY_FRAME_SELECTOR = '.lcoder-inf-frame,.lcoder-phone,.lcoder-desktop'

/** 裁剪祖先的样式事实：是否裁剪内容、画框内圆角（布局像素）。 */
interface OverlayElementFacts {
  readonly clips: boolean
  readonly radius: number
}

/** 样式事实按元素缓存：滚动与缩放只改矩形，不改裁剪与圆角；换文档或热更新时清空。 */
const overlayFactsCache = new Map<Element, OverlayElementFacts>()

function overlayFactsOf(element: Element, view: Window): OverlayElementFacts {
  const cached = overlayFactsCache.get(element)
  if (cached !== undefined) return cached
  const style = view.getComputedStyle(element)
  const clips = style.overflowX !== 'visible' || style.overflowY !== 'visible'
  const radius = Number.parseFloat(style.borderTopLeftRadius)
  const border = Number.parseFloat(style.borderLeftWidth)
  const inner = Number.isFinite(radius) && radius > 0
    ? Math.max(0, radius - (Number.isFinite(border) ? border : 0))
    : 0
  const facts: OverlayElementFacts = { clips, radius: inner }
  overlayFactsCache.set(element, facts)
  return facts
}

/**
 * 目标当前可见的屏幕窗口：视口、设备/画板画框的内盒与各级滚动容器的可视内容盒之交。
 *
 * 覆盖层挂在文档根上，矩形就是屏幕坐标，因此手机画框的 `transform: scale()` 不需要
 * 反向换算；滚动出的部分靠这个窗口裁掉，整块滚出可视区时返回 undefined。
 * @param target - 正在修改的元素。
 * @returns 可见窗口与画框内圆角；完全不可见或量不到视口时为空。
 */
function overlayWindowOf(target: Element): OverlayWindow | undefined {
  const view = target.ownerDocument.defaultView
  if (view === null) return undefined
  let window: OverlayRect = {
    left: 0,
    top: 0,
    right: view.innerWidth,
    bottom: view.innerHeight,
  }
  let radius = 0
  let current: Element | null = target.parentElement
  while (current !== null && current !== target.ownerDocument.documentElement) {
    const facts = overlayFactsOf(current, view)
    if (facts.radius > 0 && current.matches(OVERLAY_FRAME_SELECTOR)) {
      radius = Math.max(radius, facts.radius * overlayLayoutScaleOf(current))
    }
    if (facts.clips) {
      const box = overlayClientRectOf(current)
      if (box === undefined) break
      const clipped = intersectOverlayRect(window, box)
      if (clipped === undefined) return undefined
      window = clipped
    }
    current = current.parentElement
  }
  return { rect: window, radius }
}

/**
 * 覆盖块的裁剪值：块保持目标整块矩形，只把可见窗口之外的部分裁掉；
 * 与画框边重合的角继承画框圆角，画框内的角保持直角。
 * @param rect - 目标的屏幕矩形。
 * @param window - 可见窗口与画框内圆角。
 * @returns `inset()` 裁剪值；既不需要裁边也不需要圆角时为空串。
 */
function overlayClipPathOf(rect: OverlayRect, window: OverlayWindow): string {
  const top = Math.max(0, window.rect.top - rect.top)
  const right = Math.max(0, rect.right - window.rect.right)
  const bottom = Math.max(0, rect.bottom - window.rect.bottom)
  const left = Math.max(0, window.rect.left - rect.left)
  const radius = window.radius
  const atLeft = rect.left <= window.rect.left
  const atTop = rect.top <= window.rect.top
  const atRight = rect.right >= window.rect.right
  const atBottom = rect.bottom >= window.rect.bottom
  const topLeft = atLeft && atTop ? radius : 0
  const topRight = atRight && atTop ? radius : 0
  const bottomRight = atRight && atBottom ? radius : 0
  const bottomLeft = atLeft && atBottom ? radius : 0
  const clipped = top > 0 || right > 0 || bottom > 0 || left > 0
  if (!clipped && topLeft === 0 && topRight === 0 && bottomRight === 0 && bottomLeft === 0) return ''
  return `inset(${rulerPx(top)} ${rulerPx(right)} ${rulerPx(bottom)} ${rulerPx(left)} round ${rulerPx(topLeft)} ${rulerPx(topRight)} ${rulerPx(bottomRight)} ${rulerPx(bottomLeft)})`
}

/**
 * 让覆盖块贴合目标矩形，并按画框与滚动可视区裁剪。
 * 目标不存在、不可见或完全滚出可视区时隐藏块但保留它，滚回来就地恢复。
 * @param block - 覆盖块。
 * @param target - 正在修改的目标元素。
 */
function positionOverlayBlock(block: HTMLElement, target: Element | undefined): void {
  const rect = target === undefined ? undefined : overlayScreenRectOf(target)
  if (target === undefined || rect === undefined) {
    block.hidden = true
    return
  }
  const window = overlayWindowOf(target)
  if (window === undefined || intersectOverlayRect(rect, window.rect) === undefined) {
    block.hidden = true
    return
  }
  block.hidden = false
  block.style.left = rulerPx(rect.left)
  block.style.top = rulerPx(rect.top)
  block.style.width = rulerPx(rect.right - rect.left)
  block.style.height = rulerPx(rect.bottom - rect.top)
  block.style.borderRadius = borderRadiusOf(target)
  const clip = overlayClipPathOf(rect, window)
  if (clip === '') block.style.removeProperty(OVERLAY_CLIP_VAR)
  else block.style.setProperty(OVERLAY_CLIP_VAR, clip)
}

/** 按路径取覆盖目标；节点还在就复用，热更新换掉节点树后重新解析。 */
function overlayTargetOf(path: string): Element | undefined {
  const cached = overlayTargets.get(path)
  if (cached !== undefined && cached.isConnected) return cached
  const found = elementByDomPath(path)
  if (found === undefined) overlayTargets.delete(path)
  else overlayTargets.set(path, found)
  return found
}

/** 重排全部编辑覆盖块；平移/缩放/滚动/热更新后都可以安全重跑。 */
function syncEditingOverlays(doc: Document): void {
  if (overlayDoc !== doc || overlayLayer === undefined) return
  overlayLayer.setAttribute('data-lcoder-overlay-theme', overlayThemeOf(doc))
  for (const [path, block] of overlayBlocks) {
    positionOverlayBlock(block, overlayTargetOf(path))
  }
}

/** 启动逐帧同步；停止条件由路径清空或文档切换负责。 */
function startOverlaySync(doc: Document): void {
  if (overlayDoc !== doc || overlayPaths.length === 0) return
  const view = doc.defaultView
  if (view === null || typeof view.requestAnimationFrame !== 'function' || overlayRaf !== null) return
  const tick = (): void => {
    overlayRaf = null
    if (overlayPaths.length === 0 || overlayDoc !== doc) return
    syncEditingOverlays(doc)
    overlayRaf = view.requestAnimationFrame(tick)
  }
  overlayRaf = view.requestAnimationFrame(tick)
}

function stopOverlaySync(doc: Document | undefined): void {
  if (overlayRaf === null) return
  doc?.defaultView?.cancelAnimationFrame(overlayRaf)
  overlayRaf = null
}

/** 淡出并移除旧覆盖块；超时后再删，避免立刻消失的闪断。 */
function retireOverlayBlock(block: HTMLElement): void {
  block.setAttribute('data-lcoder-overlay-leaving', 'true')
  setTimeout(() => { block.remove() }, OVERLAY_FADE_OUT_MS)
}

/**
 * 应用本轮编辑路径：按 DOM 路径给每个目标铺一层半透明蓝 + 与背景同步呼吸的模糊。
 * 覆盖块只读取 `getBoundingClientRect()`、计算圆角与祖先滚动盒，不改目标元素任何样式。
 * @param doc - 目标文档。
 * @param paths - 本轮正在修改的 DOM 路径；空数组淡出并清除全部覆盖块。
 */
export function applyEditingOverlays(doc: Document, paths: readonly unknown[]): void {
  const layer = ensureOverlayLayer(doc)
  layer.setAttribute('data-lcoder-overlay-theme', overlayThemeOf(doc))
  const nextPaths = normalizeOverlayPaths(paths)
  overlayPaths = nextPaths
  if (nextPaths.length > 0) recentEditingDomPaths = [...nextPaths]
  doc.documentElement.toggleAttribute(EDITING_ROOT_ATTR, nextPaths.length > 0)

  const wanted = new Set(nextPaths)
  for (const [path, block] of overlayBlocks) {
    if (wanted.has(path)) continue
    overlayBlocks.delete(path)
    overlayTargets.delete(path)
    retireOverlayBlock(block)
  }
  for (const path of nextPaths) {
    let block = overlayBlocks.get(path)
    if (block === undefined) {
      block = createOverlayBlock(doc, layer, 'editing')
      block.setAttribute('data-dom-path', path)
      overlayBlocks.set(path, block)
    }
    positionOverlayBlock(block, overlayTargetOf(path))
  }
  layer.toggleAttribute('data-lcoder-overlay-idle', nextPaths.length === 0)
  if (nextPaths.length === 0) {
    stopOverlaySync(doc)
    // 空路径先让覆盖块淡出；同一时刻没有新路径才把空层也摘掉，避免留下不可见节点。
    setTimeout(() => {
      if (overlayPaths.length > 0 || overlayLayer !== layer) return
      layer.remove()
      overlayLayer = undefined
      overlayDoc = undefined
      overlayTargets = new Map()
      overlayFactsCache.clear()
    }, OVERLAY_FADE_OUT_MS)
    return
  }
  startOverlaySync(doc)
}

/** 热更新收尾微闪：给本次改动路径加 650ms 柔和绿框，到时自动移除；裁剪规则与编辑块一致。 */
function flashUpdatedOverlays(doc: Document, paths: readonly string[]): void {
  const nextPaths = normalizeOverlayPaths(paths)
  if (nextPaths.length === 0) return
  const layer = ensureOverlayLayer(doc)
  for (const path of nextPaths) {
    const block = createOverlayBlock(doc, layer, 'flash')
    block.setAttribute('data-dom-path', path)
    flashBlocks.set(block, path)
    positionOverlayBlock(block, overlayTargetOf(path))
    setTimeout(() => {
      flashBlocks.delete(block)
      block.remove()
      // 闪光块是最后一批视觉节点且当前不在编辑时，把空层也一起摘掉。
      if (overlayPaths.length > 0 || overlayLayer !== layer) return
      if (layer.querySelectorAll(`[${OVERLAY_BLOCK_ATTR}]`).length > 0) return
      layer.remove()
      overlayLayer = undefined
      overlayDoc = undefined
      overlayTargets = new Map()
      overlayFactsCache.clear()
    }, OVERLAY_FLASH_MS)
  }
}

/** 覆盖层活动期间的滚动/resize 兜底同步（逐帧循环之外的低频路径）；微闪块同样跟随。 */
function syncActiveOverlays(): void {
  if (overlayDoc === undefined) return
  if (overlayPaths.length > 0) syncEditingOverlays(overlayDoc)
  for (const [block, path] of flashBlocks) positionOverlayBlock(block, overlayTargetOf(path))
}

/** 父容器模式的参照选择顺序：先认移动端壳与画板框，再退到最近的可见父元素。 */
const RULER_CONTAINER_SELECTORS = [
  '.preview-mobile-body',
  '.preview-mobile',
  '.lcoder-inf-frame',
  'section[data-tpl-page-id]',
] as const
/** 页框判定：同一 section 或同一原型框才算同一页，跨页不做同层测距。 */
const RULER_FRAME_SELECTORS = ['section[data-tpl-page-id]', '.lcoder-inf-frame'] as const

let rulerLayer: HTMLElement | undefined

/** 屏幕坐标矩形；标尺只读 getBoundingClientRect，不读取元素样式。 */
function rulerRectOf(element: Element): RulerRect {
  const rect = element.getBoundingClientRect()
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
}

/** 元素自身或所属页框的屏幕/布局宽度比；取不到可用比例时按 1 处理。 */
function rulerScaleOf(element: Element): number {
  const shell = element.closest('.lcoder-inf-frame') ?? element.closest('section[data-tpl-page-id]')
  const candidates: Element[] = shell !== null && shell !== element ? [element, shell] : [element]
  for (const candidate of candidates) {
    if (!(candidate instanceof HTMLElement)) continue
    const layoutWidth = candidate.offsetWidth
    if (layoutWidth <= 0) continue
    const scale = candidate.getBoundingClientRect().width / layoutWidth
    if (Number.isFinite(scale) && scale > 0) return scale
  }
  return 1
}

/** 父元素是否可见：零尺寸元素不能当参照，否则标尺会贴到 0×0 的隐形壳上。 */
function rulerElementVisible(element: Element): boolean {
  const rect = element.getBoundingClientRect()
  return rect.width > 0 && rect.height > 0
}

/** 取容器模式的参照元素；容器选择器命中目标自身时继续往外找。 */
function rulerContainerOf(target: HTMLElement): HTMLElement {
  for (const selector of RULER_CONTAINER_SELECTORS) {
    const found = target.closest(selector)
    if (found instanceof HTMLElement && found !== target) return found
  }
  let parent = target.parentElement
  while (parent !== null && parent !== document.body && parent !== document.documentElement) {
    if (rulerElementVisible(parent)) return parent
    parent = parent.parentElement
  }
  const section = target.closest('section[data-tpl-page-id]')
  return section instanceof HTMLElement ? section : document.documentElement
}

/** 元素所属页框；没有 section 时退回原型框，跨页元素因此不会互相测距。 */
function rulerFrameOf(element: Element): Element | undefined {
  for (const selector of RULER_FRAME_SELECTORS) {
    const found = element.closest(selector)
    if (found !== null) return found
  }
  return undefined
}

/** 同层参照：最近选中的锚点必须同页、非自身且互不包含，否则回退容器模式。 */
function rulerSiblingReferenceOf(target: HTMLElement): HTMLElement | undefined {
  const reference = lastSelectedAnchorEl
  if (reference === undefined || !reference.isConnected) return undefined
  if (reference === target || reference.contains(target) || target.contains(reference)) return undefined
  const frame = rulerFrameOf(target)
  if (frame === undefined || frame !== rulerFrameOf(reference)) return undefined
  return reference
}

/** 取或建测距层；换了文档就丢掉旧层，避免节点挂错 document。 */
function ensureRulerLayer(doc: Document): HTMLElement {
  ensureOverlayStyle(doc)
  if (rulerLayer !== undefined && rulerLayer.ownerDocument === doc && doc.documentElement.contains(rulerLayer)) {
    return rulerLayer
  }
  rulerLayer?.remove()
  const layer = doc.createElement('div')
  layer.setAttribute(OVERLAY_LAYER_ATTR, 'true')
  layer.setAttribute(RULER_LAYER_ATTR, 'true')
  layer.setAttribute('aria-hidden', 'true')
  doc.documentElement.append(layer)
  rulerLayer = layer
  return layer
}

/** 清空标尺节点但保留层本身，下一次绘制直接复用，不反复增删根节点。 */
function clearRuler(): void {
  if (rulerLayer === undefined) return
  rulerLayer.replaceChildren()
}

/** 屏幕坐标统一保留两位小数，避免长小数串进 style 造成无意义 diff。 */
function rulerPx(value: number): string {
  return `${String(Math.round(value * 100) / 100)}px`
}

/** 胶囊实际宽度；测试文档量不到布局时用字符数估算，够做居中与翻边。 */
function rulerPillWidth(pill: HTMLElement, text: string): number {
  return pill.offsetWidth > 0 ? pill.offsetWidth : text.length * 6 + 10
}

/** 把胶囊限制在视口内，贴边时向内收 4px，不产生横向滚动条。 */
function clampRulerPill(pill: HTMLElement, doc: Document): void {
  const width = rulerPillWidth(pill, pill.textContent)
  const view = doc.defaultView
  const left = Number.parseFloat(pill.style.left)
  const top = Number.parseFloat(pill.style.top)
  const viewportWidth = view?.innerWidth ?? Number.NaN
  const viewportHeight = view?.innerHeight ?? Number.NaN
  if (Number.isFinite(left)) {
    const maxLeft = Number.isFinite(viewportWidth) ? Math.max(4, viewportWidth - width - 4) : left
    pill.style.left = rulerPx(Math.min(Math.max(4, left), maxLeft))
  }
  if (Number.isFinite(top)) {
    const maxTop = Number.isFinite(viewportHeight) ? Math.max(4, viewportHeight - RULER_PILL_HEIGHT - 4) : top
    pill.style.top = rulerPx(Math.min(Math.max(4, top), maxTop))
  }
}

/** 参照虚线框：容器模式标出容器，同层模式标出作为参照的已选元素。 */
function appendRulerFrame(doc: Document, layer: HTMLElement, rect: RulerRect): void {
  const frame = doc.createElement('div')
  frame.setAttribute(RULER_FRAME_ATTR, 'true')
  frame.style.left = rulerPx(rect.left)
  frame.style.top = rulerPx(rect.top)
  frame.style.width = rulerPx(rect.width)
  frame.style.height = rulerPx(rect.height)
  layer.append(frame)
}

/** 一条测距线段：主线 + 两端 7px 端头 + 距离胶囊。 */
function appendRulerGuide(doc: Document, layer: HTMLElement, guide: RulerGuide): void {
  const length = Math.abs(guide.end - guide.start)
  const line = doc.createElement('div')
  line.setAttribute(RULER_LINE_ATTR, 'true')
  line.setAttribute('data-lcoder-ruler-axis', guide.axis)
  if (guide.axis === 'h') {
    line.style.left = rulerPx(Math.min(guide.start, guide.end))
    line.style.top = rulerPx(guide.cross)
    line.style.width = rulerPx(length)
  } else {
    line.style.left = rulerPx(guide.cross)
    line.style.top = rulerPx(Math.min(guide.start, guide.end))
    line.style.height = rulerPx(length)
  }
  layer.append(line)

  for (const end of [guide.start, guide.end]) {
    const cap = doc.createElement('div')
    cap.setAttribute(RULER_CAP_ATTR, 'true')
    cap.setAttribute('data-lcoder-ruler-axis', guide.axis)
    if (guide.axis === 'h') {
      cap.style.left = rulerPx(end)
      cap.style.top = rulerPx(guide.cross - 3)
    } else {
      cap.style.left = rulerPx(guide.cross - 3)
      cap.style.top = rulerPx(end)
    }
    layer.append(cap)
  }

  const text = String(guide.px)
  const pill = doc.createElement('div')
  pill.setAttribute(RULER_PILL_ATTR, 'true')
  pill.textContent = text
  const midpoint = (guide.start + guide.end) / 2
  if (guide.axis === 'h') {
    pill.style.top = rulerPx(guide.cross - RULER_PILL_HEIGHT - 6)
    layer.append(pill)
    pill.style.left = rulerPx(midpoint - rulerPillWidth(pill, text) / 2)
    // 贴顶时翻到线下侧，避免被视口裁掉。
    if (guide.cross - RULER_PILL_HEIGHT - 6 < 4) pill.style.top = rulerPx(guide.cross + 6)
  } else {
    pill.style.left = rulerPx(guide.cross + 8)
    pill.style.top = rulerPx(midpoint - RULER_PILL_HEIGHT / 2)
    layer.append(pill)
  }
  clampRulerPill(pill, doc)
}

/** W × H 胶囊贴目标右下角；越界时向左/向上翻转，仍不溢出视口。 */
function appendRulerSizePill(
  doc: Document,
  layer: HTMLElement,
  targetRect: RulerRect,
  measurement: RulerMeasurement,
): void {
  const text = `${String(measurement.widthPx)} × ${String(measurement.heightPx)}`
  const pill = doc.createElement('div')
  pill.setAttribute(RULER_PILL_ATTR, 'true')
  pill.setAttribute('data-lcoder-ruler-size', 'true')
  pill.textContent = text
  pill.style.left = rulerPx(targetRect.left)
  pill.style.top = rulerPx(targetRect.top)
  layer.append(pill)

  const right = targetRect.left + targetRect.width
  const bottom = targetRect.top + targetRect.height
  const width = rulerPillWidth(pill, text)
  const left = right - width
  const top = bottom - RULER_PILL_HEIGHT
  pill.style.left = rulerPx(left < 4 ? targetRect.left + 4 : left)
  pill.style.top = rulerPx(top < 4 ? targetRect.top + 4 : top)
  clampRulerPill(pill, doc)
}

/**
 * 当前悬停元素的测距层：Alt 按住或选择模式开启时才画。
 * 标尺节点全部落在隔离层里，目标元素只被读矩形，样式零污染。
 */
function syncRuler(): void {
  const target = highlighted
  if (target === undefined || !target.isConnected || (!altActive() && !selectionMode)) {
    clearRuler()
    clearStepBadge()
    return
  }
  const layer = ensureRulerLayer(document)
  clearRuler()
  const targetRect = rulerRectOf(target)
  const siblingReference = rulerSiblingReferenceOf(target)
  const reference = siblingReference ?? rulerContainerOf(target)
  const referenceRect = rulerRectOf(reference)
  const measurement = computeRulerMeasurements({
    targetRect,
    referenceRect,
    mode: siblingReference !== undefined ? 'sibling' : 'container',
    scale: rulerScaleOf(target),
  })
  appendRulerFrame(document, layer, referenceRect)
  for (const guide of measurement.guides) appendRulerGuide(document, layer, guide)
  appendRulerSizePill(document, layer, targetRect, measurement)
  syncStepBadge()
}

/** 热更新可能换掉节点树：先清旧标尺，仍满足条件时按新矩形重绘。 */
function syncRulerAfterHotPatch(doc: Document): void {
  clearRuler()
  if (doc === document) syncRuler()
}

/** 单页原型可能用这些约定容器承载正文；没有 section 时只认它们才敢原地替换。 */
const STABLE_BODY_ROOT_IDS = new Set(['app', 'root', 'main'])

function stableSinglePageRoot(body: Element): Element | undefined {
  let only: Element | undefined
  let count = 0
  for (const child of body.children) {
    if (child.hasAttribute('data-lcoder-canvas-chrome') || child.hasAttribute(OVERLAY_LAYER_ATTR)) continue
    count += 1
    only = child
    const id = child.getAttribute('id') ?? ''
    if (STABLE_BODY_ROOT_IDS.has(id) || child.tagName.toLowerCase() === 'main') return child
  }
  return count === 1 ? only : undefined
}

function pageSectionsOf(body: Element): Element[] {
  return Array.from(body.querySelectorAll('section[data-tpl-page-id]'))
    .filter(section => section.closest(lcoderChromeSelector()) === null)
}

function pageIdOfSection(section: Element): string {
  return (section.getAttribute('data-tpl-page-id') ?? '').trim()
}

/** 无限画布运行时写在画板外壳上的状态属性；热更新时永远不能跟随新 HTML 擦掉。 */
const STICKY_BOARD_ATTRIBUTES = new Set(['style', 'data-selected'])

/** 把源元素的普通属性同步到目标元素；lcoder 检查器属性一律不参与。 */
function copyPlainAttributes(live: Element, next: Element): void {
  // 画板坐标与选中态由 infinite-canvas 运行时维护，新 HTML 里没有它们也不删不改。
  const stickyBoard = live.hasAttribute('data-lcoder-board')
  const sticky = (name: string): boolean => stickyBoard && STICKY_BOARD_ATTRIBUTES.has(name)
  for (const attribute of Array.from(live.attributes)) {
    if (attribute.name.startsWith('data-lcoder-')) continue
    if (sticky(attribute.name)) continue
    if (!next.hasAttribute(attribute.name)) live.removeAttribute(attribute.name)
  }
  for (const attribute of Array.from(next.attributes)) {
    if (attribute.name.startsWith('data-lcoder-')) continue
    if (sticky(attribute.name)) continue
    if (live.getAttribute(attribute.name) !== attribute.value) live.setAttribute(attribute.name, attribute.value)
  }
}

/** 画板正文缩放层：运行时把 left/top 与缩放写在 section / scaler 上，正文只在最里层。 */
function boardScalerOf(section: Element): Element | undefined {
  if (!section.hasAttribute('data-lcoder-board')) return undefined
  return section.querySelector(':scope > .lcoder-inf-frame > .lcoder-inf-scaler') ?? undefined
}

/**
 * 取一页热更新时该替换的正文容器：画板只换缩放层，外壳与画板头保持运行时状态。
 * @param section - 模板页 section，可能被 infinite-canvas 包成画板。
 * @returns 画板缩放层；非画板或找不到缩放层时回退 section 本身。
 */
function pageContentContainerOf(section: Element): Element {
  return boardScalerOf(section) ?? section
}

function headStyleBlocksOf(doc: Document): Element[] {
  return Array.from(doc.head.querySelectorAll('style')).filter(style => !hasLcoderAttribute(style))
}

/** 只更新内容或属性发生变化的 head 样式块；未变块保持原节点引用。 */
function syncHeadStyles(doc: Document, nextDoc: Document): void {
  const live = headStyleBlocksOf(doc)
  const incoming = headStyleBlocksOf(nextDoc)
  for (let index = 0; index < incoming.length; index += 1) {
    const nextStyle = incoming[index]
    if (nextStyle === undefined) continue
    const current = live[index]
    if (current === undefined) {
      doc.head.append(doc.importNode(nextStyle, true))
      continue
    }
    if (samePlainAttributes(current, nextStyle) && current.textContent === nextStyle.textContent) continue
    copyPlainAttributes(current, nextStyle)
    current.textContent = nextStyle.textContent
  }
  for (let index = incoming.length; index < live.length; index += 1) live[index]?.remove()
}

function samePlainAttributes(left: Element, right: Element): boolean {
  const leftAttributes = Array.from(left.attributes).filter(attribute => !attribute.name.startsWith('data-lcoder-'))
  const rightAttributes = Array.from(right.attributes).filter(attribute => !attribute.name.startsWith('data-lcoder-'))
  if (leftAttributes.length !== rightAttributes.length) return false
  return rightAttributes.every(attribute => left.getAttribute(attribute.name) === attribute.value)
}

/** body 数据属性随新版本同步；sticky 的 lcoder 根属性除外。 */
function syncBodyAttributes(doc: Document, nextDoc: Document): void {
  const live = doc.body
  const next = nextDoc.body
  for (const attribute of Array.from(live.attributes)) {
    if (attribute.name.startsWith('data-lcoder-')) continue
    if (!next.hasAttribute(attribute.name)) live.removeAttribute(attribute.name)
  }
  for (const attribute of Array.from(next.attributes)) {
    if (attribute.name.startsWith('data-lcoder-')) continue
    if (live.getAttribute(attribute.name) !== attribute.value) live.setAttribute(attribute.name, attribute.value)
  }
}

interface ScrollSnapshot {
  readonly path: readonly number[]
  readonly top: number
  readonly left: number
}

/** 采集容器内所有滚动位置；用子节点下标记录，替换后仍能找回同一结构位置。 */
function collectScrollSnapshots(root: Element): ScrollSnapshot[] {
  const snapshots: ScrollSnapshot[] = []
  const record = (element: Element, path: readonly number[]): void => {
    if (element.scrollTop > 0 || element.scrollLeft > 0) {
      snapshots.push({ path, top: element.scrollTop, left: element.scrollLeft })
    }
  }
  record(root, [])
  const visit = (element: Element, path: readonly number[]): void => {
    record(element, path)
    for (let index = 0; index < element.children.length; index += 1) {
      const child = element.children[index]
      if (child !== undefined) visit(child, [...path, index])
    }
  }
  for (let index = 0; index < root.children.length; index += 1) {
    const child = root.children[index]
    if (child !== undefined) visit(child, [index])
  }
  return snapshots
}

function restoreScrollSnapshots(root: Element, snapshots: readonly ScrollSnapshot[]): void {
  for (const snapshot of snapshots) {
    let element = root
    let found = true
    for (const index of snapshot.path) {
      const child = element.children.item(index)
      if (child === null) {
        found = false
        break
      }
      element = child
    }
    if (!found) continue
    element.scrollTop = snapshot.top
    element.scrollLeft = snapshot.left
  }
}

/**
 * 重建并重新执行容器内全部内联脚本。
 *
 * `patchContainerContent` 用 `innerHTML` 换掉了整段正文，旧节点上的监听器与初始化
 * 全部随节点销毁；脚本正文没变也必须重跑，否则这一页的交互会在热更新后集体失效。
 * @param container - 刚被重建正文的容器。
 */
function rerunContainerScripts(container: Element): void {
  for (const script of Array.from(container.querySelectorAll('script'))) {
    const executable = container.ownerDocument.createElement('script')
    for (const attribute of Array.from(script.attributes)) executable.setAttribute(attribute.name, attribute.value)
    executable.textContent = script.textContent
    script.replaceWith(executable)
  }
}

/** 去掉检查器临时节点与属性后的页面内容指纹；选中序号框不应被当成内容改动。 */
function normalizedInnerHtml(element: Element): string {
  const clone = element.cloneNode(true)
  if (clone.nodeType !== Node.ELEMENT_NODE) return element.innerHTML
  const root = clone as Element
  for (const node of root.querySelectorAll('[data-lcoder-canvas-chrome]')) node.remove()
  for (const node of [root, ...Array.from(root.querySelectorAll('*'))]) {
    for (const attribute of Array.from(node.attributes)) {
      if (attribute.name.startsWith('data-lcoder-')) node.removeAttribute(attribute.name)
    }
  }
  return root.innerHTML
}

/**
 * 页面内容与关键属性完全一致时不触碰原节点；画板只比正文缩放层，
 * 避免把运行时坐标、选中态与画板头算进内容差异。
 */
function samePageContent(live: Element, next: Element): boolean {
  const liveContent = pageContentContainerOf(live)
  const nextContent = pageContentContainerOf(next)
  if (normalizedInnerHtml(liveContent) !== normalizedInnerHtml(nextContent)) return false
  // 画板外壳属性是运行时状态（left/top、选中态），只有普通页才逐属性比对。
  if (liveContent !== live || nextContent !== next) return true
  return samePlainAttributes(live, next)
}

/**
 * 在一个容器内原地应用新内容：先采集滚动位置，只替换 innerHTML，
 * 重建并重跑容器内全部脚本后立刻恢复滚动；外层画布 transform 完全不受影响。
 * @param live - 当前容器。
 * @param next - 新版本同位置容器。
 * @param copyAttributes - 是否同步普通属性；画板缩放层保留运行时缩放，不覆盖属性。
 * @returns 是否完成替换；标签不同时不替换。
 */
function patchContainerContent(live: Element, next: Element, copyAttributes = true): boolean {
  if (live.tagName !== next.tagName) return false
  const scrolls = collectScrollSnapshots(live)
  live.innerHTML = next.innerHTML
  if (copyAttributes) copyPlainAttributes(live, next)
  rerunContainerScripts(live)
  restoreScrollSnapshots(live, scrolls)
  return true
}

/** 画板占位标题：随页面名走，但属于画板 chrome，只能改文本不能重建节点。 */
const BOARD_TITLE_SELECTOR = '.lcoder-inf-board-title'

/**
 * 无限画布画板的原地更新：只换缩放层正文，section 的 left/top、data-selected、
 * 画板头与画框节点全部保持原引用；标题文本变化时只同步 textContent。
 * @param live - 当前画板 section。
 * @param next - 新版本同页画板 section。
 * @returns 非画板路径返回 undefined；否则返回该页是否发生改动。
 */
function patchBoardContent(live: Element, next: Element): boolean | undefined {
  const liveScaler = boardScalerOf(live)
  const nextScaler = boardScalerOf(next)
  if (liveScaler === undefined || nextScaler === undefined) return undefined
  const liveTitle = live.querySelector(BOARD_TITLE_SELECTOR)
  const nextTitle = next.querySelector(BOARD_TITLE_SELECTOR)
  const titleChanged = liveTitle !== null && nextTitle !== null && liveTitle.textContent !== nextTitle.textContent
  const contentChanged = !samePageContent(live, next)
  if (!contentChanged && !titleChanged) return false
  if (titleChanged) liveTitle.textContent = nextTitle.textContent
  if (contentChanged && !patchContainerContent(liveScaler, nextScaler, false)) return undefined
  return true
}

/**
 * 把整份新 HTML 原地热更新到当前文档；不经过 IPC，纯 DOM 操作。
 *
 * 安全回退：画布布局变化、模板页增删、单页没有稳定正文容器、解析失败时
 * 返回 `{ applied:false }`，由主进程回退整页 loadURL。
 * @param doc - 当前画布文档。
 * @param nextHtml - 新版本完整 HTML。
 * @returns 是否应用成功与本轮实际替换的页数。
 */
export function applyHotPatchHtml(doc: Document, nextHtml: string): { applied: boolean; patchedPages: number } {
  const failure = { applied: false, patchedPages: 0 }
  try {
    const nextDoc = new DOMParser().parseFromString(nextHtml, 'text/html')
    const liveBody = doc.body
    const nextBody = nextDoc.body
    const liveLayout = liveBody.getAttribute('data-canvas-layout') ?? ''
    const nextLayout = nextBody.getAttribute('data-canvas-layout') ?? ''
    if (liveLayout !== nextLayout) return failure

    const liveSections = pageSectionsOf(liveBody)
    const nextSections = pageSectionsOf(nextBody)
    const targets: Array<{ readonly live: Element; readonly next: Element }> = []
    if (liveSections.length > 0 || nextSections.length > 0) {
      const liveIds = liveSections.map(pageIdOfSection).sort()
      const nextIds = nextSections.map(pageIdOfSection).sort()
      if (liveIds.length !== nextIds.length) return failure
      if (liveIds.some((pageId, index) => pageId !== nextIds[index])) return failure
      const nextById = new Map(nextSections.map(section => [pageIdOfSection(section), section]))
      for (const live of liveSections) {
        const next = nextById.get(pageIdOfSection(live))
        if (next === undefined) return failure
        targets.push({ live, next })
      }
    } else {
      const liveRoot = stableSinglePageRoot(liveBody)
      const nextRoot = stableSinglePageRoot(nextBody)
      if (liveRoot === undefined || nextRoot === undefined) return failure
      if (liveRoot.tagName !== nextRoot.tagName) return failure
      targets.push({ live: liveRoot, next: nextRoot })
    }

    syncBodyAttributes(doc, nextDoc)
    syncHeadStyles(doc, nextDoc)

    let patchedPages = 0
    for (const target of targets) {
      const boardPatch = patchBoardContent(target.live, target.next)
      if (boardPatch === false) continue
      if (boardPatch === true) {
        patchedPages += 1
        continue
      }
      if (samePageContent(target.live, target.next)) continue
      if (!patchContainerContent(target.live, target.next)) return failure
      patchedPages += 1
    }

    // 热更新可能换掉整段节点树：元素与样式事实缓存全部作废，按新 DOM 重新解析。
    overlayTargets = new Map()
    overlayFactsCache.clear()
    if (overlayDoc === doc) syncEditingOverlays(doc)
    syncRulerAfterHotPatch(doc)
    const flashPaths = lastHighlightDomPaths.length > 0
      ? lastHighlightDomPaths
      : overlayPaths.length > 0 ? overlayPaths : recentEditingDomPaths
    flashUpdatedOverlays(doc, flashPaths)
    if (lastHighlightDomPaths.length === 0 && overlayPaths.length === 0) recentEditingDomPaths = []
    return { applied: true, patchedPages }
  } catch {
    return failure
  }
}

/** 当前是否处于 Alt 点选态：宿主下发过状态时以宿主键盘为准，独立预览才用本地按键。 */
function altActive(): boolean {
  return hostAltPressed ?? altHeld
}

/**
 * 应用宿主下发的 Alt 状态：准星、悬停高亮与标尺立刻跟随，鼠标静止不动也要刷新。
 * 松开 Alt 只撤临时点选效果，已选锚点的 #N 常驻标记保持不动。
 * @param pressed - 工作室窗口里是否按住 Alt。
 */
function applyHostAlt(pressed: boolean): void {
  hostAltPressed = pressed
  if (!pressed) resetStepSelection()
  syncPickerCursor()
  if (pressed) highlightPointerTarget()
  else if (!selectionMode) clearHighlight()
  syncRuler()
}

/** 用最后指向的元素补一次悬停高亮；鼠标没动过或元素已被换掉时不做事。 */
function highlightPointerTarget(): void {
  const target = pointerTarget
  if (target === undefined || !target.isConnected || target === highlighted) return
  setHighlight(target)
}

function onOver(event: MouseEvent): void {
  const target = event.target
  if (!(target instanceof HTMLElement)) return
  // 指针指向一直记着：Alt 由宿主转发按下时，鼠标通常完全静止。
  const movedToNewElement = target !== pointerTarget
  pointerTarget = target
  if (movedToNewElement) resetStepSelection()
  if (target === highlighted) return
  if (!altActive() && !selectionMode) return
  setHighlight(target)
  syncRuler()
}

function onOut(event: MouseEvent): void {
  const next = event.relatedTarget
  // 指针离开窗口后不再算悬停目标，避免按 Alt 时点亮一个早就没指向的元素。
  if (!(next instanceof Node)) pointerTarget = undefined
  if (highlighted !== undefined && next instanceof Node && highlighted.contains(next)) return
  clearHighlight()
}

/** Alt 键或持久选择模式下点击算一次选中；普通点击放行给原型。 */
function isSelectionClick(event: MouseEvent): boolean {
  return event.altKey || altActive() || selectionMode
}

/**
 * 选择态准星光标：Alt 按住或选择模式开启时注入样式并点亮根属性，退出后只撤属性。
 * 样式元素挂在 documentElement 上，原型重写 body 也不会丢。
 */
function syncPickerCursor(): void {
  const root = document.documentElement
  if (!altActive() && !selectionMode) {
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
  if (highlighted !== undefined && (altActive() || selectionMode)) {
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      stepUp()
      return
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      stepDown()
      return
    }
  }
  if (event.key !== 'Alt') return
  altHeld = true
  syncPickerCursor()
  // Alt 是选择元素的修饰键：按键本身不交给窗口，避免弹出原生菜单栏抢走焦点。
  event.preventDefault()
  // 指针已经停在元素上时按下 Alt：不用等下一次 mouseover，立刻高亮并出标尺。
  highlightPointerTarget()
  syncRuler()
}

function onKeyUp(event: KeyboardEvent): void {
  if (event.key !== 'Alt') return
  event.preventDefault()
  altHeld = false
  resetStepSelection()
  syncPickerCursor()
  if (!selectionMode) clearHighlight()
  syncRuler()
}

/** Alt+Tab 等切换窗口可能收不到 keyup，失焦时重置按键态与高亮。 */
function onBlur(): void {
  altHeld = false
  resetStepSelection()
  syncPickerCursor()
  if (!selectionMode) clearHighlight()
  syncRuler()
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
  // 键盘扩选出的外层容器才是点击目标，不把原始叶子节点报上去。
  const reported = steppedByKeyboard && highlighted !== undefined && highlighted.contains(target)
    ? highlighted
    : target
  // Shift+点击一步全选同类；普通 Alt 点击只报当前元素并附同类数量。
  if (event.shiftKey) {
    const similar = findSimilarElements(reported)
    if (similar.length > 1) {
      reportSimilar(similar)
      resetStepSelection()
      return
    }
  }
  // report 内部先撤蓝色描边再上报，截图回来后才恢复高亮。
  report(reported)
  resetStepSelection()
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
  syncRuler()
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
  window.addEventListener('scroll', syncActiveOverlays, true)
  window.addEventListener('resize', syncActiveOverlays)
  window.addEventListener('scroll', syncRuler, true)
  window.addEventListener('resize', syncRuler)
  window.addEventListener('error', onWindowError)
  window.addEventListener('unhandledrejection', onUnhandledRejection)
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install, { once: true })
else install()
