/**
 * 协作流：在当前 maniu-prototype 会话的只读镜像上跟踪回合进度，
 * 并在流内回答提问。不打开全局任务浮卡，也不改会话归属。
 *
 * 回合时序全部交给 {@link coDesignMachine}；这里只做订阅、渲染与副作用转发。
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import type { JSX, ReactNode } from 'react'
import type { HostEvent, StreamFrame } from '@maniu/desktop/contract'
import { useActorRef, useSelector } from '@xstate/react'
import { CheckCircle2, ChevronRight, Circle, CircleSlash, ListTree, Loader2 } from 'lucide-react'
import type { EventOutcome } from '../contract.ts'
import { interactionOf, pendingForSession, type PendingInteraction, type QuestionDrafts } from '../chat/pending.ts'
import type { Translate } from '../locale.ts'
import { renderMarkdown } from '../markdown/markdown.tsx'
import { QuestionCard, type AnswerResult } from '../shell/pending-cards.tsx'
import type { OpLiveFeed, OpLiveTrailItem } from '../shell/op-live-feed.ts'
import { createPendingStore, usePendingItems } from '../state/pending-store.ts'
import type { StudioAnchorDraft } from './anchor-composer.tsx'
import type { StudioBridge } from './bridge.ts'
import { coDesignMachine, humanTextOf, oneLineOf, type StudioTaskStatus, type StudioTaskTodo, type StudioTurnEcho } from './co-design-machine.ts'

export type { StudioSettledRound, StudioTaskStatus, StudioTaskTodo, StudioTurnEcho } from './co-design-machine.ts'
export { briefOf, humanTextOf, oneLineOf } from './co-design-machine.ts'

/** 流标识比首批帧晚到时先缓存的帧数上限；超出即丢弃最旧的，只影响已过期进度。 */
const MAX_BUFFERED_FRAMES = 400

/** 协作流属性。 */
export interface CoDesignThreadProps {
  readonly t: Translate
  readonly bridge?: StudioBridge | undefined
  readonly sessionId: string | null
  /** 上层为这个会话打开的跟随流；缺省时只靠事件与探测判定进度。 */
  readonly streamId?: string | null | undefined
  /** 最近发出的一轮意见；没有就是首次进入的空态。 */
  readonly turn?: StudioTurnEcho | undefined
  /** 一个回合结束后通知上层刷新暂存与画布。 */
  readonly onStageComplete: () => void
  /** 回合运行态上报；上层据此锁住发送入口。 */
  readonly onRunningChange?: (running: boolean) => void | undefined
  /**
   * 运行期静默刷新画布预览：跟随流收到本回合 `prototype_stage` 成功结果时触发，
   * 每轮最多一次；只刷新画面，不收束回合、不放开发送入口。
   */
  readonly onStagePreview?: (() => void) | undefined
  /** 最新一轮收束后要显示的暂存改动卡；卡片跟在该轮回复后面。 */
  readonly changeCard?: ReactNode | undefined
  /** 点历史气泡里的锚点标签时在画布上居中定位并闪烁该元素。 */
  readonly onFocusAnchor?: ((domPath: string, pageId?: string) => void) | undefined
}

/**
 * 运行期的一行动作提示：工具步骤优先，其次是思考摘要。
 * @param feed - 跟随流折叠出的实时过程快照。
 * @param t - 词典。
 * @returns 可直接渲染的一行提示；没有可报告的动作时为空串。
 */
export function activityOf(feed: OpLiveFeed, t: Translate): string {
  const runningTool = feed.phase === 'tool-running' || feed.phase === 'tool-streaming'
  if (runningTool && feed.toolName !== undefined && feed.toolName !== '') {
    const tool = feed.toolDetail === undefined || feed.toolDetail === ''
      ? feed.toolName
      : `${feed.toolName} · ${feed.toolDetail}`
    return t('studio.turnTool', { tool })
  }
  if (feed.phase === 'thinking') {
    // 思考增量只落在 reasoning 上；正文片段为空时用它撑起单行实时状态。
    const text = oneLineOf(humanTextOf(feed.snippet !== '' ? feed.snippet : feed.reasoning ?? ''))
    if (text !== '') return t('studio.turnThinking', { text })
  }
  return ''
}

/** 助手正在流式写入的人话正文；代码块不展示。 */
function streamingTextOf(feed: OpLiveFeed): string {
  if (feed.phase !== 'streaming') return ''
  return humanTextOf(feed.snippet)
}

/** 过程角标步数：工具轨迹各算一步，思考过程有内容时再算一步。 */
function processStepCountOf(trail: readonly OpLiveTrailItem[] | undefined, reasoning: string): number {
  return (trail?.length ?? 0) + (reasoning.trim() === '' ? 0 : 1)
}

/**
 * 本轮过程面板：完整工具轨迹与思考过程，独立滚动，不再挤进单行实时状态。
 * @param props - 工具轨迹、思考正文与词典。
 * @returns 展开后的过程面板。
 */
function TurnProcessPanel(props: {
  readonly trail: readonly OpLiveTrailItem[] | undefined
  readonly reasoning: string
  readonly t: Translate
}): JSX.Element {
  const trail = props.trail ?? []
  return (
    <div className="studio-turn-process" data-testid="studio-turn-process-panel">
      {trail.length > 0 && (
        <ol className="studio-turn-process-trail" data-testid="studio-turn-process-trail">
          {trail.map((item, index) => (
            <li key={`${item.toolName ?? 'step'}-${String(index)}`} data-done={item.done ? 'true' : 'false'}>
              <span className="studio-turn-process-tool">{item.toolName ?? props.t('studio.turnProcessUnknownTool')}</span>
              {item.detail !== undefined && item.detail !== '' && (
                <span className="studio-turn-process-detail">{item.detail}</span>
              )}
            </li>
          ))}
        </ol>
      )}
      {props.reasoning.trim() !== '' && (
        <div className="studio-turn-process-reasoning" data-testid="studio-turn-process-reasoning">
          <span className="studio-turn-process-label">{props.t('studio.turnProcessReasoning')}</span>
          <p>{props.reasoning}</p>
        </div>
      )}
    </div>
  )
}

/**
 * 「查看过程」图标按钮：右侧角标显示本轮步数，点击展开/收起过程面板。
 * @param props - 步数、展开态、切换回调与词典。
 * @returns 过程开关按钮。
 */
function ProcessToggle(props: {
  readonly count: number
  readonly open: boolean
  readonly onToggle: () => void
  readonly t: Translate
}): JSX.Element {
  const label = props.t(props.open ? 'studio.turnProcessHide' : 'studio.turnProcessShow')
  const count = props.t('studio.turnProcessCount', { count: props.count })
  return (
    <button
      type="button"
      className="studio-turn-process-toggle"
      data-testid="studio-turn-process-toggle"
      data-open={props.open ? 'true' : 'false'}
      aria-expanded={props.open}
      aria-label={`${label} · ${count}`}
      title={`${label} · ${count}`}
      onClick={props.onToggle}
    >
      <ListTree size={14} aria-hidden="true" />
      <span className="studio-turn-process-count">{props.count}</span>
    </button>
  )
}

/** 一条任务行的可读状态名。 */
function taskStatusLabel(t: Translate, status: StudioTaskStatus): string {
  if (status === 'completed') return t('studio.taskStatusCompleted')
  if (status === 'in_progress') return t('studio.taskStatusActive')
  return t('studio.taskStatusPending')
}

/**
 * 任务行状态图标：已完成打勾、进行中转圈、待开始空心圆；非运行轮不再转圈。
 * @param props - 任务状态与是否仍在运行。
 * @returns 行首状态图标。
 */
function TaskStatusIcon(props: { readonly status: StudioTaskStatus; readonly live: boolean }): JSX.Element {
  if (props.status === 'completed') {
    return <CheckCircle2 className="studio-task-row-icon" size={15} aria-hidden="true" />
  }
  if (props.status === 'in_progress') {
    return props.live
      ? <Loader2 className="studio-task-row-icon" size={15} data-active="true" aria-hidden="true" />
      : <CircleSlash className="studio-task-row-icon" size={15} aria-hidden="true" />
  }
  return <Circle className="studio-task-row-icon" size={15} aria-hidden="true" />
}

/**
 * 本轮任务进度卡：运行轮与历史轮共用同一张，折叠态由调用方按轮次保存。
 *
 * 头部是可用键盘操作的折叠按钮，显示「已完成 / 总数」；正文按工具给出的顺序
 * 逐行列出任务，进行中加粗并带活动图标。只有两项及以上才渲染，单步骤沿用原有运行反馈。
 * @param props - 任务清单、展开态、是否运行中、切换回调与词典。
 * @returns 任务卡；清单不足两项时为空。
 */
function StudioTaskCard(props: {
  readonly todos: readonly StudioTaskTodo[]
  readonly open: boolean
  readonly live: boolean
  readonly onToggle: () => void
  readonly t: Translate
}): JSX.Element | null {
  if (props.todos.length < 2) return null
  const done = props.todos.filter(todo => todo.status === 'completed').length
  const count = props.t('studio.taskCount', { done, total: props.todos.length })
  const label = `${props.t('studio.taskTitle')} · ${count}`
  return (
    <div
      className="studio-task-card"
      data-testid="studio-turn-task-card"
      data-live={props.live ? 'true' : 'false'}
    >
      <button
        type="button"
        className="studio-task-head"
        data-testid="studio-turn-task-toggle"
        data-open={props.open ? 'true' : 'false'}
        aria-expanded={props.open}
        aria-label={label}
        title={label}
        onClick={props.onToggle}
      >
        <span className="studio-task-title">{props.t('studio.taskTitle')}</span>
        <span className="studio-task-count" data-testid="studio-turn-task-count">{count}</span>
        <ChevronRight className="studio-task-chevron" size={13} aria-hidden="true" />
      </button>
      {props.open && (
        <ol className="studio-task-list">
          {props.todos.map((todo, index) => (
            <li
              key={`${todo.content}-${String(index)}`}
              className="studio-task-row"
              data-testid="studio-turn-task-row"
              data-status={todo.status}
            >
              <TaskStatusIcon status={todo.status} live={props.live} />
              <span className="studio-task-row-text">
                <span className="studio-task-status-text">{taskStatusLabel(props.t, todo.status)}</span>
                {todo.content}
              </span>
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}

/** 一条流里还没拿到流标识时暂存的帧。 */
interface BufferedFrame {
  readonly streamId: string
  readonly frame: StreamFrame
}

/** 跟随流订阅的本地簿记：当前流标识与晚到帧的后备缓冲。 */
interface StreamBookkeeping {
  streamId: string | null
  buffered: BufferedFrame[]
}

/**
 * 画协作流：运行进度、完成摘要与会话内提问卡。
 * @param props - 词典、宿主桥、会话号、跟随流与回合完成回调。
 * @returns 协作流。
 */
export function CoDesignThread(props: CoDesignThreadProps): JSX.Element {
  const { t, bridge, sessionId, streamId, turn } = props
  const actorRef = useActorRef(coDesignMachine)
  const snapshot = useSelector(actorRef, current => current)
  const applying = !snapshot.matches('idle')
  const { rounds, feed, echo, todos } = snapshot.context
  /** 展开中的过程面板：`running` 表示本轮正在跑，其余键是已收束轮次的 sentAt。 */
  const [processOpen, setProcessOpen] = useState<string | null>(null)
  /** 任务卡展开态：键同上；用户收起后同一轮内后续进度更新不再自动展开。 */
  const [taskOpen, setTaskOpen] = useState<Readonly<Record<string, boolean>>>({})
  /** 草稿按交互 id 存在流组件里：流每帧重渲染（计时、进度）也不会丢用户填了一半的答案。 */
  const [drafts, setDrafts] = useState<Readonly<Record<string, QuestionDrafts>>>({})
  /** 待答交互只消费主进程权威快照：每实例一份 store，绑定与卸载都跟宿主桥走。 */
  const pendingStore = useMemo(() => createPendingStore(), [])
  const pendingSnapshots = usePendingItems(pendingStore)
  const streamStateRef = useRef<StreamBookkeeping>({ streamId: streamId ?? null, buffered: [] })

  const stageCompleteRef = useRef(props.onStageComplete)
  stageCompleteRef.current = props.onStageComplete
  const stagePreviewRef = useRef(props.onStagePreview)
  stagePreviewRef.current = props.onStagePreview
  const runningChangeRef = useRef(props.onRunningChange)
  runningChangeRef.current = props.onRunningChange
  /** 回合结束/停跑时清该会话残留 pending；主进程负责真正移除并广播。 */
  const clearPendingRef = useRef<() => void>(() => {})
  clearPendingRef.current = () => {
    if (sessionId === null) return
    void bridge?.clearSessionPending?.(sessionId)
  }

  useEffect(() => {
    const off = bridge?.onStreamFrame?.((frameStreamId, frame) => {
      const bookkeeping = streamStateRef.current
      if (frameStreamId !== bookkeeping.streamId) {
        // 流标识比首批帧晚到：先缓存，等上层把 streamId 传下来再补折叠。
        if (bookkeeping.streamId === null && bookkeeping.buffered.length < MAX_BUFFERED_FRAMES) {
          bookkeeping.buffered.push({ streamId: frameStreamId, frame })
        }
        return
      }
      actorRef.send({ type: 'STREAM_FRAME', frame, streamId: frameStreamId })
    })
    return () => { off?.() }
  }, [actorRef, bridge])

  useEffect(() => {
    const bookkeeping = streamStateRef.current
    bookkeeping.streamId = streamId ?? null
    if (streamId === null || streamId === undefined) return
    const buffered = bookkeeping.buffered
    bookkeeping.buffered = []
    for (const entry of buffered) {
      if (entry.streamId === streamId) {
        actorRef.send({ type: 'STREAM_FRAME', frame: entry.frame, replay: true, streamId: entry.streamId })
      }
    }
  }, [actorRef, streamId])

  /**
   * 唯一的回合同步：新的一轮只重置过程面板展开态，回合事实由状态机重建；
   * 轮次被撤回（发送失败）时同一个事件会让状态机丢弃临时上下文。
   */
  useEffect(() => {
    if (turn === undefined) {
      actorRef.send({ type: 'SYNC_TURN' })
      return
    }
    setProcessOpen(null)
    // 新轮重新从「自动展开」开始；上一轮用户收起的选择不带进下一轮。
    setTaskOpen({})
    actorRef.send({ type: 'SYNC_TURN', turn })
  }, [actorRef, turn])

  useEffect(() => {
    const off = bridge?.onEvent?.((event: HostEvent) => {
      const first = event.args[0]
      const running = event.args[1]
      if (event.name !== 'api-session/status' || first !== sessionId || typeof running !== 'boolean') return
      actorRef.send({ type: 'HOST_STATUS', running })
    })
    return () => { off?.() }
  }, [actorRef, bridge, sessionId])

  useEffect(() => {
    if (bridge === undefined) return undefined
    return pendingStore.getState().bindBridge(bridge)
  }, [bridge, pendingStore])

  // 单调计数器驱动跨组件副作用；初值 0 是「还没有发生过」，直接跳过。
  // 一次订阅同时看回合完成、预览、清 pending 与运行态四个信号，只在值变化时分别转发。
  useEffect(() => {
    const initial = actorRef.getSnapshot()
    let completed = initial.context.completedSeq
    let preview = initial.context.previewSeq
    let clearPending = initial.context.clearPendingSeq
    let running = !initial.matches('idle')
    runningChangeRef.current?.(running)
    const subscription = actorRef.subscribe((next) => {
      const nextCompleted = next.context.completedSeq
      if (nextCompleted !== completed && nextCompleted !== 0) stageCompleteRef.current()
      const nextPreview = next.context.previewSeq
      if (nextPreview !== preview && nextPreview !== 0) stagePreviewRef.current?.()
      const nextClearPending = next.context.clearPendingSeq
      if (nextClearPending !== clearPending && nextClearPending !== 0) clearPendingRef.current()
      const nextRunning = !next.matches('idle')
      if (nextRunning !== running) runningChangeRef.current?.(nextRunning)
      completed = nextCompleted
      preview = nextPreview
      clearPending = nextClearPending
      running = nextRunning
    })
    return () => { subscription.unsubscribe() }
  }, [actorRef])

  const pending = useMemo(
    () => pendingSnapshots.flatMap(item =>
      interactionOf(item.name, item.clientId, item.eventId, item.request, item.agentId) ?? []),
    [pendingSnapshots],
  )
  const mine = sessionId === null ? [] : pendingForSession(pending, sessionId)
  const questions = mine.filter(item => item.kind === 'question')
  const currentTurn = echo ?? turn
  const turnAnchors = currentTurn === undefined ? [] : currentTurn.anchors
  const hasTurn = currentTurn !== undefined && (currentTurn.instruction.trim() !== '' || turnAnchors.length > 0)
  const activity = applying ? activityOf(feed, t) : ''
  const streamText = applying ? streamingTextOf(feed) : ''
  const runningProcessCount = applying ? processStepCountOf(feed.trail, feed.reasoning ?? '') : 0
  const runningProcessOpen = processOpen === 'running'

  const answer = async (interaction: PendingInteraction, outcome: EventOutcome): Promise<AnswerResult> => {
    if (bridge?.eventResult === undefined) return { ok: false, message: t('studio.answerUnavailable') }
    try {
      await bridge.eventResult(interaction.clientId, interaction.eventId, outcome)
      // 主进程会在回执成功后 resolve 权威快照并广播；这里不本地删，避免双源。
      return { ok: true }
    } catch (cause: unknown) {
      return { ok: false, message: cause instanceof Error ? cause.message : String(cause) }
    }
  }

  const latestSettled = rounds.length === 0 ? undefined : rounds[rounds.length - 1]

  return (
    <section className="studio-thread" data-testid="studio-thread">
      {rounds.map((round) => {
        const failed = round.error !== undefined && round.error !== ''
        const isLatest = round === latestSettled
        const hasChangeCard = isLatest && props.changeCard !== undefined && props.changeCard !== null
        // 既没有错误、也没有助手正文与暂存改动，耗时还是 0s：多半是没跑到模型就结束了。
        const emptyResult = !failed && round.reply === '' && round.seconds === 0 && !hasChangeCard
        const processKey = String(round.sentAt)
        const processCount = processStepCountOf(round.trail, round.reasoning ?? '')
        const processExpanded = processOpen === processKey
        return (
          <div key={round.sentAt} className="studio-round" data-testid="studio-round" data-sent-at={round.sentAt}>
            <UserTurn instruction={round.instruction} anchors={round.anchors} onFocusAnchor={props.onFocusAnchor} />
            <div className="studio-turn-done" data-testid="studio-turn-done" data-failed={failed ? 'true' : undefined}>
              <div className="studio-turn-done-head">
                <span
                  className="studio-turn-badge"
                  data-testid={failed ? 'studio-turn-error-badge' : 'studio-turn-collapsed'}
                  style={failed ? { color: 'var(--danger)' } : undefined}
                >
                  {failed ? t('studio.turnFailed') : t('studio.turnDone', { seconds: round.seconds })}
                </span>
                {processCount > 0 && (
                  <ProcessToggle
                    count={processCount}
                    open={processExpanded}
                    t={t}
                    onToggle={() => { setProcessOpen(current => (current === processKey ? null : processKey)) }}
                  />
                )}
              </div>
              {round.todos !== undefined && (
                <StudioTaskCard
                  todos={round.todos}
                  open={taskOpen[processKey] ?? false}
                  live={false}
                  onToggle={() => {
                    setTaskOpen(current => ({ ...current, [processKey]: !(current[processKey] ?? false) }))
                  }}
                  t={t}
                />
              )}
              {processExpanded && (
                <TurnProcessPanel trail={round.trail} reasoning={round.reasoning ?? ''} t={t} />
              )}
              {failed && (
                <p className="studio-turn-brief" data-testid="studio-turn-error-detail" style={{ color: 'var(--danger)' }}>
                  {round.error}
                </p>
              )}
              {!failed && round.reply !== '' && (
                <div className="studio-turn-brief" data-testid="studio-turn-brief">{renderMarkdown(round.reply)}</div>
              )}
              {emptyResult && (
                <p className="studio-turn-brief" data-testid="studio-turn-empty-result" style={{ color: 'var(--warning)' }}>
                  {t('studio.turnEmptyResult')}
                </p>
              )}
            </div>
            {isLatest && props.changeCard !== undefined && props.changeCard !== null && (
              <div className="studio-round-card" data-testid="studio-round-card">{props.changeCard}</div>
            )}
          </div>
        )
      })}
      {applying && currentTurn !== undefined && hasTurn && (
        <UserTurn instruction={currentTurn.instruction} anchors={turnAnchors} onFocusAnchor={props.onFocusAnchor} />
      )}
      {/* 提问卡跟在当前轮指令之后：新一轮的提问不能跑到旧对话上方。 */}
      {questions.map(interaction => (
        <QuestionCard
          key={interaction.id}
          t={t}
          interaction={interaction}
          onAnswer={answer}
          value={drafts[interaction.id]}
          onChange={(next) => { setDrafts(current => ({ ...current, [interaction.id]: next })) }}
        />
      ))}
      {/* 任务卡排在提问卡之后、当前操作与耗时之前：先让用户确认范围，再看本轮进度。 */}
      {applying && (
        <StudioTaskCard
          todos={todos}
          open={taskOpen.running ?? true}
          live
          onToggle={() => { setTaskOpen(current => ({ ...current, running: !(current.running ?? true) })) }}
          t={t}
        />
      )}
      {applying && (
        <div className="studio-turn-progress" data-testid="studio-turn-running" role="status">
          <span className="studio-turn-progress-bar" aria-hidden="true" />
          <span className="studio-turn-progress-text">{t('studio.turnApplying')}</span>
          {(activity !== '' || runningProcessCount > 0) && (
            <div className="studio-turn-activity-row">
              <span className="studio-turn-activity" data-testid="studio-turn-activity">{activity}</span>
              {runningProcessCount > 0 && (
                <ProcessToggle
                  count={runningProcessCount}
                  open={runningProcessOpen}
                  t={t}
                  onToggle={() => { setProcessOpen(current => (current === 'running' ? null : 'running')) }}
                />
              )}
            </div>
          )}
          {runningProcessOpen && (
            <TurnProcessPanel trail={feed.trail} reasoning={feed.reasoning ?? ''} t={t} />
          )}
          {streamText !== '' && (
            <p className="studio-turn-live-text" data-testid="studio-turn-live-text">{streamText}</p>
          )}
        </div>
      )}
      {!applying && rounds.length === 0 && !hasTurn && questions.length === 0 && (
        <p className="studio-thread-empty" data-testid="studio-thread-empty">{t('studio.threadEmpty')}</p>
      )}
    </section>
  )
}

/**
 * 一轮用户意见：整体指令与逐锚点要求。历史轮与正在跑的轮共用同一外观。
 * @param props - 用户指令与点选锚点。
 * @returns 用户气泡；指令与锚点都为空时不渲染。
 */
function UserTurn(props: {
  readonly instruction: string
  readonly anchors: readonly StudioAnchorDraft[]
  readonly onFocusAnchor?: ((domPath: string, pageId?: string) => void) | undefined
}): JSX.Element | null {
  const instruction = props.instruction.trim()
  if (instruction === '' && props.anchors.length === 0) return null
  return (
    <div className="studio-user-turn" data-testid="studio-user-turn">
      {instruction !== '' && (
        <p className="studio-user-instruction" data-testid="studio-user-instruction">{instruction}</p>
      )}
      {props.anchors.length > 0 && (
        <ul className="studio-user-anchors" data-testid="studio-user-anchors">
          {props.anchors.map((anchor, index) => {
            const label = `#${String(index + 1)} ${anchor.label === undefined || anchor.label === '' ? anchor.domPath : anchor.label}`
            return (
              <li key={anchor.domPath} className="studio-user-anchor" data-dom-path={anchor.domPath}>
                <button
                  type="button"
                  className="studio-user-anchor-label"
                  data-testid="studio-user-anchor-label"
                  title={label}
                  onClick={() => {
                    props.onFocusAnchor?.(anchor.domPath, anchor.pageId === undefined || anchor.pageId === '' ? undefined : anchor.pageId)
                  }}
                >
                  {label}
                </button>
                {(anchor.note ?? '').trim() !== '' && (
                  <span className="studio-user-anchor-note" data-testid="studio-user-anchor-note">{anchor.note?.trim()}</span>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
