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
      onStreamFrame: () => () => {},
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
  readonly onReload?: () => void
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
        onOpenSession={vi.fn()}
        onReload={options.onReload ?? vi.fn()}
        {...(options.onStartSession === undefined ? {} : { onStartSession: options.onStartSession })}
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

describe('验收收口结果', () => {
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
