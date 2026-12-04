/** 工作室的查询键：TanStack Query 的缓存身份，按数据用途收拢在一处。 */

/**
 * 全部应用级查询键。
 * 以「领域/用途」两段起头，失效时按前缀一次清干净。
 */
export const queryKeys = {
  modelCatalog: () => ['studio', 'model-catalog'] as const,
  /** 主窗口模型目录：状态形状与工作室不同，单独占用一份缓存。 */
  appModelCatalog: () => ['app', 'model-catalog'] as const,
  prototypeStaged: (scopeSessionId: string) => ['prototype', 'staged', scopeSessionId] as const,
} as const
