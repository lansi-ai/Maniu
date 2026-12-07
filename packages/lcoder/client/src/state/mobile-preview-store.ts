/**
 * 手机扫码预览的跨窗状态缓存：局域网服务由主进程广播，云端短链由账号面读写。
 * 三个入口只订阅这一份 vanilla store；测试之间不共享订阅、登录态与在途请求。
 */

import { createStore, useStore } from 'zustand'
import type { StoreApi } from 'zustand'
import { cloudFace } from '../account/cloud.ts'
import type { CloudMobilePreviewValue } from '../account/cloud.ts'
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

/** 预览的传输模式；云端走公网短链，局域网走本机 HTTP。 */
export type MobilePreviewMode = 'cloud' | 'lan'

/** 当前云端预览；比内核返回值少一层 Result 信封。 */
export type MobilePreviewCloud = CloudMobilePreviewValue

/** 云端失败的可展示分类；`login` 表示需要先登录慢牛云。 */
export type MobilePreviewCloudError = 'login' | 'failed' | null

/** 手机预览缓存的状态与操作。 */
export interface MobilePreviewStoreState {
  /** 局域网服务的权威状态。 */
  readonly state: MobilePreviewState
  /** 当前传输模式；未登录时保持局域网。 */
  readonly mode: MobilePreviewMode
  /** 慢牛云是否可用；首次读登录态前为 null。 */
  readonly cloudAvailable: boolean | null
  /** 当前云端短链；空表示云端未开启或已删除。 */
  readonly cloud: MobilePreviewCloud | null
  /** 云端请求在途。 */
  readonly cloudBusy: boolean
  /** 云端失败分类。 */
  readonly cloudError: MobilePreviewCloudError
  /**
   * 整体替换局域网状态；测试与本地回执都走这里。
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
  /**
   * 读一次云端登录态；并发调用共享同一个在途请求。
   * @returns 登录态读取完成。
   */
  detectCloud(): Promise<void>
  /**
   * 按当前模式开启预览；已开启且 HTML 变化时复用同一条短链或局域网服务原地更新。
   * @param html - 当前展示的原型 HTML。
   * @param syncKey - 本轮内容标识，用作首次上传的去重基线。
   * @returns 开启或更新完成。
   */
  ensureActive(html: string, syncKey?: string | number): Promise<void>
  /**
   * 显式切换传输模式；未登录切云端只给出提示，切走时销毁另一路预览。
   * @param mode - 目标模式。
   * @param html - 当前展示的原型 HTML。
   * @returns 切换完成。
   */
  switchMode(mode: MobilePreviewMode, html: string): Promise<void>
  /** 停止当前模式的预览并释放短链或局域网端口。 */
  stop(): Promise<void>
  /** 清空全部缓存与在途标记；测试隔离用。 */
  reset(): void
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
  let lastCloudSyncKey: string | number | undefined
  // 云端短链与局域网服务各自记住已上传的 HTML，避免同一份内容被重复推送。
  let lastCloudHtml: string | undefined
  let lastLanHtml: string | undefined
  let detectFlight: Promise<void> | undefined
  let cloudFlight: Promise<void> | undefined
  let modeTouched = false
  return createStore<MobilePreviewStoreState>()((set, get) => ({
    state: IDLE_STATE,
    mode: 'lan',
    cloudAvailable: null,
    cloud: null,
    cloudBusy: false,
    cloudError: null,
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
      if (html === null || html === '') return
      if (get().mode === 'cloud') {
        const cloud = get().cloud
        if (cloud === null || syncKey === undefined || lastCloudSyncKey === syncKey) return
        lastCloudSyncKey = syncKey
        void cloudFace.upsertMobilePreview({ id: cloud.id, html }).then((answer) => {
          if (answer.ok) {
            lastCloudHtml = html
            set({ cloud: answer.value })
          } else {
            lastCloudSyncKey = undefined
            set({ cloudError: 'failed' })
          }
        }).catch(() => {
          lastCloudSyncKey = undefined
          set({ cloudError: 'failed' })
        })
        return
      }
      const bridge = activeBridge
      if (bridge === undefined || syncKey === undefined || lastSyncKey === syncKey || !get().state.running) return
      lastSyncKey = syncKey
      void bridge.updateMobilePreview({ html }).then(() => {
        lastLanHtml = html
      }).catch(() => {
        // 推送失败允许下一次 syncKey 重试，不让一次网络抖动永久堵住热同步。
        lastSyncKey = undefined
      })
    },
    detectCloud: () => {
      if (detectFlight !== undefined) return detectFlight
      const mine = generation
      detectFlight = (async () => {
        const answer = await cloudFace.state()
        if (mine !== generation) return
        const available = answer.ok && answer.value.signedIn
        set({ cloudAvailable: available })
        if (available && !modeTouched) set({ mode: 'cloud' })
        if (!available) {
          lastCloudSyncKey = undefined
          set({ cloud: null, cloudError: null })
        }
      })().finally(() => { detectFlight = undefined })
      return detectFlight
    },
    ensureActive: (html, syncKey) => {
      if (html === '') return Promise.resolve()
      const run = async (): Promise<void> => {
        if (get().cloudAvailable === null) await get().detectCloud()
        const { mode, cloudAvailable, cloud } = get()
        if (mode === 'cloud' && cloudAvailable === true) {
          if (cloudFlight !== undefined) return cloudFlight
          if (cloud !== null && html === lastCloudHtml) return
          cloudFlight = (async () => {
            set({ cloudBusy: true, cloudError: null })
            const answer = await cloudFace.upsertMobilePreview(
              cloud === null ? { html } : { id: cloud.id, html },
            )
            if (answer.ok) {
              lastCloudHtml = html
              lastCloudSyncKey = syncKey
              set({ cloud: answer.value, cloudBusy: false })
            } else {
              set({
                cloudBusy: false,
                cloudError: answer.error.code === 'needs_login' || answer.error.code === 'unauthorized'
                  ? 'login' : 'failed',
              })
            }
          })().finally(() => { cloudFlight = undefined })
          return cloudFlight
        }
        const bridge = activeBridge
        if (bridge === undefined) return
        if (!get().state.running) {
          await bridge.startMobilePreview({ html })
          lastLanHtml = html
          return
        }
        if (html !== lastLanHtml) {
          await bridge.updateMobilePreview({ html })
          lastLanHtml = html
        }
      }
      return run()
    },
    switchMode: (mode, html) => {
      const current = get().mode
      if (mode === current) return Promise.resolve()
      if (mode === 'cloud' && get().cloudAvailable !== true) {
        set({ cloudError: 'login' })
        return Promise.resolve()
      }
      modeTouched = true
      set({ mode, cloudError: null })
      if (current === 'cloud') {
        const id = get().cloud?.id
        lastCloudSyncKey = undefined
        lastCloudHtml = undefined
        set({ cloud: null })
        if (id !== undefined) void cloudFace.deleteMobilePreview({ id })
      } else {
        lastLanHtml = undefined
        if (get().state.running) void activeBridge?.stopMobilePreview()
      }
      return get().ensureActive(html)
    },
    stop: async () => {
      if (get().mode === 'cloud') {
        const id = get().cloud?.id
        lastCloudSyncKey = undefined
        lastCloudHtml = undefined
        set({ cloud: null, cloudBusy: false, cloudError: null })
        if (id !== undefined) await cloudFace.deleteMobilePreview({ id })
        return
      }
      lastLanHtml = undefined
      await activeBridge?.stopMobilePreview()
    },
    reset: () => {
      generation += 1
      offBridge?.()
      offBridge = undefined
      activeBridge = undefined
      detectFlight = undefined
      cloudFlight = undefined
      lastSyncKey = undefined
      lastCloudSyncKey = undefined
      lastCloudHtml = undefined
      lastLanHtml = undefined
      modeTouched = false
      set({
        state: IDLE_STATE,
        mode: 'lan',
        cloudAvailable: null,
        cloud: null,
        cloudBusy: false,
        cloudError: null,
      })
    },
  }))
}

/** 进程级默认缓存；三个入口共用这一份。 */
export const defaultMobilePreviewStore: MobilePreviewStore = createMobilePreviewStore()

/**
 * 订阅某个手机预览缓存的状态。
 * @param store - 目标缓存；缺省用进程级默认实例。
 * @returns 当前缓存状态。
 */
export function useMobilePreviewStatus(store: MobilePreviewStore = defaultMobilePreviewStore): MobilePreviewStoreState {
  return useStore(store, current => current)
}
