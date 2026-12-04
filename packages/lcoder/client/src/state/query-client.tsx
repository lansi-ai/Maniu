/** 应用级查询客户端：统一重试与缓存节奏，每个渲染根各持一份稳定实例。 */

import { QueryClient, QueryClientContext, QueryClientProvider } from '@tanstack/react-query'
import { useContext, useState } from 'react'
import type { JSX, ReactNode } from 'react'

/** 应用级查询客户端提供者的属性。 */
export interface AppQueryProviderProps {
  readonly children: ReactNode
}

/**
 * 新建一个应用级 QueryClient。
 * 工作台数据以事件推送为主，窗口聚焦重取与自动重试只会添噪声，因此按关闭处理。
 * @returns 新的查询客户端。
 */
export function createAppQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        refetchOnWindowFocus: false,
        staleTime: 10_000,
        gcTime: 5 * 60_000,
      },
    },
  })
}

/**
 * 挂一个稳定的 QueryClient 并向下提供。
 * @param props - 需要查询上下文的子树。
 * @returns 带查询上下文的子树。
 */
export function AppQueryProvider(props: AppQueryProviderProps): JSX.Element {
  const [client] = useState(createAppQueryClient)
  return <QueryClientProvider client={client}>{props.children}</QueryClientProvider>
}

/**
 * 已有的查询上下文直接复用，没有时才新建一个。
 * 直接渲染工作室组件（不经入口）的单测因此不必自带 Provider。
 * @param props - 需要查询上下文的子树。
 * @returns 保证带查询上下文的子树。
 */
export function EnsureQueryClientProvider(props: AppQueryProviderProps): JSX.Element {
  const existing = useContext(QueryClientContext)
  if (existing !== undefined) return <>{props.children}</>
  return <AppQueryProvider>{props.children}</AppQueryProvider>
}
