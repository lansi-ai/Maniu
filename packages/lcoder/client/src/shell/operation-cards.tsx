/** 操作进度浮卡：后台操作的标题、岗位、步骤、人话动作与耗时；可最小化成胶囊，查看对话自愿跳转。 */

import { useEffect, useRef, useState, type JSX, type PointerEvent as ReactPointerEvent } from 'react'
import { Button } from '@heroui/react'
import { AlertTriangle, CheckCircle2, History, Loader2, MessageSquareText, Minus, X } from 'lucide-react'
import { renderMarkdown } from '../markdown/markdown.tsx'
import type { Translate } from '../locale.ts'
import type { OpLiveFeed } from './op-live-feed.ts'

/** 浮卡三态：进行中蓝、完成绿、失败警示色。 */
export type OperationStatus = 'running' | 'done' | 'failed'

/** 步骤四态：已完成、进行中、未开始、失败。 */
export type OperationStepState = 'done' | 'active' | 'pending' | 'failed'

/** 浮卡里的一条步骤。 */
export interface OperationStep {
  readonly label: string
  readonly state: OperationStepState
}

/** 失败卡上的一个恢复动作；`onPress` 由持有操作状态的一方实现。 */
export interface OperationFailureAction {
  readonly id: string
  readonly label: string
  readonly tone?: 'primary' | 'secondary'
  readonly disabled?: boolean
  readonly onPress: () => void
}

/** 一张浮卡的呈现事实；状态与步骤由持有轮询判定的一方算好下传。 */
export interface OperationCardView {
  readonly key: string
  readonly title: string
  readonly roleLabel: string
  readonly personName?: string
  readonly sourceLabel: string
  readonly status: OperationStatus
  readonly statusText: string
  readonly steps: readonly OperationStep[]
  /** 覆盖进度条宽度的百分比；缺省时按已完成步骤占比计算，`aria-valuenow` 仍用步骤数。 */
  readonly progressPercent?: number
  /** 运行中的计划位置文案（第几步、阶段与百分比）；缺省不渲染。 */
  readonly planText?: string
  /** 运行中的副标：当前正在绘制的中文模块名；缺省不渲染。 */
  readonly detailText?: string
  readonly waiting?: boolean
  readonly sessionId: string | null
  readonly minimized: boolean
  /** 人工衔接节点里等待发起的下一岗位名；有值时卡上画「下一岗位」按钮。 */
  readonly nextRoleLabel?: string
  /** 立项等待人工确认概要：卡上画「确认需求」按钮，查看对话入口改标「查看概要」。 */
  readonly awaitingConfirm?: boolean
  /** 提案已写未确认：卡上画「去对比」按钮，打开对比视图而不跳对话。 */
  readonly compareProposalId?: string
  /** 该操作会话名下待回答的题目数；大于零时卡上高亮并给「回答」入口。 */
  readonly pendingCount?: number
  /** 打开作答弹窗时交给回调的标识；与会话标识同值。 */
  readonly pendingKey?: string
  /** 后台会话的实时过程与最新输出；运行中持续更新，失败时可留作最后现场。 */
  readonly liveFeed?: OpLiveFeed
  /** 失败卡的具体卡点说明；缺省时用实时过程里的工具诊断。 */
  readonly failureDetail?: string
  /** 失败卡上的恢复动作；最多渲染两个，按顺序展示。 */
  readonly failureActions?: readonly OperationFailureAction[]
  /** 操作开始时间（毫秒）；缺省时由浮卡在首次挂载时记录。 */
  readonly startedAt?: number
  /** 本轮对应的执行台账记录；有值时卡头「全部历史」可直接选中它。 */
  readonly runId?: string
}

/** 流式生成大小统一按 KB 显示，保留一位小数。 */
function formatLiveSize(chars: number): string {
  return `${(chars / 1024).toFixed(1)} KB`
}

/** 工具名词段按非字母数字切分，供类别匹配；这些词段不直接展示。 */
function toolNameTokens(toolName: string | undefined): readonly string[] {
  if (toolName === undefined) return []
  return toolName.toLowerCase().split(/[^a-z0-9]+/u).filter(token => token !== '')
}

/** 已知工具名首段；用于在任意展示文本里识别人眼可辨的下划线工具名。 */
const TOOL_NAME_HEADS = [
  'requirement', 'spec', 'prototype', 'task', 'review', 'read', 'write', 'edit', 'patch',
  'glob', 'grep', 'search', 'list', 'fetch', 'find', 'lookup', 'todo', 'apply', 'web', 'session',
] as const

const SNAKE_TOOL_NAME = new RegExp(`\\b(?:${TOOL_NAME_HEADS.join('|')})(?:_[a-z0-9]+)+\\b`, 'gu')

/**
 * 把模型工具名映射为面向用户的动作短语。
 * @param toolName - 模型工具名；缺省或无法识别时按兜底动作处理。
 * @param t - 取词函数。
 * @returns 不含下划线英文工具名的动作文案。
 */
export function toolActionLabel(toolName: string | undefined, t: Translate): string {
  const tokens = toolNameTokens(toolName)
  const has = (candidates: readonly string[]): boolean => candidates.some(candidate => tokens.includes(candidate))
  if (has(['review'])) return t('op.action.review')
  if (has(['requirement', 'spec', 'revise', 'amend'])) return t('op.action.requirementWrite')
  if (has(['prototype'])) return t('op.action.prototype')
  if (has(['task', 'todo', 'plan'])) return t('op.action.task')
  if (has(['read', 'glob', 'grep', 'search', 'list', 'fetch', 'find', 'lookup'])) return t('op.action.read')
  if (has(['write', 'edit', 'patch', 'apply'])) return t('op.action.write')
  return t('op.action.generic')
}

/**
 * 把展示文本里出现的下划线工具名替换为动作短语。
 * @param text - 工具参数摘要或工具结果摘要。
 * @param t - 取词函数。
 * @returns 不含下划线英文工具名的展示文本。
 */
function humanizeToolText(text: string, t: Translate): string {
  return text.replace(SNAKE_TOOL_NAME, (token: string) => toolActionLabel(token, t))
}

function livePhaseLabel(feed: OpLiveFeed, t: Translate): string {
  switch (feed.phase) {
    case 'connecting':
      return t('op.live.connecting')
    case 'thinking':
      return t('op.live.thinking')
    case 'streaming':
      return t('op.live.streaming')
    case 'tool-streaming': {
      const action = toolActionLabel(feed.toolName, t)
      if (feed.toolChars !== undefined && feed.toolChars > 0) {
        return t('op.live.toolStreamingAction', { action, size: formatLiveSize(feed.toolChars) })
      }
      return action
    }
    case 'tool-running': {
      const action = toolActionLabel(feed.toolName, t)
      const detail = feed.toolDetail === undefined ? '' : humanizeToolText(feed.toolDetail, t)
      if (detail !== '' && detail !== action) {
        return t('op.live.toolRunningAction', { action, detail })
      }
      return action
    }
    case 'retrying': {
      const attempt = feed.retryAttempt ?? 1
      if (feed.retryMax !== undefined && feed.retryMax !== null) {
        return t('op.live.retryingMax', { attempt, max: feed.retryMax })
      }
      return t('op.live.retrying', { attempt })
    }
    case 'auto-continuing':
      return t('op.autoContinuing')
    case 'idle':
      return t('op.live.idle')
  }
}

/**
 * 浮卡内嵌的实时输出面板：展示当前阶段/工具与滚动中的最新输出片段。
 * @param props - 实时进度快照、卡片状态与文案函数。
 * @returns 实时过程面板；非运行且无输出内容时不渲染。
 */
function OpLivePanel({
  feed,
  status,
  t,
}: {
  readonly feed: OpLiveFeed
  readonly status: OperationStatus
  readonly t: Translate
}): JSX.Element | null {
  const bodyRef = useRef<HTMLDivElement>(null)
  const hasReasoning = feed.reasoning !== undefined && feed.reasoning !== ''
  const lastToolNote = feed.lastToolNote === undefined ? '' : humanizeToolText(feed.lastToolNote, t)
  const hasContent = feed.snippet !== '' || hasReasoning || lastToolNote !== ''
  useEffect(() => {
    const node = bodyRef.current
    if (node !== null) node.scrollTop = node.scrollHeight
  }, [feed.snippet, feed.reasoning, feed.lastToolNote, feed.phase, feed.toolChars])

  if (status === 'done') return null
  if (status === 'failed' && !hasContent) return null

  const fallbackText = lastToolNote !== '' ? lastToolNote : t('op.live.empty')
  const showPhaseHead = feed.phase === 'retrying' || feed.phase === 'auto-continuing'

  return (
    <section className="op-live" data-testid="op-live-panel" data-status={status} aria-label={t('op.live.title')}>
      {showPhaseHead && (
        <div className="op-live-head">
          {status === 'running' && <span className="op-live-pulse" aria-hidden="true" />}
          <span className="op-live-phase" data-testid="op-live-phase">{livePhaseLabel(feed, t)}</span>
        </div>
      )}
      {hasReasoning && (
        <details className="op-live-thinking" data-testid="op-live-thinking">
          <summary>{t('chat.processThought')}</summary>
          <div className="op-live-thinking-body">{feed.reasoning}</div>
        </details>
      )}
      {feed.snippet !== '' ? (
        <div ref={bodyRef} className="op-live-body markdown-body" data-testid="op-live-output">
          {renderMarkdown(feed.snippet)}
        </div>
      ) : (
        <div ref={bodyRef} className="op-live-body" data-testid="op-live-output">{fallbackText}</div>
      )}
      {feed.snippet !== '' && lastToolNote !== '' && (
        <p className="op-live-tool-note" data-testid="op-live-tool-note">{lastToolNote}</p>
      )}
    </section>
  )
}

/**
 * 秒数转等宽计时文本：不足一分钟只写秒数，满一分钟用「分 + 两位秒」。
 * @param seconds - 已取整的耗时秒数。
 * @returns 供耗时徽标展示的时间文本。
 */
function formatElapsed(seconds: number): string {
  if (seconds < 60) return `${String(seconds)}s`
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  return `${String(minutes)}m ${String(rest).padStart(2, '0')}s`
}

/**
 * 状态图标：运行中旋转、完成描边对勾、失败警示；颜色由卡的状态类决定。
 * @param props - 浮卡状态。
 * @returns 状态图标。
 */
function StatusIcon({ status }: { readonly status: OperationStatus }): JSX.Element {
  if (status === 'running') return <Loader2 className="op-status-icon op-spin" size={16} aria-hidden="true" />
  if (status === 'done') return <CheckCircle2 className="op-status-icon op-status-done" size={16} aria-hidden="true" />
  return <AlertTriangle className="op-status-icon op-status-failed" size={16} aria-hidden="true" />
}

/** 浮卡列表属性。 */
export interface OperationCardsProps {
  readonly cards: readonly OperationCardView[]
  readonly onToggleMinimize: (key: string) => void
  readonly onOpenSession: (sessionId: string) => void
  readonly onClose: (key: string) => void
  /** 人工衔接：点「下一岗位」发起下一岗。 */
  readonly onNextRole?: (key: string) => void
  /** 立项等待确认：点「确认需求」向该会话发送确认指令。 */
  readonly onConfirmIntake?: (key: string) => void
  /** 提案等待对比：点「去对比」打开该提案的对比视图。 */
  readonly onCompare?: (proposalId: string) => void
  /** 立项等待确认：点「查看概要」在需求页内就地预览概要；未给时回退到打开会话。 */
  readonly onViewSummary?: (key: string) => void
  /** 有待回答题目时点「回答」打开作答弹窗；回调收到该卡的 pendingKey。 */
  readonly onAnswerRequest?: (key: string) => void
  /** 点「全部历史」打开执行台账；回调收到卡上的 runId。 */
  readonly onOpenHistory?: (runId: string | null) => void
  readonly t: Translate
}

/**
 * 单张非最小化浮卡：支持标题栏拖拽移动、顶部快捷查看对话及底部操作区。
 * @param props - 卡片数据与操作回调。
 * @returns 浮卡元素。
 */
function OpCardItem({
  card,
  onToggleMinimize,
  onOpenSession,
  onClose,
  onNextRole,
  onConfirmIntake,
  onCompare,
  onViewSummary,
  onAnswerRequest,
  onOpenHistory,
  t,
}: Omit<OperationCardsProps, 'cards'> & { readonly card: OperationCardView }): JSX.Element {
  const dragRef = useRef<{ startX: number; startY: number; originX: number; originY: number } | null>(null)
  const [offset, setOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)

  useEffect(() => {
    if (card.minimized) {
      setOffset({ x: 0, y: 0 })
      setDragging(false)
    }
  }, [card.minimized])

  useEffect(() => {
    if (!dragging) return
    const onMove = (event: PointerEvent): void => {
      const drag = dragRef.current
      if (drag === null) return
      const rawX = drag.originX + (event.clientX - drag.startX)
      const rawY = drag.originY + (event.clientY - drag.startY)
      const x = Math.max(-window.innerWidth + 120, Math.min(20, rawX))
      const y = Math.max(-window.innerHeight + 120, Math.min(20, rawY))
      setOffset({ x, y })
    }
    const onUp = (): void => {
      dragRef.current = null
      setDragging(false)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
    }
  }, [dragging])

  const onHeadPointerDown = (event: ReactPointerEvent<HTMLElement>): void => {
    if (event.button !== 0) return
    if (event.target instanceof Element && event.target.closest('button, .op-head-actions') !== null) return
    dragRef.current = { startX: event.clientX, startY: event.clientY, originX: offset.x, originY: offset.y }
    setDragging(true)
  }

  const startRef = useRef<number>(card.startedAt ?? Date.now())
  const [now, setNow] = useState<number>(() => Date.now())
  const [finishedAt, setFinishedAt] = useState<number | null>(null)

  useEffect(() => {
    if (card.startedAt !== undefined) startRef.current = card.startedAt
  }, [card.startedAt])

  useEffect(() => {
    if (card.status === 'running') {
      setFinishedAt(null)
      setNow(Date.now())
      const timer = setInterval(() => { setNow(Date.now()) }, 1000)
      return () => { clearInterval(timer) }
    }
    setFinishedAt(previous => previous ?? Date.now())
    return undefined
  }, [card.status])

  const elapsedEnd = card.status === 'running' ? now : (finishedAt ?? now)
  const elapsedSeconds = Math.max(0, Math.floor((elapsedEnd - startRef.current) / 1000))
  const elapsedTime = formatElapsed(elapsedSeconds)
  const elapsedLabel = card.status === 'running'
    ? t('op.elapsed', { time: elapsedTime })
    : t('op.elapsedFinished', { time: elapsedTime })

  const sessionId = card.sessionId
  const testId = card.status === 'running'
    ? 'requirement-op-running'
    : card.status === 'done'
      ? 'requirement-op-success'
      : 'requirement-op-timeout'
  const totalSteps = card.steps.length
  const currentIndex = card.steps.reduce(
    (last, step, index) => (step.state === 'pending' ? last : index),
    0,
  )
  const currentStep = card.steps[currentIndex]
  const doneSteps = card.waiting === true ? 0 : card.steps.filter(step => step.state === 'done').length
  const stepPercent = totalSteps === 0 || card.waiting === true ? 0 : Math.round((doneSteps / totalSteps) * 100)
  const progressPercent = card.progressPercent ?? stepPercent
  const assigneeLabel = card.personName !== undefined && card.personName !== '' && !card.roleLabel.includes(card.personName)
    ? `${card.personName} · ${card.roleLabel}`
    : card.roleLabel
  const stateLabel = card.status === 'running' && card.planText !== undefined
    ? card.planText
    : card.waiting === true ? t('op.state.waiting') : (currentStep?.label ?? card.roleLabel)
  const showAnswer = card.pendingCount !== undefined && card.pendingCount > 0
    && card.pendingKey !== undefined && onAnswerRequest !== undefined
  const showConfirm = card.awaitingConfirm === true && card.status === 'running' && onConfirmIntake !== undefined
  const showCompare = card.compareProposalId !== undefined && card.status === 'running' && onCompare !== undefined
  const showNextRole = card.nextRoleLabel !== undefined && card.status === 'running' && onNextRole !== undefined
  const showViewSummary = sessionId !== null && card.awaitingConfirm === true
  const failureDetail = card.status === 'failed' ? card.failureDetail ?? card.liveFeed?.lastToolDiagnostic : undefined
  const failureActions = card.status === 'failed' ? (card.failureActions ?? []).slice(0, 2) : []
  const hasBottomActions = showAnswer || showConfirm || showCompare || showNextRole || showViewSummary
    || failureActions.length > 0

  return (
    <article
      className={`op-card op-${card.status}${card.status === 'done' ? ' op-card-done-enter' : ''}`}
      data-testid={testId}
      data-op-key={card.key}
      data-dragging={dragging ? 'true' : 'false'}
      data-has-progress={totalSteps > 0 ? 'true' : 'false'}
      style={offset.x !== 0 || offset.y !== 0 ? { transform: `translate(${String(offset.x)}px, ${String(offset.y)}px)` } : undefined}
    >
      <header className="op-head" onPointerDown={onHeadPointerDown}>
        <StatusIcon status={card.status} />
        <div className="op-heading">
          <h3 title={card.title}>{card.title}</h3>
        </div>
        <span className="op-elapsed" data-testid="op-elapsed" data-status={card.status}>{elapsedLabel}</span>
        <div className="op-head-actions">
          {onOpenHistory !== undefined && (
            <Button
              isIconOnly
              size="sm"
              variant="ghost"
              className="op-icon-button"
              data-testid="op-history"
              aria-label={t('op.history')}
              ref={(node) => { if (node !== null) node.title = t('op.history') }}
              onPress={() => { onOpenHistory(card.runId ?? null) }}
            >
              <History size={14} aria-hidden="true" />
            </Button>
          )}
          {sessionId !== null && card.awaitingConfirm !== true && (
            <Button
              isIconOnly
              size="sm"
              variant="ghost"
              className="op-icon-button"
              data-testid={card.status === 'failed' ? 'requirement-op-timeout-session' : 'op-view-session'}
              aria-label={t('op.viewSession')}
              ref={(node) => { if (node !== null) node.title = t('op.viewSession') }}
              onPress={() => { onOpenSession(sessionId) }}
            >
              <MessageSquareText size={14} aria-hidden="true" />
            </Button>
          )}
          <Button
            isIconOnly
            size="sm"
            variant="ghost"
            className="op-icon-button"
            data-testid="op-minimize"
            aria-label={t('op.minimize')}
            onPress={() => { onToggleMinimize(card.key) }}
          >
            <Minus aria-hidden="true" />
          </Button>
          {card.status !== 'running' && (
            <Button
              isIconOnly
              size="sm"
              variant="ghost"
              className="op-icon-button"
              data-testid={card.status === 'failed' ? 'requirement-op-timeout-reload' : 'op-close'}
              aria-label={card.status === 'failed' ? t('requirement.opTimeoutReload') : t('op.close')}
              onPress={() => { onClose(card.key) }}
            >
              <X aria-hidden="true" />
            </Button>
          )}
        </div>
      </header>
      <div className="op-meta-row">
        <span className="op-assignee-pill" data-testid="op-assignee">{assigneeLabel}</span>
        {totalSteps > 0 && (
          <div className="op-state-trigger" tabIndex={0}>
            <span
              className="op-state-label"
              data-testid="op-step-progress"
              data-status={card.status}
              data-pending={card.pendingCount !== undefined && card.pendingCount > 0 ? 'true' : 'false'}
              data-role={card.roleLabel}
              data-source={card.sourceLabel}
            >
              <span className="op-state-dot" aria-hidden="true" />
              <span>{stateLabel}</span>
              {card.pendingCount !== undefined && card.pendingCount > 0 ? (
                <span className="op-pending-pill" data-testid="op-pending-count">
                  {t('op.pendingCount', { count: card.pendingCount })}
                </span>
              ) : null}
            </span>
            <div className="op-steps-popover" data-testid="op-steps-popover" role="tooltip">
              {card.steps.map(step => (
                <div key={step.label} className={`op-popover-step op-popover-${step.state}`}>
                  <span className="op-popover-marker" aria-hidden="true">
                    {step.state === 'done' ? '✓' : step.state === 'active' ? '●' : step.state === 'failed' ? '!' : '○'}
                  </span>
                  <span>{step.label}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
      {totalSteps > 0 && (
        <div className="op-progress" data-testid="op-progress">
          <div
            className="op-progress-track"
            data-testid="op-progress-bar"
            data-status={card.status}
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={totalSteps}
            aria-valuenow={doneSteps}
            aria-label={card.statusText}
          >
            <span className="op-progress-fill" style={{ width: `${String(progressPercent)}%` }} />
          </div>
        </div>
      )}
      {card.status === 'running' && card.detailText !== undefined && (
        <p className="op-plan-detail" data-testid="op-plan-detail">{card.detailText}</p>
      )}
      {card.status !== 'running' && (
        <p className={card.status === 'failed' ? 'op-status op-status-error' : 'op-status'}>{card.statusText}</p>
      )}
      {failureDetail !== undefined && failureDetail !== '' && (
        <div className="op-failure-detail" data-testid="op-failure-detail">
          {humanizeToolText(failureDetail, t)}
        </div>
      )}
      {card.liveFeed !== undefined && (
        <OpLivePanel feed={card.liveFeed} status={card.status} t={t} />
      )}
      {hasBottomActions && (
        <div className={failureActions.length > 0 ? 'op-actions op-failure-actions' : 'op-actions'}>
          {showAnswer && (
            <Button
              size="sm"
              variant="primary"
              data-testid="op-answer-pending"
              onPress={() => { onAnswerRequest(card.pendingKey ?? '') }}
            >
              {t('op.answerPending')}
            </Button>
          )}
          {showConfirm && (
            <Button
              size="sm"
              variant="primary"
              data-testid="op-confirm-intake"
              onPress={() => { onConfirmIntake(card.key) }}
            >
              {t('op.confirmIntake')}
            </Button>
          )}
          {showCompare && (
            <Button
              size="sm"
              variant="primary"
              data-testid="op-go-compare"
              data-proposal-id={card.compareProposalId}
              onPress={() => { onCompare(card.compareProposalId ?? '') }}
            >
              {t('op.goCompare')}
            </Button>
          )}
          {showNextRole && (
            <Button
              size="sm"
              variant="primary"
              data-testid="op-next-role"
              onPress={() => { onNextRole(card.key) }}
            >
              {t('op.nextRole')}
            </Button>
          )}
          {showViewSummary && (
            <Button
              size="sm"
              variant="ghost"
              data-testid="op-view-session"
              onPress={() => {
                if (onViewSummary !== undefined) onViewSummary(card.key)
                else onOpenSession(sessionId)
              }}
            >
              {t('op.viewSummary')}
            </Button>
          )}
          {failureActions.map(action => (
            <Button
              key={action.id}
              size="sm"
              variant={action.tone === 'secondary' ? 'secondary' : 'primary'}
              data-testid={`op-failure-action-${action.id}`}
              isDisabled={action.disabled === true}
              onPress={() => { action.onPress() }}
            >
              {action.label}
            </Button>
          ))}
        </div>
      )}
    </article>
  )
}

/**
 * 画右下角浮卡堆叠；最小化态只留标题与状态色胶囊。
 * @param props - 卡片事实与三个回调。
 * @returns 浮卡层；没有卡片时不渲染。
 */
export function OperationCards({ cards, ...handlers }: OperationCardsProps): JSX.Element | null {
  if (cards.length === 0) return null
  return (
    <div className="op-layer" data-testid="operation-cards">
      {cards.map((card) => {
        if (card.minimized) {
          return (
            <button
              key={card.key}
              type="button"
              className={`op-capsule op-${card.status}`}
              data-testid="op-capsule"
              data-op-key={card.key}
              title={handlers.t('op.expand')}
              onClick={() => { handlers.onToggleMinimize(card.key) }}
            >
              <span className="op-dot" aria-hidden="true" />
              <span>{card.title}</span>
            </button>
          )
        }
        return <OpCardItem key={card.key} card={card} {...handlers} />
      })}
    </div>
  )
}
