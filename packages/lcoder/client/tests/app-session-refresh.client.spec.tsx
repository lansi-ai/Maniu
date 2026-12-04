// @vitest-environment jsdom
/**
 * T-346：后台会话结束时看板自动重读。
 *
 * 覆盖点是「会话结束」这个宿主信号：没有任何任务详情打开时也要重读 `.spec`，
 * 连续结束共用一次 300ms 防抖，首帧与空集合不误触发。
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HostEvent, HostWaterfall, HostWaterfallCancel } from '@maniu/desktop/contract'
import { App } from '../src/app.tsx'

const PROJECT_KEY = 'lcoder.m2.project'

const PROJECT = {
  workspaceId: 'workspace-1',
  path: 'E:/repo',
  title: 'Repo',
  scopeSessionId: 'session-scope',
}

const TASK_YAML = [
  'id: T-01',
  'title: 搭建报销骨架',
  'state: drafting',
  'grade: B',
  'description: 为员工提供可用的报销能力。',
  'scope:',
  '  irreversible: []',
  '  allowed_paths: [src/]',
  'evidence_required: []',
].join('\n')

interface CallRecord {
  readonly namespace: string
  readonly method: string
  readonly args: Record<string, unknown>
}

let container: HTMLDivElement
let root: Root
let calls: CallRecord[]
let sessionItems: Record<string, unknown>[]
let eventListener: ((event: HostEvent) => void) | null = null

async function fakeCall(namespace: string, method: string, args: Record<string, unknown>): Promise<unknown> {
  calls.push({ namespace, method, args })
  if (namespace === 'lcoderCloud' && method === 'state') {
    const state = { signedIn: false, needsLogin: false, user: null, quota: null, estimate: null, lastError: null }
    return { ok: true, value: { ok: true, value: state } }
  }
  if (namespace === 'session' && method === 'list') return { ok: true, value: { items: sessionItems } }
  if (namespace === 'workspaceFiles' && method === 'list') {
    const path = typeof args.path === 'string' ? args.path : ''
    if (path === '.spec/tasks') {
      return { ok: true, value: { entries: [{ name: 'T-01.yaml', type: 'file' }] } }
    }
    return { ok: false, error: { code: 'ENOENT', message: `ENOENT: ${path} 不存在` } }
  }
  if (namespace === 'workspaceFiles' && method === 'read') {
    const path = typeof args.path === 'string' ? args.path : ''
    if (path === '.spec/tasks/T-01.yaml') return { ok: true, value: { text: TASK_YAML } }
    return { ok: false, error: { code: 'ENOENT', message: `ENOENT: ${path} 不存在` } }
  }
  return { ok: true, value: {} }
}

beforeEach(() => {
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true })
  Object.defineProperty(globalThis, 'CSS', { configurable: true, value: { escape: (value: string) => value.replace(/[^\w-]/g, '\\$&') } })
  calls = []
  sessionItems = []
  eventListener = null
  localStorage.clear()
  localStorage.setItem(PROJECT_KEY, JSON.stringify(PROJECT))
  let streamSeq = 0
  Object.defineProperty(window, 'lcoder', {
    configurable: true,
    value: {
      call: vi.fn(fakeCall),
      hostState: () => () => {},
      hostStateNow: async () => ({ kind: 'ready', url: 'http://127.0.0.1:1' }),
      openStream: vi.fn(async () => {
        streamSeq += 1
        return `stream-${String(streamSeq)}`
      }),
      cancelStream: async () => {},
      onStreamFrame: () => () => {},
      onEvent: (listener: (event: HostEvent) => void) => {
        eventListener = listener
        return () => {}
      },
      onWaterfall: (_listener: (event: HostWaterfall) => void) => () => {},
      onWaterfallCancel: (_listener: (event: HostWaterfallCancel) => void) => () => {},
      onPendingInteractions: () => () => {},
      getPendingInteractions: async () => [],
      clearSessionPending: async () => {},
      onSessionsChanged: () => () => {},
      eventResult: vi.fn(async () => {}),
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
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
  Reflect.deleteProperty(window, 'lcoder')
  localStorage.clear()
  vi.useRealTimers()
})

/** 只数看板真正重读任务目录的次数。 */
function taskListCalls(): number {
  return calls.filter(item => item.namespace === 'workspaceFiles' && item.method === 'list'
    && item.args.path === '.spec/tasks').length
}

async function renderApp(): Promise<void> {
  await act(async () => { root.render(<App />) })
  for (let index = 0; index < 8; index += 1) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  }
}

/** 假定时器下不能再靠 setTimeout 排队，只推进微任务与已就绪的 Promise 链。 */
async function settle(): Promise<void> {
  for (let index = 0; index < 12; index += 1) {
    await act(async () => { await Promise.resolve() })
  }
}

describe('会话结束自动重读看板', () => {
  it('运行中的会话转为结束后，300ms 防抖重读一次任务目录', async () => {
    sessionItems = [{ sessionId: 'session-run', updatedAt: 1, running: true }]
    await renderApp()
    const baseline = taskListCalls()
    expect(baseline).toBeGreaterThan(0)

    vi.useFakeTimers({ toFake: ['setTimeout'] })
    act(() => { eventListener?.({ name: 'api-session/status', args: ['session-run', false] }) })
    await settle()

    await act(async () => { vi.advanceTimersByTime(299) })
    await settle()
    // 防抖窗口内不读，避免回合刚结束就读到收口中的任务文件。
    expect(taskListCalls()).toBe(baseline)

    await act(async () => { vi.advanceTimersByTime(1) })
    await settle()
    expect(taskListCalls()).toBe(baseline + 1)
  })

  it('首帧列表只是基线，不因初次加载触发重读', async () => {
    sessionItems = [{ sessionId: 'session-run', updatedAt: 1, running: true }]
    await renderApp()
    const baseline = taskListCalls()

    vi.useFakeTimers({ toFake: ['setTimeout'] })
    await act(async () => { vi.advanceTimersByTime(1000) })
    await settle()
    expect(taskListCalls()).toBe(baseline)
  })

  it('没有运行中会话的空集合不触发重读', async () => {
    sessionItems = []
    await renderApp()
    const baseline = taskListCalls()

    vi.useFakeTimers({ toFake: ['setTimeout'] })
    act(() => {
      eventListener?.({
        name: 'api-session/added',
        args: [{ sessionId: 'session-idle', updatedAt: 2, running: false }],
      })
    })
    await settle()

    await act(async () => { vi.advanceTimersByTime(1000) })
    await settle()
    expect(taskListCalls()).toBe(baseline)
  })
})
