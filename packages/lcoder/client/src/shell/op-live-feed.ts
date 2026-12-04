/** 后台操作浮卡的实时过程订阅：被动跟随 session/follow（activate: false），折叠思考、正文与工具调用进度。 */

import { useEffect, useRef, useState } from 'react'
import { resultOutput, resultSummary } from '../store.ts'

/** 实时过程阶段。 */
export type OpLivePhase =
  | 'connecting'
  | 'thinking'
  | 'streaming'
  | 'tool-streaming'
  | 'tool-running'
  | 'retrying'
  | 'auto-continuing'
  | 'idle'

/** 回合结束原因；用于尽早识别超限或报错，避免空等到超时。 */
export type OpTurnEnd =
  | { readonly kind: 'completed' }
  | { readonly kind: 'max-tokens' }
  | { readonly kind: 'error'; readonly message: string }

/** 单条后台会话的实时步骤轨迹节点。 */
export interface OpLiveTrailItem {
  readonly toolName?: string | undefined
  readonly detail?: string | undefined
  readonly done: boolean
}

/** 单条后台会话累计的真实 Token 明细：输入按未命中缓存部分计，缓存写入并入输入。 */
export interface OpLiveUsage {
  readonly inputTokens: number
  readonly cacheReadTokens: number
  readonly outputTokens: number
}

/** 单条后台会话的实时进度快照。 */
export interface OpLiveFeed {
  readonly phase: OpLivePhase
  /** 最近一步的编号（从 1 开始，未收到时为 0）。 */
  readonly step: number
  /** 当前正在流式写入或执行中的工具名。 */
  readonly toolName?: string | undefined
  /** 当前工具调用的简短参数摘要。 */
  readonly toolDetail?: string | undefined
  /** 流式生成工具参数时累计输出的字符数。 */
  readonly toolChars?: number | undefined
  /** 模型重试序号（从 1 开始）。 */
  readonly retryAttempt?: number | undefined
  /** 模型重试上限；无上限时为 null。 */
  readonly retryMax?: number | null | undefined
  /** 最新输出片段（已截断末尾，供浮卡实时展示）。 */
  readonly snippet: string
  /** 最新思考过程片段（已截断末尾，供浮卡折叠区展示）。 */
  readonly reasoning?: string | undefined
  /** 最近一次工具返回结果的简短摘要。 */
  readonly lastToolNote?: string | undefined
  /** 最近一次工具失败的具体诊断（来自结果 JSON 的 reason/note/error 或报错正文）。 */
  readonly lastToolDiagnostic?: string | undefined
  /** 已执行与进行中的工具步骤轨迹（最多保留最近 6 步）。 */
  readonly trail?: readonly OpLiveTrailItem[] | undefined
  /** 最近一次收到任意有效帧或事件的本机时间戳（毫秒）。 */
  readonly lastActivityAt: number
  /** 最近一次回合结束原因；新回合或新步骤开始时清空。 */
  readonly turnEnd?: OpTurnEnd | undefined
  /** 内部标记：新步骤已开始、下一段增量将覆盖旧片段，避免步骤切换瞬间闪白。 */
  readonly freshStep?: boolean | undefined
  /** 已从 `assistant/message` 累加出来的真实 Token；一次都没收到时为 undefined。 */
  readonly usage?: OpLiveUsage | undefined
  /** 内部标记：已累加的最大事件序号，避免重连重放同一事件重复计数。 */
  readonly usageSeq?: number | undefined
}

const SNIPPET_LIMIT = 280
const REASONING_LIMIT = 600
const FLUSH_INTERVAL_MS = 120

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function countOf(record: Record<string, unknown>, key: string): number {
  const value = record[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

/**
 * 读出一条 `assistant/message` 上报的 Token：优先 `data.usage`，退回消息自身的 `usage`。
 * @param data - 事件载荷。
 * @returns 本次调用的 Token 明细；没上报时为 undefined。
 */
function usageOf(data: Record<string, unknown> | undefined): OpLiveUsage | undefined {
  if (data === undefined) return undefined
  const message = isRecord(data.message) ? data.message : undefined
  const raw = isRecord(data.usage)
    ? data.usage
    : message !== undefined && isRecord(message.usage) ? message.usage : undefined
  if (raw === undefined) return undefined
  return {
    inputTokens: countOf(raw, 'inputTokens') + countOf(raw, 'cacheWriteTokens'),
    cacheReadTokens: countOf(raw, 'cacheReadTokens'),
    outputTokens: countOf(raw, 'outputTokens'),
  }
}

function clampTail(text: string, limit = SNIPPET_LIMIT): string {
  const trimmed = text.replace(/\r\n/gu, '\n')
  if (trimmed.length <= limit) return trimmed
  return `…${trimmed.slice(trimmed.length - (limit - 1))}`
}

function isMarkdownTableBlock(block: string): boolean {
  const lines = block.split('\n').map(line => line.trim()).filter(line => line !== '')
  if (lines.length === 0) return false
  return lines.every(line => /^\|.*\|$/u.test(line) || /^\|?[\s:-]+\|[\s|:-]*$/u.test(line))
}

/** 从模型输出正文抽取最新核心段落，过滤 Markdown 表格碎片与半截句首。 */
function extractKeySnippet(text: string, limit = SNIPPET_LIMIT): string {
  const normalized = text.replace(/\r\n/gu, '\n').trim()
  if (normalized === '') return ''
  const paragraphs = normalized.split(/\n{2,}/u).map(part => part.trim()).filter(part => part !== '')
  const prose = paragraphs.filter(part => !isMarkdownTableBlock(part))
  const pool = prose.length > 0 ? prose : paragraphs
  if (pool.length === 0) return ''

  let chosen = pool[pool.length - 1] ?? ''
  for (let index = pool.length - 2; index >= 0; index -= 1) {
    const candidate = `${pool[index] ?? ''}\n\n${chosen}`
    if (candidate.length > limit) break
    chosen = candidate
  }
  if (chosen.length <= limit) return chosen

  const rawSlice = chosen.slice(chosen.length - (limit - 1))
  const boundary = rawSlice.search(/[。！？.!?\n]/u)
  if (boundary >= 0 && boundary < Math.floor(rawSlice.length * 0.4)) {
    const trimmed = rawSlice.slice(boundary + 1).trimStart()
    if (trimmed !== '') return `…${trimmed}`
  }
  return `…${rawSlice}`
}

function clampDetail(text: string): string {
  const clean = text.trim()
  return clean.length > 64 ? `${clean.slice(0, 64)}…` : clean
}

/** 从工具参数 JSON 里挑出最具可读性的短标签，避免把整段 HTML 或原始 JSON 塞进状态栏。 */
function toolDetailOf(rawArgs: unknown): string | undefined {
  if (typeof rawArgs !== 'string') return undefined
  const trimmed = rawArgs.trim()
  if (trimmed === '') return undefined
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (isRecord(parsed)) {
      if (Array.isArray(parsed.questions) && parsed.questions.length > 0) {
        const first: unknown = parsed.questions[0]
        if (isRecord(first) && typeof first.header === 'string' && first.header.trim() !== '') {
          return clampDetail(first.header)
        }
        return undefined
      }
      for (const key of ['requirement', 'path', 'id', 'task_id', 'keyword', 'module', 'domPath', 'title']) {
        const value = parsed[key]
        if (typeof value === 'string' && value.trim() !== '') {
          return clampDetail(value)
        }
      }
    }
  } catch {
    // 非 JSON 参数（或流式截断）时退回纯文本短摘。
  }
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) return undefined
  const singleLine = trimmed.replace(/\s+/gu, ' ')
  return singleLine.length > 64 ? `${singleLine.slice(0, 64)}…` : singleLine
}

function cleanToolNote(summary: string): string {
  const trimmed = summary.trim()
  if (trimmed === '') return ''
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return summary
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (isRecord(parsed)) {
      for (const key of ['path', 'message', 'status', 'title']) {
        const value = parsed[key]
        if (typeof value === 'string' && value.trim() !== '') {
          return value.trim()
        }
      }
    }
  } catch {
    // 非合法 JSON 片段时同样不透传原始花括号/方括号文本。
  }
  return ''
}

function errorMessageOf(error: unknown): string {
  if (!isRecord(error)) return ''
  const raw = typeof error.message === 'string' ? error.message.trim() : ''
  if (raw === '') return ''
  const brace = raw.indexOf('{')
  if (brace >= 0) {
    try {
      const parsed: unknown = JSON.parse(raw.slice(brace))
      if (isRecord(parsed) && typeof parsed.message === 'string' && parsed.message.trim() !== '') {
        return parsed.message.trim()
      }
    } catch {
      // 解析失败时保留原始错误文本。
    }
  }
  return raw
}

/** 失败诊断的展示上限：够写清卡点，又不把浮卡撑成日志面板。 */
const DIAGNOSTIC_LIMIT = 260

/** 从字符串或带 `message` 的对象里取一段可读诊断文本。 */
function diagnosticText(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed === '' ? undefined : trimmed
  }
  if (isRecord(value) && typeof value.message === 'string') {
    const trimmed = value.message.trim()
    return trimmed === '' ? undefined : trimmed
  }
  return undefined
}

/** 合并结果 JSON 里报告失败的具体字段：reason、note、error 与 failed 列表。 */
function diagnosticDetailOf(parsed: Record<string, unknown>): string {
  const parts: string[] = []
  const push = (text: string | undefined): void => {
    if (text !== undefined && !parts.includes(text)) parts.push(text)
  }
  push(diagnosticText(parsed.reason))
  push(diagnosticText(parsed.note))
  push(diagnosticText(parsed.error))
  const failed = parsed.failed
  if (Array.isArray(failed)) {
    for (const item of failed) push(diagnosticText(item))
  }
  return parts.join('；')
}

/** 压成一行并截断，避免把整段工具输出或多行堆栈塞进失败卡。 */
function clampDiagnostic(text: string): string {
  const clean = text.replace(/\s+/gu, ' ').trim()
  return clean.length > DIAGNOSTIC_LIMIT ? `${clean.slice(0, DIAGNOSTIC_LIMIT - 1)}…` : clean
}

/** 解析工具结果里的 JSON 记录；报错前缀里夹带 JSON 时从第一个花括号重试。 */
function parseResultRecord(text: string): Record<string, unknown> | undefined {
  const tryParse = (candidate: string): Record<string, unknown> | undefined => {
    try {
      const value: unknown = JSON.parse(candidate)
      return isRecord(value) ? value : undefined
    } catch {
      return undefined
    }
  }
  const direct = tryParse(text.trim())
  if (direct !== undefined) return direct
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return undefined
  return tryParse(text.slice(start, end + 1))
}

/** 一次工具结果对失败诊断的处置：写新诊断、清空旧诊断或保持不变。 */
type DiagnosticUpdate = { readonly kind: 'write'; readonly text: string } | { readonly kind: 'clear' } | { readonly kind: 'keep' }

function diagnosticUpdateOf(message: Record<string, unknown> | undefined, summary: string, ephemeral: boolean): DiagnosticUpdate {
  if (message === undefined) return { kind: 'keep' }
  const isError = message.isError === true
  const raw = resultOutput(message.content).trim()
  const parsed = raw === '' ? undefined : parseResultRecord(raw)
  const failed = isError || parsed?.ok === false || parsed?.complete === false
  if (failed) {
    // 探测路径导致的 ENOENT 属于正常试探，不向用户浮卡暴露系统绝对路径报错。
    if (ephemeral) return { kind: 'keep' }
    const detail = parsed === undefined ? '' : diagnosticDetailOf(parsed)
    const text = detail !== '' ? detail : (summary !== '' ? summary : raw)
    const clamped = clampDiagnostic(text)
    return clamped === '' ? { kind: 'keep' } : { kind: 'write', text: clamped }
  }
  if (parsed !== undefined && parsed.ok === true && parsed.complete !== false) return { kind: 'clear' }
  return { kind: 'keep' }
}

/** 创建初始实时进度状态。 */
export function emptyOpLiveFeed(now = Date.now()): OpLiveFeed {
  return {
    phase: 'connecting',
    step: 0,
    snippet: '',
    lastActivityAt: now,
  }
}

const TRAIL_LIMIT = 6

function appendTrailItem(
  trail: readonly OpLiveTrailItem[] | undefined,
  toolName: string | undefined,
  detail: string | undefined,
): readonly OpLiveTrailItem[] {
  const settled = (trail ?? []).map(item => (item.done ? item : { ...item, done: true }))
  const last = settled[settled.length - 1]
  if (last !== undefined && last.toolName === toolName && last.detail === detail) {
    return settled.map((item, idx) => (idx === settled.length - 1 ? { ...item, done: false } : item))
  }
  return [...settled, { toolName, detail, done: false }].slice(-TRAIL_LIMIT)
}

function settleTrail(trail: readonly OpLiveTrailItem[] | undefined): readonly OpLiveTrailItem[] | undefined {
  if (trail === undefined || trail.length === 0) return trail
  return trail.map(item => (item.done ? item : { ...item, done: true }))
}

function applyDurableEvent(state: OpLiveFeed, event: Record<string, unknown>, now: number): OpLiveFeed {
  const type = typeof event.type === 'string' ? event.type : ''
  const data = isRecord(event.data) ? event.data : undefined
  switch (type) {
    case 'turn/start':
      return {
        ...state,
        phase: 'thinking',
        reasoning: undefined,
        lastToolNote: undefined,
        turnEnd: undefined,
        freshStep: true,
        lastActivityAt: now,
      }
    case 'user/message': {
      const source = data !== undefined && isRecord(data.source) ? data.source : undefined
      if (source?.kind === 'maniu-max-tokens-recovery') {
        return {
          ...state,
          phase: 'auto-continuing',
          turnEnd: undefined,
          freshStep: true,
          lastActivityAt: now,
        }
      }
      return state
    }
    case 'step/start': {
      const step = data !== undefined && typeof data.step === 'number' ? data.step : state.step
      return {
        ...state,
        step,
        phase: state.phase === 'connecting' || state.phase === 'idle' ? 'thinking' : state.phase,
        lastToolNote: undefined,
        turnEnd: undefined,
        freshStep: true,
        lastActivityAt: now,
      }
    }
    case 'tool/call': {
      const name = data !== undefined && typeof data.name === 'string' ? data.name : state.toolName
      const detail = data === undefined ? undefined : toolDetailOf(data.arguments)
      return {
        ...state,
        phase: 'tool-running',
        ...(name === undefined ? {} : { toolName: name }),
        ...(detail === undefined ? { toolDetail: undefined } : { toolDetail: detail }),
        toolChars: undefined,
        trail: appendTrailItem(state.trail, name, detail),
        turnEnd: undefined,
        lastActivityAt: now,
      }
    }
    case 'tool/result': {
      const message = data !== undefined && isRecord(data.message) ? data.message : undefined
      const rawSummary = message === undefined ? '' : resultSummary(message.content)
      const summary = cleanToolNote(rawSummary)
      const isError = message?.isError === true
      // 探测路径导致的 ENOENT 属于正常试探，不向用户浮卡暴露系统绝对路径报错。
      const transientMiss = isError && /\bENOENT\b|no such file or directory/iu.test(summary)
      const note = summary === '' || transientMiss ? state.lastToolNote : (isError ? `⚠ ${summary}` : summary)
      const nextTrail = settleTrail(state.trail)
      const diagnostic = diagnosticUpdateOf(message, summary, transientMiss)
      return {
        ...state,
        ...(note === undefined ? {} : { lastToolNote: note }),
        ...(diagnostic.kind === 'write'
          ? { lastToolDiagnostic: diagnostic.text }
          : diagnostic.kind === 'clear' ? { lastToolDiagnostic: undefined } : {}),
        ...(nextTrail === undefined ? {} : { trail: nextTrail }),
        lastActivityAt: now,
      }
    }
    case 'assistant/message': {
      const message = data !== undefined && isRecord(data.message) ? data.message : undefined
      const content = message !== undefined && Array.isArray(message.content) ? message.content : []
      let text = ''
      let reasoning = ''
      let toolName = state.toolName
      for (const block of content) {
        if (!isRecord(block)) continue
        if (block.type === 'text' && typeof block.text === 'string' && block.text.trim() !== '') {
          text = block.text.trim()
        } else if (block.type === 'reasoning' && typeof block.text === 'string' && block.text.trim() !== '') {
          reasoning = block.text.trim()
        } else if (block.type === 'tool-call' && typeof block.name === 'string' && block.name !== '') {
          toolName = block.name
        }
      }
      const nextSnippet = text !== '' ? extractKeySnippet(text) : state.snippet
      const nextReasoning = reasoning !== '' ? clampTail(reasoning, REASONING_LIMIT) : state.reasoning
      const seq = typeof event.seq === 'number' ? event.seq : undefined
      const reported = usageOf(data)
      const seen = seq === undefined || state.usageSeq === undefined || seq > state.usageSeq
      const accumulated = reported !== undefined && seen
        ? {
          inputTokens: (state.usage?.inputTokens ?? 0) + reported.inputTokens,
          cacheReadTokens: (state.usage?.cacheReadTokens ?? 0) + reported.cacheReadTokens,
          outputTokens: (state.usage?.outputTokens ?? 0) + reported.outputTokens,
        }
        : undefined
      return {
        ...state,
        ...(toolName === undefined ? {} : { toolName }),
        snippet: nextSnippet,
        ...(nextReasoning === undefined ? {} : { reasoning: nextReasoning }),
        ...(accumulated === undefined ? {} : { usage: accumulated }),
        ...(accumulated === undefined || seq === undefined ? {} : { usageSeq: seq }),
        freshStep: true,
        lastActivityAt: now,
      }
    }
    case 'llm/retry': {
      const retry = data !== undefined && typeof data.retry === 'number' ? data.retry : 1
      const max = data !== undefined && typeof data.maxRetries === 'number' ? data.maxRetries : null
      return {
        ...state,
        phase: 'retrying',
        retryAttempt: retry,
        retryMax: max,
        lastActivityAt: now,
      }
    }
    case 'turn/end': {
      const reason = data !== undefined && isRecord(data.reason) ? data.reason : undefined
      const kind = reason !== undefined && typeof reason.kind === 'string' ? reason.kind : ''
      const turnEnd: OpTurnEnd = kind === 'max-tokens'
        ? { kind: 'max-tokens' }
        : kind === 'error'
          ? { kind: 'error', message: errorMessageOf(reason?.error) }
          : { kind: 'completed' }
      return {
        ...state,
        phase: 'idle',
        turnEnd,
        lastActivityAt: now,
      }
    }
    default:
      return state
  }
}

function applyChunk(state: OpLiveFeed, chunk: unknown, now: number): OpLiveFeed {
  if (!isRecord(chunk) || typeof chunk.type !== 'string') return state
  if (chunk.type === 'reasoning-delta' && typeof chunk.text === 'string' && chunk.text !== '') {
    const base = state.freshStep === true || state.phase !== 'thinking' ? '' : (state.reasoning ?? '')
    return {
      ...state,
      phase: 'thinking',
      reasoning: clampTail(base + chunk.text, REASONING_LIMIT),
      freshStep: false,
      turnEnd: undefined,
      lastActivityAt: now,
    }
  }
  if (chunk.type === 'text-delta' && typeof chunk.text === 'string' && chunk.text !== '') {
    const base = state.freshStep === true || state.phase !== 'streaming' ? '' : state.snippet
    return {
      ...state,
      phase: 'streaming',
      snippet: extractKeySnippet(base + chunk.text),
      freshStep: false,
      turnEnd: undefined,
      lastActivityAt: now,
    }
  }
  if (chunk.type === 'tool-call-delta') {
    const nextName = typeof chunk.name === 'string' && chunk.name !== '' ? chunk.name : state.toolName
    const delta = typeof chunk.argumentsDelta === 'string' ? chunk.argumentsDelta : ''
    const prevChars = state.phase === 'tool-streaming' ? (state.toolChars ?? 0) : 0
    return {
      ...state,
      phase: 'tool-streaming',
      ...(nextName === undefined ? {} : { toolName: nextName }),
      toolChars: prevChars + delta.length,
      freshStep: false,
      turnEnd: undefined,
      lastActivityAt: now,
    }
  }
  return state
}

function applyBaselineStream(state: OpLiveFeed, baseline: unknown, now: number): OpLiveFeed {
  if (!isRecord(baseline) || !isRecord(baseline.activeAttempt)) return state
  const attempt = baseline.activeAttempt
  let next: OpLiveFeed = {
    ...state,
    step: typeof attempt.step === 'number' ? attempt.step : state.step,
    freshStep: true,
    turnEnd: undefined,
  }
  const stream = Array.isArray(attempt.stream) ? attempt.stream : []
  for (const record of stream) {
    if (!isRecord(record) || typeof record.type !== 'string') continue
    if (record.type === 'reasoning-chunks' && Array.isArray(record.texts)) {
      const joined = record.texts.filter((item): item is string => typeof item === 'string').join('')
      if (joined !== '') next = applyChunk(next, { type: 'reasoning-delta', text: joined }, now)
    } else if (record.type === 'text-chunks' && Array.isArray(record.texts)) {
      const joined = record.texts.filter((item): item is string => typeof item === 'string').join('')
      if (joined !== '') next = applyChunk(next, { type: 'text-delta', text: joined }, now)
    } else if (record.type === 'tool-call-chunks') {
      const name = typeof record.name === 'string' ? record.name : undefined
      const deltas = Array.isArray(record.argumentsDeltas)
        ? record.argumentsDeltas.filter((item): item is string => typeof item === 'string').join('')
        : ''
      next = applyChunk(next, {
        type: 'tool-call-delta',
        ...(name === undefined ? {} : { name }),
        argumentsDelta: deltas,
      }, now)
    } else if (record.type === 'chunk') {
      next = applyChunk(next, record.chunk, now)
    }
  }
  return next
}

/**
 * 把 `session/follow` 的单条流帧折叠成浮卡实时进度快照。
 * @param state - 当前进度快照。
 * @param value - 宿主流帧 `frame.value`。
 * @param now - 当前时间戳（毫秒），测试可注入。
 * @returns 折叠后的新进度快照。
 */
export function foldOpLiveFrame(state: OpLiveFeed, value: unknown, now = Date.now()): OpLiveFeed {
  if (!isRecord(value) || typeof value.type !== 'string') return state
  if (value.type === 'snapshot') {
    let next: OpLiveFeed = { ...emptyOpLiveFeed(now), snippet: state.snippet }
    const records = Array.isArray(value.records) ? value.records : []
    for (const record of records) {
      if (isRecord(record) && record.type === 'event' && isRecord(record.event)) {
        next = applyDurableEvent(next, record.event, now)
      }
    }
    return applyBaselineStream(next, value.assistantStream, now)
  }
  if (value.type === 'event' && isRecord(value.event)) {
    return applyDurableEvent(state, value.event, now)
  }
  if (value.type === 'assistant-stream' && isRecord(value.frame)) {
    const frame = value.frame
    if (frame.type === 'start') {
      return {
        ...state,
        step: typeof frame.step === 'number' ? frame.step : state.step,
        phase: 'thinking',
        toolName: undefined,
        toolDetail: undefined,
        toolChars: undefined,
        freshStep: true,
        turnEnd: undefined,
        lastActivityAt: now,
      }
    }
    if (frame.type === 'chunk') {
      return applyChunk(state, frame.chunk, now)
    }
    if (frame.type === 'end') {
      return { ...state, lastActivityAt: now }
    }
  }
  return state
}

interface StreamEntry {
  streamId: string | null
  cancelled: boolean
}

function hasFollowApi(): boolean {
  return typeof window !== 'undefined'
    && typeof window.lcoder !== 'undefined'
    && typeof window.lcoder.openStream === 'function'
    && typeof window.lcoder.cancelStream === 'function'
    && typeof window.lcoder.onStreamFrame === 'function'
}

function hasHostStateApi(): boolean {
  return typeof window !== 'undefined'
    && typeof window.lcoder !== 'undefined'
    && typeof window.lcoder.hostState === 'function'
    && typeof window.lcoder.hostStateNow === 'function'
}

/**
 * 为一组后台在途会话订阅被动 `session/follow` 流，按节流批量更新实时过程快照。
 * @param sessionIds - 当前需要跟踪的会话标识集合。
 * @returns 以 sessionId 为键的实时过程快照表。
 */
export function useOpLiveFeeds(sessionIds: readonly string[]): Readonly<Record<string, OpLiveFeed>> {
  const [feeds, setFeeds] = useState<Readonly<Record<string, OpLiveFeed>>>({})
  const [hostReady, setHostReady] = useState(() => !hasHostStateApi())
  const streamsRef = useRef<Map<string, StreamEntry>>(new Map())
  const streamToSessionRef = useRef<Map<string, string>>(new Map())
  const latestRef = useRef<Record<string, OpLiveFeed>>({})
  const dirtyRef = useRef(false)
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const uniqueKey = [...new Set(sessionIds)].sort().join('\u0000')

  useEffect(() => {
    if (!hasHostStateApi()) {
      setHostReady(true)
      return
    }
    let eventSeen = false
    const off = window.lcoder.hostState((state) => {
      eventSeen = true
      setHostReady(state.kind === 'ready')
    })
    void window.lcoder.hostStateNow()
      .then((state) => {
        if (!eventSeen) setHostReady(state.kind === 'ready')
      })
      .catch(() => undefined)
    return off
  }, [])

  const scheduleFlush = (): void => {
    dirtyRef.current = true
    if (flushTimerRef.current !== null) return
    flushTimerRef.current = setTimeout(() => {
      flushTimerRef.current = null
      if (!dirtyRef.current) return
      dirtyRef.current = false
      setFeeds({ ...latestRef.current })
    }, FLUSH_INTERVAL_MS)
  }

  useEffect(() => {
    if (!hasFollowApi()) return
    const off = window.lcoder.onStreamFrame((streamId, frame) => {
      const sessionId = streamToSessionRef.current.get(streamId)
      if (sessionId === undefined) return
      if (frame.kind !== 'item') return
      const current = latestRef.current[sessionId] ?? emptyOpLiveFeed()
      const next = foldOpLiveFrame(current, frame.value)
      if (next === current) return
      latestRef.current = { ...latestRef.current, [sessionId]: next }
      scheduleFlush()
    })
    return () => {
      off()
      if (flushTimerRef.current !== null) {
        clearTimeout(flushTimerRef.current)
        flushTimerRef.current = null
      }
      for (const entry of streamsRef.current.values()) {
        entry.cancelled = true
        if (entry.streamId !== null) void window.lcoder.cancelStream(entry.streamId)
      }
      streamsRef.current.clear()
      streamToSessionRef.current.clear()
    }
  }, [])

  useEffect(() => {
    if (!hasFollowApi()) return
    const desired = hostReady ? new Set(uniqueKey === '' ? [] : uniqueKey.split('\u0000')) : new Set<string>()
    for (const [sessionId, entry] of [...streamsRef.current.entries()]) {
      if (desired.has(sessionId)) continue
      entry.cancelled = true
      if (entry.streamId !== null) {
        streamToSessionRef.current.delete(entry.streamId)
        void window.lcoder.cancelStream(entry.streamId)
      }
      streamsRef.current.delete(sessionId)
    }
    for (const sessionId of desired) {
      if (streamsRef.current.has(sessionId)) continue
      const entry: StreamEntry = { streamId: null, cancelled: false }
      streamsRef.current.set(sessionId, entry)
      if (latestRef.current[sessionId] === undefined) {
        latestRef.current = { ...latestRef.current, [sessionId]: emptyOpLiveFeed() }
        scheduleFlush()
      }
      void window.lcoder.openStream('session', 'follow', {
        request: {
          address: { kind: 'session', sessionId },
          activate: false,
          assistantStream: true,
          maxMessages: 12,
        },
      }).then((streamId) => {
        if (entry.cancelled) {
          void window.lcoder.cancelStream(streamId)
          return
        }
        entry.streamId = streamId
        streamToSessionRef.current.set(streamId, sessionId)
      }).catch(() => {
        // 被动过程流打开失败时静默降级，不影响主轮询判定。
      })
    }
  }, [uniqueKey, hostReady])

  return feeds
}
