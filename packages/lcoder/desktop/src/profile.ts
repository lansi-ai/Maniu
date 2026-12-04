/** 把发布 profile 落到 DSH home；只写 `profiles/lcoder`，不碰其他 profile。 */

import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

/** 仓库根：`packages/lcoder/desktop/lib/types` 往上五级。 */
export const REPO_ROOT = resolve(import.meta.dirname, '../../../../..')

/**
 * 发布 profile 的追加层来源，按顺序拼接：先插入纯宿主基础行，再装配十个角色，
 * 再关全局 per-agent 工具行，再关只服务上游 UI 的宿主行，最后补工作台 preset。
 */
export const RELEASE_PROFILE_SOURCES = [
  'base-host.cordis.yml',
  'desktop-profile.patch.yml',
  'host-only-profile.patch.yml',
  'host-only-minimal.patch.yml',
  'host-workbench.patch.yml',
] as const

/** 装配源里的文档目录占位行；落盘时替换成本 home 下真实存在的目录。 */
const DOCUMENTS_LINE = /^(\s*documentsDirectory:\s*).*$/mu

/** 云端 `/v1` 基地址的发布默认；与 kernel `cloud/plugin.ts` 的默认一致。 */
export const DEFAULT_CLOUD_BASE_URL = 'http://127.0.0.1:5091/v1'

/**
 * `llm-pi-ai` 云路由的基地址行（`!!js` 表达式）。
 *
 * 只认大写 `baseURL`：`lcoder-cloud` 控制器用的是小写 `baseUrl`，另见
 * {@link CONTROLLER_BASE_URL_LINE}。settings 写入按 JSON 克隆整个命名空间，
 * 残留未求值的表达式节点会让整批 `mutate` 被拒，所以落盘前必须物化成字面量。
 */
const PROVIDER_BASE_URL_LINE = /^(\s*baseURL:\s*)!!js[^\r\n]*$/gmu

/** `lcoder-cloud` 控制器的基地址行（`!!js` 表达式）；与上面同源同值。 */
const CONTROLLER_BASE_URL_LINE = /^(\s*baseUrl:\s*)!!js[^\r\n]*$/gmu

/** 物化后仍残留的基地址表达式：宁可落盘失败，也不带病启动。 */
const LEFTOVER_BASE_URL_EXPRESSION = /^\s*baseUrl(?:URL)?:\s*!!js/imu

/** 用户持久化区段的横幅；本行以下的行每次启动原样保留。 */
const USER_OVERRIDES_BANNER = '# lcoder:user-overrides —— 本行以下是重启时保留的用户设置（默认模型、角色绑定、自定义 provider 等），勿手改。'

/** 上一份发布基线各块的摘要行；用来区分「用户改过」与「发布基线换版/重排」。 */
const BASELINE_DIGESTS_PREFIX = '# lcoder:release-baseline-digests '

/** 一条 `agent-default-model` 覆盖的 id。 */
const DEFAULT_MODEL_ID = 'agent-default-model'

/** 云端模型 provider 与控制器在 patch 里的 id。 */
const LLM_ID = 'llm-pi-ai'
const CLOUD_ID = 'lcoder-cloud'

/**
 * 求值后的云端基地址：环境变量优先，退到本机 mock。
 * @returns 去掉首尾空白的绝对地址。
 */
export function cloudBaseUrlFromEnv(): string {
  return process.env.LCODER_CLOUD_BASE_URL?.trim() || DEFAULT_CLOUD_BASE_URL
}

/**
 * 解析装配源目录：开发态读仓内 `lcoder/`，发布态读 `resources/profile/`。
 * @param packaged - Electron `app.isPackaged`。
 * @param resourcesPath - 打包态资源目录；开发态忽略。
 * @returns 装配源目录的绝对路径。
 */
export function releaseProfileSourceDir(packaged: boolean, resourcesPath: string): string {
  return packaged ? join(resourcesPath, 'profile') : join(REPO_ROOT, 'lcoder')
}

/**
 * 拼出发布 profile 的 `cordis.patch.yml` 正文。
 * @param sourceDir - 含 `RELEASE_PROFILE_SOURCES` 的目录。
 * @param documents - 本 home 下真实存在的文档目录。
 * @param cloudBaseUrl - 云端基地址；缺省取 `LCODER_CLOUD_BASE_URL`，再退到本机 mock。
 * @returns 追加层 YAML 文本，云端地址已是单引号字面量。
 */
export function composeReleasePatch(
  sourceDir: string,
  documents: string,
  cloudBaseUrl: string = cloudBaseUrlFromEnv(),
): string {
  const quoted = `'${documents.replaceAll("'", "''")}'`
  const endpoint = `'${(cloudBaseUrl.trim() || DEFAULT_CLOUD_BASE_URL).replaceAll("'", "''")}'`
  const sections = RELEASE_PROFILE_SOURCES.map(file => readFileSync(join(sourceDir, file), 'utf8').trimEnd())
  const composed = `${sections.join('\n\n')}\n`
  if (!DOCUMENTS_LINE.test(composed)) {
    throw new Error(`lcoder desktop: 发布 profile 缺少 documentsDirectory 行（PITFALLS W-08）：${sourceDir}`)
  }
  const materialized = composed
    .replace(DOCUMENTS_LINE, `$1${quoted}`)
    .replace(PROVIDER_BASE_URL_LINE, `$1${endpoint}`)
    .replace(CONTROLLER_BASE_URL_LINE, `$1${endpoint}`)
  if (LEFTOVER_BASE_URL_EXPRESSION.test(materialized)) {
    throw new Error(`lcoder desktop: 发布 profile 里还有未物化的云端 baseURL 表达式：${sourceDir}`)
  }
  return materialized
}

/** 顶层 patch 行块：一条 `- id:` 覆盖，或一组 `- insert:`。 */
interface PatchBlock {
  /** 覆盖行的 id；`insert` 组没有 id。 */
  readonly id: string | undefined
  /** 块内原始行，首行是列 0 的 `- ` 项。 */
  readonly lines: readonly string[]
  /** 块在原文里的起始行号，用于区分发布基线与用户区段。 */
  readonly start: number
}

/** 映射项在块内的位置、缩进与它的行内值。 */
interface MapEntry {
  readonly index: number
  readonly indent: number
  readonly value: string
}

/** 行首空格数；缩进只用空格，制表符在调用处单独判为坏文件。 */
function leadingIndent(line: string): number {
  return line.length - line.trimStart().length
}

/** 取 YAML 标量的字面值：去引号、去行尾注释。 */
function unquoteScalar(raw: string): string {
  const value = raw.trim()
  const double = value.startsWith('"')
  if (double || value.startsWith("'")) {
    const quote = double ? '"' : "'"
    const end = value.lastIndexOf(quote)
    if (end > 0) return double ? value.slice(1, end) : value.slice(1, end).replaceAll("''", "'")
  }
  return value.replace(/\s+#.*$/u, '').trim()
}

/** 单行引号/括号是否配对；块标量内容不参与检查。 */
function hasUnbalancedFlow(line: string): boolean {
  const stack: string[] = []
  let single = false
  let double = false
  for (let index = 0; index < line.length; index++) {
    const char = line[index] ?? ''
    if (single) {
      if (char === "'" && line[index + 1] === "'") index++
      else if (char === "'") single = false
      continue
    }
    if (double) {
      if (char === '\\') index++
      else if (char === '"') double = false
      continue
    }
    if (char === '#' && (index === 0 || /\s/u.test(line[index - 1] ?? ''))) break
    if (char === "'") single = true
    else if (char === '"') double = true
    else if (char === '[' || char === '{') stack.push(char)
    else if (char === ']' || char === '}') {
      const opening = stack.pop()
      if (opening === undefined || (opening === '[') !== (char === ']')) return true
    }
  }
  return single || double || stack.length > 0
}

/**
 * 按顶层 `- ` 项切分 patch 行块。
 *
 * 只做结构检查（缩进、引号/括号配对、块标量跳过），够用来判断旧文件还能不能安全
 * 合并，不追求完整 YAML 语义。返回 undefined 表示旧文件已损坏，调用方回退发布基线。
 * @param text - `cordis.patch.yml` 正文。
 * @returns 行块列表；结构不合法时 undefined。
 */
function splitPatchBlocks(text: string): PatchBlock[] | undefined {
  const lines = text.split(/\r?\n/u)
  const blocks: PatchBlock[] = []
  let current: string[] | undefined
  let currentStart = 0
  let scalarIndent: number | undefined

  const close = (): boolean => {
    if (current === undefined) return true
    const header = current[0] ?? ''
    if (header.startsWith('- insert:')) {
      blocks.push({ id: undefined, lines: current, start: currentStart })
    } else {
      const match = /^-\s+id:\s*(.*)$/u.exec(header)
      const id = match === null ? '' : unquoteScalar(match[1] ?? '')
      if (id === '') return false
      blocks.push({ id, lines: current, start: currentStart })
    }
    current = undefined
    return true
  }

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? ''
    const indent = leadingIndent(line)
    if (scalarIndent !== undefined) {
      if (line.trim() === '' || indent > scalarIndent) {
        current?.push(line)
        continue
      }
      scalarIndent = undefined
    }
    if (line.trim() === '') {
      current?.push(line)
      continue
    }
    if (line.trimStart().startsWith('#')) {
      // 列 0 的注释在块外丢弃；块内注释跟随所在块，两侧都不参与结构判断。
      if (indent > 0) current?.push(line)
      continue
    }
    if (indent > 0) {
      if (current === undefined) return undefined
      if (line.slice(0, indent).includes('\t')) return undefined
      if (hasUnbalancedFlow(line)) return undefined
      current.push(line)
      if (/(?:^|\s)[>|][-+]?\d*\s*$/u.test(line)) scalarIndent = indent
      continue
    }
    if (!/^-(?:\s|$)/u.test(line)) return undefined
    if (line.includes('\t')) return undefined
    if (hasUnbalancedFlow(line)) return undefined
    if (!close()) return undefined
    current = [line]
    currentStart = index
  }
  if (!close()) return undefined
  return blocks
}

/** 比较时忽略云端地址的字面量：它每次启动都由 `LCODER_CLOUD_BASE_URL` 重新物化。 */
const CLOUD_ENDPOINT_LINE = /^(\s*base(?:URL|Url):\s*).*$/u

/**
 * 块的可比较文本：去行尾空白与空行，忽略列 0 注释，云端地址按占位符比较。
 * @param block - 待比较的块。
 * @returns 只随设置变化、不随启动环境变化的文本。
 */
function blockText(block: PatchBlock): string {
  return block.lines
    .map(line => line.trimEnd())
    .filter(line => line !== '' && !line.startsWith('#'))
    .map(line => (CLOUD_ENDPOINT_LINE.test(line) ? line.replace(CLOUD_ENDPOINT_LINE, '$1<cloud-endpoint>') : line))
    .join('\n')
}

/** 块摘要；16 位十六进制足够区分同名块，注释行也不至于太长。 */
function blockDigest(block: PatchBlock): string {
  return createHash('sha256').update(blockText(block)).digest('hex').slice(0, 16)
}

/** 发布基线里每个 id 的全部块摘要（同名覆盖可能有多条）。 */
function baselineDigests(blocks: readonly PatchBlock[]): Map<string, string[]> {
  const digests = new Map<string, string[]>()
  for (const block of blocks) {
    const id = block.id
    if (id === undefined) continue
    const list = digests.get(id)
    if (list === undefined) digests.set(id, [blockDigest(block)])
    else list.push(blockDigest(block))
  }
  return digests
}

/** 读上次落盘时记录的基线摘要；注释缺失或读不懂时 undefined（按首启迁移处理）。 */
function parseRecordedDigests(text: string): Map<string, Set<string>> | undefined {
  const line = text.split(/\r?\n/u).find(row => row.startsWith(BASELINE_DIGESTS_PREFIX))
  if (line === undefined) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(line.slice(BASELINE_DIGESTS_PREFIX.length))
  } catch {
    return undefined
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined
  const digests = new Map<string, Set<string>>()
  for (const [id, value] of Object.entries(parsed)) {
    if (!Array.isArray(value)) return undefined
    const hashes: unknown[] = value
    if (!hashes.every((hash): hash is string => typeof hash === 'string')) return undefined
    digests.set(id, new Set(hashes))
  }
  return digests
}

/** 把基线摘要序列化成注释行里的 JSON。 */
function serializeDigests(digests: Map<string, string[]>): string {
  return JSON.stringify(Object.fromEntries(digests))
}

/**
 * 在 `[from, to)` 里找父级缩进 `parentIndent` 下的直接子键。
 * @returns 命中的行、缩进与行内值；父级范围结束前没找到就是 undefined。
 */
function mapEntry(
  lines: readonly string[],
  from: number,
  to: number,
  parentIndent: number,
  key: string,
): MapEntry | undefined {
  let childIndent: number | undefined
  for (let index = from; index < to; index++) {
    const line = lines[index] ?? ''
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue
    const indent = leadingIndent(line)
    if (indent <= parentIndent) return undefined
    childIndent ??= indent
    if (indent !== childIndent) continue
    const text = line.trim()
    if (!text.startsWith(`${key}:`)) continue
    const rest = text.slice(key.length + 1)
    if (rest !== '' && !rest.startsWith(' ')) continue
    return { index, indent, value: rest.trim() }
  }
  return undefined
}

/** 映射子树结束位置：第一条缩进不深于 `parentIndent` 的行。 */
function subtreeEnd(lines: readonly string[], from: number, parentIndent: number): number {
  for (let index = from; index < lines.length; index++) {
    const line = lines[index] ?? ''
    if (line.trim() === '') continue
    if (leadingIndent(line) <= parentIndent) return index
  }
  return lines.length
}

/** 读块里 `config.<key>` 的单行标量；值缺失或空串都返回 undefined。 */
function configScalar(block: PatchBlock, key: string): string | undefined {
  const config = mapEntry(block.lines, 1, block.lines.length, 0, 'config')
  if (config === undefined || config.value !== '') return undefined
  const end = subtreeEnd(block.lines, config.index + 1, config.indent)
  const entry = mapEntry(block.lines, config.index + 1, end, config.indent, key)
  if (entry === undefined || entry.value === '') return undefined
  const value = unquoteScalar(entry.value)
  return value === '' ? undefined : value
}

/** YAML 单引号字面量。 */
function quoteYamlScalar(value: string): string {
  return `'${value.replaceAll("'", "''")}'`
}

/** 把 `config.<key>` 物化成单引号字面量；缺键就补成 config 的第一个子行。 */
function rewriteConfigScalar(lines: readonly string[], key: string, value: string): string[] | undefined {
  const config = mapEntry(lines, 1, lines.length, 0, 'config')
  if (config === undefined || config.value !== '') return undefined
  const end = subtreeEnd(lines, config.index + 1, config.indent)
  const entry = mapEntry(lines, config.index + 1, end, config.indent, key)
  return replaceScalar(lines, config, entry, key, value)
}

/** 把 `config.providers.lcoder-cloud.baseURL` 物化成单引号字面量。 */
function rewriteProviderBaseUrl(lines: readonly string[], value: string): string[] | undefined {
  const config = mapEntry(lines, 1, lines.length, 0, 'config')
  if (config === undefined || config.value !== '') return undefined
  const configEnd = subtreeEnd(lines, config.index + 1, config.indent)
  const providers = mapEntry(lines, config.index + 1, configEnd, config.indent, 'providers')
  if (providers === undefined || providers.value !== '') return undefined
  const providersEnd = subtreeEnd(lines, providers.index + 1, providers.indent)
  const cloud = mapEntry(lines, providers.index + 1, providersEnd, providers.indent, CLOUD_ID)
  if (cloud === undefined || cloud.value !== '') return undefined
  const cloudEnd = subtreeEnd(lines, cloud.index + 1, cloud.indent)
  const baseUrl = mapEntry(lines, cloud.index + 1, cloudEnd, cloud.indent, 'baseURL')
  return replaceScalar(lines, cloud, baseUrl, 'baseURL', value)
}

/** 在父项下改写或补写一条标量行。 */
function replaceScalar(
  lines: readonly string[],
  parent: MapEntry,
  entry: MapEntry | undefined,
  key: string,
  value: string,
): string[] {
  const rendered = `${key}: ${quoteYamlScalar(value)}`
  const next = [...lines]
  if (entry === undefined) {
    next.splice(parent.index + 1, 0, `${' '.repeat(parent.indent + 2)}${rendered}`)
    return next
  }
  next[entry.index] = `${' '.repeat(entry.indent)}${rendered}`
  return next
}

/** 输出用的块文本：去行尾空白与首尾空行。 */
function renderBlock(lines: readonly string[]): string {
  return lines
    .map(line => line.trimEnd())
    .join('\n')
    .replace(/^\n+/u, '')
    .replace(/\n+$/u, '')
}

/**
 * 把旧 `cordis.patch.yml` 里用户持久化的设置并进本次发布基线。
 *
 * 旧文件分两段：发布基线（每次重生成）与 {@link USER_OVERRIDES_BANNER} 之后的
 * 用户覆盖。用户区段整段保留；基线区段只挑出与上一份基线摘要不符的块，也就是
 * 用户在设置页改过的命名空间。默认模型取最后一条 provider/model 都非空的覆盖，
 * `llm-pi-ai` 的 `lcoder-cloud.baseURL` 与 `lcoder-cloud` 控制器的 `baseUrl`
 * 始终按本次启动的云端地址重新物化。
 * @param releaseYaml - 本次启动刚拼好的发布基线。
 * @param existingYaml - 上次落盘的 patch；没有旧文件时传 undefined。
 * @param cloudBaseUrl - 本次启动的云端 `/v1` 基地址。
 * @returns 可直接落盘的 patch 正文；旧文件读不懂时回退纯发布基线。
 */
export function mergeUserOverridesIntoReleasePatch(
  releaseYaml: string,
  existingYaml: string | undefined,
  cloudBaseUrl: string,
): string {
  if (existingYaml === undefined || existingYaml.trim() === '') return releaseYaml
  const endpoint = cloudBaseUrl.trim() || DEFAULT_CLOUD_BASE_URL
  const releaseBlocks = splitPatchBlocks(releaseYaml)
  if (releaseBlocks === undefined) throw new Error('lcoder desktop: 发布基线自身不是可解析的 patch 序列')
  const existingBlocks = splitPatchBlocks(existingYaml)
  if (existingBlocks === undefined) {
    console.warn('lcoder desktop: 旧 cordis.patch.yml 结构不合法，回退纯发布基线，用户设置本次不保留')
    return releaseYaml
  }
  const recorded = parseRecordedDigests(existingYaml)
  const shipped = baselineDigests(releaseBlocks)
  const bannerLine = existingYaml.split(/\r?\n/u).findIndex(line => line.startsWith(USER_OVERRIDES_BANNER))
  const lastById = new Map<string, PatchBlock>()
  const defaultModelBlocks: PatchBlock[] = []
  for (const block of existingBlocks) {
    const id = block.id
    if (id === undefined) continue
    const inUserSection = bannerLine >= 0 && block.start > bannerLine
    const recordedHashes = recorded?.get(id)
    const unchanged = recordedHashes === undefined
      ? (shipped.get(id)?.includes(blockDigest(block)) ?? false)
      : recordedHashes.has(blockDigest(block))
    if (!inUserSection && unchanged) continue
    if (id === DEFAULT_MODEL_ID) defaultModelBlocks.push(block)
    lastById.set(id, block)
  }
  const defaultModel = defaultModelBlocks.findLast(block => configScalar(block, 'provider') !== undefined
    && configScalar(block, 'model') !== undefined)
  if (defaultModel === undefined) lastById.delete(DEFAULT_MODEL_ID)
  else lastById.set(DEFAULT_MODEL_ID, defaultModel)
  const llm = lastById.get(LLM_ID)
  if (llm !== undefined) {
    const rewritten = rewriteProviderBaseUrl(llm.lines, endpoint)
    if (rewritten === undefined) {
      console.warn('lcoder desktop: 旧 llm-pi-ai 配置里没有 lcoder-cloud provider，回退发布基线')
      lastById.delete(LLM_ID)
    } else {
      lastById.set(LLM_ID, { id: llm.id, lines: rewritten, start: llm.start })
    }
  }
  const cloud = lastById.get(CLOUD_ID)
  if (cloud !== undefined) {
    const rewritten = rewriteConfigScalar(cloud.lines, 'baseUrl', endpoint)
    if (rewritten !== undefined) lastById.set(CLOUD_ID, { id: cloud.id, lines: rewritten, start: cloud.start })
  }
  const sections = [...lastById.values()].map(block => renderBlock(block.lines))
  const baseline = releaseYaml.trimEnd()
  const header = `${BASELINE_DIGESTS_PREFIX}${serializeDigests(shipped)}\n${USER_OVERRIDES_BANNER}`
  return sections.length === 0
    ? `${baseline}\n\n${header}\n`
    : `${baseline}\n\n${header}\n${sections.join('\n\n')}\n`
}

/** 读上次的 patch；没有文件返回 undefined，其它读错误照常抛出。 */
function readExistingPatch(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8')
  } catch (error: unknown) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined
    if (typeof code === 'string' && code === 'ENOENT') return undefined
    throw error
  }
}

/**
 * 落一份可启动的发布 profile。
 * @param home - DSH home（开发态仓内，发布态 `~/.dsh`）。
 * @param sourceDir - 装配源目录，见 {@link releaseProfileSourceDir}。
 * @param nodeModulesDir - 发布态宿主依赖树里的 `node_modules`；profile 里的插件按包名解析，
 * 用户 home 没有仓根祖先目录，必须把安装树接进来。开发态留空，走仓根解析。
 * @returns profile 目录的绝对路径。
 */
export function materializeReleaseProfile(home: string, sourceDir: string, nodeModulesDir?: string): string {
  const profileDir = join(home, 'profiles', 'lcoder')
  const documents = join(home, 'documents')
  const patchPath = join(profileDir, 'cordis.patch.yml')
  mkdirSync(documents, { recursive: true })
  mkdirSync(profileDir, { recursive: true })
  const cloudBaseUrl = cloudBaseUrlFromEnv()
  const release = composeReleasePatch(sourceDir, documents, cloudBaseUrl)
  writeFileSync(patchPath, mergeUserOverridesIntoReleasePatch(release, readExistingPatch(patchPath), cloudBaseUrl))
  writeFileSync(join(profileDir, 'cordis.yml'), '[]\n')
  writeFileSync(join(profileDir, 'package.json'), `${JSON.stringify({
    name: 'dsh-profile-lcoder',
    private: true,
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base'] } },
  }, null, 2)}\n`)
  if (nodeModulesDir !== undefined) {
    const link = join(profileDir, 'node_modules')
    try {
      const existing = lstatSync(link)
      if (!existing.isSymbolicLink()) throw new Error(`lcoder desktop: ${link} 已存在且不是链接`)
      unlinkSync(link)
    } catch (error: unknown) {
      const code = error instanceof Error && 'code' in error ? error.code : undefined
      if (!(typeof code === 'string' && code === 'ENOENT')) throw error
    }
    symlinkSync(nodeModulesDir, link, process.platform === 'win32' ? 'junction' : 'dir')
  }
  return profileDir
}
