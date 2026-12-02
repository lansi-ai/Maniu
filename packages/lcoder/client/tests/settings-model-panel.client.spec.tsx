// @vitest-environment jsdom
/** 模型服务卡：默认折叠服务列表，点展开后列出全部 provider 明细行。 */
import { act } from 'react'
import type { JSX } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { translate, type Translate } from '../src/locale.ts'
import { ModelPanel } from '../src/pages/model-panel.tsx'
import type { RemoteResult } from '../src/contract.ts'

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
/** 本地 profile 里的云路由：模型是静态别名，云端列表才是发布内容。 */
const CLOUD_DIRECTORY = [
  { provider: 'lcoder-cloud', displayName: '慢牛云', settingsNs: 'llm.lcoder-cloud', settingsPath: [], declared: true, nativeAuth: undefined },
]
const CLOUD_REGISTERED = [{ id: 'lcoder-cloud', name: '慢牛云' }]
const CLOUD_CATALOG = {
  groups: [{ id: 'lcoder-cloud', models: [{ id: 'deepseek-flash', name: 'DeepSeek Flash' }] }],
  default: { provider: 'lcoder-cloud', model: 'deepseek-flash' },
}
const CLOUD_MODELS = { ok: true, value: { ok: true, value: { models: [{ id: 'hy4-flash-free', displayName: 'HY4-Flash-Free' }] } } }

let container: HTMLDivElement
let root: Root
/** 每次加载都会读一次模型目录，可用来数刷新次数。 */
let catalogLoads = 0
/** 各用例可替换的宿主返回。 */
let directoryAnswer: unknown
let registeredAnswer: unknown
let catalogAnswer: unknown
let cloudAnswer: unknown
/** 面板挂载时注册的事件订阅，用例可以主动推一条宿主事件。 */
let eventHandlers: Array<(event: { name: string }) => void> = []

beforeEach(() => {
  catalogLoads = 0
  directoryAnswer = DIRECTORY
  registeredAnswer = REGISTERED
  catalogAnswer = CATALOG
  cloudAnswer = CLOUD_MODELS
  eventHandlers = []
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true })
  Object.defineProperty(window, 'lcoder', {
    configurable: true,
    value: {
      call: vi.fn(async (namespace: string, method: string) => {
        if (namespace === 'session' && method === 'modelCatalog') catalogLoads += 1
        if (namespace === 'settings' && method === 'describe') return { ok: true, value: { namespaces: [], writable: false } }
        if (namespace === 'llm' && method === 'listConfigurableProviders') return { ok: true, value: directoryAnswer }
        if (namespace === 'llm' && method === 'listProviders') return { ok: true, value: registeredAnswer }
        if (namespace === 'session' && method === 'modelCatalog') return { ok: true, value: catalogAnswer }
        if (namespace === 'credentials' && method === 'describe') return { ok: true, value: {} }
        if (namespace === 'lcoderCloud' && method === 'models') return cloudAnswer
        return { ok: false, error: { code: 'unexpected', message: `${namespace}.${method}` } }
      }),
      onEvent: (handler: (event: { name: string }) => void) => {
        eventHandlers.push(handler)
        return () => {}
      },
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
  it('默认折叠：只显示当前模型胶囊与展开入口，不渲染默认模型明细与 provider 行', async () => {
    await render()
    expect(query('settings-models')).not.toBeNull()
    expect(query('settings-models-readonly')).toBeNull()
    expect(query('settings-default-model')).toBeNull()
    expect(query('settings-default-model-chip')?.textContent).toContain('DeepSeek · DeepSeek Chat')
    expect(query('settings-models-toggle')).not.toBeNull()
    expect(refreshButton()).not.toBeNull()
    expect(rows()).toHaveLength(0)
  })

  it('点击展开后先显示默认模型明细，再渲染全部 provider 行，再点收起后隐藏', async () => {
    await render()
    const toggle = query('settings-models-toggle')
    expect(toggle).not.toBeNull()
    expect(toggle?.textContent).toContain('服务列表（2）')

    await act(async () => { toggle?.click() })
    expect(query('settings-default-model')?.textContent).toContain('DeepSeek · DeepSeek Chat')
    expect(rows()).toHaveLength(2)
    expect(rows().map(row => row.getAttribute('data-provider'))).toEqual(['deepseek-official', 'openai'])
    expect(query('settings-models-toggle')?.getAttribute('aria-expanded')).toBe('true')

    await act(async () => { query('settings-models-toggle')?.click() })
    expect(query('settings-default-model')).toBeNull()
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

  it('刷新未完成时按钮禁用并旋转，focus 只排队一次补读而不并发读取', async () => {
    await render()
    const base = window.lcoder.call.bind(window.lcoder)
    const releases: Array<() => void> = []
    let catalogRequests = 0
    window.lcoder.call = vi.fn(async (namespace: string, method: string, args: object) => {
      if (namespace === 'session' && method === 'modelCatalog') {
        catalogRequests += 1
        await new Promise<void>((resolve) => { releases.push(resolve) })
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

    // 补读排在在途刷新之后：同一时刻仍只有一次读取，按钮继续显示刷新中。
    await act(async () => { releases.shift()?.() })
    expect(catalogRequests).toBe(2)
    expect(isDisabled(refreshButton())).toBe(true)

    await act(async () => { releases.shift()?.() })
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
    window.lcoder.call = vi.fn(async (namespace: string, method: string, args: object): Promise<RemoteResult> => {
      if (namespace === 'settings' && method === 'describe') {
        return { ok: false, error: { code: 'host/down', message: '主机未响应' } }
      }
      return base(namespace, method, args)
    })

    await act(async () => { refreshButton().click() })

    expect(query('settings-models-error')?.textContent).toContain('host/down: 主机未响应')
    expect(rows()).toHaveLength(2)
    expect(query('settings-models-toggle')?.getAttribute('aria-expanded')).toBe('true')
  })
})

describe('切换默认模型', () => {
  it('点选模型后新建空白会话保存默认，并标出「当前」', async () => {
    catalogAnswer = {
      groups: [{ id: 'deepseek-official', models: [
        { id: 'deepseek-chat', name: 'DeepSeek Chat' },
        { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner' },
      ] }],
      default: { provider: 'deepseek-official', model: 'deepseek-chat' },
    }
    await render()
    const base = window.lcoder.call.bind(window.lcoder)
    let created = 0
    let selected: unknown
    window.lcoder.call = vi.fn(async (namespace: string, method: string, args: object): Promise<RemoteResult> => {
      if (namespace === 'session' && method === 'create') {
        created += 1
        return { ok: true, value: { sessionId: 'session-1' } }
      }
      if (namespace === 'session' && method === 'selectModel') {
        selected = args
        catalogAnswer = {
          groups: [{ id: 'deepseek-official', models: [
            { id: 'deepseek-chat', name: 'DeepSeek Chat' },
            { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner' },
          ] }],
          default: { provider: 'deepseek-official', model: 'deepseek-reasoner' },
        }
        return { ok: true, value: undefined }
      }
      return base(namespace, method, args)
    })

    await expandProviderRow('deepseek-official')
    await act(async () => {
      query('settings-model-deepseek-official-deepseek-reasoner')?.click()
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    await act(async () => {})

    expect(created).toBe(1)
    expect(selected).toEqual({ request: { sessionId: 'session-1', provider: 'deepseek-official', model: 'deepseek-reasoner' } })
    expect(query('settings-default-model-chip')?.textContent).toContain('DeepSeek · DeepSeek Reasoner')
    expect(rows().find(item => item.getAttribute('data-provider') === 'deepseek-official')
      ?.querySelector('[data-testid="settings-model-deepseek-official-deepseek-reasoner"]')?.textContent)
      .toContain('当前')
  })

  it('切换失败时在原位报错并保留当前默认模型', async () => {
    catalogAnswer = {
      groups: [{ id: 'deepseek-official', models: [
        { id: 'deepseek-chat', name: 'DeepSeek Chat' },
        { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner' },
      ] }],
      default: { provider: 'deepseek-official', model: 'deepseek-chat' },
    }
    await render()
    await expandProviderRow('deepseek-official')
    const base = window.lcoder.call.bind(window.lcoder)
    window.lcoder.call = vi.fn(async (namespace: string, method: string, args: object): Promise<RemoteResult> => {
      if (namespace === 'session' && (method === 'create' || method === 'selectModel')) {
        return { ok: false, error: { code: 'session/denied', message: '没有权限' } }
      }
      return base(namespace, method, args)
    })

    await act(async () => {
      query('settings-model-deepseek-official-deepseek-reasoner')?.click()
      await new Promise(resolve => setTimeout(resolve, 0))
    })

    expect(query('settings-select-error')?.textContent).toContain('没有权限')
    expect(query('settings-default-model-chip')?.textContent).toContain('DeepSeek · DeepSeek Chat')
  })

  it('写入成功但首次重读仍是旧默认时，一次点击即生效、在途事件不丢、展开行不因 revision 折叠', async () => {
    const models = [
      { id: 'deepseek-chat', name: 'DeepSeek Chat' },
      { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner' },
    ]
    const oldCatalog = { groups: [{ id: 'deepseek-official', models }], default: { provider: 'deepseek-official', model: 'deepseek-chat' } }
    const newCatalog = { groups: [{ id: 'deepseek-official', models }], default: { provider: 'deepseek-official', model: 'deepseek-reasoner' } }
    catalogAnswer = oldCatalog
    await render()
    const opened = await expandProviderRow('deepseek-official')
    expect(opened.querySelector('[data-testid="settings-model-deepseek-official-deepseek-reasoner"]')).not.toBeNull()

    const base = window.lcoder.call.bind(window.lcoder)
    let revision = 0
    let reloads = 0
    let releaseOldSnapshot: (() => void) | undefined
    let releaseNewSnapshot: (() => void) | undefined
    window.lcoder.call = vi.fn(async (namespace: string, method: string, args: object): Promise<RemoteResult> => {
      if (namespace === 'settings' && method === 'describe') {
        return { ok: true, value: { writable: false, namespaces: [{ ns: 'llm.deepseek', value: {}, revision }] } }
      }
      if (namespace === 'session' && method === 'create') return { ok: true, value: { sessionId: 'session-1' } }
      if (namespace === 'session' && method === 'selectModel') {
        // 宿主落盘会让设置命名空间 revision 自增，provider 行的 key 不能跟着变。
        revision += 1
        return { ok: true, value: undefined }
      }
      if (namespace === 'session' && method === 'modelCatalog') {
        reloads += 1
        const answer = { ok: true as const, value: reloads === 1 ? oldCatalog : newCatalog }
        if (reloads === 1) await new Promise<void>((resolve) => { releaseOldSnapshot = resolve })
        if (reloads === 2) await new Promise<void>((resolve) => { releaseNewSnapshot = resolve })
        return answer
      }
      return base(namespace, method, args)
    })

    await act(async () => {
      query('settings-model-deepseek-official-deepseek-reasoner')?.click()
      await new Promise(resolve => setTimeout(resolve, 0))
    })

    // 一次点击就显示新默认，不必再点第二次。
    expect(reloads).toBe(1)
    expect(query('settings-default-model-chip')?.textContent).toContain('DeepSeek · DeepSeek Reasoner')

    // 第一次重读还在途时宿主又发一条事件：这次重读不能因为撞上在途请求被丢掉。
    await act(async () => {
      for (const handler of eventHandlers) handler({ name: 'settings/document-updated' })
    })
    await act(async () => { releaseOldSnapshot?.() })

    expect(reloads).toBeGreaterThanOrEqual(2)
    // 旧快照没有把乐观值倒盖回去，展开的 provider 也没因 revision 自增折叠。
    expect(query('settings-default-model-chip')?.textContent).toContain('DeepSeek · DeepSeek Reasoner')
    expect(query('settings-model-deepseek-official-deepseek-reasoner')).not.toBeNull()
    expect(rows().find(item => item.getAttribute('data-provider') === 'deepseek-official')?.textContent)
      .toContain('默认 DeepSeek Reasoner')

    // 第二次重读拿到新默认后交回宿主快照，展示保持一致。
    await act(async () => { releaseNewSnapshot?.() })
    await act(async () => {})
    expect(reloads).toBeGreaterThanOrEqual(2)
    expect(query('settings-default-model-chip')?.textContent).toContain('DeepSeek · DeepSeek Reasoner')
  })
})

/** 把夹具切到只有一条云路由的本地 profile，模型别名是静态的 `deepseek-flash`。 */
function useCloudFixture(): void {
  directoryAnswer = CLOUD_DIRECTORY
  registeredAnswer = CLOUD_REGISTERED
  catalogAnswer = CLOUD_CATALOG
}

async function expandProviderRow(providerId: string): Promise<HTMLElement> {
  await act(async () => { query('settings-models-toggle')?.click() })
  const row = rows().find(item => item.getAttribute('data-provider') === providerId)
  expect(row).toBeDefined()
  await act(async () => { row?.querySelector('button')?.click() })
  return row as HTMLElement
}

describe('云端模型列表', () => {
  it('云路由切换遇 model-unavailable 时先刷云端模型目录再重试一次', async () => {
    useCloudFixture()
    cloudAnswer = { ok: true, value: { ok: true, value: { models: [
      { id: 'hy4-flash-free', displayName: 'HY4-Flash-Free' },
      { id: 'hy4-flash-pro', displayName: 'HY4-Flash-Pro' },
    ] } } }
    await render()
    const base = window.lcoder.call.bind(window.lcoder)
    const calls: string[] = []
    let selects = 0
    window.lcoder.call = vi.fn(async (namespace: string, method: string, args: object): Promise<RemoteResult> => {
      calls.push(`${namespace}.${method}`)
      if (namespace === 'session' && method === 'create') return { ok: true, value: { sessionId: 'session-1' } }
      if (namespace === 'session' && method === 'selectModel') {
        selects += 1
        if (selects === 1) return { ok: false, error: { code: 'session/model-unavailable', message: '目录里没有这个模型' } }
        catalogAnswer = {
          groups: [{ id: 'lcoder-cloud', models: [
            { id: 'hy4-flash-free', name: 'HY4-Flash-Free' },
            { id: 'hy4-flash-pro', name: 'HY4-Flash-Pro' },
          ] }],
          default: { provider: 'lcoder-cloud', model: 'hy4-flash-pro' },
        }
        return { ok: true, value: undefined }
      }
      return base(namespace, method, args)
    })

    await expandProviderRow('lcoder-cloud')
    calls.length = 0
    await act(async () => {
      query('settings-model-lcoder-cloud-hy4-flash-pro')?.click()
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    await act(async () => {})

    expect(selects).toBe(2)
    expect(calls.slice(0, 4)).toEqual([
      'session.create',
      'session.selectModel',
      'lcoderCloud.models',
      'session.selectModel',
    ])
    expect(query('settings-select-error')).toBeNull()
    expect(query('settings-default-model-chip')?.textContent).toContain('慢牛云 · HY4-Flash-Pro')
  })

  it('云路由行的模型来自云端列表，默认 Chip 与摘要显示云端展示名', async () => {
    useCloudFixture()
    await render()

    expect(query('settings-default-model-chip')?.textContent).toContain('慢牛云 · HY4-Flash-Free')
    expect(query('settings-cloud-fallback')).toBeNull()

    const row = await expandProviderRow('lcoder-cloud')
    expect(query('settings-default-model')?.textContent).toContain('慢牛云 · HY4-Flash-Free')
    expect(row.textContent).toContain('1 个模型')
    expect(row.textContent).toContain('HY4-Flash-Free')
    expect(row.textContent).toContain('hy4-flash-free')
  })

  it('记录里的旧别名不在云端列表内时，默认模型改为云端第一条', async () => {
    useCloudFixture()
    cloudAnswer = { ok: true, value: { ok: true, value: { models: [
      { id: 'hy4-flash-free', displayName: 'HY4-Flash-Free' },
      { id: 'hy4-flash-pro', displayName: 'HY4-Flash-Pro' },
    ] } } }
    await render()

    const row = await expandProviderRow('lcoder-cloud')
    expect(row.textContent).toContain('默认 HY4-Flash-Free')
    expect(row.textContent).not.toContain('默认 deepseek-flash')
    expect(query('settings-default-model-chip')?.textContent).toContain('慢牛云 · HY4-Flash-Free')
  })

  it('云端调用失败时回退本地目录并显示轻量提示', async () => {
    useCloudFixture()
    cloudAnswer = { ok: false, error: { code: 'cloud_unavailable', message: '离线' } }
    await render()

    expect(query('settings-cloud-fallback')?.textContent).toContain('云端模型列表不可用')
    expect(query('settings-default-model-chip')?.textContent).toContain('慢牛云 · DeepSeek Flash')

    const row = await expandProviderRow('lcoder-cloud')
    expect(row.textContent).toContain('DeepSeek Flash')
    expect(row.textContent).toContain('deepseek-flash')
  })

  it('云端返回空列表时不留旧别名，也不显示默认模型', async () => {
    useCloudFixture()
    cloudAnswer = { ok: true, value: { ok: true, value: { models: [] } } }
    await render()

    expect(query('settings-cloud-fallback')).toBeNull()
    expect(query('settings-default-model-chip')?.textContent).toContain('尚未设置默认模型')

    const row = await expandProviderRow('lcoder-cloud')
    expect(row.textContent).not.toContain('DeepSeek Flash')
    expect(row.textContent).not.toContain('deepseek-flash')
    expect(row.textContent).toContain('还没有缓存模型目录。')
  })
})
