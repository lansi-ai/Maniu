// @vitest-environment jsdom
/** T-336：任务详情发起的会话先认领任务再发提示词；认领失败不发提示词，界面给可行动提示。 */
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
  'role: 后端开发工程师',
  'description: 为员工提供可用的报销能力。',
  'scope:',
  '  irreversible: []',
  '  allowed_paths: [src/]',
  'evidence_required: []',
  'opened_at: 2026-11-02T15:00:00+08:00',
  'closed_at: null',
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
let createdSessions: string[]
let bindResult: 'success' | 'error'
let cloudModelsCase: 'unknown' | 'empty' | 'ready'
let selectModelResult: 'ok' | 'error'

async function fakeCall(namespace: string, method: string, args: Record<string, unknown>): Promise<unknown> {
  calls.push({ namespace, method, args })
  if (namespace === 'lcoderCloud' && method === 'state') {
    const state = { signedIn: true, needsLogin: false, user: null, quota: null, estimate: null, lastError: null }
    return { ok: true, value: { ok: true, value: state } }
  }
  if (namespace === 'lcoderCloud' && method === 'models') {
    if (cloudModelsCase === 'empty') return { ok: true, value: { ok: true, value: { models: [] } } }
    if (cloudModelsCase === 'ready') {
      return {
        ok: true,
        value: {
          ok: true,
          value: {
            models: [
              { id: 'hy4-flash-free', displayName: 'HY4 Flash（免费）' },
              { id: 'hy4-flash-pro', displayName: 'HY4 Flash Pro' },
            ],
          },
        },
      }
    }
    // 结构不完整按查询失败处理，客户端会退回本地目录。
    return { ok: true, value: { ok: true, value: {} } }
  }
  if (namespace === 'session' && method === 'list') return { ok: true, value: { items: sessionItems } }
  if (namespace === 'session' && method === 'create') {
    const request = args.request as Record<string, unknown>
    const sessionId = `session-new-${String(createdSessions.length + 1)}`
    createdSessions.push(sessionId)
    const agentPreset = typeof request.agentPreset === 'string' ? request.agentPreset : 'maniu-workbench'
    sessionItems = [...sessionItems, { sessionId, updatedAt: Date.now(), running: false, agentPreset }]
    return { ok: true, value: { sessionId, agentPreset } }
  }
  if (namespace === 'session' && method === 'selectModel') {
    if (selectModelResult === 'error') {
      return { ok: false, error: { code: 'session/model-unavailable', message: '模型不可用' } }
    }
    const request = args.request as Record<string, unknown>
    return { ok: true, value: { selected: { provider: request.provider, model: request.model } } }
  }
  if (namespace === 'session' && (method === 'prompt' || method === 'rename')) {
    return { ok: true, value: {} }
  }
  if (namespace === 'commands' && method === 'execute') {
    const result = bindResult === 'success'
      ? { kind: 'success', text: '已认领 T-01' }
      : { kind: 'error', text: '找不到 T-01 的任务文件（.spec/tasks/T-01.yaml）' }
    return { ok: true, value: { result } }
  }
  if (namespace === 'workspaceFiles' && method === 'list') {
    const path = typeof args.path === 'string' ? args.path : ''
    if (path === '.spec/tasks') {
      return { ok: true, value: { entries: [{ name: 'T-01.yaml', type: 'file' }] } }
    }
    return { ok: false, error: { code: 'ENOENT', message: 'ENOENT: 目录不存在' } }
  }
  if (namespace === 'workspaceFiles' && method === 'read') {
    const path = typeof args.path === 'string' ? args.path : ''
    if (path === '.spec/tasks/T-01.yaml') return { ok: true, value: { text: TASK_YAML } }
    return { ok: false, error: { code: 'ENOENT', message: 'ENOENT: 文件不存在' } }
  }
  return { ok: true, value: {} }
}

beforeEach(() => {
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true })
  Object.defineProperty(globalThis, 'CSS', { configurable: true, value: { escape: (value: string) => value.replace(/[^\w-]/g, '\\$&') } })
  calls = []
  sessionItems = []
  createdSessions = []
  bindResult = 'success'
  cloudModelsCase = 'unknown'
  selectModelResult = 'ok'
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
      onEvent: (_listener: (event: HostEvent) => void) => () => {},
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
})

function element(testId: string): Element | null {
  return document.querySelector(`[data-testid="${testId}"]`)
}

async function flush(): Promise<void> {
  for (let index = 0; index < 8; index += 1) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  }
}

async function press(testId: string): Promise<void> {
  const node = element(testId)
  expect(node).not.toBeNull()
  await act(async () => {
    ;(node as HTMLElement).click()
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  await flush()
}

/** 打开任务详情并走完确认弹窗，触发针对该任务的后台会话。 */
async function startTaskSession(): Promise<void> {
  await act(async () => { root.render(<App />) })
  await flush()
  await press('nav-tasks')
  await press('task-card')
  await press('task-confirm-advance')
  await press('task-advance-confirm-start')
}

function indexOf(namespace: string, method: string): number {
  return calls.findIndex(item => item.namespace === namespace && item.method === method)
}

describe('任务会话先认领再发提示词', () => {
  it('session/create 之后执行 /task_bind <任务号>，认领成功才 session/prompt', async () => {
    await startTaskSession()

    expect(createdSessions).toHaveLength(1)
    const sessionId = createdSessions[0]
    const create = indexOf('session', 'create')
    const command = indexOf('commands', 'execute')
    const prompt = indexOf('session', 'prompt')
    expect(create).toBeGreaterThanOrEqual(0)
    expect(command).toBeGreaterThan(create)
    expect(prompt).toBeGreaterThan(command)

    const commandCall = calls[command]
    expect(commandCall?.args).toMatchObject({ agentId: sessionId, line: '/task_bind T-01' })
    const promptCall = calls[prompt]
    const request = promptCall?.args.request as Record<string, unknown> | undefined
    expect(request?.sessionId).toBe(sessionId)
    expect(container.querySelector('[data-testid="task-bg-running"]')).not.toBeNull()

    // 首次投影读取一次；认领成功后立即重读一次任务目录，看板不必等手动刷新。
    const taskListCalls = calls.filter(item => item.namespace === 'workspaceFiles' && item.method === 'list'
      && item.args.path === '.spec/tasks')
    expect(taskListCalls.length).toBeGreaterThanOrEqual(2)
  })

  it('认领失败时不发提示词，任务详情给出可行动提示且停在任务页', async () => {
    bindResult = 'error'
    await startTaskSession()

    expect(indexOf('commands', 'execute')).toBeGreaterThanOrEqual(0)
    expect(indexOf('session', 'prompt')).toBe(-1)
    expect(container.querySelector('[data-testid="page-tasks"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="task-bg-running"]')).toBeNull()

    const result = container.querySelector('[data-testid="task-action-result"]')
    expect(result?.getAttribute('data-ok')).toBe('false')
    const text = container.querySelector('[data-testid="task-action-result-text"]')?.textContent ?? ''
    expect(text).toContain('T-01 认领失败')
    expect(text).toContain('提示词没有发出')
    expect(text).toContain('找不到 T-01 的任务文件')
    expect(text).toContain('请重试')
  })
})

describe('后台会话发首条提示词前对齐云端模型', () => {
  it('云端列表就绪时 create → /task_bind → selectModel → prompt', async () => {
    cloudModelsCase = 'ready'
    await startTaskSession()

    const sessionId = createdSessions[0]
    const create = indexOf('session', 'create')
    const command = indexOf('commands', 'execute')
    const select = indexOf('session', 'selectModel')
    const prompt = indexOf('session', 'prompt')
    expect(create).toBeGreaterThanOrEqual(0)
    expect(select).toBeGreaterThan(command)
    expect(prompt).toBeGreaterThan(select)

    const request = calls[select]?.args.request as Record<string, unknown> | undefined
    expect(request).toMatchObject({ sessionId, provider: 'lcoder-cloud', model: 'hy4-flash-free' })
    expect(container.querySelector('[data-testid="task-bg-running"]')).not.toBeNull()
  })

  it('云端模型为空时不发提示词并给出可读错误', async () => {
    cloudModelsCase = 'empty'
    await startTaskSession()

    expect(indexOf('session', 'selectModel')).toBe(-1)
    expect(indexOf('session', 'prompt')).toBe(-1)
    expect(container.querySelector('[data-testid="task-bg-running"]')).toBeNull()
    expect(container.querySelector('[data-testid="task-action-result"]')?.getAttribute('data-ok')).toBe('false')
    const text = container.querySelector('[data-testid="task-action-result-text"]')?.textContent ?? ''
    expect(text).toContain('云端暂无可用模型')
  })

  it('selectModel 失败时不发提示词', async () => {
    cloudModelsCase = 'ready'
    selectModelResult = 'error'
    await startTaskSession()

    expect(indexOf('session', 'selectModel')).toBeGreaterThan(indexOf('commands', 'execute'))
    expect(indexOf('session', 'prompt')).toBe(-1)
    expect(container.querySelector('[data-testid="task-bg-running"]')).toBeNull()
    const text = container.querySelector('[data-testid="task-action-result-text"]')?.textContent ?? ''
    expect(text).toContain('切换模型失败')
    expect(text).toContain('模型不可用')
  })
})
