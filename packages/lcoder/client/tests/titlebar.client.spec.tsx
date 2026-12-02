// @vitest-environment jsdom
/** 标题栏：页面标题与左侧控件之外不再自绘窗口按钮，右上角交给原生覆盖层。 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Titlebar } from '../src/shell/titlebar.tsx'

let container: HTMLDivElement
let root: Root
const windowCall = vi.fn(async () => {})

beforeEach(() => {
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true })
  Object.defineProperty(window, 'lcoder', {
    configurable: true,
    value: { window: windowCall },
  })
  windowCall.mockClear()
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

  it('不再自绘窗口按钮，避免与原生覆盖层重复', () => {
    render(false)
    expect(container.querySelector('.window-buttons')).toBeNull()
    expect(container.querySelector('.titlebar-tools')).toBeNull()
    expect(query('window-minimize')).toBeNull()
    expect(query('window-maximize')).toBeNull()
    expect(query('window-close')).toBeNull()
    expect(container.querySelectorAll('button')).toHaveLength(0)
  })

  it('最大化态仍标在标题栏上，供样式与状态判断使用', () => {
    render(true)
    expect(query('titlebar')?.getAttribute('data-maximized')).toBe('true')
  })

  it('中段拖拽区双击切换最大化，且不与固定 IPC 通道脱钩', () => {
    render(false)
    const drag = container.querySelector<HTMLElement>('.titlebar-drag')
    expect(drag).not.toBeNull()
    act(() => { drag?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })) })
    expect(windowCall).toHaveBeenCalledWith('toggle-maximize')
  })

  it('左侧控件按需渲染在独立区域里', () => {
    act(() => {
      root.render(
        <Titlebar windowState={{ maximized: false, fullscreen: false }} leading={<button type="button">返回</button>} />,
      )
    })
    expect(container.querySelector('.titlebar-leading')?.textContent).toBe('返回')
    expect(query('titlebar-page-title')).toBeNull()
  })

  it('右侧常驻入口渲染在拖拽区之后的 no-drag 区域', () => {
    act(() => {
      root.render(
        <Titlebar windowState={{ maximized: false, fullscreen: false }} trailing={<span>活动会话</span>} />,
      )
    })
    const trailing = container.querySelector('.titlebar-trailing')
    expect(trailing?.textContent).toBe('活动会话')
    expect(trailing?.classList.contains('window-no-drag')).toBe(true)
    expect(container.querySelector('.titlebar-drag + .titlebar-trailing')).not.toBeNull()
  })
})

describe('原生标题栏净空与拖拽区样式', () => {
  const styles = readFileSync(resolve(import.meta.dirname, '../src/styles.css'), 'utf8')
  const index = readFileSync(resolve(import.meta.dirname, '../src/index.css'), 'utf8')
  const workbench = readFileSync(resolve(import.meta.dirname, '../src/pages/workbench.css'), 'utf8')

  function block(source: string, selector: string): string {
    const start = source.indexOf(`${selector} {`)
    return start < 0 ? '' : source.slice(start, source.indexOf('}', start))
  }

  it('标题栏右侧给原生窗口按钮留 138px，自绘按钮与拖拽补丁样式已删除', () => {
    expect(styles).toContain('padding: 0 138px 0 18px;')
    for (const dead of ['.window-buttons', '.gate-window-buttons', '.window-gutter', '.titlebar-pad', '.titlebar-tools']) {
      expect(styles).not.toContain(dead)
    }
    expect(index).not.toContain('.window-gutter')
    expect(index).not.toContain('.titlebar-pad')
  })

  it('拖拽区不加背景滤镜，门禁拖拽带右侧同样留出 138px', () => {
    expect(index).toContain('.gate-drag {')
    expect(styles).toContain('  right: 138px;\n  z-index: 30;')
    expect(index).not.toContain('backdrop-filter: blur')
    for (const [source, selector] of [[styles, '.titlebar-drag'], [styles, '.gate-drag'], [workbench, '.nav-header']] as const) {
      const body = block(source, selector)
      expect(body, selector).not.toBe('')
      expect(body, selector).toContain('-webkit-app-region: drag;')
      expect(body, selector).not.toContain('backdrop-filter: blur')
    }
  })

  it('左侧控件区显式 no-drag，拖拽只看中段空白', () => {
    expect(styles).toContain('.titlebar-leading {')
    expect(styles).toContain('  flex: 0 0 auto;\n  -webkit-app-region: no-drag;\n}')
    expect(index).toContain('.titlebar-leading,\n  .titlebar-leading * {\n    -webkit-app-region: no-drag;\n  }')
  })
})
