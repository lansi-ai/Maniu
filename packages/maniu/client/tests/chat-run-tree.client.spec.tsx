// @vitest-environment jsdom
/** 会话侧栏的编排聚合树、主窗口编排总览与子窗口面包屑。 */
import { act } from 'react'
import type { ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChatSidebar, type ChatSidebarProps } from '../src/shell/chat-sidebar.tsx'
import { ChatView, type ChatViewProps } from '../src/shell/chat-view.tsx'
import { translate, type Translate } from '../src/locale.ts'
import { emptyChat } from '../src/store.ts'
import type { TaskRunRecord } from '../src/shell/task-runs.ts'

const t: Translate = (key, params) => translate('zh', key, params)

const RUN_NEW: TaskRunRecord = {
  runId: 'run-new',
  runSeq: 2,
  displayId: 'RUN-002',
  kind: 'prototype',
  title: '生成项目原型（双端）',
  agentPreset: 'maniu-prototype',
  requirementId: 'REQ-01',
  requirementLabel: 'REQ-01 直销系统需求整理稿',
  taskKey: 'REQ-01',
  createdAt: 2_000,
  startedAt: 2_000,
  steps: [
    {
      stepId: 'blueprint',
      role: 'orchestrator',
      stageLabel: '主执行编排',
      label: '蓝图梳理',
      description: '读取需求并拆分双端分片计划',
      status: 'done',
      sessionId: 's-blueprint',
      startedAt: 1_000,
      durationMs: 9_400,
    },
    {
      stepId: 'portal-user',
      role: 'subtask',
      stageLabel: '用户端（1 步）',
      label: '用户端 · 整体生成',
      description: '覆盖模块：会员登录',
      status: 'running',
      sessionId: 's-user',
      startedAt: 2_000,
    },
    {
      stepId: 'portal-admin',
      role: 'subtask',
      stageLabel: '管理端（1 步）',
      label: '管理端 · 整体生成',
      status: 'pending',
    },
  ],
}

const RUN_OLD: TaskRunRecord = {
  runId: 'run-old',
  runSeq: 1,
  displayId: 'RUN-001',
  kind: 'prototype',
  title: '生成项目原型（仅用户端）',
  agentPreset: 'maniu-prototype',
  requirementId: 'REQ-01',
  requirementLabel: 'REQ-01 直销系统需求整理稿',
  taskKey: 'REQ-01',
  createdAt: 100,
  startedAt: 100,
  steps: [
    {
      stepId: 'blueprint',
      role: 'orchestrator',
      stageLabel: '主执行编排',
      label: '蓝图梳理',
      status: 'done',
      sessionId: 's-old-blueprint',
      durationMs: 7_100,
    },
    {
      stepId: 'portal-user',
      role: 'subtask',
      stageLabel: '用户端（1 步）',
      label: '收尾装配与自检',
      status: 'done',
      sessionId: 's-old-user',
      durationMs: 11_200,
    },
  ],
}

const RUNS: readonly TaskRunRecord[] = [RUN_NEW, RUN_OLD]

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
})

function render(tree: ReactElement): void {
  act(() => { root.render(tree) })
}

function element(testId: string): HTMLElement {
  const node = container.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
  expect(node).not.toBeNull()
  return node as HTMLElement
}

function all(testId: string): readonly HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`)]
}

function sidebarProps(overrides: Partial<ChatSidebarProps> = {}): ChatSidebarProps {
  return {
    t,
    sessions: [],
    titles: {},
    active: null,
    talentNames: {},
    tasks: [],
    runs: RUNS,
    activeRunId: null,
    onSelect: vi.fn(),
    onSelectRun: vi.fn(),
    onCreate: vi.fn(),
    onBack: vi.fn(),
    onCollapse: vi.fn(),
    ...overrides,
  }
}

function viewProps(overrides: Partial<ChatViewProps> = {}): ChatViewProps {
  return {
    t,
    sessions: [],
    titles: {},
    active: null,
    chat: emptyChat,
    notice: null,
    sending: false,
    running: false,
    limits: {
      maxImageBytes: 1,
      maxImagesPerMessage: 1,
      maxMessageImageBytes: 1,
      maxImagePixels: 1,
      maxImageDimension: 1,
      mediaTypes: [],
    },
    models: [],
    selection: undefined,
    availability: { kind: 'ready' },
    usage: {},
    composerRef: { current: null },
    talentNames: {},
    runs: RUNS,
    activeRunId: null,
    pending: [],
    onAnswer: vi.fn(async () => ({ ok: true as const })),
    onSend: vi.fn(async () => true),
    onStop: vi.fn(),
    onRename: vi.fn(async () => true),
    ensureSession: vi.fn(async () => 's1'),
    onSelectModel: vi.fn(async () => true),
    onSelectRun: vi.fn(),
    onSelectSession: vi.fn(),
    ...overrides,
  }
}

describe('侧栏编排聚合树', () => {
  it('父节点带状态点与进度，默认只展开运行中或最新一轮', () => {
    render(<ChatSidebar {...sidebarProps()} />)
    const parents = all('run-parent')
    expect(parents).toHaveLength(2)
    expect(parents[0]?.querySelector('.chat-run-title')?.textContent).toBe(RUN_NEW.title)
    expect(parents[0]?.querySelector('.chat-run-progress')?.textContent).toBe('1/3')
    expect(parents[0]?.querySelector('.chat-run-dot')?.className).toContain('running')

    const children = all('run-children')
    expect(children[0]?.hidden).toBe(false)
    expect(children[1]?.hidden).toBe(true)

    const steps = all('run-step')
    expect(steps[0]?.textContent).toContain('蓝图梳理')
    expect(steps[0]?.querySelector('.chat-run-role')?.textContent).toBe('主')
    expect(element('run-step-orchestrator').textContent).toBe('主')
  })

  it('折叠箭头只控制展开，点父节点打开编排总览，等待中的子步骤不可点', () => {
    const onSelectRun = vi.fn()
    const onSelect = vi.fn()
    render(<ChatSidebar {...sidebarProps({ onSelectRun, onSelect })} />)
    const toggle = element('run-toggle')
    expect(toggle.getAttribute('aria-expanded')).toBe('true')

    act(() => { toggle.click() })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(all('run-children')[0]?.hidden).toBe(true)
    expect(onSelectRun).not.toHaveBeenCalled()

    const parent = all('run-parent')[0] as HTMLElement
    act(() => { parent.click() })
    expect(onSelectRun).toHaveBeenCalledWith('run-new')

    const adminStep = container.querySelector<HTMLButtonElement>('[data-step-id="portal-admin"]')
    expect(adminStep?.disabled).toBe(true)
    const userStep = container.querySelector<HTMLButtonElement>('[data-step-id="portal-user"]')
    expect(userStep?.disabled).toBe(false)
    act(() => { userStep?.click() })
    expect(onSelect).toHaveBeenCalledWith('s-user')
  })

  it('搜索命中子步骤时保留编排树并自动展开', () => {
    render(<ChatSidebar {...sidebarProps()} />)
    const input = element('session-search') as HTMLInputElement
    // oxlint-disable-next-line typescript/unbound-method -- 原生 value setter 要用 call 绑定到该输入框。
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
    act(() => {
      setter?.call(input, '收尾装配')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const parents = all('run-parent')
    expect(parents).toHaveLength(1)
    expect(parents[0]?.querySelector('.chat-run-title')?.textContent).toBe(RUN_OLD.title)
    expect(all('run-children')[0]?.hidden).toBe(false)
  })
})

describe('编排总览', () => {
  it('展示标题、关联需求、岗位人员、进度与按阶段的步骤', () => {
    const onSelectSession = vi.fn()
    render(<ChatView {...viewProps({ activeRunId: 'run-new', onSelectSession })} />)

    const overview = element('run-overview')
    expect(overview.textContent).toContain(RUN_NEW.title)
    expect(overview.textContent).toContain('REQ-01 直销系统需求整理稿')
    expect(overview.textContent).toContain('原型设计师 · 若汐')
    expect(overview.textContent).toContain('进度：1 / 3 步')
    expect(overview.textContent).toContain('主执行编排')
    expect(overview.textContent).toContain('用户端（1 步）')
    expect(overview.textContent).toContain('9.4 秒')
    expect(overview.textContent).toContain('执行中')
    expect(overview.textContent).toContain('等待中')

    const steps = all('run-overview-step')
    expect(steps).toHaveLength(3)
    expect(steps[0]?.querySelector('.chat-run-role')?.textContent).toBe('主编排')
    expect((steps[2] as HTMLButtonElement).disabled).toBe(true)
    act(() => { steps[1]?.click() })
    expect(onSelectSession).toHaveBeenCalledWith('s-user')
    expect(element('active-session').textContent).toContain('执行编排总览')
  })
})

describe('子窗口面包屑', () => {
  it('首步的「上一步」禁用、「下一步」跳到已启动的下一步', () => {
    const onSelectSession = vi.fn()
    render(<ChatView {...viewProps({
      active: 's-blueprint',
      sessions: [{ sessionId: 's-blueprint', updatedAt: 1, running: false, blank: false, agentPreset: 'maniu-prototype' }],
      onSelectSession,
    })} />)

    const bar = element('run-bar')
    expect(bar.textContent).toContain('生成项目原型（双端）')
    expect(element('run-crumb-step').textContent).toBe('蓝图梳理（1/3）')
    expect((element('run-prev') as HTMLButtonElement).disabled).toBe(true)
    expect((element('run-next') as HTMLButtonElement).disabled).toBe(false)
    act(() => { element('run-next').click() })
    expect(onSelectSession).toHaveBeenCalledWith('s-user')
  })

  it('末个已启动步骤的「下一步」禁用，编排总览按钮回到父任务', () => {
    const onSelectRun = vi.fn()
    render(<ChatView {...viewProps({
      active: 's-user',
      sessions: [{ sessionId: 's-user', updatedAt: 1, running: true, blank: false, agentPreset: 'maniu-prototype' }],
      onSelectRun,
    })} />)

    expect(element('run-crumb-step').textContent).toBe('用户端 · 整体生成（2/3）')
    expect((element('run-prev') as HTMLButtonElement).disabled).toBe(false)
    expect((element('run-next') as HTMLButtonElement).disabled).toBe(true)
    act(() => { element('run-prev').click() })
    expect(onSelectRun).not.toHaveBeenCalled()
    act(() => { element('run-overview-open').click() })
    expect(onSelectRun).toHaveBeenCalledWith('run-new')
  })

  it('会话不属于任何编排时不显示面包屑', () => {
    render(<ChatView {...viewProps({
      active: 'plain-1',
      sessions: [{ sessionId: 'plain-1', updatedAt: 1, running: false, blank: false }],
    })} />)
    expect(container.querySelector('[data-testid="run-bar"]')).toBeNull()
  })
})
