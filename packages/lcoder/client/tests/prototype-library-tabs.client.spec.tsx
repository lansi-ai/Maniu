// @vitest-environment jsdom
/** T-323/T-353：素材库详情改为「组件预览 / 设计契约 / 样式令牌」三段视图。 */
import { act } from 'react'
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

describe('素材库页面', () => {
  it('标题与默认分区保持组件预览，三段 Tab 都可切换', async () => {
    await act(async () => { root.render(<PrototypeLibraryPage t={zh} />) })

    expect(container.querySelector('[data-testid="page-prototype-library"] h2')?.textContent).toBe('素材库')
    expect(container.querySelector('[data-testid="proto-lib-tabs"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="proto-lib-tab-preview"]')?.getAttribute('aria-selected')).toBe('true')
    expect(container.querySelector('[data-testid="proto-lib-tab-contract"]')?.getAttribute('aria-selected')).toBe('false')
    expect(container.querySelector('[data-testid="proto-lib-tab-tokens"]')?.getAttribute('aria-selected')).toBe('false')
    expect(container.querySelectorAll('[data-testid="proto-lib-card"]')).toHaveLength(7)

    await press(container.querySelector('[data-testid="proto-lib-tab-contract"]'))
    expect(container.querySelector('[data-testid="proto-lib-tab-contract"]')?.getAttribute('aria-selected')).toBe('true')
    expect(container.querySelector('[data-testid="proto-lib-panel-contract"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="proto-lib-panel-preview"]')).toBeNull()

    await press(container.querySelector('[data-testid="proto-lib-tab-tokens"]'))
    expect(container.querySelector('[data-testid="proto-lib-tab-tokens"]')?.getAttribute('aria-selected')).toBe('true')
    expect(container.querySelector('[data-testid="proto-lib-panel-tokens"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="proto-lib-panel-contract"]')).toBeNull()

    await press(container.querySelector('[data-testid="proto-lib-tab-preview"]'))
    expect(container.querySelector('[data-testid="proto-lib-panel-preview"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="proto-lib-panel-tokens"]')).toBeNull()
  })

  it('预览顶部二级胶囊切换基础组件与手机/桌面母版，并随亮暗与切库换肤', async () => {
    await act(async () => { root.render(<PrototypeLibraryPage t={zh} />) })

    expect(container.querySelector('[data-testid="proto-lib-preview-mode-specimen"]')?.getAttribute('aria-pressed')).toBe('true')
    expect(container.querySelector('[data-testid="proto-lib-pattern-list"]')).toBeNull()

    await press(container.querySelector('[data-testid="proto-lib-preview-mode-mobile"]'))
    expect(container.querySelector('[data-testid="proto-lib-pattern-list"]')).not.toBeNull()
    expect(container.querySelectorAll('[data-testid^="proto-lib-pattern-mobile."]')).toHaveLength(6)
    expect(container.querySelector('.proto-lib-phone-frame')).not.toBeNull()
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
  })
})
