/**
 * 手机扫码预览的跨窗状态缓存：主进程是唯一权威源，三个入口只订阅这一份 store。
 * 与 pending-store 一样用 vanilla store，测试之间不共享订阅与首拉结果。
 */

import { createStore, useStore } from 'zustand'
import type { StoreApi } from 'zustand'
import type { MobilePreviewBridge, MobilePreviewState } from '../prototype-studio/bridge.ts'

/** 未开启时的展示状态。 */
const IDLE_STATE: MobilePreviewState = {
  running: false,
  port: null,
  token: null,
  addresses: [],
  connectedCount: 0,
  version: 0,
}

/** 手机预览缓存的状态与操作。 */
export interface MobilePreviewStoreState {
  /** 主进程广播的最新状态。 */
  readonly state: MobilePreviewState
  /**
   * 整体替换状态；测试与本地回执都走这里。
   * @param state - 新的权威状态。
   */
  setStatus(state: MobilePreviewState): void
  /**
   * 订阅宿主广播并立刻首拉一次；重复调用同一个桥是幂等的。
   * @param bridge - 带手机预览能力的宿主桥。
   * @returns 取消订阅函数。
   */
  bindBridge(bridge: MobilePreviewBridge): () => void
  /**
   * AI 每轮改完原型后推送最新 HTML；同一个 syncKey 只推一次。
   * @param html - 当前展示的原型 HTML。
   * @param syncKey - 本轮内容标识，变化时推送。
   */
  syncHtml(html: string | null, syncKey: string | number | undefined): void
}

/** 手机预览缓存句柄。 */
export type MobilePreviewStore = StoreApi<MobilePreviewStoreState>

/**
 * 建一份独立的手机预览缓存。
 * @returns 新的 store 句柄。
 */
export function createMobilePreviewStore(): MobilePreviewStore {
  let generation = 0
  let activeBridge: MobilePreviewBridge | undefined
  let offBridge: (() => void) | undefined
  let lastSyncKey: string | number | undefined
  return createStore<MobilePreviewStoreState>()((set, get) => ({
    state: IDLE_STATE,
    setStatus: (state) => { set({ state }) },
    bindBridge: (bridge) => {
      const changed = bridge !== activeBridge
      const mine = ++generation
      offBridge?.()
      activeBridge = bridge
      // 同一桥重订阅只发生在组件重渲染，保留上次 syncKey，避免热更新自激循环。
      if (changed) lastSyncKey = undefined
      offBridge = bridge.onMobilePreviewState((state) => {
        if (mine === generation) set({ state })
      })
      let active = true
      void bridge.getMobilePreviewState()
        .then((state) => { if (active && mine === generation) set({ state }) })
        .catch(() => undefined)
      return () => {
        active = false
        if (mine !== generation) return
        offBridge?.()
        offBridge = undefined
        activeBridge = undefined
      }
    },
    syncHtml: (html, syncKey) => {
      const bridge = activeBridge
      if (bridge === undefined || html === null || html === '') return
      if (syncKey === undefined || lastSyncKey === syncKey || !get().state.running) return
      lastSyncKey = syncKey
      void bridge.updateMobilePreview({ html }).catch(() => {
        // 推送失败允许下一次 syncKey 重试，不让一次网络抖动永久堵住热同步。
        lastSyncKey = undefined
      })
    },
  }))
}

/** 进程级默认缓存；三个入口共用这一份。 */
export const defaultMobilePreviewStore: MobilePreviewStore = createMobilePreviewStore()

/**
 * 订阅某个手机预览缓存的状态。
 * @param store - 目标缓存；缺省用进程级默认实例。
 * @returns 当前权威状态。
 */
export function useMobilePreviewStatus(store: MobilePreviewStore = defaultMobilePreviewStore): MobilePreviewState {
  return useStore(store, state => state.state)
}
