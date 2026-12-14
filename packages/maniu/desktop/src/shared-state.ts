/**
 * 主进程持有的跨窗口共享状态：审批/提问 pending 快照。
 *
 * 所有窗口都只消费这一份快照，不再各自按 waterfall 增删；快照每次变化后由
 * 主进程统一广播，新开或刷新的窗口用 `snapshot()` 首次拉取。
 */

import type { PendingInteractionSnapshot } from './contract.ts'

/** 共享状态变化监听；收到的是最新不可变快照。 */
export type SharedStateListener = (pending: readonly PendingInteractionSnapshot[]) => void

/** 跨窗口共享状态容器。 */
export interface SharedState {
  /** 新请求进来或同一 eventId 换代重投时覆盖对应项。 */
  upsertPending(value: PendingInteractionSnapshot): void
  /** 回执或撤回后移除一条；返回是否真的移除了。 */
  resolvePending(eventId: string): boolean
  /** 回合结束/停跑时清掉该会话名下的全部残留。 */
  clearSessionPending(sessionId: string): void
  /** 当前 pending 快照。 */
  snapshot(): readonly PendingInteractionSnapshot[]
}

/**
 * 建一个纯状态容器；不依赖 Electron，便于单测。
 * @param onChange - 每次快照实际变化后的回调；没有变化时不触发。
 * @returns 共享状态容器。
 */
export function createSharedState(onChange?: SharedStateListener): SharedState {
  let pending: readonly PendingInteractionSnapshot[] = []

  const publish = (next: readonly PendingInteractionSnapshot[]): void => {
    if (next === pending) return
    pending = next
    onChange?.(pending)
  }

  return {
    upsertPending(value) {
      const index = pending.findIndex(item => item.eventId === value.eventId)
      if (index < 0) {
        publish([...pending, value])
        return
      }
      const current = pending[index]
      if (current !== undefined
        && current.clientId === value.clientId
        && current.name === value.name
        && current.agentId === value.agentId
        && current.request === value.request) {
        return
      }
      publish(pending.map(item => (item.eventId === value.eventId ? value : item)))
    },
    resolvePending(eventId) {
      const next = pending.filter(item => item.eventId !== eventId)
      if (next.length === pending.length) return false
      publish(next)
      return true
    },
    clearSessionPending(sessionId) {
      const next = pending.filter(item => item.agentId !== sessionId)
      if (next.length !== pending.length) publish(next)
    },
    snapshot() {
      return pending
    },
  }
}
