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
  /** 原型页暂存视图：按工作区作用域会话隔离。 */
  prototypeStagedView: (scopeSessionId: string) => ['prototype', 'staged-view', scopeSessionId] as const,
  /** 原型页历史快照列表：与暂存视图分开失效。 */
  prototypeSnapshots: (scopeSessionId: string) => ['prototype', 'snapshots', scopeSessionId] as const,
  /** 原型页工作台蓝图：按工作区作用域会话隔离。 */
  prototypeBlueprint: (scopeSessionId: string) => ['prototype', 'blueprint', scopeSessionId] as const,
  /**
   * 需求详情里的单份评审报告。
   * @param path - 报告在仓库里的相对路径。
   * @returns 报告查询键。
   */
  requirementReport: (path: string) => ['requirement', 'report', path] as const,
  /**
   * 需求某一版本与上一版本的只读对照。
   * @param reqId - 需求编号。
   * @param version - 参与对照的版本号。
   * @returns 版本对照查询键。
   */
  requirementCompare: (reqId: string, version: string) => ['requirement', 'compare', reqId, version] as const,
  /**
   * 需求版本快照批注数据。
   * @param cacheKey - 作用域、需求与最新版本组成的缓存身份。
   * @returns 批注快照查询键。
   */
  requirementAnnotations: (cacheKey: string) => ['requirement', 'annotations', cacheKey] as const,
  /**
   * 任务提交验收所需的证据清单。
   * @param projectPath - 项目仓库路径。
   * @param taskId - 任务编号。
   * @returns 验收证据查询键。
   */
  taskEvidence: (projectPath: string, taskId: string) => ['task', 'evidence', projectPath, taskId] as const,
  /**
   * 云端资源目录：按资源类型与是否含草稿区分缓存。
   * @param kind - 资源类型；取全部时传 `all`。
   * @param includeDrafts - 是否包含草稿。
   * @returns 资源目录查询键。
   */
  cloudResources: (kind: string, includeDrafts: boolean) => ['cloud', 'resources', kind, includeDrafts] as const,
  /**
   * 单类云端资源列表：与目录缓存分开失效。
   * @param kind - 资源类型；取全部时传 `all`。
   * @param includeDrafts - 是否包含草稿。
   * @returns 资源列表查询键。
   */
  cloudResourceList: (kind: string, includeDrafts: boolean) => ['cloud', 'resource-list', kind, includeDrafts] as const,
  /**
   * 人才目录：全局与项目两库随项目与登录态变化。
   * @param projectPath - 当前项目根目录；没有项目时传空串。
   * @param signedIn - 云端是否已登录。
   * @returns 人才目录查询键。
   */
  talentCatalog: (projectPath: string, signedIn: boolean) => ['talents', 'catalog', projectPath, signedIn] as const,
  /**
   * 一个内置角色的详情（人设、插件组合与工具面）。
   * @param presetId - 基础 preset id。
   * @returns 内置详情查询键。
   */
  talentBuiltinDetail: (presetId: string) => ['talents', 'builtin-detail', presetId] as const,
} as const
