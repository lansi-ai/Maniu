// @vitest-environment jsdom
/** T-323/T-353：素材库详情改为「组件预览 / 设计契约 / 样式令牌」三段视图。 */
import { act } from 'react'
import { readFileSync } from 'node:fs'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { PrototypeLibraryPage } from '../src/pages/prototype-library.tsx'
import { translate, type Translate } from '../src/locale.ts'
import { BUILTIN_PROTOTYPE_LIBRARIES } from '../src/prototype/libraries.ts'
import { buildPatternPreviewHtml } from '../src/prototype/patterns.ts'

const zh: Translate = (key, params) => translate('zh', key, params)

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true })
  Object.defineProperty(globalThis, 'CSS', {
    configurable: true,
    value: { escape: (value: string) => value.replace(/[^\w-]/g, '\\$&') },
  })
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

async function press(node: Element | null): Promise<void> {
  expect(node).not.toBeNull()
  await act(async () => {
    ;(node as HTMLElement).click()
    await new Promise(resolve => setTimeout(resolve, 0))
  })
}

describe('资源库页面', () => {
  it('三栏切换，素材卡只留名称、密度与色点，契约收进弹窗', async () => {
    await act(async () => { root.render(<PrototypeLibraryPage t={zh} />) })

    expect(container.querySelector('[data-testid="page-prototype-library"] h2')).toBeNull()
    expect(container.querySelector('.page-sub')).toBeNull()
    expect(container.querySelector('.page-head .proto-lib-section-switch')).not.toBeNull()
    expect(container.querySelector('[data-testid="proto-lib-section-styles"]')?.getAttribute('aria-selected')).toBe('true')
    expect(container.querySelector('[data-testid="proto-lib-section-styles"]')?.getAttribute('data-selected')).toBe('true')
    expect(container.querySelector('[data-testid="proto-lib-section-templates"]')?.getAttribute('aria-selected')).toBe('false')
    expect(container.querySelector('[data-testid="proto-lib-section-projects"]')?.getAttribute('aria-selected')).toBe('false')
    expect(container.querySelectorAll('[data-testid="proto-lib-card"]')).toHaveLength(7)
    // 风格卡不再渲染长句描述和三个小图标按钮。
    expect(container.querySelector('.proto-lib-card-feature')).toBeNull()
    expect(container.querySelector('[data-testid="proto-lib-set-default"]')).toBeNull()
    expect(container.querySelector('.proto-lib-card-foot')).toBeNull()

    await press(container.querySelector('[data-testid="proto-lib-section-templates"]'))
    expect(container.querySelector('[data-testid="proto-tpl-panel"]')).not.toBeNull()
    await press(container.querySelector('[data-testid="proto-lib-section-projects"]'))
    expect(container.querySelector('[data-testid="proto-lib-projects-refresh"]')).not.toBeNull()
    await press(container.querySelector('[data-testid="proto-lib-section-styles"]'))
    expect(container.querySelector('.proto-lib-workspace')).not.toBeNull()

    await press(container.querySelector('[data-testid="proto-lib-contract-open"]'))
    expect(document.body.querySelector('[data-testid="proto-lib-contract-modal"]')).not.toBeNull()
    expect(document.body.querySelector('[data-testid="proto-lib-tokens-css"]')?.textContent).toContain(':root')
    expect(document.body.querySelector('[data-testid="proto-lib-base-css"]')?.textContent).toContain('.ui-btn')
    expect(document.body.querySelector('[data-testid="proto-lib-copy-tokens"]')).not.toBeNull()
  })

  it('预览顶部二级胶囊切换基础组件与手机/桌面母版，并随亮暗与切库换肤', async () => {
    await act(async () => { root.render(<PrototypeLibraryPage t={zh} />) })

    expect(container.querySelector('[data-testid="proto-lib-preview-mode-specimen"]')?.getAttribute('aria-selected')).toBe('true')
    expect(container.querySelector('[data-testid="proto-lib-pattern-list"]')).toBeNull()

    await press(container.querySelector('[data-testid="proto-lib-preview-mode-mobile"]'))
    expect(container.querySelector('[data-testid="proto-lib-pattern-list"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="proto-lib-pattern-split"]')).not.toBeNull()
    expect(container.querySelectorAll('[data-testid^="proto-lib-pattern-mobile."]')).toHaveLength(6)
    expect(container.querySelector('.proto-lib-phone-frame')).not.toBeNull()
    expect(container.querySelector('[data-testid="proto-lib-pattern-overlay"]')).not.toBeNull()
    const base = BUILTIN_PROTOTYPE_LIBRARIES[0]
    expect(base).toBeDefined()
    if (base === undefined) return
    const iframe = container.querySelector('[data-testid="proto-lib-pattern-iframe"]')
    expect(iframe?.getAttribute('sandbox')).toBe('allow-scripts')
    expect(iframe?.getAttribute('srcdoc')).toBe(buildPatternPreviewHtml(base, 'mobile.home', 'light', zh))

    await press(container.querySelector('[data-testid="proto-lib-pattern-mobile.profile-grid"]'))
    const profile = container.querySelector('[data-testid="proto-lib-pattern-iframe"]')?.getAttribute('srcdoc') ?? ''
    expect(profile).toContain('ui-icon-grid')
    expect(profile).toContain('data-open-sheet')

    await press(container.querySelector('[data-testid="proto-lib-theme-dark"]'))
    const dark = container.querySelector('[data-testid="proto-lib-pattern-iframe"]')?.getAttribute('srcdoc') ?? ''
    expect(dark).toContain('data-theme="dark"')
    expect(dark).not.toBe(profile)

    await press(container.querySelector('[data-testid="proto-lib-preview-mode-desktop"]'))
    expect(container.querySelectorAll('[data-testid^="proto-lib-pattern-desktop."]')).toHaveLength(4)
    expect(container.querySelector('.proto-lib-desktop-frame')).not.toBeNull()
    expect(container.querySelector('[data-testid="proto-lib-pattern-iframe"]')?.getAttribute('srcdoc')).toContain('preview-desktop')

    await press(container.querySelector('[data-testid="proto-lib-preview-mode-specimen"]'))
    expect(container.querySelector('[data-testid="proto-lib-preview-iframe"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="proto-lib-pattern-iframe"]')).toBeNull()
    expect(container.querySelector('[data-testid="proto-lib-pattern-split"]')).toBeNull()
  })

  it('三栏与项目分类的选中态使用高对比样式', () => {
    const css = readFileSync('packages/lcoder/client/src/pages/workbench.css', 'utf8')
    expect(css).toContain("#root .proto-lib-section-switch .tabs__tab[data-selected='true']")
    expect(css).toContain('background: var(--surface);')
    expect(css).toContain('color: var(--foreground);')
    expect(css).toContain('box-shadow: 0 1px 3px rgba(0, 0, 0, 0.08);')
    expect(css).toContain('#root .starter-cat.active,')
    expect(css).toContain('background: var(--accent, #006FEE);')
    expect(css).toContain('color: #ffffff;')
  })
})
