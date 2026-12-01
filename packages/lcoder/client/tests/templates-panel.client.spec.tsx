// @vitest-environment jsdom
/** 素材库「行业与我的模板」：一级切换、分类筛选、搜索与使用回调。 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { translate, type Translate } from '../src/locale.ts'
import { PrototypeLibraryPage } from '../src/pages/prototype-library.tsx'

const zh: Translate = (key, params) => translate('zh', key, params)

let container: HTMLDivElement
let root: Root

async function flush(): Promise<void> {
  for (let index = 0; index < 5; index += 1) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  }
}

async function press(node: Element | null): Promise<void> {
  expect(node).not.toBeNull()
  await act(async () => {
    ;(node as HTMLElement).click()
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  await flush()
}

async function type(node: HTMLInputElement | null, value: string): Promise<void> {
  expect(node).not.toBeNull()
  await act(async () => {
    // oxlint-disable-next-line typescript/unbound-method -- 原生 value setter 必须通过 call 绑定当前输入元素。
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(node, value)
    node?.dispatchEvent(new Event('input', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  await flush()
}

beforeEach(() => {
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true })
  Object.defineProperty(globalThis, 'CSS', {
    configurable: true,
    value: { escape: (value: string) => value.replace(/[^\w-]/g, '\\$&') },
  })
  if (typeof globalThis.ResizeObserver === 'undefined') {
    Object.defineProperty(globalThis, 'ResizeObserver', {
      configurable: true,
      value: class {
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
      },
    })
  }
  localStorage.clear()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
  localStorage.clear()
})

describe('行业与我的模板面板', () => {
  it('一级分段可在设计风格与模板库之间切换', async () => {
    await act(async () => {
      root.render(<PrototypeLibraryPage t={zh} initialSection="templates" />)
    })
    await flush()
    expect(container.querySelector('[data-testid="proto-tpl-panel"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="proto-lib-workspace"]')).toBeNull()

    await press(container.querySelector('[data-testid="proto-lib-section-styles"]'))
    expect(container.querySelector('[data-testid="proto-lib-section-styles"]')?.getAttribute('aria-selected')).toBe('true')
    expect(container.querySelector('.proto-lib-workspace')).not.toBeNull()
    expect(container.querySelector('[data-testid="proto-tpl-panel"]')).toBeNull()

    await press(container.querySelector('[data-testid="proto-lib-section-templates"]'))
    expect(container.querySelector('[data-testid="proto-tpl-panel"]')).not.toBeNull()
  })

  it('6 套官方模板按行业与搜索筛选，卡片不再提供使用入口', async () => {
    await act(async () => {
      root.render(<PrototypeLibraryPage t={zh} initialSection="templates" />)
    })
    await flush()

    expect(container.querySelectorAll('[data-testid="proto-tpl-card"]')).toHaveLength(6)
    expect(container.querySelector('[data-testid="proto-tpl-rail-note"]')).toBeNull()
    const firstCard = container.querySelector('[data-testid="proto-tpl-card"][data-template-id="retail-dual"]')
    expect(firstCard?.querySelectorAll('.proto-tpl-badge')).toHaveLength(2)
    expect(firstCard?.querySelector('.proto-tpl-card-title')?.textContent).toContain('零售商城')
    expect(firstCard?.querySelector('.proto-tpl-card-summary')?.textContent).not.toBe('')
    expect(firstCard?.querySelector('.proto-tpl-card-meta')?.textContent).toContain('页')

    await press(container.querySelector('[data-testid="proto-tpl-cat-retail"]'))
    const retailCards = container.querySelectorAll('[data-testid="proto-tpl-card"]')
    expect(retailCards).toHaveLength(1)
    expect(retailCards[0]?.getAttribute('data-template-id')).toBe('retail-dual')

    await press(container.querySelector('[data-testid="proto-tpl-portal-desktop"]'))
    expect(container.querySelector('[data-testid="proto-tpl-empty"]')).not.toBeNull()

    await press(container.querySelector('[data-testid="proto-tpl-portal-all"]'))
    await press(container.querySelector('[data-testid="proto-tpl-cat-all"]'))
    await type(container.querySelector<HTMLInputElement>('[data-testid="proto-tpl-search"]'), 'CRM')
    const searched = container.querySelectorAll('[data-testid="proto-tpl-card"]')
    expect(searched).toHaveLength(1)
    expect(searched[0]?.getAttribute('data-template-id')).toBe('crm-desktop')
    expect(container.querySelector('[data-testid="proto-tpl-use-crm-desktop"]')).toBeNull()
    expect(container.querySelector('[data-testid="proto-tpl-use-current"]')).toBeNull()

    const detail = container.querySelector('[data-testid="proto-tpl-detail"]')
    expect(detail?.textContent).toContain('模板设计规范')
    expect(detail?.querySelectorAll('[data-testid="proto-tpl-detail-guide"] li').length).toBeGreaterThan(2)
  })

  it('单页模板二级切换承接 10 套母版并实时换肤', async () => {
    await act(async () => {
      root.render(<PrototypeLibraryPage t={zh} initialSection="templates" />)
    })
    await flush()

    expect(container.querySelector('[data-testid="proto-tpl-group-industry"]')?.getAttribute('aria-selected')).toBe('true')
    await press(container.querySelector('[data-testid="proto-tpl-group-patterns"]'))
    expect(container.querySelector('[data-testid="proto-tpl-group-patterns"]')?.getAttribute('aria-selected')).toBe('true')
    expect(container.querySelector('[data-testid="proto-pattern-pane"]')).not.toBeNull()
    expect(container.querySelectorAll('[data-testid^="proto-pattern-item-mobile."]')).toHaveLength(6)
    expect(container.querySelector('[data-testid="proto-pattern-iframe"]')).not.toBeNull()

    const light = container.querySelector('[data-testid="proto-pattern-iframe"]')?.getAttribute('srcdoc') ?? ''
    expect(light).toContain('data-theme="light"')
    await press(container.querySelector('[data-testid="proto-pattern-skin-modern-glass"]'))
    const skinChanged = container.querySelector('[data-testid="proto-pattern-iframe"]')?.getAttribute('srcdoc') ?? ''
    expect(skinChanged).not.toBe(light)
    await press(container.querySelector('[data-testid="proto-pattern-theme-dark"]'))
    const dark = container.querySelector('[data-testid="proto-pattern-iframe"]')?.getAttribute('srcdoc') ?? ''
    expect(dark).toContain('data-theme="dark"')
    expect(dark).not.toBe(skinChanged)

    await press(container.querySelector('[data-testid="proto-pattern-device-desktop"]'))
    expect(container.querySelectorAll('[data-testid^="proto-pattern-item-desktop."]')).toHaveLength(4)
    expect(container.querySelector('.proto-pattern-desktop-frame')).not.toBeNull()
  })

  it('点击页面映射行即时切换真实母版预览，且不再有裸色点', async () => {
    await act(async () => {
      root.render(<PrototypeLibraryPage t={zh} initialSection="templates" />)
    })
    await flush()

    await press(container.querySelector('[data-testid="proto-tpl-card-booking-dual"]'))
    const iframe = container.querySelector('[data-testid="proto-tpl-preview-iframe"]')
    expect(iframe?.getAttribute('sandbox')).toBe('allow-scripts')
    const first = iframe?.getAttribute('srcdoc') ?? ''
    expect(first).toContain('data-theme="light"')
    expect(container.querySelector('.proto-tpl-skin-dot')).toBeNull()
    expect(container.querySelector('.proto-tpl-skin-dots')).toBeNull()
    expect(container.querySelector('[data-testid="proto-tpl-active-device"]')?.textContent).toContain('手机')

    await press(container.querySelector('[data-testid="proto-tpl-page-4"]'))
    expect(container.querySelector('[data-testid="proto-tpl-page-4"]')?.getAttribute('aria-pressed')).toBe('true')
    const second = container.querySelector('[data-testid="proto-tpl-preview-iframe"]')?.getAttribute('srcdoc') ?? ''
    expect(second).not.toBe(first)
    expect(second).toContain('preview-desktop')
    expect(container.querySelector('[data-testid="proto-tpl-active-device"]')?.textContent).toContain('桌面')

    await press(container.querySelector('[data-testid="proto-tpl-preview-theme"]'))
    expect(container.querySelector('.proto-tpl-preview-stage')?.getAttribute('data-theme')).toBe('dark')
  })

  it('详情栏可拖拽调宽，双击恢复默认宽度', async () => {
    await act(async () => {
      root.render(<PrototypeLibraryPage t={zh} initialSection="templates" />)
    })
    await flush()

    const body = container.querySelector<HTMLElement>('.proto-tpl-body')
    const handle = container.querySelector('[data-testid="proto-tpl-resize"]')
    expect(body).not.toBeNull()
    expect(handle).not.toBeNull()
    expect(body?.style.gridTemplateColumns).toContain('420px')

    await act(async () => {
      handle?.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 700 }))
    })
    await act(async () => {
      window.dispatchEvent(new MouseEvent('pointermove', { clientX: 600, bubbles: true }))
    })
    expect(body?.style.gridTemplateColumns).toContain('520px')
    expect(container.querySelector<HTMLElement>('[data-testid="proto-tpl-preview-iframe"]')?.style.pointerEvents).toBe('none')

    await act(async () => {
      window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 600 }))
    })
    expect(container.querySelector<HTMLElement>('[data-testid="proto-tpl-preview-iframe"]')?.style.pointerEvents).toBe('')

    await act(async () => {
      handle?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    })
    expect(body?.style.gridTemplateColumns).toContain('420px')
  })

  it('放大预览弹窗可切换页面与素材并实时重算画布', async () => {
    await act(async () => {
      root.render(<PrototypeLibraryPage t={zh} initialSection="templates" />)
    })
    await flush()

    await press(container.querySelector('[data-testid="proto-tpl-card-booking-dual"]'))
    await press(container.querySelector('[data-testid="proto-tpl-zoom-open"]'))
    expect(document.body.querySelector('[data-testid="proto-tpl-zoom-modal"]')).not.toBeNull()

    const zoomSrc = (): string =>
      document.body.querySelector('[data-testid="proto-tpl-zoom-iframe"]')?.getAttribute('srcdoc') ?? ''
    const first = zoomSrc()
    expect(first).not.toBe('')

    await press(document.body.querySelector('[data-testid="proto-tpl-zoom-page-4"]'))
    const second = zoomSrc()
    expect(second).not.toBe(first)

    await press(document.body.querySelector('[data-testid="proto-tpl-material-trigger"]'))
    await press(document.body.querySelector('[data-testid="proto-tpl-material-minimal-linear"]'))
    expect(zoomSrc()).not.toBe(second)
  })
})
