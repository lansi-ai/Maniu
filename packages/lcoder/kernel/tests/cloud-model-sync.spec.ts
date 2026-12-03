/** 云端模型清单同步进 `llm-pi-ai` 的 `lcoder-cloud` 目录：保留旧字段、幂等与静默降级。 */
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { CloudApi } from '../src/cloud/api.ts'
import { CloudController } from '../src/cloud/controller.ts'
import { mergeCloudModels, syncCloudModelsToSettings } from '../src/cloud/model-sync.ts'
import type { CloudSettingsDescriptor, CloudSettingsForms, CloudSettingsSetOp } from '../src/cloud/model-sync.ts'

/** 一条 llm-pi-ai 模型条目。 */
type Entry = Record<string, unknown>

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto: unknown = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/** 在普通对象上按路径写值，模拟 settings 的 `set` op。 */
function setPath(root: unknown, path: readonly string[], value: unknown): unknown {
  const [head, ...rest] = path
  if (head === undefined) return value
  const container: Record<string, unknown> = isPlainObject(root) ? { ...root } : {}
  container[head] = setPath(container[head], rest, value)
  return container
}

interface FakeSettings {
  /** 交给同步函数的窄面。 */
  readonly settings: CloudSettingsForms
  /** 写入记录。 */
  readonly mutate: ReturnType<typeof vi.fn>
  /** 当前解析值，随写入更新。 */
  readonly value: () => unknown
}

/**
 * 按真实 `SettingsForms` 的形状造一个内存 settings：`describe()` 回当前值与
 * 递增 revision，`mutate()` 按 `set` op 落值并推进 revision。
 * @param initial - 初始命名空间值。
 * @param overrides - 只读标记或写入失败的覆盖。
 */
function fakeSettings(initial: unknown, overrides: { writable?: boolean; fail?: Error } = {}): FakeSettings {
  let value = initial
  let revision = 3
  const mutate = vi.fn(async (_ns: string, ops: readonly CloudSettingsSetOp[]) => {
    if (overrides.fail !== undefined) throw overrides.fail
    for (const op of ops) value = setPath(value, op.path, op.value)
    revision += 1
  })
  return {
    mutate,
    value: () => value,
    settings: {
      get writable() { return overrides.writable ?? true },
      describe: (): readonly CloudSettingsDescriptor[] => [{ ns: 'llm-pi-ai', value, revision }],
      mutate,
    },
  }
}

/** 一份带 hy4-flash-free 的现目录。 */
const CURRENT = {
  providers: {
    'lcoder-cloud': {
      displayName: '慢牛云',
      apiKeyEnv: 'LCODER_CLOUD_ACCESS_TOKEN',
      api: 'openai-completions',
      models: [
        { id: 'hy4-flash-free', name: 'HY4-Flash-Free', contextWindow: 1000000, maxTokens: 65536, input: ['text', 'image'] },
      ] satisfies Entry[],
    },
  },
}

/** 云端清单：一个新模型，一个已存在的模型。 */
const MODELS = [
  { id: 'deepseek-v4.1-flash', displayName: 'DeepSeek V4.1 Flash' },
  { id: 'hy4-flash-free', displayName: 'HY4 Flash（免费）' },
] as const

/** 记下请求并回一个 JSON 响应；测试不碰网络。 */
function stubFetch(body: unknown) {
  return vi.fn<typeof fetch>(async () => new Response(
    JSON.stringify(body),
    { status: 200, headers: { 'content-type': 'application/json' } },
  ))
}

describe('mergeCloudModels', () => {
  it('同 id 保留容量字段，新 id 补安全默认', () => {
    const next = mergeCloudModels(CURRENT.providers['lcoder-cloud'].models, MODELS)
    expect(next).toEqual([
      { id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', contextWindow: 128000, maxTokens: 32768, input: ['text', 'image'] },
      { id: 'hy4-flash-free', name: 'HY4 Flash（免费）', contextWindow: 1000000, maxTokens: 65536, input: ['text', 'image'] },
    ])
  })

  it('云端没列出的本机条目原样保留在末尾', () => {
    const next = mergeCloudModels(
      [{ id: 'legacy-model', name: 'Legacy', contextWindow: 4096 }],
      MODELS,
    )
    expect(next.map(entry => entry.id)).toEqual(['deepseek-v4.1-flash', 'hy4-flash-free', 'legacy-model'])
    expect(next[2]).toEqual({ id: 'legacy-model', name: 'Legacy', contextWindow: 4096 })
  })
})

describe('云端下发的模型窗口', () => {
  it('嵌套 lcoder 窗口让新增与已有模型都刷新，不滞留 128000', async () => {
    const api = new CloudApi({
      baseUrl: 'https://cloud.test/v1',
      fetchImpl: stubFetch({
        object: 'list',
        data: [
          {
            id: 'deepseek-v4.1-flash',
            object: 'model',
            lcoder: { displayName: 'DeepSeek V4.1 Flash', contextWindow: 1000000, maxOutputTokens: 65536 },
          },
          {
            id: 'hy4-flash-free',
            object: 'model',
            lcoder: { displayName: 'HY4 Flash（免费）', contextWindow: 1000000, maxOutputTokens: 65536 },
          },
        ],
      }),
    })
    const { models } = await api.models('access-1')
    expect(models).toEqual([
      { id: 'deepseek-v4.1-flash', displayName: 'DeepSeek V4.1 Flash', contextWindow: 1000000, maxTokens: 65536 },
      { id: 'hy4-flash-free', displayName: 'HY4 Flash（免费）', contextWindow: 1000000, maxTokens: 65536 },
    ])

    const stale = [{
      id: 'hy4-flash-free',
      name: 'HY4-Flash-Free',
      contextWindow: 128000,
      maxTokens: 32768,
      input: ['text', 'image'],
    }]
    const next = mergeCloudModels(stale, models)
    expect(next).toEqual([
      {
        id: 'deepseek-v4.1-flash',
        name: 'DeepSeek V4.1 Flash',
        contextWindow: 1000000,
        maxTokens: 65536,
        input: ['text', 'image'],
      },
      {
        id: 'hy4-flash-free',
        name: 'HY4 Flash（免费）',
        contextWindow: 1000000,
        maxTokens: 65536,
        input: ['text', 'image'],
      },
    ])
    expect(next.some(entry => entry.contextWindow === 128000)).toBe(false)
  })

  it('云端未下发窗口时新增回退默认、已有条目保留本机值', () => {
    const next = mergeCloudModels([
      { id: 'hy4-flash-free', name: 'HY4-Flash-Free', contextWindow: 200000, maxTokens: 16384, input: ['text'] },
    ], MODELS)
    expect(next).toEqual([
      {
        id: 'deepseek-v4.1-flash',
        name: 'DeepSeek V4.1 Flash',
        contextWindow: 128000,
        maxTokens: 32768,
        input: ['text', 'image'],
      },
      { id: 'hy4-flash-free', name: 'HY4 Flash（免费）', contextWindow: 200000, maxTokens: 16384, input: ['text'] },
    ])
  })

  it('顶层 contextWindow / max_tokens 与 context_window / maxTokens 也兼容，非法值忽略', async () => {
    const api = new CloudApi({
      baseUrl: 'https://cloud.test/v1',
      fetchImpl: stubFetch({
        object: 'list',
        data: [
          { id: 'legacy-camel', contextWindow: 200000, maxTokens: 8192 },
          { id: 'legacy-snake', context_window: 400000, max_tokens: 16384 },
          {
            id: 'broken',
            contextWindow: 0,
            max_tokens: -1,
            lcoder: { contextWindow: '1000000', maxOutputTokens: 2.5 },
          },
        ],
      }),
    })
    const { models } = await api.models('access-1')
    expect(models).toEqual([
      { id: 'legacy-camel', displayName: 'legacy-camel', contextWindow: 200000, maxTokens: 8192 },
      { id: 'legacy-snake', displayName: 'legacy-snake', contextWindow: 400000, maxTokens: 16384 },
      { id: 'broken', displayName: 'broken' },
    ])
  })

  it('嵌套 lcoder 元数据优先于顶层同名字段', async () => {
    const api = new CloudApi({
      baseUrl: 'https://cloud.test/v1',
      fetchImpl: stubFetch({
        object: 'list',
        data: [{
          id: 'both',
          contextWindow: 128000,
          max_tokens: 32768,
          lcoder: { displayName: 'Both', contextWindow: 1000000, maxOutputTokens: 65536 },
        }],
      }),
    })
    expect((await api.models('access-1')).models).toEqual([
      { id: 'both', displayName: 'Both', contextWindow: 1000000, maxTokens: 65536 },
    ])
  })
})

describe('云端下发的思考等级', () => {
  it('数组按等级名同名映射，对象与 snake_case 形式按声明读取，非法值丢弃', async () => {
    const api = new CloudApi({
      baseUrl: 'https://cloud.test/v1',
      fetchImpl: stubFetch({
        object: 'list',
        data: [
          { id: 'array-form', lcoder: { reasoningEfforts: ['minimal', 'low', 'high', 'ultra', 42] } },
          {
            id: 'object-form',
            reasoningEfforts: { low: 'low', high: 'deep', max: 'maximum', off: null, bogus: 'x', medium: '' },
          },
          { id: 'snake-top', reasoning_efforts: { medium: 'medium' } },
          { id: 'snake-nested', lcoder: { reasoning_efforts: ['low'] } },
          { id: 'invalid', reasoningEfforts: { low: 3 }, lcoder: { reasoningEfforts: [] } },
        ],
      }),
    })
    expect((await api.models('access-1')).models).toEqual([
      { id: 'array-form', displayName: 'array-form', reasoningEfforts: { minimal: 'minimal', low: 'low', high: 'high' } },
      { id: 'object-form', displayName: 'object-form', reasoningEfforts: { low: 'low', high: 'deep', max: 'maximum', off: null } },
      { id: 'snake-top', displayName: 'snake-top', reasoningEfforts: { medium: 'medium' } },
      { id: 'snake-nested', displayName: 'snake-nested', reasoningEfforts: { low: 'low' } },
      { id: 'invalid', displayName: 'invalid' },
    ])
  })

  it('merge 时有声明刷新、无声明保留本机，新条目也带上声明', () => {
    const current = [
      { id: 'refresh', name: '旧名', reasoningEfforts: { low: 'old' } },
      { id: 'keep-local', name: '旧名', reasoningEfforts: { low: 'l', high: 'h' }, compat: { supportsReasoningEffort: true } },
    ]
    const next = mergeCloudModels(current, [
      { id: 'refresh', displayName: '新名', reasoningEfforts: { low: 'low', high: 'high' } },
      { id: 'keep-local', displayName: '新名' },
      { id: 'brand-new', displayName: '全新', reasoningEfforts: { off: null, medium: 'medium' } },
    ])
    expect(next).toEqual([
      { id: 'refresh', name: '新名', reasoningEfforts: { low: 'low', high: 'high' } },
      { id: 'keep-local', name: '新名', reasoningEfforts: { low: 'l', high: 'h' }, compat: { supportsReasoningEffort: true } },
      {
        id: 'brand-new',
        name: '全新',
        contextWindow: 128000,
        maxTokens: 32768,
        input: ['text', 'image'],
        reasoningEfforts: { off: null, medium: 'medium' },
      },
    ])
  })
})

describe('syncCloudModelsToSettings', () => {
  const logger = { warn: vi.fn() }

  it('首次同步写入 providers.lcoder-cloud.models 并带上 revision', async () => {
    logger.warn.mockClear()
    const fake = fakeSettings(CURRENT)
    await syncCloudModelsToSettings(fake.settings, MODELS, logger)

    expect(fake.mutate).toHaveBeenCalledTimes(1)
    expect(fake.mutate).toHaveBeenCalledWith('llm-pi-ai', [{
      op: 'set',
      path: ['providers', 'lcoder-cloud', 'models'],
      value: [
        { id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', contextWindow: 128000, maxTokens: 32768, input: ['text', 'image'] },
        { id: 'hy4-flash-free', name: 'HY4 Flash（免费）', contextWindow: 1000000, maxTokens: 65536, input: ['text', 'image'] },
      ],
    }], 3)
    expect(logger.warn).not.toHaveBeenCalled()
    const route = (fake.value() as typeof CURRENT).providers['lcoder-cloud']
    expect(route.models.map(entry => entry.id)).toEqual(['deepseek-v4.1-flash', 'hy4-flash-free'])
    expect(route.displayName).toBe('慢牛云')
  })

  it('描述符里已求值的 baseURL 先于 models 物化，残留表达式不会拖垮整批写入', async () => {
    logger.warn.mockClear()
    const fake = fakeSettings({
      providers: {
        'lcoder-cloud': {
          ...CURRENT.providers['lcoder-cloud'],
          baseURL: 'http://127.0.0.1:5091/v1',
        },
      },
    })
    await syncCloudModelsToSettings(fake.settings, MODELS, logger)

    expect(fake.mutate).toHaveBeenCalledTimes(1)
    expect(fake.mutate.mock.calls[0]?.[1]).toEqual([
      { op: 'set', path: ['providers', 'lcoder-cloud', 'baseURL'], value: 'http://127.0.0.1:5091/v1' },
      {
        op: 'set',
        path: ['providers', 'lcoder-cloud', 'models'],
        value: [
          { id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', contextWindow: 128000, maxTokens: 32768, input: ['text', 'image'] },
          { id: 'hy4-flash-free', name: 'HY4 Flash（免费）', contextWindow: 1000000, maxTokens: 65536, input: ['text', 'image'] },
        ],
      },
    ])
    expect(logger.warn).not.toHaveBeenCalled()
    const route = (fake.value() as { providers: { 'lcoder-cloud': { baseURL?: unknown } } }).providers['lcoder-cloud']
    expect(route.baseURL).toBe('http://127.0.0.1:5091/v1')
  })

  it('baseURL 仍是未求值节点时不猜值，只写模型目录', async () => {
    logger.warn.mockClear()
    const fake = fakeSettings({
      providers: {
        'lcoder-cloud': {
          ...CURRENT.providers['lcoder-cloud'],
          baseURL: { __jsExpr: "process.env.LCODER_CLOUD_BASE_URL || 'http://127.0.0.1:5091/v1'" },
        },
      },
    })
    await syncCloudModelsToSettings(fake.settings, MODELS, logger)

    expect(fake.mutate).toHaveBeenCalledTimes(1)
    const ops = fake.mutate.mock.calls[0]?.[1] as readonly CloudSettingsSetOp[]
    expect(ops).toHaveLength(1)
    expect(ops[0]?.path).toEqual(['providers', 'lcoder-cloud', 'models'])
  })

  it('同一清单二次调用不重复写入', async () => {
    logger.warn.mockClear()
    const fake = fakeSettings(CURRENT)
    await syncCloudModelsToSettings(fake.settings, MODELS, logger)
    expect(fake.mutate).toHaveBeenCalledTimes(1)
    await syncCloudModelsToSettings(fake.settings, MODELS, logger)
    expect(fake.mutate).toHaveBeenCalledTimes(1)
    expect(logger.warn).not.toHaveBeenCalled()
  })

  it('不可写、无路由、无 settings 与写失败都静默降级', async () => {
    logger.warn.mockClear()
    const readOnly = fakeSettings(CURRENT, { writable: false })
    await syncCloudModelsToSettings(readOnly.settings, MODELS, logger)
    expect(readOnly.mutate).not.toHaveBeenCalled()

    const noRoute = fakeSettings({ providers: { 'llm-deepseek': { models: [] } } })
    await syncCloudModelsToSettings(noRoute.settings, MODELS, logger)
    expect(noRoute.mutate).not.toHaveBeenCalled()

    await expect(syncCloudModelsToSettings(undefined, MODELS, logger)).resolves.toBeUndefined()

    const conflict = fakeSettings(CURRENT, { fail: Object.assign(new Error('settings namespace changed'), { code: 'SETTINGS_CONFLICT' }) })
    await expect(syncCloudModelsToSettings(conflict.settings, MODELS, logger)).resolves.toBeUndefined()
    expect(conflict.mutate).toHaveBeenCalledTimes(1)
    expect(logger.warn).toHaveBeenCalledTimes(1)
  })
})

describe('CloudController.models 旁路同步', () => {
  function controller(sync: (models: readonly { id: string; displayName: string }[]) => Promise<void>) {
    return new CloudController(new Context(), {
      api: {
        models: async () => ({ models: [{ id: 'deepseek-v4.1-flash', displayName: 'DeepSeek V4.1 Flash' }] }),
      } as never,
      tokens: {
        authenticated: async <T>(operation: (token: string) => Promise<T>): Promise<T> => operation('access'),
      } as never,
      guest: {} as never,
      fingerprint: () => 'fingerprint',
      cache: {} as never,
      syncModels: { sync },
    })
  }

  it('拿到非空清单先同步目录再返回', async () => {
    const order: string[] = []
    const sync = vi.fn(async () => { order.push('sync') })
    const answer = await controller(sync).models()
    order.push('return')
    expect(sync).toHaveBeenCalledWith([{ id: 'deepseek-v4.1-flash', displayName: 'DeepSeek V4.1 Flash' }])
    expect(order).toEqual(['sync', 'return'])
    expect(answer).toMatchObject({ ok: true, value: { models: [{ id: 'deepseek-v4.1-flash' }] } })
  })

  it('同步回调抛错时清单照常返回', async () => {
    const answer = await controller(async () => { throw new Error('写入失败') }).models()
    expect(answer).toMatchObject({ ok: true, value: { models: [{ id: 'deepseek-v4.1-flash' }] } })
  })
})
