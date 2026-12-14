/**
 * 项目模板宿主 Remote：模板列表、释放、自建保存/删除与本地预览服务。
 *
 * 全部方法返回裸业务值；失败抛 `RemoteError`，由 typert 折成 `{ ok: false, error }`。
 * 模板存储与预览进程都在宿主侧完成，渲染端只看到元数据、文件数与服务 URL。
 */

import type { Context } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'

import type { ProjectDevServers } from './dev-server.js'
import { performDevServerAction } from './dev-server.js'
import { ProjectTemplateError, toRemoteError } from './errors.js'
import {
  createProjectFromTemplate,
  deleteUserProjectTemplate,
  listProjectTemplates,
  saveProjectTemplateFromWorkspace,
} from './store.js'
import type {
  CreateFromTemplateInput,
  CreateProjectFromTemplateValue,
  DeleteUserProjectTemplateInput,
  DeleteUserProjectTemplateValue,
  DevServerInput,
  DevServerStatus,
  ProjectTemplateListValue,
  SaveProjectTemplateInput,
  SaveProjectTemplateValue,
} from './types.js'

/**
 * 把存储层的普通错误折成更有分支价值的项目模板 code。
 * @param error - 存储层抛出物。
 * @returns 业务错误或原错误。
 */
function classifyStoreError(error: unknown): unknown {
  if (!(error instanceof Error)) return error
  const message = error.message
  if (message.includes('模板不存在')) return new ProjectTemplateError(message, 'PROJECT_TEMPLATES/TEMPLATE_NOT_FOUND')
  if (message.includes('目标目录不是空的') || message.includes('已存在同名文件')
    || message.includes('已存在同名条目')) {
    return new ProjectTemplateError(message, 'PROJECT_TEMPLATES/TARGET_NOT_EMPTY')
  }
  if (message.includes('不合法') || message.includes('不能为空') || message.includes('不能删除')
    || message.includes('目标目录不存在') || message.includes('目标路径不是目录')) {
    return new ProjectTemplateError(message, 'PROJECT_TEMPLATES/INVALID_INPUT')
  }
  return error
}

/** 项目模板 Remote 服务。 */
export class ProjectTemplatesController extends TypertRemoteService {
  /**
   * @param ctx - 宿主上下文。
   * @param servers - 按工作区隔离的预览服务管理器。
   */
  constructor(ctx: Context, private readonly servers: ProjectDevServers) {
    super(ctx, 'projectTemplates', { namespace: 'projectTemplates' })
  }

  /**
   * 列出内置模板与本机自建模板。
   * @returns 模板元数据列表。
   * @throws {RemoteError} 读取失败。
   */
  @Remote
  list(): Promise<ProjectTemplateListValue> {
    return this.perform(() => ({ templates: listProjectTemplates() }))
  }

  /**
   * 按模板释放一套全栈项目到空目标目录。
   * @param input - 模板 id、项目名、目标目录与可选补充说明。
   * @returns 已写入文件与关键路径。
   * @throws {RemoteError} 模板不存在、目标目录不合法或写盘失败。
   */
  @Remote
  createProject(input: CreateFromTemplateInput): Promise<CreateProjectFromTemplateValue> {
    return this.perform(() => createProjectFromTemplate(input))
  }

  /**
   * 把现有工作区脱敏打包成自建模板。
   * @param input - 工作区与模板元数据。
   * @returns 新模板、文件数与跳过项。
   * @throws {RemoteError} 工作区不合法或写盘失败。
   */
  @Remote
  saveFromWorkspace(input: SaveProjectTemplateInput): Promise<SaveProjectTemplateValue> {
    return this.perform(() => saveProjectTemplateFromWorkspace(input))
  }

  /**
   * 删除一套自建模板。
   * @param input - 模板 id。
   * @returns 删除结果。
   * @throws {RemoteError} id 不合法或目标是内置模板。
   */
  @Remote
  deleteUserTemplate(input: DeleteUserProjectTemplateInput): Promise<DeleteUserProjectTemplateValue> {
    return this.perform(() => deleteUserProjectTemplate(input.id))
  }

  /**
   * 启动、停止或查询某个工作区的本地预览服务。
   * @param input - 工作区与动作。
   * @returns 动作后的服务状态。
   * @throws {RemoteError} 启动命令缺失、10 秒未就绪或子进程提前退出。
   */
  @Remote
  devServer(input: DevServerInput): Promise<DevServerStatus> {
    return this.perform(async () => {
      try {
        return await performDevServerAction(this.servers, input)
      } catch (error: unknown) {
        if (error instanceof Error && error.message.includes('10 秒内没有就绪')) {
          throw new ProjectTemplateError(error.message, 'PROJECT_TEMPLATES/DEV_SERVER_TIMEOUT')
        }
        throw error
      }
    })
  }

  /**
   * 跑一段业务分支并把失败统一折成 RemoteError。
   * @param operation - 同步或异步业务分支。
   * @returns 业务值本身，不再套结果信封。
   * @throws {RemoteError} 分支失败经分类与 `toRemoteError` 转换后的失败。
   */
  private async perform<T>(operation: () => T | Promise<T>): Promise<T> {
    try {
      return await operation()
    } catch (error: unknown) {
      throw toRemoteError(classifyStoreError(error))
    }
  }
}
