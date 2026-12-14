/** AI 沉淀用的前端代码目录只读扫描：限定后缀、硬预算与四档优先级，不写回磁盘。 */

import { readdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'

/** 单个文件名上限：24 KB。 */
export const RESOURCE_SCAN_FILE_LIMIT_BYTES = 24 * 1024

/** 一次扫描的正文总上限：160 KB。 */
export const RESOURCE_SCAN_TOTAL_LIMIT_BYTES = 160 * 1024

/** 一次扫描最多保留的文件数。 */
export const RESOURCE_SCAN_FILE_LIMIT_COUNT = 40

/** 永远不进入的目录；构建产物、依赖、测试与本地状态都不属于设计源码。 */
const SKIPPED_DIRECTORIES = new Set([
  'node_modules', '.git', 'dist', 'build', '.next', '.nuxt', 'coverage', 'out',
  'lib', 'target', '.turbo', '.vite', '.dsh-home', '.spec',
  'tests', '__tests__', 'test', 'scripts', 'delivery', 'e2e', 'cypress', 'playwright',
])

/** 参与扫描的源码后缀。 */
const SOURCE_EXTENSIONS = new Set([
  '.css', '.scss', '.less', '.html', '.htm', '.tsx', '.jsx', '.vue', '.svelte', '.ts', '.js',
])

/** 允许进扫描的主题配置 JSON 文件名。 */
const THEME_CONFIG_NAMES = new Set(['tokens.json', 'theme.json', 'design-tokens.json', 'package.json'])

/** 组件后缀：页面型组件比散落组件优先。 */
const COMPONENT_EXTENSIONS = new Set(['.vue', '.svelte', '.tsx', '.jsx'])

/** 样式后缀：全局主题与样式属于第一档。 */
const STYLE_EXTENSIONS = new Set(['.css', '.scss', '.less'])

/** 页面目录：匹配路径中任意一段 pages/views/screens/routes/layouts。 */
const PAGE_DIRECTORY = /(?:^|\/)(?:pages?|views?|screens?|routes?|layouts?)\//iu

/** 导航与演示线索：命中它的普通脚本也能说明页面结构。 */
const FEATURE_HINT = /router|routes|labels|menu|nav|mock|demo|sample/iu

/** 一份被选中的源码文件。 */
export interface ScannedResourceCodeFile {
  /** 相对所选根目录的路径，统一用 `/` 分隔。 */
  readonly relativePath: string
  /** 截断到硬预算内的 UTF-8 正文。 */
  readonly content: string
}

/** 目录扫描结果。 */
export interface ScannedResourceCodeDir {
  /** 所选目录的最后一段名称，仅用于展示。 */
  readonly dirName: string
  /** 按四档优先级排序、受硬预算约束的源码文件。 */
  readonly files: readonly ScannedResourceCodeFile[]
  /** 因预算或读取失败而丢弃的文件数。 */
  readonly skippedCount: number
}

interface Candidate {
  readonly relativePath: string
  readonly fullPath: string
  readonly rank: number
}

/**
 * 判定是否为测试、声明或构建配置，这类文件不进入扫描。
 * @param name - 文件名，不含目录。
 * @returns 需要排除时为 true。
 */
function isExcludedFile(name: string): boolean {
  return name.includes('.spec.')
    || name.includes('.test.')
    || name.endsWith('.d.ts')
    || /^(?:vite|vitest)\.config\./u.test(name)
    || name.startsWith('tsconfig.')
}

/**
 * 四档无损排序：0 全局样式与主题，1 页面型组件，2 其余组件与结构线索脚本，3 其余脚本。
 * @param relativePath - 相对所选根目录的 `/` 路径。
 * @returns 0 至 3 的优先级，越小越先纳入。
 */
function priorityRank(relativePath: string): number {
  const name = basename(relativePath)
  const extension = name.slice(name.lastIndexOf('.')).toLowerCase()
  if (STYLE_EXTENSIONS.has(extension)
    || /^tailwind\.config\./u.test(name)
    || (THEME_CONFIG_NAMES.has(name) && name !== 'package.json')
    || name === 'index.html') return 0
  if (COMPONENT_EXTENSIONS.has(extension) || extension === '.html') {
    if (PAGE_DIRECTORY.test(relativePath) || /^App\.(?:vue|tsx|jsx)$/u.test(name)) return 1
    return 2
  }
  if ((extension === '.ts' || extension === '.js') && FEATURE_HINT.test(relativePath)) return 2
  return 3
}

/**
 * 递归只读扫描一个前端代码目录。
 *
 * 只收白名单源码与主题配置；依赖、构建产物、测试与本地状态目录整个跳过。
 * 单文件 24 KB、总数 40 个、正文合计 160 KB，超出预算的文件计入 `skippedCount`。
 * @param dirPath - 用户选中的目录绝对路径。
 * @returns 排序并截断后的文件清单；不抛错给调用方的读取失败按跳过处理。
 */
export function scanResourceCodeDirectory(dirPath: string): ScannedResourceCodeDir {
  const candidates: Candidate[] = []
  const stack = ['']
  while (stack.length > 0) {
    const relativeDir = stack.pop()
    if (relativeDir === undefined) continue
    const fullDir = relativeDir === '' ? dirPath : join(dirPath, relativeDir)
    let entries
    try {
      entries = readdirSync(fullDir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const relativePath = relativeDir === '' ? entry.name : `${relativeDir}/${entry.name}`
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRECTORIES.has(entry.name)) stack.push(relativePath)
        continue
      }
      if (!entry.isFile() || isExcludedFile(entry.name)) continue
      const extension = entry.name.slice(entry.name.lastIndexOf('.')).toLowerCase()
      if (!SOURCE_EXTENSIONS.has(extension) && !THEME_CONFIG_NAMES.has(entry.name)) continue
      candidates.push({ relativePath, fullPath: join(fullDir, entry.name), rank: priorityRank(relativePath) })
    }
  }

  candidates.sort((left, right) =>
    left.rank - right.rank || left.relativePath.localeCompare(right.relativePath),
  )

  const files: ScannedResourceCodeFile[] = []
  let totalBytes = 0
  let skippedCount = 0
  for (const candidate of candidates) {
    if (files.length >= RESOURCE_SCAN_FILE_LIMIT_COUNT) {
      skippedCount += 1
      continue
    }
    let buffer
    try {
      buffer = readFileSync(candidate.fullPath)
    } catch {
      skippedCount += 1
      continue
    }
    const truncated = buffer.subarray(0, RESOURCE_SCAN_FILE_LIMIT_BYTES).toString('utf8')
    const bytes = Buffer.byteLength(truncated, 'utf8')
    if (totalBytes + bytes > RESOURCE_SCAN_TOTAL_LIMIT_BYTES) {
      skippedCount += 1
      continue
    }
    totalBytes += bytes
    files.push({ relativePath: candidate.relativePath, content: truncated })
  }

  return { dirName: basename(dirPath), files, skippedCount }
}
