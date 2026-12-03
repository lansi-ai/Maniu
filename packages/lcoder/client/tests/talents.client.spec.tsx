// @vitest-environment jsdom
/** T-372：内置岗位专属模型的读写、卡片/抽屉选择与全部重置。 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { translate, type MessageKey } from '../src/locale.ts'
import { TalentsPage } from '../src/pages/talents.tsx'
import type { BuiltinPresetView } from '../src/talents/model.ts'
import {
  clearAllRoleModels,
  readRoleModels,
  resolveRoleModel,
  ROLE_MODELS_STORAGE_KEY,
  setRoleModel,
  setRoleReasoning,
} from '../src/talents/role-models.ts'
import type { TalentsHandle } from '../src/talents/use-talents.ts'

const t = (key: MessageKey, params?: Readonly<Record<string, string | number>>): string =>
  translate('zh', key, params)

const MODELS = [
  { id: 'deepseek-chat', name: 'DeepSeek Chat' },
  { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner' },
]

function builtin(id: string, overrides: Partial<BuiltinPresetView> = {}): BuiltinPresetView {
  return { id, name: `角色 ${id}`, description: '一句话说明', isDefault: false, ...overrides }
}

function handleOf(overrides: Partial<TalentsHandle> = {}): TalentsHandle {
  return {
    catalog: { plugins: [], presets: [] },
    catalogError: null,
    project: null,
    projectError: null,
    global: [],
    projectTalents: [],
    builtins: [builtin('maniu-pm')],
    builtinsLoading: false,
    builtinsError: null,
    builtinDetails: {},
    loading: false,
    error: null,
    applyErrors: {},
    applied: new Set<string>(),
    busy: false,
    presetNames: {},
    reload: vi.fn(),
    create: vi.fn(async () => null),
    update: vi.fn(async () => null),
    remove: vi.fn(async () => null),
    checkRefs: vi.fn(async () => ({ ok: true as const, sessionIds: [] })),
    inspectBuiltin: vi.fn(),
    initProject: vi.fn(async () => null),
    ...overrides,
  }
}

/** 只给已激活且有模型的 provider 返回目录，其余行不进入下拉。 */
function fakeCall(namespace: string, method: string): Promise<unknown> {
  if (namespace === 'settings' && method === 'describe') {
    return Promise.resolve({ ok: true, value: { writable: true, namespaces: [] } })
  }
  if (namespace === 'llm' && method === 'listConfigurableProviders') {
    return Promise.resolve({ ok: true, value: [] })
  }
  if (namespace === 'llm' && method === 'listProviders') {
    return Promise.resolve({ ok: true, value: [{ id: 'deepseek-account', name: 'DeepSeek' }] })
  }
  if (namespace === 'session' && method === 'modelCatalog') {
    return Promise.resolve({
      ok: true,
      value: {
        groups: [{ id: 'deepseek-account', models: MODELS }],
        default: { provider: 'deepseek-account', model: 'deepseek-chat' },
      },
    })
  }
  if (namespace === 'lcoderCloud' && method === 'models') {
    return Promise.resolve({ ok: true, value: { ok: true, value: { models: [] } } })
  }
  return Promise.resolve({ ok: true, value: {} })
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true })
  // HeroUI Dropdown 的 react-aria 依赖在 jsdom 里调用 CSS.escape，需补最小实现。
  Object.defineProperty(globalThis, 'CSS', { configurable: true, value: { escape: (value: string) => value.replace(/[^\w-]/g, '\\$&') } })
  localStorage.clear()
  Object.defineProperty(window, 'lcoder', {
    configurable: true,
    value: {
      call: vi.fn(fakeCall),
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
  localStorage.clear()
})

async function flush(): Promise<void> {
  for (let index = 0; index < 4; index += 1) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  }
}

function element(testId: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
}

function bodyElement(testId: string): HTMLElement | null {
  return document.body.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
}

async function clickNode(node: HTMLElement | null): Promise<void> {
  expect(node).not.toBeNull()
  await act(async () => {
    node?.click()
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  await flush()
}

async function render(talents: TalentsHandle): Promise<void> {
  act(() => {
    root.render(
      <TalentsPage
        t={t}
        signedIn
        userId="u1"
        project={null}
        talents={talents}
      />,
    )
  })
  await flush()
}

describe('岗位模型绑定存储', () => {
  it('写入时按 currentPresetId 归一化，旧前缀读回同一绑定', () => {
    expect(readRoleModels()).toEqual({})
    setRoleModel('lcoder-review', { provider: 'p2', model: 'm2', label: '厂商 · 模型' })
    expect(resolveRoleModel('maniu-review')).toEqual({ provider: 'p2', model: 'm2', label: '厂商 · 模型' })
    expect(JSON.parse(localStorage.getItem(ROLE_MODELS_STORAGE_KEY) ?? '{}')).toEqual({
      'maniu-review': { provider: 'p2', model: 'm2', label: '厂商 · 模型' },
    })

    localStorage.setItem(ROLE_MODELS_STORAGE_KEY, JSON.stringify({
      'lcoder-pm': { provider: 'p1', model: 'm1' },
    }))
    expect(readRoleModels()).toEqual({ 'maniu-pm': { provider: 'p1', model: 'm1' } })
    expect(resolveRoleModel('lcoder-pm')).toEqual({ provider: 'p1', model: 'm1' })
    expect(resolveRoleModel('maniu-pm')).toEqual({ provider: 'p1', model: 'm1' })
  })

  it('单条清除与全部清空会移除存储，损坏 JSON 安全降级为空对象', () => {
    setRoleModel('maniu-pm', { provider: 'p1', model: 'm1' })
    setRoleModel('maniu-review', { provider: 'p2', model: 'm2' })
    setRoleModel('maniu-pm', null)
    expect(resolveRoleModel('maniu-pm')).toBeNull()
    expect(resolveRoleModel('maniu-review')).not.toBeNull()

    clearAllRoleModels()
    expect(readRoleModels()).toEqual({})
    expect(localStorage.getItem(ROLE_MODELS_STORAGE_KEY)).toBeNull()

    localStorage.setItem(ROLE_MODELS_STORAGE_KEY, '{broken')
    expect(readRoleModels()).toEqual({})
    localStorage.setItem(ROLE_MODELS_STORAGE_KEY, JSON.stringify({
      'maniu-pm': { provider: '', model: 'm1' },
      'maniu-review': { provider: 'p2', model: 'm2' },
    }))
    expect(readRoleModels()).toEqual({ 'maniu-review': { provider: 'p2', model: 'm2' } })
    expect(resolveRoleModel(undefined)).toBeNull()
  })

  it('思考等级随岗位绑定读写，换模型时保留，旧数据缺省为跟随全局', () => {
    setRoleModel('maniu-pm', {
      provider: 'p1',
      model: 'm1',
      reasoningEffort: 'high',
    })
    expect(resolveRoleModel('maniu-pm')).toEqual({ provider: 'p1', model: 'm1', reasoningEffort: 'high' })

    // 换模型不清掉已配置的思考等级。
    setRoleModel('maniu-pm', { provider: 'p2', model: 'm2' })
    expect(resolveRoleModel('maniu-pm')).toEqual({ provider: 'p2', model: 'm2', reasoningEffort: 'high' })

    // 只改等级也保留模型。
    setRoleReasoning('maniu-pm', 'low')
    expect(resolveRoleModel('maniu-pm')).toEqual({ provider: 'p2', model: 'm2', reasoningEffort: 'low' })
    setRoleReasoning('maniu-pm', undefined)
    expect(resolveRoleModel('maniu-pm')).toEqual({ provider: 'p2', model: 'm2' })

    // 旧数据只有模型字段：照常读出，等级按跟随处理。
    localStorage.setItem(ROLE_MODELS_STORAGE_KEY, JSON.stringify({
      'maniu-review': { provider: 'p1', model: 'm1', reasoningEffort: 'unknown' },
    }))
    expect(resolveRoleModel('maniu-review')).toEqual({ provider: 'p1', model: 'm1' })
  })

  it('模型跟随全局时仍可单独保存思考等级', () => {
    setRoleReasoning('maniu-pm', 'medium')
    expect(resolveRoleModel('maniu-pm')).toEqual({ provider: '', model: '', reasoningEffort: 'medium' })
    expect(JSON.parse(localStorage.getItem(ROLE_MODELS_STORAGE_KEY) ?? '{}')).toEqual({
      'maniu-pm': { provider: '', model: '', reasoningEffort: 'medium' },
    })
  })
})

describe('内置岗位模型下拉', () => {
  it('切换模型更新触发器、存储与全部重置入口，点下拉不误触抽屉', async () => {
    await render(handleOf())

    expect(element('builtin-model-select-maniu-pm')?.textContent).toContain('跟随全局默认')
    expect(element('builtin-models-reset-all')).toBeNull()

    await clickNode(element('builtin-model-select-maniu-pm'))
    // 下拉挂在 Portal 里，点它不能触发卡片的抽屉。
    expect(element('builtin-detail')).toBeNull()
    await clickNode(bodyElement('builtin-model-select-maniu-pm-option-deepseek-account-deepseek-reasoner'))

    expect(element('builtin-model-select-maniu-pm')?.textContent).toContain('DeepSeek · DeepSeek Reasoner')
    expect(JSON.parse(localStorage.getItem(ROLE_MODELS_STORAGE_KEY) ?? '{}')).toEqual({
      'maniu-pm': {
        provider: 'deepseek-account',
        model: 'deepseek-reasoner',
        label: 'DeepSeek · DeepSeek Reasoner',
      },
    })

    const reset = element('builtin-models-reset-all')
    expect(reset).not.toBeNull()
    await clickNode(reset)
    expect(element('builtin-model-select-maniu-pm')?.textContent).toContain('跟随全局默认')
    expect(element('builtin-models-reset-all')).toBeNull()
    expect(localStorage.getItem(ROLE_MODELS_STORAGE_KEY)).toBeNull()
  })

  it('抽屉详情复用同一绑定，卡片切换的选择立即可见', async () => {
    setRoleModel('maniu-pm', { provider: 'deepseek-account', model: 'deepseek-chat', label: 'DeepSeek · DeepSeek Chat' })
    await render(handleOf())

    const card = container.querySelector<HTMLElement>('[data-testid="builtin-card"][data-builtin-id="maniu-pm"]')
    await clickNode(card)
    const drawer = element('builtin-detail')
    expect(drawer).not.toBeNull()
    const picker = drawer?.querySelector<HTMLElement>('[data-testid="builtin-model-select-maniu-pm"]')
    expect(picker?.textContent).toContain('DeepSeek · DeepSeek Chat')
  })

  it('抽屉五段选择器保存默认思考等级，卡片底部立即显示生效等级', async () => {
    setRoleModel('maniu-pm', { provider: 'deepseek-account', model: 'deepseek-chat', label: 'DeepSeek · DeepSeek Chat' })
    await render(handleOf())

    expect(element('talent-effort-pill')?.textContent).toContain('思考：跟随')
    const card = container.querySelector<HTMLElement>('[data-testid="builtin-card"][data-builtin-id="maniu-pm"]')
    await clickNode(card)

    const picker = element('talent-effort-picker')
    expect(picker).not.toBeNull()
    expect(picker?.querySelectorAll('[data-testid^="talent-effort-picker-"]')).toHaveLength(5)
    await clickNode(element('talent-effort-picker-high'))

    expect(JSON.parse(localStorage.getItem(ROLE_MODELS_STORAGE_KEY) ?? '{}')).toEqual({
      'maniu-pm': {
        provider: 'deepseek-account',
        model: 'deepseek-chat',
        label: 'DeepSeek · DeepSeek Chat',
        reasoningEffort: 'high',
      },
    })
    expect(element('talent-effort-pill')?.textContent).toContain('思考：高')
    expect(element('talent-effort-pill')?.getAttribute('data-effort')).toBe('high')

    await clickNode(element('talent-effort-picker-inherit'))
    expect(JSON.parse(localStorage.getItem(ROLE_MODELS_STORAGE_KEY) ?? '{}')).toEqual({
      'maniu-pm': {
        provider: 'deepseek-account',
        model: 'deepseek-chat',
        label: 'DeepSeek · DeepSeek Chat',
      },
    })
  })
})
