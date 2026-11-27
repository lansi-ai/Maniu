/**
 * 极简项目快速启动器面板与状态 Hook：
 * 从 `.spec/env.yaml` 读取 `dev` / `start` / `preview` 启动命令，
 * 通过桌面宿主受控 IPC 启停进程树、自动识别本地预览地址并展示实时滚动日志。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { JSX } from 'react'
import { Button } from '@heroui/react'
import { ExternalLink, Loader2, Play, RotateCw, Square, Sparkles, Wrench } from 'lucide-react'
import type { ProjectRunnerSnapshot } from '../contract.ts'
import type { Translate } from '../locale.ts'
import type { EnvCommandRow } from '../spec/rows.ts'
import type { SessionSummary } from '../store.ts'

const LAUNCH_COMMAND_IDS = ['dev', 'start', 'preview'] as const
const OPS_PRESET_ID = 'maniu-ops'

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
    `请按以下三个阶段为项目（${workspacePath}）识别并配置可靠的本地启动方式：`,
    '1. **调研排查**：用 file_list / file_read 检查项目目录结构与脚本配置（如 package.json、pyproject.toml、Makefile），也可用 `ops_shell` 检查本机可用运行时（如 node/pnpm/python 版本），不要盲目写入本机未安装的命令。',
    '2. **登记配置**：调用 `env_command_upsert` 将可靠的本地启动/预览命令写入 `.spec/env.yaml`（`id` 设为 `dev`、`start` 或 `preview`，保留已有 `repo` 与其他命令）。',
    '3. **验证测试**：写入后请调用 `ops_shell` 带短超时（如 `timeout_seconds: 3`）试跑验证能否正常启动、监听端口或无报错。',
    '4. **简体中文**：全程必须使用简体中文进行思考、说明与回复；若项目确实不包含可运行的服务或预览入口，请用通俗中文如实说明原因与建议，不要编造无效命令。',
  ].join('\n')
}

/**
 * 拼装「把启动报错日志带给 AI 协助排查修复」的提示词。
 * @param command - 失败的命令文本。
 * @param logs - 末尾进程输出日志。
 * @param errorText - 进程退出或启动失败摘要。
 * @returns 后台开发会话提示词。
 */
export function buildFixLaunchErrorPrompt(
  command: string | undefined,
  logs: readonly string[],
  errorText?: string,
): string {
  const tail = logs.slice(-40).join('\n')
  return [
    `项目快速启动失败，请排查并修复以下启动报错${command === undefined ? '' : `（执行命令：\`${command}\`）`}。`,
    ...(errorText !== undefined && errorText !== '' ? [`失败摘要：${errorText}`] : []),
    '请分析报错原因：先用 `ops_shell` 复现或检查命令参数与环境；如果是 `.spec/env.yaml` 中的启动命令不适配当前环境（例如命令不存在、引号/路径或端口问题），请直接调用 `env_command_upsert` 修正后再用 `ops_shell`（`timeout_seconds: 3`）试跑验证。',
    '全程必须使用简体中文进行思考、说明与回复。',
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
    const api = typeof window !== 'undefined'
      ? (window.lcoder as Partial<typeof window.lcoder> | undefined)
      : undefined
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
  readonly sessions?: readonly SessionSummary[] | undefined
  readonly onReload?: (() => void) | undefined
  readonly onStartSession?: ((
    prompt: string,
    agentPreset?: string,
    taskId?: string,
    label?: string,
  ) => Promise<{ readonly ok: boolean; readonly message: string; readonly sessionId?: string }>) | undefined
  readonly onContinueSession?: ((
    sessionId: string,
    prompt: string,
    openChat?: boolean,
    label?: string,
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
  const [activeAi, setActiveAi] = useState<{ readonly kind: 'configure' | 'fix'; readonly sessionId: string } | null>(null)
  const [lastOpsSessionId, setLastOpsSessionId] = useState<string | null>(null)
  const sawRunningRef = useRef(false)
  const [pendingConfigureCheck, setPendingConfigureCheck] = useState<string | null>(null)
  const [aiNotice, setAiNotice] = useState<{ readonly text: string; readonly sessionId?: string } | null>(null)

  const normalizedWorkspace = normalizePath(workspacePath)
  const matchingOpsSessions = props.sessions?.filter(session =>
    session.agentPreset === OPS_PRESET_ID
    && (session.cwd === undefined || normalizePath(session.cwd) === normalizedWorkspace),
  ) ?? []
  const externalOpsSession = activeAi === null
    ? matchingOpsSessions.find(session => session.running)
    : undefined
  const mostRecentOpsSession = matchingOpsSessions[0]
  const trackedSession = activeAi === null
    ? undefined
    : props.sessions?.find(session => session.sessionId === activeAi.sessionId)
  const trackedRunning = activeAi !== null && (trackedSession === undefined || trackedSession.running)
  const configuring = aiBusy === 'configure'
    || (activeAi?.kind === 'configure' && trackedRunning)
    || externalOpsSession !== undefined
  const fixing = aiBusy === 'fix' || (activeAi?.kind === 'fix' && trackedRunning)
  const aiWorking = configuring || fixing

  useEffect(() => {
    const el = logsRef.current
    if (el !== null) el.scrollTop = el.scrollHeight
  }, [logs.length])

  useEffect(() => {
    if (activeAi === null || props.sessions === undefined) return
    const match = props.sessions.find(session => session.sessionId === activeAi.sessionId)
    if (match?.running === true) {
      sawRunningRef.current = true
      return
    }
    if (match !== undefined || sawRunningRef.current) {
      const completedKind = activeAi.kind
      const completedSessionId = activeAi.sessionId
      sawRunningRef.current = false
      setActiveAi(null)
      props.onReload?.()
      if (completedKind === 'configure') {
        setPendingConfigureCheck(completedSessionId)
      } else {
        setAiNotice({ text: t('runner.aiFixDone'), sessionId: completedSessionId })
      }
    }
  }, [activeAi, props.sessions, props.onReload, t])

  useEffect(() => {
    if (pendingConfigureCheck === null) return
    if (launchCommand !== undefined) {
      setAiNotice({ text: t('runner.aiConfigureDone'), sessionId: pendingConfigureCheck })
      setPendingConfigureCheck(null)
      return
    }
    setAiNotice({ text: t('runner.aiConfigureNoCmd'), sessionId: pendingConfigureCheck })
    setPendingConfigureCheck(null)
  }, [launchCommand, pendingConfigureCheck, t])

  const triggerAi = async (kind: 'configure' | 'fix'): Promise<void> => {
    if (aiWorking) return
    if (kind === 'configure' && props.onStartSession === undefined) return
    if (kind === 'fix' && props.onStartSession === undefined && props.onContinueSession === undefined) return
    setAiBusy(kind)
    setAiNotice(null)
    setPendingConfigureCheck(null)
    sawRunningRef.current = false
    try {
      if (kind === 'fix') {
        const prompt = buildFixLaunchErrorPrompt(snapshot?.command ?? launchCommand?.cmd, logs, snapshot?.error)
        const resumeId = lastOpsSessionId ?? mostRecentOpsSession?.sessionId
        if (resumeId !== undefined && props.onContinueSession !== undefined) {
          const resumed = await props.onContinueSession(resumeId, prompt, false, t('runner.opTitle.fix'))
          if (!resumed.ok) {
            setAiNotice({ text: resumed.message })
            return
          }
          setActiveAi({ kind: 'fix', sessionId: resumeId })
          setAiNotice({ text: t('runner.aiFixStarted'), sessionId: resumeId })
          return
        }
        if (props.onStartSession === undefined) return
        const started = await props.onStartSession(prompt, OPS_PRESET_ID, undefined, t('runner.opTitle.fix'))
        if (!started.ok) {
          setAiNotice({ text: started.message })
          return
        }
        if (started.sessionId !== undefined) {
          setLastOpsSessionId(started.sessionId)
          setActiveAi({ kind: 'fix', sessionId: started.sessionId })
        }
        setAiNotice({
          text: t('runner.aiFixStarted'),
          ...(started.sessionId === undefined ? {} : { sessionId: started.sessionId }),
        })
        return
      }

      if (props.onStartSession === undefined) return
      const prompt = buildConfigureLaunchPrompt(workspacePath)
      const started = await props.onStartSession(prompt, OPS_PRESET_ID, undefined, t('runner.opTitle.configure'))
      if (!started.ok) {
        setAiNotice({ text: started.message })
        return
      }
      if (started.sessionId !== undefined) {
        setLastOpsSessionId(started.sessionId)
        setActiveAi({ kind: 'configure', sessionId: started.sessionId })
      }
      setAiNotice({
        text: t('runner.aiConfigureStarted'),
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
                  onPress={() => {
                    setAiNotice(null)
                    void runner.start()
                  }}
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
                isDisabled={aiWorking}
                onPress={() => { void triggerAi('configure') }}
              >
                {configuring
                  ? <Loader2 className="prototype-spin" size={13} aria-hidden="true" />
                  : <Sparkles size={13} aria-hidden="true" />}
                <span>{configuring ? t('runner.aiConfiguring') : t('runner.aiConfigure')}</span>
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
                    isDisabled={aiWorking}
                    onPress={() => { void triggerAi('fix') }}
                  >
                    {fixing
                      ? <Loader2 className="prototype-spin" size={13} aria-hidden="true" />
                      : <Wrench size={13} aria-hidden="true" />}
                    <span>{fixing ? t('runner.aiFixing') : t('runner.aiFix')}</span>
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

      {(aiNotice !== null || externalOpsSession !== undefined) && (
        <div className="runner-ai-notice" data-testid="runner-ai-notice">
          <span>{aiNotice?.text ?? t('runner.aiConfigureStarted')}</span>
          {(aiNotice?.sessionId ?? externalOpsSession?.sessionId) !== undefined && props.onOpenSession !== undefined && (
            <Button
              size="sm"
              variant="ghost"
              data-testid="runner-ai-open-session"
              onPress={() => {
                const targetId = aiNotice?.sessionId ?? externalOpsSession?.sessionId
                if (targetId !== undefined) props.onOpenSession?.(targetId)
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
