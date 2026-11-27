// @vitest-environment jsdom
import { act, type JSX } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TaskDetail } from '../src/pages/task-detail.tsx'
import { emptyProjection } from '../src/spec/load.ts'
import type { TaskRow } from '../src/spec/rows.ts'
import { translate, type Translate } from '../src/locale.ts'
import type { ProjectScope } from '../src/workspace/use-workspaces.ts'

const t: Translate = (key, vars) => translate('zh', key, vars)

let host: HTMLDivElement | null = null
let root: Root | null = null

function makeProject(): ProjectScope {
  return {
    workspaceId: 'ws-1',
    id: 'p-1',
    title: 'Demo',
    path: 'E:/repo/demo',
    scopeSessionId: 's-scope',
  }
}

function makeTask(overrides: Partial<TaskRow> = {}): TaskRow {
  return {
    id: 'T-08',
    title: '订单导出',
    description: '实现订单 CSV 导出',
    attachments: [],
    state: 'contracted',
    grade: 'B',
    rules: [],
    evidence: [],
    dependsOn: [],
    paths: ['src/**'],
    irreversible: [],
    ...overrides,
  }
}

function byTestId(id: string): HTMLElement | null {
  return document.body.querySelector(`[data-testid="${id}"]`)
}

async function mount(element: JSX.Element): Promise<void> {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root?.render(element)
  })
}

async function click(el: HTMLElement | null): Promise<void> {
  if (el === null) throw new Error('element not found')
  await act(async () => {
    el.click()
  })
}

describe('TaskDetail 隔离分支提示与合并主分支 / 冲突双轨处理', () => {
  const callMock = vi.fn()

  beforeEach(() => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
    callMock.mockReset()
    callMock.mockResolvedValue({ ok: false, error: { code: 'ENOENT', message: 'not found' } })
    Object.defineProperty(window, 'lcoder', {
      configurable: true,
      value: { call: callMock },
    })
  })

  afterEach(async () => {
    await act(async () => {
      root?.unmount()
    })
    root = null
    host?.remove()
    host = null
  })

  it('B 级任务点「开始开发」时确认弹窗用人话告知独立分支（不露 worktree 黑话）', async () => {
    await mount(
      <TaskDetail
        task={makeTask({ grade: 'B', state: 'contracted' })}
        projection={emptyProjection}
        project={makeProject()}
        sessions={[]}
        onClose={() => {}}
        onOpenDoc={() => {}}
        onReload={() => {}}
        t={t}
      />,
    )

    await click(byTestId('task-start'))
    const hint = byTestId('task-flow-confirm-hint')?.textContent ?? ''
    expect(hint).toContain('独立工作空间')
    expect(hint.toLowerCase()).not.toContain('worktree')
    expect(hint.toLowerCase()).not.toContain('branch')
  })

  it('closed 且有未合并分支时显示「合并到主分支」，冲突时提供手动处理与让 Git 专家介入处理', async () => {
    callMock.mockResolvedValueOnce({
      ok: true,
      value: {
        result: {
          kind: 'error',
          text: 'T-08 合并分支 task/T-08 遇到冲突或错误，已保留现场未重置。\n冲突文件：\n- src/order.ts',
        },
      },
    })
    const onStartSession = vi.fn().mockResolvedValue({ ok: true, message: 'started', sessionId: 's-git' })

    await mount(
      <TaskDetail
        task={makeTask({
          state: 'closed',
          worktreePath: 'E:/repo/demo/.worktrees/T-08',
          worktree: { branch: 'task/T-08', path: 'E:/repo/demo/.worktrees/T-08' },
        })}
        projection={emptyProjection}
        project={makeProject()}
        sessions={[]}
        onClose={() => {}}
        onOpenDoc={() => {}}
        onReload={() => {}}
        onStartSession={onStartSession}
        t={t}
      />,
    )

    await click(byTestId('task-merge'))
    await click(byTestId('task-flow-confirm-go'))

    expect(callMock).toHaveBeenCalledWith('commands', 'execute', {
      agentId: 's-scope',
      line: '/task_merge T-08',
      submittedAttachments: [],
    })

    expect(byTestId('task-merge-conflict')).toBeTruthy()
    expect(byTestId('task-merge-conflict-text')?.textContent).toContain('src/order.ts')

    await click(byTestId('task-merge-manual'))
    expect(byTestId('task-merge-manual-guide')).toBeTruthy()

    await click(byTestId('task-merge-git-expert'))
    expect(onStartSession).toHaveBeenCalledWith(
      expect.stringContaining('src/order.ts'),
      'maniu-git',
      'T-08',
      'T-08 解决合并冲突',
    )
  })
})
