// @vitest-environment jsdom
/** 对话页会话分组、后台种子收起与新会话项目绑定。 */
import { act } from 'react'
import type { ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HostEvent, PendingInteractionSnapshot, StreamFrame } from '@maniu/desktop/contract'
import { App } from '../src/app.tsx'
import { ChatView, type ChatViewProps } from '../src/shell/chat-view.tsx'
import { ChatSidebar } from '../src/shell/chat-sidebar.tsx'
import { writeChatDisplayPrefs } from '../src/chat/display-prefs.ts'
import { translate, type Translate } from '../src/locale.ts'
import { emptyChat, type ChatRow, type ChatState, type SessionSummary } from '../src/store.ts'

const t: Translate = (key, params) => translate('zh', key, params)
const PROJECT_KEY = 'lcoder.m2.project'

const PROJECT = {
  workspaceId: 'ws-1',
  path: 'E:/repo',
  title: 'Repo',
  scopeSessionId: 'session-scope',
}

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

function query(testId: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
}

function element(testId: string): HTMLElement {
  const node = query(testId)
  expect(node).not.toBeNull()
  return node as HTMLElement
}

function items(): readonly HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>('[data-testid="session-item"]')]
}

function row(sessionId: string, extra: Partial<SessionSummary> = {}): SessionSummary {
  return { sessionId, updatedAt: 1, running: false, blank: false, ...extra }
}

function chatWith(rows: readonly ChatRow[]): ChatState {
  return { ...emptyChat, rows }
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
    pending: [],
    onAnswer: vi.fn(async () => ({ ok: true as const })),
    onSend: vi.fn(async () => true),
    onStop: vi.fn(),
    onRename: vi.fn(async () => true),
    ensureSession: vi.fn(async () => 's1'),
    onSelectModel: vi.fn(async () => true),
    ...overrides,
  }
}

function render(tree: ReactElement): void {
  act(() => { root.render(tree) })
}

describe('对话页会话分组', () => {
  const sessions = [
    row('chat-1', { updatedAt: 3 }),
    row('flow-1', { updatedAt: 2, agentPreset: 'maniu-pm' }),
    row('flow-2', { updatedAt: 1, agentPreset: 'maniu-intake', running: true }),
  ]

  it('唯一侧栏按岗位/人员/任务分组与搜索，新会话入口是单色加号', () => {
    render(
      <ChatSidebar
        t={t}
        sessions={sessions}
        active="chat-1"
        titles={{ 'chat-1': '普通对话', 'flow-1': '需求评审' }}
        talentNames={{ 'maniu-pm': '文轩', 'maniu-intake': '子墨' }}
        tasks={[]}
        onSelect={vi.fn()}
        onCreate={vi.fn()}
        onBack={vi.fn()}
        onCollapse={vi.fn()}
      />,
    )
    expect(element('session-list')).not.toBeNull()
    expect(items().map(node => node.getAttribute('data-session-id'))).toEqual(['chat-1', 'flow-1', 'flow-2'])
    expect(items()[2]?.getAttribute('data-running')).toBe('true')
    expect(element('new-session')).not.toBeNull()
    expect(element('session-list').textContent).toContain('项目经理 · 文轩')

    act(() => { element('session-group-mode-person').click() })
    expect(query('session-group-mode-person')?.getAttribute('aria-selected')).toBe('true')
    expect(element('session-list').textContent).toContain('项目经理 · 文轩')

    act(() => { element('session-group-mode-task').click() })
    expect(query('session-group-mode-task')?.getAttribute('aria-selected')).toBe('true')
  })

  it('分组头可单独折叠与展开，不影响其他分组', () => {
    render(
      <ChatSidebar
        t={t}
        sessions={sessions}
        active="chat-1"
        titles={{}}
        talentNames={{}}
        tasks={[]}
        onSelect={vi.fn()}
        onCreate={vi.fn()}
        onBack={vi.fn()}
        onCollapse={vi.fn()}
      />,
    )
    const group = element('session-group-bucket')
    const toggle = group.querySelector<HTMLButtonElement>('[data-testid="session-group-toggle"]')
    expect(toggle?.getAttribute('aria-expanded')).toBe('true')
    expect(group.querySelector('ul')?.hidden).toBe(false)

    act(() => { toggle?.click() })
    expect(toggle?.getAttribute('aria-expanded')).toBe('false')
    expect(group.querySelector('ul')?.hidden).toBe(true)

    act(() => { toggle?.click() })
    expect(group.querySelector('ul')?.hidden).toBe(false)
  })

  it('支持通过设置页排版偏好调节对话宽度、字号、字重与间距，并在多轮对话时展示左侧定位导轨', () => {
    render(<ChatView {...viewProps({
      sessions: [row('chat-1')],
      active: 'chat-1',
      chat: chatWith([
        { kind: 'user', id: 'u-1', text: '第一轮提问', attachments: [] },
        { kind: 'assistant', id: 'a-1', text: '第一轮回答' },
        { kind: 'user', id: 'u-2', text: '第二轮提问', attachments: [] },
        { kind: 'assistant', id: 'a-2', text: '第二轮回答' },
      ]),
    })} />)

    expect(element('chat-jump-rail')).not.toBeNull()
    expect(query('chat-jump-item-u-1')).not.toBeNull()
    expect(query('chat-jump-item-u-2')).not.toBeNull()

    const col = container.querySelector('.chat-column')
    expect(col?.className).toContain('width-medium')

    act(() => {
      writeChatDisplayPrefs({ width: 'wide', fontSize: 'lg', fontWeight: 'medium', spacing: 'relaxed' })
    })

    expect(col?.className).toContain('width-wide')
    const section = container.querySelector('.chat-focused')
    expect(section?.getAttribute('data-chat-width')).toBe('wide')
    expect(section?.getAttribute('data-chat-size')).toBe('lg')
    expect(section?.getAttribute('data-chat-weight')).toBe('medium')
    expect(section?.getAttribute('data-chat-spacing')).toBe('relaxed')
  })

  it('点击侧栏返回触发 onBack 回到上一页', () => {
    const onBack = vi.fn()
    render(
      <ChatSidebar
        t={t}
        sessions={[row('chat-1')]}
        active="chat-1"
        titles={{}}
        talentNames={{}}
        tasks={[]}
        onSelect={vi.fn()}
        onCreate={vi.fn()}
        onBack={onBack}
        onCollapse={vi.fn()}
      />,
    )
    act(() => { element('chat-back').click() })
    expect(onBack).toHaveBeenCalledTimes(1)
  })
})

const SEED_TEXT = '需求评审：请对需求 REQ-01 做一轮独立评审，把报告落盘。'
const seedRows: readonly ChatRow[] = [
  { kind: 'user', id: 'u-1', text: SEED_TEXT, attachments: [] },
  { kind: 'process', id: 'p-1', items: [{ kind: 'reasoning', text: '先读需求' }] },
  { kind: 'assistant', id: 'a-1', text: '结论：需求描述不清，建议补充验收标准。' },
]

describe('后台流程首条种子收起', () => {
  it('流程角色的系统指令默认收起，助手结论、过程组与 messages 仍在', () => {
    render(<ChatView {...viewProps({
      sessions: [row('flow-1', { agentPreset: 'maniu-pm' })],
      active: 'flow-1',
      chat: chatWith(seedRows),
    })} />)
    expect(query('message-user')).toBeNull()
    expect(query('message-seed-toggle')).not.toBeNull()
    expect(container.textContent).not.toContain('把报告落盘')
    expect(element('messages')).not.toBeNull()
    expect(element('message-assistant').textContent).toContain('需求描述不清')
    expect(element('process-group')).not.toBeNull()
  })

  it('立项会话同样默认收起，普通聊天照常显示正文', () => {
    render(<ChatView {...viewProps({
      sessions: [row('intake', { agentPreset: 'maniu-intake' })],
      active: 'intake',
      chat: chatWith(seedRows),
    })} />)
    expect(query('message-user')).toBeNull()
    expect(query('message-seed-toggle')).not.toBeNull()
    expect(container.textContent).not.toContain(SEED_TEXT)

    render(<ChatView {...viewProps({
      sessions: [row('chat-1')],
      active: 'chat-1',
      chat: chatWith([{ kind: 'user', id: 'u-1', text: '你好，帮我看下代码', attachments: [] }]),
    })} />)
    expect(element('message-user').textContent).toContain('你好，帮我看下代码')
  })
})

interface CallRecord {
  readonly namespace: string
  readonly method: string
  readonly args: Record<string, unknown>
}

describe('新会话绑定当前项目', () => {
  let calls: CallRecord[]
  let listItems: unknown[]
  let pendingItems: readonly PendingInteractionSnapshot[]
  let sessionsChangedListeners: Array<() => void>
  let pendingListeners: Array<(items: readonly PendingInteractionSnapshot[]) => void>
  let frameListeners: Array<(streamId: string, frame: StreamFrame) => void>
  let eventListeners: Array<(event: HostEvent) => void>
  let clearPendingCalls: string[]

  beforeEach(() => {
    calls = []
    pendingItems = []
    sessionsChangedListeners = []
    pendingListeners = []
    frameListeners = []
    eventListeners = []
    clearPendingCalls = []
    listItems = [
      { sessionId: 's1', updatedAt: 2, running: false, cwd: 'E:/repo', agentPreset: 'maniu-workbench', title: '会话一' },
      { sessionId: 's2', updatedAt: 1, running: false, blank: true, cwd: 'E:/repo', agentPreset: 'maniu-workbench' },
    ]
    localStorage.clear()
    localStorage.setItem(PROJECT_KEY, JSON.stringify(PROJECT))
    Object.defineProperty(window, 'lcoder', {
      configurable: true,
      value: {
        call: vi.fn(async (namespace: string, method: string, args: Record<string, unknown>) => {
          calls.push({ namespace, method, args })
          if (namespace === 'lcoderCloud' && method === 'state') {
            const state = { signedIn: true, needsLogin: false, user: null, quota: null, estimate: null, lastError: null }
            return { ok: true, value: { ok: true, value: state } }
          }
          if (namespace === 'session' && method === 'list') {
            return { ok: true, value: { items: listItems } }
          }
          if (namespace === 'session' && method === 'create') return { ok: true, value: { sessionId: 'new-1', agentPreset: 'maniu-workbench' } }
          return { ok: true, value: {} }
        }),
        hostState: () => () => {},
        hostStateNow: async () => ({ kind: 'ready', url: 'http://127.0.0.1:1' }),
        openStream: vi.fn(async () => 'stream-1'),
        cancelStream: async () => {},
        onStreamFrame: (listener: (streamId: string, frame: StreamFrame) => void) => {
          frameListeners.push(listener)
          return () => {
            const index = frameListeners.indexOf(listener)
            if (index >= 0) frameListeners.splice(index, 1)
          }
        },
        onEvent: (listener: (event: HostEvent) => void) => {
          eventListeners.push(listener)
          return () => {
            const index = eventListeners.indexOf(listener)
            if (index >= 0) eventListeners.splice(index, 1)
          }
        },
        onWaterfall: () => () => {},
        onWaterfallCancel: () => () => {},
        onPendingInteractions: (listener: (items: readonly PendingInteractionSnapshot[]) => void) => {
          pendingListeners.push(listener)
          return () => {
            const index = pendingListeners.indexOf(listener)
            if (index >= 0) pendingListeners.splice(index, 1)
          }
        },
        getPendingInteractions: async () => pendingItems,
        clearSessionPending: async (sessionId: string) => {
          clearPendingCalls.push(sessionId)
          pendingItems = pendingItems.filter(item => item.agentId !== sessionId)
          for (const listener of pendingListeners) listener(pendingItems)
        },
        onSessionsChanged: (listener: () => void) => {
          sessionsChangedListeners.push(listener)
          return () => {
            const index = sessionsChangedListeners.indexOf(listener)
            if (index >= 0) sessionsChangedListeners.splice(index, 1)
          }
        },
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

  afterEach(() => { localStorage.clear() })

  async function flush(): Promise<void> {
    for (let index = 0; index < 6; index += 1) {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    }
  }

  it('点击新会话携带当前项目 workspaceId', async () => {
    await act(async () => { root.render(<App />) })
    await flush()
    expect(element('dashboard-quick-chat')).not.toBeNull()
    await act(async () => { element('dashboard-quick-chat').click() })
    await flush()
    // 单侧栏原地切换：进入对话页就会话列表，无需再点开抽屉。
    expect(element('session-list')).not.toBeNull()

    await act(async () => {
      element('new-session').click()
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    await flush()
    const create = calls.find(item => item.namespace === 'session' && item.method === 'create')
    expect(create).toBeDefined()
    expect(create?.args.request).toEqual({ workspaceId: 'ws-1' })
  })

  it('进入对话页只有一条侧栏：无遮罩与抽屉副本，收起后可从顶栏展开', async () => {
    await act(async () => { root.render(<App />) })
    await flush()
    await act(async () => { element('dashboard-quick-chat').click() })
    await flush()
    expect(element('chat-sidebar')).not.toBeNull()
    expect(container.querySelector('.chat-drawer-backdrop')).toBeNull()
    expect(query('chat-drawer')).toBeNull()
    // 主导航让位给会话列表，不再并排。
    expect(query('navgroup-top')).toBeNull()

    await act(async () => { element('chat-sidebar-collapse').click() })
    await flush()
    expect(container.querySelector('.nav.nav-collapsed')).not.toBeNull()
    expect(element('chat-sidebar-expand')).not.toBeNull()

    await act(async () => { element('chat-sidebar-expand').click() })
    await flush()
    expect(container.querySelector('.nav.nav-collapsed')).toBeNull()
    expect(element('chat-sidebar')).not.toBeNull()
  })

  it('收到主进程 sessions-changed 后防抖拉取权威列表，侧栏出现新会话', async () => {
    await act(async () => { root.render(<App />) })
    await flush()
    await act(async () => { element('dashboard-quick-chat').click() })
    await flush()

    listItems = [
      ...listItems,
      { sessionId: 's3', updatedAt: 9, running: false, cwd: 'E:/repo', agentPreset: 'maniu-workbench', title: '外部新建的会话' },
    ]
    await act(async () => {
      for (const listener of sessionsChangedListeners) listener()
      // 合并窗口 200ms：等到防抖真正触发再断言。
      await new Promise(resolve => setTimeout(resolve, 260))
    })
    await flush()
    expect(element('session-list').textContent).toContain('外部新建的会话')
  })

  it('运行态从空白壳开始后置 blank=false，会话不会因为切走而从侧栏消失', async () => {
    await act(async () => { root.render(<App />) })
    await flush()
    await act(async () => { element('dashboard-quick-chat').click() })
    await flush()
    // s2 初始是空白壳：没有内容前不进侧栏。
    expect(container.querySelector('[data-session-id="s2"]')).toBeNull()

    await act(async () => {
      for (const listener of eventListeners) {
        listener({ name: 'api-session/status', args: ['s2', true] })
      }
    })
    await flush()
    expect(container.querySelector('[data-session-id="s2"]')).not.toBeNull()
  })

  it('ChatView 只收当前会话 pending；跟随流 turn/end 清理该会话残留', async () => {
    await act(async () => { root.render(<App />) })
    await flush()
    await act(async () => { element('dashboard-quick-chat').click() })
    await flush()
    const s1 = container.querySelector<HTMLElement>('[data-testid="session-item"][data-session-id="s1"]')
    expect(s1).not.toBeNull()
    await act(async () => { s1?.click() })
    await flush()

    pendingItems = [
      {
        eventId: 'e1',
        clientId: 'c1',
        name: 'user-questions/request',
        request: { questions: [{ id: 'q1', question: '只给会话一的问题', options: [] }] },
        agentId: 's1',
      },
      {
        eventId: 'e2',
        clientId: 'c2',
        name: 'user-questions/request',
        request: { questions: [{ id: 'q2', question: '会话二的问题', options: [] }] },
        agentId: 's2',
      },
    ]
    await act(async () => {
      for (const listener of pendingListeners) listener(pendingItems)
    })
    await flush()
    const pane = element('chat-pending')
    expect(pane.textContent).toContain('只给会话一的问题')
    expect(pane.textContent).not.toContain('会话二的问题')

    await act(async () => {
      for (const listener of frameListeners) {
        listener('stream-1', {
          kind: 'item',
          value: { type: 'event', event: { type: 'turn/end', seq: 9, time: Date.now(), data: { turn: 1, reason: { kind: 'completed' } } } },
        })
      }
    })
    await flush()
    expect(clearPendingCalls).toContain('s1')
    expect(query('chat-pending')).toBeNull()
  })
})
