/**
 * 协作流状态机：把「发出指令 → 回合开始 → 运行 → 收束」的时序收敛成显式拓扑。
 *
 * 迟到帧、乱序帧与断流兜底都在这里判定，组件只负责渲染并把宿主事件转发进来。
 * 同一套工具函数既服务状态机也对外导出，避免流组件里维护第二份语义。
 */

import type { StreamFrame } from '@maniu/desktop/contract'
import { assign, setup } from 'xstate'
import { emptyOpLiveFeed, foldOpLiveFrame, type OpLiveFeed, type OpLiveTrailItem } from '../shell/op-live-feed.ts'
import { actionOfFrame, chatReducer, emptyChat, resultOutput } from '../store.ts'
import type { ChatRow, ChatState } from '../store.ts'
import type { StudioAnchorDraft } from './anchor-composer.tsx'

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

/** 状态机上下文：一轮回合的全部时序事实都在这里，只通过 {@link assign} 更新。 */
export interface CoDesignContext {
  /** 跟随流折叠出的对话主链。 */
  readonly chat: ChatState
  /** 本轮回显；`turn/start` 先到时为 null，等上层补齐指令。 */
  readonly echo: StudioTurnEcho | null
  /** 本轮真实回合号；收束后保留，用于隔离迟到的旧回合帧。 */
  readonly turnNumber: number | null
  /** 本轮起算时刻，用于耗时角标。 */
  readonly startedAt: number
  /** 本轮开始时的历史行数；收束时只看其后新增的正文。 */
  readonly baseChatRowCount: number
  /** 本轮实时过程快照。 */
  readonly feed: OpLiveFeed
  /** 本回合工具调用名，按 callId 索引：`tool/result` 只带 callId。 */
  readonly toolNames: ReadonlyMap<string, string>
  /** 本轮流式写出的助手正文；回合收束时 chat 行还没落行，它兜底成回复。 */
  readonly liveReply: string
  /** 本轮失败原因。 */
  readonly error: string
  /** 本轮是否已触发过静默预览刷新；每轮最多一次。 */
  readonly previewed: boolean
  /** 本轮是否见过宿主报运行中；只有见过才允许停跑收束。 */
  readonly sawHostRunning: boolean
  /** 已触发静默预览刷新那一轮的发出时刻。 */
  readonly previewedSentAt: number
  /** 已收束的轮次，按发出顺序累积。 */
  readonly rounds: readonly StudioSettledRound[]
  /** 先收束、后补指令的轮次；上层 `SYNC_TURN` 一到就并回历史。 */
  readonly unclaimedSettled: StudioSettledRound | null
  /** 最近一次被接受的发出时刻；挡住同一轮的重复回显。 */
  readonly lastSubmittedSentAt: number
  /** 最近一次收束的回合号；旧回合的迟到帧据此忽略。 */
  readonly lastClosedTurnNumber: number | null
  /** 单调完成计数，驱动上层的暂存刷新副作用。 */
  readonly completedSeq: number
  /** 单调预览计数，驱动上层的画布预览副作用。 */
  readonly previewSeq: number
  /** 单调清理计数，驱动清该会话残留 pending 的副作用。 */
  readonly clearPendingSeq: number
  /** 最近一次处理事件的时间戳。 */
  readonly now: number
}

/** 协作流事件；`at` 允许测试注入可控时间，缺省取本机时间。 */
export type CoDesignEvent =
  | { readonly type: 'SYNC_TURN'; readonly turn?: StudioTurnEcho | undefined; readonly at?: number | undefined }
  | { readonly type: 'STREAM_FRAME'; readonly frame: StreamFrame; readonly replay?: boolean | undefined; readonly at?: number | undefined }
  | { readonly type: 'HOST_STATUS'; readonly running: boolean; readonly at?: number | undefined }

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

/** 整条流级错误帧的失败文案；`RemoteFailure` 必带 message/code。 */
function streamFailureOf(frame: StreamFrame): string | undefined {
  if (frame.kind === 'error') return failureTextOf(frame.error) || undefined
  if (frame.kind !== 'item') return undefined
  // 回合结束帧的失败由 turn/end 分支自己判断：旧回合的结束不能收束新一轮。
  if (isLiveTurnEvent(frame.value, 'turn/end')) return undefined
  const text = turnFailureOf(frame.value)
  return text === '' ? undefined : text
}

/** 把事件时间戳取成可控的毫秒值。 */
function atOf(event: CoDesignEvent): number {
  return typeof event.at === 'number' && Number.isFinite(event.at) ? event.at : Date.now()
}

/** 只折叠对话主链；补放帧与非本轮实时帧都走这里。 */
function foldChat(chat: ChatState, value: unknown): ChatState {
  const action = actionOfFrame(value)
  return action === undefined ? chat : chatReducer(chat, action)
}

/** 记下本帧的工具名；没有 `tool/call` 时原样返回。 */
function toolNamesWith(toolNames: ReadonlyMap<string, string>, value: unknown): ReadonlyMap<string, string> {
  const call = toolCallOf(value)
  if (call === undefined) return toolNames
  const next = new Map(toolNames)
  next.set(call.callId, call.name)
  return next
}

/** 普通实时事件帧：推进对话、过程快照、工具名与流式正文，并在首次成功暂存时申请一次预览。 */
function liveFrameContext(context: CoDesignContext, value: unknown, now: number): Partial<CoDesignContext> {
  const toolNames = toolNamesWith(context.toolNames, value)
  const feed = foldOpLiveFrame(context.feed, value, now)
  const live = humanTextOf(feed.snippet).trim()
  const preview = !context.previewed && isPrototypeStageSuccess(value, toolNames)
  return {
    chat: foldChat(context.chat, value),
    toolNames,
    feed,
    ...(live === '' ? {} : { liveReply: live }),
    ...(preview
      ? {
        previewed: true,
        previewedSentAt: context.echo?.sentAt ?? context.lastSubmittedSentAt,
        previewSeq: context.previewSeq + 1,
      }
      : {}),
    now,
  }
}

/** 收束本轮：写历史、推进计数的统一出口。 */
function settleContext(
  context: CoDesignContext,
  chat: ChatState,
  now: number,
  error: string | undefined,
  lastClosedTurnNumber: number | null,
): Partial<CoDesignContext> {
  const seconds = Math.max(0, Math.round((now - context.startedAt) / 1000))
  const reply = briefOf(chat.rows.slice(context.baseChatRowCount)) || context.liveReply.trim()
  const echo = context.echo
  const trail = context.feed.trail ?? []
  const reasoning = context.feed.reasoning ?? ''
  // 回显还没到时也要留住这一轮：先占一个空轮次，等 `SYNC_TURN` 把指令并回来。
  const round: StudioSettledRound = {
    instruction: echo?.instruction ?? '',
    anchors: echo?.anchors ?? [],
    sentAt: echo?.sentAt ?? 0,
    seconds,
    reply,
    ...(error === undefined ? {} : { error }),
    ...(trail.length === 0 ? {} : { trail }),
    ...(reasoning === '' ? {} : { reasoning }),
  }
  return {
    chat,
    error: error ?? '',
    rounds: echo === null ? context.rounds : [...context.rounds, round],
    unclaimedSettled: echo === null ? round : null,
    lastClosedTurnNumber,
    completedSeq: context.completedSeq + 1,
    clearPendingSeq: context.clearPendingSeq + 1,
    now,
  }
}

/** 新建一轮回合上下文：清空过程快照与失败态，但保留历史。 */
function beginTurnContext(context: CoDesignContext, turn: StudioTurnEcho, now: number): Partial<CoDesignContext> {
  return {
    echo: turn,
    turnNumber: null,
    startedAt: now,
    baseChatRowCount: context.chat.rows.length,
    feed: emptyOpLiveFeed(now),
    toolNames: new Map(),
    liveReply: '',
    error: '',
    previewed: false,
    previewedSentAt: 0,
    sawHostRunning: false,
    lastSubmittedSentAt: turn.sentAt,
    now,
  }
}

/** 发送失败回滚：临时回合上下文整体丢弃，历史与计数不动。 */
function rollbackTurnContext(now: number): Partial<CoDesignContext> {
  return {
    echo: null,
    turnNumber: null,
    startedAt: 0,
    baseChatRowCount: 0,
    feed: emptyOpLiveFeed(now),
    toolNames: new Map(),
    liveReply: '',
    error: '',
    previewed: false,
    previewedSentAt: 0,
    sawHostRunning: false,
    now,
  }
}

/** `turn/start` 先到时的回合上下文：清空上一轮残留，只认本帧。 */
function turnStartContext(context: CoDesignContext, value: unknown, now: number): Partial<CoDesignContext> {
  const feed = foldOpLiveFrame(emptyOpLiveFeed(now), value, now)
  return {
    chat: foldChat(context.chat, value),
    echo: null,
    turnNumber: turnNumberOf(value),
    startedAt: now,
    baseChatRowCount: context.chat.rows.length,
    feed,
    toolNames: toolNamesWith(new Map(), value),
    liveReply: '',
    error: '',
    previewed: false,
    previewedSentAt: 0,
    sawHostRunning: false,
    now,
  }
}

/** 等待态里 `turn/start` 补到：绑定回合号，保留已回显的指令与起算时刻。 */
function bindRunningContext(context: CoDesignContext, value: unknown, now: number): Partial<CoDesignContext> {
  const feed = foldOpLiveFrame(context.feed, value, now)
  const live = humanTextOf(feed.snippet).trim()
  return {
    chat: foldChat(context.chat, value),
    turnNumber: turnNumberOf(value) ?? context.turnNumber,
    feed,
    toolNames: toolNamesWith(context.toolNames, value),
    ...(live === '' ? {} : { liveReply: live }),
    now,
  }
}

/** 极速路径：回合先收束、指令后到，把指令并回已收束的轮次。 */
function mergeUnclaimedContext(
  context: CoDesignContext,
  turn: StudioTurnEcho,
  now: number,
): Partial<CoDesignContext> {
  const settled = context.unclaimedSettled
  if (settled === null) return { lastSubmittedSentAt: turn.sentAt, now }
  return {
    rounds: [...context.rounds, {
      ...settled,
      instruction: turn.instruction,
      anchors: turn.anchors,
      sentAt: turn.sentAt,
    }],
    unclaimedSettled: null,
    lastSubmittedSentAt: turn.sentAt,
    echo: turn,
    now,
  }
}

function initialContext(): CoDesignContext {
  return {
    chat: emptyChat,
    echo: null,
    turnNumber: null,
    startedAt: 0,
    baseChatRowCount: 0,
    feed: emptyOpLiveFeed(),
    toolNames: new Map(),
    liveReply: '',
    error: '',
    previewed: false,
    sawHostRunning: false,
    previewedSentAt: 0,
    rounds: [],
    unclaimedSettled: null,
    lastSubmittedSentAt: 0,
    lastClosedTurnNumber: null,
    completedSeq: 0,
    previewSeq: 0,
    clearPendingSeq: 0,
    now: 0,
  }
}

/** 实时 `turn/start` 的回合号是否仍可开新轮：已关闭的旧回合号一律不认。 */
function opensNewTurn(context: CoDesignContext, number: number | null): number is number {
  if (number === null) return false
  return context.lastClosedTurnNumber === null || number > context.lastClosedTurnNumber
}

/** 一轮回显是否比已接受的那轮更新。 */
function isFreshTurn(context: CoDesignContext, turn: StudioTurnEcho | undefined): turn is StudioTurnEcho {
  return turn !== undefined && turn.sentAt > context.lastSubmittedSentAt
}

/**
 * 协作流状态机：`idle` 等指令，`awaitingTurnStart` 等回合同步，`running` 收实时帧。
 * 三个状态之外不设隐式兜底：迟到帧只会被丢弃或仅推进对话。
 */
export const coDesignMachine = setup({
  types: {
    context: {} as CoDesignContext,
    events: {} as CoDesignEvent,
  },
  guards: {
    newTurnWithoutUnclaimed: ({ context, event }) => event.type === 'SYNC_TURN'
      && isFreshTurn(context, event.turn)
      && context.unclaimedSettled === null,
    newTurnWithUnclaimed: ({ context, event }) => event.type === 'SYNC_TURN'
      && isFreshTurn(context, event.turn)
      && context.unclaimedSettled !== null,
    rollbackTurn: ({ event }) => event.type === 'SYNC_TURN' && event.turn === undefined,
    idleTurnStart: ({ context, event }) => {
      if (event.type !== 'STREAM_FRAME' || event.replay === true || event.frame.kind !== 'item') return false
      if (!isLiveTurnEvent(event.frame.value, 'turn/start')) return false
      return opensNewTurn(context, turnNumberOf(event.frame.value))
    },
    awaitingTurnStart: ({ context, event }) => {
      if (event.type !== 'STREAM_FRAME' || event.replay === true || event.frame.kind !== 'item') return false
      if (!isLiveTurnEvent(event.frame.value, 'turn/start')) return false
      return opensNewTurn(context, turnNumberOf(event.frame.value))
    },
    failureFrame: ({ event }) => event.type === 'STREAM_FRAME'
      && event.replay !== true
      && streamFailureOf(event.frame) !== undefined,
    runningEchoAttach: ({ context, event }) => event.type === 'SYNC_TURN'
      && context.echo === null
      && isFreshTurn(context, event.turn),
    runningTurnEnd: ({ context, event }) => {
      if (event.type !== 'STREAM_FRAME' || event.replay === true || event.frame.kind !== 'item') return false
      if (!isLiveTurnEvent(event.frame.value, 'turn/end')) return false
      const number = turnNumberOf(event.frame.value)
      return number !== null && context.turnNumber !== null && number === context.turnNumber
    },
    hostRunning: ({ event }) => event.type === 'HOST_STATUS' && event.running,
    hostStopped: ({ context, event }) => event.type === 'HOST_STATUS' && !event.running && context.sawHostRunning,
  },
  actions: {
    beginTurn: assign(({ context, event }) => event.type === 'SYNC_TURN' && event.turn !== undefined
      ? beginTurnContext(context, event.turn, atOf(event))
      : {}),
    mergeUnclaimedTurn: assign(({ context, event }) => event.type === 'SYNC_TURN' && event.turn !== undefined
      ? mergeUnclaimedContext(context, event.turn, atOf(event))
      : {}),
    rollbackTurnContext: assign(({ event }) => rollbackTurnContext(atOf(event))),
    startRunningFromIdle: assign(({ context, event }) => event.type === 'STREAM_FRAME' && event.frame.kind === 'item'
      ? turnStartContext(context, event.frame.value, atOf(event))
      : {}),
    bindRunningTurn: assign(({ context, event }) => event.type === 'STREAM_FRAME' && event.frame.kind === 'item'
      ? bindRunningContext(context, event.frame.value, atOf(event))
      : {}),
    attachEcho: assign(({ event }) => event.type === 'SYNC_TURN' && event.turn !== undefined
      ? { echo: event.turn, lastSubmittedSentAt: event.turn.sentAt, now: atOf(event) }
      : {}),
    applyLiveFrame: assign(({ context, event }) => {
      if (event.type !== 'STREAM_FRAME') return {}
      const now = atOf(event)
      if (event.frame.kind !== 'item') return { now }
      if (event.replay === true) return { chat: foldChat(context.chat, event.frame.value), now }
      return liveFrameContext(context, event.frame.value, now)
    }),
    foldChatOnly: assign(({ context, event }) => event.type === 'STREAM_FRAME' && event.frame.kind === 'item'
      ? { chat: foldChat(context.chat, event.frame.value) }
      : {}),
    settleTurnEnd: assign(({ context, event }) => {
      if (event.type !== 'STREAM_FRAME' || event.frame.kind !== 'item') return {}
      const failure = turnFailureOf(event.frame.value)
      const chat = foldChat(context.chat, event.frame.value)
      return settleContext(context, chat, atOf(event), failure === '' ? undefined : failure, context.turnNumber)
    }),
    settleFailure: assign(({ context, event }) => {
      if (event.type !== 'STREAM_FRAME') return {}
      const chat = event.frame.kind === 'item' ? foldChat(context.chat, event.frame.value) : context.chat
      const failure = streamFailureOf(event.frame) ?? ''
      return settleContext(context, chat, atOf(event), failure, context.turnNumber)
    }),
    settleStreamEnd: assign(({ context, event }) => settleContext(
      context, context.chat, atOf(event), undefined, context.turnNumber,
    )),
    markHostRunning: assign(({ event }) => ({ sawHostRunning: true, now: atOf(event) })),
  },
}).createMachine({
  id: 'coDesign',
  initial: 'idle',
  context: initialContext,
  states: {
    idle: {
      on: {
        SYNC_TURN: [
          { guard: 'newTurnWithUnclaimed', actions: 'mergeUnclaimedTurn' },
          { guard: 'newTurnWithoutUnclaimed', target: 'awaitingTurnStart', actions: 'beginTurn' },
        ],
        STREAM_FRAME: [
          { guard: 'idleTurnStart', target: 'running', actions: 'startRunningFromIdle' },
          { actions: 'foldChatOnly' },
        ],
      },
    },
    awaitingTurnStart: {
      on: {
        SYNC_TURN: { guard: 'rollbackTurn', target: 'idle', actions: 'rollbackTurnContext' },
        STREAM_FRAME: [
          { guard: 'awaitingTurnStart', target: 'running', actions: 'bindRunningTurn' },
          { guard: 'failureFrame', target: 'idle', actions: 'settleFailure' },
          { actions: 'foldChatOnly' },
        ],
        // 只认运行中的回执：停跑回执在等回合开始时属于上一轮，不能收束本轮。
        HOST_STATUS: { guard: 'hostRunning', actions: 'markHostRunning' },
      },
    },
    running: {
      on: {
        SYNC_TURN: { guard: 'runningEchoAttach', actions: 'attachEcho' },
        STREAM_FRAME: [
          { guard: 'runningTurnEnd', target: 'idle', actions: 'settleTurnEnd' },
          { guard: 'failureFrame', target: 'idle', actions: 'settleFailure' },
          { actions: 'applyLiveFrame' },
        ],
        HOST_STATUS: [
          { guard: 'hostRunning', actions: 'markHostRunning' },
          { guard: 'hostStopped', target: 'idle', actions: 'settleStreamEnd' },
        ],
      },
    },
  },
})
