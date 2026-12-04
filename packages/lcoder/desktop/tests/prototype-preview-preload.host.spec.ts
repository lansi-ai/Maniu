// @vitest-environment jsdom
/** 专用 preload：默认不干预原型交互；Alt 点击或选择模式才选中并上报元素信息。 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC_CHANNELS } from '../src/contract.ts'
import type { PrototypeSelectionInfo } from '../src/contract.ts'

const electron = vi.hoisted(() => ({ invoke: vi.fn(), on: vi.fn(), send: vi.fn(), exposeInMainWorld: vi.fn() }))
vi.mock('electron', () => ({
  ipcRenderer: { invoke: electron.invoke, on: electron.on, send: electron.send },
  contextBridge: { exposeInMainWorld: electron.exposeInMainWorld },
}))

await import('../src/prototype-preview-preload.ts')

const exposedEntry = electron.exposeInMainWorld.mock.calls.find(call => call[0] === 'lcoderPrototypePreview')
const auditEntry = electron.exposeInMainWorld.mock.calls.find(call => call[0] === 'lcoderAudit')
/** 订阅发生在模块加载时；先留存监听器，避免 beforeEach 清空调用记录后拿不到。 */
const inspectListenerCall = electron.on.mock.calls.find(
  call => call[0] === IPC_CHANNELS.prototypeStudioInspectControl,
)
const auditListenerCall = electron.on.mock.calls.find(
  call => call[0] === IPC_CHANNELS.prototypeStudioAuditMarks,
)

function exposed(): Record<string, (info: PrototypeSelectionInfo) => Promise<void>> {
  if (exposedEntry === undefined) throw new Error('没有暴露专用预览 API')
  return exposedEntry[1] as Record<string, (info: PrototypeSelectionInfo) => Promise<void>>
}

/** contextBridge 暴露的只读体检结果形状；测试只断言关心的字段。 */
interface AuditProbe {
  readonly issues: readonly { readonly kind: string; readonly message: string; readonly domPath: string }[]
  readonly unionRect?: { readonly x: number }
}

/** 取 contextBridge 暴露的只读体检入口。 */
function auditApi(): { run: (scopePaths?: readonly string[]) => AuditProbe } {
  if (auditEntry === undefined) throw new Error('没有暴露视觉体检入口')
  return auditEntry[1] as { run: (scopePaths?: readonly string[]) => AuditProbe }
}

/** 触发 preload 订阅的体检红框下行控制。 */
function sendAuditMarks(payload: unknown): void {
  const entry = auditListenerCall
  if (entry === undefined) throw new Error('没有订阅体检红框控制')
  const listener = entry[1] as (event: unknown, value: unknown) => void
  listener({}, payload)
}

function toggle(): HTMLButtonElement {
  const button = document.querySelector<HTMLButtonElement>('[data-testid="prototype-preview-select-mode"]')
  if (button === null) throw new Error('没有选择模式开关')
  return button
}

/** 还原跨用例保留的交互状态：按键、选择模式、提交抑制与高亮。 */
function resetInteractions(): void {
  window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Alt' }))
  if (toggle().getAttribute('aria-pressed') === 'true') toggle().click()
  document.body.innerHTML = '<div id="app"><section class="hero"><button id="go">Go</button></section></div>'
  const button = document.querySelector<HTMLElement>('#go')
  if (button === null) throw new Error('missing button')
  button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
}

beforeEach(async () => {
  vi.clearAllMocks()
  electron.invoke.mockResolvedValue(undefined)
  resetInteractions()
  // 换页清空上一用例留下的运行时报错；每次用不同页 id 才能触发清理。
  document.body.setAttribute('data-active-page', `test-page-${String(Date.now())}`)
  await new Promise(resolve => setTimeout(resolve, 0))
  document.body.removeAttribute('data-active-page')
  vi.clearAllMocks()
  // preload 在 DOM 已就绪时也会安装检查器；重复派发是空操作。
  document.dispatchEvent(new Event('DOMContentLoaded'))
})

describe('prototype-preview-preload', () => {
  it('只暴露 reportSelection，并经专用通道上报元素信息', async () => {
    const api = exposed()
    expect(Object.keys(api)).toEqual(['reportSelection'])
    const report = api.reportSelection
    if (report === undefined) throw new Error('没有 reportSelection')
    const info: PrototypeSelectionInfo = { domPath: 'body > div', html: '<div></div>', css: 'color: red' }
    await report(info)
    expect(electron.invoke).toHaveBeenCalledExactlyOnceWith(IPC_CHANNELS.prototypeSelectionReport, info)
  })

  it('普通点击不拦截、不上报，原型自身监听照常收到', () => {
    const button = document.querySelector<HTMLElement>('#go')
    if (button === null) throw new Error('missing button')
    const seen: string[] = []
    button.addEventListener('click', () => seen.push('go'))

    const click = new MouseEvent('click', { bubbles: true, cancelable: true })
    button.dispatchEvent(click)

    expect(click.defaultPrevented).toBe(false)
    expect(seen).toEqual(['go'])
    expect(electron.invoke).not.toHaveBeenCalled()
  })

  it('Alt+Click 拦截并上报元素信息，DOM 路径、片段与样式正确且保持高亮', async () => {
    const button = document.querySelector<HTMLElement>('#go')
    if (button === null) throw new Error('missing button')

    const click = new MouseEvent('click', { bubbles: true, cancelable: true, altKey: true })
    button.dispatchEvent(click)

    expect(click.defaultPrevented).toBe(true)
    expect(electron.invoke).toHaveBeenCalledTimes(1)
    const [channel, info] = electron.invoke.mock.calls[0] as [string, PrototypeSelectionInfo]
    expect(channel).toBe(IPC_CHANNELS.prototypeSelectionReport)
    expect(info.domPath).toBe('body:nth-child(2) > div#app:nth-child(1) > section.hero:nth-child(1) > button#go:nth-child(1)')
    expect(info.html).toContain('<button id="go"')
    expect(info.html).toContain('>Go</button>')
    expect(typeof info.css).toBe('string')
    // 截图返回后才恢复蓝色描边：避免选中框被截进局部图。
    await Promise.resolve()
    await Promise.resolve()
    expect(button.style.getPropertyValue('outline')).toContain('2px solid')
  })

  it('上报的 html 不含检查器临时蓝色 outline 与空 style 属性', () => {
    const button = document.querySelector<HTMLElement>('#go')
    if (button === null) throw new Error('missing button')
    button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, altKey: true }))
    const info = electron.invoke.mock.calls.at(-1)?.[1] as PrototypeSelectionInfo
    expect(info.html).toContain('<button id="go"')
    expect(info.html).not.toContain('outline')
    expect(info.html).not.toContain('style=""')
  })

  it('点选上报外扩矩形并补齐边框、层级与布局类计算样式', async () => {
    document.body.innerHTML = '<div id="box" style="border:1px solid rgb(1,2,3);opacity:0.8;overflow:hidden;z-index:3;transform:none;gap:4px;flex-direction:row;justify-content:center;align-items:center">Hi</div>'
    const box = document.querySelector<HTMLElement>('#box')
    if (box === null) throw new Error('missing box')
    // jsdom 不做布局：直接给一个稳定的视口矩形，验证外扩 24px 与取整。
    box.getBoundingClientRect = () => ({
      x: 100, y: 80, left: 100, top: 80, right: 300, bottom: 200, width: 200, height: 120,
      toJSON: () => ({}),
    })

    box.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, altKey: true }))
    const info = electron.invoke.mock.calls.at(-1)?.[1] as PrototypeSelectionInfo
    expect(info.rect).toEqual({ x: 76, y: 56, width: 248, height: 168 })
    for (const property of ['border:', 'opacity:', 'overflow:', 'z-index:', 'transform:', 'gap:', 'flex-direction:', 'justify-content:', 'align-items:']) {
      expect(info.css).toContain(property)
    }
  })

  it('选中区域矩形不可计算时只报文本锚点，不带截图矩形', () => {
    document.body.innerHTML = '<span id="tiny">·</span>'
    const tiny = document.querySelector<HTMLElement>('#tiny')
    if (tiny === null) throw new Error('missing tiny')
    tiny.getBoundingClientRect = () => ({
      x: Number.NaN, y: 0, left: Number.NaN, top: 0, right: Number.NaN, bottom: 0,
      width: Number.NaN, height: 0, toJSON: () => ({}),
    })
    tiny.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, altKey: true }))
    const info = electron.invoke.mock.calls.at(-1)?.[1] as PrototypeSelectionInfo
    expect(Object.hasOwn(info, 'rect')).toBe(false)
  })

  it('模板壳里的元素只报 section 短路径；普通原型仍保持 body 起的完整路径', () => {
    document.body.innerHTML = '<section class="lcoder-tpl-page" data-tpl-page-id="tpl-page-1" data-tpl-page-name="首页">'
      + '<header class="lcoder-inf-board-head" data-lcoder-canvas-chrome>首页</header>'
      + '<div class="lcoder-inf-frame"><div class="lcoder-inf-scaler"><div class="lcoder-canvas lcoder-canvas-mobile">'
      + '<div class="lcoder-phone"><div class="lcoder-phone-body"><div class="preview-mobile"><nav>导航</nav><button id="go">Go</button></div></div></div>'
      + '</div></div></div></section>'
    const page = document.querySelector<HTMLElement>('section[data-tpl-page-id]')
    const button = document.querySelector<HTMLElement>('#go')
    if (page === null || button === null) throw new Error('missing template shell')

    button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, altKey: true }))
    // 画框、缩放层、手机壳与 chrome 头都不进路径，正文容器本身也不进路径。
    expect((electron.invoke.mock.calls.at(-1)?.[1] as PrototypeSelectionInfo).domPath)
      .toBe('section[data-tpl-page-id="tpl-page-1"] > div.preview-mobile:nth-child(1) > button#go:nth-child(2)')

    electron.invoke.mockClear()
    page.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, altKey: true }))
    expect((electron.invoke.mock.calls.at(-1)?.[1] as PrototypeSelectionInfo).domPath)
      .toBe('section[data-tpl-page-id="tpl-page-1"]')

    electron.invoke.mockClear()
    document.body.innerHTML = '<div id="app"><section class="hero"><button id="go">Go</button></section></div>'
    const plain = document.querySelector<HTMLElement>('#go')
    if (plain === null) throw new Error('missing plain button')
    plain.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, altKey: true }))
    expect((electron.invoke.mock.calls.at(-1)?.[1] as PrototypeSelectionInfo).domPath)
      .toBe('body:nth-child(2) > div#app:nth-child(1) > section.hero:nth-child(1) > button#go:nth-child(1)')
  })

  it('注入可见悬浮提示条；点开关本身不上报，开启后普通点击选中，关闭后恢复可交互', () => {
    const bar = document.querySelector<HTMLElement>('[data-testid="prototype-preview-hint"]')
    if (bar === null) throw new Error('没有悬浮提示条')
    expect(bar.textContent).toContain('按住 Alt 点击元素选中')
    expect(bar.style.position).toBe('fixed')
    expect(bar.style.zIndex).toBe('2147483647')
    expect(toggle().textContent).toContain('选择模式')

    const button = document.querySelector<HTMLElement>('#go')
    if (button === null) throw new Error('missing button')

    toggle().click()
    expect(electron.invoke).not.toHaveBeenCalled()
    expect(toggle().getAttribute('aria-pressed')).toBe('true')

    const selectClick = new MouseEvent('click', { bubbles: true, cancelable: true })
    button.dispatchEvent(selectClick)
    expect(selectClick.defaultPrevented).toBe(true)
    expect(electron.invoke).toHaveBeenCalledTimes(1)

    toggle().click()
    expect(toggle().getAttribute('aria-pressed')).toBe('false')
    expect(electron.invoke).toHaveBeenCalledTimes(1)

    const normalClick = new MouseEvent('click', { bubbles: true, cancelable: true })
    button.dispatchEvent(normalClick)
    expect(normalClick.defaultPrevented).toBe(false)
    expect(electron.invoke).toHaveBeenCalledTimes(1)
  })

  it('普通悬停不高亮；Alt 按住或选择模式下悬停高亮', () => {
    const button = document.querySelector<HTMLElement>('#go')
    if (button === null) throw new Error('missing button')

    button.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    expect(button.style.getPropertyValue('outline')).toBe('')

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt' }))
    button.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    expect(button.style.getPropertyValue('outline')).toContain('2px solid')

    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Alt' }))
    expect(button.style.getPropertyValue('outline')).toBe('')

    toggle().click()
    button.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    expect(button.style.getPropertyValue('outline')).toContain('2px solid')
  })

  it('Alt 按键不交给窗口：keydown 与 keyup 都拦住，其它按键放行', () => {
    const altDown = new KeyboardEvent('keydown', { key: 'Alt', bubbles: true, cancelable: true })
    window.dispatchEvent(altDown)
    expect(altDown.defaultPrevented).toBe(true)

    const altUp = new KeyboardEvent('keyup', { key: 'Alt', bubbles: true, cancelable: true })
    window.dispatchEvent(altUp)
    expect(altUp.defaultPrevented).toBe(true)

    const other = new KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true })
    window.dispatchEvent(other)
    expect(other.defaultPrevented).toBe(false)
  })

  it('普通提交放行；只有选中动作触发的提交才拦截', () => {
    document.body.innerHTML = '<form id="f"><button id="b">提交</button></form>'
    const form = document.querySelector<HTMLFormElement>('#f')
    if (form === null) throw new Error('missing form')

    const normal = new Event('submit', { bubbles: true, cancelable: true })
    form.dispatchEvent(normal)
    expect(normal.defaultPrevented).toBe(false)

    const button = document.querySelector<HTMLElement>('#b')
    if (button === null) throw new Error('missing button')
    button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, altKey: true }))

    const selected = new Event('submit', { bubbles: true, cancelable: true })
    form.dispatchEvent(selected)
    expect(selected.defaultPrevented).toBe(true)

    const after = new Event('submit', { bubbles: true, cancelable: true })
    form.dispatchEvent(after)
    expect(after.defaultPrevented).toBe(false)
  })

  it('上报前剥掉脚本与事件属性，不给模型灌入可执行内容', () => {
    document.body.innerHTML = '<div id="x" onclick="alert(1)"><script>alert(2)</script><span>hi</span></div>'
    const target = document.querySelector<HTMLElement>('#x')
    if (target === null) throw new Error('missing target')
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, altKey: true }))
    const info = electron.invoke.mock.calls[0]?.[1] as PrototypeSelectionInfo
    expect(info.html).not.toContain('<script')
    expect(info.html).not.toContain('onclick')
  })

  it('原型运行期抛错时在提示条显示可见报错，点击关闭不触发元素上报', () => {
    const banner = document.querySelector<HTMLElement>('[data-testid="prototype-preview-error"]')
    const text = document.querySelector<HTMLElement>('[data-testid="prototype-preview-error-text"]')
    const dismiss = document.querySelector<HTMLButtonElement>('[data-testid="prototype-preview-error-dismiss"]')
    if (banner === null || text === null || dismiss === null) throw new Error('缺少运行时报错提示节点')

    window.dispatchEvent(new ErrorEvent('error', { message: 'TypeError: Cannot set properties of null' }))
    expect(banner.style.display).toBe('flex')
    expect(text.textContent).toContain('原型脚本报错')
    expect(text.textContent).toContain('TypeError: Cannot set properties of null')

    dismiss.click()
    expect(banner.style.display).toBe('none')
    expect(electron.invoke).not.toHaveBeenCalled()
  })

  it('上报元素的可读短名：aria-label 优先，其次可见文本，再退回标签标识', () => {
    const button = document.querySelector<HTMLElement>('#go')
    if (button === null) throw new Error('missing button')

    button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, altKey: true }))
    expect((electron.invoke.mock.calls[0]?.[1] as PrototypeSelectionInfo).label).toBe('Go')

    electron.invoke.mockClear()
    button.setAttribute('aria-label', '  前往   下一步  ')
    button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, altKey: true }))
    expect((electron.invoke.mock.calls[0]?.[1] as PrototypeSelectionInfo).label).toBe('前往 下一步')

    electron.invoke.mockClear()
    button.removeAttribute('aria-label')
    button.textContent = ''
    button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, altKey: true }))
    expect((electron.invoke.mock.calls[0]?.[1] as PrototypeSelectionInfo).label).toBe('button#go')
  })

  it('工作台下行 select/interact 同步选择模式与提示条开关', () => {
    expect(toggle().getAttribute('aria-pressed')).toBe('false')
    sendControl({ interactionMode: 'select' })
    expect(toggle().getAttribute('aria-pressed')).toBe('true')
    expect(toggle().textContent).toContain('选择模式：开')

    const button = document.querySelector<HTMLElement>('#go')
    if (button === null) throw new Error('missing button')
    const selectClick = new MouseEvent('click', { bubbles: true, cancelable: true })
    button.dispatchEvent(selectClick)
    expect(selectClick.defaultPrevented).toBe(true)
    expect(electron.invoke).toHaveBeenCalledTimes(1)

    sendControl({ interactionMode: 'interact' })
    expect(toggle().getAttribute('aria-pressed')).toBe('false')
    expect(toggle().textContent).toContain('选择模式：关')
    const normalClick = new MouseEvent('click', { bubbles: true, cancelable: true })
    button.dispatchEvent(normalClick)
    expect(normalClick.defaultPrevented).toBe(false)
    expect(electron.invoke).toHaveBeenCalledTimes(1)
  })

  it('工作台下行 highlightDomPaths 标记匹配元素，空数组清除标记', () => {
    const button = document.querySelector<HTMLElement>('#go')
    if (button === null) throw new Error('missing button')
    const path = 'body:nth-child(2) > div#app:nth-child(1) > section.hero:nth-child(1) > button#go:nth-child(1)'
    sendControl({ highlightDomPaths: [path] })
    expect(button.getAttribute('data-lcoder-changed')).toBe('true')
    expect(button.style.getPropertyValue('outline')).toContain('dashed')

    sendControl({ highlightDomPaths: [] })
    expect(button.hasAttribute('data-lcoder-changed')).toBe(false)
    expect(button.style.getPropertyValue('outline')).toBe('')
  })

  it('卡片容器自身没有文本时，从内层标题取可读元素名', () => {
    document.body.innerHTML = '<div class="mini"><h3>本月已提交报销总额</h3><span>￥12,000</span></div>'
    const target = document.querySelector<HTMLElement>('.mini')
    if (target === null) throw new Error('missing card')
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, altKey: true }))
    expect((electron.invoke.mock.calls.at(-1)?.[1] as PrototypeSelectionInfo).label).toBe('本月已提交报销总额')

    // 内层没有标题/强调子节点时，退到整段文本的首段。
    document.body.innerHTML = '<div class="mini"><div>本月已提交报销总额</div> <div>共 12 笔</div></div>'
    const plain = document.querySelector<HTMLElement>('.mini')
    if (plain === null) throw new Error('missing card')
    plain.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, altKey: true }))
    expect((electron.invoke.mock.calls.at(-1)?.[1] as PrototypeSelectionInfo).label).toBe('本月已提交报销总额')
  })

  it('工作台画布收到下行控制后收起提示条，只在运行时报错时露出红条且节点保留', () => {
    const bar = document.querySelector<HTMLElement>('[data-testid="prototype-preview-hint"]')
    const banner = document.querySelector<HTMLElement>('[data-testid="prototype-preview-error"]')
    if (bar === null || banner === null) throw new Error('缺少提示条节点')

    sendControl({ interactionMode: 'select' })
    expect(bar.style.display).toBe('none')
    expect(document.querySelector('[data-testid="prototype-preview-select-mode"]')).not.toBeNull()
    expect(document.querySelector('[data-testid="prototype-preview-hint"]')).not.toBeNull()

    window.dispatchEvent(new ErrorEvent('error', { message: 'ReferenceError: x is not defined' }))
    expect(bar.style.display).toBe('flex')
    expect(banner.style.display).toBe('flex')

    document.querySelector<HTMLButtonElement>('[data-testid="prototype-preview-error-dismiss"]')?.click()
    expect(banner.style.display).toBe('none')
    expect(bar.style.display).toBe('none')
  })

  it('并排对比下发 compareBadge 与 resizeEdge，渲染角标并支持拖拽中缝按 screenX 稳定上报 deltaX，清空时移除', () => {
    sendControl({ compareBadge: '修改前 · 正式版', resizeEdge: 'right' })
    const badge = document.querySelector<HTMLElement>('[data-testid="prototype-compare-badge"]')
    const handle = document.querySelector<HTMLElement>('[data-testid="prototype-compare-resize-handle"]')
    const grip = document.querySelector<HTMLElement>('[data-testid="prototype-compare-resize-grip"]')
    if (badge === null || handle === null || grip === null) throw new Error('缺少并排对比角标、抓手或把手胶囊')
    expect(badge.textContent).toBe('修改前 · 正式版')
    expect(badge.style.pointerEvents).toBe('none')
    expect(handle.style.width).toBe('10px')
    expect(handle.style.cursor).toBe('col-resize')
    expect(handle.title).toBe('左右拖动调整对比宽度')
    expect(handle.getAttribute('data-edge')).toBe('right')

    // 拖动中即使 clientX 因视图平移/缩放反向跳变，仍只按 screenX 计算稳定增量，不抖动。
    handle.dispatchEvent(new MouseEvent('pointerdown', {
      bubbles: true, cancelable: true, button: 0, screenX: 100, clientX: 4,
    }))
    handle.dispatchEvent(new MouseEvent('pointermove', {
      bubbles: true, cancelable: true, screenX: 118, clientX: -12,
    }))
    handle.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, cancelable: true }))
    expect(electron.send).toHaveBeenCalledExactlyOnceWith(IPC_CHANNELS.prototypeStudioCompareResize, { deltaX: 18 })

    sendControl({ compareBadge: '' })
    expect(document.querySelector('[data-testid="prototype-compare-badge"]')).toBeNull()
    expect(document.querySelector('[data-testid="prototype-compare-resize-handle"]')).toBeNull()
    expect(document.querySelector('[data-testid="prototype-compare-resize-grip"]')).toBeNull()
  })
  it('body 的 data-active-page 变化只上报页 id，重复值不重复上行', async () => {
    document.body.setAttribute('data-active-page', 'tpl-page-2')
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(electron.send).toHaveBeenCalledExactlyOnceWith(
      IPC_CHANNELS.prototypeStudioPageChanged, { pageId: 'tpl-page-2' },
    )

    electron.send.mockClear()
    document.body.setAttribute('data-active-page', 'tpl-page-2')
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(electron.send).not.toHaveBeenCalled()

    document.body.setAttribute('data-active-page', 'tpl-page-4')
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(electron.send).toHaveBeenCalledExactlyOnceWith(
      IPC_CHANNELS.prototypeStudioPageChanged, { pageId: 'tpl-page-4' },
    )
    document.body.removeAttribute('data-active-page')
  })

  it('选择模式同步到页面根节点，画布切页脚本据此把点击让给元素选择', () => {
    expect(document.documentElement.getAttribute('data-lcoder-select-mode')).toBeNull()
    toggle().click()
    expect(document.documentElement.getAttribute('data-lcoder-select-mode')).toBe('true')
    toggle().click()
    expect(document.documentElement.getAttribute('data-lcoder-select-mode')).toBeNull()
  })

  it('Alt keydown 注入准星光标样式并把根属性置为 true', () => {
    expect(document.documentElement.hasAttribute('data-lcoder-picker-active')).toBe(false)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt', bubbles: true }))

    const style = document.querySelector<HTMLStyleElement>('style[data-lcoder-picker-cursor]')
    if (style === null) throw new Error('没有注入准星光标样式')
    expect(style.textContent).toContain('html[data-lcoder-picker-active="true"]')
    expect(style.textContent).toContain('cursor: crosshair !important')
    expect(style.textContent).toContain('[data-testid="prototype-preview-hint"] button')
    expect(style.textContent).toContain('cursor: pointer !important')
    expect(document.documentElement.getAttribute('data-lcoder-picker-active')).toBe('true')
  })

  it('Alt keyup 与窗口 blur 撤销准星根属性，样式保留供下次复用', () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt', bubbles: true }))
    expect(document.documentElement.getAttribute('data-lcoder-picker-active')).toBe('true')

    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Alt', bubbles: true }))
    expect(document.documentElement.hasAttribute('data-lcoder-picker-active')).toBe(false)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt', bubbles: true }))
    expect(document.documentElement.getAttribute('data-lcoder-picker-active')).toBe('true')

    window.dispatchEvent(new Event('blur'))
    expect(document.documentElement.hasAttribute('data-lcoder-picker-active')).toBe(false)
    expect(document.querySelector('style[data-lcoder-picker-cursor]')).not.toBeNull()
  })

  it('选择模式开启时松开 Alt 仍保持准星，直到退出选择模式', () => {
    toggle().click()
    expect(document.documentElement.getAttribute('data-lcoder-picker-active')).toBe('true')

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt', bubbles: true }))
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Alt', bubbles: true }))
    expect(document.documentElement.getAttribute('data-lcoder-picker-active')).toBe('true')

    toggle().click()
    expect(document.documentElement.hasAttribute('data-lcoder-picker-active')).toBe(false)
  })

  it('暴露只读视觉体检入口，运行结果含问题与矩形并集', async () => {
    document.body.innerHTML = '<div id="bad" style="color:#fff">白字</div>'
    const bad = document.querySelector<HTMLElement>('#bad')
    if (bad === null) throw new Error('missing bad')
    Object.defineProperty(bad, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ x: 10, y: 20, left: 10, top: 20, right: 110, bottom: 60, width: 100, height: 40, toJSON: () => ({}) }),
    })

    const report = auditApi().run()
    expect(report.issues.map(issue => issue.kind)).toEqual(['low-contrast'])
    expect(report.unionRect?.x).toBe(0)
  })

  it('脚本报错进入体检；换页后清空，旧页错误不带到新页', async () => {
    window.dispatchEvent(new ErrorEvent('error', { message: 'TypeError: boom' }))
    expect(auditApi().run().issues.some(issue => issue.message.includes('TypeError: boom'))).toBe(true)

    document.body.setAttribute('data-active-page', 'audit-page-9')
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(auditApi().run().issues.some(issue => issue.message.includes('TypeError: boom'))).toBe(false)
    document.body.removeAttribute('data-active-page')
  })

  it('体检红框按问题路径绘制，空数组清除', () => {
    document.body.innerHTML = '<div id="bad" style="color:#fff">白字</div>'
    const bad = document.querySelector<HTMLElement>('#bad')
    if (bad === null) throw new Error('missing bad')
    Object.defineProperty(bad, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ x: 24, y: 30, left: 24, top: 30, right: 144, bottom: 70, width: 120, height: 40, toJSON: () => ({}) }),
    })
    const issue = auditApi().run().issues[0]
    if (issue === undefined) throw new Error('缺少体检问题')

    sendAuditMarks([issue.domPath])
    const mark = document.querySelector<HTMLElement>('[data-testid="lcoder-audit-mark"]')
    expect(mark).not.toBeNull()
    expect(mark?.style.border).toContain('dashed')
    expect(mark?.style.left).toBe('24px')

    sendAuditMarks([])
    expect(document.querySelector('[data-testid="lcoder-audit-mark"]')).toBeNull()
  })

  it('下行 selectedAnchors 绘制常驻 #1/#2 标号，上报 HTML 不带标号与浮标', () => {
    document.body.innerHTML = '<div id="a"><span id="b">Hi</span></div>'
    const a = document.querySelector<HTMLElement>('#a')
    const b = document.querySelector<HTMLElement>('#b')
    if (a === null || b === null) throw new Error('missing anchors')
    const pathA = 'body:nth-child(2) > div#a:nth-child(1)'
    const pathB = `${pathA} > span#b:nth-child(1)`

    sendControl({ selectedAnchors: [{ domPath: pathA, index: 1 }, { domPath: pathB, index: 2 }] })
    expect(a.getAttribute('data-lcoder-selected-index')).toBe('1')
    expect(b.getAttribute('data-lcoder-selected-index')).toBe('2')
    const badgeA = [...a.children].find(node => node.hasAttribute('data-lcoder-selected-badge'))
    const badgeB = [...b.children].find(node => node.hasAttribute('data-lcoder-selected-badge'))
    expect([badgeA?.textContent, badgeB?.textContent]).toEqual(['#1', '#2'])
    expect(badgeA?.getAttribute('data-lcoder-canvas-chrome')).toBe('true')
    const style = document.querySelector<HTMLStyleElement>('style[data-lcoder-canvas-selection]')
    expect(style?.textContent).toContain('2.5px solid #2563eb')
    expect(style?.textContent).toContain('background-color:rgba(37,99,235,.14)')
    expect(style?.textContent).toContain('data-lcoder-selected-badge')
    expect(style?.textContent).toContain('pointer-events:none')

    b.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, altKey: true }))
    const info = electron.invoke.mock.calls.at(-1)?.[1] as PrototypeSelectionInfo
    expect(info.html).not.toContain('data-lcoder-selected-index')
    expect(info.html).not.toContain('#2')
    expect(info.html).not.toContain('data-lcoder-selected-badge')
    expect(info.html).toBe('<span id="b">Hi</span>')

    // 浮标文本不能污染父容器的可读名。
    electron.invoke.mockClear()
    a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, altKey: true }))
    expect((electron.invoke.mock.calls.at(-1)?.[1] as PrototypeSelectionInfo).label).toBe('Hi')

    sendControl({ selectedAnchors: [] })
    expect(a.hasAttribute('data-lcoder-selected-index')).toBe(false)
    expect(document.querySelector('[data-lcoder-selected-badge]')).toBeNull()
  })

  it('下行 hoveredDomPath 闪烁对应元素，null 清除', () => {
    const button = document.querySelector<HTMLElement>('#go')
    if (button === null) throw new Error('missing button')
    const path = 'body:nth-child(2) > div#app:nth-child(1) > section.hero:nth-child(1) > button#go:nth-child(1)'

    sendControl({ hoveredDomPath: path })
    expect(button.getAttribute('data-lcoder-canvas-flash')).toBe('true')

    sendControl({ hoveredDomPath: null })
    expect(button.hasAttribute('data-lcoder-canvas-flash')).toBe(false)
  })

  it('下行 focusDomPath 在画布模式上报目标矩形并闪烁，超时自动清除', async () => {
    vi.useFakeTimers()
    try {
      document.body.setAttribute('data-canvas-layout', 'canvas')
      document.body.innerHTML = templateCanvasFixture()
      const target = document.querySelector<HTMLElement>('section[data-tpl-page-id="tpl-page-1"] button.tab')
      if (target === null) throw new Error('missing focus target')
      target.getBoundingClientRect = () => ({
        x: 30, y: 40, left: 30, top: 40, right: 130, bottom: 60, width: 100, height: 20,
        toJSON: () => ({}),
      })
      const messages: unknown[] = []
      const listener = (event: MessageEvent): void => { messages.push(event.data) }
      window.addEventListener('message', listener)

      sendControl({ focusDomPath: TEMPLATE_BROWSE_PATH })
      await vi.advanceTimersByTimeAsync(0)

      const focus = messages.find((message): message is { type: string } => (
        typeof message === 'object' && message !== null && Reflect.get(message, 'type') === 'lcoder-focus-element'
      ))
      expect(focus).toMatchObject({
        pageId: 'tpl-page-1',
        rect: { x: 30, y: 40, width: 100, height: 20 },
      })
      expect(target.getAttribute('data-lcoder-focus-flash')).toBe('true')
      expect(document.querySelector('style[data-lcoder-focus-style]')?.textContent).toContain('lcoder-focus-flash')

      vi.advanceTimersByTime(1200)
      expect(target.hasAttribute('data-lcoder-focus-flash')).toBe(false)
      window.removeEventListener('message', listener)
      document.body.removeAttribute('data-canvas-layout')
    } finally {
      vi.useRealTimers()
    }
  })

  it('跨页匹配同类：普通 Alt 点击带 similarCount，Alt+Shift 批量上报且仅首个带矩形', async () => {
    document.body.innerHTML = templateCanvasFixture()
    const target = document.querySelector<HTMLElement>('section[data-tpl-page-id="tpl-page-1"] button.tab')
    const peer = document.querySelector<HTMLElement>('section[data-tpl-page-id="tpl-page-2"] button.tab')
    if (target === null || peer === null) throw new Error('missing template buttons')
    for (const node of [target, peer]) {
      node.getBoundingClientRect = () => ({
        x: 10, y: 20, left: 10, top: 20, right: 110, bottom: 60, width: 100, height: 40, toJSON: () => ({}),
      })
    }

    target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, altKey: true }))
    const single = electron.invoke.mock.calls.at(-1)?.[1] as PrototypeSelectionInfo
    expect(single.similarCount).toBe(2)
    expect(single.domPath).toBe(TEMPLATE_BROWSE_PATH)

    electron.invoke.mockClear()
    target.dispatchEvent(new MouseEvent('click', {
      bubbles: true, cancelable: true, altKey: true, shiftKey: true,
    }))
    // 批量上报串行发送，等微任务跑完再断言顺序。
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(electron.invoke).toHaveBeenCalledTimes(2)
    const first = electron.invoke.mock.calls[0]?.[1] as PrototypeSelectionInfo
    const second = electron.invoke.mock.calls[1]?.[1] as PrototypeSelectionInfo
    expect(first.domPath).toBe(TEMPLATE_BROWSE_PATH)
    expect(second.domPath).toBe(TEMPLATE_BROWSE_PATH.replace('tpl-page-1', 'tpl-page-2'))
    expect(first.similarCount).toBe(2)
    expect(second.similarCount).toBe(2)
    expect(first.rect).toEqual({ x: 0, y: 0, width: 134, height: 84 })
    expect(Object.hasOwn(second, 'rect')).toBe(false)
  })

  it('下行 selectSimilarDomPath 批量上报全部同类', async () => {
    document.body.innerHTML = templateCanvasFixture()
    sendControl({ selectSimilarDomPath: TEMPLATE_BROWSE_PATH })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(electron.invoke).toHaveBeenCalledTimes(2)
    const paths = electron.invoke.mock.calls.map(call => (call[1] as PrototypeSelectionInfo).domPath)
    expect(paths).toEqual([
      TEMPLATE_BROWSE_PATH,
      TEMPLATE_BROWSE_PATH.replace('tpl-page-1', 'tpl-page-2'),
    ])
  })

  it('静止指针下收到宿主 altPressed 立刻出准星、悬停高亮与标尺，松开复位但保留已选锚点', () => {
    document.body.innerHTML = '<div id="a"><span id="b">Hi</span></div>'
    const a = document.querySelector<HTMLElement>('#a')
    const b = document.querySelector<HTMLElement>('#b')
    if (a === null || b === null) throw new Error('missing anchors')
    const pathA = 'body:nth-child(2) > div#a:nth-child(1)'
    const pathB = `${pathA} > span#b:nth-child(1)`
    a.getBoundingClientRect = () => ({
      x: 10, y: 20, left: 10, top: 20, right: 210, bottom: 120, width: 200, height: 100, toJSON: () => ({}),
    })
    b.getBoundingClientRect = () => ({
      x: 20, y: 30, left: 20, top: 30, right: 120, bottom: 70, width: 100, height: 40, toJSON: () => ({}),
    })

    sendControl({ selectedAnchors: [{ domPath: pathB, index: 1 }] })
    // 鼠标停在元素上但只是划过：没按 Alt 时不高亮、不出准星。
    b.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    expect(b.style.getPropertyValue('outline')).toBe('')
    expect(document.documentElement.hasAttribute('data-lcoder-picker-active')).toBe(false)
    expect(document.querySelector('[data-lcoder-ruler-frame]')).toBeNull()

    // 焦点在右栏、鼠标静止：宿主按下 Alt 后画布要立刻补上点选视觉。
    sendControl({ altPressed: true })
    expect(document.documentElement.getAttribute('data-lcoder-picker-active')).toBe('true')
    expect(b.style.getPropertyValue('outline')).toContain('2px solid')
    expect(document.querySelector('[data-lcoder-ruler-frame]')).not.toBeNull()
    expect(document.querySelector('[data-lcoder-ruler-size]')?.textContent).toBe('100 × 40')
    expect(document.querySelectorAll('[data-lcoder-ruler-line]').length).toBeGreaterThan(0)

    // 松开只撤临时点选效果，锚点 #1 的常驻标记与浮标不动。
    sendControl({ altPressed: false })
    expect(document.documentElement.hasAttribute('data-lcoder-picker-active')).toBe(false)
    expect(b.style.getPropertyValue('outline')).toBe('')
    expect(document.querySelector('[data-lcoder-ruler-frame]')).toBeNull()
    expect(b.getAttribute('data-lcoder-selected-index')).toBe('1')
    expect([...b.children].some(node => node.hasAttribute('data-lcoder-selected-badge'))).toBe(true)
  })

  it('宿主 Alt 状态优先于画布本地键盘，避免两条通道互相拉扯', () => {
    sendControl({ altPressed: false })
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt', bubbles: true }))
    // 宿主说没按：画布自己的 keydown 不再自行点亮准星。
    expect(document.documentElement.hasAttribute('data-lcoder-picker-active')).toBe(false)

    sendControl({ altPressed: true })
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Alt', bubbles: true }))
    // 宿主仍按住 Alt：画布里的 keyup 不能提前关掉准星。
    expect(document.documentElement.getAttribute('data-lcoder-picker-active')).toBe('true')

    sendControl({ altPressed: false })
    expect(document.documentElement.hasAttribute('data-lcoder-picker-active')).toBe(false)
  })
})

/** 三页模板画布：前两页有同结构同文案的「浏览」按钮，第三页文案不同。 */
const TEMPLATE_BROWSE_PATH = 'section[data-tpl-page-id="tpl-page-1"] > div.preview-mobile:nth-child(1) > div.tabbar:nth-child(1) > button.tab:nth-child(1)'

function templateCanvasFixture(): string {
  const page = (id: string, name: string, labels: readonly string[]): string =>
    `<section class="lcoder-tpl-page" data-tpl-page-id="${id}" data-tpl-page-name="${name}">`
    + `<header class="lcoder-inf-board-head" data-lcoder-canvas-chrome>${name}</header>`
    + '<div class="lcoder-inf-frame"><div class="lcoder-inf-scaler"><div class="lcoder-canvas lcoder-canvas-mobile">'
    + '<div class="lcoder-phone"><div class="lcoder-phone-body"><div class="preview-mobile">'
    + `<div class="tabbar">${labels.map(label => `<button class="tab">${label}</button>`).join('')}</div>`
    + '</div></div></div></div></div></div></section>'
  return [
    page('tpl-page-1', '商城首页', ['浏览', '我的']),
    page('tpl-page-2', '商品分类', ['浏览', '我的']),
    // 第三页结构不同，只参与首类名 + 文案的兜底匹配。
    '<section class="lcoder-tpl-page" data-tpl-page-id="tpl-page-3" data-tpl-page-name="购物车">'
      + '<header class="lcoder-inf-board-head" data-lcoder-canvas-chrome>购物车</header>'
      + '<div class="lcoder-inf-frame"><div class="lcoder-inf-scaler"><div class="lcoder-canvas lcoder-canvas-mobile">'
      + '<div class="lcoder-phone"><div class="lcoder-phone-body"><div class="preview-mobile">'
      + '<div class="actions"><button class="primary">结算</button></div>'
      + '</div></div></div></div></div></div></section>',
  ].join('')
}

/** 触发 preload 订阅的工作台检查器控制。 */
function sendControl(payload: unknown): void {
  const entry = inspectListenerCall
  if (entry === undefined) throw new Error('没有订阅工作台检查器控制')
  const listener = entry[1] as (event: unknown, value: unknown) => void
  listener({}, payload)
}
