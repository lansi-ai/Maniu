// @vitest-environment jsdom
import { act, type JSX } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { extractAcceptanceChecklist, TaskDetail } from '../src/pages/task-detail.tsx'
import { emptyProjection } from '../src/spec/load.ts'
import type { ContractRow, TaskRow } from '../src/spec/rows.ts'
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
    id: 'T-10',
    title: '个人中心页',
    description: '实现个人中心展示。\n\n## 验收标准\n- 支持修改昵称\n- 支持退出登录\n',
    attachments: [],
    state: 'verifying',
    grade: 'B',
    rules: ['R-01'],
    evidence: ['test'],
    dependsOn: [],
    paths: ['src/**'],
    irreversible: [],
    ...overrides,
  }
}

function makeContract(): ContractRow {
  return {
    id: 'T-10',
    change: ['src/profile.tsx'],
    notChange: [],
    acceptance: ['支持修改昵称', '刷新后保留当前登录态'],
    failIf: ['白屏'],
    signedBy: 'human',
    signedAt: '2026-11-26T00:00:00Z',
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

describe('TaskDetail 真人验收与验收指南', () => {
  const callMock = vi.fn()
  const runnerStart = vi.fn()
  const runnerStop = vi.fn()
  const runnerStatus = vi.fn()
  const onProjectRunnerState = vi.fn()

  beforeEach(() => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
    callMock.mockReset()
    callMock.mockResolvedValue({ ok: false, error: { code: 'ENOENT', message: 'not found' } })
    runnerStart.mockReset()
    runnerStop.mockReset()
    runnerStatus.mockReset()
    onProjectRunnerState.mockReset()
    runnerStatus.mockResolvedValue({
      workspacePath: 'E:/repo/demo',
      status: 'idle',
      logs: [],
      updatedAt: 1,
    })
    runnerStart.mockResolvedValue({
      workspacePath: 'E:/repo/demo/.worktrees/t10',
      status: 'running',
      commandId: 'dev',
      previewUrl: 'http://localhost:5173',
      logs: ['ready'],
      updatedAt: 2,
    })
    onProjectRunnerState.mockReturnValue(() => {})
    Object.defineProperty(window, 'lcoder', {
      configurable: true,
      value: {
        call: callMock,
        projectRunnerStart: runnerStart,
        projectRunnerStop: runnerStop,
        projectRunnerStatus: runnerStatus,
        onProjectRunnerState,
        openExternalUrl: vi.fn().mockResolvedValue(undefined),
      },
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

  it('extractAcceptanceChecklist 从契约与任务描述提取并去重条款', () => {
    const items = extractAcceptanceChecklist(makeTask(), makeContract())
    expect(items).toEqual(['支持修改昵称', '刷新后保留当前登录态', '支持退出登录'])
  })

  it('verifying 态展示主按钮「验收通过」并支持填备注执行 /task_accept，失败时展示红框原因', async () => {
    callMock.mockResolvedValueOnce({
      ok: true,
      value: { result: { kind: 'error', text: 'T-10 验收收口未通过：\n- [P4] test：缺少证据（下一步：补齐测试）' } },
    })
    const onReload = vi.fn()

    await mount(
      <TaskDetail
        task={makeTask()}
        projection={{
          ...emptyProjection,
          contracts: [makeContract()],
          envCommands: [{ id: 'dev', cmd: 'pnpm dev' }],
        }}
        project={makeProject()}
        sessions={[]}
        onClose={() => {}}
        onOpenDoc={() => {}}
        onReload={onReload}
        t={t}
      />,
    )

    expect(byTestId('task-accept')).toBeTruthy()
    expect((byTestId('task-accept') as HTMLButtonElement).disabled).toBe(true)
    expect(byTestId('task-accept-check-hint')).toBeTruthy()
    expect(byTestId('task-close-start')).toBeTruthy()
    expect(byTestId('task-reopen')).toBeTruthy()
    expect(byTestId('task-verify-guide')).toBeTruthy()

    await click(byTestId('task-verify-toggle-all'))
    expect((byTestId('task-accept') as HTMLButtonElement).disabled).toBe(false)

    await click(byTestId('task-accept'))
    const textarea = byTestId('task-flow-confirm-reason') as HTMLTextAreaElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(textarea, '界面已核对')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await click(byTestId('task-flow-confirm-go'))

    expect(callMock).toHaveBeenCalledWith('commands', 'execute', {
      agentId: 's-scope',
      line: '/task_accept T-10 界面已核对',
      submittedAttachments: [],
    })
    expect(byTestId('task-action-result')?.getAttribute('data-ok')).toBe('false')
    expect(byTestId('task-action-result-text')?.textContent).toContain('[P4]')
    expect(onReload).not.toHaveBeenCalled()
  })

  it('验收指南支持本地勾选且点击「启动项目预览」时优先使用 task.worktreePath', async () => {
    await mount(
      <TaskDetail
        task={makeTask({ worktreePath: 'E:/repo/demo/.worktrees/t10' })}
        projection={{
          ...emptyProjection,
          contracts: [makeContract()],
          envCommands: [{ id: 'dev', cmd: 'pnpm dev' }],
        }}
        project={makeProject()}
        sessions={[]}
        onClose={() => {}}
        onOpenDoc={() => {}}
        onReload={() => {}}
        t={t}
      />,
    )

    const items = document.body.querySelectorAll('[data-testid="task-verify-item"]')
    expect(items.length).toBe(3)
    const checkbox = items[0]?.querySelector('input[type="checkbox"]') as HTMLInputElement | null
    await click(checkbox)
    expect(byTestId('task-verify-progress')?.textContent).toContain('1 / 3')

    await click(byTestId('task-verify-launch'))
    expect(runnerStart).toHaveBeenCalledWith('E:/repo/demo/.worktrees/t10')
  })

  it('implementing 状态展示开发进度卡片，支持一键「让 AI 开始开发」发起 maniu 会话', async () => {
    const onStartSession = vi.fn().mockResolvedValue({ ok: true, message: 'started', sessionId: 's-dev' })
    await mount(
      <TaskDetail
        task={makeTask({ state: 'implementing' })}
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
    expect(byTestId('task-verify-guide')).toBeNull()
    expect(byTestId('task-dev-progress')).toBeTruthy()
    await click(byTestId('task-dev-start'))
    expect(onStartSession).toHaveBeenCalledWith(expect.stringContaining('T-10'), 'maniu', 'T-10', 'T-10 开发实现')
  })
})
