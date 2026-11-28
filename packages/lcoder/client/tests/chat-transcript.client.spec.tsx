// @vitest-environment jsdom
/** 聊天正文：思考态只在正文前出现，过程组默认折叠，玻璃只留在已提交行。 */
import { act } from 'react'
import type { ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChatTranscript, formatThoughtDuration, toolMeta } from '../src/shell/chat-transcript.tsx'
import { translate, type Translate } from '../src/locale.ts'
import { emptyChat, type ChatRow, type ChatState } from '../src/store.ts'

const t: Translate = (key, params) => translate('zh', key, params)

let container: HTMLDivElement
let root: Root
let readCall: ReturnType<typeof vi.fn>
let fileText: string

beforeEach(() => {
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true })
  fileText = '# 设计规范\n\n**正文**'
  readCall = vi.fn(async () => ({ ok: true, value: { text: fileText } }))
  Object.defineProperty(window, 'lcoder', { configurable: true, value: { call: readCall } })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
  Reflect.deleteProperty(window, 'lcoder')
})

function render(chat: ChatState): void {
  const tree: ReactElement = <ChatTranscript t={t} sessionId="s1" chat={chat} />
  act(() => { root.render(tree) })
}

function query(testId: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
}

function element(testId: string): HTMLElement {
  const node = query(testId)
  expect(node).not.toBeNull()
  return node as HTMLElement
}

function chatWith(rows: readonly ChatRow[]): ChatState {
  return { ...emptyChat, rows }
}

describe('ChatTranscript 思考态', () => {
  it('思考期显示思考中与实时思考原文，正文还不画', () => {
    render({
      ...emptyChat,
      attempt: { attemptId: 'a1', revision: 1, nextIndex: 3 },
      liveReasoning: '第一步先看目录，第二步再读文件，第三步核对契约……',
    })
    expect(element('chat-thinking').textContent).toContain('思考中')
    expect(element('chat-thinking-reasoning').textContent).toContain('第一步先看目录')
    expect(query('message-assistant')).toBeNull()
  })

  it('没有思考增量时只留提示，不留空的原文块', () => {
    render({
      ...emptyChat,
      attempt: { attemptId: 'a1', revision: 1, nextIndex: 3 },
    })
    expect(element('chat-thinking').textContent).toContain('思考中')
    expect(query('chat-thinking-reasoning')).toBeNull()
  })

  it('正文一到就换成流式草稿，草稿标记为 live', () => {
    render({
      ...emptyChat,
      attempt: { attemptId: 'a1', revision: 1, nextIndex: 4 },
      liveText: '结论：先读文件再改。',
    })
    expect(query('chat-thinking')).toBeNull()
    const live = element('message-assistant')
    expect(live.getAttribute('data-live')).toBe('true')
    expect(live.classList.contains('message')).toBe(true)
    expect(live.textContent).toContain('结论')
  })

  it('已提交正文用静态消息面，不再标记为 live', () => {
    render(chatWith([{ kind: 'assistant', id: 'a-1', text: '读完了' }]))
    const message = element('message-assistant')
    expect(message.getAttribute('data-live')).toBeNull()
    expect(message.classList.contains('message')).toBe(true)
    expect(message.classList.contains('assistant')).toBe(true)
    expect(message.classList.contains('live')).toBe(false)
  })
})

describe('ChatTranscript 复制按钮', () => {
  it('只有有文本的消息才给按钮，点击写入剪贴板并给出成功反馈', async () => {
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    render(chatWith([
      { kind: 'user', id: 'u-1', text: '用户问题', attachments: [] },
      { kind: 'assistant', id: 'a-1', text: '助手回答' },
      { kind: 'user', id: 'u-2', text: '', attachments: [] },
    ]))
    expect(container.querySelectorAll('[data-testid="copy-user"]')).toHaveLength(1)
    expect(container.querySelectorAll('[data-testid="copy-assistant"]')).toHaveLength(1)

    await act(async () => {
      element('copy-assistant').click()
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    expect(writeText).toHaveBeenCalledWith('助手回答')
    expect(element('copy-assistant').getAttribute('data-copied')).toBe('true')
    expect(element('copy-assistant').getAttribute('aria-label')).toBe('已复制')
  })
})

describe('ProcessGroup', () => {
  const rows: readonly ChatRow[] = [{
    kind: 'process',
    id: 'p-1',
    items: [{ kind: 'reasoning', text: '先读文件' }],
  }]

  it('默认折叠，收起时条目仍在 DOM 里但不可见', () => {
    render(chatWith(rows))
    const group = element('process-group')
    expect(group.getAttribute('data-open')).toBe('false')
    expect(group.classList.contains('process-group')).toBe(true)
    expect(group.getAttribute('data-testid')).toBe('process-group')
    const list = group.querySelector<HTMLElement>('.process-list')
    expect(list?.hidden).toBe(true)
    expect(element('process-reasoning').textContent).toContain('先读文件')
  })

  it('点组头可展开，testid 与折叠时一致', () => {
    render(chatWith(rows))
    act(() => { element('process-group').querySelector<HTMLButtonElement>('.process-head')?.click() })
    const group = element('process-group')
    expect(group.getAttribute('data-open')).toBe('true')
    expect(group.querySelector<HTMLElement>('.process-list')?.hidden).toBe(false)
    expect(element('process-reasoning').textContent).toContain('先读文件')
  })
})

describe('工具时间线', () => {
  function toolChat(
    name: string,
    output: string,
    args = '{}',
    callId = 'call-1',
  ): ChatState {
    return {
      ...chatWith([{
        kind: 'process',
        id: 'p-tool',
        items: [{ kind: 'tool', callId, name, args }],
      }]),
      toolResults: { [callId]: { ok: true, summary: '', output } },
    }
  }

  function openGroup(): void {
    act(() => { element('process-group').querySelector<HTMLButtonElement>('.process-head')?.click() })
  }

  async function flush(): Promise<void> {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  }

  it('落盘类工具展开为人话键值行，路径可点击打开文件', async () => {
    render(toolChat(
      'requirement_review_draft',
      JSON.stringify({ path: '.spec/requirements/REQ-01.md', round: 2, count: 5 }),
    ))
    openGroup()
    const step = element('process-step')
    expect(step.textContent).toContain('起草需求评审')
    expect(step.textContent).not.toContain('custom_tool')
    expect(query('process-detail')).toBeNull()

    act(() => { step.click() })
    const fields = element('process-fields')
    expect(fields.textContent).toContain('落盘位置')
    expect(fields.textContent).toContain('.spec/requirements/REQ-01.md')
    expect(fields.textContent).toContain('轮次')
    expect(fields.textContent).not.toContain('{')
    expect(query('process-detail')?.textContent).not.toContain('\\"')

    await act(async () => {
      element('process-field-link').click()
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    await flush()
    expect(readCall).toHaveBeenCalledWith('workspaceFiles', 'read', expect.objectContaining({
      workspaceFileScopeId: 's1',
      path: '.spec/requirements/REQ-01.md',
    }))
  })

  it('file_read 只给可点击路径，不展开文件正文', async () => {
    fileText = '# 设计规范\n\n**正文**'
    render(toolChat(
      'file_read',
      JSON.stringify({ ok: true, value: { text: '不应出现在对话流里的正文' } }),
      '{"path":".spec/design-system/user/DESIGN.md"}',
    ))
    openGroup()
    expect(element('process-step').textContent).toContain('读取文件')
    act(() => { element('process-step').click() })
    expect(query('process-detail')).toBeNull()
    expect(container.textContent).not.toContain('不应出现在对话流里的正文')

    await act(async () => {
      element('process-path-link').click()
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    await flush()
    const markdown = document.querySelector<HTMLElement>('[data-testid="chat-file-markdown"]')
    expect(markdown?.querySelector('strong')?.textContent).toBe('正文')
    act(() => {
      document.querySelector<HTMLElement>('[data-testid="chat-file-viewer-close"]')?.click()
    })
    expect(document.querySelector('[data-testid="chat-file-viewer"]')).toBeNull()
  })

  it('file_outline 与 file_search 的行内路径同样可点击打开文件预览', async () => {
    fileText = '# 大纲'
    render(toolChat(
      'file_search',
      JSON.stringify({ matches: [], total_matches: 0, truncated: false }),
      '{"path":".spec/requirements/REQ-01.md","query":"AC-1"}',
    ))
    openGroup()
    expect(element('process-step').textContent).toContain('检索文件内容')
    await act(async () => {
      element('process-path-link').click()
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    await flush()
    expect(readCall).toHaveBeenCalledWith('workspaceFiles', 'read', expect.objectContaining({
      workspaceFileScopeId: 's1',
      path: '.spec/requirements/REQ-01.md',
    }))
  })

  it('file_list 展开为干净的目录清单', () => {
    render(toolChat(
      'file_list',
      JSON.stringify({ entries: [{ name: 'a.md', type: 'file' }, { name: 'sub', type: 'directory' }] }),
      '{"path":".spec"}',
    ))
    openGroup()
    act(() => { element('process-step').click() })
    const items = [...element('process-file-list').querySelectorAll('li')].map(node => node.textContent)
    expect(items).toEqual(['a.md', 'sub/'])
  })

  it('超过 12 行的纯文本提供展开全部与收起内容', () => {
    const output = Array.from({ length: 20 }, (_unused, index) => `第 ${String(index + 1)} 行`).join('\n')
    render(toolChat('cmd_run', output, '{"command":"npm test"}'))
    openGroup()
    act(() => { element('process-step').click() })
    expect(element('process-text').textContent?.split('\n')).toHaveLength(12)
    act(() => { element('process-more').click() })
    expect(element('process-text').textContent?.split('\n')).toHaveLength(20)
    expect(element('process-more').textContent).toBe('收起内容')
  })

  it('工具名映射到语义名称与图标，未命中时保留清晰工具名', () => {
    expect(toolMeta('file_read', t).label).toBe('读取文件')
    expect(toolMeta('file_outline', t).label).toBe('查看文档大纲')
    expect(toolMeta('file_search', t).label).toBe('检索文件内容')
    expect(toolMeta('file_list', t).label).toBe('列出目录')
    expect(toolMeta('cmd_run', t).label).toBe('执行命令')
    expect(toolMeta('prototype_stage_chunk', t).label).toBe('写入原型分片')
    expect(toolMeta('requirement_review_draft', t).label).toBe('起草需求评审')
    expect(toolMeta('git_diff', t).label).toBe('查看代码差异')
    expect(toolMeta('custom_tool', t).label).toBe('custom_tool')
    expect(toolMeta('file_read', t).Icon).toBeDefined()
    expect(toolMeta('file_outline', t).Icon).toBeDefined()
    expect(toolMeta('file_search', t).Icon).toBeDefined()
  })
})

describe('思考块', () => {
  const thoughtRows: readonly ChatRow[] = [{
    kind: 'process',
    id: 'p-thought',
    items: [{ kind: 'reasoning', text: '先 **读文件**，再看列表', startedAt: 1000, endedAt: 3400 }],
  }]

  it('每段思考独立折叠，耗时按秒显示', () => {
    render(chatWith(thoughtRows))
    act(() => { element('process-group').querySelector<HTMLButtonElement>('.process-head')?.click() })
    const head = element('process-thought-head')
    expect(head.textContent).toContain('思考')
    expect(head.querySelector('[class*="sparkles"]')).not.toBeNull()
    expect(element('process-duration').textContent).toContain('· 2.4s')
    const body = element('process-reasoning').querySelector<HTMLElement>('.process-thought-body')
    expect(body?.hidden).toBe(true)

    act(() => { head.click() })
    expect(body?.hidden).toBe(false)
    expect(body?.querySelector('strong')?.textContent).toBe('读文件')
  })

  it('没有时间戳的历史思考不显示耗时', () => {
    render(chatWith([{
      kind: 'process',
      id: 'p-old',
      items: [{ kind: 'reasoning', text: '历史思考' }],
    }]))
    act(() => { element('process-group').querySelector<HTMLButtonElement>('.process-head')?.click() })
    expect(query('process-duration')).toBeNull()
  })

  it('耗时格式化覆盖秒与分钟', () => {
    expect(formatThoughtDuration(2400)).toBe('2.4s')
    expect(formatThoughtDuration(65_000)).toBe('1m 05s')
  })
})

describe('ChatTranscript 模型失败', () => {
  it('重试期显示第几次与上限', () => {
    render({ ...emptyChat, retry: { attempt: 2, max: 5 } })
    expect(element('chat-retry').textContent).toContain('正在重试 2/5')
  })

  it('最终失败显示文案与请求号', () => {
    render({
      ...emptyChat,
      failure: { message: 'The model upstream is unavailable.', code: 'SERVER', requestId: 'req_abc123' },
    })
    const node = element('chat-failure')
    expect(node.textContent).toContain('The model upstream is unavailable.')
    expect(node.textContent).toContain('req_abc123')
    expect(node.getAttribute('data-request-id')).toBe('req_abc123')
  })

  it('没有请求号时仍显示错误文案', () => {
    render({ ...emptyChat, failure: { message: '', code: 'SERVER', requestId: null } })
    const node = element('chat-failure')
    expect(node.textContent).toContain('模型请求失败')
    expect(node.getAttribute('data-request-id')).toBeNull()
  })
})
