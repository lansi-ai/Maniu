/**
 * 启动期静默模型同步：只有本地存着登录凭据时才拉云端目录，失败只 warn 不挡启动。
 *
 * 这里直接测插件入口拆出的窄面，不启动 Loader；真实装配证据按 `lcoder/RUN.md`
 * 走桌面端启动。
 */
import { describe, expect, it, vi } from 'vitest'
import type { CloudModelRouteSync } from '../src/cloud/model-sync.ts'
import { hydrateAndSyncModels } from '../src/cloud/plugin.ts'
import type { CloudStartupTokens } from '../src/cloud/plugin.ts'
import type { CloudModels } from '../src/cloud/types.ts'

/** 一条最小云端模型清单。 */
const MODELS: CloudModels = { models: [{ id: 'hy4-flash-free', displayName: 'HY4-Flash-Free' }] }

interface TokensStub {
  readonly tokens: CloudStartupTokens
  readonly order: string[]
  /** 凭据面被调用的次数；`authenticated` 是泛型函数，故用计数器而不是 `vi.fn` 断言。 */
  readonly authenticatedCalls: () => number
}

/**
 * 造一个令牌面替身；`signedIn: false` 模拟未登录的安装包。
 * @param options - 登录状态与拉取失败。
 */
function tokensStub(options: { signedIn?: boolean; fail?: Error } = {}): TokensStub {
  const order: string[] = []
  let calls = 0
  const authenticated = async <T>(operation: (token: string) => Promise<T>): Promise<T> => {
    calls += 1
    if (options.fail !== undefined) throw options.fail
    return operation('access-token')
  }
  return {
    order,
    authenticatedCalls: () => calls,
    tokens: {
      hydrate: async () => {
        order.push('hydrate')
      },
      hasRefreshToken: () => options.signedIn ?? true,
      authenticated,
    },
  }
}

/** 只记调用顺序的目录写入面。 */
function syncStub(): CloudModelRouteSync['sync'] {
  return vi.fn(async (_models) => {})
}

describe('启动期云端模型同步', () => {
  it('已登录时先装载凭据，再静默把云端清单写进宿主目录', async () => {
    const stub = tokensStub()
    const modelsOf = vi.fn(async (_token: string) => MODELS)
    const sync = syncStub()
    const logger = { warn: vi.fn() }

    await hydrateAndSyncModels(stub.tokens, modelsOf, { sync }, logger)

    expect(stub.order).toEqual(['hydrate'])
    expect(stub.authenticatedCalls()).toBe(1)
    expect(modelsOf).toHaveBeenCalledWith('access-token')
    expect(sync).toHaveBeenCalledWith(MODELS.models)
    expect(logger.warn).not.toHaveBeenCalled()
  })

  it('未登录时不动网络也不写目录', async () => {
    const stub = tokensStub({ signedIn: false })
    const modelsOf = vi.fn(async (_token: string) => MODELS)
    const sync = syncStub()
    const logger = { warn: vi.fn() }

    await hydrateAndSyncModels(stub.tokens, modelsOf, { sync }, logger)

    expect(stub.order).toEqual(['hydrate'])
    expect(stub.authenticatedCalls()).toBe(0)
    expect(sync).not.toHaveBeenCalled()
  })

  it('拉取失败或清单为空只 warn，不写目录也不抛给启动链路', async () => {
    const logger = { warn: vi.fn() }
    const sync = syncStub()
    const broken = tokensStub({ fail: new Error('offline') })

    await expect(
      hydrateAndSyncModels(broken.tokens, async () => MODELS, { sync }, logger),
    ).resolves.toBeUndefined()
    expect(broken.authenticatedCalls()).toBe(1)
    expect(sync).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalledTimes(1)

    const empty = tokensStub()
    await hydrateAndSyncModels(empty.tokens, async () => ({ models: [] }), { sync }, logger)
    expect(empty.authenticatedCalls()).toBe(1)
    expect(sync).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalledTimes(1)
  })
})
