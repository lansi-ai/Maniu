/**
 * `@maniu/kernel/project-templates` 的 Cordis 入口：全局挂载项目模板 Remote 与预览服务。
 *
 * 与 prototype Remote 同档：在第一条会话之前注册 `projectTemplates` 命名空间，
 * 供客户端列模板、释放项目、保存自建模板与启动本地预览。预览子进程由插件持有，
 * 插件销毁或应用退出时统一 `disposeAll`，不留孤儿进程。
 */

import type { Context } from '@deepseek-ai/cordis'

import { ProjectTemplatesController } from './controller.js'
import { ProjectDevServers } from './dev-server.js'

/** 插件名，与 loader 行一致。 */
export const name = 'lcoder-project-templates'

/**
 * 挂载项目模板 Remote 服务与预览子进程管理器。
 * @param ctx - 宿主上下文。
 */
export function apply(ctx: Context): void {
  const servers = new ProjectDevServers()
  new ProjectTemplatesController(ctx, servers)
  ctx.effect(() => () => servers.disposeAll(), 'lcoder-project-templates: dev servers')
}
