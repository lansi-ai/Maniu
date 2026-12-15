/** 锁定当前构建的 DSH 版本和远程操作。 */

import { createRequire } from 'node:module'

/**
 * 单版本构建。升级分支整组替换版本、上游基线与目录接口，主线只保留验收通过的组合。
 */
export const engine = {
  version: '0.2.2-alpha.2',
  upstream: 'ce7073d51254c26cd63b22a60835b8f948deb447',
  catalog: 'session/modelCatalog',
} as const

/**
 * 从宿主的包解析起点确认实际版本，避免开发态和独立发布载荷混用。
 * @param entry - 发布态宿主入口，开发态与桌面包共用依赖。
 */
export function verifyEngine(entry: string | undefined): void {
  const manifest: unknown = createRequire(entry ?? import.meta.url)('@deepseek-ai/dsh/package.json')
  if (typeof manifest !== 'object' || manifest === null || !('version' in manifest)
    || manifest.version !== engine.version) throw new Error(`宿主版本不匹配，请使用 DSH ${engine.version}`)
}
