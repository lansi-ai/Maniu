/**
 * 主窗口的界面偏好：左侧导航收起态与会话侧栏宽度。
 *
 * 两个值都要跨重启保留，因此读写都落在本地存储；存储键与取值格式沿用旧实现，
 * 老版本写下的值读回来仍可用。存储不可用或内容损坏时静默回到默认值，不影响界面。
 */

import { createStore, useStore } from 'zustand'
import type { StoreApi } from 'zustand'

/** 左侧导航收起的存储键；值固定为 `'1'` 或 `'0'`。 */
export const LEFT_NAV_COLLAPSED_KEY = 'lcoder.ui.leftNavCollapsed'

/** 会话侧栏宽度的存储键；值是像素整数。 */
export const CHAT_SIDEBAR_WIDTH_KEY = 'lcoder.chat.sidebarWidth'

/** 会话侧栏默认宽度。 */
export const CHAT_SIDEBAR_DEFAULT_WIDTH = 248

/** 会话侧栏最小宽度。 */
export const CHAT_SIDEBAR_MIN_WIDTH = 200

/** 会话侧栏最大宽度。 */
export const CHAT_SIDEBAR_MAX_WIDTH = 420

/** 界面偏好需要的最小存储能力；jsdom 与桌面 WebView 都满足。 */
export interface UiStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

/** 界面偏好的状态与操作。 */
export interface UiStoreState {
  /** 左侧导航是否收起；只影响非对话页。 */
  readonly leftNavCollapsed: boolean
  /** 对话页会话侧栏宽度，200–420 之间的整数像素。 */
  readonly chatSidebarWidth: number
  /**
   * 设置左侧导航收起态并写回存储。
   * @param collapsed - 收起为 true。
   */
  setLeftNavCollapsed(collapsed: boolean): void
  /** 在收起与展开之间切换一次。 */
  toggleLeftNavCollapsed(): void
  /**
   * 设置会话侧栏宽度并写回存储；越界值按可拖拽范围夹取。
   * @param width - 目标像素宽度。
   */
  setChatSidebarWidth(width: number): void
}

/** 界面偏好句柄。 */
export type UiStore = StoreApi<UiStoreState>

/**
 * 取本地存储；宿主禁用存储或没有 `localStorage` 时返回 undefined。
 * @returns 可用存储或 undefined。
 */
function uiStorage(): UiStorage | undefined {
  try {
    return globalThis.localStorage
  } catch {
    // 隐私模式或沙箱里访问属性即抛错，按「没有存储」处理。
    return undefined
  }
}

/**
 * 读一次存储键；读取失败按缺失处理。
 * @param storage - 本地存储；不可用时传 undefined。
 * @param key - 存储键。
 * @returns 已存值或 null。
 */
function readItem(storage: UiStorage | undefined, key: string): string | null {
  if (storage === undefined) return null
  try {
    return storage.getItem(key)
  } catch {
    return null
  }
}

/**
 * 写一次存储键；失败时保留本次会话的内存值。
 * @param storage - 本地存储；不可用时传 undefined。
 * @param key - 存储键。
 * @param value - 待写入的字符串。
 */
function writeItem(storage: UiStorage | undefined, key: string, value: string): void {
  if (storage === undefined) return
  try {
    storage.setItem(key, value)
  } catch {
    // 配额满或被拒绝时不把持久化失败抛给界面。
  }
}

/**
 * 读取左侧导航收起态；未写过、损坏或存储不可用时按展开处理。
 * @param storage - 本地存储；不可用时传 undefined。
 * @returns 收起态为 true。
 */
function readLeftNavCollapsed(storage: UiStorage | undefined): boolean {
  return readItem(storage, LEFT_NAV_COLLAPSED_KEY) === '1'
}

/**
 * 把任意宽度折成可用的侧栏宽度；无法解析时用默认值，越界时夹到 200–420。
 * @param raw - 存储里的原始字符串。
 * @returns 200 到 420 之间的整数像素。
 */
function widthOf(raw: string | null): number {
  const parsed = raw === null ? Number.NaN : Number(raw)
  if (!Number.isFinite(parsed)) return CHAT_SIDEBAR_DEFAULT_WIDTH
  return Math.min(CHAT_SIDEBAR_MAX_WIDTH, Math.max(CHAT_SIDEBAR_MIN_WIDTH, Math.round(parsed)))
}

/**
 * 建一个独立的界面偏好 store；每个渲染根各持一份，测试之间不互相污染。
 * @param storage - 可注入的存储，缺省读 `globalThis.localStorage`。
 * @returns 新的 store 句柄。
 */
export function createUiStore(storage: UiStorage | undefined = uiStorage()): UiStore {
  return createStore<UiStoreState>()((set, get) => ({
    leftNavCollapsed: readLeftNavCollapsed(storage),
    chatSidebarWidth: widthOf(readItem(storage, CHAT_SIDEBAR_WIDTH_KEY)),
    setLeftNavCollapsed: (collapsed) => {
      set({ leftNavCollapsed: collapsed })
      writeItem(storage, LEFT_NAV_COLLAPSED_KEY, collapsed ? '1' : '0')
    },
    toggleLeftNavCollapsed: () => {
      get().setLeftNavCollapsed(!get().leftNavCollapsed)
    },
    setChatSidebarWidth: (width) => {
      const next = widthOf(String(width))
      set({ chatSidebarWidth: next })
      writeItem(storage, CHAT_SIDEBAR_WIDTH_KEY, String(next))
    },
  }))
}

/**
 * 订阅界面偏好的一部分。
 * @param store - 目标 store。
 * @param selector - 从完整状态里挑出要渲染的字段。
 * @returns 选中值；相关字段变化时重渲染。
 */
export function useUiStore<Value>(store: UiStore, selector: (state: UiStoreState) => Value): Value {
  return useStore(store, selector)
}
