/**
 * 把客户端内置的官方资源按 (kind, slug) 幂等同步到慢牛云 `/v1/resources`。
 *
 * 三类资源直接复用客户端源码：设计系统取自 `BUILTIN_PROTOTYPE_LIBRARIES`，
 * 单页母版取自 `PROTOTYPE_PAGE_PATTERNS`，行业模板取自
 * `BUILTIN_PROTOTYPE_TEMPLATES`；中文文案统一走 `locale-zh`。写入前先用
 * `validate*ForCloud` 与 `libraryOfCloudResource` / `pagePatternOfCloudResource` /
 * `templateOfCloudResource` 做一次强制往返校验，确保云端反序列化契约不会丢字段。
 *
 * 幂等口径：同 kind 同 slug 的内容按 key 排序后深度比对，忽略 `revision` 与
 * 时间戳；内容一致且已发布即为 unchanged。默认不覆盖云端差异，只有 `--overwrite`
 * 才带 `expectedRevision` 提交，遇 409 只提示重跑，不盲目重试。
 *
 * 用法：
 *   pnpm exec tsx lcoder/scripts/sync-builtin-to-cloud.ts [--dry-run] [--overwrite]
 *     [--kind=design-system|page-pattern|prototype-template] [--slug=<slug>]
 *     [--base-url=http://host/v1]
 *
 * 令牌只从环境变量或 `${DSH_HOME ?? '.dsh-home'}/credentials.yaml` 只读提取，
 * 任何日志都不输出令牌原文。
 */

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import {
  BUILTIN_PROTOTYPE_LIBRARIES,
  type PrototypeLibrary,
} from '../../packages/lcoder/client/src/prototype/libraries.ts'
import {
  PROTOTYPE_PAGE_PATTERNS,
  pagePatternDescription,
  pagePatternName,
  type PrototypePagePattern,
} from '../../packages/lcoder/client/src/prototype/patterns.ts'
import {
  BUILTIN_PROTOTYPE_TEMPLATES,
  templateDesignGuide,
  templateName,
  templateOutline,
  templatePageName,
  templateSummary,
  type PrototypeTemplate,
} from '../../packages/lcoder/client/src/prototype/templates.ts'
import { translate, type Translate } from '../../packages/lcoder/client/src/locale.ts'
import {
  libraryOfCloudResource,
  pagePatternOfCloudResource,
  templateOfCloudResource,
  validateDesignLibraryForCloud,
  validatePrototypeTemplateForCloud,
  type CloudJson,
  type CloudResourceDetail,
  type CloudResourceKind,
  type CloudResourceSummary,
  type CloudResourceStatus,
} from '../../packages/lcoder/client/src/cloud/resources.ts'

/** 本脚本负责的三类内置资源。 */
export type ManagedKind = Extract<
  CloudResourceKind,
  'design-system' | 'page-pattern' | 'prototype-template'
>

/** 三类资源的稳定顺序，报告按此顺序分组。 */
export const MANAGED_KINDS: readonly ManagedKind[] = [
  'design-system',
  'page-pattern',
  'prototype-template',
]

/** 默认云端地址；与客户端本机联调口径一致。 */
export const DEFAULT_BASE_URL = 'http://127.0.0.1:5081/v1'

/** `DSH_HOME` 缺省目录。 */
export const DEFAULT_DSH_HOME = '.dsh-home'

/** 云端访问令牌的环境变量名，也是 credentials.yaml 里的引用键。 */
export const ACCESS_TOKEN_REF = 'LCODER_CLOUD_ACCESS_TOKEN'

/** 脚本用法。 */
export const USAGE = `用法：pnpm exec tsx lcoder/scripts/sync-builtin-to-cloud.ts [选项]

选项：
  --dry-run             只比对并打印计划，不写云端
  --overwrite           内容有差异时带 expectedRevision PATCH 并发布
  --kind=<kind>         只同步指定类型（可重复）：design-system | page-pattern | prototype-template
  --slug=<slug>         只同步指定 slug（可重复）
  --base-url=<url>      覆盖云端地址（优先级最高）
  -h, --help            打印本说明

云端地址优先级：--base-url > LCODER_CLOUD_BASE_URL > ${DEFAULT_BASE_URL}
令牌优先级：LCODER_CLOUD_ACCESS_TOKEN > \${DSH_HOME ?? '.dsh-home'}/credentials.yaml
`

/** CLI 解析结果。 */
export interface SyncArgs {
  readonly dryRun: boolean
  readonly overwrite: boolean
  readonly kinds?: readonly ManagedKind[]
  readonly slugs?: readonly string[]
  readonly baseUrl?: string
  readonly help: boolean
}

/** 一条待同步的内置资源。 */
export interface DesiredResource {
  readonly kind: ManagedKind
  readonly slug: string
  readonly name: string
  readonly category: string
  readonly summary: string
  readonly portal?: 'dual' | 'mobile' | 'desktop'
  readonly manifest: Readonly<Record<string, CloudJson>>
  readonly payload: Readonly<Record<string, CloudJson>>
}

/** 单条资源的同步状态。 */
export type SyncState = 'create' | 'unchanged' | 'diff' | 'updated' | 'remote-only' | 'failed'

/** 报告里的一行。 */
export interface SyncEntry {
  readonly kind: ManagedKind
  readonly slug: string
  readonly name: string
  readonly state: SyncState
  readonly detail?: string
}

/** 分状态统计。 */
export interface SyncCounts {
  readonly create: number
  readonly unchanged: number
  readonly diff: number
  readonly updated: number
  readonly remoteOnly: number
  readonly failed: number
}

/** 一次同步的完整结果。 */
export interface SyncReport {
  readonly entries: readonly SyncEntry[]
  readonly counts: SyncCounts
  readonly dryRun: boolean
  readonly elapsedMs: number
  readonly baseUrl: string
}

/** 同步过程中可预期的失败；`message` 不含任何令牌。 */
export class SyncError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'SyncError'
    this.code = code
  }
}

/** `runSync` 的入参；测试可注入 fetch 与日志。 */
export interface RunSyncOptions {
  readonly baseUrl: string
  readonly token: string
  readonly dryRun?: boolean
  readonly overwrite?: boolean
  readonly kinds?: readonly ManagedKind[]
  readonly slugs?: readonly string[]
  readonly fetchImpl?: typeof fetch
  readonly log?: (line: string) => void
  readonly now?: () => number
}

/** 中文取词函数；与客户端界面同一份 locale-zh。 */
const zhText: Translate = (key, params) => translate('zh', key, params)

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function trimBaseUrl(value: string): string {
  const text = value.trim().replace(/\/+$/u, '')
  if (text === '') throw new SyncError('usage', '云端地址不能为空。')
  try {
    const parsed = new URL(text)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('not http')
    }
  } catch {
    throw new SyncError('usage', `云端地址不是合法的 http(s) URL：${text}`)
  }
  return text
}

function addKind(kinds: ManagedKind[], value: string): void {
  if (!MANAGED_KINDS.includes(value as ManagedKind)) {
    throw new SyncError('usage', `不支持的 --kind：${value}（仅支持 ${MANAGED_KINDS.join(' | ')}）`)
  }
  if (!kinds.includes(value as ManagedKind)) kinds.push(value as ManagedKind)
}

function nextValue(argv: readonly string[], index: number, flag: string): string {
  const value = argv[index]
  if (value === undefined || value.startsWith('--')) {
    throw new SyncError('usage', `${flag} 需要一个值。`)
  }
  return value
}

/**
 * 解析命令行；未知参数或非法取值直接报 usage 错误。
 * @param argv - 不含 node 与脚本路径的参数列表。
 * @returns 归一化后的选项。
 */
export function parseArgs(argv: readonly string[]): SyncArgs {
  let dryRun = false
  let overwrite = false
  let help = false
  let baseUrl: string | undefined
  const kinds: ManagedKind[] = []
  const slugs: string[] = []

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? ''
    if (arg === '--dry-run') {
      dryRun = true
      continue
    }
    if (arg === '--overwrite') {
      overwrite = true
      continue
    }
    if (arg === '-h' || arg === '--help') {
      help = true
      continue
    }
    if (arg.startsWith('--kind=')) {
      addKind(kinds, arg.slice('--kind='.length))
      continue
    }
    if (arg === '--kind') {
      addKind(kinds, nextValue(argv, index + 1, '--kind'))
      index += 1
      continue
    }
    if (arg.startsWith('--slug=')) {
      const slug = arg.slice('--slug='.length).trim()
      if (slug === '') throw new SyncError('usage', '--slug 不能为空。')
      if (!slugs.includes(slug)) slugs.push(slug)
      continue
    }
    if (arg === '--slug') {
      const slug = nextValue(argv, index + 1, '--slug').trim()
      if (slug === '') throw new SyncError('usage', '--slug 不能为空。')
      if (!slugs.includes(slug)) slugs.push(slug)
      index += 1
      continue
    }
    if (arg.startsWith('--base-url=')) {
      const value = arg.slice('--base-url='.length).trim()
      if (value === '') throw new SyncError('usage', '--base-url 不能为空。')
      baseUrl = value
      continue
    }
    if (arg === '--base-url') {
      baseUrl = nextValue(argv, index + 1, '--base-url').trim()
      index += 1
      continue
    }
    throw new SyncError('usage', `未知参数：${arg}`)
  }

  return {
    dryRun,
    overwrite,
    help,
    ...(kinds.length === 0 ? {} : { kinds }),
    ...(slugs.length === 0 ? {} : { slugs }),
    ...(baseUrl === undefined ? {} : { baseUrl }),
  }
}

/**
 * 按优先级解析云端地址，并去掉尾部斜杠。
 * @param args - CLI 选项。
 * @param env - 进程环境；测试可注入。
 * @returns 可直接拼接路径的云端地址。
 */
export function resolveBaseUrl(
  args: Pick<SyncArgs, 'baseUrl'>,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const raw = args.baseUrl ?? env['LCODER_CLOUD_BASE_URL'] ?? DEFAULT_BASE_URL
  return trimBaseUrl(raw)
}

/**
 * credentials.yaml 的缺省路径。
 * @param env - 进程环境。
 * @returns `${DSH_HOME ?? '.dsh-home'}/credentials.yaml`。
 */
export function resolveCredentialsPath(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const home = env['DSH_HOME']?.trim() || DEFAULT_DSH_HOME
  return join(home, 'credentials.yaml')
}

function yamlScalar(raw: string): string | undefined {
  const text = raw.trim()
  if (text.startsWith('"')) {
    const quoted = /^("(?:[^"\\]|\\.)*")/u.exec(text)?.[1]
    if (quoted !== undefined) {
      try {
        const parsed: unknown = JSON.parse(quoted)
        if (typeof parsed === 'string' && parsed.trim() !== '') return parsed
      } catch {
        return quoted.slice(1, -1)
      }
    }
  }
  if (text.startsWith("'")) {
    const quoted = /^'((?:[^']|'')*)'/u.exec(text)?.[1]
    if (quoted !== undefined) {
      const unescaped = quoted.replaceAll("''", "'")
      return unescaped.trim() === '' ? undefined : unescaped
    }
  }
  const plain = text.replace(/\s+#.*$/u, '').trim()
  return plain === '' ? undefined : plain
}

/**
 * 从 YAML 文本里只读提取访问令牌；支持 block 与 flow 两种 refs 写法。
 * @param text - credentials.yaml 全文。
 * @returns 令牌；没有时 undefined。
 */
export function tokenFromCredentialsText(text: string): string | undefined {
  const block = new RegExp(
    `^[ \\t]*${ACCESS_TOKEN_REF}[ \\t]*:[ \\t]*(.+?)[ \\t]*$`,
    'mu',
  ).exec(text)?.[1]
  if (block !== undefined) {
    const scalar = yamlScalar(block)
    return scalar === undefined || scalar.startsWith('#') ? undefined : scalar
  }
  const flow = new RegExp(
    `${ACCESS_TOKEN_REF}\\s*:\\s*("(?:[^"\\\\]|\\\\.)*"|'(?:[^']|'')*'|[^\\s,}]+)`,
    'u',
  ).exec(text)?.[1]
  return flow === undefined ? undefined : yamlScalar(flow)
}

/**
 * 读取 credentials.yaml 里的访问令牌；文件不存在或格式不符时返回 undefined。
 * @param path - credentials.yaml 路径。
 * @returns 令牌；不打印、不落日志。
 */
export function readTokenFromCredentials(path: string): string | undefined {
  if (!existsSync(path)) return undefined
  try {
    return tokenFromCredentialsText(readFileSync(path, 'utf8'))
  } catch {
    return undefined
  }
}

/**
 * 按优先级解析令牌：环境变量优先，其次 credentials.yaml。
 * @param env - 进程环境。
 * @returns 令牌；都没有时 undefined。
 */
export function resolveToken(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | undefined {
  const fromEnv = env[ACCESS_TOKEN_REF]?.trim()
  if (fromEnv !== undefined && fromEnv !== '') return fromEnv
  return readTokenFromCredentials(resolveCredentialsPath(env))
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

/** 生成单页母版的中性 HTML 骨架；不含脚本与设计系统样式。 */
function pageSkeleton(pattern: PrototypePagePattern, title: string): string {
  const safeTitle = escapeHtml(title)
  return `<!doctype html>
<html lang="zh-CN" data-theme="light" data-pattern="${escapeHtml(pattern.id)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${safeTitle}</title>
</head>
<body>
<main class="page-pattern-skeleton" data-device="${pattern.device}" data-group="${pattern.group}">
<header class="page-pattern-head"><h1>${safeTitle}</h1></header>
<section class="page-pattern-body" aria-label="${safeTitle}"></section>
</main>
</body>
</html>`
}

function builtinLibrary(id: string): PrototypeLibrary {
  const found = BUILTIN_PROTOTYPE_LIBRARIES.find(item => item.id === id)
  if (found === undefined) throw new SyncError('roundtrip', `缺少内置设计系统：${id}`)
  return found
}

function builtinTemplate(id: string): PrototypeTemplate {
  const found = BUILTIN_PROTOTYPE_TEMPLATES.find(item => item.id === id)
  if (found === undefined) throw new SyncError('roundtrip', `缺少内置行业模板：${id}`)
  return found
}

function designResource(library: PrototypeLibrary): DesiredResource {
  return {
    kind: 'design-system',
    slug: library.id,
    name: library.name,
    category: 'modern',
    summary: library.summary,
    manifest: {
      palette: [...library.palette],
      densityLabel: library.densityLabel,
      tags: [...library.tags],
    },
    payload: {
      tokensCss: library.tokensCss,
      baseCss: library.baseCss,
      designSpec: library.designSpec,
    },
  }
}

function pagePatternResource(pattern: PrototypePagePattern): DesiredResource {
  const name = pagePatternName(pattern, zhText)
  return {
    kind: 'page-pattern',
    slug: pattern.id,
    name,
    category: pattern.group,
    summary: pagePatternDescription(pattern, zhText),
    portal: pattern.device,
    manifest: {
      device: pattern.device,
      group: pattern.group,
      keywords: [...pattern.keywords],
    },
    payload: {
      html: pageSkeleton(pattern, name),
    },
  }
}

function prototypeTemplateResource(template: PrototypeTemplate): DesiredResource {
  const pages = template.pages.map(page => ({
    name: templatePageName(page, template, zhText),
    pattern: page.pattern,
    portal: page.portal,
    ...(page.layoutNote === undefined ? {} : { layoutNote: page.layoutNote }),
  }))
  return {
    kind: 'prototype-template',
    slug: template.id,
    name: templateName(template, zhText),
    category: template.category,
    summary: templateSummary(template, zhText),
    portal: template.portal,
    manifest: {
      libraryId: template.libraryId,
      pages,
      designGuide: templateDesignGuide(template, zhText),
      requirementOutline: [...templateOutline(template, zhText)],
    },
    payload: {},
  }
}

/**
 * 构造本地内置资源；默认返回全部三类。
 * @param filter - 可选的 kind / slug 过滤。
 * @returns 已通过往返校验的资源列表。
 */
export function buildBuiltinResources(
  filter: { readonly kinds?: readonly ManagedKind[]; readonly slugs?: readonly string[] } = {},
): readonly DesiredResource[] {
  const kinds = filter.kinds === undefined ? MANAGED_KINDS : filter.kinds
  const slugs = filter.slugs === undefined ? undefined : new Set(filter.slugs)
  const wanted = (kind: ManagedKind, slug: string): boolean =>
    kinds.includes(kind) && (slugs === undefined || slugs.has(slug))

  const resources: DesiredResource[] = []
  if (kinds.includes('design-system')) {
    for (const library of BUILTIN_PROTOTYPE_LIBRARIES) {
      if (wanted('design-system', library.id)) resources.push(designResource(library))
    }
  }
  if (kinds.includes('page-pattern')) {
    for (const pattern of PROTOTYPE_PAGE_PATTERNS) {
      if (wanted('page-pattern', pattern.id)) resources.push(pagePatternResource(pattern))
    }
  }
  if (kinds.includes('prototype-template')) {
    for (const template of BUILTIN_PROTOTYPE_TEMPLATES) {
      if (wanted('prototype-template', template.id)) resources.push(prototypeTemplateResource(template))
    }
  }

  const seen = new Set<string>()
  for (const resource of resources) {
    const key = resourceKey(resource.kind, resource.slug)
    if (seen.has(key)) throw new SyncError('roundtrip', `内置资源出现重复 slug：${resource.kind}/${resource.slug}`)
    seen.add(key)
    assertRoundTrip(resource)
  }
  return resources
}

function resourceKey(kind: string, slug: string): string {
  return `${kind}\u0000${slug}`
}

function assertSame(label: string, actual: unknown, expected: unknown): void {
  if (canonicalJson(actual) !== canonicalJson(expected)) {
    throw new SyncError('roundtrip', `内置资源往返校验失败：${label}`)
  }
}

function assertRoundTrip(resource: DesiredResource): void {
  const summary = toCloudSummary(resource)
  const detail = toCloudDetail(resource)
  if (resource.kind === 'design-system') {
    const library = builtinLibrary(resource.slug)
    const invalid = validateDesignLibraryForCloud(library)
    if (invalid !== undefined) {
      throw new SyncError('roundtrip', `内置设计系统未通过发布校验：${library.id}（${invalid.key}）`)
    }
    const read = libraryOfCloudResource(summary, detail)
    assertSame(`${resource.slug}.id`, read.id, resource.slug)
    assertSame(`${resource.slug}.name`, read.name, resource.name)
    assertSame(`${resource.slug}.summary`, read.summary, resource.summary)
    assertSame(`${resource.slug}.palette`, read.palette, resource.manifest['palette'])
    assertSame(`${resource.slug}.tags`, read.tags, resource.manifest['tags'])
    assertSame(`${resource.slug}.tokensCss`, read.tokensCss, resource.payload['tokensCss'])
    assertSame(`${resource.slug}.baseCss`, read.baseCss, resource.payload['baseCss'])
    assertSame(`${resource.slug}.designSpec`, read.designSpec, resource.payload['designSpec'])
    assertSame(`${resource.slug}.densityLabel`, read.densityLabel, resource.manifest['densityLabel'])
    return
  }
  if (resource.kind === 'page-pattern') {
    const read = pagePatternOfCloudResource(summary, detail)
    assertSame(`${resource.slug}.id`, read.id, resource.slug)
    assertSame(`${resource.slug}.name`, read.name, resource.name)
    assertSame(`${resource.slug}.description`, read.description, resource.summary)
    assertSame(`${resource.slug}.device`, read.device, resource.manifest['device'])
    assertSame(`${resource.slug}.group`, read.group, resource.manifest['group'])
    assertSame(`${resource.slug}.keywords`, read.keywords, resource.manifest['keywords'])
    assertSame(`${resource.slug}.html`, read.html, resource.payload['html'])
    return
  }
  const template = builtinTemplate(resource.slug)
  const invalid = validatePrototypeTemplateForCloud(template)
  if (invalid !== undefined) {
    throw new SyncError('roundtrip', `内置行业模板未通过发布校验：${template.id}（${invalid.key}）`)
  }
  const read = templateOfCloudResource(summary)
  assertSame(`${resource.slug}.id`, read.id, resource.slug)
  assertSame(`${resource.slug}.name`, read.name, resource.name)
  assertSame(`${resource.slug}.summary`, read.summary, resource.summary)
  assertSame(`${resource.slug}.category`, read.category, resource.category)
  assertSame(`${resource.slug}.portal`, read.portal, resource.portal)
  assertSame(`${resource.slug}.libraryId`, read.libraryId, resource.manifest['libraryId'])
  assertSame(`${resource.slug}.pages`, read.pages, resource.manifest['pages'])
  assertSame(`${resource.slug}.designGuide`, read.designGuide, resource.manifest['designGuide'])
  assertSame(
    `${resource.slug}.requirementOutline`,
    read.requirementOutline,
    resource.manifest['requirementOutline'],
  )
}

/**
 * 把本地资源折成云端反序列化契约需要的摘要。
 * @param resource - 本地内置资源。
 * @returns 可用于 `libraryOfCloudResource` 等读回函数的摘要。
 */
export function toCloudSummary(resource: DesiredResource): CloudResourceSummary {
  return {
    id: `builtin:${resource.kind}:${resource.slug}`,
    slug: resource.slug,
    kind: resource.kind,
    scope: 'official',
    status: 'published',
    name: resource.name,
    category: resource.category,
    summary: resource.summary,
    ...(resource.portal === undefined ? {} : { portal: resource.portal }),
    manifest: resource.manifest,
    revision: 1,
    updatedAt: new Date(0).toISOString(),
  }
}

/**
 * 把本地资源折成带 payload 的云端详情。
 * @param resource - 本地内置资源。
 * @returns 可用于读回函数验证 payload 的详情。
 */
export function toCloudDetail(resource: DesiredResource): CloudResourceDetail {
  return {
    ...toCloudSummary(resource),
    payload: resource.payload,
  }
}

/** 比对时忽略的键：版本与时间戳不属于内容。 */
const IGNORED_COMPARE_KEYS = new Set([
  'revision',
  'updatedAt',
  'createdAt',
  'updated_at',
  'created_at',
])

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(item => canonicalValue(item))
  if (isRecord(value)) {
    const sorted: Record<string, unknown> = {}
    for (const key of Object.keys(value).sort()) {
      if (IGNORED_COMPARE_KEYS.has(key)) continue
      sorted[key] = canonicalValue(value[key])
    }
    return sorted
  }
  return value
}

/**
 * 规范化 JSON：key 递归排序，忽略时间戳与 revision。
 * @param value - 任意可 JSON 化的值。
 * @returns 稳定的比较字符串。
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalValue(value))
}

function resourceContent(value: {
  readonly name: string
  readonly category: string
  readonly summary: string
  readonly portal?: string | undefined
  readonly manifest?: Readonly<Record<string, CloudJson>> | undefined
  readonly payload?: Readonly<Record<string, CloudJson>> | undefined
}): string {
  return canonicalJson({
    name: value.name,
    category: value.category,
    summary: value.summary,
    portal: value.portal ?? null,
    manifest: value.manifest ?? {},
    payload: value.payload ?? {},
  })
}

/**
 * 判断云端详情与本地内置内容是否一致。
 * @param desired - 本地资源。
 * @param remote - 云端详情。
 * @returns 忽略 revision / 时间戳后完全一致时为 true。
 */
export function sameResourceContent(
  desired: DesiredResource,
  remote: Pick<CloudResourceDetail, 'name' | 'category' | 'summary' | 'portal' | 'manifest' | 'payload'>,
): boolean {
  return resourceContent(desired) === resourceContent(remote)
}

function errorMessageOf(body: unknown): string | undefined {
  if (!isRecord(body) || !isRecord(body['error'])) return undefined
  const message = body['error']['message']
  return typeof message === 'string' && message.trim() !== '' ? message : undefined
}

function responseStatusOf(response: Response): number {
  return response.status
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text()
  if (text.trim() === '') return undefined
  try {
    return JSON.parse(text) as unknown
  } catch {
    return undefined
  }
}

function failure(status: number, body: unknown, path: string): SyncError {
  const message = errorMessageOf(body) ?? `云端返回 HTTP ${String(status)}`
  if (status === 401) return new SyncError('unauthorized', '登录已失效，请重新登录后再运行。')
  if (status === 403) return new SyncError('forbidden', '当前账号没有云端写权限（403）。')
  return new SyncError('http', `${path} 失败：${message}`)
}

async function requestJson(
  fetchImpl: typeof fetch,
  url: string,
  token: string,
  init: RequestInit = {},
): Promise<{ readonly status: number; readonly body: unknown }> {
  const headers = new Headers(init.headers)
  headers.set('accept', 'application/json')
  headers.set('authorization', `Bearer ${token}`)
  if (init.body !== undefined) headers.set('content-type', 'application/json')
  let response: Response
  try {
    response = await fetchImpl(url, { ...init, headers })
  } catch (error) {
    throw new SyncError(
      'network',
      `无法连接云端：${error instanceof Error ? error.message : String(error)}`,
    )
  }
  const status = responseStatusOf(response)
  const body = await readJson(response)
  return { status, body }
}

function isManagedKind(value: unknown): value is ManagedKind {
  return typeof value === 'string' && MANAGED_KINDS.includes(value as ManagedKind)
}

const RESOURCE_STATUSES: ReadonlySet<string> = new Set<CloudResourceStatus>([
  'draft',
  'published',
  'archived',
])

function parseRemoteSummary(value: unknown): CloudResourceSummary | undefined {
  if (!isRecord(value)) return undefined
  const { id, slug, kind, status, name, category, summary, manifest, revision, updatedAt } = value
  if (typeof id !== 'string' || typeof slug !== 'string' || !isManagedKind(kind)) return undefined
  if (typeof status !== 'string' || !RESOURCE_STATUSES.has(status)) return undefined
  if (typeof name !== 'string' || typeof category !== 'string' || typeof summary !== 'string') return undefined
  if (!isRecord(manifest)) return undefined
  if (typeof revision !== 'number' || !Number.isFinite(revision)) return undefined
  if (typeof updatedAt !== 'string') return undefined
  const portal = value['portal']
  return {
    id,
    slug,
    kind,
    scope: value['scope'] === 'user' ? 'user' : 'official',
    status: status as CloudResourceStatus,
    name,
    category,
    summary,
    ...(portal === 'dual' || portal === 'mobile' || portal === 'desktop' ? { portal } : {}),
    manifest: manifest as Readonly<Record<string, CloudJson>>,
    revision,
    updatedAt,
  }
}

async function assertAdmin(fetchImpl: typeof fetch, baseUrl: string, token: string): Promise<void> {
  const { status, body } = await requestJson(fetchImpl, `${baseUrl}/me`, token)
  if (status === 401) throw new SyncError('unauthorized', '登录已失效，请重新登录后再运行。')
  if (status === 403) throw new SyncError('forbidden', '当前账号无权访问云端管理接口（403）。')
  if (status < 200 || status >= 300) throw failure(status, body, '/me')
  const user = isRecord(body) && isRecord(body['user']) ? body['user'] : undefined
  if (user?.['canManageOfficialResources'] !== true) {
    throw new SyncError(
      'not_admin',
      '当前账号没有官方资源管理权限（canManageOfficialResources=false），已中止，未发送任何写请求。',
    )
  }
}

async function fetchRemoteList(
  fetchImpl: typeof fetch,
  baseUrl: string,
  token: string,
): Promise<readonly CloudResourceSummary[]> {
  const { status, body } = await requestJson(
    fetchImpl,
    `${baseUrl}/resources?includeDrafts=true`,
    token,
  )
  if (status < 200 || status >= 300) throw failure(status, body, '/resources')
  if (!isRecord(body) || !Array.isArray(body['items'])) {
    throw new SyncError('http', '云端资源目录响应不完整：缺少 items 数组。')
  }
  const items: CloudResourceSummary[] = []
  for (const raw of body['items']) {
    const item = parseRemoteSummary(raw)
    if (item === undefined) {
      throw new SyncError('http', '云端资源目录返回了无法识别的条目（字段缺失或枚举未知）。')
    }
    items.push(item)
  }
  return items
}

async function fetchRemoteDetail(
  fetchImpl: typeof fetch,
  baseUrl: string,
  token: string,
  id: string,
): Promise<CloudResourceDetail> {
  const path = `/resources/${encodeURIComponent(id)}`
  const { status, body } = await requestJson(fetchImpl, `${baseUrl}${path}`, token)
  if (status < 200 || status >= 300) throw failure(status, body, path)
  const summary = parseRemoteSummary(body)
  if (summary === undefined) {
    throw new SyncError('http', `云端资源详情不完整：${id}`)
  }
  const payload = isRecord(body) && isRecord(body['payload'])
    ? body['payload'] as Readonly<Record<string, CloudJson>>
    : undefined
  return { ...summary, ...(payload === undefined ? {} : { payload }) }
}

function createBody(resource: DesiredResource): Record<string, unknown> {
  return {
    slug: resource.slug,
    kind: resource.kind,
    status: 'published',
    name: resource.name,
    category: resource.category,
    summary: resource.summary,
    ...(resource.portal === undefined ? {} : { portal: resource.portal }),
    manifest: resource.manifest,
    payload: resource.payload,
  }
}

function updateBody(resource: DesiredResource, expectedRevision: number): Record<string, unknown> {
  return {
    expectedRevision,
    status: 'published',
    name: resource.name,
    category: resource.category,
    summary: resource.summary,
    ...(resource.portal === undefined ? {} : { portal: resource.portal }),
    manifest: resource.manifest,
    payload: resource.payload,
  }
}

function countOf(entries: readonly SyncEntry[]): SyncCounts {
  const count = (state: SyncState): number => entries.filter(entry => entry.state === state).length
  return {
    create: count('create'),
    unchanged: count('unchanged'),
    diff: count('diff'),
    updated: count('updated'),
    remoteOnly: count('remote-only'),
    failed: count('failed'),
  }
}

const STATE_LABELS: Readonly<Record<SyncState, string>> = {
  create: 'CREATE',
  unchanged: 'UNCHANGED',
  diff: 'DIFF-SKIPPED',
  updated: 'UPDATED',
  'remote-only': 'REMOTE-ONLY',
  failed: 'FAILED',
}

function emitReport(report: SyncReport, log: (line: string) => void): void {
  const kinds = MANAGED_KINDS.filter(kind => report.entries.some(entry => entry.kind === kind))
  for (const kind of kinds) {
    log(`[${kind}]`)
    for (const entry of report.entries.filter(item => item.kind === kind)) {
      const suffix = entry.detail === undefined ? '' : `  — ${entry.detail}`
      log(`  ${STATE_LABELS[entry.state].padEnd(14)} ${entry.slug.padEnd(28)} ${entry.name}${suffix}`)
    }
  }
  const { counts } = report
  log(
    `统计：CREATE ${String(counts.create)} / UNCHANGED ${String(counts.unchanged)}`
    + ` / DIFF-SKIPPED ${String(counts.diff)} / UPDATED ${String(counts.updated)}`
    + ` / REMOTE-ONLY ${String(counts.remoteOnly)} / FAILED ${String(counts.failed)}`,
  )
  log(`耗时：${(report.elapsedMs / 1000).toFixed(1)}s${report.dryRun ? '（dry-run）' : ''}`)
}

/**
 * 执行一次同步；先校验管理员身份，再拉全量目录、逐条比对并按需写入。
 * @param options - 云端地址、令牌、过滤与注入点。
 * @returns 按状态汇总的报告；单条写失败不中断其余条目。
 */
export async function runSync(options: RunSyncOptions): Promise<SyncReport> {
  const started = (options.now ?? Date.now)()
  const log = options.log ?? ((line: string) => { console.log(line) })
  const dryRun = options.dryRun === true
  const overwrite = options.overwrite === true
  const baseUrl = trimBaseUrl(options.baseUrl)
  const token = options.token.trim()
  if (token === '') {
    throw new SyncError('missing_token', '缺少云端访问令牌。')
  }
  const fetchImpl = options.fetchImpl ?? fetch

  const desired = buildBuiltinResources({ kinds: options.kinds, slugs: options.slugs })
  log(`同步内置资源 → ${baseUrl}${dryRun ? '（dry-run，不写云端）' : ''}`)

  await assertAdmin(fetchImpl, baseUrl, token)
  const remoteItems = await fetchRemoteList(fetchImpl, baseUrl, token)

  const desiredByKey = new Map(desired.map(resource => [resourceKey(resource.kind, resource.slug), resource]))
  const remoteByKey = new Map(
    remoteItems.map(item => [resourceKey(item.kind, item.slug), item]),
  )
  const slugFilter = options.slugs === undefined ? undefined : new Set(options.slugs)

  const entries: SyncEntry[] = []
  for (const item of remoteItems) {
    if (desiredByKey.has(resourceKey(item.kind, item.slug))) continue
    if (slugFilter !== undefined && !slugFilter.has(item.slug)) continue
    entries.push({
      kind: item.kind,
      slug: item.slug,
      name: item.name,
      state: 'remote-only',
      detail: `云端 ${item.status}，脚本不删除`,
    })
  }

  for (const resource of desired) {
    const remote = remoteByKey.get(resourceKey(resource.kind, resource.slug))
    if (remote === undefined) {
      if (dryRun) {
        entries.push({
          kind: resource.kind,
          slug: resource.slug,
          name: resource.name,
          state: 'create',
          detail: 'dry-run 未写入',
        })
        continue
      }
      const path = '/resources'
      const result = await requestJson(fetchImpl, `${baseUrl}${path}`, token, {
        method: 'POST',
        body: JSON.stringify(createBody(resource)),
      })
      if (result.status < 200 || result.status >= 300) {
        const message = failure(result.status, result.body, path).message
        entries.push({
          kind: resource.kind,
          slug: resource.slug,
          name: resource.name,
          state: 'failed',
          detail: `CREATE 失败：${message}`,
        })
        continue
      }
      entries.push({ kind: resource.kind, slug: resource.slug, name: resource.name, state: 'create' })
      continue
    }

    let detail: CloudResourceDetail
    try {
      detail = await fetchRemoteDetail(fetchImpl, baseUrl, token, remote.id)
    } catch (error) {
      if (error instanceof SyncError && (error.code === 'unauthorized' || error.code === 'forbidden')) {
        throw error
      }
      entries.push({
        kind: resource.kind,
        slug: resource.slug,
        name: resource.name,
        state: 'failed',
        detail: `读取详情失败：${error instanceof Error ? error.message : String(error)}`,
      })
      continue
    }

    if (remote.status === 'published' && sameResourceContent(resource, detail)) {
      entries.push({ kind: resource.kind, slug: resource.slug, name: resource.name, state: 'unchanged' })
      continue
    }

    const reason = remote.status === 'published'
      ? '内容与云端不同'
      : `云端状态 ${remote.status}`
    if (dryRun || !overwrite) {
      entries.push({
        kind: resource.kind,
        slug: resource.slug,
        name: resource.name,
        state: 'diff',
        detail: dryRun ? `${reason}；dry-run 未写入` : `${reason}；未加 --overwrite`,
      })
      continue
    }

    const path = `/resources/${encodeURIComponent(remote.id)}`
    const result = await requestJson(fetchImpl, `${baseUrl}${path}`, token, {
      method: 'PATCH',
      body: JSON.stringify(updateBody(resource, remote.revision)),
    })
    if (result.status === 409) {
      entries.push({
        kind: resource.kind,
        slug: resource.slug,
        name: resource.name,
        state: 'failed',
        detail: `409 冲突：${errorMessageOf(result.body) ?? '云端已被更新'}；请重跑，不自动覆盖`,
      })
      continue
    }
    if (result.status < 200 || result.status >= 300) {
      entries.push({
        kind: resource.kind,
        slug: resource.slug,
        name: resource.name,
        state: 'failed',
        detail: `PATCH 失败：${failure(result.status, result.body, path).message}`,
      })
      continue
    }
    entries.push({ kind: resource.kind, slug: resource.slug, name: resource.name, state: 'updated' })
  }

  const report: SyncReport = {
    entries,
    counts: countOf(entries),
    dryRun,
    elapsedMs: (options.now ?? Date.now)() - started,
    baseUrl,
  }
  emitReport(report, log)
  return report
}

/**
 * CLI 入口：解析参数、解析令牌并调用 {@link runSync}。
 * @param argv - 不含 node 与脚本路径的参数列表。
 * @param env - 进程环境。
 * @returns 退出码；缺少令牌、前置校验失败或写失败时为 1。
 */
export async function main(
  argv: readonly string[] = process.argv.slice(2),
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<number> {
  try {
    const args = parseArgs(argv)
    if (args.help) {
      process.stdout.write(USAGE)
      return 0
    }
    const baseUrl = resolveBaseUrl(args, env)
    const token = resolveToken(env)
    if (token === undefined) {
      console.error(
        '未找到云端访问令牌：请先在 LCoder 中登录，或设置环境变量 LCODER_CLOUD_ACCESS_TOKEN。',
      )
      return 1
    }
    const report = await runSync({
      baseUrl,
      token,
      dryRun: args.dryRun,
      overwrite: args.overwrite,
      ...(args.kinds === undefined ? {} : { kinds: args.kinds }),
      ...(args.slugs === undefined ? {} : { slugs: args.slugs }),
    })
    return report.counts.failed > 0 ? 1 : 0
  } catch (error) {
    if (error instanceof Error && error.message.trim() !== '') {
      console.error(`同步中止：${error.message}`)
    } else {
      console.error('同步中止：未知错误。')
    }
    return 1
  }
}

function invokedDirectly(): boolean {
  const entry = process.argv[1]
  if (entry === undefined) return false
  return /sync-builtin-to-cloud\.ts$/u.test(entry.replaceAll('\\', '/'))
}

if (invokedDirectly()) {
  void main().then((code) => { process.exitCode = code })
}
