/**
 * 主窗口会话列表的全局缓存：宿主是唯一权威源，这里只保存列表与最近结束的会话。
 * 用 vanilla store 让每个渲染根各建各的订阅，测试之间不互相污染。
 */

import { createStore, useStore } from 'zustand'
import type { StoreApi } from 'zustand'
import type { HostEvent, RemoteResult } from '@maniu/desktop/contract'
import { summaryOf, type SessionSummary } from '../store.ts'

/** 会话目录变化的合并窗口：多窗口连续写操作只拉一次权威列表。 */
export const SESSIONS_CHANGED_DEBOUNCE_MS = 200

/** 最近结束会话的保留上限。 */
const FINISHED_LIMIT = 8

/** 会话缓存需要的宿主能力；只取三件事，不依赖具体的 preload 实现。 */
export interface SessionsBridge {
  /** 一元调用。 */
  readonly call: (namespace: string, method: string, args: object) => Promise<RemoteResult>
  /** 订阅宿主事件。 */
  readonly onEvent: (listener: (event: HostEvent) => void) => () => void
  /** 订阅会话目录变化。 */
  readonly onSessionsChanged: (listener: () => void) => () => void
}

/** `bindBridge` 的可选回调与节奏配置。 */
export interface SessionsBindOptions {
  /** 目录变化的防抖毫秒数；缺省用 `SESSIONS_CHANGED_DEBOUNCE_MS`。 */
  readonly debounceMs?: number
  /** 会话从 running 转为结束时通知；批量变化一次给出全部 id。 */
  readonly onSessionsEnded?: (ids: readonly string[]) => void
  /** 权威列表读取失败时通知。 */
  readonly onError?: (message: string) => void
}

/** 会话缓存的状态与操作。 */
export interface SessionsStoreState {
  /** 权威会话列表，始终按 updatedAt 降序。 */
  readonly sessions: readonly SessionSummary[]
  /** 最近结束的会话号，新的在前；重新 running 时立即移除。 */
  readonly finishedSessionIds: readonly string[]
  /** 最近一次列表读取失败的原因；成功读取后清空。 */
  readonly lastError: string | null
  /**
   * 整体替换列表；首份列表只记运行基线，不算会话结束。
   * @param items - 新的权威列表。
   */
  setSessions(items: readonly SessionSummary[]): void
  /**
   * 折叠一条宿主事件。
   * @param event - 宿主广播的事件。
   * @returns `refresh` 表示需要整表重读，`handled` 表示已就地更新，`ignored` 表示无关。
   */
  applyHostEvent(event: HostEvent): 'refresh' | 'handled' | 'ignored'
  /**
   * 拉一次权威列表；失败时写 `lastError` 并保留已有列表。
   * @param bridge - 至少带一元调用能力的宿主桥。
   * @returns 读取完成时 resolve。
   */
  refresh(bridge: Pick<SessionsBridge, 'call'>): Promise<void>
  /**
   * 订阅宿主事件与目录变化。
   * @param bridge - 带三项会话能力的宿主桥。
   * @param options - 可选的防抖窗口与回调。
   * @returns 注销监听并清掉在途防抖的清理函数。
   */
  bindBridge(bridge: SessionsBridge, options?: SessionsBindOptions): () => void
}

/** 会话缓存句柄。 */
export type SessionsStore = StoreApi<SessionsStoreState>

/**
 * 按更新时间从新到旧排序；入参不被修改。
 * @param sessions - 待排序的会话列表。
 * @returns 新数组。
 */
export function sortSessions(sessions: readonly SessionSummary[]): SessionSummary[] {
  return [...sessions].sort((left, right) => right.updatedAt - left.updatedAt)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 从 `session/list` 的回执里裁出会话摘要；结构不对时返回 undefined。 */
function itemsOf(value: unknown): readonly SessionSummary[] | undefined {
  if (!isRecord(value)) return undefined
  const items: unknown = value.items
  if (!Array.isArray(items)) return undefined
  return items.flatMap((item: unknown) => summaryOf(item) ?? [])
}

function sameIds(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index])
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 建一个独立的会话缓存。
 * @returns 新的 store 句柄。
 */
export function createSessionsStore(): SessionsStore {
  let previousRunning: ReadonlySet<string> | null = null
  let onSessionsEnded: ((ids: readonly string[]) => void) | undefined
  let onError: ((message: string) => void) | undefined

  return createStore<SessionsStoreState>()((set, get) => {
    /**
     * 单一落地点：排序、比较 running 集合、更新结束清单并通知。
     * @param next - 待落地的会话列表。
     */
    function commit(next: readonly SessionSummary[]): void {
      const sessions = sortSessions(next)
      const running = new Set<string>()
      for (const item of sessions) if (item.running) running.add(item.sessionId)
      const previous = previousRunning
      previousRunning = running
      const ended = previous === null ? [] : [...previous].filter(id => !running.has(id))
      const current = get().finishedSessionIds
      const finished = [...ended, ...current.filter(id => !ended.includes(id))]
        .filter(id => !running.has(id))
        .slice(0, FINISHED_LIMIT)
      set({
        sessions,
        ...(sameIds(current, finished) ? {} : { finishedSessionIds: finished }),
      })
      if (ended.length > 0) onSessionsEnded?.(ended)
    }

    return {
      sessions: [],
      finishedSessionIds: [],
      lastError: null,
      setSessions: (items) => { commit(items) },
      applyHostEvent: (event) => {
        const first: unknown = event.args[0]
        switch (event.name) {
          case 'api-session/added': {
            const summary = summaryOf(first)
            if (summary === undefined) return 'ignored'
            const current = get().sessions
            commit([...current.filter(item => item.sessionId !== summary.sessionId), summary])
            return 'handled'
          }
          case 'api-session/removed': {
            if (typeof first !== 'string') return 'ignored'
            commit(get().sessions.filter(item => item.sessionId !== first))
            return 'handled'
          }
          case 'api-session/status': {
            const running: unknown = event.args[1]
            if (typeof first !== 'string' || typeof running !== 'boolean') return 'ignored'
            const current = get().sessions
            if (!current.some(item => item.sessionId === first)) return 'ignored'
            // 一旦报运行中，空白壳就变成真实会话，切走也不能再从侧栏消失。
            commit(current.map(item => item.sessionId === first
              ? { ...item, running, ...(running ? { blank: false } : {}) }
              : item))
            return 'handled'
          }
          case 'api-session/activity': {
            const updatedAt: unknown = event.args[1]
            if (typeof first !== 'string' || typeof updatedAt !== 'number') return 'ignored'
            commit(get().sessions.map(item => item.sessionId === first
              ? { ...item, updatedAt, blank: false }
              : item))
            return 'handled'
          }
          case 'api-session/renamed':
            // 标题与时间以宿主权威列表为准，整表刷新一次。
            return 'refresh'
          default:
            return 'ignored'
        }
      },
      refresh: async (bridge) => {
        try {
          const answer = await bridge.call('session', 'list', { _request: {} })
          if (!answer.ok) {
            const message = `${answer.error.code}: ${answer.error.message}`
            set({ lastError: message })
            onError?.(message)
            return
          }
          const items = itemsOf(answer.value)
          if (items === undefined) return
          set({ lastError: null })
          commit(items)
        } catch (error: unknown) {
          const message = messageOf(error)
          set({ lastError: message })
          onError?.(message)
        }
      },
      bindBridge: (bridge, options) => {
        onSessionsEnded = options?.onSessionsEnded
        onError = options?.onError
        const debounceMs = options?.debounceMs ?? SESSIONS_CHANGED_DEBOUNCE_MS
        let timer: ReturnType<typeof setTimeout> | null = null
        const offEvent = bridge.onEvent((event) => {
          if (get().applyHostEvent(event) === 'refresh') void get().refresh(bridge)
        })
        const offChanged = bridge.onSessionsChanged(() => {
          if (timer !== null) clearTimeout(timer)
          timer = setTimeout(() => {
            timer = null
            void get().refresh(bridge)
          }, debounceMs)
        })
        return () => {
          if (timer !== null) clearTimeout(timer)
          timer = null
          onSessionsEnded = undefined
          onError = undefined
          offEvent()
          offChanged()
        }
      },
    }
  })
}

/**
 * 订阅某个会话缓存的列表。
 * @param store - 目标缓存。
 * @returns 当前排序后的会话列表。
 */
export function useSessions(store: SessionsStore): readonly SessionSummary[] {
  return useStore(store, state => state.sessions)
}

/**
 * 订阅某个会话缓存里最近结束的会话号。
 * @param store - 目标缓存。
 * @returns 最近结束的会话号列表。
 */
export function useFinishedSessionIds(store: SessionsStore): readonly string[] {
  return useStore(store, state => state.finishedSessionIds)
}
