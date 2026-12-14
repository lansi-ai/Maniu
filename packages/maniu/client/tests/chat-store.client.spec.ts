/** store 的折叠：三帧、补洞、过程组、结果摘要与标题。 */
import { describe, expect, it, vi } from 'vitest'
import {
  actionOfFrame, chatReducer, emptyChat, resultOutput, TOOL_OUTPUT_LIMIT,
  type ChatAction, type HistoryRecord,
} from '../src/store.ts'

function record(type: string, seq: number, data: unknown): HistoryRecord {
  return { type: 'event', event: { type, seq, time: seq, data } }
}

function snapshot(records: readonly HistoryRecord[], cursor: number, extra: {
  readonly projections?: unknown
  readonly assistantStream?: unknown
} = {}): ReturnType<typeof chatReducer> {
  return chatReducer(emptyChat, {
    type: 'snapshot',
    records,
    cursor,
    baseline: extra.assistantStream,
    projections: extra.projections,
  })
}

const user = record('user/message', 1, { source: { kind: 'user' }, content: [{ type: 'text', text: '你好' }] })
const toolCall = record('assistant/message', 2, {
  turn: 1,
  step: 1,
  message: {
    content: [
      { type: 'reasoning', text: '先读文件' },
      { type: 'tool-call', id: 'c1', name: 'file_read', arguments: '{"path":"a.ts"}' },
    ],
  },
})
const toolResult = record('tool/result', 3, {
  turn: 1,
  step: 1,
  message: { toolCallId: 'c1', isError: false, content: [{ type: 'text', text: 'export const a = 1' }] },
})
const finalText = record('assistant/message', 4, {
  turn: 1,
  step: 2,
  message: { content: [{ type: 'text', text: '读完了' }] },
})

describe('chatReducer snapshot', () => {
  it('把用户发言、过程组与正文按回合分开', () => {
    const state = snapshot([user, toolCall, toolResult, finalText], 4)
    expect(state.rows.map(row => row.kind)).toEqual(['user', 'process', 'assistant'])
    const process = state.rows[1]
    expect(process?.kind === 'process' ? process.items.map(item => item.kind) : []).toEqual(['reasoning', 'tool'])
    expect(state.toolResults.c1).toEqual({ ok: true, summary: 'export const a = 1', output: 'export const a = 1' })
    expect(state.cursor).toBe(4)
    expect(state.nextSeq).toBe(5)
  })

  it('读标题与投影水位', () => {
    const state = snapshot(
      [record('session/title', 5, { title: '仓库结构', source: { kind: 'user' }, messageSeqs: [] })],
      5,
      { projections: { asOfSeq: 5, values: { contextPressure: { projectedTokens: 12 } } } },
    )
    expect(state.title).toBe('仓库结构')
    expect(state.projectionSeq).toBe(5)
    expect(state.projections.contextPressure).toEqual({ projectedTokens: 12 })
  })

  it('展开重连基线里的流式正文与下一个块序号', () => {
    const state = snapshot([], 9, {
      assistantStream: {
        revision: 3,
        activeAttempt: { attemptId: 'a1', revision: 3, nextIndex: 2, stream: [{ type: 'text-chunks', texts: ['你', '好'] }] },
      },
    })
    expect(state.liveText).toBe('你好')
    expect(state.attempt?.nextIndex).toBe(2)
  })

  it('重连快照原子替换历史并清掉待结算序号', () => {
    let state = snapshot([user], 1)
    state = chatReducer(state, { type: 'assistant-start', attemptId: 'a1', revision: 1 })
    state = chatReducer(state, { type: 'assistant-end', attemptId: 'a1', revision: 1, outcome: { kind: 'committed', eventType: 'assistant/message', seq: 2 } })
    state = chatReducer(state, { type: 'assistant-start', attemptId: 'a2', revision: 2 })
    expect(state.settledSeqs).toEqual([2])

    const reconnected = snapshot([user, finalText], 4)
    expect(reconnected.settledSeqs).toEqual([])
    expect(reconnected.attempt).toBeNull()
    expect(reconnected.rows.map(row => row.kind)).toEqual(['user', 'assistant'])
  })
})

describe('chatReducer event', () => {
  it('seq 出现缺口时要求重开快照，而不是把缺口画成完整历史', () => {
    const state = snapshot([], 4)
    const next = chatReducer(state, { type: 'event', record: record('user/message', 6, { source: { kind: 'user' }, content: [] }) })
    expect(next.rebaseline).toBe(1)
    expect(next.rows).toEqual([])
  })

  it('过程条目提交后立即成为行，回合结束不重复', () => {
    let state = snapshot([user], 1)
    state = chatReducer(state, { type: 'event', record: toolCall })
    expect(state.rows.filter(row => row.kind === 'process')).toHaveLength(1)
    expect(state.turn?.items).toHaveLength(2)
    state = chatReducer(state, { type: 'event', record: record('turn/end', 3, { turn: 1 }) })
    expect(state.rows.filter(row => row.kind === 'process')).toHaveLength(1)
    expect(state.turn).toBeNull()
  })

  it('seq 缺口只标重开，已画出的历史保持不动', () => {
    const state = snapshot([user], 1)
    const next = chatReducer(state, { type: 'event', record: record('user/message', 5, { source: { kind: 'user' }, content: [] }) })
    expect(next.rebaseline).toBe(1)
    expect(next.rows).toEqual(state.rows)
    expect(next.nextSeq).toBe(state.nextSeq)
  })

  it('重复送达的事件被忽略', () => {
    const state = snapshot([user], 4)
    const next = chatReducer(state, { type: 'event', record: user })
    expect(next).toBe(state)
  })

  it('表面替换要求重开快照', () => {
    const state = snapshot([], 0)
    const replacement = record('assistant/message', 1, { turn: 1, step: 1, message: { content: [] } })
    const withOp: HistoryRecord = {
      ...replacement,
      event: { ...replacement.event, surfaceOp: { op: 'replace', startSeq: 1, endSeq: 1 } },
    }
    expect(chatReducer(state, { type: 'event', record: withOp }).rebaseline).toBe(1)
  })
})

describe('chatReducer assistant-stream', () => {
  /** 宿主的 revision 是逐帧递增的帧序号：start、每个 chunk、end 各占一个。 */
  function frames(): {
    start: (attemptId: string) => ChatAction
    chunk: (attemptId: string, index: number, chunk: unknown) => ChatAction
    end: (attemptId: string, outcome: unknown) => ChatAction
  } {
    let revision = 0
    return {
      start: attemptId => ({ type: 'assistant-start', attemptId, revision: ++revision }),
      chunk: (attemptId, index, chunk) => ({ type: 'assistant-chunk', attemptId, revision: ++revision, index, chunk }),
      end: (attemptId, outcome) => ({ type: 'assistant-end', attemptId, revision: ++revision, outcome }),
    }
  }

  it('帧序号逐帧递增的同一尝试全部接受，不再被判成 stale', () => {
    const frame = frames()
    let state = snapshot([], 0)
    state = chatReducer(state, frame.start('a1'))
    state = chatReducer(state, frame.chunk('a1', 0, { type: 'text-delta', text: '你' }))
    state = chatReducer(state, frame.chunk('a1', 1, { type: 'text-delta', text: '好' }))
    state = chatReducer(state, frame.chunk('a1', 2, { type: 'text-delta', text: '呀' }))
    expect(state.rebaseline).toBe(0)
    expect(state.liveText).toBe('你好呀')
    expect(state.attempt?.revision).toBe(4)
  })

  it('start/chunk/end 落定后清掉流式草稿并留下正文', () => {
    const frame = frames()
    let state = snapshot([], 0)
    state = chatReducer(state, frame.start('a1'))
    state = chatReducer(state, frame.chunk('a1', 0, { type: 'text-delta', text: '你' }))
    state = chatReducer(state, frame.chunk('a1', 1, { type: 'text-delta', text: '好' }))
    expect(state.liveText).toBe('你好')
    state = chatReducer(state, frame.end('a1', { kind: 'committed', eventType: 'assistant/message', seq: 1 }))
    state = chatReducer(state, { type: 'event', record: record('assistant/message', 1, { turn: 1, step: 1, message: { content: [{ type: 'text', text: '你好' }] } }) })
    expect(state.liveText).toBe('')
    expect(state.attempt).toBeNull()
    expect(state.rows).toEqual([{ kind: 'assistant', id: 'a-1', text: '你好' }])
  })

  it('块序号缺口只重开一次，陈旧块直接丢弃', () => {
    const frame = frames()
    let state = snapshot([], 0)
    state = chatReducer(state, frame.start('a1'))
    const gapped = chatReducer(state, frame.chunk('a1', 3, { type: 'text-delta', text: 'x' }))
    expect(gapped.rebaseline).toBe(1)
    expect(gapped.attempt).toBeNull()
    const stale = chatReducer(gapped, frame.chunk('a1', 0, { type: 'text-delta', text: 'y' }))
    expect(stale).toBe(gapped)
    expect(stale.rebaseline).toBe(1)
  })

  it('连续多次 assistant-start 只切换尝试，不重开也不清历史', () => {
    const frame = frames()
    let state = snapshot([user], 1)
    state = chatReducer(state, frame.start('a1'))
    state = chatReducer(state, frame.chunk('a1', 0, { type: 'text-delta', text: '第一段' }))
    const switched = chatReducer(state, frame.start('a2'))
    expect(switched.rebaseline).toBe(0)
    expect(switched.rows).toEqual(state.rows)
    expect(switched.liveText).toBe('')
    expect(switched.attempt).toMatchObject({ attemptId: 'a2', nextIndex: 0 })

    const late = chatReducer(switched, { type: 'assistant-start', attemptId: 'a0', revision: 0 })
    expect(late).toBe(switched)
  })

  it('同一 attempt 重播 start 就地重置序号，不重开', () => {
    const frame = frames()
    let state = snapshot([], 0)
    state = chatReducer(state, frame.start('a1'))
    state = chatReducer(state, frame.chunk('a1', 0, { type: 'text-delta', text: '半' }))
    const replayed = chatReducer(state, frame.start('a1'))
    expect(replayed.rebaseline).toBe(0)
    expect(replayed.liveText).toBe('')
    expect(replayed.attempt?.nextIndex).toBe(0)
    const resumed = chatReducer(replayed, frame.chunk('a1', 0, { type: 'text-delta', text: '重' }))
    expect(resumed.liveText).toBe('重')
    const late = chatReducer(resumed, { type: 'assistant-start', attemptId: 'a1', revision: 2 })
    expect(late).toBe(resumed)
  })

  it('旧 attempt 的块不触发重开', () => {
    const frame = frames()
    let state = snapshot([], 0)
    state = chatReducer(state, frame.start('a1'))
    state = chatReducer(state, frame.chunk('a1', 0, { type: 'text-delta', text: '旧' }))
    state = chatReducer(state, frame.start('a2'))
    const stale = chatReducer(state, frame.chunk('a1', 1, { type: 'text-delta', text: '尾巴' }))
    expect(stale).toBe(state)
    expect(stale.rebaseline).toBe(0)
    expect(stale.liveText).toBe('')
  })

  it('切换尝试后已提交序号到达仍即时落行', () => {
    const frame = frames()
    let state = snapshot([], 0)
    state = chatReducer(state, frame.start('a1'))
    state = chatReducer(state, frame.chunk('a1', 0, { type: 'text-delta', text: '答' }))
    state = chatReducer(state, frame.end('a1', { kind: 'committed', eventType: 'assistant/message', seq: 1 }))
    state = chatReducer(state, frame.start('a2'))
    expect(state.settledSeqs).toEqual([1])
    expect(state.liveText).toBe('')

    state = chatReducer(state, { type: 'event', record: record('assistant/message', 1, { turn: 1, step: 1, message: { content: [{ type: 'text', text: '答' }] } }) })
    expect(state.rows).toEqual([{ kind: 'assistant', id: 'a-1', text: '答' }])
    expect(state.settledSeqs).toEqual([])
    // 补落行只清草稿，不把已经切过去的下一段 attempt 清掉。
    expect(state.attempt).toMatchObject({ attemptId: 'a2' })
  })

  it('思考增量进入实时缓冲，正文一开始就清掉', () => {
    const frame = frames()
    let state = snapshot([], 0)
    state = chatReducer(state, frame.start('a1'))
    state = chatReducer(state, frame.chunk('a1', 0, { type: 'reasoning-delta', index: 0, text: '先读' }))
    state = chatReducer(state, frame.chunk('a1', 1, { type: 'reasoning-delta', index: 0, text: '文件' }))
    expect(state.liveReasoning).toBe('先读文件')
    expect(state.liveText).toBe('')
    expect(state.attempt).not.toBeNull()
    state = chatReducer(state, frame.chunk('a1', 2, { type: 'text-delta', index: 1, text: '结论' }))
    expect(state.liveText).toBe('结论')
    expect(state.liveReasoning).toBe('')
  })

  it('思考增量不打断块序号，也不把正文当思考', () => {
    const frame = frames()
    let state = snapshot([], 0)
    state = chatReducer(state, frame.start('a1'))
    state = chatReducer(state, frame.chunk('a1', 0, { type: 'block-start', index: 0, blockType: 'reasoning' }))
    state = chatReducer(state, frame.chunk('a1', 1, { type: 'reasoning-delta', index: 0, text: '思考' }))
    expect(state.rebaseline).toBe(0)
    expect(state.liveReasoning).toBe('思考')
    expect(state.attempt?.nextIndex).toBe(2)
  })

  it('回合结束清掉实时思考，重连基线只认思考增量', () => {
    const frame = frames()
    let state = snapshot([], 0)
    state = chatReducer(state, frame.start('a1'))
    state = chatReducer(state, frame.chunk('a1', 0, { type: 'reasoning-delta', index: 0, text: '想想' }))
    const ended = chatReducer(state, frame.end('a1', { kind: 'abandoned' }))
    expect(ended.liveReasoning).toBe('')

    const reconnected = snapshot([], 0, {
      assistantStream: {
        revision: 2,
        activeAttempt: {
          attemptId: 'a2',
          revision: 2,
          nextIndex: 1,
          stream: [{ type: 'reasoning-chunks', time0: 1, index: 0, dt: [], texts: ['想', '想'] }],
        },
      },
    })
    expect(reconnected.liveReasoning).toBe('想想')
    expect(reconnected.liveText).toBe('')
  })

  it('传输错误保留已提交正文与流式草稿', () => {
    const frame = frames()
    let state = snapshot([user], 1)
    state = chatReducer(state, frame.start('a1'))
    state = chatReducer(state, frame.chunk('a1', 0, { type: 'text-delta', text: '半句' }))
    const errored = chatReducer(state, { type: 'stream-error', message: 'transport-closed' })
    expect(errored.rows).toEqual(state.rows)
    expect(errored.liveText).toBe('半句')
    expect(errored.streamError).toBe('transport-closed')
    expect(errored.attempt).toBeNull()
  })
})

describe('模型失败可见', () => {
  const retry = record('llm/retry', 2, {
    retryId: 'r1',
    turn: 1,
    step: 1,
    provider: 'deepseek',
    mode: 'normal',
    policyKey: 'default',
    retry: 2,
    maxRetries: 5,
    delayMs: 1_000,
    failure: { message: 'bad gateway', code: 'SERVER', status: 502 },
  })

  it('重试事件给出第几次与上限，正文到达后清除', () => {
    let state = snapshot([user], 1)
    expect(state.retry).toBeNull()
    state = chatReducer(state, { type: 'event', record: retry })
    expect(state.retry).toEqual({ attempt: 2, max: 5 })
    state = chatReducer(state, {
      type: 'event',
      record: record('assistant/message', 3, { turn: 1, step: 1, message: { content: [{ type: 'text', text: '好了' }] } }),
    })
    expect(state.retry).toBeNull()
  })

  it('无限重试不带上限', () => {
    const state = chatReducer(snapshot([user], 1), {
      type: 'event',
      record: record('llm/retry', 2, {
        retryId: 'r2', turn: 1, step: 1, provider: 'deepseek', mode: 'always',
        policyKey: 'default', retry: 3, delayMs: 1_000, failure: { message: 'bad', code: 'SERVER' },
      }),
    })
    expect(state.retry).toEqual({ attempt: 3, max: null })
  })

  it('回合最终失败给出文案与请求号，新回合开始时清除', () => {
    let state = snapshot([user], 1)
    state = chatReducer(state, { type: 'event', record: retry })
    state = chatReducer(state, {
      type: 'event',
      record: record('turn/end', 3, {
        turn: 1,
        reason: {
          kind: 'error',
          error: { message: 'The model upstream is unavailable.', code: 'SERVER', status: 502, requestId: 'req_abc123' },
        },
      }),
    })
    expect(state.retry).toBeNull()
    expect(state.failure).toEqual({
      message: 'The model upstream is unavailable.',
      code: 'SERVER',
      requestId: 'req_abc123',
    })
    state = chatReducer(state, { type: 'event', record: record('turn/start', 4, { turn: 2 }) })
    expect(state.failure).toBeNull()
  })

  it('请求号也能从 502 JSON 文案里提取', () => {
    const state = chatReducer(snapshot([user], 1), {
      type: 'event',
      record: record('turn/end', 2, {
        turn: 1,
        reason: {
          kind: 'error',
          error: { message: 'bad gateway {"error":{"message":"upstream","requestId":"req_json9"}}', code: 'SERVER' },
        },
      }),
    })
    expect(state.failure?.requestId).toBe('req_json9')
    expect(state.failure?.message).toContain('bad gateway')
  })

  it('云端错误体文案收成简短错误，请求号单独保留', () => {
    const state = chatReducer(snapshot([user], 1), {
      type: 'event',
      record: record('turn/end', 2, {
        turn: 1,
        reason: {
          kind: 'error',
          error: {
            message: '502: {"code":"upstream_unavailable","message":"The model upstream is unavailable.","type":"upstream_error","requestId":"req_abc123","param":null,"details":null}',
            code: 'SERVER',
          },
        },
      }),
    })
    expect(state.failure).toEqual({
      message: 'The model upstream is unavailable.',
      code: 'upstream_unavailable',
      requestId: 'req_abc123',
    })
  })

  it('429 从错误详情或 Retry-After 读出等待秒数', () => {
    const detailed = chatReducer(snapshot([user], 1), {
      type: 'event',
      record: record('turn/end', 2, {
        turn: 1,
        reason: {
          kind: 'error',
          error: {
            message: '429: {"code":"rate_limited","message":"all upstreams are rate limited."}',
            code: 'CLIENT',
            details: { retryAfterSeconds: 60 },
          },
        },
      }),
    })
    expect(detailed.failure).toMatchObject({ code: 'rate_limited', retryAfterSeconds: 60 })

    const header = chatReducer(snapshot([user], 1), {
      type: 'event',
      record: record('turn/end', 2, {
        turn: 1,
        reason: {
          kind: 'error',
          error: { message: '429 rate limited; Retry-After: 45', code: 'CLIENT' },
        },
      }),
    })
    expect(header.failure).toMatchObject({ code: 'CLIENT', retryAfterSeconds: 45 })
  })

  it('快照折叠能恢复等待中的重试提示', () => {
    const state = snapshot([user, retry], 2)
    expect(state.retry).toEqual({ attempt: 2, max: 5 })
  })
})

describe('actionOfFrame', () => {
  it('把三帧转成折叠动作', () => {
    expect(actionOfFrame({ type: 'snapshot', records: [], cursor: 2, projections: { asOfSeq: 2, values: {} } }))
      .toMatchObject({ type: 'snapshot', cursor: 2 })
    expect(actionOfFrame({ type: 'event', event: { type: 'turn/end', seq: 3, time: 0, data: {} } }))
      .toMatchObject({ type: 'event' })
    expect(actionOfFrame({
      type: 'assistant-stream',
      frame: { type: 'start', attemptId: 'a', revision: 1, startedAfterSeq: 2, turn: 1, step: 1 },
    })).toEqual({ type: 'assistant-start', attemptId: 'a', revision: 1 })
  })

  it('无法识别的帧不产生动作', () => {
    expect(actionOfFrame({ type: 'unknown' })).toBeUndefined()
    expect(actionOfFrame('nope')).toBeUndefined()
  })
})

describe('完整工具输出与思考耗时', () => {
  it('完整输出保留换行并封顶 50000 字符', () => {
    expect(resultOutput([{ type: 'text', text: '第一行\n第二行' }])).toBe('第一行\n第二行')
    const loud = 'x'.repeat(TOOL_OUTPUT_LIMIT + 100)
    expect(resultOutput([{ type: 'text', text: loud }]).length).toBe(TOOL_OUTPUT_LIMIT + 1)
  })

  it('实时思考的起止时间落到思考条目，历史回放不带耗时', () => {
    vi.useFakeTimers()
    vi.setSystemTime(1000)
    try {
      let state = chatReducer(emptyChat, { type: 'assistant-start', attemptId: 'a1', revision: 1 })
      state = chatReducer(state, {
        type: 'assistant-chunk', attemptId: 'a1', revision: 2, index: 0,
        chunk: { type: 'reasoning-delta', text: '想一下' },
      })
      vi.setSystemTime(3400)
      state = chatReducer(state, {
        type: 'assistant-chunk', attemptId: 'a1', revision: 3, index: 1,
        chunk: { type: 'text-delta', text: '答' },
      })
      state = chatReducer(state, {
        type: 'event',
        record: record('assistant/message', 1, {
          turn: 1,
          step: 1,
          message: { content: [{ type: 'reasoning', text: '想一下' }] },
        }),
      })
      const process = state.rows.find(row => row.kind === 'process')
      const thought = process?.kind === 'process'
        ? process.items.find(item => item.kind === 'reasoning')
        : undefined
      expect(thought?.kind === 'reasoning' ? thought.startedAt : undefined).toBe(1000)
      expect(thought?.kind === 'reasoning' ? thought.endedAt : undefined).toBe(3400)
    } finally {
      vi.useRealTimers()
    }

    const replay = snapshot([record('assistant/message', 1, {
      turn: 1,
      step: 1,
      message: { content: [{ type: 'reasoning', text: '历史思考' }] },
    })], 1)
    const replayed = replay.rows.find(row => row.kind === 'process')
    const item = replayed?.kind === 'process'
      ? replayed.items.find(entry => entry.kind === 'reasoning')
      : undefined
    expect(item?.kind === 'reasoning' ? item.startedAt : undefined).toBeUndefined()
  })
})

describe('中间过程旁白与最终回复分离', () => {
  it('带工具调用的文本进入过程组，最终正文只留无工具调用的最后一条', () => {
    const records = [
      record('user/message', 1, { source: { kind: 'user' }, content: [{ type: 'text', text: '开始' }] }),
      record('assistant/message', 2, {
        turn: 1,
        step: 1,
        message: { content: [
          { type: 'text', text: '我先读设计规范' },
          { type: 'tool-call', id: 'c1', name: 'file_read', arguments: '{}' },
        ] },
      }),
      record('assistant/message', 3, {
        turn: 1,
        step: 2,
        message: { content: [
          { type: 'text', text: '再写分片' },
          { type: 'tool-call', id: 'c2', name: 'prototype_stage_chunk', arguments: '{}' },
        ] },
      }),
      record('assistant/message', 4, {
        turn: 1,
        step: 3,
        message: { content: [{ type: 'text', text: '已完成：- **会员**：支持筛选' }] },
      }),
    ]
    const state = snapshot(records, 4)
    const process = state.rows.find(row => row.kind === 'process')
    const notes = process?.kind === 'process'
      ? process.items.filter(item => item.kind === 'note').map(item => item.text)
      : []
    expect(notes).toEqual(['我先读设计规范', '再写分片'])
    expect(state.rows.filter(row => row.kind === 'assistant').map(row => row.kind === 'assistant' ? row.text : ''))
      .toEqual(['已完成：- **会员**：支持筛选'])
  })
})
