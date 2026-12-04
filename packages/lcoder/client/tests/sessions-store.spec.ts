// @vitest-environment node
/** 会话缓存的纯 store 验收：宿主事件、防抖与失败降级都不依赖 DOM。 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HostEvent, RemoteResult } from '@maniu/desktop/contract'
import { createSessionsStore, type SessionsBridge } from '../src/state/sessions-store.ts'

interface CallRecord {
  readonly namespace: string
  readonly method: string
  readonly args: object
}

interface FakeBridge {
  readonly bridge: SessionsBridge
  readonly calls: CallRecord[]
  readonly emitEvent: (event: HostEvent) => void
  readonly emitSessionsChanged: () => void
  readonly setListAnswer: (answer: RemoteResult) => void
  readonly setThrowOnList: (throwOnList: boolean) => void
}

/** 建一个只在内存里收发的宿主桥。 */
function fakeBridge(): FakeBridge {
  let eventListener: ((event: HostEvent) => void) | undefined
  let changedListener: (() => void) | undefined
  let listAnswer: RemoteResult = { ok: true, value: { items: [] } }
  let throwOnList = false
  const calls: CallRecord[] = []
  const bridge: SessionsBridge = {
    call: async (namespace: string, method: string, args: object): Promise<RemoteResult> => {
      calls.push({ namespace, method, args })
      if (namespace !== 'session' || method !== 'list') return { ok: true, value: {} }
      if (throwOnList) throw new Error('host down')
      return listAnswer
    },
    onEvent: (listener) => {
      eventListener = listener
      return () => { if (eventListener === listener) eventListener = undefined }
    },
    onSessionsChanged: (listener) => {
      changedListener = listener
      return () => { if (changedListener === listener) changedListener = undefined }
    },
  }
  return {
    bridge,
    calls,
    emitEvent: (event) => { eventListener?.(event) },
    emitSessionsChanged: () => { changedListener?.() },
    setListAnswer: (answer) => { listAnswer = answer },
    setThrowOnList: (next) => { throwOnList = next },
  }
}

/** 把 `session/list` 的在途 Promise 链跑完。 */
async function settle(): Promise<void> {
  for (let index = 0; index < 8; index += 1) await Promise.resolve()
}

/** 只数权威列表读取。 */
function listCalls(fake: FakeBridge): CallRecord[] {
  return fake.calls.filter(call => call.namespace === 'session' && call.method === 'list')
}

afterEach(() => { vi.useRealTimers() })

describe('会话缓存', () => {
  it('首份列表只记运行基线，不误报会话结束', () => {
    const store = createSessionsStore()
    const fake = fakeBridge()
    const ended = vi.fn()
    store.getState().bindBridge(fake.bridge, { onSessionsEnded: ended })

    store.getState().setSessions([{ sessionId: 's1', updatedAt: 1, running: true, blank: false }])

    expect(ended).not.toHaveBeenCalled()
    expect(store.getState().finishedSessionIds).toEqual([])
    expect(store.getState().sessions).toHaveLength(1)
  })

  it('running 转结束进入清单并通知，重新 running 立即移除且不再是空白壳', () => {
    const store = createSessionsStore()
    const fake = fakeBridge()
    const ended = vi.fn()
    store.getState().bindBridge(fake.bridge, { onSessionsEnded: ended })
    store.getState().setSessions([{ sessionId: 's1', updatedAt: 1, running: true, blank: true }])

    fake.emitEvent({ name: 'api-session/status', args: ['s1', false] })

    expect(ended).toHaveBeenCalledTimes(1)
    expect(ended).toHaveBeenCalledWith(['s1'])
    expect(store.getState().finishedSessionIds).toEqual(['s1'])
    expect(store.getState().sessions[0]?.running).toBe(false)

    fake.emitEvent({ name: 'api-session/status', args: ['s1', true] })

    expect(ended).toHaveBeenCalledTimes(1)
    expect(store.getState().finishedSessionIds).toEqual([])
    expect(store.getState().sessions[0]?.running).toBe(true)
    expect(store.getState().sessions[0]?.blank).toBe(false)
  })

  it('added 去重重排、removed 移除、activity 更新时间并重排', () => {
    const store = createSessionsStore()
    const fake = fakeBridge()
    store.getState().bindBridge(fake.bridge)
    store.getState().setSessions([
      { sessionId: 's1', updatedAt: 1, running: false, blank: false },
      { sessionId: 's2', updatedAt: 2, running: false, blank: false },
      { sessionId: 's3', updatedAt: 3, running: false, blank: true },
    ])

    fake.emitEvent({
      name: 'api-session/added',
      args: [{ sessionId: 's2', updatedAt: 10, running: false, blank: false }],
    })

    expect(store.getState().sessions.map(item => item.sessionId)).toEqual(['s2', 's3', 's1'])
    expect(store.getState().sessions).toHaveLength(3)
    expect(store.getState().sessions[0]?.updatedAt).toBe(10)

    fake.emitEvent({ name: 'api-session/removed', args: ['s1'] })

    expect(store.getState().sessions.map(item => item.sessionId)).toEqual(['s2', 's3'])

    fake.emitEvent({ name: 'api-session/activity', args: ['s3', 20] })

    expect(store.getState().sessions.map(item => item.sessionId)).toEqual(['s3', 's2'])
    expect(store.getState().sessions[0]?.updatedAt).toBe(20)
    expect(store.getState().sessions[0]?.blank).toBe(false)
  })

  it('renamed 只触发一次权威列表重读', async () => {
    const store = createSessionsStore()
    const fake = fakeBridge()
    const cleanup = store.getState().bindBridge(fake.bridge)

    fake.emitEvent({ name: 'api-session/renamed', args: ['s1'] })
    await settle()

    expect(listCalls(fake)).toHaveLength(1)
    cleanup()
  })

  it('200ms 内三次目录变化只拉一次列表，清理后不再拉', async () => {
    vi.useFakeTimers()
    const store = createSessionsStore()
    const fake = fakeBridge()
    const cleanup = store.getState().bindBridge(fake.bridge)

    fake.emitSessionsChanged()
    fake.emitSessionsChanged()
    fake.emitSessionsChanged()
    await vi.advanceTimersByTimeAsync(199)
    expect(listCalls(fake)).toHaveLength(0)

    await vi.advanceTimersByTimeAsync(1)
    expect(listCalls(fake)).toHaveLength(1)

    cleanup()
    fake.emitSessionsChanged()
    await vi.advanceTimersByTimeAsync(300)
    expect(listCalls(fake)).toHaveLength(1)
  })

  it('列表读取失败写 lastError 并通知，已有列表不清空', async () => {
    const store = createSessionsStore()
    const fake = fakeBridge()
    const onError = vi.fn()
    store.getState().bindBridge(fake.bridge, { onError })
    store.getState().setSessions([{ sessionId: 's1', updatedAt: 1, running: false, blank: false }])

    fake.setListAnswer({ ok: false, error: { code: 'host/down', message: '主机未响应' } })
    await store.getState().refresh(fake.bridge)

    expect(store.getState().lastError).toBe('host/down: 主机未响应')
    expect(onError).toHaveBeenCalledWith('host/down: 主机未响应')
    expect(store.getState().sessions).toHaveLength(1)

    fake.setThrowOnList(true)
    await store.getState().refresh(fake.bridge)

    expect(store.getState().lastError).toBe('host down')
    expect(onError).toHaveBeenCalledTimes(2)
    expect(store.getState().sessions).toHaveLength(1)
  })
})
