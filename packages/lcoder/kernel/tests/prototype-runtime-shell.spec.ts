/** 运行时外壳与双端装配：幂等注入、主题/端切换/Toast 行为、CSS 作用域、脚本隔离与双端校验。 */
import { runInNewContext, runInContext, createContext, Script } from 'node:vm'

import { describe, expect, it } from 'vitest'

import { validatePrototypeHtml } from '../src/prototype/quality.js'
import { assembleDualPortalHtml, injectPrototypeRuntimeShell } from '../src/prototype/runtime-shell.js'

interface FakeClassList {
  add(name: string): void
  remove(name: string): void
  contains(name: string): boolean
}

interface FakeStyle {
  display: string
  removeProperty(name: string): void
}

type FakeListener = (event?: unknown) => void

interface FakeElement {
  readonly classList: FakeClassList
  readonly style: FakeStyle
  hidden: boolean
  textContent: string
  innerText: string
  className: string
  tagName: string
  scrollWidth: number
  /** 模拟布局：0 表示 iframe 还没拿到尺寸，Chrome 这时会把 `innerText` 退化成 `textContent`。 */
  rects: number
  /** `getBoundingClientRect` 的返回值；窄列表格用例按它给单元格布局尺寸。 */
  rect: { readonly left: number; readonly right: number; readonly width: number; readonly height: number }
  readonly children: FakeElement[]
  readonly attributes: Map<string, string>
  readonly listeners: Map<string, readonly FakeListener[]>
  parentNode: FakeElement | null
  innerHTML: string
  appendChild(child: FakeElement): void
  insertBefore(child: FakeElement, reference: FakeElement | null): void
  removeChild(child: FakeElement): void
  setAttribute(name: string, value: string): void
  getAttribute(name: string): string | null
  removeAttribute(name: string): void
  addEventListener(type: string, listener: FakeListener): void
  getClientRects(): { readonly length: number }
  getBoundingClientRect(): { readonly left: number; readonly right: number; readonly width: number; readonly height: number }
}

/** 只实现外壳脚本用到的 DOM 表面。 */
function fakeElement(): FakeElement {
  const names = new Set<string>()
  const classList: FakeClassList = {
    add: (name) => { names.add(name) },
    remove: (name) => { names.delete(name) },
    contains: name => names.has(name),
  }
  const style: FakeStyle = {
    display: '',
    removeProperty: (name) => {
      if (name === 'display') style.display = ''
    },
  }
  const attributes = new Map<string, string>()
  const listeners = new Map<string, FakeListener[]>()
  const element: FakeElement = {
    classList,
    style,
    hidden: false,
    textContent: '',
    innerText: '',
    className: '',
    tagName: 'DIV',
    scrollWidth: 0,
    rects: 1,
    rect: { left: 0, right: 0, width: 0, height: 0 },
    children: [],
    attributes,
    listeners,
    parentNode: null,
    innerHTML: '',
    appendChild: (child) => {
      child.parentNode = element
      element.children.push(child)
    },
    insertBefore: (child, reference) => {
      child.parentNode = element
      const at = reference === null ? -1 : element.children.indexOf(reference)
      if (at < 0) element.children.push(child)
      else element.children.splice(at, 0, child)
    },
    removeChild: (child) => {
      const at = element.children.indexOf(child)
      if (at >= 0) element.children.splice(at, 1)
      child.parentNode = null
    },
    setAttribute: (name, value) => { attributes.set(name, value) },
    getAttribute: name => attributes.get(name) ?? null,
    removeAttribute: (name) => { attributes.delete(name) },
    addEventListener: (type, listener) => {
      const list = listeners.get(type)
      if (list === undefined) listeners.set(type, [listener])
      else list.push(listener)
    },
    getClientRects: () => ({ length: element.rects }),
    getBoundingClientRect: () => element.rect,
  }
  return element
}

/**
 * 在元素树里按完整类名查找节点。
 * @param node - 根节点。
 * @param className - 单个类名。
 * @returns 命中的第一个节点。
 */
function findByClass(node: FakeElement, className: string): FakeElement | undefined {
  if (node.className.split(/\s+/).includes(className)) return node
  for (const child of node.children) {
    const found = findByClass(child, className)
    if (found !== undefined) return found
  }
  return undefined
}

/** 弹窗 API 的入参，供测试直接调用全局函数。 */
interface ShellOverlayOptions {
  readonly title?: string
  readonly subtitle?: string
  readonly bodyHtml?: string
  readonly primaryLabel?: string
  readonly secondaryLabel?: string
  readonly onPrimary?: () => boolean | undefined
  readonly onSecondary?: () => boolean | undefined
}

interface FakeDocumentElement {
  readonly attributes: Map<string, string>
  readonly classList: FakeClassList
  scrollWidth: number
  clientWidth: number
  setAttribute(name: string, value: string): void
  getAttribute(name: string): string | null
  removeAttribute(name: string): void
}

/** 外壳脚本监听的事件最小形状。 */
interface ShellEvent {
  readonly data?: unknown
  readonly message?: string
  readonly error?: { readonly stack?: string }
  readonly reason?: { readonly message?: string; readonly stack?: string }
}

type ShellListener = (event: ShellEvent) => void

interface ShellHarness {
  readonly documentElement: FakeDocumentElement
  readonly body: FakeElement
  readonly user: FakeElement
  readonly admin: FakeElement
  /** 表格单元格；`querySelectorAll('td, th')` 返回它，用于窄列竖排检查。 */
  readonly cells: FakeElement[]
  readonly messages: ShellListener[]
  readonly posted: unknown[]
  readonly timers: Map<number, { readonly run: () => void; readonly delay: number }>
  toast(text: string): void
  openSheet(options: ShellOverlayOptions): void
  openModal(options: ShellOverlayOptions): void
  closeOverlay(): void
  escape(): void
  fireError(message: string): void
  fireRejection(reason: { readonly message: string; readonly stack?: string }): void
  flushTimers(): void
}

/**
 * 在受控沙箱里执行外壳脚本，返回可读的 DOM 与定时器状态。
 * @param html - 已注入外壳的 HTML。
 * @param embedded - 是否模拟被预览 iframe 嵌入。
 * @returns 沙箱里的 DOM 与消息、Toast 入口。
 */
function runShell(html: string, embedded: boolean): ShellHarness {
  const body = fakeElement()
  const user = fakeElement()
  const admin = fakeElement()
  const nodes: Record<string, FakeElement | null> = { 'portal-user': user, 'portal-admin': admin }
  const attributes = new Map<string, string>()
  const elementNames = new Set<string>()
  const documentElement: FakeDocumentElement = {
    attributes,
    classList: {
      add: (name) => { elementNames.add(name) },
      remove: (name) => { elementNames.delete(name) },
      contains: name => elementNames.has(name),
    },
    scrollWidth: 1024,
    clientWidth: 1024,
    setAttribute: (name, value) => { attributes.set(name, value) },
    getAttribute: name => attributes.get(name) ?? null,
    removeAttribute: (name) => { attributes.delete(name) },
  }
  const messages: ShellListener[] = []
  const errorListeners: ShellListener[] = []
  const rejectionListeners: ShellListener[] = []
  const keyListeners: ShellListener[] = []
  const posted: unknown[] = []
  const cells: FakeElement[] = []
  const timers = new Map<number, { readonly run: () => void; readonly delay: number }>()
  let timerId = 1
  const windowObject = {
    self: embedded ? {} : undefined,
    top: {},
    parent: { postMessage: (message: unknown): void => { posted.push(message) } },
    __lcoderToast: undefined as ((text: string) => void) | undefined,
    __lcoderOpenSheet: undefined as ((options: ShellOverlayOptions) => void) | undefined,
    __lcoderOpenModal: undefined as ((options: ShellOverlayOptions) => void) | undefined,
    __lcoderCloseOverlay: undefined as (() => void) | undefined,
    addEventListener: (type: string, listener: ShellListener): void => {
      if (type === 'message') messages.push(listener)
      if (type === 'error') errorListeners.push(listener)
      if (type === 'unhandledrejection') rejectionListeners.push(listener)
    },
    setTimeout: (run: () => void, delay: number): number => {
      const id = timerId
      timerId += 1
      timers.set(id, { run, delay })
      return id
    },
    clearTimeout: (id: number): void => { timers.delete(id) },
  }
  if (!embedded) windowObject.self = windowObject.top
  const sandbox = {
    window: windowObject,
    document: {
      documentElement,
      body,
      getElementById: (id: string): FakeElement | null => nodes[id] ?? null,
      createElement: (): FakeElement => fakeElement(),
      querySelectorAll: (selector: string): FakeElement[] => (selector === 'td, th' ? cells : []),
      addEventListener: (type: string, listener: ShellListener): void => {
        if (type === 'keydown') keyListeners.push(listener)
      },
    },
  }
  const script = /<script data-lcoder-runtime-shell="true">([\s\S]*?)<\/script>/.exec(html)?.[1]
  if (script === undefined) throw new Error('HTML 里没有运行时外壳脚本')
  runInNewContext(script, sandbox)
  return {
    documentElement,
    body,
    user,
    admin,
    cells,
    messages,
    posted,
    timers,
    toast: (text) => {
      const fn = windowObject.__lcoderToast
      if (fn === undefined) throw new Error('外壳没有提供 __lcoderToast')
      fn(text)
    },
    openSheet: (options) => {
      const fn = windowObject.__lcoderOpenSheet
      if (fn === undefined) throw new Error('外壳没有提供 __lcoderOpenSheet')
      fn(options)
    },
    openModal: (options) => {
      const fn = windowObject.__lcoderOpenModal
      if (fn === undefined) throw new Error('外壳没有提供 __lcoderOpenModal')
      fn(options)
    },
    closeOverlay: () => {
      const fn = windowObject.__lcoderCloseOverlay
      if (fn === undefined) throw new Error('外壳没有提供 __lcoderCloseOverlay')
      fn()
    },
    escape: () => {
      for (const listener of keyListeners) listener({ key: 'Escape' } as ShellEvent & { readonly key: string })
    },
    fireError: (message) => {
      for (const listener of errorListeners) listener({ message, error: { stack: `Error: ${message}` } })
    },
    fireRejection: (reason) => {
      for (const listener of rejectionListeners) listener({ reason })
    },
    flushTimers: () => {
      const pending = [...timers.values()]
      timers.clear()
      for (const timer of pending) timer.run()
    },
  }
}

const PAGE = '<!doctype html><html><head><meta charset="utf-8"><title>原型</title><style>body{color:#111}</style></head><body><nav>导航</nav><section class="view"><ul><li>条目</li></ul></section></body></html>'

const REQ = '# 原型测试需求\n\n商城的购买与管理。\n'

const USER_HTML = `<!doctype html><html><head><title>用户端</title><style>
:root { --bg-canvas: #ffffff; --bg-surface: #f7f7f7; --accent: #e1251b; --radius-card: 12px; }
body { color: var(--accent); }
[data-theme="dark"] { --accent: #ff8a80; }
@media (max-width: 700px) { body { padding: 4px; } }
@keyframes spin { from { opacity: 0; } to { opacity: 1; } }
</style></head><body>
<nav>原型测试需求 用户导航</nav>
<main class="view"><h1>商城购买</h1><ul><li>一段正文</li></ul><button id="buy">购买</button></main>
<script>var state = { count: 1 }; function render() { return 'user-' + state.count; } window.__userRender = render;</script>
</body></html>`

const ADMIN_HTML = `<!doctype html><html><head><title>管理端</title><style>
:root { --bg-canvas: #ffffff; --bg-surface: #f2f4f7; --accent: #1d4ed8; --radius-card: 4px; }
body { color: var(--accent); }
[data-theme="dark"] { --accent: #93c5fd; }
@media (max-width: 700px) { body { padding: 8px; } }
</style></head><body>
<nav>原型测试需求 管理导航</nav>
<main class="view"><h1>商城管理</h1><table><tr><th>购买</th></tr></table><button id="approve">审核</button></main>
<script>var state = { count: 9 }; function render() { return 'admin-' + state.count; } window.__adminRender = render;</script>
</body></html>`

describe('injectPrototypeRuntimeShell', () => {
  it('重复注入保持幂等：只保留一组样式与脚本', () => {
    const once = injectPrototypeRuntimeShell(PAGE)
    expect(once).toContain('data-lcoder-runtime-shell="true"')
    expect(once.match(/data-lcoder-runtime-shell="true"/g)).toHaveLength(2)
    expect(injectPrototypeRuntimeShell(once)).toBe(once)
  })

  it('缺少 </head> 与 </body> 时仍能插入并保持可校验结构', () => {
    const fragment = '<html><body><nav>导航</nav><section class="view"><ul><li>条目</li></ul></section></body></html>'
    const injected = injectPrototypeRuntimeShell(fragment)
    expect(injected).toContain('<style data-lcoder-runtime-shell="true">')
    expect(injected).toContain('<script data-lcoder-runtime-shell="true">')
    expect(validatePrototypeHtml(injected, REQ).failed.map(issue => issue.code)).not.toContain('UNPARSEABLE_HTML')
  })

  it('嵌入态加 lcoder-embedded，独立打开不加', () => {
    const embedded = runShell(injectPrototypeRuntimeShell(PAGE), true)
    expect(embedded.body.classList.contains('lcoder-embedded')).toBe(true)
    const standalone = runShell(injectPrototypeRuntimeShell(PAGE), false)
    expect(standalone.body.classList.contains('lcoder-embedded')).toBe(false)
  })

  it('set-theme 写根元素主题，switch-portal 切 hidden 并清掉冲突的内联 display', () => {
    const harness = runShell(injectPrototypeRuntimeShell(PAGE), true)
    const [onMessage] = harness.messages
    expect(onMessage).toBeDefined()
    onMessage?.({ data: { type: 'set-theme', theme: 'dark' } })
    expect(harness.documentElement.attributes.get('data-theme')).toBe('dark')
    onMessage?.({ data: { type: 'set-theme', theme: 'light' } })
    expect(harness.documentElement.attributes.get('data-theme')).toBe('light')

    harness.user.style.display = 'none'
    onMessage?.({ data: { type: 'switch-portal', portal: 'admin' } })
    expect(harness.user.hidden).toBe(true)
    expect(harness.admin.hidden).toBe(false)
    expect(harness.user.style.display).toBe('')
    onMessage?.({ data: { type: 'switch-portal', portal: 'user' } })
    expect(harness.user.hidden).toBe(false)
    expect(harness.admin.hidden).toBe(true)
  })

  it('__lcoderToast 复用同一节点并在 2.4 秒后自动消失', () => {
    const harness = runShell(injectPrototypeRuntimeShell(PAGE), true)
    harness.toast('已保存')
    harness.toast('已更新')
    expect(harness.body.children).toHaveLength(1)
    const toast = harness.body.children[0]
    expect(toast?.className).toBe('lcoder-toast')
    expect(toast?.textContent).toBe('已更新')
    expect(toast?.classList.contains('lcoder-toast-visible')).toBe(true)
    const delays = [...harness.timers.values()].map(timer => timer.delay)
    expect(delays).toContain(2400)
    harness.flushTimers()
    expect(toast?.classList.contains('lcoder-toast-visible')).toBe(false)
  })
})

describe('宿主弹窗 API', () => {
  it('外壳暴露关闭、底部弹窗与居中弹窗三个全局函数，并带不透明面板样式', () => {
    const html = injectPrototypeRuntimeShell(PAGE)
    expect(html).toContain('window.__lcoderCloseOverlay = function')
    expect(html).toContain('window.__lcoderOpenSheet = function')
    expect(html).toContain('window.__lcoderOpenModal = function')
    expect(html).toContain('.lcoder-overlay-panel {')
    expect(html).toContain('.lcoder-overlay-panel[data-kind="sheet"]')
    expect(html).toContain('.lcoder-overlay-panel[data-kind="modal"]')
    expect(html).toContain('background: var(--bg-surface, #ffffff);')
    expect(html).toContain('[data-theme="dark"] .lcoder-overlay-panel')
    expect(html).toContain('html, body { margin: 0; padding: 0; overflow-x: hidden; }')
  })

  it('弹窗挂进当前可见的端容器，主按钮返回 false 时保持打开，次按钮与 ESC 关闭', () => {
    const harness = runShell(injectPrototypeRuntimeShell(PAGE), true)
    harness.admin.hidden = true
    harness.openSheet({
      title: '编辑资料',
      subtitle: '仅修改当前记录',
      bodyHtml: '<input value="示例">',
      primaryLabel: '保存',
      secondaryLabel: '取消',
      onPrimary: () => false,
    })
    expect(harness.user.children).toHaveLength(1)
    const backdrop = harness.user.children[0]
    expect(backdrop?.className).toBe('lcoder-overlay-backdrop')
    expect(backdrop?.getAttribute('data-kind')).toBe('sheet')
    const panel = backdrop?.children[0]
    expect(panel?.className).toBe('lcoder-overlay-panel')
    expect(findByClass(panel ?? harness.user, 'lcoder-overlay-title')?.textContent).toBe('编辑资料')
    expect(findByClass(panel ?? harness.user, 'lcoder-overlay-subtitle')?.textContent).toBe('仅修改当前记录')
    expect(findByClass(panel ?? harness.user, 'lcoder-overlay-body')?.innerHTML).toBe('<input value="示例">')

    const primary = findByClass(panel ?? harness.user, 'lcoder-overlay-btn-primary')
    primary?.listeners.get('click')?.[0]?.()
    // 回调返回 false：校验未通过，弹窗保持打开。
    expect(harness.user.children).toHaveLength(1)

    const secondary = findByClass(panel ?? harness.user, 'lcoder-overlay-btn-secondary')
    secondary?.listeners.get('click')?.[0]?.()
    expect(harness.user.children).toHaveLength(0)

    harness.openModal({ title: '确认', primaryLabel: '确定' })
    const modal = harness.user.children[0]
    expect(modal?.getAttribute('data-kind')).toBe('modal')
    harness.escape()
    expect(harness.user.children).toHaveLength(0)
  })

  it('打开新弹窗前清理旧弹窗，关闭函数本身可重复调用', () => {
    const harness = runShell(injectPrototypeRuntimeShell(PAGE), true)
    harness.openSheet({ title: '第一层' })
    harness.openSheet({ title: '第二层' })
    expect(harness.user.children).toHaveLength(1)
    harness.closeOverlay()
    harness.closeOverlay()
    expect(harness.user.children).toHaveLength(0)
  })
})

describe('运行期自检探针', () => {
  interface AuditPayload {
    readonly type: string
    readonly auditId: string
    readonly ok: boolean
    readonly issues: readonly {
      readonly kind: string
      readonly message: string
      readonly context?: string
      readonly selector?: string
      readonly delta?: number
    }[]
  }

  it('注入脚本语法合法，包含自检请求与回传协议，且保持幂等', () => {
    const html = injectPrototypeRuntimeShell(PAGE)
    const script = /<script data-lcoder-runtime-shell="true">([\s\S]*?)<\/script>/.exec(html)?.[1] ?? ''
    expect(() => new Script(script)).not.toThrow()
    expect(script).toContain('lcoder-run-audit')
    expect(script).toContain('lcoder-audit-result')
    expect(script).toContain('__lcoderRuntimeErrors')
    expect(script).toContain("addEventListener('unhandledrejection'")
    expect(injectPrototypeRuntimeShell(html)).toBe(html)
  })

  it('正常页面回传 ok:true，且不打扰现有主题/端切换状态', () => {
    const harness = runShell(injectPrototypeRuntimeShell(PAGE), true)
    harness.documentElement.setAttribute('data-theme', 'light')
    harness.body.innerText = '商品列表与订单管理'
    harness.admin.hidden = true
    const [onMessage] = harness.messages
    onMessage?.({ data: { type: 'lcoder-run-audit', auditId: 'audit-1' } })
    expect(harness.posted.at(-1)).toEqual({
      type: 'lcoder-audit-result',
      auditId: 'audit-1',
      ok: true,
      issues: [],
    })
    expect(harness.documentElement.attributes.get('data-theme')).toBe('light')
    expect(harness.user.hidden).toBe(false)
    expect(harness.admin.hidden).toBe(true)
  })

  it('收集脚本错误、undefined 文本与横向溢出，检查后恢复端状态与主题属性', () => {
    const harness = runShell(injectPrototypeRuntimeShell(PAGE), true)
    harness.body.innerText = '商品价格 undefined 元，库存 NaN 件'
    harness.admin.hidden = true
    harness.documentElement.scrollWidth = 1200
    harness.documentElement.clientWidth = 1000
    harness.fireError('账单读取失败')
    harness.fireRejection({ message: '异步加载失败', stack: 'at load (app.js:1)' })
    const [onMessage] = harness.messages
    onMessage?.({ data: { type: 'lcoder-run-audit', auditId: 'audit-2' } })
    const result = harness.posted.at(-1) as AuditPayload
    const kinds = result.issues.map(issue => issue.kind)
    expect(result.ok).toBe(false)
    expect(kinds).toContain('js-error')
    expect(kinds).toContain('undefined-text')
    expect(kinds).toContain('overflow')
    expect(result.issues.filter(issue => issue.kind === 'undefined-text')).toHaveLength(3)
    expect(result.issues.find(issue => issue.kind === 'undefined-text')?.context).toContain('undefined')
    const overflow = result.issues.find(issue => issue.kind === 'overflow')
    expect(overflow?.delta).toBe(200)
    expect(overflow?.message).toContain('超出 200 像素')
    // 自检临时切到暗夜并切换两端，结束后必须还原。
    expect(harness.documentElement.attributes.has('data-theme')).toBe(false)
    expect(harness.user.hidden).toBe(false)
    expect(harness.admin.hidden).toBe(true)
  })

  it('没有 auditId 的请求不执行，单端页面跳过端切换检查', () => {
    const harness = runShell(injectPrototypeRuntimeShell(PAGE), true)
    const [onMessage] = harness.messages
    onMessage?.({ data: { type: 'lcoder-run-audit' } })
    expect(harness.posted).toHaveLength(0)
  })

  it('手机端窄列竖排表格上报挤压：375px 视口下宽 20px、高 60px 的单元格', () => {
    const harness = runShell(injectPrototypeRuntimeShell(PAGE), true)
    harness.documentElement.clientWidth = 375
    harness.documentElement.scrollWidth = 375
    harness.body.innerText = '商品列表'
    for (const [index, width] of [20, 24, 32].entries()) {
      const cell = fakeElement()
      cell.tagName = 'TD'
      cell.className = 'col-name'
      cell.innerText = `商品名称${String(index)}`
      cell.rect = { left: 8, right: 8 + width, width, height: width * 3 }
      harness.cells.push(cell)
    }
    const [onMessage] = harness.messages
    onMessage?.({ data: { type: 'lcoder-run-audit', auditId: 'audit-squished' } })
    const result = harness.posted.at(-1) as AuditPayload
    const squished = result.issues.filter(issue => issue.kind === 'squished-table')
    expect(result.ok).toBe(false)
    // 最多上报 2 条，避免窄屏表格刷满诊断条。
    expect(squished).toHaveLength(2)
    expect(squished[0]?.message).toContain('窄屏表格列被严重挤压成竖排文字')
    expect(squished[0]?.message).toContain('宽 20px')
    expect(squished[0]?.selector).toBe('td.col-name')
    expect(squished[0]?.context).toBe('商品名称0')
  })

  it('移动端卡片与宽单元格布局不触发窄列挤压', () => {
    const harness = runShell(injectPrototypeRuntimeShell(PAGE), true)
    harness.documentElement.clientWidth = 375
    harness.documentElement.scrollWidth = 375
    harness.body.innerText = '商品卡片列表'
    const card = fakeElement()
    card.tagName = 'TD'
    card.innerText = '横排商品标题'
    card.rect = { left: 8, right: 168, width: 160, height: 44 }
    harness.cells.push(card)
    const [onMessage] = harness.messages
    onMessage?.({ data: { type: 'lcoder-run-audit', auditId: 'audit-cards' } })
    expect(harness.posted.at(-1)).toEqual({
      type: 'lcoder-audit-result',
      auditId: 'audit-cards',
      ok: true,
      issues: [],
    })
  })

  it('body.scrollWidth 超出视口时也判为横向溢出（外壳把 html 与 body 设了 overflow-x: hidden）', () => {
    const harness = runShell(injectPrototypeRuntimeShell(PAGE), true)
    harness.body.innerText = '商品列表'
    harness.documentElement.scrollWidth = 1024
    harness.documentElement.clientWidth = 1024
    harness.body.scrollWidth = 1200
    const [onMessage] = harness.messages
    onMessage?.({ data: { type: 'lcoder-run-audit', auditId: 'audit-body' } })
    const result = harness.posted.at(-1) as AuditPayload
    const overflow = result.issues.find(issue => issue.kind === 'overflow')
    expect(overflow?.delta).toBe(176)
    expect(overflow?.message).toContain('超出 176 像素')
  })

  it('iframe 还没布局时不把退化文本当正文，拿到尺寸后再补扫', () => {
    const harness = runShell(injectPrototypeRuntimeShell(PAGE), true)
    harness.body.rects = 0
    harness.documentElement.clientWidth = 0
    // 未布局时 Chrome 的 innerText 会退化成 textContent，脚本源码里的 undefined 不能算正文问题。
    harness.body.innerText = "var label = 'undefined'"
    const [onMessage] = harness.messages
    onMessage?.({ data: { type: 'lcoder-run-audit', auditId: 'audit-layout' } })
    expect(harness.posted).toHaveLength(0)
    expect([...harness.timers.values()].some(timer => timer.delay === 100)).toBe(true)

    harness.body.rects = 1
    harness.documentElement.clientWidth = 1024
    harness.body.innerText = '商品列表'
    harness.flushTimers()
    expect(harness.posted.at(-1)).toEqual({
      type: 'lcoder-audit-result',
      auditId: 'audit-layout',
      ok: true,
      issues: [],
    })
  })
})

describe('assembleDualPortalHtml', () => {
  it('两端 CSS 分别限定到各自容器，同名变量不同值互不覆盖', () => {
    const html = assembleDualPortalHtml(USER_HTML, ADMIN_HTML)
    expect(html).toContain('.portal-user { --bg-canvas: #ffffff; --bg-surface: #f7f7f7; --accent: #e1251b;')
    expect(html).toContain('.portal-admin { --bg-canvas: #ffffff; --bg-surface: #f2f4f7; --accent: #1d4ed8;')
    expect(html).toContain('[data-theme="dark"] .portal-user { --accent: #ff8a80; }')
    expect(html).toContain('[data-theme="dark"] .portal-admin { --accent: #93c5fd; }')
    expect(html).toContain('@media (max-width: 700px) {.portal-user { padding: 4px; }}')
    expect(html).toContain('@media (max-width: 700px) {.portal-admin { padding: 8px; }}')
    expect(html).toContain('@keyframes spin')
  })

  it('body 分别包进 portal-user 与 portal-admin，后者默认 hidden', () => {
    const html = assembleDualPortalHtml(USER_HTML, ADMIN_HTML)
    expect(html).toContain('<div id="portal-user" class="portal-user">')
    expect(html).toContain('<div id="portal-admin" class="portal-admin" hidden>')
    expect(html).toContain('商城购买')
    expect(html).toContain('商城管理')
  })

  it('两端同名变量与同名函数在独立 IIFE 中互不覆盖', () => {
    const html = assembleDualPortalHtml(USER_HTML, ADMIN_HTML)
    const scripts = [...html.matchAll(/<script(?![^>]*data-lcoder-runtime-shell)[^>]*>([\s\S]*?)<\/script>/gi)]
      .map(match => match[1] ?? '')
      .filter(body => body.trim() !== '')
    expect(scripts).toHaveLength(2)
    expect(scripts.every(body => body.trimStart().startsWith('(function () {'))).toBe(true)
    const context = createContext({ window: {} as Record<string, unknown> })
    for (const script of scripts) runInContext(script, context)
    const windowObject = context.window as {
      readonly __userRender: () => string
      readonly __adminRender: () => string
    }
    expect(windowObject.__userRender()).toBe('user-1')
    expect(windowObject.__adminRender()).toBe('admin-9')
  })

  it('两端视图容器、模块表与路由按端隔离，管理端不会覆盖用户端', () => {
    const page = (label: string): string => `<!doctype html><html><head><title>${label}</title></head><body>
<div id="app-view"></div>
<button onclick="__lcoderRoute('home')">首页</button>
<script>
window.__lcoderModules = {}
window.__lcoderRoute = function (view) {
  var host = document.getElementById('app-view')
  if (host) host.textContent = '${label} ' + view
}
window.__lcoderModules['${label}.home'] = window.__lcoderRoute
</script>
</body></html>`
    const dual = assembleDualPortalHtml(page('用户端'), page('管理端'))
    expect(dual).toContain('id="app-view-user"')
    expect(dual).toContain('id="app-view-admin"')
    expect(dual).not.toMatch(/id="app-view"/u)
    expect(dual).toContain('data-app-view="user"')
    expect(dual).toContain('data-app-view="admin"')
    expect(dual).toContain('window.__lcoderModules = window.__lcoderModules || {}')
    expect(dual).toContain('__lcoderRouteUser')
    expect(dual).toContain('__lcoderRouteAdmin')
    expect(dual).toContain("getElementById('app-view-user')")
    expect(dual).toContain("getElementById('app-view-admin')")
    expect(dual).not.toContain("getElementById('app-view')")
    expect(dual).toContain("onclick=\"__lcoderRouteUser('home')\"")
    expect(dual).toContain("onclick=\"__lcoderRouteAdmin('home')\"")
  })

  it('双端脚本里挂到 document.body 的节点被重定向到各自端容器', () => {
    const page = (label: string): string => `<!doctype html><html><head><title>${label}</title></head><body>
<script>
function mount(node) {
  document.body.appendChild(node)
  document.body.insertBefore(node, null)
  document.body.append(node)
}
</script>
</body></html>`
    const dual = assembleDualPortalHtml(page('用户端'), page('管理端'))
    const scripts = [...dual.matchAll(/<script(?![^>]*data-lcoder-runtime-shell)[^>]*>([\s\S]*?)<\/script>/gi)]
      .map(match => match[1] ?? '')
      .filter(body => body.trim() !== '')
    expect(scripts).toHaveLength(2)
    expect(scripts[0]).toContain("(document.getElementById('portal-user') || document.body).appendChild(")
    expect(scripts[0]).toContain("(document.getElementById('portal-user') || document.body).insertBefore(")
    expect(scripts[0]).toContain("(document.getElementById('portal-user') || document.body).append(")
    expect(scripts[1]).toContain("(document.getElementById('portal-admin') || document.body).appendChild(")
    // 已改写的表达式不再命中，重复装配不会叠成两层重定向。
    for (const script of scripts) expect(script).not.toMatch(/document\.body\.(appendChild|append|insertBefore)\(/u)
    expect(dual).not.toContain("((document.getElementById('portal-user') || document.body)")
  })

  it('装配结果通过双端校验，且没有 iframe 与外链', () => {
    const html = assembleDualPortalHtml(USER_HTML, ADMIN_HTML)
    const report = validatePrototypeHtml(html, REQ, {
      designSystemRequired: true,
      requireDarkTheme: true,
      requireDualPortal: true,
    })
    expect(report.failed).toEqual([])
    expect(report.ok).toBe(true)
    expect(html).not.toMatch(/<iframe\b/i)
    expect(html).not.toMatch(/https?:\/\//i)
    expect(html.match(/data-lcoder-runtime-shell="true"/g)).toHaveLength(2)
  })
})
