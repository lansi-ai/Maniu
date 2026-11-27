// @vitest-environment jsdom
/** T-298/T-351：作答弹窗由任务卡入口受控打开；不读会话历史，题目由吸底操作栏统一提交。 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, useState } from 'react'
import type { JSX } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EventOutcome } from '@maniu/desktop/contract'
import type { AnswerResult } from '../src/shell/pending-cards.tsx'
import { PendingLayer } from '../src/shell/pending-notification.tsx'
import type { PendingInteraction } from '../src/chat/pending.ts'
import { translate, type Translate } from '../src/locale.ts'
import type { SessionSummary } from '../src/store.ts'

const t: Translate = (key, params) => translate('zh', key, params)
const SESSIONS: readonly SessionSummary[] = [
  { sessionId: 's1', updatedAt: 1, running: false, blank: false },
  { sessionId: 's2', updatedAt: 2, running: false, blank: false },
]
const TITLES = { s1: '评审会话', s2: '立项会话' }

const QUESTION: PendingInteraction = {
  id: 'e1',
  kind: 'question',
  clientId: 'c1',
  eventId: 'e1',
  request: { questions: [{ id: 'q1', question: '选一个', options: [{ label: 'A' }, { label: 'B' }] }] },
  sessionId: 's1',
}
const SECOND: PendingInteraction = {
  ...QUESTION,
  id: 'e2',
  eventId: 'e2',
  sessionId: 's2',
  request: { questions: [{ id: 'q2', question: '再选一个', options: [{ label: 'X' }] }] },
}
const SAME_SESSION: PendingInteraction = {
  ...QUESTION,
  id: 'e3',
  eventId: 'e3',
  request: { questions: [{ id: 'q3', question: '同会话再选', options: [{ label: 'Y' }] }] },
}
const APPROVAL: PendingInteraction = {
  id: 'a1',
  kind: 'approval',
  clientId: 'c1',
  eventId: 'a1',
  request: { toolName: 'write_file' },
  sessionId: 's1',
}

let container: HTMLDivElement
let root: Root
let updateItems: (items: readonly PendingInteraction[]) => void
let openIds: (ids: readonly string[] | null) => void

function renderLayer(
  items: readonly PendingInteraction[],
  onAnswer: (interaction: PendingInteraction, outcome: EventOutcome) => Promise<AnswerResult> =
    async () => ({ ok: true }),
): void {
  function Harness(): JSX.Element {
    const [current, setCurrent] = useState<readonly PendingInteraction[]>(items)
    const [ids, setIds] = useState<readonly string[] | null>(null)
    updateItems = setCurrent
    openIds = setIds
    const answer = async (interaction: PendingInteraction, outcome: EventOutcome): Promise<AnswerResult> => {
      const result = await onAnswer(interaction, outcome)
      if (result.ok) setCurrent(list => list.filter(item => item.id !== interaction.id))
      return result
    }
    return (
      <PendingLayer
        visible
        t={t}
        items={current}
        answerIds={ids}
        sessions={SESSIONS}
        titles={TITLES}
        onAnswer={answer}
        onClose={() => { setIds(null) }}
      />
    )
  }
  act(() => { root.render(<Harness />) })
}

function query(testId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
}
function element(testId: string): HTMLElement {
  const node = query(testId)
  expect(node).not.toBeNull()
  return node as HTMLElement
}
function all(testId: string): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`)]
}
function optionByLabel(label: string): HTMLElement {
  const node = document.querySelector<HTMLElement>(`[data-testid="question-option"][data-label="${label}"]`)
  expect(node).not.toBeNull()
  return node as HTMLElement
}
async function flush(): Promise<void> {
  for (let index = 0; index < 6; index += 1) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  }
}
async function press(testId: string): Promise<HTMLElement> {
  const node = element(testId)
  await act(async () => {
    node.click()
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  await flush()
  return node
}
async function typeInto(node: HTMLInputElement, value: string): Promise<void> {
  await act(async () => {
    // oxlint-disable-next-line typescript/unbound-method -- 原生 value setter 要用 call 绑定到该输入框。
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
    setter?.call(node, value)
    node.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
async function open(ids: readonly string[]): Promise<void> {
  await act(async () => { openIds(ids) })
  await flush()
}

beforeEach(() => {
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
  document.querySelectorAll('.pending-dialog-backdrop').forEach((node) => { node.remove() })
})

describe('通知浮层已删除', () => {
  it('未打开时不画弹窗，也不画任何右下通知卡', () => {
    renderLayer([QUESTION])
    expect(query('pending-dialog')).toBeNull()
    expect(query('pending-notifications')).toBeNull()
    expect(query('pending-notice')).toBeNull()
    expect(query('question-card')).toBeNull()
  })

  it('并行两个会话不会各自冒出通知，只有受控打开才出现弹窗', async () => {
    renderLayer([QUESTION, SECOND])
    expect(all('pending-notice')).toHaveLength(0)
    expect(query('pending-dialog')).toBeNull()
    await open(['e1', 'e2'])
    expect(query('pending-dialog')).not.toBeNull()
    expect(all('question-card')).toHaveLength(2)
  })
})

describe('作答弹窗头部', () => {
  it('不渲染会话历史，头部显示主标题与所属主题', async () => {
    renderLayer([QUESTION])
    await open(['e1'])
    expect(query('pending-dialog')).not.toBeNull()
    expect(query('pending-dialog-history')).toBeNull()
    expect(all('history-row')).toHaveLength(0)
    expect(element('pending-dialog').getAttribute('aria-label')).toBe('需要你确认')
    const head = element('pending-dialog').querySelector('.pending-dialog-head')
    expect(head).not.toBeNull()
    expect(head?.textContent).toContain('需要你确认')
    const context = element('pending-dialog').querySelector('.pending-dialog-context')
    expect(context?.textContent).toBe('评审会话')
    expect(context?.getAttribute('title')).toBe('评审会话')
    expect(query('question-card')).not.toBeNull()
  })

  it('没有可归属会话时只画主标题，不渲染主题小字', async () => {
    const { sessionId: _sessionId, ...noSource } = QUESTION
    renderLayer([noSource])
    await open(['e1'])
    expect(query('pending-dialog')).not.toBeNull()
    expect(element('pending-dialog').getAttribute('aria-label')).toBe('需要你确认')
    expect(query('pending-dialog-context')).toBeNull()
    expect(query('question-card')).not.toBeNull()
  })

  it('多会话混合打开时也不渲染单一主题', async () => {
    renderLayer([QUESTION, SECOND])
    await open(['e1', 'e2'])
    expect(element('pending-dialog').getAttribute('aria-label')).toBe('需要你确认')
    expect(query('pending-dialog-context')).toBeNull()
    expect(all('question-card')).toHaveLength(2)
  })
})

describe('作答与提交', () => {
  it('进度随作答更新，footer 提交把整批回答交给 onAnswer 并关闭弹窗', async () => {
    const onAnswer = vi.fn(async () => ({ ok: true as const }))
    renderLayer([QUESTION], onAnswer)
    await open(['e1'])
    expect(element('pending-answered').textContent).toBe('已作答 0 / 1 题')
    expect(element('question-submit').closest('[data-testid="pending-dialog-foot"]')).not.toBeNull()

    await press('question-option')
    expect(element('pending-answered').textContent).toBe('已作答 1 / 1 题')

    await press('question-submit')
    expect(onAnswer).toHaveBeenCalledWith(QUESTION, {
      kind: 'result',
      value: { answers: [{ id: 'q1', selected: ['A'] }] },
    })
    expect(query('pending-dialog')).toBeNull()
    expect(query('question-card')).toBeNull()
  })

  it('多个 question 交互累加进度并逐个提交', async () => {
    const onAnswer = vi.fn(async () => ({ ok: true as const }))
    renderLayer([QUESTION, SAME_SESSION], onAnswer)
    await open(['e1', 'e3'])
    expect(element('pending-answered').textContent).toBe('已作答 0 / 2 题')
    await act(async () => {
      optionByLabel('A').click()
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    await flush()
    expect(element('pending-answered').textContent).toBe('已作答 1 / 2 题')
    await act(async () => {
      optionByLabel('Y').click()
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    await flush()
    expect(element('pending-answered').textContent).toBe('已作答 2 / 2 题')

    await press('question-submit')
    expect(onAnswer).toHaveBeenCalledTimes(2)
    expect(onAnswer).toHaveBeenCalledWith(QUESTION, {
      kind: 'result',
      value: { answers: [{ id: 'q1', selected: ['A'] }] },
    })
    expect(onAnswer).toHaveBeenCalledWith(SAME_SESSION, {
      kind: 'result',
      value: { answers: [{ id: 'q3', selected: ['Y'] }] },
    })
    expect(query('pending-dialog')).toBeNull()
  })

  it('自定义输入也算已作答，未答满时提交按钮禁用', async () => {
    const onAnswer = vi.fn(async () => ({ ok: true as const }))
    renderLayer([QUESTION], onAnswer)
    await open(['e1'])
    expect((element('question-submit') as HTMLButtonElement).disabled).toBe(true)
    await typeInto(element('question-custom') as HTMLInputElement, '我的补充')
    await flush()
    expect(element('pending-answered').textContent).toBe('已作答 1 / 1 题')
    expect((element('question-submit') as HTMLButtonElement).disabled).toBe(false)
    await press('question-submit')
    expect(onAnswer).toHaveBeenCalledWith(QUESTION, {
      kind: 'result',
      value: { answers: [{ id: 'q1', selected: [], custom: '我的补充' }] },
    })
  })

  it('关闭重开保留草稿；关闭、Escape 与遮罩点击都回 App 关闭', async () => {
    renderLayer([QUESTION])
    await open(['e1'])
    expect(document.activeElement).toBe(element('pending-dialog'))
    await typeInto(element('question-custom') as HTMLInputElement, '我的补充')
    await press('pending-dialog-close')
    expect(query('pending-dialog')).toBeNull()
    await open(['e1'])
    expect((element('question-custom') as HTMLInputElement).value).toBe('我的补充')
    expect(element('pending-answered').textContent).toBe('已作答 1 / 1 题')

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    await flush()
    expect(query('pending-dialog')).toBeNull()

    await open(['e1'])
    await press('pending-dialog-backdrop')
    expect(query('pending-dialog')).toBeNull()
  })

  it('回答失败保留弹窗、草稿与可读错误，可重试', async () => {
    const onAnswer = vi.fn(async () => ({ ok: false as const, message: '回执失败' }))
    renderLayer([QUESTION], onAnswer)
    await open(['e1'])
    await press('question-option')
    await typeInto(element('question-custom') as HTMLInputElement, '补充内容')
    await press('question-submit')
    expect(element('pending-dialog-submit-error').textContent).toContain('回执失败')
    expect(query('pending-dialog')).not.toBeNull()
    expect((element('question-custom') as HTMLInputElement).value).toBe('补充内容')
    await press('question-submit')
    expect(onAnswer).toHaveBeenCalledTimes(2)
  })

  it('交互被取消（撤回）时移除并关闭弹窗', async () => {
    renderLayer([QUESTION])
    await open(['e1'])
    expect(query('pending-dialog')).not.toBeNull()
    act(() => { updateItems([]) })
    await flush()
    expect(query('pending-dialog')).toBeNull()
  })

  it('只有审批时没有进度与提交栏，审批卡照常就地回执', async () => {
    const onAnswer = vi.fn(async () => ({ ok: true as const }))
    renderLayer([APPROVAL], onAnswer)
    await open(['a1'])
    expect(query('pending-dialog-foot')).toBeNull()
    expect(query('question-submit')).toBeNull()
    await press('approval-allow')
    expect(onAnswer).toHaveBeenCalledWith(APPROVAL, { kind: 'result', value: 'allowed-once' })
    expect(query('pending-dialog')).toBeNull()
  })

  it('审批与问题混排时 footer 只统计题目，审批卡不受提交栏影响', async () => {
    const onAnswer = vi.fn(async () => ({ ok: true as const }))
    renderLayer([APPROVAL, QUESTION], onAnswer)
    await open(['a1', 'e1'])
    expect(element('pending-answered').textContent).toBe('已作答 0 / 1 题')
    expect(query('approval-card')).not.toBeNull()
    await press('question-option')
    expect(element('pending-answered').textContent).toBe('已作答 1 / 1 题')
    await press('question-submit')
    expect(onAnswer).toHaveBeenCalledWith(QUESTION, {
      kind: 'result',
      value: { answers: [{ id: 'q1', selected: ['A'] }] },
    })
    expect(onAnswer).not.toHaveBeenCalledWith(APPROVAL, expect.anything())
  })
})

describe('样式红线', () => {
  it('弹窗用不透明的实底表面，遮罩承担压暗与滤镜，历史区样式已删', () => {
    const styles = readFileSync(resolve(import.meta.dirname, '../src/styles.css'), 'utf8')
    const index = readFileSync(resolve(import.meta.dirname, '../src/index.css'), 'utf8')
    expect(styles).not.toContain('.pending-layer')
    expect(styles).not.toContain('.shell:has(.pending-layer) .op-layer')
    expect(styles).not.toContain('.pending-dialog-history')
    expect(styles).not.toContain('.history-row')
    expect(styles).toContain('position: fixed;\n  inset: 0;\n  z-index: 60;')
    expect(styles).toContain('width: min(920px, calc(100vw - 48px));')
    expect(styles).toContain('max-height: calc(100vh - 80px);')
    expect(styles).toContain('background: var(--surface);')
    expect(styles).not.toContain('background: var(--glass-surface-elevated);\n  backdrop-filter')
    expect(styles).toContain('background: rgba(15, 23, 42, 0.44);')
    expect(styles).toContain('backdrop-filter: blur(4px);')
    expect(styles).toContain('background: rgba(0, 0, 0, 0.64);')
    expect(styles).toContain('.pending-dialog-answers .pending-card {')
    expect(styles).toContain('grid-template-columns: repeat(2, minmax(0, 1fr));')
    expect(index).toContain('.window-gutter,\n  .titlebar-pad,\n  .gate-drag {')
    expect(index).toContain('backdrop-filter: none;')
  })
})
