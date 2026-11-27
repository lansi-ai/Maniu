// @vitest-environment jsdom
import { act, type JSX } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ProjectRunnerPanel, buildConfigureLaunchPrompt, useProjectRunner } from '../src/components/project-runner.tsx'
import { DashboardPage } from '../src/pages/dashboard.tsx'
import { emptyProjection } from '../src/spec/load.ts'
import type { ProjectRunnerSnapshot } from '../src/contract.ts'
import type { SessionSummary } from '../src/store.ts'
import { translate, type Translate } from '../src/locale.ts'

const t: Translate = (key, vars) => translate('zh', key, vars)

let host: HTMLDivElement | null = null
let root: Root | null = null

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

function RunnerHarness(props: {
  readonly workspacePath: string
  readonly envCommands?: readonly { readonly id: string; readonly cmd: string }[]
  readonly sessions?: readonly SessionSummary[]
  readonly onReload?: () => void
  readonly onStartSession?: (
    prompt: string,
    preset?: string,
    taskId?: string,
    label?: string,
  ) => Promise<{ ok: boolean; message: string; sessionId?: string }>
  readonly onContinueSession?: (
    sessionId: string,
    prompt: string,
    openChat?: boolean,
  ) => Promise<{ ok: boolean; message: string; sessionId?: string }>
  readonly onOpenSession?: (sessionId: string) => void
}) {
  const runner = useProjectRunner(props.workspacePath)
  return (
    <ProjectRunnerPanel
      t={t}
      workspacePath={props.workspacePath}
      envCommands={props.envCommands}
      runner={runner}
      sessions={props.sessions}
      onReload={props.onReload}
      onStartSession={props.onStartSession}
      onContinueSession={props.onContinueSession}
      onOpenSession={props.onOpenSession}
    />
  )
}

describe('ProjectRunnerPanel 与 Dashboard 快速启动入口', () => {
  let stateListener: ((snapshot: ProjectRunnerSnapshot) => void) | undefined
  const runnerStart = vi.fn()
  const runnerStop = vi.fn()
  const runnerStatus = vi.fn()
  const openExternalUrl = vi.fn()

  beforeEach(() => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
    stateListener = undefined
    runnerStart.mockReset()
    runnerStop.mockReset()
    runnerStatus.mockReset()
    openExternalUrl.mockReset()
    runnerStatus.mockResolvedValue({
      workspacePath: 'E:/repo/app',
      status: 'idle',
      logs: [],
      updatedAt: 1,
    })
    runnerStart.mockResolvedValue({
      workspacePath: 'E:/repo/app',
      status: 'running',
      commandId: 'dev',
      command: 'pnpm dev',
      previewUrl: 'http://localhost:5173',
      logs: ['VITE ready at http://localhost:5173'],
      updatedAt: 2,
    })
    runnerStop.mockResolvedValue({
      workspacePath: 'E:/repo/app',
      status: 'stopped',
      logs: ['VITE ready at http://localhost:5173'],
      updatedAt: 3,
    })
    openExternalUrl.mockResolvedValue(undefined)
    Object.defineProperty(window, 'lcoder', {
      configurable: true,
      value: {
        call: vi.fn().mockResolvedValue({ ok: true, value: { staged: null, committedHtml: null } }),
        projectRunnerStart: runnerStart,
        projectRunnerStop: runnerStop,
        projectRunnerStatus: runnerStatus,
        onProjectRunnerState: (listener: (snapshot: ProjectRunnerSnapshot) => void) => {
          stateListener = listener
          return () => { stateListener = undefined }
        },
        openExternalUrl,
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

  it('未配置启动命令时提示并触发 AI 识别配置会话，且提示词要求 env_command_upsert 与简体中文', async () => {
    const onStartSession = vi.fn().mockResolvedValue({ ok: true, message: 'started', sessionId: 's-cfg' })
    const prompt = buildConfigureLaunchPrompt('E:/repo/app')
    expect(prompt).toContain('env_command_upsert')
    expect(prompt).toContain('简体中文')

    await mount(<RunnerHarness workspacePath="E:/repo/app" envCommands={[]} onStartSession={onStartSession} />)

    expect(byTestId('runner-unconfigured')).toBeTruthy()
    await click(byTestId('runner-ai-configure'))

    expect(onStartSession).toHaveBeenCalledWith(expect.stringContaining('.spec/env.yaml'), 'maniu-ops', undefined, '配置项目启动方式')
    expect(byTestId('runner-ai-notice')).toBeTruthy()
  })

  it('运维会话运行中禁用「让 AI 配置启动」按钮，结束后自动触发 onReload 并切换到可启动状态', async () => {
    const onStartSession = vi.fn().mockResolvedValue({ ok: true, message: 'started', sessionId: 's-cfg-1' })
    const onReload = vi.fn()
    const runningSession: SessionSummary = {
      sessionId: 's-cfg-1',
      title: 'ops',
      cwd: 'E:/repo/app',
      agentPreset: 'maniu-ops',
      running: true,
      createdAt: 1,
      updatedAt: 1,
    }
    await mount(
      <RunnerHarness
        workspacePath="E:/repo/app"
        envCommands={[]}
        sessions={[runningSession]}
        onReload={onReload}
        onStartSession={onStartSession}
      />,
    )

    const btnWhileRunning = byTestId('runner-ai-configure') as HTMLButtonElement | null
    expect(btnWhileRunning?.disabled).toBe(true)
    expect(btnWhileRunning?.textContent).toContain('运维配置中')

    await click(byTestId('runner-ai-configure'))
    expect(onStartSession).not.toHaveBeenCalled()

    await act(async () => {
      root?.render(
        <RunnerHarness
          workspacePath="E:/repo/app"
          envCommands={[]}
          sessions={[]}
          onReload={onReload}
          onStartSession={onStartSession}
        />,
      )
    })
    await click(byTestId('runner-ai-configure'))
    expect(onStartSession).toHaveBeenCalledTimes(1)

    await act(async () => {
      root?.render(
        <RunnerHarness
          workspacePath="E:/repo/app"
          envCommands={[]}
          sessions={[runningSession]}
          onReload={onReload}
          onStartSession={onStartSession}
        />,
      )
    })
    expect((byTestId('runner-ai-configure') as HTMLButtonElement | null)?.disabled).toBe(true)

    await act(async () => {
      root?.render(
        <RunnerHarness
          workspacePath="E:/repo/app"
          envCommands={[]}
          sessions={[{ ...runningSession, running: false }]}
          onReload={onReload}
          onStartSession={onStartSession}
        />,
      )
    })
    expect(onReload).toHaveBeenCalledTimes(1)

    await act(async () => {
      root?.render(
        <RunnerHarness
          workspacePath="E:/repo/app"
          envCommands={[{ id: 'dev', cmd: 'pnpm dev' }]}
          sessions={[{ ...runningSession, running: false }]}
          onReload={onReload}
          onStartSession={onStartSession}
        />,
      )
    })
    expect(byTestId('runner-start')).toBeTruthy()
  })

  it('启动后展示预览地址与日志，异常退出时优先拉起原运维会话或打开交互式排查会话', async () => {
    const onStartSession = vi.fn().mockResolvedValue({ ok: true, message: 'started', sessionId: 's-fix' })
    const onContinueSession = vi.fn().mockResolvedValue({ ok: true, message: 'continued', sessionId: 's-ops-prev' })
    const onOpenSession = vi.fn()
    const priorOps: SessionSummary = {
      sessionId: 's-ops-prev',
      title: 'ops',
      cwd: 'E:/repo/app',
      agentPreset: 'maniu-ops',
      running: false,
      createdAt: 1,
      updatedAt: 2,
    }
    await mount(
      <RunnerHarness
        workspacePath="E:/repo/app"
        envCommands={[{ id: 'dev', cmd: 'pnpm dev' }]}
        sessions={[priorOps]}
        onStartSession={onStartSession}
        onContinueSession={onContinueSession}
        onOpenSession={onOpenSession}
      />,
    )

    await click(byTestId('runner-start'))
    expect(byTestId('runner-open-preview')?.textContent).toContain('http://localhost:5173')
    await click(byTestId('runner-open-preview'))
    expect(openExternalUrl).toHaveBeenCalledWith('http://localhost:5173')

    await act(async () => {
      stateListener?.({
        workspacePath: 'E:/repo/app',
        status: 'error',
        commandId: 'dev',
        command: 'pnpm dev',
        exitCode: 1,
        error: '进程已退出（退出码 1）',
        logs: ['Error: EADDRINUSE 5173'],
        updatedAt: 4,
      })
    })

    await click(byTestId('runner-ai-fix'))
    expect(onContinueSession).toHaveBeenCalledWith(
      's-ops-prev',
      expect.stringContaining('EADDRINUSE 5173'),
      false,
      '排查修复启动报错',
    )
    expect(onStartSession).not.toHaveBeenCalled()

    await act(async () => {
      root?.render(
        <RunnerHarness
          workspacePath="E:/repo/app"
          envCommands={[{ id: 'dev', cmd: 'pnpm dev' }]}
          sessions={[{ ...priorOps, running: false }]}
          onStartSession={onStartSession}
          onContinueSession={onContinueSession}
          onOpenSession={onOpenSession}
        />,
      )
    })
    expect(byTestId('runner-ai-notice')?.textContent).toContain('运维已完成排查与修复')

    await act(async () => {
      root?.render(
        <RunnerHarness
          workspacePath="E:/repo/app"
          envCommands={[{ id: 'dev', cmd: 'pnpm dev' }]}
          sessions={[]}
          onStartSession={onStartSession}
          onOpenSession={onOpenSession}
        />,
      )
    })
    await click(byTestId('runner-ai-fix'))
    expect(onStartSession).toHaveBeenCalledWith(expect.stringContaining('EADDRINUSE 5173'), 'maniu-ops', undefined, '排查修复启动报错')
    expect(onOpenSession).not.toHaveBeenCalled()
  })

  it('Dashboard 顶部「运行项目」按钮在运行中切换为绿色「运行中 · 打开预览 / 停止」', async () => {
    await mount(
      <DashboardPage
        t={t}
        project={{ workspaceId: 'ws-1', id: 'p-1', title: 'Demo', path: 'E:/repo/app', scopeSessionId: 's-1' }}
        projection={{ ...emptyProjection, envCommands: [{ id: 'dev', cmd: 'pnpm dev' }] }}
        loading={false}
        error={null}
        onReload={() => {}}
        requirementIds={[]}
        onSwitchProject={() => {}}
        onOpenRequirements={() => {}}
        onOpenTasks={() => {}}
        onOpenPrototype={() => {}}
        onOpenChat={() => {}}
        onStartIntake={() => {}}
        onOpenRequirement={() => {}}
        call={vi.fn().mockResolvedValue({ ok: true, value: { staged: null, committedHtml: null } })}
      />,
    )

    await click(byTestId('dashboard-run-project'))
    expect(byTestId('dashboard-run-preview')).toBeTruthy()
    expect(byTestId('dashboard-run-stop')).toBeTruthy()

    await click(byTestId('dashboard-run-stop'))
    expect(runnerStop).toHaveBeenCalledWith('E:/repo/app')
  })
})
