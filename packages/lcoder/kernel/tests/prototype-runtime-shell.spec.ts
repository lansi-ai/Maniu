/** 运行时外壳与双端装配：幂等注入、主题/端切换/Toast 行为、CSS 作用域、脚本隔离与双端校验。 */
import { runInNewContext, runInContext, createContext } from 'node:vm'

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

interface FakeElement {
  readonly classList: FakeClassList
  readonly style: FakeStyle
  hidden: boolean
  textContent: string
  className: string
  readonly children: FakeElement[]
  appendChild(child: FakeElement): void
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
  const element: FakeElement = {
    classList,
    style,
    hidden: false,
    textContent: '',
    className: '',
    children: [],
    appendChild: (child) => { element.children.push(child) },
  }
  return element
}

interface FakeDocumentElement {
  readonly attributes: Map<string, string>
  readonly classList: FakeClassList
  setAttribute(name: string, value: string): void
}

interface ShellHarness {
  readonly documentElement: FakeDocumentElement
  readonly body: FakeElement
  readonly user: FakeElement
  readonly admin: FakeElement
  readonly messages: ((event: { readonly data?: unknown }) => void)[]
  readonly timers: Map<number, { readonly run: () => void; readonly delay: number }>
  toast(text: string): void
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
    setAttribute: (name, value) => { attributes.set(name, value) },
  }
  const messages: ((event: { readonly data?: unknown }) => void)[] = []
  const timers = new Map<number, { readonly run: () => void; readonly delay: number }>()
  let timerId = 1
  const windowObject = {
    self: embedded ? {} : undefined,
    top: {},
    __lcoderToast: undefined as ((text: string) => void) | undefined,
    addEventListener: (type: string, listener: (event: { readonly data?: unknown }) => void): void => {
      if (type === 'message') messages.push(listener)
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
    messages,
    timers,
    toast: (text) => {
      const fn = windowObject.__lcoderToast
      if (fn === undefined) throw new Error('外壳没有提供 __lcoderToast')
      fn(text)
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
