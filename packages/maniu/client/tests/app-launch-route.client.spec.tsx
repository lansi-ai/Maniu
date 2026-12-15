// @vitest-environment jsdom
/** T-242：评审后台发起不跳对话、会话仍登记进列表；立项保持原有跳转。 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HostEvent, HostWaterfall, HostWaterfallCancel, PendingInteractionSnapshot } from '@maniu/desktop/contract'
import { App } from '../src/app.tsx'
import { ROLE_MODELS_STORAGE_KEY } from '../src/talents/role-models.ts'

const PROJECT_KEY = 'lcoder.m2.project'
const SESSION_KEY = 'lcoder.s1.session'

const PROJECT = {
  workspaceId: 'workspace-1',
  path: 'E:/repo',
  title: 'Repo',
  scopeSessionId: 'session-scope',
}

const REQUIREMENT_YAML = [
  'id: REQ-01',
  'title: 草稿需求',
  'state: draft',
  'options: []',
].join('\n')

interface CallRecord {
  readonly namespace: string
  readonly method: string
  readonly args: Record<string, unknown>
}

let container: HTMLDivElement
let root: Root
let calls: CallRecord[]
let streamOpens: CallRecord[]
let sessionItems: Record<string, unknown>[]
let createdSessions: string[]
let withRequirement = true
let selectModelFails = false
let eventListener: ((event: HostEvent) => void) | null = null
let waterfallListener: ((event: HostWaterfall) => void) | null = null
let waterfallCancelListener: ((event: HostWaterfallCancel) => void) | null = null
let pendingListener: ((items: readonly PendingInteractionSnapshot[]) => void) | null = null
let eventResultMock: ReturnType<typeof vi.fn>

async function fakeCall(namespace: string, method: string, args: Record<string, unknown>): Promise<unknown> {
  calls.push({ namespace, method, args })
  if (namespace === 'lcoderCloud' && method === 'state') {
    const state = { signedIn: true, needsLogin: false, user: null, quota: null, estimate: null, lastError: null }
    return { ok: true, value: { ok: true, value: state } }
  }
  if (namespace === 'session' && method === 'list') return { ok: true, value: { items: sessionItems } }
  if (namespace === 'session' && method === 'create') {
    const request = args.request as Record<string, unknown>
    const sessionId = `session-new-${String(createdSessions.length + 1)}`
    createdSessions.push(sessionId)
    const agentPreset = typeof request.agentPreset === 'string' ? request.agentPreset : 'maniu-workbench'
    sessionItems = [...sessionItems, { sessionId, updatedAt: Date.now(), running: false, agentPreset, cwd: PROJECT.path }]
    return { ok: true, value: { sessionId, agentPreset } }
  }
  if (namespace === 'session' && method === 'selectModel') {
    return selectModelFails
      ? { ok: false, error: { code: 'session/no-model', message: '模型不可用' } }
      : { ok: true, value: {} }
  }
  if (namespace === 'session' && (method === 'prompt' || method === 'rename')) {
    return { ok: true, value: {} }
  }
  if (namespace === 'workspaceFiles' && method === 'list') {
    const path = typeof args.path === 'string' ? args.path : ''
    if (path === '.spec/requirements' && withRequirement) {
      return { ok: true, value: { entries: [{ name: 'REQ-01.yaml', type: 'file' }, { name: 'REQ-01.md', type: 'file' }] } }
    }
    return { ok: true, value: { entries: [] } }
  }
  if (namespace === 'workspaceFiles' && method === 'read') {
    const path = typeof args.path === 'string' ? args.path : ''
    if (path === '.spec/requirements/REQ-01.yaml') return { ok: true, value: { text: REQUIREMENT_YAML } }
    if (path === '.spec/requirements/REQ-01.md') return { ok: true, value: { text: '草稿正文' } }
    return { ok: false, error: { code: 'ENOENT', message: 'ENOENT: 文件不存在' } }
  }
  return { ok: true, value: {} }
}

beforeEach(() => {
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true })
  // HeroUI Modal 的 react-aria 依赖在 jsdom 里调用 CSS.escape，需补最小实现。
  Object.defineProperty(globalThis, 'CSS', { configurable: true, value: { escape: (value: string) => value.replace(/[^\w-]/g, '\\$&') } })
  calls = []
  streamOpens = []
  sessionItems = []
  createdSessions = []
  withRequirement = true
  selectModelFails = false
  eventListener = null
  waterfallListener = null
  waterfallCancelListener = null
  pendingListener = null
  localStorage.clear()
  localStorage.setItem(PROJECT_KEY, JSON.stringify(PROJECT))
  let streamSeq = 0
  Object.defineProperty(window, 'maniu', {
    configurable: true,
    value: {
      call: vi.fn(fakeCall),
      hostState: () => () => {},
      hostStateNow: async () => ({ kind: 'ready', url: 'http://127.0.0.1:1' }),
      openStream: vi.fn(async (namespace: string, method: string, args: Record<string, unknown>) => {
        streamOpens.push({ namespace, method, args })
        streamSeq += 1
        return `stream-${String(streamSeq)}`
      }),
      cancelStream: async () => {},
      onStreamFrame: () => () => {},
      onEvent: (listener: (event: HostEvent) => void) => {
        eventListener = listener
        return () => {}
      },
      onWaterfall: (listener: (event: HostWaterfall) => void) => {
        waterfallListener = listener
        return () => {}
      },
      onWaterfallCancel: (listener: (event: HostWaterfallCancel) => void) => {
        waterfallCancelListener = listener
        return () => {}
      },
      onPendingInteractions: (listener: (items: readonly PendingInteractionSnapshot[]) => void) => {
        pendingListener = listener
        return () => { pendingListener = null }
      },
      getPendingInteractions: async () => [],
      clearSessionPending: async () => {},
      onSessionsChanged: () => () => {},
      eventResult: eventResultMock = vi.fn(async () => { pendingListener?.([]) }),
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
  Reflect.deleteProperty(window, 'maniu')
  localStorage.clear()
})

function element(testId: string): Element | null {
  // 立项向导的 HeroUI Modal 挂在 document.body 的 Portal 里，查询范围要覆盖整页。
  return document.querySelector(`[data-testid="${testId}"]`)
}

/** 浮卡步骤清单：悬浮 popover 里每步的完成态与步骤名。 */
function popoverSteps(): { readonly state: string; readonly label: string }[] {
  return [...document.querySelectorAll('[data-testid="op-steps-popover"] .op-popover-step')].map(node => ({
    state: ['done', 'active', 'pending', 'failed'].find(state => node.classList.contains(`op-popover-${state}`)) ?? '',
    label: node.lastElementChild?.textContent ?? '',
  }))
}

async function flush(): Promise<void> {
  for (let index = 0; index < 6; index += 1) {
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

/** 全新项目立项需要先填一句想法才能开始。 */
async function fillIdea(): Promise<void> {
  const node = element('intake-idea-input') as HTMLTextAreaElement
  expect(node).not.toBeNull()
  await act(async () => {
    // oxlint-disable-next-line typescript/unbound-method -- 原生 value setter 要用 call 绑定到该输入框。
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set
    setter?.call(node, '做一个团队人员名单维护工具')
    node.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function renderApp(): Promise<void> {
  await act(async () => { root.render(<App />) })
  await flush()
}

/** 仅统计对话页激活型 follow（activate: true）；操作浮卡为展示实时输出而开的被动只读流（activate: false）不切会话。 */
function followOpens(): CallRecord[] {
  return streamOpens.filter((item) => {
    if (item.namespace !== 'session' || item.method !== 'follow') return false
    const req = item.args.request as Record<string, unknown> | undefined
    return req?.activate !== false
  })
}

describe('侧栏品牌', () => {
  it('只显示项目名，不再重复品牌副标题，标题栏也没有账号入口', async () => {
    await renderApp()
    const header = container.querySelector('.nav-header')
    expect(header).not.toBeNull()
    expect(header?.querySelector('.nav-brand')?.textContent).toBe('Repo')
    expect(header?.querySelector('.nav-sub')).toBeNull()
    expect(header?.textContent).not.toContain('慢牛 Maniu')
    expect(element('account-button')).toBeNull()
    expect(element('account-menu')).toBeNull()
  })
})

describe('评审后台发起', () => {
  it('不抢占当前页面，切到对话页自动打开仍在运行的会话并显示运行中标记', async () => {
    await renderApp()
    await press('nav-requirements')
    expect(element('page-requirements')).not.toBeNull()
    expect(element('requirement-op-review')).not.toBeNull()

    await press('requirement-op-review')

    const create = calls.find(item => item.namespace === 'session' && item.method === 'create')
    expect((create?.args.request as Record<string, unknown>).agentPreset).toBe('maniu-pm')
    expect(calls.some(item => item.namespace === 'session' && item.method === 'prompt')).toBe(true)
    // 后台发起不抢页面：发起时仍停在需求页，不订阅对话流。
    expect(followOpens()).toHaveLength(0)
    expect(localStorage.getItem(SESSION_KEY)).toBeNull()
    expect(element('page-requirements')).not.toBeNull()
    expect(element('session-list')).toBeNull()
    expect(element('requirement-op-running')?.querySelector('h3')?.textContent).toBe('草稿需求的评审')

    // 从总览快捷入口进入对话页：会话已从空白壳转成运行中，不再被 visibleSessionsOf 过滤，并自动打开。
    await press('nav-dashboard')
    await press('dashboard-quick-chat')
    // 需求节点的后台会话现在归入同一份执行台账，在侧栏以编排步骤出现；运行态仍可见。
    const runSteps = [...container.querySelectorAll('[data-testid="run-step"]')]
    expect(runSteps.length).toBeGreaterThan(0)
    expect(runSteps.some(step => step.getAttribute('data-status') === 'running')).toBe(true)
    expect(element('session-running')).not.toBeNull()
    expect(localStorage.getItem(SESSION_KEY)).toBe(createdSessions[0])
    const opened = followOpens()
    expect(opened).toHaveLength(1)
    const request = opened[0]?.args.request as Record<string, unknown> | undefined
    const address = request?.address as Record<string, unknown> | undefined
    expect(address?.sessionId).toBe(createdSessions[0])
    expect(request?.assistantStream).toBe(true)
  })
})

describe('岗位专属模型', () => {
  /** 后台评审发起后的会话调用顺序。 */
  function sessionMethods(): string[] {
    return calls.filter(item => item.namespace === 'session').map(item => item.method)
  }

  it('绑定后先按岗位切模型再发提示词', async () => {
    localStorage.setItem(ROLE_MODELS_STORAGE_KEY, JSON.stringify({
      'maniu-pm': { provider: 'provider-a', model: 'model-a' },
    }))
    await renderApp()
    await press('nav-requirements')
    await press('requirement-op-review')

    const methods = sessionMethods()
    expect(methods.indexOf('selectModel')).toBeGreaterThan(methods.indexOf('create'))
    expect(methods.indexOf('prompt')).toBeGreaterThan(methods.indexOf('selectModel'))
    const selected = calls.find(item => item.namespace === 'session' && item.method === 'selectModel')
    expect(selected?.args.request).toEqual({
      sessionId: createdSessions[0],
      provider: 'provider-a',
      model: 'model-a',
    })
  })

  it('未绑定岗位不调用 selectModel', async () => {
    await renderApp()
    await press('nav-requirements')
    await press('requirement-op-review')
    expect(sessionMethods()).not.toContain('selectModel')
    expect(sessionMethods()).toContain('prompt')
  })

  it('切模型失败时静默忽略并照常发提示词', async () => {
    selectModelFails = true
    localStorage.setItem(ROLE_MODELS_STORAGE_KEY, JSON.stringify({
      'maniu-pm': { provider: 'provider-a', model: 'model-a' },
    }))
    await renderApp()
    await press('nav-requirements')
    await press('requirement-op-review')

    expect(sessionMethods()).toContain('selectModel')
    expect(sessionMethods()).toContain('prompt')
  })
})

describe('立项后台发起不跳转', () => {
  it('立项发起后留在需求页，浮卡接管进度且会话只登记进列表', async () => {
    withRequirement = false
    await renderApp()
    await press('nav-requirements')
    await press('intake-open')
    await fillIdea()
    await press('intake-start')

    expect(element('page-requirements')).not.toBeNull()
    expect(element('session-list')).toBeNull()
    expect(createdSessions).toHaveLength(1)
    expect(localStorage.getItem(SESSION_KEY)).toBeNull()
    expect(followOpens()).toHaveLength(0)
    expect(element('intake-wizard')).toBeNull()
    expect(element('requirement-op-running')?.textContent).toContain('需求调研')
    expect(element('op-step-progress')?.textContent).toBe('岗位工作中')
    expect(document.querySelectorAll('[data-testid="op-steps-popover"] .op-popover-step')).toHaveLength(4)
    expect(popoverSteps()).toEqual([
      { state: 'done', label: '会话已发起' },
      { state: 'active', label: '岗位工作中' },
      { state: 'pending', label: '产物落盘' },
      { state: 'pending', label: '完成' },
    ])
  })
})

describe('立项等待确认的宿主通道', () => {
  it('回合结束未落盘时浮卡给确认入口，点击经 session/prompt 发「确认需求」且不跳转', async () => {
    withRequirement = false
    await renderApp()
    await press('nav-requirements')
    await press('intake-open')
    await fillIdea()
    await press('intake-start')
    const sessionId = createdSessions[0]
    expect(sessionId).toBeDefined()

    const emit = (running: boolean): void => {
      act(() => { eventListener?.({ name: 'api-session/status', args: [sessionId, running] }) })
    }
    emit(true)
    emit(false)
    expect(element('op-confirm-intake')).not.toBeNull()
    expect(element('requirement-op-running')?.textContent).toContain('需求调研')

    await press('op-confirm-intake')
    const prompts = calls.filter(item => item.namespace === 'session' && item.method === 'prompt')
    const confirm = prompts[prompts.length - 1]
    const request = confirm?.args.request as Record<string, unknown>
    expect(request.sessionId).toBe(sessionId)
    expect(request.content).toEqual([{ type: 'text', text: '确认需求' }])
    expect(element('page-requirements')).not.toBeNull()
    expect(localStorage.getItem(SESSION_KEY)).toBeNull()
    expect(followOpens()).toHaveLength(0)
  })
})

describe('操作浮卡跨页存活', () => {
  it('最小化后切到对话页再回需求页，浮卡与最小化状态都不丢', async () => {
    withRequirement = true
    await renderApp()
    await press('nav-requirements')
    await press('requirement-op-review')
    expect(element('requirement-op-running')).not.toBeNull()

    await press('op-minimize')
    const capsule = element('op-capsule')
    expect(capsule).not.toBeNull()

    await press('nav-dashboard')
    await press('dashboard-quick-chat')
    const host = element('requirements-host') as HTMLElement | null
    expect(host?.style.display).toBe('none')
    // 浮卡 portal 到 body，页面宿主隐藏后仍可见且保持最小化。
    expect(element('op-capsule')).toBe(capsule)

    await press('chat-back')
    await press('nav-requirements')
    expect((element('requirements-host') as HTMLElement | null)?.style.display).not.toBe('none')
    await press('op-capsule')
    expect(element('requirement-op-running')).not.toBeNull()
  })
})

describe('任务卡里的待回答入口', () => {
  const pushWaterfall = (eventId = 'wf-1', agentId = 'session-without-card'): void => {
    act(() => {
      const event: HostWaterfall = {
        name: 'user-questions/request',
        clientId: 'client-1',
        eventId,
        agentId,
        request: { questions: [{ id: 'q1', question: '选一个', options: [{ label: 'A' }] }] },
      }
      waterfallListener?.(event)
      pendingListener?.([event])
    })
  }

  it('提问并入对应任务卡，不切页不换会话不打断流，没有右下通知', async () => {
    await renderApp()
    await press('nav-requirements')
    await press('requirement-op-review')
    const sessionId = createdSessions[0]
    expect(sessionId).toBeDefined()
    pushWaterfall('wf-1', sessionId)

    expect(element('page-requirements')).not.toBeNull()
    expect(element('session-list')).toBeNull()
    expect(followOpens()).toHaveLength(0)
    expect(localStorage.getItem(SESSION_KEY)).toBeNull()
    expect(element('op-pending-count')?.textContent).toContain('待你回答 1 题')
    expect(element('op-answer-pending')).not.toBeNull()
    expect(document.querySelector('[data-testid="pending-notifications"]')).toBeNull()
    expect(document.querySelector('[data-testid="pending-dialog"]')).toBeNull()
  })

  it('点任务卡回答走单一 eventResult 路径，成功后卡片待回答数清零且弹窗关闭', async () => {
    await renderApp()
    await press('nav-requirements')
    await press('requirement-op-review')
    pushWaterfall('wf-1', createdSessions[0])
    await press('op-answer-pending')
    expect(document.querySelector('[data-testid="pending-dialog"]')).not.toBeNull()

    await press('question-option')
    await press('question-submit')

    expect(eventResultMock).toHaveBeenCalledWith('client-1', 'wf-1', {
      kind: 'result',
      value: { answers: [{ id: 'q1', selected: ['A'] }] },
    })
    expect(document.querySelector('[data-testid="op-pending-count"]')).toBeNull()
    expect(document.querySelector('[data-testid="pending-dialog"]')).toBeNull()
  })

  it('无法归属到任务卡的提问走中性兜底入口，文案不含来源不可用', async () => {
    await renderApp()
    await press('nav-requirements')
    pushWaterfall('wf-orphan')
    expect(element('pending-fallback')?.textContent).toContain('有 1 条提问待处理')
    expect(document.body.textContent).not.toContain('来源会话不可用')
    await press('pending-fallback')
    expect(document.querySelector('[data-testid="pending-dialog"]')?.getAttribute('aria-label')).toBe('需要你确认')
  })

  it('事件撤回时移除对应提问，卡片待回答入口消失', async () => {
    await renderApp()
    await press('nav-requirements')
    await press('requirement-op-review')
    pushWaterfall('wf-a', createdSessions[0])
    expect(element('op-answer-pending')).not.toBeNull()
    act(() => {
      waterfallCancelListener?.({ eventId: 'wf-a' })
      pendingListener?.([])
    })
    await flush()
    expect(document.querySelector('[data-testid="op-pending-count"]')).toBeNull()
    expect(document.querySelector('[data-testid="op-answer-pending"]')).toBeNull()
  })
})
