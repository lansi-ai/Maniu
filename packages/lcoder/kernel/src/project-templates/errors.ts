/**
 * 项目模板 Remote 的失败词汇。
 *
 * 与 `prototype/errors.ts` 同一口径：typert Gateway 只保留 `RemoteError` 的 code 与
 * message，其它抛出物会折成 `gateway/internal`；因此每个 Remote 方法都必须经过
 * `toRemoteError`，让界面能按 `PROJECT_TEMPLATES/*` 分支并展示中文诊断。
 */

import { RemoteError, remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'

/** 项目模板失败的稳定 code。 */
export type ProjectTemplateErrorCode =
  | 'PROJECT_TEMPLATES/TEMPLATE_NOT_FOUND'
  | 'PROJECT_TEMPLATES/TARGET_NOT_EMPTY'
  | 'PROJECT_TEMPLATES/INVALID_INPUT'
  | 'PROJECT_TEMPLATES/DEV_SERVER_TIMEOUT'
  | 'PROJECT_TEMPLATES/FAILED'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** 模板 id 不存在或已被删除。 */
    'PROJECT_TEMPLATES/TEMPLATE_NOT_FOUND': Record<string, never>
    /** 目标目录不是空目录，或已有同名文件。 */
    'PROJECT_TEMPLATES/TARGET_NOT_EMPTY': Record<string, never>
    /** 模板 id、项目名、分类等输入不合法。 */
    'PROJECT_TEMPLATES/INVALID_INPUT': Record<string, never>
    /** 本地预览服务在时限内没有就绪。 */
    'PROJECT_TEMPLATES/DEV_SERVER_TIMEOUT': Record<string, never>
    /** 未分类的项目模板失败；`message` 带原始原因。 */
    'PROJECT_TEMPLATES/FAILED': Record<string, never>
  }
}

/** 带稳定 code 的项目模板业务错误。 */
export class ProjectTemplateError extends Error {
  /**
   * @param message - 中文可读原因。
   * @param code - 稳定失败 code。
   */
  constructor(message: string, readonly code: ProjectTemplateErrorCode) {
    super(message)
    this.name = 'ProjectTemplateError'
  }
}

/**
 * 把任意抛出物折成 typert 的 RemoteError；已是 RemoteError 的原样返回。
 * @param error - Remote 方法体内任一步骤的失败。
 * @returns 带稳定 code 的 RemoteError。
 */
export function toRemoteError(error: unknown): RemoteError {
  const remote = remoteErrorOf(error)
  if (remote !== undefined) return remote
  if (error instanceof ProjectTemplateError) return new RemoteError(error.code, error.message, {})
  return new RemoteError(
    'PROJECT_TEMPLATES/FAILED',
    error instanceof Error ? error.message : String(error),
    {},
    { cause: error },
  )
}
