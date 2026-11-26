/**
 * 极简项目快速启动器面板与状态 Hook：
 * 从 `.spec/env.yaml` 读取 `dev` / `start` / `preview` 启动命令，
 * 通过桌面宿主受控 IPC 启停进程树、自动识别本地预览地址并展示实时滚动日志。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { JSX } from 'react'
import { Button } from '@heroui/react'
import { ExternalLink, Play, RotateCw, Square, Sparkles, Wrench } from 'lucide-react'
import type { ProjectRunnerSnapshot } from '../contract.ts'
import type { Translate } from '../locale.ts'
import type { EnvCommandRow } from '../spec/rows.ts'

const LAUNCH_COMMAND_IDS = ['dev', 'start', 'preview'] as const
const DEV_PRESET_ID = 'maniu-dev'

function normalizePath(path: string): string {
  return path.replace(/[\\/]+$/u, '').toLowerCase()
}

/**
 * 按 `dev > start > preview` 优先级挑出可用的快速启动命令。
 * @param commands - `.spec/env.yaml` 中的命令列表。
 * @returns 命中的命令；未登记时返回 undefined。
 */
export function findLaunchCommand(commands?: readonly EnvCommandRow[]): EnvCommandRow | undefined {
  if (commands === undefined || commands.length === 0) return undefined
  for (const id of LAUNCH_COMMAND_IDS) {
    const found = commands.find(item => item.id === id && item.cmd.trim() !== '')
    if (found !== undefined) return found
  }
  return undefined
}

/**
 * 拼装「让 AI 识别项目结构并把启动命令写入 `.spec/env.yaml`」的提示词。
 * @param workspacePath - 目标项目目录或 worktree 路径。
 * @returns 后台开发会话提示词。
 */
export function buildConfigureLaunchPrompt(workspacePath: string): string {
  return [
    `请检查项目目录（${workspacePath}）的结构与脚本配置（如 package.json、pyproject.toml、Makefile 等），确认本项目本地启动/预览命令，并将其写入 \`.spec/env.yaml\` 的 \`commands\` 列表中。`,
    '要求：',
    '1. 至少登记一条 `id` 为 `dev`、`start` 或 `preview` 的命令（包含 `id`、`name`、`cmd`，以及可选 `cwd`）。',
    '2. 保留 `.spec/env.yaml` 中已有的 `repo` 与其他既有配置，不要破坏原格式。',
    '3. 完成后简要汇报写入的命令与预览端口说明。',
  ].join('\n')
}

/**
 * 拼装「把启动报错日志带给 AI 协助排查修复」的提示词。
 * @param command - 失败的命令文本。
 * @param logs - 末尾进程输出日志。
 * @returns 后台开发会话提示词。
 */
export function buildFixLaunchErrorPrompt(command: string | undefined, logs: readonly string[]): string {
  const tail = logs.slice(-40).join('\n')
  return [
    `项目快速启动失败，请排查并修复以下启动报错${command === undefined ? '' : `（执行命令：\`${command}\`）`}。`,
    '',
    '【最近日志】',
    '```text',
    tail === '' ? '（无输出日志）' : tail,
    '```',
  ].join('\n')
}

export interface ProjectRunnerState {
  readonly snapshot: ProjectRunnerSnapshot | null
  readonly busy: boolean
  readonly start: () => Promise<void>
  readonly stop: () => Promise<void>
  readonly openPreview: () => Promise<void>
}

/**
 * 订阅并控制指定工作目录的桌面运行器进程。
 * @param workspacePath - 目标项目目录；为空时不订阅。
 * @returns 当前快照与 start/stop/openPreview 动作。
 */
export function useProjectRunner(workspacePath: string | null): ProjectRunnerState {
  const [snapshot, setSnapshot] = useState<ProjectRunnerSnapshot | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (workspacePath === null || workspacePath === '') {
      setSnapshot(null)
      return
    }
    const api = typeof window !== 'undefined' ? window.lcoder : undefined
    if (api?.projectRunnerStatus === undefined || api.onProjectRunnerState === undefined) {
      setSnapshot(null)
      return
    }
    let active = true
    const targetKey = normalizePath(workspacePath)
    void api.projectRunnerStatus(workspacePath).then((initial) => {
      if (active) setSnapshot(initial)
    }).catch(() => {
      // 无状态读取接口或宿主未就绪时忽略。
    })
    const unsubscribe = api.onProjectRunnerState((next) => {
      if (active && normalizePath(next.workspacePath) === targetKey) {
        setSnapshot(next)
      }
    })
    return () => {
      active = false
      unsubscribe()
    }
  }, [workspacePath])

  const start = useCallback(async () => {
    if (workspacePath === null || workspacePath === '') return
    const api = typeof window !== 'undefined' ? window.lcoder : undefined
    if (api?.projectRunnerStart === undefined) return
    setBusy(true)
    try {
      const next = await api.projectRunnerStart(workspacePath)
      setSnapshot(next)
    } finally {
      setBusy(false)
    }
  }, [workspacePath])

  const stop = useCallback(async () => {
    if (workspacePath === null || workspacePath === '') return
    const api = typeof window !== 'undefined' ? window.lcoder : undefined
    if (api?.projectRunnerStop === undefined) return
    setBusy(true)
    try {
      const next = await api.projectRunnerStop(workspacePath)
      setSnapshot(next)
    } finally {
      setBusy(false)
    }
  }, [workspacePath])

  const openPreview = useCallback(async () => {
    const url = snapshot?.previewUrl
    if (url === undefined || url === '') return
    const api = typeof window !== 'undefined' ? window.lcoder : undefined
    if (api?.openExternalUrl === undefined) return
    await api.openExternalUrl(url)
  }, [snapshot?.previewUrl])

  return { snapshot, busy, start, stop, openPreview }
}

/** 极简运行器面板属性。 */
export interface ProjectRunnerPanelProps {
  readonly t: Translate
  readonly workspacePath: string
  readonly envCommands?: readonly EnvCommandRow[] | undefined
  readonly runner: ProjectRunnerState
  readonly onStartSession?: ((
    prompt: string,
    agentPreset?: string,
  ) => Promise<{ readonly ok: boolean; readonly message: string; readonly sessionId?: string }>) | undefined
  readonly onOpenSession?: ((sessionId: string) => void) | undefined
  readonly onClose?: (() => void) | undefined
  readonly testId?: string | undefined
}

/**
 * 极简运行器面板：状态点 + 实时日志 + 预览链接 + 启停/AI 兜底动作。
 * @param props - 面板属性。
 * @returns 运行器面板 JSX。
 */
export function ProjectRunnerPanel(props: ProjectRunnerPanelProps): JSX.Element {
  const { t, workspacePath, runner } = props
  const launchCommand = findLaunchCommand(props.envCommands)
  const snapshot = runner.snapshot
  const status = snapshot?.status ?? 'idle'
  const logs = snapshot?.logs ?? []
  const logsRef = useRef<HTMLPreElement | null>(null)
  const [aiBusy, setAiBusy] = useState<'configure' | 'fix' | null>(null)
  const [aiNotice, setAiNotice] = useState<{ readonly text: string; readonly sessionId?: string } | null>(null)

  useEffect(() => {
    const el = logsRef.current
    if (el !== null) el.scrollTop = el.scrollHeight
  }, [logs.length])

  const triggerAi = async (kind: 'configure' | 'fix'): Promise<void> => {
    if (props.onStartSession === undefined || aiBusy !== null) return
    setAiBusy(kind)
    setAiNotice(null)
    try {
      const prompt = kind === 'configure'
        ? buildConfigureLaunchPrompt(workspacePath)
        : buildFixLaunchErrorPrompt(snapshot?.command ?? launchCommand?.cmd, logs)
      const started = await props.onStartSession(prompt, DEV_PRESET_ID)
      if (!started.ok) {
        setAiNotice({ text: started.message })
        return
      }
      setAiNotice({
        text: kind === 'configure' ? t('runner.aiConfigureStarted') : t('runner.aiFixStarted'),
        ...(started.sessionId === undefined ? {} : { sessionId: started.sessionId }),
      })
    } finally {
      setAiBusy(null)
    }
  }

  const isActive = status === 'starting' || status === 'running'
  const isErrorExit = status === 'error' || (snapshot?.exitCode !== undefined && snapshot.exitCode !== null && snapshot.exitCode !== 0)
  const statusLabel = status === 'running'
    ? t('runner.status.running')
    : status === 'starting'
      ? t('runner.status.starting')
      : status === 'error'
        ? t('runner.status.error')
        : status === 'stopped'
          ? t('runner.status.stopped')
          : t('runner.status.idle')

  return (
    <section className="runner-panel" data-testid={props.testId ?? 'project-runner-panel'}>
      <header className="runner-header">
        <div className="runner-status-wrap">
          <span className={`runner-dot is-${status}`} aria-hidden="true" />
          <span className="runner-status-text" data-testid="runner-status-text">{statusLabel}</span>
          {(snapshot?.commandLabel ?? launchCommand?.name ?? launchCommand?.id) !== undefined && (
            <span className="runner-cmd-badge mono">
              {snapshot?.commandLabel ?? launchCommand?.name ?? launchCommand?.id}
            </span>
          )}
        </div>
        <div className="runner-actions">
          {snapshot?.previewUrl !== undefined && (
            <Button
              size="sm"
              variant="secondary"
              data-testid="runner-open-preview"
              onPress={() => { void runner.openPreview() }}
            >
              <ExternalLink size={13} aria-hidden="true" />
              <span>{snapshot.previewUrl}</span>
            </Button>
          )}
          {launchCommand !== undefined && (
            isActive
              ? (
                <>
                  <Button
                    size="sm"
                    variant="secondary"
                    data-testid="runner-restart"
                    isDisabled={runner.busy}
                    onPress={() => { void runner.start() }}
                  >
                    <RotateCw size={13} aria-hidden="true" />
                    <span>{t('runner.restart')}</span>
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    data-testid="runner-stop"
                    isDisabled={runner.busy}
                    onPress={() => { void runner.stop() }}
                  >
                    <Square size={13} aria-hidden="true" />
                    <span>{t('runner.stop')}</span>
                  </Button>
                </>
              )
              : (
                <Button
                  size="sm"
                  variant="primary"
                  data-testid="runner-start"
                  isDisabled={runner.busy}
                  onPress={() => { void runner.start() }}
                >
                  <Play size={13} aria-hidden="true" />
                  <span>{t('runner.start')}</span>
                </Button>
              )
          )}
          {props.onClose !== undefined && (
            <Button size="sm" variant="ghost" data-testid="runner-collapse" onPress={props.onClose}>
              {t('runner.collapse')}
            </Button>
          )}
        </div>
      </header>

      {launchCommand === undefined
        ? (
          <div className="runner-empty" data-testid="runner-unconfigured">
            <p className="runner-empty-text">{t('runner.unconfigured')}</p>
            {props.onStartSession !== undefined && (
              <Button
                size="sm"
                variant="secondary"
                data-testid="runner-ai-configure"
                isDisabled={aiBusy !== null}
                onPress={() => { void triggerAi('configure') }}
              >
                <Sparkles size={13} aria-hidden="true" />
                <span>{t('runner.aiConfigure')}</span>
              </Button>
            )}
          </div>
        )
        : (
          <>
            {snapshot?.error !== undefined && (
              <div className="runner-error-bar" data-testid="runner-error-bar">
                <span className="runner-error-text">{snapshot.error}</span>
                {isErrorExit && props.onStartSession !== undefined && (
                  <Button
                    size="sm"
                    variant="secondary"
                    data-testid="runner-ai-fix"
                    isDisabled={aiBusy !== null}
                    onPress={() => { void triggerAi('fix') }}
                  >
                    <Wrench size={13} aria-hidden="true" />
                    <span>{t('runner.aiFix')}</span>
                  </Button>
                )}
              </div>
            )}
            <pre
              ref={logsRef}
              className="runner-logs mono"
              data-testid="runner-logs"
            >
              {logs.length === 0 ? t('runner.logsEmpty') : logs.join('\n')}
            </pre>
          </>
        )}

      {aiNotice !== null && (
        <div className="runner-ai-notice" data-testid="runner-ai-notice">
          <span>{aiNotice.text}</span>
          {aiNotice.sessionId !== undefined && props.onOpenSession !== undefined && (
            <Button
              size="sm"
              variant="ghost"
              data-testid="runner-ai-open-session"
              onPress={() => {
                if (aiNotice.sessionId !== undefined) props.onOpenSession?.(aiNotice.sessionId)
              }}
            >
              {t('task.viewSession')}
            </Button>
          )}
        </div>
      )}
    </section>
  )
}
