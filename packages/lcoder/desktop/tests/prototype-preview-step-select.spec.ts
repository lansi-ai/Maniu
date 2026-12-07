// @vitest-environment jsdom
/** Alt+方向键逐级扩选：逐级升降、内容与 chrome 边界、点击上报与层级标签生命周期。 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PrototypeSelectionInfo } from '../src/contract.ts'

const electron = vi.hoisted(() => ({ invoke: vi.fn(), on: vi.fn(), send: vi.fn(), exposeInMainWorld: vi.fn() }))
vi.mock('electron', () => ({
  ipcRenderer: { invoke: electron.invoke, on: electron.on, send: electron.send },
  contextBridge: { exposeInMainWorld: electron.exposeInMainWorld },
}))

await import('../src/prototype-preview-preload.ts')

/** 弹窗卡片里的文字叶子、两级父容器与页面内容边界构成完整扩选链。 */
function mountSheet(): void {
  document.body.innerHTML = [
    '<section data-tpl-page-id="tpl-sheet">',
    '<div class="lcoder-phone-body">',
    '<div class="tpl-dt-sheet" id="sheet">',
    '<div class="sheet-body" id="sheet-body"><span id="leaf">规格</span></div>',
    '</div></div></section>',
    '<div data-lcoder-canvas-chrome id="chrome"><span id="chrome-leaf">画布控件</span></div>',
  ].join('')
}

function byId(id: string): HTMLElement {
  const element = document.getElementById(id)
  if (!(element instanceof HTMLElement)) throw new Error(`缺少元素 ${id}`)
  return element
}

function pressAlt(): void {
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt' }))
}

function releaseAlt(): void {
  window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Alt' }))
}

function hover(element: HTMLElement): void {
  element.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
}

function arrow(key: 'ArrowUp' | 'ArrowDown'): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
  window.dispatchEvent(event)
  return event
}

function outlined(element: HTMLElement): boolean {
  return element.style.getPropertyValue('outline').includes('4f8cff')
}

function badge(): Element | null {
  return document.querySelector('[data-lcoder-step-badge="true"]')
}

function lastReported(): PrototypeSelectionInfo {
  const call = electron.invoke.mock.calls.at(-1)
  if (call === undefined) throw new Error('没有上报')
  return call[1] as PrototypeSelectionInfo
}

beforeEach(() => {
  vi.clearAllMocks()
  electron.invoke.mockResolvedValue(undefined)
  releaseAlt()
  const toggle = document.querySelector<HTMLButtonElement>('[data-testid="prototype-preview-select-mode"]')
  if (toggle === null) throw new Error('没有选择模式开关')
  if (toggle.getAttribute('aria-pressed') === 'true') toggle.click()
  mountSheet()
})

describe('逐级扩选', () => {
  it('Alt+ArrowUp 逐级升到弹窗容器，Alt+ArrowDown 逐级退回', () => {
    const leaf = byId('leaf')
    const body = byId('sheet-body')
    const sheet = byId('sheet')
    hover(leaf)
    pressAlt()
    expect(outlined(leaf)).toBe(true)

    expect(arrow('ArrowUp').defaultPrevented).toBe(true)
    expect(outlined(body)).toBe(true)
    expect(outlined(leaf)).toBe(false)
    const badgeEl = badge()
    expect(badgeEl?.className).toBe('tpl-dt-sheet')
    expect(badgeEl?.textContent).toBe('div.sheet-body')
    expect(badgeEl?.getAttribute('style')).toContain('pointer-events: none')
    expect(badgeEl?.parentElement?.hasAttribute('data-lcoder-overlay-node')).toBe(true)

    arrow('ArrowUp')
    expect(outlined(sheet)).toBe(true)
    expect(outlined(body)).toBe(false)
    expect(badge()?.textContent).toBe('div.tpl-dt-sheet')

    arrow('ArrowDown')
    expect(outlined(body)).toBe(true)
    expect(outlined(sheet)).toBe(false)
    arrow('ArrowDown')
    expect(outlined(leaf)).toBe(true)
    expect(outlined(body)).toBe(false)
    expect(badge()).toBeNull()
  })

  it('扩选停在页面内容容器，不越过 html 或画布 chrome', () => {
    const body = document.querySelector<HTMLElement>('.lcoder-phone-body')
    if (body === null) throw new Error('缺少页面正文容器')
    hover(body)
    pressAlt()
    expect(outlined(body)).toBe(true)
    for (let step = 0; step < 3; step += 1) arrow('ArrowUp')
    expect(outlined(body)).toBe(true)
    expect(outlined(document.documentElement)).toBe(false)

    const chromeLeaf = byId('chrome-leaf')
    hover(chromeLeaf)
    arrow('ArrowUp')
    expect(outlined(chromeLeaf)).toBe(true)
    expect(outlined(byId('chrome'))).toBe(false)
  })

  it('松开 Alt 或鼠标换元素立即撤掉层级标签', () => {
    hover(byId('leaf'))
    pressAlt()
    arrow('ArrowUp')
    expect(badge()).not.toBeNull()

    releaseAlt()
    expect(badge()).toBeNull()
    expect(outlined(byId('sheet-body'))).toBe(false)

    pressAlt()
    arrow('ArrowUp')
    expect(badge()).not.toBeNull()
    hover(byId('sheet-body'))
    expect(badge()).toBeNull()
  })

  it('扩选到外层容器后 Alt+Click 上报外层而非叶子节点', () => {
    const leaf = byId('leaf')
    const sheet = byId('sheet')
    hover(leaf)
    pressAlt()
    arrow('ArrowUp')
    arrow('ArrowUp')
    expect(outlined(sheet)).toBe(true)

    leaf.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, altKey: true }))
    expect(electron.invoke).toHaveBeenCalledTimes(1)
    const info = lastReported()
    expect(info.domPath).toContain('div#sheet.tpl-dt-sheet')
    expect(info.domPath).not.toContain('span#leaf')
    expect(info.html).toContain('id="sheet"')
    expect(badge()).toBeNull()
  })
})
