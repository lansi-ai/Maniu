// @vitest-environment jsdom
/** Titlebar 活动会话中心：空闲/运行/失败三种形态、直达会话、唤起工作室与跳执行历史。 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { translate, type Translate } from '../src/locale.ts'
import { ActiveSessionsPopover, type ActiveSessionsPopoverProps } from '../src/shell/active-sessions-popover.tsx'
import type { SessionSummary } from '../src/store.ts'
import type { TaskRunRecord } from '../src/shell/task-runs.ts'

const t: Translate = (key, params) => translate('zh', key, params)

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true })
  Object.defineProperty(globalThis, 'CSS', {
    configurable: true,
    value: { escape: (value: string) => value.replace(/[^\w-]/g, '\\$&') },
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
})

async function flush(): Promise<void> {
  for (let index = 0; index < 5; index += 1) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  }
}

function session(sessionId: string, running: boolean, title?: string): SessionSummary {
  return {
    sessionId,
    updatedAt: Date.now(),
    running,
    blank: false,
    ...(title === undefined ? {} : { title }),
  }
}

function failedRun(runId: string): TaskRunRecord {
  return {
    runId,
    runSeq: 1,
    displayId: 'RUN-001',
    kind: 'task-dev',
    title: '任务开发 · T-12 导出报表',
    agentPreset: 'maniu-workbench',
    taskKey: 'T-12',
    createdAt: Date.now() - 10_000,
    startedAt: Date.now() - 10_000,
    endedAt: Date.now() - 1_000,
    diagnostic: '502 上游模型暂时不可用',
    steps: [{
      stepId: 'step-1',
      role: 'subtask',
      stageLabel: '开发',
      label: '导出报表',
      status: 'failed',
      errorSummary: '502 上游模型暂时不可用',
    }],
  }
}

/** 在弹层（Portals 到 body）里按 testid 取节点。 */
function inBody(testId: string): HTMLElement | null {
  return document.body.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
}

function trigger(): HTMLElement {
  const node = container.querySelector<HTMLElement>('[data-testid="titlebar-active-sessions"]')
  expect(node).not.toBeNull()
  return node as HTMLElement
}

async function openPopover(): Promise<void> {
  await act(async () => { trigger().click() })
  await flush()
  expect(inBody('titlebar-active-sessions-popover')).not.toBeNull()
}

async function render(props: Partial<ActiveSessionsPopoverProps> = {}): Promise<void> {
  await act(async () => {
    root.render(
      <ActiveSessionsPopover
        t={t}
        studio={props.studio ?? null}
        sessions={props.sessions ?? []}
        runs={props.runs ?? []}
        titles={props.titles}
        finishedSessionIds={props.finishedSessionIds}
        distillJob={props.distillJob}
        onOpenDistillTask={props.onOpenDistillTask ?? vi.fn()}
        onMarkDistillRead={props.onMarkDistillRead ?? vi.fn()}
        onSelectSession={props.onSelectSession ?? vi.fn()}
        onOpenHistory={props.onOpenHistory ?? vi.fn()}
        onRestoreStudio={props.onRestoreStudio ?? vi.fn()}
        onCloseStudio={props.onCloseStudio ?? vi.fn()}
      />,
    )
  })
  await flush()
}

describe('Titlebar 活动会话中心', () => {
  it('全部空闲时只留安静图标，不显示进行中或待查看', async () => {
    await render()
    expect(trigger().getAttribute('data-state')).toBe('idle')
    expect(trigger().textContent).not.toContain('进行中')
    expect(trigger().textContent).not.toContain('待查看')
    expect(trigger().querySelector('.titlebar-sessions-count')).toBeNull()
  })

  it('工作室窗口与运行会话合并计数，点击条目分别唤起窗口与切回对话', async () => {
    const onRestoreStudio = vi.fn()
    const onCloseStudio = vi.fn()
    const onSelectSession = vi.fn()
    const onOpenHistory = vi.fn()
    await render({
      studio: { open: true, minimized: false, requirementId: 'REQ-01' },
      sessions: [session('s1', true, '需求分析 · 订单分润'), session('s2', false, '旧对话')],
      titles: { s1: '需求分析 · 订单分润' },
      onRestoreStudio,
      onCloseStudio,
      onSelectSession,
      onOpenHistory,
    })

    expect(trigger().getAttribute('data-state')).toBe('running')
    expect(trigger().textContent).toContain('进行中')
    expect(trigger().textContent).toContain('2')

    await openPopover()
    expect(inBody('titlebar-active-studio')?.textContent).toContain('原型工作室 · REQ-01')
    expect(inBody('titlebar-active-session')?.textContent).toContain('需求分析 · 订单分润')

    await act(async () => { inBody('titlebar-active-studio')?.click() })
    expect(onRestoreStudio).toHaveBeenCalledTimes(1)

    await act(async () => { inBody('titlebar-active-studio-close')?.click() })
    expect(onCloseStudio).toHaveBeenCalledTimes(1)

    await act(async () => { inBody('titlebar-active-session')?.click() })
    expect(onSelectSession).toHaveBeenCalledWith('s1')

    await act(async () => { inBody('titlebar-sessions-go-history')?.click() })
    expect(onOpenHistory).toHaveBeenCalledWith(null)
  })

  it('没有运行但有失败动态时显示待查看红点，点击直达执行历史', async () => {
    const onOpenHistory = vi.fn()
    await render({ runs: [failedRun('run-1')], onOpenHistory })

    expect(trigger().getAttribute('data-state')).toBe('error')
    expect(trigger().textContent).toContain('待查看')
    expect(trigger().textContent).toContain('1')

    await openPopover()
    const row = inBody('titlebar-recent-activity')
    expect(row?.getAttribute('data-status')).toBe('failed')
    expect(row?.querySelector('.titlebar-sessions-unread')).not.toBeNull()
    expect(row?.textContent).toContain('任务开发 · T-12 导出报表')

    await act(async () => { row?.click() })
    expect(onOpenHistory).toHaveBeenCalledWith('run-1')
  })

  it('清除已读提醒后回到安静态，新失败重新出现红点', async () => {
    await render({ runs: [failedRun('run-1')] })
    expect(trigger().getAttribute('data-state')).toBe('error')

    await openPopover()
    await act(async () => { inBody('titlebar-sessions-mark-read')?.click() })
    await flush()
    expect(trigger().getAttribute('data-state')).toBe('idle')
    expect(inBody('titlebar-recent-activity')?.querySelector('.titlebar-sessions-unread')).toBeNull()
  })

  it('沉淀任务接管同会话行，失败未读进最近动态并能弹回任务卡', async () => {
    const onOpenDistillTask = vi.fn()
    const onMarkDistillRead = vi.fn()
    const job = {
      active: true,
      sourceLabel: '直销系统-V1.0.20',
      sessionId: 's-distill',
      running: true,
      failed: false,
      doneCount: 2,
      total: 4,
      detail: '正在同会话生成页面模板…',
      unreadFailure: false,
    }
    await render({
      sessions: [session('s-distill', true, '工具任务 · 沉淀 · 直销系统-V1.0.20')],
      distillJob: job,
      onOpenDistillTask,
      onMarkDistillRead,
    })
    expect(trigger().getAttribute('data-state')).toBe('running')
    await openPopover()
    const row = inBody('titlebar-active-distill')
    expect(row?.textContent).toContain('沉淀 · 直销系统-V1.0.20')
    expect(row?.textContent).toContain('2/4')
    expect(document.body.querySelector('[data-testid="titlebar-active-session"]')).toBeNull()
    await act(async () => { row?.click() })
    expect(onOpenDistillTask).toHaveBeenCalledTimes(1)

    await render({
      distillJob: { ...job, running: false, failed: true, unreadFailure: true, detail: '上游响应超时' },
      onOpenDistillTask,
      onMarkDistillRead,
    })
    expect(trigger().getAttribute('data-state')).toBe('error')
    if (inBody('titlebar-active-sessions-popover') === null) await openPopover()
    const recent = inBody('titlebar-recent-activity')
    expect(recent?.textContent).toContain('沉淀 · 直销系统-V1.0.20')
    expect(recent?.querySelector('.titlebar-sessions-unread')).not.toBeNull()
    await act(async () => { recent?.click() })
    expect(onOpenDistillTask).toHaveBeenCalledTimes(2)
    expect(onMarkDistillRead).toHaveBeenCalledTimes(1)
  })

  it('刚结束的会话进入最近动态并能切回该对话', async () => {
    const onSelectSession = vi.fn()
    await render({
      sessions: [session('s9', false, '会员积分规则')],
      finishedSessionIds: ['s9'],
      onSelectSession,
    })

    await openPopover()
    const row = inBody('titlebar-recent-activity')
    expect(row?.getAttribute('data-status')).toBe('done')
    expect(row?.textContent).toContain('会员积分规则')
    await act(async () => { row?.click() })
    expect(onSelectSession).toHaveBeenCalledWith('s9')
  })
})
