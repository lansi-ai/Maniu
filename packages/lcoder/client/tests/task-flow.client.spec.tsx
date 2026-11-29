// @vitest-environment jsdom
/**
 * 任务详情里的状态主按钮：开始开发 / 提交验收 / 发起验收收口 / 退回开发。
 *
 * 这里覆盖的是人机边界：按钮按状态出现、证据缺失置灰并说明原因、二次确认后才发命令、
 * 失败显示命令回执而不是原始异常、收口会话带任务编号并交给评审 preset。
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TaskDetail } from '../src/pages/task-detail.tsx'
import { emptyProjection, type SpecProjection } from '../src/spec/load.ts'
import type { TaskRow } from '../src/spec/rows.ts'
import type { ProjectScope } from '../src/workspace/use-workspaces.ts'

const PROJECT: ProjectScope = {
  workspaceId: 'ws-1',
  scopeSessionId: 'session-1',
  title: 'seed-sandbox',
  path: 'E:/Projects/LCoder/lcoder/seed-sandbox',
}

const TASK: TaskRow = {
  id: 'T-06',
  title: '报销单驳回原因快捷短语',
  description: '审批人驳回报销单时可以直接点选常用原因。',
  state: 'contracted',
  grade: 'C',
  paths: ['src/'],
  irreversible: [],
  evidence: [],
  rules: [],
  dependsOn: [],
  attachments: [],
}

interface BridgeState {
  readonly commandLines: string[]
  commandOutcome: { readonly kind: 'success' | 'error'; readonly text: string }
  evidence: Record<string, string>
  taskStateOnDisk: string
  assistantText: string | null
}

let state: BridgeState
let container: HTMLDivElement
let root: Root
let frameSinks: ((streamId: string, frame: unknown) => void)[]

function projectionOf(task: TaskRow): SpecProjection {
  return { ...emptyProjection, tasks: [task] }
}

function installBridge(): void {
  const fakeCall = async (namespace: string, method: string, args: Record<string, unknown>) => {
    if (namespace === 'commands' && method === 'execute') {
      state.commandLines.push(String(args.line))
      return { ok: true, value: { result: state.commandOutcome } }
    }
    if (namespace === 'workspaceFiles' && method === 'list') {
      const path = typeof args.path === 'string' ? args.path : ''
      if (path.startsWith('.spec/evidence/')) {
        return {
          ok: true,
          value: {
            entries: Object.keys(state.evidence).map(name => ({ name: `${name}.log`, type: 'file' })),
          },
        }
      }
      return { ok: false, error: { code: 'ENOENT', message: '目录不存在' } }
    }
    if (namespace === 'workspaceFiles' && method === 'read') {
      const path = typeof args.path === 'string' ? args.path : ''
      if (path === '.spec/tasks/T-06.yaml') {
        return { ok: true, value: { text: `id: T-06\ntitle: ${TASK.title}\nstate: ${state.taskStateOnDisk}\n` } }
      }
      const file = path.slice(path.lastIndexOf('/') + 1).replace(/\.log$/, '')
      if (path.startsWith('.spec/evidence/') && state.evidence[file] !== undefined) {
        return { ok: true, value: { text: state.evidence[file] } }
      }
      return { ok: false, error: { code: 'ENOENT', message: '文件不存在' } }
    }
    if (namespace === 'session' && method === 'events') {
      const records = state.assistantText === null
        ? []
        : [{
          type: 'event',
          event: {
            type: 'assistant/message',
            data: { message: { content: [{ type: 'text', text: state.assistantText }] } },
          },
        }]
      return { ok: true, value: { records } }
    }
    return { ok: true, value: {} }
  }

  Object.defineProperty(window, 'lcoder', {
    configurable: true,
    value: {
      call: vi.fn(fakeCall),
      openStream: vi.fn(async () => 'stream-1'),
      cancelStream: async () => {},
      onStreamFrame: (listener: (streamId: string, frame: unknown) => void) => {
        frameSinks.push(listener)
        return () => {}
      },
    },
  })
}

beforeEach(() => {
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true })
  state = {
    commandLines: [],
    commandOutcome: { kind: 'success', text: '命令已完成' },
    evidence: {},
    taskStateOnDisk: 'implementing',
    assistantText: null,
  }
  frameSinks = []
  installBridge()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
  Reflect.deleteProperty(window, 'lcoder')
})

interface RenderOptions {
  readonly sessions?: readonly {
    readonly sessionId: string
    readonly running: boolean
    readonly updatedAt: number
    readonly blank: boolean
  }[]
  readonly onStartSession?: (prompt: string, preset?: string, taskId?: string) => Promise<{
    readonly ok: boolean
    readonly message: string
    readonly sessionId?: string
  }>
  readonly onContinueSession?: (
    sessionId: string,
    prompt: string,
    openChat?: boolean,
    label?: string,
  ) => Promise<{
    readonly ok: boolean
    readonly message: string
    readonly sessionId?: string
  }>
  readonly onReload?: () => void
  readonly onOpenSession?: (sessionId: string) => void
  readonly projection?: SpecProjection
}

async function render(task: TaskRow, options: RenderOptions = {}): Promise<void> {
  await act(async () => {
    root.render(
      <TaskDetail
        task={task}
        projection={options.projection ?? projectionOf(task)}
        project={PROJECT}
        sessions={options.sessions ?? []}
        onClose={vi.fn()}
        onOpenDoc={vi.fn()}
        onOpenSession={options.onOpenSession ?? vi.fn()}
        onReload={options.onReload ?? vi.fn()}
        {...(options.onStartSession === undefined ? {} : { onStartSession: options.onStartSession })}
        {...(options.onContinueSession === undefined ? {} : { onContinueSession: options.onContinueSession })}
      />,
    )
  })
  await flush()
}

async function flush(): Promise<void> {
  for (let index = 0; index < 8; index += 1) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  }
}

/** 把一帧发给所有流订阅者（任务详情的后台过程订阅也注册在这里）。 */
function emitFrame(frame: unknown): void {
  act(() => {
    for (const sink of frameSinks) sink('stream-1', frame)
  })
}

/** 等过实时过程快照的 120ms 合并窗口。 */
async function settleFeed(): Promise<void> {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 160)) })
  await flush()
}

function element(testId: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testId}"]`)
}

async function press(testId: string): Promise<void> {
  const node = element(testId)
  expect(node).not.toBeNull()
  await act(async () => { node?.click() })
}

async function typeInto(testId: string, text: string): Promise<void> {
  const node = element(testId) as HTMLTextAreaElement | null
  expect(node).not.toBeNull()
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(node, text)
    node?.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('任务状态主按钮', () => {
  it('待开发显示「开始开发」，二次确认后才发命令', async () => {
    const onReload = vi.fn()
    await render({ ...TASK, state: 'contracted' }, { onReload })

    const button = element('task-start')
    expect(button?.textContent?.trim()).toBe('开始开发')
    await press('task-start')
    expect(element('task-flow-confirm-dialog')).not.toBeNull()
    expect(element('task-flow-confirm-hint')?.textContent).toContain('开发中')
    expect(document.querySelector('[data-testid="task-flow-confirm-dialog"] .pending-dialog-body')).not.toBeNull()
    expect(document.querySelector('[data-testid="task-flow-confirm-dialog"] .pending-dialog-actions')).not.toBeNull()
    expect(state.commandLines).toHaveLength(0)

    await press('task-flow-confirm-cancel')
    expect(element('task-flow-confirm-dialog')).toBeNull()
    expect(state.commandLines).toHaveLength(0)

    await press('task-start')
    await press('task-flow-confirm-go')
    expect(state.commandLines).toEqual(['/task_start T-06'])
    expect(onReload).toHaveBeenCalledTimes(1)
  })

  it('开发中证据不齐：按钮置灰，逐项用人话列出已齐与缺失，原名留在悬停里', async () => {
    state.evidence = { build: 'build ok' }
    await render({ ...TASK, state: 'implementing', evidence: ['build', 'test'] })

    const button = element('task-submit') as HTMLButtonElement | null
    expect(button?.disabled).toBe(true)
    expect(element('task-submit-evidence-summary')?.textContent).toContain('还缺 1 项证据')

    const items = [...document.querySelectorAll('[data-testid="task-submit-evidence-item"]')]
    expect(items).toHaveLength(2)
    const build = items.find(item => item.getAttribute('data-evidence') === 'build')
    const test = items.find(item => item.getAttribute('data-evidence') === 'test')
    expect(build?.getAttribute('data-ok')).toBe('true')
    expect(build?.textContent).toContain('构建')
    expect(build?.getAttribute('title')).toBe('build')
    expect(test?.getAttribute('data-ok')).toBe('false')
    expect(test?.textContent).toContain('测试')
    expect(test?.getAttribute('title')).toBe('test')
  })

  it('开发中证据齐全：按钮可用，二次确认后提交验收', async () => {
    state.evidence = { build: 'build ok', test: 'test ok' }
    const onReload = vi.fn()
    await render({ ...TASK, state: 'implementing', evidence: ['build', 'test'] }, { onReload })

    expect((element('task-submit') as HTMLButtonElement | null)?.disabled).toBe(false)
    expect(element('task-submit-evidence-summary')?.textContent).toContain('验收证据已齐')
    await press('task-submit')
    await press('task-flow-confirm-go')
    expect(state.commandLines).toEqual(['/task_submit T-06'])
    expect(onReload).toHaveBeenCalledTimes(1)
  })

  it('验收中发起收口：会话带任务编号并走评审 preset', async () => {
    const onStartSession = vi.fn<(prompt: string, preset?: string, taskId?: string) => Promise<{
      readonly ok: boolean
      readonly message: string
      readonly sessionId?: string
    }>>().mockResolvedValue({ ok: true, message: '已启动', sessionId: 'session-new' })
    await render({ ...TASK, state: 'verifying' }, { onStartSession })

    await press('task-close-start')
    expect(onStartSession).toHaveBeenCalledTimes(1)
    const [prompt, preset, taskId] = onStartSession.mock.calls[0] ?? []
    expect(prompt).toContain('T-06')
    expect(prompt).toContain('下一步')
    expect(preset).toBe('maniu-review')
    expect(taskId).toBe('T-06')
    expect(element('task-bg-running')).not.toBeNull()
  })

  it('验收中可带原因退回开发，原因写进命令', async () => {
    await render({ ...TASK, state: 'verifying' })
    await press('task-reopen')
    expect(element('task-flow-confirm-hint')?.textContent).toContain('开发中')
    await typeInto('task-flow-confirm-reason', '构建证据对不上')
    await press('task-flow-confirm-go')
    expect(state.commandLines).toEqual(['/task_reopen T-06 构建证据对不上'])
  })

  it('已收口只读：没有任何推进按钮，改派与调度记录也禁用', async () => {
    await render({ ...TASK, state: 'closed' })
    for (const testId of ['task-start', 'task-submit', 'task-close-start', 'task-reopen', 'task-bind']) {
      expect(element(testId)).toBeNull()
    }
    expect((element('task-assignee-pill') as HTMLButtonElement | null)?.disabled).toBe(true)
    expect((element('schedule-record') as HTMLButtonElement | null)?.disabled).toBe(true)
  })

  it('前置未收口：开始开发置灰并给出阻塞提示，不发命令', async () => {
    const blocked: TaskRow = { ...TASK, dependsOn: ['T-09'] }
    const prerequisite: TaskRow = { ...TASK, id: 'T-09', title: '前置任务', state: 'implementing' }
    await render(blocked, { projection: { ...emptyProjection, tasks: [blocked, prerequisite] } })

    const button = element('task-start') as HTMLButtonElement | null
    expect(button?.disabled).toBe(true)
    expect(element('task-start-wrap')?.getAttribute('title')).toBe('前置 T-09 还没收口；它们完成后才能开始开发。')
    expect(button?.getAttribute('aria-describedby')).toBe('task-start-blocked-hint')
    expect(element('task-start-blocked')?.textContent).toContain('前置 T-09 还没收口')
    expect(state.commandLines).toHaveLength(0)
  })
})

describe('运行态跨抽屉保持', () => {
  const BOUND: TaskRow = { ...TASK, state: 'verifying', session: 'session-bound' }
  const RUNNING_SESSIONS = [{ sessionId: 'session-bound', running: true, updatedAt: 1, blank: false }]

  it('抽屉重开后认领会话仍在跑：收口按钮保持禁用，并给查看对话入口', async () => {
    const onOpenSession = vi.fn()
    await render(BOUND, { sessions: RUNNING_SESSIONS, onOpenSession })
    // 关闭抽屉会卸载组件，抽屉内的后台会话记录随之丢失；重开后只能靠认领会话判断运行态。
    await act(async () => { root.unmount() })
    root = createRoot(container)
    await render(BOUND, { sessions: RUNNING_SESSIONS, onOpenSession })

    const close = element('task-close-start') as HTMLButtonElement | null
    expect(close?.disabled).toBe(true)
    expect(close?.textContent).toContain('验收收口中…')
    expect(element('task-running-label')?.textContent).toBe('验收收口中…')
    expect(element('task-bg-running')).toBeNull()

    await press('task-running-open-session')
    expect(onOpenSession).toHaveBeenCalledWith('session-bound')
  })

  it('开发中认领会话仍在跑：提交验收禁用并显示处理中，不退回可操作态', async () => {
    await render({ ...TASK, state: 'implementing', session: 'session-bound' }, { sessions: RUNNING_SESSIONS })

    expect((element('task-submit') as HTMLButtonElement | null)?.disabled).toBe(true)
    expect(element('task-running-label')?.textContent).toBe('处理中…')
    expect(element('task-running-open-session')).not.toBeNull()
  })

  it('认领会话结束后恢复主动作', async () => {
    await render({ ...TASK, state: 'verifying', session: 'session-bound' }, {
      sessions: [{ sessionId: 'session-bound', running: false, updatedAt: 2, blank: false }],
    })

    expect((element('task-close-start') as HTMLButtonElement | null)?.disabled).toBe(false)
    expect(element('task-running')).toBeNull()
  })
})

describe('验收收口结果', () => {
  // 只伪造系统时钟：后台会话的 3 秒启动宽限期按 Date.now() 计算，超时复查仍走真实 timer。
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }) })
  afterEach(() => { vi.useRealTimers() })

  it('收口失败时展示评审会话给出的检查器清单与下一步', async () => {
    const onStartSession = vi.fn().mockResolvedValue({ ok: true, message: '已启动', sessionId: 'session-new' })
    const onReload = vi.fn()
    await render({ ...TASK, state: 'verifying' }, { onStartSession, onReload })
    await press('task-close-start')

    // 会话先出现为运行中，结束后触发收口结果判定。
    await render({ ...TASK, state: 'verifying' }, {
      onStartSession,
      onReload,
      sessions: [{ sessionId: 'session-new', running: true, updatedAt: 1, blank: false }],
    })
    state.assistantText = 'P4 缺少证据：test\n下一步：补测试证据后再收口'
    // 宽限期结束且列表仍报非运行，才算回合结束。
    vi.setSystemTime(Date.now() + 3_100)
    await render({ ...TASK, state: 'verifying' }, {
      onStartSession,
      onReload,
      sessions: [{ sessionId: 'session-new', running: false, updatedAt: 2, blank: false }],
    })
    await flush()

    const result = element('task-action-result-text')
    expect(result?.textContent).toContain('P4 缺少证据：test')
    expect(result?.textContent).toContain('下一步：补测试证据后再收口')
    expect(onReload).toHaveBeenCalled()
  })

  it('任务已收口时显示通过结果', async () => {
    state.taskStateOnDisk = 'closed'
    const onStartSession = vi.fn().mockResolvedValue({ ok: true, message: '已启动', sessionId: 'session-new' })
    const onReload = vi.fn()
    await render({ ...TASK, state: 'verifying' }, { onStartSession, onReload })
    await press('task-close-start')

    await render({ ...TASK, state: 'verifying' }, {
      onStartSession,
      onReload,
      sessions: [{ sessionId: 'session-new', running: true, updatedAt: 1, blank: false }],
    })
    vi.setSystemTime(Date.now() + 3_100)
    await render({ ...TASK, state: 'verifying' }, {
      onStartSession,
      onReload,
      sessions: [{ sessionId: 'session-new', running: false, updatedAt: 2, blank: false }],
    })
    await flush()

    expect(element('task-action-result-text')?.textContent).toContain('验收通过，任务已收口')
    expect(onReload).toHaveBeenCalled()
  })
})

describe('收口失败保留会话入口', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }) })
  afterEach(() => { vi.useRealTimers() })

  it('会话瞬时 running:false 不提前结束，宽限期后复查仍非运行才收口', async () => {
    const onStartSession = vi.fn().mockResolvedValue({ ok: true, message: '已启动', sessionId: 'session-new' })
    await render({ ...TASK, state: 'verifying' }, { onStartSession })
    await press('task-close-start')

    await render({ ...TASK, state: 'verifying' }, {
      onStartSession,
      sessions: [{ sessionId: 'session-new', running: true, updatedAt: 1, blank: false }],
    })
    // session/list 抖动：刚登记运行就返回一次 running:false。
    await render({ ...TASK, state: 'verifying' }, {
      onStartSession,
      sessions: [{ sessionId: 'session-new', running: false, updatedAt: 2, blank: false }],
    })
    await flush()
    expect(element('task-action-result')).toBeNull()
    expect(element('task-bg-running')).not.toBeNull()

    // 宽限期结束后复查仍非运行，才按回合结束处理。
    vi.setSystemTime(Date.now() + 3_100)
    await render({ ...TASK, state: 'verifying' }, {
      onStartSession,
      sessions: [{ sessionId: 'session-new', running: false, updatedAt: 3, blank: false }],
    })
    await flush()
    expect(element('task-action-result')).not.toBeNull()
    expect(element('task-bg-running')).toBeNull()
  })

  it('收口失败时红框保留「查看对话」，回合错误优先于助手原文', async () => {
    state.assistantText = '助手原文不该胜出'
    const onStartSession = vi.fn().mockResolvedValue({ ok: true, message: '已启动', sessionId: 'session-new' })
    const onOpenSession = vi.fn()
    await render({ ...TASK, state: 'verifying' }, { onStartSession, onOpenSession })
    await press('task-close-start')
    await flush()

    emitFrame({
      kind: 'item',
      value: {
        type: 'event',
        event: { type: 'turn/end', data: { reason: { kind: 'error', error: { message: '模型调用失败' } } } },
      },
    })
    await settleFeed()

    const result = element('task-action-result')
    expect(result?.getAttribute('data-ok')).toBe('false')
    const text = element('task-action-result-text')?.textContent ?? ''
    expect(text).toContain('验收会话没有跑完：模型调用失败')
    expect(text).not.toContain('助手原文不该胜出')
    expect(element('task-bg-running')).toBeNull()

    const open = element('task-action-result-open-session')
    expect(open?.textContent).toContain('查看对话')
    await press('task-action-result-open-session')
    expect(onOpenSession).toHaveBeenCalledWith('session-new')
  })

  it('没有助手原文时用实时片段说明失败原因', async () => {
    const onStartSession = vi.fn().mockResolvedValue({ ok: true, message: '已启动', sessionId: 'session-new' })
    await render({ ...TASK, state: 'verifying' }, { onStartSession })
    await press('task-close-start')
    await flush()

    emitFrame({
      kind: 'item',
      value: {
        type: 'assistant-stream',
        frame: { type: 'chunk', chunk: { type: 'text-delta', text: 'P4 缺少证据：test' } },
      },
    })
    await settleFeed()
    emitFrame({
      kind: 'item',
      value: { type: 'event', event: { type: 'turn/end', data: { reason: { kind: 'completed' } } } },
    })
    await settleFeed()

    expect(element('task-action-result')?.getAttribute('data-ok')).toBe('false')
    expect(element('task-action-result-text')?.textContent).toContain('P4 缺少证据：test')
    expect(element('task-action-result-open-session')).not.toBeNull()
  })
})

describe('失败恢复动作', () => {
  it('开发报错给「继续开发」，向原会话续发断点指令并在中断后再次给出入口', async () => {
    const onStartSession = vi.fn().mockResolvedValue({ ok: true, message: '已启动', sessionId: 'session-dev' })
    const onContinueSession = vi.fn<(
      sessionId: string,
      prompt: string,
      openChat?: boolean,
      label?: string,
    ) => Promise<{ readonly ok: boolean; readonly message: string; readonly sessionId?: string }>>()
      .mockResolvedValue({ ok: true, message: '已续跑', sessionId: 'session-dev' })
    await render({ ...TASK, state: 'implementing' }, { onStartSession, onContinueSession })
    await press('task-dev-start')
    await flush()

    emitFrame({
      kind: 'item',
      value: {
        type: 'event',
        event: { type: 'turn/end', data: { reason: { kind: 'error', error: { message: '模型调用失败' } } } },
      },
    })
    await settleFeed()

    expect(element('task-action-result-text')?.textContent).toContain('模型调用失败')
    const cont = element('task-result-action-dev-continue')
    expect(cont?.textContent).toBe('继续开发')

    await press('task-result-action-dev-continue')
    await flush()
    expect(onContinueSession).toHaveBeenCalledTimes(1)
    const [sessionId, prompt, openChat] = onContinueSession.mock.calls[0] ?? []
    expect(sessionId).toBe('session-dev')
    expect(prompt).toContain('继续完成剩余实现与必跑检查')
    expect(prompt).toContain('并挂载证据')
    expect(openChat).toBe(false)
    expect(element('task-bg-running')).not.toBeNull()

    // 续跑后再次撞上输出上限：仍给「继续开发」，不必重开开发会话。
    emitFrame({
      kind: 'item',
      value: {
        type: 'event',
        event: { type: 'turn/end', data: { reason: { kind: 'max-tokens' } } },
      },
    })
    await settleFeed()
    expect(element('task-action-result-text')?.textContent).toContain('本轮开发中断')
    expect(element('task-result-action-dev-continue')).not.toBeNull()
  })

  it('收口失败给「退回开发」与「重新核验」，退回原因写本次违规摘要', async () => {
    state.assistantText = 'P4 缺少证据：test\n下一步：补测试证据后再收口'
    const onStartSession = vi.fn().mockResolvedValue({ ok: true, message: '已启动', sessionId: 'session-new' })
    await render({ ...TASK, state: 'verifying' }, { onStartSession })
    await press('task-close-start')
    await flush()

    emitFrame({
      kind: 'item',
      value: { type: 'event', event: { type: 'turn/end', data: { reason: { kind: 'completed' } } } },
    })
    await settleFeed()

    expect(element('task-action-result')?.getAttribute('data-ok')).toBe('false')
    expect(element('task-result-action-close-reopen')?.textContent).toBe('退回开发')
    expect(element('task-result-action-close-recheck')?.textContent).toBe('重新核验')

    await press('task-result-action-close-reopen')
    await flush()
    expect(state.commandLines).toHaveLength(1)
    expect(state.commandLines[0]).toContain('/task_reopen T-06')
    expect(state.commandLines[0]).toContain('P4 缺少证据：test')
  })

  it('「重新核验」用评审 preset 再发一次收口会话', async () => {
    state.assistantText = 'D1 证据不可读：test'
    const onStartSession = vi.fn<(
      prompt: string,
      preset?: string,
      taskId?: string,
      label?: string,
    ) => Promise<{ readonly ok: boolean; readonly message: string; readonly sessionId?: string }>>()
      .mockResolvedValue({ ok: true, message: '已启动', sessionId: 'session-new' })
    await render({ ...TASK, state: 'verifying' }, { onStartSession })
    await press('task-close-start')
    await flush()

    emitFrame({
      kind: 'item',
      value: { type: 'event', event: { type: 'turn/end', data: { reason: { kind: 'completed' } } } },
    })
    await settleFeed()
    expect(element('task-result-action-close-recheck')).not.toBeNull()

    await press('task-result-action-close-recheck')
    await flush()
    expect(onStartSession).toHaveBeenCalledTimes(2)
    expect(onStartSession.mock.calls[1]?.[1]).toBe('maniu-review')
    expect(element('task-bg-running')).not.toBeNull()
  })
})
