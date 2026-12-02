// @vitest-environment jsdom
/** 设置页通用偏好：字体菜单、界面字号步进与重置、四档字重，以及根元素落点。 */
import { act } from 'react'
import type { JSX } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { translate, type Translate } from '../src/locale.ts'
import { usePreferences } from '../src/prefs.ts'
import { SettingsPage } from '../src/pages/settings.tsx'

const t: Translate = (key, params) => translate('zh', key, params)

let container: HTMLDivElement
let root: Root
let writes: Record<string, unknown>[]
let scales: number[]

function Harness(): JSX.Element {
  const prefs = usePreferences()
  return (
    <SettingsPage
      t={t}
      prefs={prefs}
      cloud={null}
      onPersonalCenter={() => {}}
      onCloudChanged={() => {}}
    />
  )
}

beforeEach(() => {
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true })
  // HeroUI Dropdown 的 react-aria 依赖在 jsdom 里调用 CSS.escape，需补最小实现。
  Object.defineProperty(globalThis, 'CSS', { configurable: true, value: { escape: (value: string) => value.replace(/[^\w-]/g, '\\$&') } })
  writes = []
  scales = []
  localStorage.clear()
  document.documentElement.className = ''
  delete document.documentElement.dataset.skin
  delete document.documentElement.dataset.font
  delete document.documentElement.dataset.fontWeight
  document.documentElement.style.zoom = ''
  Object.defineProperty(window, 'lcoder', {
    configurable: true,
    value: {
      call: vi.fn(async () => ({ ok: true, value: { rows: [], status: 'ready', error: null, credentialError: null, writable: false } })),
      onEvent: () => () => {},
      appInfo: async () => ({ version: '1.2.3' }),
      readPreferences: async () => ({ skin: 'dark', font: 'system', fontSize: 14, fontWeight: 'normal', locale: 'zh' }),
      writePreferences: async (patch: Record<string, unknown>) => { writes.push(patch); return patch },
      setUiScale: (factor: number) => { scales.push(factor) },
    },
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
  Reflect.deleteProperty(window, 'lcoder')
  localStorage.clear()
  document.documentElement.className = ''
  delete document.documentElement.dataset.skin
  delete document.documentElement.dataset.font
  delete document.documentElement.dataset.fontWeight
  document.documentElement.style.zoom = ''
})

async function render(): Promise<void> {
  await act(async () => { root.render(<Harness />) })
  await act(async () => {})
}

function query(testId: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
}

function bodyQuery(testId: string): HTMLElement | null {
  return document.body.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
}

async function click(node: HTMLElement | null): Promise<void> {
  expect(node).not.toBeNull()
  await act(async () => {
    node?.click()
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  await act(async () => {})
}

describe('设置页单列结构', () => {
  it('按账号与额度、模型服务、通用、对话阅读排版、关于与更新排序', async () => {
    await render()
    const stack = container.querySelector('.settings-stack')
    expect(stack).not.toBeNull()
    const order = Array.from(stack?.children ?? []).map(node => node.getAttribute('data-testid'))
    expect(order).toEqual(['settings-account', 'settings-models', 'settings-general', 'settings-chat-display', 'settings-about'])
  })

  it('关于与更新显示版本号与产品名', async () => {
    await render()
    expect(query('settings-about')?.textContent).toContain('慢牛 Maniu')
    expect(query('settings-version')?.textContent).toContain('v1.2.3')
  })
})

describe('界面字体', () => {
  it('菜单列出八种字体并切换为等宽', async () => {
    await render()
    await click(query('settings-font-select'))

    for (const font of ['system', 'modern', 'yahei', 'dengxian', 'noto', 'serif', 'kai', 'mono']) {
      expect(bodyQuery(`settings-font-${font}`)).not.toBeNull()
    }

    await click(bodyQuery('settings-font-mono'))
    expect(localStorage.getItem('lcoder.font')).toBe('mono')
    expect(writes).toEqual([{ font: 'mono' }])
    expect(document.documentElement.dataset.font).toBe('mono')
    expect(query('settings-font-select')?.textContent).toContain('等宽（Cascadia）')
  })

  it('每个菜单项用自身字体渲染并带小字预览', async () => {
    await render()
    await click(query('settings-font-select'))
    const item = bodyQuery('settings-font-kai')
    expect(item?.textContent).toContain('Aa 慢牛')
    expect(item?.querySelector<HTMLElement>('.settings-font-name')?.style.fontFamily).toContain('KaiTi')
  })
})

describe('界面字号', () => {
  it('默认 14 px，步进与重置同时写入缓存与 IPC，并同步页面缩放', async () => {
    await render()
    expect(query('settings-font-size-value')?.textContent).toBe('14 px')

    await click(query('settings-font-size-increase'))
    expect(query('settings-font-size-value')?.textContent).toBe('15 px')
    expect(localStorage.getItem('lcoder.fontSize')).toBe('15')
    expect(writes.at(-1)).toEqual({ fontSize: 15 })
    expect(scales.at(-1)).toBe(15 / 14)

    await click(query('settings-font-size-decrease'))
    await click(query('settings-font-size-decrease'))
    expect(query('settings-font-size-value')?.textContent).toBe('13 px')

    await click(query('settings-font-size-reset'))
    expect(query('settings-font-size-value')?.textContent).toBe('14 px')
    expect(localStorage.getItem('lcoder.fontSize')).toBe('14')
    expect(scales.at(-1)).toBe(1)
  })

  it('到上下限时禁用对应按钮', async () => {
    localStorage.setItem('lcoder.fontSize', '18')
    await render()
    expect(query('settings-font-size-value')?.textContent).toBe('18 px')
    expect((query('settings-font-size-increase') as HTMLButtonElement).disabled).toBe(true)

    await click(query('settings-font-size-decrease'))
    expect((query('settings-font-size-increase') as HTMLButtonElement).disabled).toBe(false)

    localStorage.setItem('lcoder.fontSize', '12')
    await act(async () => { root.unmount() })
    root = createRoot(container)
    await render()
    expect(query('settings-font-size-value')?.textContent).toBe('12 px')
    expect((query('settings-font-size-decrease') as HTMLButtonElement).disabled).toBe(true)
    expect(query('settings-font-size-reset')).not.toBeNull()
  })

  it('字号 18 px 时按 14 px 基准放大页面', async () => {
    localStorage.setItem('lcoder.fontSize', '18')
    await render()
    expect(scales.at(-1)).toBe(18 / 14)
    expect(document.documentElement.style.zoom).toBe('')
  })
})

describe('界面粗细', () => {
  it('四档胶囊切换并写 data-font-weight', async () => {
    await render()
    expect(query('settings-font-weight-normal')?.getAttribute('aria-pressed')).toBe('true')

    await click(query('settings-font-weight-bold'))
    expect(localStorage.getItem('lcoder.fontWeight')).toBe('bold')
    expect(writes.at(-1)).toEqual({ fontWeight: 'bold' })
    expect(document.documentElement.dataset.fontWeight).toBe('bold')
    expect(query('settings-font-weight-bold')?.getAttribute('aria-pressed')).toBe('true')
  })
})
