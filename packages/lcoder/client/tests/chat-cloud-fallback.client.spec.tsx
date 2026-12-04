// @vitest-environment jsdom
/** 云端模型列表在启动时驱动会话选择，下架模型自动回退并提示。 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../src/app.tsx'
import type { StreamFrame } from '../src/contract.ts'

interface CallRecord {
  readonly namespace: string
  readonly method: string
  readonly args: Record<string, unknown>
}

const CLOUD_MODELS = [
  { id: 'hy4-flash-free', displayName: 'HY4 Flash（免费）' },
  { id: 'hy4-flash-pro', displayName: 'HY4 Flash Pro' },
]

let container: HTMLDivElement
let root: Root
let calls: CallRecord[]
let frameSinks: ((streamId: string, frame: StreamFrame) => void)[]
let cloudModelPayload: unknown

beforeEach(() => {
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true })
  localStorage.clear()
  localStorage.setItem('lcoder.m2.project', JSON.stringify({
    workspaceId: 'ws-1',
    path: 'E:/repo',
    title: 'Repo',
    scopeSessionId: 's1',
  }))
  calls = []
  frameSinks = []
  cloudModelPayload = { models: CLOUD_MODELS }
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  Object.defineProperty(window, 'lcoder', {
    configurable: true,
    value: {
      call: vi.fn(async (namespace: string, method: string, args: Record<string, unknown>) => {
        calls.push({ namespace, method, args })
        if (namespace === 'lcoderCloud' && method === 'state') {
          const state = { signedIn: true, needsLogin: false, user: null, quota: null, estimate: null, lastError: null }
          return { ok: true, value: { ok: true, value: state } }
        }
        if (namespace === 'lcoderCloud' && method === 'models') {
          return { ok: true, value: { ok: true, value: cloudModelPayload } }
        }
        if (namespace === 'session' && method === 'list') {
          return {
            ok: true,
            value: { items: [{ sessionId: 's1', updatedAt: 1, running: false, cwd: 'E:/repo', agentPreset: 'maniu-workbench' }] },
          }
        }
        if (namespace === 'session' && method === 'modelCatalog') {
          return {
            ok: true,
            value: {
              default: { provider: 'lcoder-cloud', model: 'hy4-flash-free' },
              routableProviders: ['lcoder-cloud'],
              groups: [{ id: 'lcoder-cloud', name: '慢牛云', models: CLOUD_MODELS.map(model => ({ id: model.id, name: model.displayName })) }],
              failures: [],
            },
          }
        }
        if (namespace === 'session' && method === 'selectModel') return { ok: true, value: {} }
        return { ok: true, value: {} }
      }),
      hostState: () => () => {},
      hostStateNow: async () => ({ kind: 'ready', url: 'http://127.0.0.1:1' }),
      openStream: vi.fn(async () => 'stream-1'),
      cancelStream: async () => {},
      onStreamFrame: (callback: (streamId: string, frame: StreamFrame) => void) => {
        frameSinks.push(callback)
        return () => {}
      },
      onEvent: () => () => {},
      onWaterfall: () => () => {},
      onWaterfallCancel: () => () => {},
      onPendingInteractions: () => () => {},
      getPendingInteractions: async () => [],
      clearSessionPending: async () => {},
      onSessionsChanged: () => () => {},
      eventResult: async () => {},
      window: async () => {},
      onCloseRequest: () => () => {},
      onFocusSession: () => () => {},
      confirmClose: async () => {},
      windowState: () => () => {},
      windowStateNow: async () => ({ maximized: false, fullscreen: false }),
      appInfo: async () => ({ version: '0.0.0' }),
      update: async () => ({ kind: 'unavailable', version: '0.0.0', reason: 'no-feed' }),
      setLocale: async () => {},
      readPreferences: async () => ({ skin: 'dark', font: 'system', locale: 'zh', lastPickedDirectory: null }),
      writePreferences: async () => ({ skin: 'dark', font: 'system', locale: 'zh', lastPickedDirectory: null }),
      pickDirectory: async () => null,
    },
  })
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
  localStorage.clear()
})

async function flush(): Promise<void> {
  for (let index = 0; index < 8; index += 1) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  }
}

function selectModelCalls(): CallRecord[] {
  return calls.filter(call => call.namespace === 'session' && call.method === 'selectModel')
}

/** 每个跟着流的 hook 各注册一次回调；把一帧发给全部，确保 App 的会话流收到。 */
function emit(frame: StreamFrame): void {
  act(() => {
    for (const sink of frameSinks) sink('stream-1', frame)
  })
}

/** 等过合并器的 80ms 窗口。 */
async function settle(): Promise<void> {
  for (let index = 0; index < 3; index += 1) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 100)) })
  }
}

async function openSession(): Promise<void> {
  await act(async () => { root.render(<App />) })
  await flush()
  const quickChat = container.querySelector<HTMLElement>('[data-testid="dashboard-quick-chat"]')
  expect(quickChat).not.toBeNull()
  await act(async () => { quickChat?.click() })
  await flush()
  const item = container.querySelector<HTMLElement>('[data-testid="session-item"]')
  expect(item).not.toBeNull()
  await act(async () => { item?.click() })
  await flush()
}

describe('云端模型列表驱动会话选择', () => {
  it('列表为空时提示并禁用发送，不选旧模型', async () => {
    cloudModelPayload = { models: [] }
    await openSession()
    expect(selectModelCalls()).toHaveLength(0)
    const warning = container.querySelector<HTMLElement>('[data-testid="model-blocked"]')
    expect(warning?.textContent).toContain('云端暂无可用模型')
    expect(warning?.getAttribute('data-reason')).toBe('cloud-empty')
    const send = container.querySelector<HTMLButtonElement>('[data-testid="send"]')
    expect(send?.disabled).toBe(true)
  })

  it('登录后读 /v1/models，默认会话切到列表第一条', async () => {
    await openSession()
    expect(calls.some(call => call.namespace === 'lcoderCloud' && call.method === 'models')).toBe(true)
    expect(selectModelCalls().some((call) => {
      const request = call.args.request
      return typeof request === 'object' && request !== null
        && Reflect.get(request, 'model') === 'hy4-flash-free'
        && Reflect.get(request, 'provider') === 'lcoder-cloud'
    })).toBe(true)
  })

  it('403 model_not_allowed 切到列表里另一个模型并提示', async () => {
    await openSession()
    emit({
      kind: 'item',
      value: {
        type: 'snapshot',
        records: [],
        cursor: 0,
        projections: {
          asOfSeq: 0,
          values: { modelSelection: { next: { provider: 'lcoder-cloud', model: 'hy4-flash-free' } } },
        },
      },
    })
    await flush()
    emit({
      kind: 'item',
      value: {
        type: 'event',
        event: {
          type: 'turn/end',
          seq: 1,
          time: 0,
          data: { turn: 1, reason: { kind: 'error', error: { code: 'model_not_allowed', message: 'model retired' } } },
        },
      },
    })
    await settle()
    expect(selectModelCalls().some((call) => {
      const request = call.args.request
      return typeof request === 'object' && request !== null && Reflect.get(request, 'model') === 'hy4-flash-pro'
    })).toBe(true)
    const notice = container.querySelector<HTMLElement>('[data-testid="notice"]')
    expect(notice?.textContent).toContain('模型已下线')
    expect(notice?.textContent).toContain('HY4 Flash Pro')
  })

  it('429 显示等待秒数并禁用发送', async () => {
    await openSession()
    emit({
      kind: 'item',
      value: {
        type: 'event',
        event: {
          type: 'turn/end',
          seq: 1,
          time: 0,
          data: {
            turn: 1,
            reason: {
              kind: 'error',
              error: { code: 'rate_limited', message: 'all upstreams are rate limited', details: { retryAfterSeconds: 60 } },
            },
          },
        },
      },
    })
    await settle()
    const warning = container.querySelector<HTMLElement>('[data-testid="model-blocked"]')
    expect(warning?.textContent).toContain('60 秒后重试')
    expect(warning?.getAttribute('data-reason')).toBe('rate-limited')
    const send = container.querySelector<HTMLButtonElement>('[data-testid="send"]')
    expect(send?.disabled).toBe(true)
  })

  it('已保存模型不在列表时回退第一条并提示', async () => {
    await openSession()
    expect(frameSinks.length).toBeGreaterThan(0)
    const before = selectModelCalls().length
    emit({
      kind: 'item',
      value: {
        type: 'snapshot',
        records: [],
        cursor: 0,
        projections: {
          asOfSeq: 0,
          values: { modelSelection: { next: { provider: 'lcoder-cloud', model: 'deepseek-flash' } } },
        },
      },
    })
    await settle()
    expect(selectModelCalls().length).toBeGreaterThan(before)
    const notice = container.querySelector<HTMLElement>('[data-testid="notice"]')
    expect(notice?.textContent).toContain('原模型已下线')
    expect(notice?.textContent).toContain('HY4 Flash（免费）')
  })
})
