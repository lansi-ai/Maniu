/** 对话页：极简无框阅读流；会话列表在左侧唯一侧栏原地展示；编排总览与子窗口面包屑共用对话头下方。 */

import { useEffect, useRef, useState } from 'react'
import type { JSX, RefObject } from 'react'
import { Button, Input } from '@heroui/react'
import { Pencil } from 'lucide-react'
import type { EventOutcome } from '../contract.ts'
import type { Translate } from '../locale.ts'
import type {
  ChatImageLimits, ChatModelAvailability, ChatModelOption, ChatModelSelectionView, ChatContextUsage,
  ChatPendingAttachment,
} from '../chat/composer.ts'
import type { PendingInteraction } from '../chat/pending.ts'
import type { ChatState, SessionSummary } from '../store.ts'
import { formatChatHeadTitle, formatShortSessionId, presetWorkerInfo, seedHiddenOf } from './session-groups.ts'
import {
  matchRunSession, summarizeTaskRun, type TaskRunMatch, type TaskRunRecord, type TaskRunStatus, type TaskRunStep,
} from './task-runs.ts'
import { useChatDisplayPrefs } from '../chat/display-prefs.ts'
import { Composer } from './composer.tsx'
import { ChatTranscript } from './chat-transcript.tsx'
import { PendingCards, type AnswerResult } from './pending-cards.tsx'
import { copyText } from '../chat/clipboard.ts'

/** 未注入上下文控制时的安全默认：不执行任何宿主操作。 */
const NO_CONTEXT_ACTION = (): Promise<boolean> => Promise.resolve(false)

/** 对话页属性。 */
export interface ChatViewProps {
  readonly t: Translate
  readonly sessions: readonly SessionSummary[]
  /** 会话标题；来自 follow 的 `session/title` 与本次改名。 */
  readonly titles: Readonly<Record<string, string>>
  readonly active: string | null
  readonly chat: ChatState
  readonly notice: string | null
  readonly sending: boolean
  readonly running: boolean
  readonly limits: ChatImageLimits
  readonly models: readonly ChatModelOption[]
  readonly selection: ChatModelSelectionView | undefined
  readonly availability: ChatModelAvailability
  readonly usage: ChatContextUsage
  readonly composerRef: RefObject<HTMLTextAreaElement | null>
  /** 人才 preset id → 显示名；会话列表据此标注归属。 */
  readonly talentNames: Readonly<Record<string, string>>
  /** 当前项目的多窗口任务编排，按发起时间倒序。 */
  readonly runs?: readonly TaskRunRecord[] | undefined
  /** 正在查看编排总览的轮次；null 表示在看具体会话。 */
  readonly activeRunId?: string | null | undefined
  /** 等待人处理的审批与提问；在对话列内渲染，不再走右下浮层。 */
  readonly pending: readonly PendingInteraction[]
  readonly onAnswer: (interaction: PendingInteraction, outcome: EventOutcome) => Promise<AnswerResult>
  readonly onSend: (text: string, attachments: readonly ChatPendingAttachment[]) => Promise<boolean>
  readonly onStop: () => void
  readonly onRename: (title: string) => Promise<boolean>
  readonly ensureSession: () => Promise<string | null>
  readonly onSelectModel: (provider: string, model: string, reasoningEffort?: string) => Promise<boolean>
  /** 手动压缩当前会话上下文；缺省时控制卡按不可用处理。 */
  readonly onCompactContext?: (() => Promise<boolean>) | undefined
  /** 清空上下文并新开一条干净会话；缺省时控制卡按不可用处理。 */
  readonly onRestartSession?: (() => Promise<boolean>) | undefined
  /** 打开某一轮编排的总览。 */
  readonly onSelectRun?: ((runId: string) => void) | undefined
  /** 面包屑上下步跳转到另一个子窗口。 */
  readonly onSelectSession?: ((sessionId: string) => void) | undefined
}

/**
 * 会话短名：已改名或事件缓存标题优先，其次列表投影自带标题，其次 cwd 尾段，最后是会话标识前缀。
 * @param session - 会话摘要。
 * @param titles - 已读到的标题。
 * @returns 展示名。
 */
export function sessionLabel(session: SessionSummary, titles: Readonly<Record<string, string>>): string {
  const title = titles[session.sessionId]
  if (title !== undefined && title !== '') return title
  if (session.title !== undefined && session.title !== '') return session.title
  if (session.cwd !== undefined) {
    const parts = session.cwd.split(/[\\/]/).filter(part => part !== '')
    const tail = parts[parts.length - 1]
    if (tail !== undefined) return tail
  }
  return session.sessionId.slice(0, 8)
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

/**
 * 编排发起时间的短格式；只含数字，不随界面语言变化。
 * @param ms - 发起时刻。
 * @returns `YYYY-MM-DD HH:mm`。
 */
function runTimeText(ms: number): string {
  const date = new Date(ms)
  return `${String(date.getFullYear())}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

/**
 * 步骤耗时展示。
 * @param step - 编排里的一步。
 * @param t - 取词函数。
 * @returns 一位小数的秒数；还没结束时给占位符。
 */
function stepDurationText(step: TaskRunStep, t: Translate): string {
  if (step.durationMs === undefined) return t('chat.runDurationNone')
  return t('chat.runDurationSeconds', { seconds: (step.durationMs / 1000).toFixed(1) })
}

function stepStatusText(status: TaskRunStatus, t: Translate): string {
  if (status === 'done') return t('chat.runStatusDone')
  if (status === 'running') return t('chat.runStatusRunning')
  if (status === 'failed') return t('chat.runStatusFailed')
  return t('chat.runStatusPending')
}

/** 一步在总览里是否可跳转。 */
function stepStarted(step: TaskRunStep): boolean {
  return step.sessionId !== undefined
}

/**
 * 沿步骤顺序找最近一个已启动的邻居；跳过未启动的步骤。
 * @param steps - 全部步骤。
 * @param index - 当前步骤序号。
 * @param direction - -1 向前，1 向后。
 * @returns 邻居步骤；没有时为 undefined。
 */
function neighborStep(
  steps: readonly TaskRunStep[],
  index: number,
  direction: -1 | 1,
): TaskRunStep | undefined {
  for (let cursor = index + direction; cursor >= 0 && cursor < steps.length; cursor += direction) {
    const step = steps[cursor]
    if (step !== undefined && stepStarted(step)) return step
  }
  return undefined
}

/**
 * 编排总览：标题、归属与进度，并按阶段分段列出全部步骤。
 * @param props - 本轮记录、人才名册与跳转回调。
 * @returns 编排总览面板。
 */
function RunOverview(props: {
  readonly t: Translate
  readonly run: TaskRunRecord
  readonly talentNames: Readonly<Record<string, string>>
  readonly onSelectSession: ((sessionId: string) => void) | undefined
}): JSX.Element {
  const { t, run } = props
  const summary = summarizeTaskRun(run)
  const worker = presetWorkerInfo(run.agentPreset, props.talentNames)
  const workerText = worker.role !== undefined && worker.person !== undefined
    ? `${worker.role} · ${worker.person}`
    : worker.person ?? worker.role ?? t('chat.runWorkerUnknown')
  const requirementText = run.requirementLabel ?? run.requirementId ?? t('chat.runRequirementNone')
  const stageMap = new Map<string, TaskRunStep[]>()
  for (const step of run.steps) {
    const list = stageMap.get(step.stageLabel)
    if (list === undefined) stageMap.set(step.stageLabel, [step])
    else list.push(step)
  }
  const stages = [...stageMap.entries()].map(([label, steps]) => ({ label, steps }))
  return (
    <div className="chat-run-overview" data-testid="run-overview" data-run-id={run.runId}>
      <header className="chat-run-overview-head">
        <h2 className="chat-run-overview-title">{run.title}</h2>
        <div className="chat-run-overview-sub">
          <span>{t('chat.runRequirementLine', { value: requirementText })}</span>
          <span>{t('chat.runWorkerLine', { value: workerText })}</span>
          <span>{t('chat.runStartedAtLine', { value: runTimeText(run.createdAt) })}</span>
          <span>{t('chat.runProgressLine', { done: summary.done, total: summary.total })}</span>
          {summary.failed === 0 ? null : <span className="chat-run-overview-failed">{t('chat.runFailedLine', { count: summary.failed })}</span>}
        </div>
        <div
          className="chat-run-bar-track"
          role="progressbar"
          aria-label={t('chat.runProgressAria')}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={summary.percent}
        >
          <span className="chat-run-bar-fill" style={{ width: `${summary.percent}%` }} />
        </div>
      </header>
      {stages.map(stage => (
        <section className="chat-run-stage" key={stage.label}>
          <div className="chat-run-stage-title">{stage.label}</div>
          <div className="chat-run-stage-steps">
            {stage.steps.map((step) => {
              const started = stepStarted(step)
              return (
                <button
                  key={step.stepId}
                  type="button"
                  className={started ? 'chat-run-overview-step' : 'chat-run-overview-step disabled'}
                  data-testid="run-overview-step"
                  data-step-id={step.stepId}
                  disabled={!started}
                  onClick={() => {
                    if (step.sessionId !== undefined) props.onSelectSession?.(step.sessionId)
                  }}
                >
                  <span className={`chat-run-dot ${step.status}`} aria-hidden="true" />
                  <span className="chat-run-overview-step-main">
                    <span className="chat-run-overview-step-name">
                      <span>{step.label}</span>
                      {step.role === 'orchestrator' ? (
                        <span className="chat-run-role">{t('chat.runMainTagLong')}</span>
                      ) : null}
                    </span>
                    {step.description === undefined ? null : (
                      <span className="chat-run-overview-step-desc">{step.description}</span>
                    )}
                  </span>
                  <span className="chat-run-overview-step-right">
                    <span>{stepDurationText(step, t)}</span>
                    <span className={`chat-run-status ${step.status}`}>{stepStatusText(step.status, t)}</span>
                  </span>
                </button>
              )
            })}
          </div>
        </section>
      ))}
    </div>
  )
}

/**
 * 子窗口面包屑：左侧回到父任务总览，右侧在已启动步骤之间前后移动。
 * @param props - 命中的轮次、步骤与跳转回调。
 * @returns 面包屑条。
 */
function RunBreadcrumb(props: {
  readonly t: Translate
  readonly match: TaskRunMatch
  readonly onSelectRun: ((runId: string) => void) | undefined
  readonly onSelectSession: ((sessionId: string) => void) | undefined
}): JSX.Element {
  const { t, match } = props
  const { run, step, stepIndex } = match
  const previous = neighborStep(run.steps, stepIndex, -1)
  const next = neighborStep(run.steps, stepIndex, 1)
  return (
    <div className="chat-run-bar" data-testid="run-bar">
      <div className="chat-run-breadcrumb">
        <button
          type="button"
          className="chat-run-crumb"
          data-testid="run-crumb-overview"
          title={run.title}
          onClick={() => { props.onSelectRun?.(run.runId) }}
        >
          {run.title}
        </button>
        <span className="chat-run-crumb-sep" aria-hidden="true">/</span>
        <span className="chat-run-crumb-current" data-testid="run-crumb-step">
          {t('chat.runStepIndex', { label: step.label, index: stepIndex + 1, total: run.steps.length })}
        </span>
      </div>
      <div className="chat-run-bar-nav">
        <button
          type="button"
          className="chat-run-nav"
          data-testid="run-prev"
          disabled={previous === undefined}
          onClick={() => {
            if (previous?.sessionId !== undefined) props.onSelectSession?.(previous.sessionId)
          }}
        >
          {t('chat.runPrev')}
        </button>
        <button
          type="button"
          className="chat-run-nav"
          data-testid="run-next"
          disabled={next === undefined}
          onClick={() => {
            if (next?.sessionId !== undefined) props.onSelectSession?.(next.sessionId)
          }}
        >
          {t('chat.runNext')}
        </button>
        <button
          type="button"
          className="chat-run-nav"
          data-testid="run-overview-open"
          onClick={() => { props.onSelectRun?.(run.runId) }}
        >
          {t('chat.runOverview')}
        </button>
      </div>
    </div>
  )
}

/**
 * 对话页。
 * @param props - 会话、聊天状态、交互与动作。
 * @returns 极简对话列；会话列表由左侧唯一侧栏承载。
 */
export function ChatView({
  t, sessions, active, chat, notice, sending, running, limits, models, selection,
  availability, usage, composerRef, talentNames, titles, pending, onAnswer, onSend, onStop,
  onRename, ensureSession, onSelectModel,
  onCompactContext = NO_CONTEXT_ACTION,
  onRestartSession = NO_CONTEXT_ACTION,
  runs = [], activeRunId = null, onSelectRun, onSelectSession,
}: ChatViewProps): JSX.Element {
  const activeSession = sessions.find(item => item.sessionId === active) ?? null
  const firstRow = chat.rows.find(row => row.kind === 'user')
  const firstUserText = firstRow?.text ?? ''
  const seedHidden = seedHiddenOf(activeSession, firstUserText)
  const overviewRun = activeRunId === null ? null : runs.find(run => run.runId === activeRunId) ?? null
  const runMatch = active === null ? null : matchRunSession(runs, active)
  const headTitle = overviewRun !== null
    ? t('chat.runOverviewTitle', { title: overviewRun.title })
    : active === null
      ? t('chat.noSession')
      : activeSession === null
        ? active.slice(0, 8)
        : formatChatHeadTitle(activeSession, titles, talentNames, t('chat.noSession'))

  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [renameProblem, setRenameProblem] = useState<string | null>(null)
  const [sessionIdCopied, setSessionIdCopied] = useState(false)
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const display = useChatDisplayPrefs()

  useEffect(() => () => {
    if (copiedTimerRef.current !== null) clearTimeout(copiedTimerRef.current)
  }, [])

  const copySessionId = (sessionId: string): void => {
    void copyText(sessionId).then((copied) => {
      if (!copied) return
      setSessionIdCopied(true)
      if (copiedTimerRef.current !== null) clearTimeout(copiedTimerRef.current)
      copiedTimerRef.current = setTimeout(() => {
        copiedTimerRef.current = null
        setSessionIdCopied(false)
      }, 1400)
    })
  }

  const beginRename = (): void => {
    if (active === null) return
    setDraft(headTitle)
    setRenameProblem(null)
    setEditing(true)
  }

  const commitRename = async (): Promise<void> => {
    const title = draft.trim()
    if (title === '') {
      setRenameProblem(t('chat.renameEmpty'))
      return
    }
    const accepted = await onRename(title)
    if (accepted) {
      setEditing(false)
      setRenameProblem(null)
    }
  }

  return (
    <div className="chat-workspace" data-testid="chat-workspace">
      <section
        className="chat chat-focused"
        data-chat-width={display.width}
        data-chat-size={display.fontSize}
        data-chat-weight={display.fontWeight}
        data-chat-spacing={display.spacing}
      >
        <div className="chat-head">
          <div className="chat-head-center">
            {editing ? (
              <div className="rename-row">
                <Input
                  className="rename-input"
                  data-testid="session-rename-input"
                  value={draft}
                  aria-label={t('chat.rename')}
                  autoFocus
                  variant="secondary"
                  onChange={(event) => { setDraft(event.target.value); setRenameProblem(null) }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') { event.preventDefault(); void commitRename() }
                    if (event.key === 'Escape') { setEditing(false) }
                  }}
                />
                <Button
                  className="rename-action"
                  variant="primary"
                  size="sm"
                  data-testid="session-rename-save"
                  onPress={() => { void commitRename() }}
                >
                  {t('chat.renameSave')}
                </Button>
                <Button
                  className="rename-action"
                  variant="secondary"
                  size="sm"
                  data-testid="session-rename-cancel"
                  onPress={() => { setEditing(false) }}
                >
                  {t('chat.renameCancel')}
                </Button>
                {renameProblem === null ? null : <span className="rename-problem">{renameProblem}</span>}
              </div>
            ) : (
              <>
                <span data-testid="active-session">{headTitle}</span>
                {active === null || overviewRun !== null ? null : (
                  <Button
                    isIconOnly
                    className="rename-action"
                    variant="ghost"
                    size="sm"
                    data-testid="session-rename"
                    aria-label={t('chat.rename')}
                    onPress={beginRename}
                  >
                    <Pencil size={13} aria-hidden="true" />
                  </Button>
                )}
                {active === null || overviewRun !== null ? null : (
                  <>
                    <button
                      type="button"
                      className="chat-session-id"
                      data-testid="chat-session-id"
                      data-tip={`${t('chat.sessionIdCopyTip')} · ${active}`}
                      aria-label={t('chat.sessionIdCopyTip')}
                      title={active}
                      onClick={() => { copySessionId(active) }}
                    >
                      {formatShortSessionId(active)}
                    </button>
                    {sessionIdCopied
                      ? <span className="chat-session-id-copied" data-testid="chat-session-id-copied">{t('chat.sessionIdCopied')}</span>
                      : null}
                  </>
                )}
                {running && overviewRun === null ? <span className="running" data-testid="session-running">{t('chat.running')}</span> : null}
              </>
            )}
          </div>
        </div>

        {overviewRun !== null ? (
          <RunOverview t={t} run={overviewRun} talentNames={talentNames} onSelectSession={onSelectSession} />
        ) : (
          <>
            {runMatch === null
              ? null
              : (
                <RunBreadcrumb
                  t={t}
                  match={runMatch}
                  onSelectRun={onSelectRun}
                  onSelectSession={onSelectSession}
                />
              )}
            <div className={`chat-column width-${display.width}`}>
              {notice !== null && <p className="notice" data-testid="notice">{notice}</p>}
              <ChatTranscript
                t={t}
                sessionId={active}
                chat={chat}
                seedHidden={seedHidden}
                pendingCount={pending.length}
                pending={pending.length === 0 ? null : (
                  <div className="chat-pending" data-testid="chat-pending">
                    <PendingCards t={t} items={pending} onAnswer={onAnswer} />
                  </div>
                )}
              />

              <div className="chat-composer-dock">
                <div className="chat-composer-inner">
                  <Composer
                    t={t}
                    sessionId={active}
                    running={running}
                    sending={sending}
                    limits={limits}
                    models={models}
                    selection={selection}
                    availability={availability}
                    usage={usage}
                    composerRef={composerRef}
                    ensureSession={ensureSession}
                    onSend={onSend}
                    onStop={onStop}
                    onSelectModel={onSelectModel}
                    onCompactContext={onCompactContext}
                    onRestartSession={onRestartSession}
                  />
                </div>
              </div>
            </div>
          </>
        )}
      </section>
    </div>
  )
}
