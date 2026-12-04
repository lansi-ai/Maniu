/**
 * 协作流：在当前 maniu-prototype 会话的只读镜像上跟踪回合进度，
 * 并在流内回答提问。不打开全局任务浮卡，也不改会话归属。
 */

import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import type { JSX, ReactNode } from 'react'
import type { HostEvent, PendingInteractionSnapshot, StreamFrame } from '@maniu/desktop/contract'
import { ListTree } from 'lucide-react'
import type { EventOutcome } from '../contract.ts'
import { interactionOf, pendingForSession, type PendingInteraction, type QuestionDrafts } from '../chat/pending.ts'
import type { Translate } from '../locale.ts'
import { renderMarkdown } from '../markdown/markdown.tsx'
import { QuestionCard, type AnswerResult } from '../shell/pending-cards.tsx'
import { emptyOpLiveFeed, foldOpLiveFrame, type OpLiveFeed, type OpLiveTrailItem } from '../shell/op-live-feed.ts'
import { actionOfFrame, chatReducer, emptyChat, resultOutput, type ChatRow } from '../store.ts'
import type { StudioAnchorDraft } from './anchor-composer.tsx'
import type { StudioBridge } from './bridge.ts'

/** 流标识比首批帧晚到时先缓存的帧数上限；超出即丢弃最旧的，只影响已过期进度。 */
const MAX_BUFFERED_FRAMES = 400

/** 单行提示的字符上限。 */
const ACTIVITY_LIMIT = 140

/** 本轮已发出的一轮意见；发出去就先回显，不等宿主回执。 */
export interface StudioTurnEcho {
  readonly instruction: string
  readonly anchors: readonly StudioAnchorDraft[]
  /** 发出这一轮的本机时间戳，用于和暂存 createdAt、回合结束帧对齐。 */
  readonly sentAt: number
}

/** 一轮已经收束的协作轮次：用户说了什么、助手回了什么、耗时多久。 */
export interface StudioSettledRound {
  readonly instruction: string
  readonly anchors: readonly StudioAnchorDraft[]
  /** 与 {@link StudioTurnEcho.sentAt} 同值，作历史列表的键。 */
  readonly sentAt: number
  readonly seconds: number
  /** 助手正文摘要；模型没有文字回复时为空串。 */
  readonly reply: string
  /** 本轮失败原因；只有模型/宿主报错时存在，存在即不再显示「已完成」。 */
  readonly error?: string
  /** 本轮的工具步骤轨迹；结束后仍可展开查看。 */
  readonly trail?: readonly OpLiveTrailItem[] | undefined
  /** 本轮思考过程；结束后仍可展开查看。 */
  readonly reasoning?: string | undefined
}

/** 补放缓冲帧时的选项：历史帧只重建对话，不参与本轮起止判定。 */
interface ApplyFrameOptions {
  readonly replay?: boolean
}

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 去掉 ``` 代码块（多半是整段 HTML），只留能读的人话。
 * @param text - 原始正文或思考摘要。
 * @returns 折叠代码块后的文本。
 */
export function humanTextOf(text: string): string {
  return text
    .replace(/```[\s\S]*?(?:```|$)/gu, ' ')
    .replace(/[ \t]+/gu, ' ')
    .replace(/\n{3,}/gu, '\n\n')
    .trim()
}

/**
 * 压成一行并按上限截断，供单行进度提示使用。
 * @param text - 原始文本。
 * @param limit - 字符上限。
 * @returns 单行短文本。
 */
export function oneLineOf(text: string, limit = ACTIVITY_LIMIT): string {
  const compact = text.replace(/\s+/gu, ' ').trim()
  return compact.length > limit ? `${compact.slice(0, limit)}…` : compact
}

/**
 * 取最近一条助手正文的摘要；只留一行，避免把整段 HTML 源码刷进流里。
 * @param rows - 折叠后的聊天行。
 * @returns 摘要文本；没有正文时为空串。
 */
export function briefOf(rows: readonly ChatRow[]): string {
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]
    if (row === undefined || row.kind !== 'assistant') continue
    const text = oneLineOf(humanTextOf(row.text))
    if (text === '') continue
    return text
  }
  return ''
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

/** 一条流里是否是活着的回合事件（不是开场快照里的历史回合）。 */
function isLiveTurnEvent(value: unknown, type: 'turn/start' | 'turn/end'): boolean {
  return isRecord(value)
    && value.type === 'event'
    && isRecord(value.event)
    && value.event.type === type
}

/** 宿主回合事件里的真实回合号；缺失或非法值返回 null。 */
function turnNumberOf(value: unknown): number | null {
  if (!isRecord(value) || !isRecord(value.event)) return null
  const data = isRecord(value.event.data) ? value.event.data : undefined
  const turn = data?.turn
  return typeof turn === 'number' && Number.isFinite(turn) ? turn : null
}

/** 工具调用帧里的 callId 与工具名；tool/result 只带 callId，靠它关联回工具。 */
function toolCallOf(value: unknown): { readonly callId: string; readonly name: string } | undefined {
  if (!isRecord(value) || value.type !== 'event' || !isRecord(value.event)) return undefined
  if (value.event.type !== 'tool/call') return undefined
  const data = isRecord(value.event.data) ? value.event.data : undefined
  const callId = data !== undefined && typeof data.callId === 'string' ? data.callId : ''
  const name = data !== undefined && typeof data.name === 'string' ? data.name : ''
  return callId === '' || name === '' ? undefined : { callId, name }
}

/** 一次 `tool/result` 是否是 `prototype_stage` 的成功结果（结果 JSON 的 ok:true）。 */
function isPrototypeStageSuccess(value: unknown, toolNames: ReadonlyMap<string, string>): boolean {
  if (!isRecord(value) || value.type !== 'event' || !isRecord(value.event)) return false
  if (value.event.type !== 'tool/result') return false
  const data = isRecord(value.event.data) ? value.event.data : undefined
  const message = data !== undefined && isRecord(data.message) ? data.message : undefined
  if (message === undefined || message.isError === true) return false
  const callId = typeof message.toolCallId === 'string' ? message.toolCallId : ''
  if (callId === '' || toolNames.get(callId) !== 'prototype_stage') return false
  const text = resultOutput(message.content).trim()
  if (text === '') return false
  try {
    const parsed: unknown = JSON.parse(text)
    return isRecord(parsed) && parsed.ok === true
  } catch {
    return false
  }
}

/** 宿主事件帧自带的 epoch 毫秒时间戳；快照、历史记录或非法值返回 undefined。 */
function eventTimeOf(value: unknown): number | undefined {
  if (!isRecord(value) || value.type !== 'event' || !isRecord(value.event)) return undefined
  const time = value.event.time
  return typeof time === 'number' && Number.isFinite(time) && time > 0 ? time : undefined
}

/** 从错误载荷里取一行可读文案；兼容字符串、宿主失败字段与事件 data。 */
function failureTextOf(value: unknown): string {
  if (typeof value === 'string') return oneLineOf(value)
  if (!isRecord(value)) return ''
  for (const key of ['message', 'reason', 'code'] as const) {
    const text = value[key]
    if (typeof text === 'string' && text.trim() !== '') return oneLineOf(text)
  }
  return ''
}

/**
 * 一帧是否报告本轮失败：`error`/`turn/error` 物品帧，或带错误原因的 `turn/end`。
 * @param value - 宿主流帧的 `frame.value`。
 * @returns 展示用错误文案；不是失败帧时为空串。
 */
function turnFailureOf(value: unknown): string {
  if (!isRecord(value)) return ''
  if (value.type === 'error' || value.type === 'turn/error') {
    const event = isRecord(value.event) ? value.event : value
    const data = isRecord(event.data) ? event.data : undefined
    return failureTextOf(event.error)
      || (data === undefined ? '' : failureTextOf(data.error) || failureTextOf(data))
      || failureTextOf(event)
  }
  if (!isLiveTurnEvent(value, 'turn/end')) return ''
  const event = isRecord(value.event) ? value.event : {}
  const data = isRecord(event.data) ? event.data : undefined
  const explicit = data === undefined
    ? ''
    : failureTextOf(data.error) || failureTextOf(data.message)
  if (explicit !== '') return explicit
  const reason = data !== undefined && isRecord(data.reason) ? data.reason : undefined
  if (reason === undefined) return ''
  const kind = typeof reason.kind === 'string' ? reason.kind : ''
  // completed 是唯一正常收束；aborted/forked 是主动取消或种子收尾，不当成失败。
  if (kind === 'completed' || kind === 'aborted' || kind === 'forked') return ''
  return failureTextOf(reason.error) || failureTextOf(reason)
}

/**
 * 画协作流：运行进度、完成摘要与会话内提问卡。
 * @param props - 词典、宿主桥、会话号、跟随流与回合完成回调。
 * @returns 协作流。
 */
export function CoDesignThread(props: CoDesignThreadProps): JSX.Element {
  const { t, bridge, sessionId, streamId, onStageComplete, turn } = props
  const [chat, dispatch] = useReducer(chatReducer, emptyChat)
  const [feed, setFeed] = useState<OpLiveFeed>(() => emptyOpLiveFeed())
  /** 结算时读最新过程快照：settle 在效果里触发，渲染期同步 ref 才能拿到本轮工具轨迹。 */
  const feedRef = useRef(feed)
  feedRef.current = feed
  /** 展开中的过程面板：`running` 表示本轮正在跑，其余键是已收束轮次的 sentAt。 */
  const [processOpen, setProcessOpen] = useState<string | null>(null)
  const [pendingSnapshots, setPendingSnapshots] = useState<readonly PendingInteractionSnapshot[]>([])
  /** 草稿按交互 id 存在流组件里：流每帧重渲染（计时、进度）也不会丢用户填了一半的答案。 */
  const [drafts, setDrafts] = useState<Readonly<Record<string, QuestionDrafts>>>({})
  const [eventRunning, setEventRunning] = useState(false)
  /** 已收束的回合时间戳；`turn.sentAt` 大于它才算本轮仍在等待。 */
  const [settledAt, setSettledAt] = useState(0)
  /** 本回合在流里看到的回合开始/结束时间；开场快照里的历史回合不算。 */
  const [turnStartAt, setTurnStartAt] = useState(0)
  const [turnEndAt, setTurnEndAt] = useState(0)
  /** 已收束的轮次按发出顺序累积：每轮都有用户气泡、助手回复与耗时角标。 */
  const [rounds, setRounds] = useState<readonly StudioSettledRound[]>([])
  const streamIdRef = useRef<string | null>(streamId ?? null)
  const bufferedFramesRef = useRef<Array<{ readonly streamId: string; readonly frame: StreamFrame }>>([])
  const startedRef = useRef<number | null>(null)
  /** 宿主最近一次报运行中的时刻；只有它不早于本轮 sentAt，停跑才算本轮结束。 */
  const runningSinceRef = useRef(0)
  const settledRef = useRef(0)
  const briefRef = useRef('')
  /** 本回合流式写出的助手正文；回合收束时 chat 行还没落行，它兜底成回复气泡。 */
  const liveReplyRef = useRef('')
  const lastTurnRef = useRef<StudioTurnEcho | undefined>(undefined)
  /** 本轮的失败原因；settle 时写进 round.error。 */
  const turnErrorRef = useRef('')
  /** 本回合在流里看到的真实回合号；只有与它一致的 turn/end 才算本轮结束。 */
  const activeTurnNumberRef = useRef<number | null>(null)
  /** 本回合工具调用名，按 callId 索引：`tool/result` 只带 callId，靠它关联回工具。 */
  const toolNamesRef = useRef<Map<string, string>>(new Map())
  /** 已触发过静默预览刷新的一轮 sentAt；每轮最多一次。 */
  const previewedSentAtRef = useRef(0)
  /** 当前轮次的发出时刻；渲染期同步，避免流回调闭包读到上一轮的值。 */
  const activeSentAtRef = useRef(0)
  const translateRef = useRef(t)
  translateRef.current = t
  const stageCompleteRef = useRef(onStageComplete)
  stageCompleteRef.current = onStageComplete
  const stagePreviewRef = useRef(props.onStagePreview)
  stagePreviewRef.current = props.onStagePreview
  const runningChangeRef = useRef(props.onRunningChange)
  runningChangeRef.current = props.onRunningChange
  /** 回合结束/停跑时清该会话残留 pending；主进程负责真正移除并广播。 */
  const clearSessionPending = useCallback((): void => {
    if (sessionId === null) return
    void bridge?.clearSessionPending?.(sessionId)
  }, [bridge, sessionId])
  const clearSessionPendingRef = useRef(clearSessionPending)
  clearSessionPendingRef.current = clearSessionPending

  const applying = turn !== undefined && turn.sentAt > settledAt
  const activeSentAt = turn === undefined ? 0 : turn.sentAt
  activeSentAtRef.current = activeSentAt

  /** 记下本轮的失败原因；没有具体文案时用一句兜底提示，保证错误轮不再显示完成。 */
  const recordTurnFailure = useCallback((text: string): void => {
    if (activeSentAtRef.current <= 0) return
    const detail = text.trim()
    turnErrorRef.current = detail !== '' ? detail : translateRef.current('studio.turnErrorUnknown')
  }, [])

  /** 结束本轮等待：把这一轮连同助手回复收进历史，放行发送入口，并让上层刷新暂存与画布。 */
  const settle = useCallback((): void => {
    const active = lastTurnRef.current
    if (active === undefined || settledRef.current >= active.sentAt) return
    settledRef.current = active.sentAt
    const start = startedRef.current
    startedRef.current = null
    const seconds = start === null ? 0 : Math.max(0, Math.round((Date.now() - start) / 1000))
    // chat 行要等下一帧才落行；回复优先取已落行的摘要，否则用本轮流式正文。
    const reply = briefRef.current !== '' ? briefRef.current : liveReplyRef.current.trim()
    const error = turnErrorRef.current
    const snapshot = feedRef.current
    const trail = snapshot.trail ?? []
    const reasoning = snapshot.reasoning ?? ''
    setSettledAt(active.sentAt)
    setRounds(current => [
      ...current.filter(round => round.sentAt !== active.sentAt),
      {
        instruction: active.instruction,
        anchors: active.anchors,
        sentAt: active.sentAt,
        seconds,
        reply,
        ...(error === '' ? {} : { error }),
        ...(trail.length === 0 ? {} : { trail }),
        ...(reasoning === '' ? {} : { reasoning }),
      },
    ])
    stageCompleteRef.current()
  }, [])

  const applyFrame = useCallback((frame: StreamFrame, options: ApplyFrameOptions = {}): void => {
    const replay = options.replay === true
    if (frame.kind === 'error') {
      // 补放的旧帧只说明历史通道状态，不能把错误算到当前这一轮头上。
      if (replay || activeSentAtRef.current <= 0) return
      recordTurnFailure(failureTextOf(frame.error))
      settle()
      return
    }
    if (frame.kind !== 'item') return
    const sentAt = activeSentAtRef.current
    const eventTime = eventTimeOf(frame.value)
    // 补放帧、本轮尚未发出时到达的帧、以及事件时间早于本轮发出时刻的帧都只重建历史，
    // 绝不更新本轮起止时刻：否则开场快照里的历史 turn/start、turn/end 会让新轮次瞬间完成。
    const live = !replay
      && sentAt > 0
      && (eventTime === undefined || eventTime >= sentAt)
    if (live) {
      if (isLiveTurnEvent(frame.value, 'turn/start')) {
        setTurnStartAt(eventTime ?? Date.now())
        const turnNumber = turnNumberOf(frame.value)
        if (turnNumber !== null) activeTurnNumberRef.current = turnNumber
      } else if (isLiveTurnEvent(frame.value, 'turn/end')) {
        // 只认本回合真实回合号的结束帧：上一轮尾巴或排队前的旧回执不能提前收束新一轮。
        const activeTurnNumber = activeTurnNumberRef.current
        if (activeTurnNumber !== null && turnNumberOf(frame.value) === activeTurnNumber) {
          setTurnEndAt(eventTime ?? Date.now())
          clearSessionPendingRef.current()
          const failure = turnFailureOf(frame.value)
          if (failure !== '') {
            recordTurnFailure(failure)
            settle()
          }
        }
      } else {
        const failure = turnFailureOf(frame.value)
        if (failure !== '') {
          recordTurnFailure(failure)
          settle()
        }
      }
    }
    const action = actionOfFrame(frame.value)
    if (action !== undefined) dispatch(action)
    // 工具名按 callId 记账；随后的 tool/result 只带 callId，靠这里关联回工具。
    const call = toolCallOf(frame.value)
    if (call !== undefined) toolNamesRef.current.set(call.callId, call.name)
    // 运行期收到 prototype_stage 成功结果：只静默刷新一次画布，不收束回合、不放开发送。
    if (live && isPrototypeStageSuccess(frame.value, toolNamesRef.current)
      && previewedSentAtRef.current !== sentAt) {
      previewedSentAtRef.current = sentAt
      stagePreviewRef.current?.()
    }
    // 进度快照属于当前运行态，历史补放不覆盖它，免得上一轮的工具行和正文漏进本轮。
    if (!replay) setFeed(current => foldOpLiveFrame(current, frame.value))
  }, [recordTurnFailure, settle])

  useEffect(() => {
    const off = bridge?.onStreamFrame?.((frameStreamId, frame) => {
      if (frameStreamId !== streamIdRef.current) {
        // 流标识比首批帧晚到：先缓存，等上层把 streamId 传下来再补折叠。
        if (streamIdRef.current === null && bufferedFramesRef.current.length < MAX_BUFFERED_FRAMES) {
          bufferedFramesRef.current.push({ streamId: frameStreamId, frame })
        }
        return
      }
      applyFrame(frame)
    })
    return () => { off?.() }
  }, [bridge, applyFrame])

  useEffect(() => {
    streamIdRef.current = streamId ?? null
    if (streamId === null || streamId === undefined) return
    const buffered = bufferedFramesRef.current
    bufferedFramesRef.current = []
    for (const entry of buffered) {
      if (entry.streamId === streamId) applyFrame(entry.frame, { replay: true })
    }
  }, [streamId, applyFrame])

  useEffect(() => {
    if (turn === undefined || turn === lastTurnRef.current) return
    lastTurnRef.current = turn
    startedRef.current = Date.now()
    briefRef.current = ''
    liveReplyRef.current = ''
    runningSinceRef.current = 0
    turnErrorRef.current = ''
    toolNamesRef.current.clear()
    previewedSentAtRef.current = 0
    // 上一轮的回合开始/结束时刻不能算到新一轮头上，否则会立刻误判本轮已结束。
    setTurnStartAt(0)
    setTurnEndAt(0)
    // 新的一轮不继承上一轮的过程快照：活动行与流式正文都从空白开始。
    setFeed(emptyOpLiveFeed())
    setProcessOpen(null)
  }, [turn])

  /** 新发出的一轮还没看到自己的 turn/start，先清空回合号，上一轮的尾巴不能算到本轮。 */
  useEffect(() => {
    activeTurnNumberRef.current = null
  }, [activeSentAt])

  useEffect(() => {
    const text = humanTextOf(feed.snippet).trim()
    if (text !== '') liveReplyRef.current = text
  }, [feed])

  /** 保障 1：本轮发出后宿主报过运行中，再回到 false 就结束等待；没见到本轮回合号时先不结论。 */
  useEffect(() => {
    if (!applying || eventRunning) return
    if (activeTurnNumberRef.current === null) return
    if (runningSinceRef.current >= activeSentAt) settle()
  }, [applying, activeSentAt, eventRunning, settle])

  /** 保障 2：流里先看到本回合的 turn/start，再看到 turn/end。 */
  useEffect(() => {
    if (applying && turnStartAt >= activeSentAt && turnEndAt >= activeSentAt) settle()
  }, [applying, activeSentAt, turnStartAt, turnEndAt, settle])

  /** 宿主报告本回合从运行中回落后清掉该会话残留 pending；turn/end 已在帧里清过一次。 */
  useEffect(() => {
    if (eventRunning || activeSentAt <= 0 || runningSinceRef.current < activeSentAt) return
    clearSessionPending()
  }, [activeSentAt, clearSessionPending, eventRunning])

  useEffect(() => {
    const off = bridge?.onEvent?.((event: HostEvent) => {
      const first = event.args[0]
      const running = event.args[1]
      if (event.name !== 'api-session/status' || first !== sessionId || typeof running !== 'boolean') return
      if (running) {
        // 只记本回合发出之后的那次运行中：排队时上一轮还在跑，它的回执不能算到本轮头上。
        runningSinceRef.current = Date.now()
      }
      setEventRunning(running)
    })
    return () => { off?.() }
  }, [bridge, sessionId])

  /** pending 只消费主进程权威快照：首次拉取 + 变化广播，不在本组件本地增删。 */
  useEffect(() => {
    const off = bridge?.onPendingInteractions?.((items) => { setPendingSnapshots(items) })
    let active = true
    void bridge?.getPendingInteractions?.()
      .then((items) => { if (active) setPendingSnapshots(items) })
      .catch(() => undefined)
    return () => {
      active = false
      off?.()
    }
  }, [bridge])

  const nextBrief = briefOf(chat.rows)

  useEffect(() => {
    if (nextBrief !== '') briefRef.current = nextBrief
  }, [nextBrief])

  useEffect(() => {
    runningChangeRef.current?.(applying)
  }, [applying])

  const pending = useMemo(
    () => pendingSnapshots.flatMap(item =>
      interactionOf(item.name, item.clientId, item.eventId, item.request, item.agentId) ?? []),
    [pendingSnapshots],
  )
  const mine = sessionId === null ? [] : pendingForSession(pending, sessionId)
  const questions = mine.filter(item => item.kind === 'question')
  const turnAnchors = turn === undefined ? [] : turn.anchors
  const hasTurn = turn !== undefined && (turn.instruction.trim() !== '' || turnAnchors.length > 0)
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
      {applying && hasTurn && (
        <UserTurn instruction={turn.instruction} anchors={turnAnchors} onFocusAnchor={props.onFocusAnchor} />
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
