// @vitest-environment jsdom
/** 标题栏：页面标题与左侧控件之外只有贴边窗口按钮，账号入口已移到设置页。 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Titlebar } from '../src/shell/titlebar.tsx'
import { translate, type Translate } from '../src/locale.ts'

const t: Translate = (key, params) => translate('zh', key, params)

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true })
  Object.defineProperty(window, 'lcoder', {
    configurable: true,
    value: { window: async () => {} },
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
  Reflect.deleteProperty(window, 'lcoder')
})

function query(testId: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
}

function render(maximized: boolean, pageTitle = '设置'): void {
  act(() => {
    root.render(
      <Titlebar
        t={t}
        windowState={{ maximized, fullscreen: false }}
        pageTitle={pageTitle}
      />,
    )
  })
}

describe('Titlebar', () => {
  it('不再渲染账号入口，标题栏只保留页面标题', () => {
    render(false, '设置')
    expect(query('account-button')).toBeNull()
    expect(query('account-menu')).toBeNull()
    expect(container.querySelector('.account-entry')).toBeNull()
    expect(query('titlebar-page-title')?.textContent).toBe('设置')
    expect(container.textContent).not.toContain('剩余额度')
    expect(container.textContent).not.toContain('个人中心')
  })

  it('窗口按钮仍齐全，最小化、最大化与关闭各有无障碍名', () => {
    render(false)
    const buttons = [...container.querySelectorAll<HTMLButtonElement>('.window-buttons button')]
    expect(buttons).toHaveLength(3)
    expect(buttons.map(button => button.dataset.action)).toEqual(['minimize', 'maximize', 'close'])
    expect(buttons.map(button => button.getAttribute('aria-label'))).toEqual(['最小化', '最大化', '关闭'])
    expect(query('window-minimize')).not.toBeNull()
    expect(query('window-maximize')?.getAttribute('data-maximized')).toBe('false')
    expect(query('window-close')).not.toBeNull()
  })

  it('最大化时按钮切到还原语义并标出窗口状态', () => {
    render(true)
    expect(query('titlebar')?.getAttribute('data-maximized')).toBe('true')
    expect(query('window-maximize')?.getAttribute('aria-label')).toBe('还原')
    expect(query('window-maximize')?.getAttribute('data-maximized')).toBe('true')
  })

  it('左侧控件按需渲染在独立区域里', () => {
    act(() => {
      root.render(
        <Titlebar t={t} windowState={{ maximized: false, fullscreen: false }} leading={<button type="button">返回</button>} />,
      )
    })
    expect(container.querySelector('.titlebar-leading')?.textContent).toBe('返回')
    expect(query('titlebar-page-title')).toBeNull()
  })
})
