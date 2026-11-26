// @vitest-environment jsdom
/** 模型服务卡：默认折叠服务列表，点展开后列出全部 provider 明细行。 */
import { act } from 'react'
import type { JSX } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { translate, type Translate } from '../src/locale.ts'
import { ModelPanel } from '../src/pages/model-panel.tsx'

const t: Translate = (key, params) => translate('zh', key, params)

const DIRECTORY = [
  { provider: 'deepseek-official', displayName: 'DeepSeek', settingsNs: 'llm.deepseek', settingsPath: ['apiKey'], declared: true, nativeAuth: undefined },
  { provider: 'openai', displayName: 'OpenAI', settingsNs: 'llm.openai', settingsPath: ['apiKey'], declared: true, nativeAuth: undefined },
]
const REGISTERED = [
  { id: 'deepseek-official', name: 'DeepSeek' },
  { id: 'openai', name: 'OpenAI' },
]
const CATALOG = {
  groups: [{ id: 'deepseek-official', models: [{ id: 'deepseek-chat', name: 'DeepSeek Chat' }] }],
  default: { provider: 'deepseek-official', model: 'deepseek-chat' },
}

let container: HTMLDivElement
let root: Root
/** 每次加载都会读一次模型目录，可用来数刷新次数。 */
let catalogLoads = 0

beforeEach(() => {
  catalogLoads = 0
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true })
  Object.defineProperty(window, 'lcoder', {
    configurable: true,
    value: {
      call: vi.fn(async (namespace: string, method: string) => {
        if (namespace === 'session' && method === 'modelCatalog') catalogLoads += 1
        if (namespace === 'settings' && method === 'describe') return { ok: true, value: { namespaces: [], writable: false } }
        if (namespace === 'llm' && method === 'listConfigurableProviders') return { ok: true, value: DIRECTORY }
        if (namespace === 'llm' && method === 'listProviders') return { ok: true, value: REGISTERED }
        if (namespace === 'session' && method === 'modelCatalog') return { ok: true, value: CATALOG }
        if (namespace === 'credentials' && method === 'describe') return { ok: true, value: {} }
        return { ok: false, error: { code: 'unexpected', message: `${namespace}.${method}` } }
      }),
      onEvent: () => () => {},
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
})

function App(): JSX.Element {
  return <ModelPanel t={t} />
}

async function render(): Promise<void> {
  await act(async () => { root.render(<App />) })
  await act(async () => {})
}

function query(testId: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
}

function rows(): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>('[data-testid="settings-provider-row"]'))
}

/** 每次加载都会读一次模型目录，可用来数刷新次数。 */
function catalogCalls(): number {
  return catalogLoads
}

function refreshButton(): HTMLButtonElement {
  const button = query('settings-models-refresh')
  expect(button).not.toBeNull()
  return button as HTMLButtonElement
}

function isDisabled(button: HTMLButtonElement): boolean {
  return button.disabled || button.getAttribute('aria-disabled') === 'true'
}

describe('模型服务卡折叠', () => {
  it('默认折叠：只显示默认模型摘要，不渲染 provider 明细行', async () => {
    await render()
    expect(query('settings-models')).not.toBeNull()
    expect(query('settings-models-readonly')).not.toBeNull()
    expect(query('settings-default-model')?.textContent).toContain('DeepSeek · DeepSeek Chat')
    expect(rows()).toHaveLength(0)
  })

  it('点击展开后渲染全部 provider 行，再点收起后隐藏', async () => {
    await render()
    const toggle = query('settings-models-toggle')
    expect(toggle).not.toBeNull()
    expect(toggle?.textContent).toContain('展开服务列表（2）')

    await act(async () => { toggle?.click() })
    expect(rows()).toHaveLength(2)
    expect(rows().map(row => row.getAttribute('data-provider'))).toEqual(['deepseek-official', 'openai'])
    expect(query('settings-models-toggle')?.textContent).toContain('收起')

    await act(async () => { query('settings-models-toggle')?.click() })
    expect(rows()).toHaveLength(0)
  })
})

describe('模型服务卡刷新', () => {
  it('点击刷新按钮重新读取模型目录，收起状态与默认模型摘要不变', async () => {
    await render()
    const before = catalogCalls()
    expect(query('settings-default-model-chip')?.textContent).toContain('DeepSeek · DeepSeek Chat')

    await act(async () => { refreshButton().click() })

    expect(catalogCalls()).toBe(before + 1)
    expect(rows()).toHaveLength(0)
    expect(query('settings-default-model-chip')?.textContent).toContain('DeepSeek · DeepSeek Chat')
    expect(refreshButton().getAttribute('aria-label')).toBe('刷新模型列表')
  })

  it('刷新未完成时按钮禁用并旋转，focus 不叠加第二次读取', async () => {
    await render()
    const base = window.lcoder.call.bind(window.lcoder)
    let release: (() => void) | undefined
    let catalogRequests = 0
    window.lcoder.call = vi.fn(async (namespace: string, method: string, args: object) => {
      if (namespace === 'session' && method === 'modelCatalog') {
        catalogRequests += 1
        await new Promise<void>((resolve) => { release = resolve })
      }
      return base(namespace, method, args)
    })

    await act(async () => { refreshButton().click() })

    expect(catalogRequests).toBe(1)
    expect(isDisabled(refreshButton())).toBe(true)
    expect(refreshButton().getAttribute('aria-label')).toBe('刷新中…')
    expect(refreshButton().querySelector('svg')?.getAttribute('class')).toContain('spinning')

    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(catalogRequests).toBe(1)

    await act(async () => { release?.() })
    expect(isDisabled(refreshButton())).toBe(false)
    expect(refreshButton().getAttribute('aria-label')).toBe('刷新模型列表')
    expect(refreshButton().querySelector('svg')?.getAttribute('class')).not.toContain('spinning')
  })

  it('窗口重新聚焦时自动刷新', async () => {
    await render()
    const before = catalogCalls()

    await act(async () => { window.dispatchEvent(new Event('focus')) })

    expect(catalogCalls()).toBe(before + 1)
  })

  it('页面恢复可见时自动刷新，隐藏在后台时不刷新', async () => {
    await render()
    const before = catalogCalls()

    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(catalogCalls()).toBe(before)

    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(catalogCalls()).toBe(before + 1)
  })

  it('挂载期间每 60 秒刷新，卸载后 focus 与定时器都不再触发', async () => {
    vi.useFakeTimers()
    try {
      await render()
      const before = catalogCalls()

      await act(async () => { vi.advanceTimersByTime(60_000) })
      expect(catalogCalls()).toBe(before + 1)

      await act(async () => { root.unmount() })
      await act(async () => {
        vi.advanceTimersByTime(60_000)
        window.dispatchEvent(new Event('focus'))
      })
      expect(catalogCalls()).toBe(before + 1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('刷新失败时显示错误并保留已有列表', async () => {
    await render()
    await act(async () => { query('settings-models-toggle')?.click() })
    expect(rows()).toHaveLength(2)

    const base = window.lcoder.call.bind(window.lcoder)
    window.lcoder.call = vi.fn(async (namespace: string, method: string, args: object) => {
      if (namespace === 'settings' && method === 'describe') {
        return { ok: false, error: { code: 'host/down', message: '主机未响应' } }
      }
      return base(namespace, method, args)
    })

    await act(async () => { refreshButton().click() })

    expect(query('settings-models-error')?.textContent).toContain('host/down: 主机未响应')
    expect(rows()).toHaveLength(2)
    expect(query('settings-models-toggle')?.textContent).toContain('收起')
  })
})
