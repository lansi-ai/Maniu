/**
 * 待答交互的全局缓存：主进程是唯一权威源，这里只保存它广播的快照。
 * 用 vanilla store 让每个协作流实例各建各的订阅，测试之间不互相污染。
 */

import { createStore, useStore } from 'zustand'
import type { StoreApi } from 'zustand'
import type { PendingInteractionSnapshot } from '@maniu/desktop/contract'
import type { StudioBridge } from '../prototype-studio/bridge.ts'

/** 只需要订阅与首拉这两个能力的宿主桥切面；不依赖主进程实现。 */
export type PendingBridge = Pick<StudioBridge, 'onPendingInteractions' | 'getPendingInteractions'>

/** 待答交互缓存的状态与操作。 */
export interface PendingStoreState {
  /** 主进程权威快照，顺序照原样保留。 */
  readonly items: readonly PendingInteractionSnapshot[]
  /**
   * 整体替换快照。
   * @param items - 新的权威快照。
   */
  setItems(items: readonly PendingInteractionSnapshot[]): void
  /**
   * 订阅宿主广播并立刻首拉一次。
   * @param bridge - 带待答交互能力的宿主桥。
   * @returns 取消订阅与忽略迟到首拉的清理函数。
   */
  bindBridge(bridge: PendingBridge): () => void
}

/** 待答交互缓存句柄。 */
export type PendingStore = StoreApi<PendingStoreState>

/**
 * 建一个独立的待答交互缓存。
 * @returns 新的 store 句柄。
 */
export function createPendingStore(): PendingStore {
  return createStore<PendingStoreState>()(set => ({
    items: [],
    setItems: (items) => { set({ items }) },
    bindBridge: (bridge) => {
      const off = bridge.onPendingInteractions?.((items) => { set({ items }) })
      let active = true
      // 首拉只补「广播之前已经存在」的卡片；卸载后迟到的结果直接丢弃。
      void bridge.getPendingInteractions?.()
        .then((items) => { if (active) set({ items }) })
        .catch(() => undefined)
      return () => {
        active = false
        off?.()
      }
    },
  }))
}

/** 进程级默认缓存；不注入 store 的调用方共用这一份。 */
export const defaultPendingStore: PendingStore = createPendingStore()

/**
 * 订阅某个待答交互缓存的快照。
 * @param store - 目标缓存；缺省用进程级默认实例。
 * @returns 当前权威快照。
 */
export function usePendingItems(store: PendingStore = defaultPendingStore): readonly PendingInteractionSnapshot[] {
  return useStore(store, state => state.items)
}
