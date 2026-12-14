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

/** 宿主 `todo/write` 里的一项任务；状态只认这三个值，其它值按待开始处理。 */
export type StudioTaskStatus = 'pending' | 'in_progress' | 'completed'

/** 本轮任务清单的一项；内容已去掉首尾空白，空标题不会进入清单。 */
export interface StudioTaskTodo {
  readonly content: string
  readonly status: StudioTaskStatus
}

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
  /** 本轮最后一份非空任务清单；没有收到清单或被显式清空时缺省。 */
  readonly todos?: readonly StudioTaskTodo[] | undefined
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
  /** 本轮最新的任务清单；整表替换，`[]` 表示已被清空。 */
  readonly todos: readonly StudioTaskTodo[]
  /** 当前任务清单来自哪条跟随流；用于挡住其它流的迟到事件。 */
  readonly todoStreamId: string | null
  /** 当前任务清单归属的真实回合号；缺失时为 null，仅靠 seq 判定。 */
  readonly todoTurnNumber: number | null
  /** 本轮 `turn/start` 的事件 seq；任务清单必须晚于它才属于本轮。 */
  readonly todoTurnStartSeq: number | null
  /** 最后接受的 `todo/write` seq；重复或倒序的帧据此丢弃。 */
  readonly todoSeq: number | null
  /** 已接受快照的单调计数，供界面区分「同一份清单被重复写入」。 */
  readonly todoRevision: number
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
  | {
    readonly type: 'STREAM_FRAME'
    readonly frame: StreamFrame
    readonly replay?: boolean | undefined
    /** 帧来源跟随流；上层已按流过滤，这里再挡一层跨流迟到帧。 */
    readonly streamId?: string | undefined
    readonly at?: number | undefined
  }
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

/** 一条事件帧的 `seq`；缺失或非法值返回 null，调用方按到达顺序处理。 */
function eventSeqOf(value: unknown): number | null {
  if (!isRecord(value) || !isRecord(value.event)) return null
  const seq = value.event.seq
  return typeof seq === 'number' && Number.isFinite(seq) ? seq : null
}

/** 把一项宿主任务折叠成可渲染状态；空标题直接丢弃。 */
function taskTodoOf(value: unknown): StudioTaskTodo | undefined {
  if (!isRecord(value)) return undefined
  const content = typeof value.content === 'string' ? value.content.trim() : ''
  if (content === '') return undefined
  const status: StudioTaskStatus = value.status === 'completed'
    ? 'completed'
    : value.status === 'in_progress'
      ? 'in_progress'
      : 'pending'
  return { content, status }
}

/**
 * 解析 `todo/write` 帧的完整清单；整表替换，显式空数组表示清空。
 * @param value - 宿主流帧的 `frame.value`。
 * @returns 任务清单；不是 `todo/write` 帧或没有 `todos` 字段时为 undefined。
 */
function todoWriteOf(value: unknown): readonly StudioTaskTodo[] | undefined {
  if (!isRecord(value) || value.type !== 'event' || !isRecord(value.event)) return undefined
  if (value.event.type !== 'todo/write') return undefined
  const data = isRecord(value.event.data) ? value.event.data : undefined
  const raw = data?.todos
  if (!Array.isArray(raw)) return undefined
  const todos: StudioTaskTodo[] = []
  for (const item of raw) {
    const todo = taskTodoOf(item)
    if (todo !== undefined) todos.push(todo)
  }
  return todos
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

/** 取载荷里某个字段的一行文本；缺失或空白时为空串。 */
function fieldTextOf(value: Record<string, unknown>, key: string): string {
  const text = value[key]
  return typeof text === 'string' && text.trim() !== '' ? oneLineOf(text) : ''
}

/**
 * 从错误载荷里取一行可读文案；兼容字符串、宿主失败字段与事件 data。
 * 同时带 message 与 code 时拼成 `message (code)`，让错误码不被文案吞掉。
 * @param value - 错误载荷，可以是字符串、宿主失败对象或事件 data。
 * @returns 展示用失败文案；取不到时为空串。
 */
function failureTextOf(value: unknown): string {
  if (typeof value === 'string') return oneLineOf(value)
  if (!isRecord(value)) return ''
  const message = fieldTextOf(value, 'message')
  const code = fieldTextOf(value, 'code')
  if (message !== '') return code === '' ? message : `${message} (${code})`
  const reason = fieldTextOf(value, 'reason')
  return reason === '' ? code : reason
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

/** 刚收束的那一轮是否还没有失败原因；有轮次可回填时返回该轮，否则 null。 */
function backfillTargetOf(context: CoDesignContext): StudioSettledRound | null {
  if (context.unclaimedSettled !== null) {
    return context.unclaimedSettled.error === undefined || context.unclaimedSettled.error === ''
      ? context.unclaimedSettled
      : null
  }
  const last = context.rounds[context.rounds.length - 1]
  if (last === undefined) return null
  return last.error === undefined || last.error === '' ? last : null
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

/** 新轮开轮或回滚时清空任务清单归属；`todoRevision` 保持单调。 */
function clearedTodosContext(): Pick<
  CoDesignContext,
  'todos' | 'todoStreamId' | 'todoTurnNumber' | 'todoTurnStartSeq' | 'todoSeq'
> {
  return {
    todos: [],
    todoStreamId: null,
    todoTurnNumber: null,
    todoTurnStartSeq: null,
    todoSeq: null,
  }
}

/**
 * 判断一帧 `todo/write` 能否改写当前清单，并返回要合并的上下文。
 *
 * 只认实时帧与明确归属本轮的补放帧：seq 必须晚于本轮 `turn/start`、
 * 不重复也不倒退；带回合号时必须是当前回合，未带回合号时不能跨轮。
 * 空数组也是有效快照，用来清空卡片。
 * @param context - 当前回合上下文。
 * @param value - 宿主流帧的 `frame.value`。
 * @param streamId - 帧来源跟随流；未知时为 null。
 * @param replay - 是否是 flowId 晚到后补放的首批缓冲帧。
 * @returns 可合并的上下文片段；不是清单帧或不属于本轮时为 null。
 */
function todoSnapshotContext(
  context: CoDesignContext,
  value: unknown,
  streamId: string | null,
  replay: boolean,
): Partial<CoDesignContext> | null {
  const todos = todoWriteOf(value)
  if (todos === undefined) return null
  const seq = eventSeqOf(value)
  const owner = turnNumberOf(value)
  if (streamId !== null && context.todoStreamId !== null && streamId !== context.todoStreamId) return null
  if (owner !== null) {
    if (context.turnNumber === null || owner !== context.turnNumber) return null
    if (context.lastClosedTurnNumber !== null && owner <= context.lastClosedTurnNumber) return null
  } else if (context.todoTurnNumber !== null && context.todoTurnNumber !== context.turnNumber) {
    // 清单已绑定到别的回合：没有回合号的帧不能落到新轮上。
    return null
  }
  // 补放帧必须有明确 seq 与本轮 turn/start，才能证明属于当前轮。
  if (replay && (seq === null || context.todoTurnStartSeq === null)) return null
  if (seq !== null && context.todoTurnStartSeq !== null && seq <= context.todoTurnStartSeq) return null
  if (seq !== null && context.todoSeq !== null && seq <= context.todoSeq) return null
  return {
    todos,
    ...(seq === null ? {} : { todoSeq: seq }),
    ...(streamId === null ? {} : { todoStreamId: streamId }),
    ...(owner === null ? {} : { todoTurnNumber: owner }),
    todoRevision: context.todoRevision + 1,
  }
}

/** 普通实时事件帧：推进对话、过程快照、任务清单与工具名，并在首次成功暂存时申请一次预览。 */
function liveFrameContext(
  context: CoDesignContext,
  value: unknown,
  now: number,
  streamId: string | null,
): Partial<CoDesignContext> {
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
    ...(todoSnapshotContext(context, value, streamId, false) ?? {}),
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
  // 正常结束、停跑与失败都把最后一份真实进度留在轮次上；空清单不生成卡片。
  const todos = context.todos.length === 0 ? undefined : context.todos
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
    ...(todos === undefined ? {} : { todos }),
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
    ...clearedTodosContext(),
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
    ...clearedTodosContext(),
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
  const turnNumber = turnNumberOf(value)
  return {
    chat: foldChat(context.chat, value),
    echo: null,
    turnNumber,
    startedAt: now,
    baseChatRowCount: context.chat.rows.length,
    feed,
    todos: [],
    todoStreamId: null,
    todoTurnNumber: turnNumber,
    todoTurnStartSeq: eventSeqOf(value),
    todoSeq: null,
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
  const turnNumber = turnNumberOf(value) ?? context.turnNumber
  return {
    chat: foldChat(context.chat, value),
    turnNumber,
    feed,
    // 绑定新回合时清掉上一轮残留清单，只接受晚于本帧 seq 的任务事件。
    todos: [],
    todoStreamId: null,
    todoTurnNumber: turnNumber,
    todoTurnStartSeq: eventSeqOf(value),
    todoSeq: null,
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
    ...clearedTodosContext(),
    todoRevision: 0,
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
    /**
     * 停跑先收束、失败后到时，这一帧属于刚收束的那一轮：实时 `turn/end`
     * 命中已关闭的回合号，或流级失败命中还没记录原因的末轮。
     */
    idleLateTurnError: ({ context, event }) => {
      if (event.type !== 'STREAM_FRAME' || event.replay === true || event.frame.kind !== 'item') return false
      const value = event.frame.value
      if (isLiveTurnEvent(value, 'turn/end')) {
        return context.lastClosedTurnNumber !== null
          && turnNumberOf(value) === context.lastClosedTurnNumber
          && turnFailureOf(value) !== ''
      }
      return streamFailureOf(event.frame) !== undefined && backfillTargetOf(context) !== null
    },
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
      const streamId = event.streamId ?? null
      if (event.replay === true) {
        // 补放帧只推进对话；任务清单必须能明确归属本轮才接受。
        return {
          chat: foldChat(context.chat, event.frame.value),
          ...(todoSnapshotContext(context, event.frame.value, streamId, true) ?? {}),
          now,
        }
      }
      return liveFrameContext(context, event.frame.value, now, streamId)
    }),
    foldChatOnly: assign(({ context, event }) => event.type === 'STREAM_FRAME' && event.frame.kind === 'item'
      ? { chat: foldChat(context.chat, event.frame.value) }
      : {}),
    /** 把迟到失败补记到已收束的轮次：只改文案，不重复计数也不追加轮次。 */
    backfillClosedTurnError: assign(({ context, event }) => {
      if (event.type !== 'STREAM_FRAME' || event.frame.kind !== 'item') return {}
      const now = atOf(event)
      const chat = foldChat(context.chat, event.frame.value)
      const failure = turnFailureOf(event.frame.value) || (streamFailureOf(event.frame) ?? '')
      if (failure === '') return { chat, now }
      if (context.unclaimedSettled !== null) {
        return {
          chat,
          error: failure,
          unclaimedSettled: { ...context.unclaimedSettled, error: failure },
          now,
        }
      }
      const last = context.rounds[context.rounds.length - 1]
      if (last === undefined) return { chat, error: failure, now }
      return {
        chat,
        error: failure,
        rounds: [...context.rounds.slice(0, -1), { ...last, error: failure }],
        now,
      }
    }),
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
          { guard: 'idleLateTurnError', actions: 'backfillClosedTurnError' },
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
