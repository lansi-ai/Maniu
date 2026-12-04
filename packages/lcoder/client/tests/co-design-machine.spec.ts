/** 协作流状态机的时序契约：正常顺序、乱序、迟到帧、跨轮隔离、回滚与断流。 */

import { describe, expect, it } from 'vitest'
import { createActor } from 'xstate'
import type { StreamFrame } from '@maniu/desktop/contract'
import { coDesignMachine, type StudioTurnEcho } from '../src/prototype-studio/co-design-machine.ts'

/** 一轮回显；只要发出时刻与指令，锚点在本文件里保持为空。 */
function turn(sentAt: number, instruction = '把主按钮改成主色'): StudioTurnEcho {
  return { instruction, anchors: [], sentAt }
}

/** 一条 `session/follow` 的宿主持久事件帧。 */
function eventFrame(type: string, seq: number, data: unknown): unknown {
  return { type: 'event', event: { type, seq, time: 0, data } }
}

/** 包成跟随流的物品帧。 */
function item(value: unknown): StreamFrame {
  return { kind: 'item', value }
}

/** `prototype_stage` 的成功结果帧。 */
function stagedResult(turnNumber: number, callId: string, seq: number): StreamFrame {
  return item({
    type: 'event',
    event: {
      type: 'tool/result',
      seq,
      time: 0,
      data: {
        message: {
          toolCallId: callId,
          isError: false,
          content: [{ type: 'text', text: `{"ok":true,"turn":${String(turnNumber)}}` }],
        },
      },
    },
  })
}

describe('协作流状态机', () => {
  it('正常顺序：回显 → 回合开始 → 运行 → 暂存预览 → 回合结束收束', () => {
    const actor = createActor(coDesignMachine).start()
    actor.send({ type: 'SYNC_TURN', turn: turn(1_000), at: 1_000 })
    expect(actor.getSnapshot().value).toBe('awaitingTurnStart')

    actor.send({ type: 'STREAM_FRAME', frame: item(eventFrame('turn/start', 1, { turn: 1 })), at: 1_100 })
    expect(actor.getSnapshot().value).toBe('running')
    expect(actor.getSnapshot().context.turnNumber).toBe(1)

    actor.send({
      type: 'STREAM_FRAME',
      frame: item(eventFrame('tool/call', 2, { callId: 'call-1', name: 'prototype_stage', arguments: '{}' })),
      at: 1_200,
    })
    actor.send({ type: 'STREAM_FRAME', frame: stagedResult(1, 'call-1', 3), at: 1_300 })
    expect(actor.getSnapshot().value).toBe('running')
    expect(actor.getSnapshot().context.previewSeq).toBe(1)
    expect(actor.getSnapshot().context.previewed).toBe(true)

    actor.send({
      type: 'STREAM_FRAME',
      frame: item(eventFrame('assistant/message', 4, {
        turn: 1,
        message: { content: [{ type: 'text', text: '主按钮已改成主色' }] },
      })),
      at: 2_000,
    })
    actor.send({
      type: 'STREAM_FRAME',
      frame: item(eventFrame('turn/end', 5, { turn: 1, reason: { kind: 'completed' } })),
      at: 3_000,
    })

    const settled = actor.getSnapshot()
    expect(settled.value).toBe('idle')
    expect(settled.context.completedSeq).toBe(1)
    expect(settled.context.clearPendingSeq).toBe(1)
    expect(settled.context.rounds).toHaveLength(1)
    expect(settled.context.rounds[0]?.seconds).toBe(2)
    expect(settled.context.rounds[0]?.reply).toBe('主按钮已改成主色')
    expect(settled.context.rounds[0]?.error).toBeUndefined()
  })

  it('#05ad91 乱序：turn/start 先到也能收束出完整轮次，且回合号不被清空', () => {
    const actor = createActor(coDesignMachine).start()
    actor.send({ type: 'STREAM_FRAME', frame: item(eventFrame('turn/start', 1, { turn: 2 })), at: 1_000 })
    expect(actor.getSnapshot().value).toBe('running')
    expect(actor.getSnapshot().context.turnNumber).toBe(2)
    expect(actor.getSnapshot().context.echo).toBeNull()

    actor.send({
      type: 'STREAM_FRAME',
      frame: item(eventFrame('tool/call', 2, { callId: 'call-1', name: 'prototype_stage', arguments: '{}' })),
      at: 1_100,
    })
    actor.send({ type: 'SYNC_TURN', turn: turn(1_500, '只改当前页'), at: 1_500 })

    const attached = actor.getSnapshot()
    expect(attached.value).toBe('running')
    expect(attached.context.turnNumber).toBe(2)
    expect(attached.context.echo?.sentAt).toBe(1_500)
    expect(attached.context.feed.trail).toHaveLength(1)

    actor.send({
      type: 'STREAM_FRAME',
      frame: item(eventFrame('assistant/message', 3, {
        turn: 2,
        message: { content: [{ type: 'text', text: '第二轮结果' }] },
      })),
      at: 1_600,
    })
    actor.send({
      type: 'STREAM_FRAME',
      frame: item(eventFrame('turn/end', 4, { turn: 2, reason: { kind: 'completed' } })),
      at: 2_000,
    })

    const settled = actor.getSnapshot()
    expect(settled.value).toBe('idle')
    expect(settled.context.turnNumber).toBe(2)
    expect(settled.context.rounds).toHaveLength(1)
    expect(settled.context.rounds[0]?.instruction).toBe('只改当前页')
    expect(settled.context.rounds[0]?.sentAt).toBe(1_500)
    expect(settled.context.rounds[0]?.reply).toBe('第二轮结果')
    expect(settled.context.rounds[0]?.trail).toHaveLength(1)
    expect(settled.context.completedSeq).toBe(1)
  })

  it('极速乱序：回合先收束、指令后到，只并回历史而不重复计数', () => {
    const actor = createActor(coDesignMachine).start()
    actor.send({ type: 'STREAM_FRAME', frame: item(eventFrame('turn/start', 1, { turn: 2 })), at: 1_000 })
    actor.send({
      type: 'STREAM_FRAME',
      frame: item(eventFrame('turn/end', 2, { turn: 2, reason: { kind: 'completed' } })),
      at: 2_000,
    })

    const early = actor.getSnapshot()
    expect(early.value).toBe('idle')
    expect(early.context.rounds).toHaveLength(0)
    expect(early.context.completedSeq).toBe(1)
    expect(early.context.unclaimedSettled).not.toBeNull()

    actor.send({ type: 'SYNC_TURN', turn: turn(2_500, '第三轮指令'), at: 2_500 })

    const merged = actor.getSnapshot()
    expect(merged.value).toBe('idle')
    expect(merged.context.rounds).toHaveLength(1)
    expect(merged.context.rounds[0]?.instruction).toBe('第三轮指令')
    expect(merged.context.rounds[0]?.sentAt).toBe(2_500)
    expect(merged.context.rounds[0]?.seconds).toBe(1)
    expect(merged.context.completedSeq).toBe(1)
    expect(merged.context.unclaimedSettled).toBeNull()
  })

  it('旧回合迟到帧隔离：等回合开始时忽略旧 turn/end、重复 turn/start 与停跑回执', () => {
    const actor = createActor(coDesignMachine).start()
    actor.send({ type: 'SYNC_TURN', turn: turn(1_000, '第一轮'), at: 1_000 })
    actor.send({ type: 'STREAM_FRAME', frame: item(eventFrame('turn/start', 1, { turn: 1 })), at: 1_100 })
    actor.send({
      type: 'STREAM_FRAME',
      frame: item(eventFrame('turn/end', 2, { turn: 1, reason: { kind: 'completed' } })),
      at: 2_000,
    })
    expect(actor.getSnapshot().context.rounds).toHaveLength(1)

    actor.send({ type: 'SYNC_TURN', turn: turn(3_000, '第二轮'), at: 3_000 })
    expect(actor.getSnapshot().value).toBe('awaitingTurnStart')

    actor.send({
      type: 'STREAM_FRAME',
      frame: item(eventFrame('turn/end', 3, { turn: 1, reason: { kind: 'completed' } })),
      at: 4_000,
    })
    actor.send({ type: 'STREAM_FRAME', frame: item(eventFrame('turn/start', 4, { turn: 1 })), at: 4_100 })
    actor.send({ type: 'HOST_STATUS', running: false, at: 4_200 })

    const stillWaiting = actor.getSnapshot()
    expect(stillWaiting.value).toBe('awaitingTurnStart')
    expect(stillWaiting.context.rounds).toHaveLength(1)
    expect(stillWaiting.context.completedSeq).toBe(1)
    expect(stillWaiting.context.clearPendingSeq).toBe(1)
    expect(stillWaiting.context.turnNumber).toBeNull()
    expect(stillWaiting.context.echo?.sentAt).toBe(3_000)
  })

  it('跨轮回复不串台：上一轮正文不会变成下一轮的回复', () => {
    const actor = createActor(coDesignMachine).start()
    actor.send({ type: 'SYNC_TURN', turn: turn(1_000, '第一轮'), at: 1_000 })
    actor.send({ type: 'STREAM_FRAME', frame: item(eventFrame('turn/start', 1, { turn: 1 })), at: 1_100 })
    actor.send({
      type: 'STREAM_FRAME',
      frame: item(eventFrame('assistant/message', 2, {
        turn: 1,
        message: { content: [{ type: 'text', text: '第一轮结果' }] },
      })),
      at: 1_200,
    })
    actor.send({
      type: 'STREAM_FRAME',
      frame: item(eventFrame('turn/end', 3, { turn: 1, reason: { kind: 'completed' } })),
      at: 2_000,
    })
    expect(actor.getSnapshot().context.rounds[0]?.reply).toBe('第一轮结果')

    actor.send({ type: 'SYNC_TURN', turn: turn(3_000, '第二轮'), at: 3_000 })
    actor.send({ type: 'STREAM_FRAME', frame: item(eventFrame('turn/start', 4, { turn: 2 })), at: 3_100 })
    actor.send({
      type: 'STREAM_FRAME',
      frame: item(eventFrame('turn/end', 5, { turn: 2, reason: { kind: 'completed' } })),
      at: 4_000,
    })

    const settled = actor.getSnapshot()
    expect(settled.context.rounds).toHaveLength(2)
    expect(settled.context.rounds[1]?.reply).toBe('')
    expect(settled.context.rounds[1]?.seconds).toBe(1)
  })

  it('发送失败回滚：撤回回显后回到空态，不累加历史与计数', () => {
    const actor = createActor(coDesignMachine).start()
    actor.send({ type: 'SYNC_TURN', turn: turn(1_000), at: 1_000 })
    expect(actor.getSnapshot().value).toBe('awaitingTurnStart')
    expect(actor.getSnapshot().context.echo?.sentAt).toBe(1_000)

    actor.send({ type: 'SYNC_TURN', at: 1_100 })

    const rolledBack = actor.getSnapshot()
    expect(rolledBack.value).toBe('idle')
    expect(rolledBack.context.echo).toBeNull()
    expect(rolledBack.context.turnNumber).toBeNull()
    expect(rolledBack.context.rounds).toHaveLength(0)
    expect(rolledBack.context.completedSeq).toBe(0)
    expect(rolledBack.context.clearPendingSeq).toBe(0)
  })

  it('错误与断流：流级错误、回合失败原因与运行态回落都收束成失败或正常轮次', () => {
    const streamError = createActor(coDesignMachine).start()
    streamError.send({ type: 'SYNC_TURN', turn: turn(1_000), at: 1_000 })
    streamError.send({ type: 'STREAM_FRAME', frame: item(eventFrame('turn/start', 1, { turn: 1 })), at: 1_100 })
    streamError.send({
      type: 'STREAM_FRAME',
      frame: { kind: 'error', error: { code: 'E_DISCONNECT', message: '通道断开' } },
      at: 1_200,
    })
    const disconnected = streamError.getSnapshot()
    expect(disconnected.value).toBe('idle')
    expect(disconnected.context.rounds).toHaveLength(1)
    expect(disconnected.context.rounds[0]?.error).toBe('通道断开 (E_DISCONNECT)')
    expect(disconnected.context.completedSeq).toBe(1)

    const turnError = createActor(coDesignMachine).start()
    turnError.send({ type: 'SYNC_TURN', turn: turn(1_000), at: 1_000 })
    turnError.send({ type: 'STREAM_FRAME', frame: item(eventFrame('turn/start', 1, { turn: 1 })), at: 1_100 })
    turnError.send({
      type: 'STREAM_FRAME',
      frame: item(eventFrame('turn/end', 2, {
        turn: 1,
        reason: { kind: 'error', error: { message: '默认模型未配置', code: 'MODEL_NOT_CONFIGURED' } },
      })),
      at: 1_200,
    })
    const failed = turnError.getSnapshot()
    expect(failed.value).toBe('idle')
    expect(failed.context.rounds[0]?.error).toBe('默认模型未配置 (MODEL_NOT_CONFIGURED)')

    const hostStopped = createActor(coDesignMachine).start()
    hostStopped.send({ type: 'SYNC_TURN', turn: turn(1_000), at: 1_000 })
    hostStopped.send({ type: 'STREAM_FRAME', frame: item(eventFrame('turn/start', 1, { turn: 1 })), at: 1_100 })
    hostStopped.send({ type: 'HOST_STATUS', running: true, at: 1_200 })
    hostStopped.send({ type: 'HOST_STATUS', running: false, at: 1_300 })
    const stopped = hostStopped.getSnapshot()
    expect(stopped.value).toBe('idle')
    expect(stopped.context.rounds).toHaveLength(1)
    expect(stopped.context.rounds[0]?.error).toBeUndefined()
    expect(stopped.context.completedSeq).toBe(1)
    expect(stopped.context.lastClosedTurnNumber).toBe(1)
  })

  it('#T-443 停跑先收束、回合错误后到：错误回填到已收束轮次且不重复追加', () => {
    const actor = createActor(coDesignMachine).start()
    actor.send({ type: 'SYNC_TURN', turn: turn(1_000), at: 1_000 })
    actor.send({ type: 'STREAM_FRAME', frame: item(eventFrame('turn/start', 1, { turn: 1 })), at: 1_100 })
    actor.send({ type: 'HOST_STATUS', running: true, at: 1_200 })
    actor.send({ type: 'HOST_STATUS', running: false, at: 1_300 })

    const stopped = actor.getSnapshot()
    expect(stopped.value).toBe('idle')
    expect(stopped.context.rounds).toHaveLength(1)
    expect(stopped.context.rounds[0]?.error).toBeUndefined()

    actor.send({
      type: 'STREAM_FRAME',
      frame: item(eventFrame('turn/end', 2, {
        turn: 1,
        reason: { kind: 'error', error: { message: 'The stream was interrupted.', code: 'PI_AI_ERROR' } },
      })),
      at: 1_400,
    })

    const settled = actor.getSnapshot()
    expect(settled.value).toBe('idle')
    expect(settled.context.rounds).toHaveLength(1)
    expect(settled.context.rounds[0]?.error).toContain('The stream was interrupted.')
    expect(settled.context.rounds[0]?.error).toContain('PI_AI_ERROR')
    // 这一轮已经收束过：回填不得再推进计数。
    expect(settled.context.completedSeq).toBe(1)
    expect(settled.context.clearPendingSeq).toBe(1)
  })

  it('#T-443 回填守卫：旧回合号与补放帧都不改末轮错误', () => {
    const actor = createActor(coDesignMachine).start()
    actor.send({ type: 'SYNC_TURN', turn: turn(1_000), at: 1_000 })
    actor.send({ type: 'STREAM_FRAME', frame: item(eventFrame('turn/start', 1, { turn: 2 })), at: 1_100 })
    actor.send({ type: 'HOST_STATUS', running: true, at: 1_200 })
    actor.send({ type: 'HOST_STATUS', running: false, at: 1_300 })
    expect(actor.getSnapshot().context.lastClosedTurnNumber).toBe(2)

    const interruptedEnd = (turnNumber: number): StreamFrame => item(eventFrame('turn/end', 3, {
      turn: turnNumber,
      reason: { kind: 'error', error: { message: 'The stream was interrupted.', code: 'PI_AI_ERROR' } },
    }))

    actor.send({ type: 'STREAM_FRAME', frame: interruptedEnd(1), at: 1_400 })
    expect(actor.getSnapshot().context.rounds[0]?.error).toBeUndefined()

    actor.send({ type: 'STREAM_FRAME', frame: interruptedEnd(2), replay: true, at: 1_500 })
    const guarded = actor.getSnapshot()
    expect(guarded.value).toBe('idle')
    expect(guarded.context.rounds).toHaveLength(1)
    expect(guarded.context.rounds[0]?.error).toBeUndefined()
    expect(guarded.context.completedSeq).toBe(1)
    expect(guarded.context.clearPendingSeq).toBe(1)
  })
})
