/** 跨窗口共享 pending 快照：upsert 覆盖、回执移除、按会话清理与变化广播。 */
import { describe, expect, it, vi } from 'vitest'
import type { PendingInteractionSnapshot } from '../src/contract.ts'
import { createSharedState } from '../src/shared-state.ts'

function item(eventId: string, agentId = 's1', clientId = 'c1'): PendingInteractionSnapshot {
  return {
    eventId,
    clientId,
    name: 'approval/request',
    request: { toolName: 'bash', reason: `why-${eventId}` },
    agentId,
  }
}

describe('createSharedState', () => {
  it('upsert 新项、同 eventId 换代覆盖，并只在实际变化时广播', () => {
    const onChange = vi.fn()
    const state = createSharedState(onChange)
    expect(state.snapshot()).toEqual([])

    const first = item('e1')
    state.upsertPending(first)
    state.upsertPending(item('e2', 's2'))
    expect(state.snapshot().map(value => value.eventId)).toEqual(['e1', 'e2'])
    expect(onChange).toHaveBeenCalledTimes(2)

    // 完全相同的一条不重复广播。
    state.upsertPending(first)
    expect(onChange).toHaveBeenCalledTimes(2)

    // 重连后同 eventId 带新 clientId 重投时覆盖旧代际。
    state.upsertPending(item('e1', 's1', 'c2'))
    expect(state.snapshot().find(value => value.eventId === 'e1')?.clientId).toBe('c2')
    expect(onChange).toHaveBeenCalledTimes(3)
  })

  it('resolvePending 移除一条；不存在时不广播并返回 false', () => {
    const onChange = vi.fn()
    const state = createSharedState(onChange)
    state.upsertPending(item('e1'))
    state.upsertPending(item('e2'))

    expect(state.resolvePending('missing')).toBe(false)
    expect(onChange).toHaveBeenCalledTimes(2)

    expect(state.resolvePending('e1')).toBe(true)
    expect(state.snapshot().map(value => value.eventId)).toEqual(['e2'])
    expect(onChange).toHaveBeenCalledTimes(3)
  })

  it('clearSessionPending 只清该会话，其它会话的 pending 保序保留', () => {
    const onChange = vi.fn()
    const state = createSharedState(onChange)
    state.upsertPending(item('e1', 's1'))
    state.upsertPending(item('e2', 's2'))
    state.upsertPending(item('e3', 's1'))
    expect(onChange).toHaveBeenCalledTimes(3)

    state.clearSessionPending('s1')
    expect(state.snapshot().map(value => value.eventId)).toEqual(['e2'])
    expect(onChange).toHaveBeenCalledTimes(4)

    // 没有该会话的残留时不重复广播。
    state.clearSessionPending('s1')
    expect(onChange).toHaveBeenCalledTimes(4)
  })
})
