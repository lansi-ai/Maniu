/**
 * 原型画布的 DOM 视觉体检：只看已经渲染出来的硬伤，不猜业务。
 *
 * 四条规则都刻意压低误报：没有直接文本的元素不判对比度，渐变背景不判对比度，
 * 横向滚动容器与省略号截断不判溢出，遮挡必须同时满足尺寸与面积占比。
 * 本模块只读 DOM，不写页面；红框由 preload 按体检结果另行绘制。
 */
import type {
  PrototypeSelectionRect,
  PrototypeVisualAuditIssue,
  PrototypeVisualAuditResult,
} from './contract.ts'

/** 截图与红框外扩的像素；与点选截图保持一致。 */
const AUDIT_PADDING = 24
/** 单次体检最多报几条：够指出主次，又不会把对话塞满。 */
const MAX_AUDIT_ISSUES = 4
/** 运行时报错最多留几条。 */
const MAX_RUNTIME_ERRORS = 5
/** 小字号文字的最低对比度；数字比 WCAG AA 的 4.5 宽松，只抓「明显看不见」。 */
const SMALL_TEXT_CONTRAST = 2.6
/** 大字或粗体的最低对比度。 */
const LARGE_TEXT_CONTRAST = 2.2
/** 大字判定：18px 以上，或 14px 以上的粗体。 */
const LARGE_TEXT_PX = 18
const BOLD_TEXT_PX = 14
const BOLD_WEIGHT = 700
/** 遮挡判定：交集至少 12×10，且覆盖文本面积 20%。 */
const MIN_OVERLAP_WIDTH = 12
const MIN_OVERLAP_HEIGHT = 10
const MIN_OVERLAP_COVERAGE = 0.2
/** 溢出容差：滚动差或右边界超出 6px 以内当作亚像素误差。 */
const OVERFLOW_TOLERANCE = 6
/** 元素透明度低于这个值视为不可见。 */
const INVISIBLE_OPACITY = 0.1
const MAX_CSS_CHARS = 400
const MAX_ERROR_CHARS = 300

const INTERACTIVE_SELECTOR = [
  'a[href]', 'button', 'input', 'select', 'textarea', 'summary',
  '[role="button"]', '[role="link"]', '[role="tab"]', '[role="switch"]', '[role="checkbox"]',
  '[onclick]', '[tabindex]',
].join(',')

/** 模板画布的设备外壳与画框：只是预览容器，不参与体检。 */
const CANVAS_WRAPPER_CLASSES = new Set([
  'lcoder-phone', 'lcoder-desktop', 'lcoder-canvas', 'lcoder-inf-scaler', 'lcoder-inf-frame',
])
/** 设备正文容器：块级溢出检查从这里起算。 */
const CANVAS_BODY_CLASSES = new Set(['lcoder-phone-body', 'lcoder-desktop-body'])
/** 宿主自己注入的提示条、对比角标与体检红框不参与体检。 */
const CHROME_SELECTOR = [
  '[data-lcoder-canvas-chrome]',
  '[data-testid="prototype-preview-hint"]',
  '[data-testid="prototype-compare-badge"]',
  '[data-testid="prototype-compare-resize-handle"]',
  '[data-testid="lcoder-audit-mark"]',
  '[data-lcoder-audit-mark]',
].join(',')

/** 页面运行时报错；换页时由 preload 清空。 */
let runtimeErrors: string[] = []

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function safeName(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]/g, '')
}

/** 元素的单段标识：标签、可选 id、首个 class 与在兄弟元素中的 nth-child。 */
function segmentOf(element: Element): string {
  const tag = element.tagName.toLowerCase()
  const id = safeName(element.getAttribute('id') ?? '')
  const firstClass = safeName((element.getAttribute('class') ?? '').trim().split(/\s+/)[0] ?? '')
  const parent = element.parentElement
  const nth = parent === null ? 1 : Array.from(parent.children).indexOf(element) + 1
  return `${tag}${id === '' ? '' : `#${id}`}${firstClass === '' ? '' : `.${firstClass}`}:nth-child(${String(nth)})`
}

function isCanvasWrapper(element: Element): boolean {
  if (element.hasAttribute('data-lcoder-canvas-chrome')) return true
  for (const name of element.classList) {
    if (CANVAS_WRAPPER_CLASSES.has(name)) return true
  }
  return false
}

function isCanvasBody(element: Element): boolean {
  for (const name of element.classList) {
    if (CANVAS_BODY_CLASSES.has(name)) return true
  }
  return false
}

/** 元素向上最近的模板页 section；元素本身是 section 时返回自身。 */
function templateSectionOf(element: Element): Element | null {
  let current: Element | null = element
  while (current !== null) {
    const tag = current.tagName.toLowerCase()
    if (tag === 'section' && current.hasAttribute('data-tpl-page-id')) return current
    if (tag === 'body' || tag === 'html') return null
    current = current.parentElement
  }
  return null
}

function sectionInnerPath(element: Element, section: Element): string {
  const parts: string[] = []
  let current: Element | null = element
  while (current !== null && current !== section) {
    if (isCanvasBody(current)) break
    if (!isCanvasWrapper(current)) parts.unshift(segmentOf(current))
    current = current.parentElement
  }
  return parts.join(' > ')
}

/**
 * 从 body（不含 html）到元素的 DOM 路径；模板壳内只保留页内短路径。
 * 与 `prototype-preview-preload.ts` 上报的路径口径一致，审计标注才能命中原元素。
 * @param element - 目标元素。
 * @returns DOM 路径。
 */
export function prototypeDomPathOf(element: Element): string {
  const section = templateSectionOf(element)
  if (section !== null) {
    const pageId = (section.getAttribute('data-tpl-page-id') ?? '').trim()
    if (pageId !== '') {
      const root = `section[data-tpl-page-id="${pageId}"]`
      if (element === section) return root
      const inner = sectionInnerPath(element, section)
      return inner === '' ? root : `${root} > ${inner}`
    }
  }
  const parts: string[] = []
  let current: Element | null = element
  while (current !== null) {
    const tag = current.tagName.toLowerCase()
    if (tag === 'html') break
    parts.unshift(segmentOf(current))
    if (tag === 'body') break
    current = current.parentElement
  }
  return parts.join(' > ')
}

/** 记录一条运行时报错；超过上限时丢弃最旧的一条。 */
export function recordVisualAuditRuntimeError(message: string): void {
  const clean = message.trim().slice(0, MAX_ERROR_CHARS)
  if (clean === '') return
  runtimeErrors = [...runtimeErrors, clean].slice(-MAX_RUNTIME_ERRORS)
}

/** 换页或重载时清空运行时报错，避免旧页错误算到新页头上。 */
export function clearVisualAuditRuntimeErrors(): void {
  runtimeErrors = []
}

/** 当前留存的运行时报错；测试与诊断用。 */
export function visualAuditRuntimeErrors(): readonly string[] {
  return runtimeErrors
}

interface Rgba {
  readonly r: number
  readonly g: number
  readonly b: number
  readonly a: number
}

/** 解析 `rgb()` / `rgba()` / `#rgb` 颜色；解析不了时为空。 */
function parseColor(input: string): Rgba | undefined {
  const value = input.trim().toLowerCase()
  if (value === '' || value === 'transparent') return { r: 0, g: 0, b: 0, a: 0 }
  const hex = /^#([0-9a-f]{3,8})$/i.exec(value)
  if (hex !== null) {
    const digits = hex[1] ?? ''
    if (digits.length === 3 || digits.length === 4) {
      const [r, g, b, a] = digits.split('').map(char => parseInt(`${char}${char}`, 16))
      return { r: r ?? 0, g: g ?? 0, b: b ?? 0, a: a === undefined ? 1 : a / 255 }
    }
    if (digits.length === 6 || digits.length === 8) {
      const r = parseInt(digits.slice(0, 2), 16)
      const g = parseInt(digits.slice(2, 4), 16)
      const b = parseInt(digits.slice(4, 6), 16)
      const a = digits.length === 8 ? parseInt(digits.slice(6, 8), 16) / 255 : 1
      return { r, g, b, a }
    }
    return undefined
  }
  const fn = /^rgba?\(([^)]+)\)$/.exec(value)
  if (fn === null) return undefined
  const parts = (fn[1] ?? '').split(/[\s,/]+/).filter(part => part !== '')
  if (parts.length < 3) return undefined
  const channel = (part: string): number => part.endsWith('%')
    ? Math.round((parseFloat(part) / 100) * 255)
    : Math.round(parseFloat(part))
  const alpha = parts[3] === undefined
    ? 1
    : parts[3].endsWith('%') ? parseFloat(parts[3]) / 100 : parseFloat(parts[3])
  const [r, g, b] = parts.slice(0, 3).map(channel)
  if (r === undefined || g === undefined || b === undefined || !Number.isFinite(alpha)) return undefined
  return { r, g, b, a: Math.min(1, Math.max(0, alpha)) }
}

/** 把上层颜色按 alpha 叠到下层。 */
function compositeOver(top: Rgba, bottom: Rgba): Rgba {
  const a = top.a + bottom.a * (1 - top.a)
  if (a <= 0) return { r: 0, g: 0, b: 0, a: 0 }
  const mix = (topChannel: number, bottomChannel: number): number =>
    Math.round((topChannel * top.a + bottomChannel * bottom.a * (1 - top.a)) / a)
  return { r: mix(top.r, bottom.r), g: mix(top.g, bottom.g), b: mix(top.b, bottom.b), a }
}

/** 相对亮度。 */
function luminance(color: Rgba): number {
  const channel = (value: number): number => {
    const scaled = value / 255
    return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b)
}

/** 两色对比度；前景带透明度时先叠到背景上。 */
function contrastRatio(foreground: Rgba, background: Rgba): number {
  const solidForeground = compositeOver(foreground, background)
  const l1 = luminance(solidForeground)
  const l2 = luminance(background)
  const lighter = Math.max(l1, l2)
  const darker = Math.min(l1, l2)
  return (lighter + 0.05) / (darker + 0.05)
}

/** 元素是否被隐藏、透明或没有尺寸。 */
function isVisible(element: Element): boolean {
  const style = window.getComputedStyle(element)
  if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false
  const opacity = Number.parseFloat(style.opacity)
  if (Number.isFinite(opacity) && opacity < INVISIBLE_OPACITY) return false
  const rect = element.getBoundingClientRect()
  return rect.width > 0 && rect.height > 0
}

/** 命中宿主注入的提示条、画布外壳或体检红框时跳过。 */
function isChrome(element: Element): boolean {
  if (element.closest(CHROME_SELECTOR) !== null) return true
  let current: Element | null = element
  while (current !== null) {
    if (isCanvasWrapper(current)) return true
    if (current.tagName.toLowerCase() === 'body') return false
    current = current.parentElement
  }
  return false
}

/** 元素自身是否有直接可见文本节点（不从子元素继承）。 */
function hasDirectText(element: Element): boolean {
  for (const node of element.childNodes) {
    if (node.nodeType === Node.TEXT_NODE && (node.textContent ?? '').trim() !== '') return true
  }
  return false
}

/** 元素自身直接文本的拼接，用于检测独立出现的 undefined/NaN。 */
function directTextOf(element: Element): string {
  let text = ''
  for (const node of element.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) text += node.textContent ?? ''
  }
  return text.trim()
}

/** 从元素自身向上合成纯色背景；遇到渐变或图片背景直接放弃该元素。 */
function backgroundOf(element: Element): Rgba | undefined {
  const layers: Rgba[] = []
  let current: Element | null = element
  while (current !== null) {
    const style = window.getComputedStyle(current)
    if (style.backgroundImage !== '' && style.backgroundImage !== 'none') return undefined
    const parsed = parseColor(style.backgroundColor)
    if (parsed !== undefined && parsed.a > 0) {
      layers.push(parsed)
      if (parsed.a >= 1) break
    }
    current = current.parentElement
  }
  let color: Rgba = { r: 255, g: 255, b: 255, a: 1 }
  for (let index = layers.length - 1; index >= 0; index -= 1) {
    const layer = layers[index]
    if (layer !== undefined) color = compositeOver(layer, color)
  }
  return color
}

function styleSummary(element: Element, extra: readonly string[] = []): string {
  const style = window.getComputedStyle(element)
  const lines = [
    `color: ${style.color}`,
    `background-color: ${style.backgroundColor}`,
    `font-size: ${style.fontSize}`,
    `font-weight: ${style.fontWeight}`,
    `position: ${style.position}`,
    `overflow: ${style.overflow}`,
    ...extra,
  ]
  return lines.join('; ').slice(0, MAX_CSS_CHARS)
}

/** 视口矩形取整；宽高为 0 时为空。 */
function rectOf(element: Element): PrototypeSelectionRect | undefined {
  const rect = element.getBoundingClientRect()
  const width = Math.round(rect.width)
  const height = Math.round(rect.height)
  if (width <= 0 || height <= 0) return undefined
  return { x: Math.round(rect.left), y: Math.round(rect.top), width, height }
}

/** 判断元素是否落在体检范围内：空范围代表整页，否则要求自身或祖先在范围内。 */
function inScope(element: Element, scope: ReadonlySet<string>): boolean {
  if (scope.size === 0) return true
  let current: Element | null = element
  while (current !== null) {
    if (scope.has(prototypeDomPathOf(current))) return true
    if (current.tagName.toLowerCase() === 'body') return false
    current = current.parentElement
  }
  return false
}

/** 大字或粗体的判定。 */
function isLargeText(style: CSSStyleDeclaration): boolean {
  const size = Number.parseFloat(style.fontSize)
  const weight = Number.parseInt(style.fontWeight, 10)
  const bold = Number.isFinite(weight) && weight >= BOLD_WEIGHT
  return size >= LARGE_TEXT_PX || (bold && size >= BOLD_TEXT_PX)
}

/**
 * 低对比度：可见、带直接文本、背景是纯色，且低于对应字号阈值。
 * @param scope - 体检范围。
 * @returns 问题列表。
 */
function lowContrastIssues(scope: ReadonlySet<string>): PrototypeVisualAuditIssue[] {
  const issues: PrototypeVisualAuditIssue[] = []
  for (const element of document.querySelectorAll<HTMLElement>('body *')) {
    if (!hasDirectText(element) || !inScope(element, scope) || isChrome(element) || !isVisible(element)) continue
    const style = window.getComputedStyle(element)
    const background = backgroundOf(element)
    if (background === undefined) continue
    const foreground = parseColor(style.color)
    if (foreground === undefined) continue
    const ratio = contrastRatio(foreground, background)
    const threshold = isLargeText(style) ? LARGE_TEXT_CONTRAST : SMALL_TEXT_CONTRAST
    if (!Number.isFinite(ratio) || ratio >= threshold) continue
    const rect = rectOf(element)
    issues.push({
      kind: 'low-contrast',
      message: `文字对比度不足（${ratio.toFixed(1)}:1），低于 ${threshold.toFixed(1)}:1 的可读下限`,
      domPath: prototypeDomPathOf(element),
      css: styleSummary(element, [`background-image: ${style.backgroundImage}`]),
      ...(rect === undefined ? {} : { rect }),
    })
  }
  return issues
}

/**
 * 遮挡：绝对/固定定位的可见交互元素压住了可见文本元素。
 * 文本必须同时满足交集尺寸与面积占比，避免描边、图标擦边误报。
 * @param scope - 体检范围。
 * @returns 问题列表。
 */
function overlapIssues(scope: ReadonlySet<string>): PrototypeVisualAuditIssue[] {
  const issues: PrototypeVisualAuditIssue[] = []
  const textElements: Element[] = []
  for (const element of document.querySelectorAll<HTMLElement>('body *')) {
    if (hasDirectText(element) && inScope(element, scope) && !isChrome(element) && isVisible(element)) {
      textElements.push(element)
    }
  }
  for (const element of document.querySelectorAll<HTMLElement>(INTERACTIVE_SELECTOR)) {
    if (!inScope(element, scope) || isChrome(element) || !isVisible(element)) continue
    const style = window.getComputedStyle(element)
    if (style.position !== 'absolute' && style.position !== 'fixed') continue
    const box = element.getBoundingClientRect()
    for (const text of textElements) {
      if (element.contains(text) || text.contains(element)) continue
      const other = text.getBoundingClientRect()
      const width = Math.min(box.right, other.right) - Math.max(box.left, other.left)
      const height = Math.min(box.bottom, other.bottom) - Math.max(box.top, other.top)
      if (width < MIN_OVERLAP_WIDTH || height < MIN_OVERLAP_HEIGHT) continue
      const textArea = other.width * other.height
      if (textArea <= 0 || (width * height) / textArea < MIN_OVERLAP_COVERAGE) continue
      const rect = rectOf(text)
      issues.push({
        kind: 'overlap',
        message: `控件遮挡文字：${element.tagName.toLowerCase()} 与文本交集 ${Math.round(width)}×${Math.round(height)}px`,
        domPath: prototypeDomPathOf(text),
        css: styleSummary(text, [`overlap-with: ${prototypeDomPathOf(element)}`]),
        ...(rect === undefined ? {} : { rect }),
      })
    }
  }
  return issues
}

/** 体检正文容器：优先激活模板页，其次设备正文，最后整页 body。 */
function auditContainers(): Element[] {
  const pages = [...document.querySelectorAll<HTMLElement>('section[data-tpl-page-id]')].filter(isVisible)
  if (pages.length > 0) return pages
  const bodies = [...document.querySelectorAll<HTMLElement>('.lcoder-phone-body, .lcoder-desktop-body')].filter(isVisible)
  return bodies.length > 0 ? bodies : [document.body]
}

/** 横向滚动容器、省略号截断与不可见元素不判溢出。 */
function overflowExempt(style: CSSStyleDeclaration): boolean {
  if (style.overflowX === 'auto' || style.overflowX === 'scroll') return true
  if (style.overflow === 'auto' || style.overflow === 'scroll') return true
  if (style.textOverflow === 'ellipsis') return true
  return false
}

/** 元素是否位于一个可横向滚动的祖先里；滚动容器里的超宽内容是有意为之。 */
function insideHorizontalScroller(element: Element): boolean {
  let current = element.parentElement
  while (current !== null) {
    const style = window.getComputedStyle(current)
    if (style.overflowX === 'auto' || style.overflowX === 'scroll') return true
    if (style.overflow === 'auto' || style.overflow === 'scroll') return true
    if (current.tagName.toLowerCase() === 'body') return false
    current = current.parentElement
  }
  return false
}

/**
 * 溢出：可见块级内容的滚动宽或右边界明显超出容器。
 * @param scope - 体检范围。
 * @returns 问题列表。
 */
function overflowIssues(scope: ReadonlySet<string>): PrototypeVisualAuditIssue[] {
  const issues: PrototypeVisualAuditIssue[] = []
  const seen = new Set<Element>()
  for (const container of auditContainers()) {
    for (const element of container.querySelectorAll<HTMLElement>('*')) {
      if (seen.has(element) || !inScope(element, scope) || isChrome(element) || !isVisible(element)) continue
      const style = window.getComputedStyle(element)
      if (style.display === 'inline' || style.position === 'fixed') continue
      if (overflowExempt(style) || insideHorizontalScroller(element)) continue
      const scrollDelta = element.scrollWidth - element.clientWidth
      const box = element.getBoundingClientRect()
      const parent = element.parentElement
      const parentBox = parent === null ? undefined : parent.getBoundingClientRect()
      // 父级没有布局宽度时不拿 0 当容器边界，避免把正常元素全判成溢出。
      const rightDelta = parentBox === undefined || parentBox.width <= 0 ? 0 : box.right - parentBox.right
      const delta = Math.max(scrollDelta, rightDelta)
      if (delta <= OVERFLOW_TOLERANCE) continue
      seen.add(element)
      const rect = rectOf(element)
      issues.push({
        kind: 'overflow',
        message: `内容横向溢出（超出 ${Math.round(delta)}px）`,
        domPath: prototypeDomPathOf(element),
        css: styleSummary(element, [`scroll-width: ${String(element.scrollWidth)}`, `client-width: ${String(element.clientWidth)}`]),
        ...(rect === undefined ? {} : { rect }),
      })
    }
  }
  return issues
}

/**
 * 运行时错误：preload 汇总的脚本报错，以及页面上独立出现的 undefined / NaN / [object Object]。
 * @returns 问题列表。
 */
function runtimeErrorIssues(): PrototypeVisualAuditIssue[] {
  const issues: PrototypeVisualAuditIssue[] = []
  for (const message of runtimeErrors) {
    issues.push({
      kind: 'runtime-error',
      message: `页面脚本报错：${message}`,
      domPath: 'body',
      css: 'runtime-error',
    })
  }
  for (const element of document.querySelectorAll<HTMLElement>('body *')) {
    if (isChrome(element) || !isVisible(element)) continue
    const text = directTextOf(element)
    if (text !== 'undefined' && text !== 'NaN' && text !== '[object Object]') continue
    const rect = rectOf(element)
    issues.push({
      kind: 'runtime-error',
      message: `页面文本出现独立的 ${text}`,
      domPath: prototypeDomPathOf(element),
      css: styleSummary(element),
      ...(rect === undefined ? {} : { rect }),
    })
  }
  return issues
}

/** 按类别与 DOM 路径去重，最多保留 MAX_AUDIT_ISSUES 条。 */
function dedupeIssues(issues: readonly PrototypeVisualAuditIssue[]): PrototypeVisualAuditIssue[] {
  const seen = new Set<string>()
  const unique: PrototypeVisualAuditIssue[] = []
  for (const issue of issues) {
    const key = `${issue.kind}:${issue.domPath}:${issue.message}`
    if (seen.has(key)) continue
    seen.add(key)
    unique.push(issue)
    if (unique.length >= MAX_AUDIT_ISSUES) break
  }
  return unique
}

/** 计算问题矩形的并集，外扩 24px 后裁剪到视口。 */
function unionRectOf(issues: readonly PrototypeVisualAuditIssue[]): PrototypeSelectionRect | undefined {
  const rects = issues
    .map(issue => issue.rect)
    .filter((rect): rect is PrototypeSelectionRect => rect !== undefined)
  if (rects.length === 0) return undefined
  const left = Math.min(...rects.map(rect => rect.x))
  const top = Math.min(...rects.map(rect => rect.y))
  const right = Math.max(...rects.map(rect => rect.x + rect.width))
  const bottom = Math.max(...rects.map(rect => rect.y + rect.height))
  const viewportWidth = Math.max(0, window.innerWidth)
  const viewportHeight = Math.max(0, window.innerHeight)
  const x = Math.max(0, Math.floor(left - AUDIT_PADDING))
  const y = Math.max(0, Math.floor(top - AUDIT_PADDING))
  const maxX = Math.min(viewportWidth, Math.ceil(right + AUDIT_PADDING))
  const maxY = Math.min(viewportHeight, Math.ceil(bottom + AUDIT_PADDING))
  const width = maxX - x
  const height = maxY - y
  if (width <= 0 || height <= 0) return undefined
  return { x, y, width, height }
}

/**
 * 跑一次整页或指定范围的 DOM 视觉体检。
 * @param scopePaths - 只检查这些 DOM 路径的子树；空数组或未传检查整页。
 * @returns 去重后的问题与矩形并集。
 */
export function runPrototypeVisualAudit(scopePaths?: readonly string[]): PrototypeVisualAuditResult {
  const scope = new Set(
    (scopePaths ?? [])
      .filter((path): path is string => typeof path === 'string' && path.trim() !== '')
      .map(path => path.slice(0, 2000)),
  )
  const issues = dedupeIssues([
    ...lowContrastIssues(scope),
    ...overlapIssues(scope),
    ...overflowIssues(scope),
    ...runtimeErrorIssues(),
  ])
  const unionRect = unionRectOf(issues)
  return {
    issues,
    ...(unionRect === undefined ? {} : { unionRect }),
  }
}

/**
 * 校验从渲染进程回传的体检结果；非法字段整条丢弃。
 * @param value - `executeJavaScript` 的返回值。
 * @returns 收紧后的结果；形状不对时为空。
 */
export function parseVisualAuditResult(value: unknown): PrototypeVisualAuditResult | undefined {
  if (!isRecord(value) || !Array.isArray(value.issues)) return undefined
  const issues: PrototypeVisualAuditIssue[] = []
  for (const item of value.issues) {
    if (!isRecord(item)) continue
    const kind = item.kind
    if (kind !== 'low-contrast' && kind !== 'overlap' && kind !== 'overflow' && kind !== 'runtime-error') continue
    if (typeof item.message !== 'string' || item.message.trim() === '') continue
    if (typeof item.domPath !== 'string' || item.domPath.trim() === '') continue
    const rect = isRecord(item.rect) && typeof item.rect.x === 'number' && typeof item.rect.y === 'number'
      && typeof item.rect.width === 'number' && typeof item.rect.height === 'number'
      && Number.isFinite(item.rect.x) && Number.isFinite(item.rect.y)
      && Number.isFinite(item.rect.width) && Number.isFinite(item.rect.height)
      ? { x: item.rect.x, y: item.rect.y, width: item.rect.width, height: item.rect.height }
      : undefined
    issues.push({
      kind,
      message: item.message.trim().slice(0, 400),
      domPath: item.domPath.slice(0, 2000),
      ...(typeof item.css === 'string' && item.css !== '' ? { css: item.css.slice(0, MAX_CSS_CHARS) } : {}),
      ...(rect === undefined ? {} : { rect }),
    })
    if (issues.length >= MAX_AUDIT_ISSUES) break
  }
  const unionRect = isRecord(value.unionRect)
    && typeof value.unionRect.x === 'number' && typeof value.unionRect.y === 'number'
    && typeof value.unionRect.width === 'number' && typeof value.unionRect.height === 'number'
    && Number.isFinite(value.unionRect.x) && Number.isFinite(value.unionRect.y)
    && Number.isFinite(value.unionRect.width) && Number.isFinite(value.unionRect.height)
    ? { x: value.unionRect.x, y: value.unionRect.y, width: value.unionRect.width, height: value.unionRect.height }
    : undefined
  return {
    issues,
    ...(unionRect === undefined ? {} : { unionRect }),
  }
}
