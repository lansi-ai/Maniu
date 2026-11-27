// @vitest-environment jsdom
/** T-323/T-353：素材库详情改为「组件预览 / 设计契约 / 样式令牌」三段视图。 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { PrototypeLibraryPage } from '../src/pages/prototype-library.tsx'
import { translate, type Translate } from '../src/locale.ts'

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
})
