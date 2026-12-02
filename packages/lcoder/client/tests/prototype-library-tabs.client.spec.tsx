// @vitest-environment jsdom
/** T-323/T-353：素材库详情改为「组件预览 / 设计契约 / 样式令牌」三段视图。 */
import { act } from 'react'
import { readFileSync } from 'node:fs'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { PrototypeLibraryPage } from '../src/pages/prototype-library.tsx'
import { translate, type Translate } from '../src/locale.ts'
import { readPreferences, resolveAppearance } from '../src/prefs.ts'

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
    expect(container.querySelectorAll('[data-testid="proto-lib-card"]')).toHaveLength(11)
    // 风格卡不再渲染长句描述和三个小图标按钮。
    expect(container.querySelector('.proto-lib-card-feature')).toBeNull()
    expect(container.querySelector('[data-testid="proto-lib-set-default"]')).toBeNull()
    expect(container.querySelector('.proto-lib-card-foot')).toBeNull()

    await press(container.querySelector('[data-testid="proto-lib-section-templates"]'))
    expect(container.querySelector('[data-testid="proto-tpl-panel"]')).not.toBeNull()
    await press(container.querySelector('[data-testid="proto-lib-section-projects"]'))
    expect(container.querySelector('[data-testid="proto-lib-cloud-refresh"]')).not.toBeNull()
    await press(container.querySelector('[data-testid="proto-lib-section-styles"]'))
    expect(container.querySelector('.proto-lib-workspace')).not.toBeNull()

    await press(container.querySelector('[data-testid="proto-lib-contract-open"]'))
    expect(document.body.querySelector('[data-testid="proto-lib-contract-modal"]')).not.toBeNull()
    expect(document.body.querySelector('[data-testid="proto-lib-tokens-css"]')?.textContent).toContain(':root')
    expect(document.body.querySelector('[data-testid="proto-lib-base-css"]')?.textContent).toContain('.ui-btn')
    expect(document.body.querySelector('[data-testid="proto-lib-copy-tokens"]')).not.toBeNull()
  })

  it('素材 Tab 只保留基础组件展板，不再有母版切换条', async () => {
    await act(async () => { root.render(<PrototypeLibraryPage t={zh} />) })

    expect(container.querySelector('[data-testid="proto-lib-preview-mode-specimen"]')).toBeNull()
    expect(container.querySelector('[data-testid="proto-lib-preview-mode-mobile"]')).toBeNull()
    expect(container.querySelector('[data-testid="proto-lib-preview-mode-desktop"]')).toBeNull()
    expect(container.querySelector('[data-testid="proto-lib-pattern-list"]')).toBeNull()
    expect(container.querySelector('[data-testid="proto-lib-pattern-split"]')).toBeNull()
    expect(container.querySelector('[data-testid="proto-lib-preview-iframe"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="proto-lib-contract-open"]')).not.toBeNull()

    // 未点过亮暗时预览跟随程序解析主题（默认暗夜），不再固定 light。
    const initialTheme = resolveAppearance(readPreferences(localStorage).skin)
    const initial = container.querySelector('[data-testid="proto-lib-preview-iframe"]')?.getAttribute('srcdoc') ?? ''
    expect(initial).toContain(`data-theme="${initialTheme}"`)
    await press(container.querySelector('[data-testid="proto-lib-theme-light"]'))
    const light = container.querySelector('[data-testid="proto-lib-preview-iframe"]')?.getAttribute('srcdoc') ?? ''
    expect(light).toContain('data-theme="light"')
    await press(container.querySelector('[data-testid="proto-lib-theme-dark"]'))
    const dark = container.querySelector('[data-testid="proto-lib-preview-iframe"]')?.getAttribute('srcdoc') ?? ''
    expect(dark).toContain('data-theme="dark"')
    expect(dark).not.toBe(light)
  })

  it('主题色条实时换色并可一键恢复原主色', async () => {
    await act(async () => { root.render(<PrototypeLibraryPage t={zh} />) })

    const bar = container.querySelector('[data-testid="proto-lib-accent-bar"]')
    expect(bar).not.toBeNull()
    expect(bar?.querySelectorAll('[data-testid^="proto-lib-accent-swatch-"]')).toHaveLength(6)
    expect(container.querySelector('[data-testid="proto-lib-accent-picker"]')?.tagName).toBe('INPUT')
    expect(container.querySelector('[data-testid="proto-lib-accent-reset"]')).toBeNull()

    const srcdoc = (): string =>
      container.querySelector('[data-testid="proto-lib-preview-iframe"]')?.getAttribute('srcdoc') ?? ''
    const original = srcdoc()
    expect(original).not.toContain('--accent: #E1251B;')

    await press(container.querySelector('[data-testid="proto-lib-accent-swatch-E1251B"]'))
    expect(srcdoc()).toContain('--accent: #E1251B;')
    expect(srcdoc()).toContain('color-mix(in srgb, #E1251B 14%, transparent)')
    expect(container.querySelector('[data-testid="proto-lib-accent-reset"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="proto-lib-accent-duplicate"]')).not.toBeNull()

    await press(container.querySelector('[data-testid="proto-lib-accent-reset"]'))
    expect(srcdoc()).toBe(original)
    expect(container.querySelector('[data-testid="proto-lib-accent-reset"]')).toBeNull()

    // 切换左侧素材后临时主色清零，新展板回到原配色。
    await press(container.querySelector('[data-testid="proto-lib-accent-swatch-E1251B"]'))
    expect(srcdoc()).toContain('--accent: #E1251B;')
    const cards = container.querySelectorAll('[data-testid="proto-lib-card-select"]')
    await press(cards[1] ?? null)
    expect(container.querySelector('[data-testid="proto-lib-accent-reset"]')).toBeNull()
    expect(srcdoc()).not.toContain('--accent: #E1251B;')
  })

  it('按当前配色复制会打开复制弹窗并预填临时主色', async () => {
    await act(async () => { root.render(<PrototypeLibraryPage t={zh} />) })

    await press(container.querySelector('[data-testid="proto-lib-accent-swatch-059669"]'))
    await press(container.querySelector('[data-testid="proto-lib-accent-duplicate"]'))

    expect(document.body.querySelector('[data-testid="proto-lib-modal"]')).not.toBeNull()
    const dot = document.body.querySelector('[data-testid="proto-lib-form-color-059669"]')
    expect(dot?.getAttribute('aria-pressed')).toBe('true')
  })

  it('资源库顶栏只有一行：分区与操作按钮同排，没有维护开关', async () => {
    await act(async () => { root.render(<PrototypeLibraryPage t={zh} />) })

    const head = container.querySelector('header[data-testid="proto-lib-head"]')
    expect(head).not.toBeNull()
    expect(head?.querySelector('.proto-lib-head-switches .proto-lib-section-switch')).not.toBeNull()
    const actions = head?.querySelector('.proto-lib-actions')
    expect(actions?.querySelector('[data-testid="proto-lib-cloud-refresh"]')).not.toBeNull()
    expect(actions?.querySelector('[data-testid="proto-lib-import"]')).not.toBeNull()
    expect(container.querySelectorAll('.page-actions')).toHaveLength(1)
    // 维护徽章与草稿开关整体移除，普通用户与管理员共用同一行。
    expect(container.querySelector('[data-testid="cloud-maintenance"]')).toBeNull()
    expect(container.querySelector('[data-testid="cloud-drafts-switch"]')).toBeNull()

    const css = readFileSync('packages/lcoder/client/src/pages/workbench.css', 'utf8')
    expect(css).toContain('max-height: 48px;')
    expect(css).toContain('transform-origin: top center;')
    expect(css).toContain('.cloud-sync-box {')
    expect(css).toContain('.cloud-admin-actions {')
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
