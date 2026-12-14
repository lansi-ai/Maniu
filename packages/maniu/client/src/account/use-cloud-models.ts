/** 云端已发布模型列表的读取面：登录后读取，窗口聚焦时复查。 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { cloudFace, type CloudModel } from './cloud.ts'

/** 列表状态；`unknown` 与空列表分开，避免把查询失败说成没有模型。 */
export type CloudModelList =
  | { readonly kind: 'idle' }
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly models: readonly CloudModel[] }
  | { readonly kind: 'empty' }
  | { readonly kind: 'unknown'; readonly detail: string }

/** 外壳读到的模型列表与复查函数。 */
export interface CloudModelsSession {
  readonly list: CloudModelList
  /** 重新读一次；并发调用共享同一个在途请求。 */
  readonly refresh: () => Promise<void>
}

/**
 * 订阅云端模型列表。
 * @param enabled - 已登录且宿主就绪时为 true；false 时不发请求。
 * @returns 列表状态与刷新函数。
 */
export function useCloudModels(enabled: boolean): CloudModelsSession {
  const [list, setList] = useState<CloudModelList>({ kind: 'idle' })
  const flight = useRef<Promise<void> | null>(null)
  const alive = useRef(true)

  const refresh = useCallback((): Promise<void> => {
    if (!enabled) return Promise.resolve()
    if (flight.current !== null) return flight.current
    setList(current => current.kind === 'ready' || current.kind === 'empty' ? current : { kind: 'loading' })
    const run = (async () => {
      const answer = await cloudFace.models()
      if (!alive.current) return
      if (!answer.ok) {
        setList({ kind: 'unknown', detail: `${answer.error.code}: ${answer.error.message}` })
        return
      }
      setList(answer.value.length === 0
        ? { kind: 'empty' }
        : { kind: 'ready', models: answer.value })
    })().finally(() => { flight.current = null })
    flight.current = run
    return run
  }, [enabled])

  useEffect(() => {
    alive.current = true
    if (!enabled) {
      setList({ kind: 'idle' })
      return
    }
    void refresh()
    const onFocus = (): void => { void refresh() }
    window.addEventListener('focus', onFocus)
    return () => {
      alive.current = false
      window.removeEventListener('focus', onFocus)
    }
  }, [enabled, refresh])

  return { list, refresh }
}
