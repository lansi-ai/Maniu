/**
 * 官方资源的本地缓存与全栈 starter 打包。
 *
 * 缓存根默认 `~/.lcoder/cloud-resources-cache/`：
 * - `catalog-<scope>.json` 按查询口径分桶保存列表与 ETag（`all`、`page-pattern`、
 *   `page-pattern.drafts` 等），不同口径的列表不互相覆盖；旧版单文件 `catalog.json`
 *   只作为全量桶的只读回退，下一次写入落到 `catalog-all.json`。
 * - `items/<id>-r<revision>.json` 保存单条正文，`packages/<id>-r<revision>.tar.gz`
 *   保存已通过 SHA-256 与字节数校验的全栈项目包；两者共同构成本机已安装版本的真相源。
 *
 * 测试可注入临时根目录。
 */

import { createHash, randomUUID } from 'node:crypto'
import {
  existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { create } from 'tar'

import { CloudApiError, parseCloudResourceDetail, parseCloudResourceSummary } from './api.js'
import type { CloudResourceDetail, CloudResourceKind, CloudResourceSummary } from './types.js'
import {
  CLOUD_STARTER_MAX_FILE_BYTES,
  CLOUD_STARTER_MAX_FILES,
  listWorkspacePackageEntries,
} from '../project-templates/store.js'

/** 默认缓存根；测试传临时目录覆盖。 */
export const CLOUD_RESOURCES_CACHE_DIR = join(homedir(), '.lcoder', 'cloud-resources-cache')

/** 全栈 starter 包上限 5 MiB。 */
export const CLOUD_STARTER_MAX_BYTES = 5 * 1024 * 1024

/** 全量列表桶的作用域键；不分 kind、不含草稿。 */
export const CLOUD_CATALOG_SCOPE_ALL = 'all'

/** 决定列表缓存桶的查询口径。 */
export interface CloudCatalogScopeQuery {
  /** 只缓存某一种 kind；缺省为全量。 */
  readonly kind?: CloudResourceKind
  /** 是否包含草稿；与 kind 一起决定桶。 */
  readonly includeDrafts?: boolean
}

/**
 * 由列表查询算出缓存桶键，保证不同口径的列表不互相覆盖。
 * @param query - kind 与草稿口径。
 * @returns `all`、kind 名，或 `<kind>.drafts` / `all.drafts`。
 */
export function cloudCatalogScopeKey(query: CloudCatalogScopeQuery): string {
  const base = query.kind ?? CLOUD_CATALOG_SCOPE_ALL
  return query.includeDrafts === true ? `${base}.drafts` : base
}

/** 一个列表缓存桶的文件内容；版本用于未来迁移。 */
export interface CloudResourceCatalogCache {
  readonly version: 1
  readonly etag: string | null
  readonly updatedAt: string
  readonly items: readonly CloudResourceSummary[]
}

/** 已落盘的全栈 starter 包。 */
export interface CachedCloudStarterPackage {
  readonly path: string
  readonly sha256: string
  readonly bytes: number
  readonly revision: number
}

/** 打包结果；上传与建资源都用同一份摘要。 */
export interface CloudStarterPackage {
  readonly bytes: Buffer
  readonly sha256: string
  readonly byteLength: number
  readonly fileCount: number
  /** 因黑名单、体积或数量限制被跳过的条目。 */
  readonly skipped: readonly string[]
}

/** 缓存构造选项。 */
export interface CloudResourceCacheOptions {
  /** 缓存根；缺省 `~/.lcoder/cloud-resources-cache`。 */
  readonly root?: string
  /** 下载归档包的 fetch；测试可注入。 */
  readonly fetchImpl?: typeof fetch
  /** 打包时读取文件的根；测试仍传工作区路径。 */
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 计算一段字节的 SHA-256 十六进制摘要。
 * @param bytes - 待摘要字节。
 * @returns 64 位小写十六进制。
 */
export function sha256Hex(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/**
 * 把资源 id 折成可用于文件名的稳定键；非法字符替换成下划线。
 * @param id - 云端资源 id。
 * @returns 非空文件名片段。
 */
function safeResourceKey(id: string): string {
  const key = id.replace(/[^a-zA-Z0-9._-]/gu, '_')
  return key === '' ? 'resource' : key
}

/** 草稿口径的桶后缀；用点分隔，避免与 kind 名称里的连字符混淆。 */
const DRAFTS_SCOPE_SUFFIX = '.drafts'

/** 云端认可的 resource kind；桶键里的 kind 只认这几个值。 */
const CATALOG_SCOPE_KINDS: ReadonlySet<string> = new Set<CloudResourceKind>([
  'design-system', 'page-pattern', 'prototype-template', 'project-starter',
])

/**
 * 桶键折成文件名片段；非法字符替换成下划线。
 * @param scopeKey - {@link cloudCatalogScopeKey} 的结果。
 * @returns 不含路径分隔符的文件名片段。
 */
function safeCatalogScope(scopeKey: string): string {
  const key = scopeKey.replace(/[^a-zA-Z0-9._-]/gu, '_')
  return key === '' ? CLOUD_CATALOG_SCOPE_ALL : key
}

/**
 * 判断一条资源摘要是否属于某个桶。
 * @param scopeKey - 桶键；不认识的键按全量桶处理。
 * @param item - 资源摘要。
 * @returns 该桶保存这条摘要时为 true。
 */
function catalogScopeAccepts(scopeKey: string, item: CloudResourceSummary): boolean {
  const drafts = scopeKey.endsWith(DRAFTS_SCOPE_SUFFIX)
  const base = drafts ? scopeKey.slice(0, -DRAFTS_SCOPE_SUFFIX.length) : scopeKey
  if (base !== CLOUD_CATALOG_SCOPE_ALL && !CATALOG_SCOPE_KINDS.has(base)) return false
  if (base !== CLOUD_CATALOG_SCOPE_ALL && item.kind !== base) return false
  return drafts || item.status !== 'draft'
}

/**
 * 复制一条资源摘要的云端字段；本机状态字段 `installedRevision` 不落盘。
 * @param item - 资源摘要或详情。
 * @returns 只含云端字段的摘要。
 */
function cloudFieldsOf(item: CloudResourceSummary): CloudResourceSummary {
  return {
    id: item.id,
    slug: item.slug,
    kind: item.kind,
    scope: item.scope,
    status: item.status,
    name: item.name,
    category: item.category,
    summary: item.summary,
    ...item.portal === undefined ? {} : { portal: item.portal },
    manifest: item.manifest,
    revision: item.revision,
    ...item.minClientVersion === undefined ? {} : { minClientVersion: item.minClientVersion },
    updatedAt: item.updatedAt,
  }
}

/** 原子写文本：先写同目录临时文件，再 rename。 */
function writeTextAtomic(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true })
  const temporary = `${path}.tmp-${randomUUID()}`
  try {
    writeFileSync(temporary, text, 'utf8')
    renameSync(temporary, path)
  } catch (error: unknown) {
    rmSync(temporary, { force: true })
    throw error
  }
}

/** 读 JSON 文件；不存在或坏 JSON 返回 undefined。 */
function readJson(path: string): unknown {
  if (!existsSync(path)) return undefined
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as unknown
  } catch {
    // 手工改坏的缓存不阻塞下一次云端刷新。
    return undefined
  }
}

/** 从目录里找某个资源最新 revision 的文件。 */
function latestFile(dir: string, prefix: string, suffix: string): string | undefined {
  if (!existsSync(dir)) return undefined
  let best: { readonly revision: number; readonly name: string } | undefined
  for (const name of readdirSync(dir)) {
    if (!name.startsWith(prefix) || !name.endsWith(suffix)) continue
    const middle = name.slice(prefix.length, name.length - suffix.length)
    const match = /^-r(\d+)$/u.exec(middle)
    if (match === null) continue
    const revision = Number(match[1])
    if (!Number.isFinite(revision)) continue
    if (best === undefined || revision > best.revision) best = { revision, name }
  }
  return best === undefined ? undefined : join(dir, best.name)
}

/** 官方资源缓存。 */
export class CloudResourceCache {
  /** 缓存根绝对路径。 */
  readonly root: string
  private readonly fetchImpl: typeof fetch

  /**
   * @param options - 缓存根与 fetch 替身。
   */
  constructor(options: CloudResourceCacheOptions = {}) {
    this.root = resolve(options.root ?? CLOUD_RESOURCES_CACHE_DIR)
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch
  }

  /** 某个桶的文件路径。 */
  private catalogPathOf(scopeKey: string): string {
    return join(this.root, `catalog-${safeCatalogScope(scopeKey)}.json`)
  }

  /** 旧版单文件列表缓存的路径；只读回退用。 */
  private get legacyCatalogPath(): string {
    return join(this.root, 'catalog.json')
  }

  private get itemsDir(): string {
    return join(this.root, 'items')
  }

  private get packagesDir(): string {
    return join(this.root, 'packages')
  }

  /**
   * 已落盘的桶键；旧 `catalog.json` 在全量桶尚未写出时按 `all` 计入。
   * @returns 桶键，顺序不保证。
   */
  private existingScopeKeys(): string[] {
    if (!existsSync(this.root)) return []
    const scopes = new Set<string>()
    for (const name of readdirSync(this.root)) {
      if (!name.startsWith('catalog-') || !name.endsWith('.json')) continue
      scopes.add(name.slice('catalog-'.length, name.length - '.json'.length))
    }
    if (!scopes.has(CLOUD_CATALOG_SCOPE_ALL) && existsSync(this.legacyCatalogPath)) {
      scopes.add(CLOUD_CATALOG_SCOPE_ALL)
    }
    return [...scopes]
  }

  /**
   * 读一个列表缓存桶。
   *
   * 全量桶的新文件缺失时回退旧版 `catalog.json`，不改写也不删除它。
   * @param scopeKey - {@link cloudCatalogScopeKey} 的结果。
   * @returns 桶内容；不存在或损坏时为 null。
   */
  readCatalog(scopeKey: string): CloudResourceCatalogCache | null {
    const path = this.catalogPathOf(scopeKey)
    const raw = readJson(path)
      ?? (scopeKey === CLOUD_CATALOG_SCOPE_ALL && !existsSync(path) ? readJson(this.legacyCatalogPath) : undefined)
    if (!isRecord(raw) || raw.version !== 1 || !Array.isArray(raw.items)) return null
    const items: CloudResourceSummary[] = []
    for (const item of raw.items) {
      const summary = parseCloudResourceSummary(item)
      // 旧版 `catalog.json` 由草稿口径写出时会混进草稿；落盘后按桶键重过滤，
      // 保证 `all` 与非 `.drafts` 桶永远不放出草稿。
      if (summary !== undefined && catalogScopeAccepts(scopeKey, summary)) items.push(summary)
    }
    return {
      version: 1,
      etag: typeof raw.etag === 'string' && raw.etag !== '' ? raw.etag : null,
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date(0).toISOString(),
      items,
    }
  }

  /**
   * 写一个列表缓存桶；旧版 `catalog.json` 保持原样，写入落到新桶文件。
   * @param scopeKey - {@link cloudCatalogScopeKey} 的结果。
   * @param etag - 云端 ETag。
   * @param items - 资源摘要。
   * @returns 已落盘的桶内容。
   */
  writeCatalog(
    scopeKey: string,
    etag: string | null,
    items: readonly CloudResourceSummary[],
  ): CloudResourceCatalogCache {
    const cache: CloudResourceCatalogCache = {
      version: 1,
      etag,
      updatedAt: new Date().toISOString(),
      items: items.map(cloudFieldsOf),
    }
    writeTextAtomic(this.catalogPathOf(scopeKey), `${JSON.stringify(cache, null, 2)}\n`)
    return cache
  }

  /**
   * 用单条资源更新所有已存在且收得下它的桶；不凭空创建新桶。
   * @param detail - 最新资源。
   */
  upsertCatalogItem(detail: CloudResourceDetail): void {
    const summary = cloudFieldsOf(detail)
    for (const scopeKey of this.existingScopeKeys()) {
      const current = this.readCatalog(scopeKey)
      if (current === null) continue
      const present = current.items.some(item => item.id === detail.id)
      const accepts = catalogScopeAccepts(scopeKey, summary)
      if (!present && !accepts) continue
      const items = current.items.filter(item => item.id !== detail.id)
      if (accepts) items.push(summary)
      items.sort((left, right) => left.id.localeCompare(right.id))
      this.writeCatalog(scopeKey, current.etag, items)
    }
  }

  /**
   * 从所有已存在的桶移除一条资源。
   * @param id - 资源 id。
   */
  removeCatalogItem(id: string): void {
    for (const scopeKey of this.existingScopeKeys()) {
      const current = this.readCatalog(scopeKey)
      if (current === null) continue
      const items = current.items.filter(item => item.id !== id)
      if (items.length === current.items.length) continue
      this.writeCatalog(scopeKey, current.etag, items)
    }
  }

  /**
   * 读单条资源正文。
   * @param id - 资源 id。
   * @returns 最新 revision 的详情；不存在时为 null。
   */
  readDetail(id: string): CloudResourceDetail | null {
    const path = latestFile(this.itemsDir, safeResourceKey(id), '.json')
    if (path === undefined) return null
    const detail = parseCloudResourceDetail(readJson(path))
    return detail ?? null
  }

  /**
   * 写单条资源正文，并清理同一资源更低 revision 的正文与归档。
   * @param detail - 资源详情。
   * @returns 落盘路径。
   */
  writeDetail(detail: CloudResourceDetail): string {
    const key = safeResourceKey(detail.id)
    const path = join(this.itemsDir, `${key}-r${String(detail.revision)}.json`)
    writeTextAtomic(path, `${JSON.stringify(detail, null, 2)}\n`)
    this.pruneLowerRevisions(key, detail.revision)
    return path
  }

  /**
   * 删除同一资源低于 `revision` 的正文与归档；当前及更高版本保留。
   * @param key - 资源 id 的文件名片段。
   * @param revision - 刚写入的 revision。
   */
  private pruneLowerRevisions(key: string, revision: number): void {
    const marker = `${key}-r`
    for (const dir of [this.itemsDir, this.packagesDir]) {
      if (!existsSync(dir)) continue
      for (const name of readdirSync(dir)) {
        if (!name.startsWith(marker)) continue
        const match = /-r(\d+)\.(?:json|tar\.gz)$/u.exec(name)
        if (match === null) continue
        if (Number(match[1]) >= revision) continue
        rmSync(join(dir, name), { force: true })
      }
    }
  }

  /**
   * 读本机已安装版本的 revision。
   *
   * `project-starter` 还要求对应 revision 的归档存在且字节数与正文一致；归档的
   * SHA-256 在释放归档时再校验，列表刷新只做便宜的字节数比对。
   * @param id - 云端资源 id。
   * @param kind - 资源种类；缺省只按正文文件判断。
   * @returns 已安装的 revision；本机没有可用副本时为 null。
   */
  installedRevisionOf(id: string, kind?: CloudResourceKind): number | null {
    const detail = this.readDetail(id)
    if (detail === null) return null
    if (kind === 'project-starter' && !this.starterArchivePresent(detail)) return null
    return detail.revision
  }

  /**
   * 列出本机所有已安装资源的最新正文。
   * @returns 按 id 排序的详情；缺归档的 `project-starter` 不在其中。
   */
  listInstalledDetails(): readonly CloudResourceDetail[] {
    if (!existsSync(this.itemsDir)) return []
    const latest = new Map<string, CloudResourceDetail>()
    for (const name of readdirSync(this.itemsDir)) {
      if (!name.endsWith('.json')) continue
      const detail = parseCloudResourceDetail(readJson(join(this.itemsDir, name)))
      if (detail === undefined) continue
      const current = latest.get(detail.id)
      if (current === undefined || detail.revision > current.revision) latest.set(detail.id, detail)
    }
    return [...latest.values()]
      .filter(detail => detail.kind !== 'project-starter' || this.starterArchivePresent(detail))
      .sort((left, right) => left.id.localeCompare(right.id))
  }

  /**
   * 归档是否存在且字节数与正文一致。
   * @param detail - 资源正文。
   * @returns 足以认为该 revision 已安装时为 true。
   */
  private starterArchivePresent(detail: CloudResourceDetail): boolean {
    const path = join(this.packagesDir, `${safeResourceKey(detail.id)}-r${String(detail.revision)}.tar.gz`)
    if (!existsSync(path)) return false
    if (detail.payloadBytes === undefined) return true
    try {
      return statSync(path).size === detail.payloadBytes
    } catch {
      return false
    }
  }

  /**
   * 删除一条资源的正文与归档包。
   * @param id - 资源 id。
   */
  removeResource(id: string): void {
    const prefix = safeResourceKey(id)
    for (const dir of [this.itemsDir, this.packagesDir]) {
      if (!existsSync(dir)) continue
      for (const name of readdirSync(dir)) {
        if (!name.startsWith(`${prefix}-r`)) continue
        rmSync(join(dir, name), { force: true })
      }
    }
  }

  /**
   * 读最新 revision 的已缓存全栈包。
   * @param id - 资源 id。
   * @returns 包路径与摘要；不存在或校验失败时为 null。
   */
  readPackage(id: string): CachedCloudStarterPackage | null {
    const path = latestFile(this.packagesDir, safeResourceKey(id), '.tar.gz')
    if (path === undefined) return null
    const match = /-r(\d+)\.tar\.gz$/u.exec(path)
    if (match === null) return null
    return this.packageAt(id, Number(match[1]), this.readDetail(id))
  }

  /**
   * 读指定 revision 的归档，并按正文校验字节数与 SHA-256。
   * @param id - 资源 id。
   * @param revision - 归档 revision。
   * @param detail - 该资源正文；缺省或缺少完整性字段时无法校验。
   * @returns 通过校验的归档；缺失或不匹配时为 null，不匹配的文件会被删除。
   */
  private packageAt(
    id: string,
    revision: number,
    detail: CloudResourceDetail | null,
  ): CachedCloudStarterPackage | null {
    if (detail === null || detail.payloadSha256 === undefined || detail.payloadBytes === undefined) return null
    const path = join(this.packagesDir, `${safeResourceKey(id)}-r${String(revision)}.tar.gz`)
    if (!existsSync(path)) return null
    try {
      const bytes = readFileSync(path)
      const sha256 = sha256Hex(bytes)
      if (bytes.length !== detail.payloadBytes || sha256 !== detail.payloadSha256.toLowerCase()) {
        rmSync(path, { force: true })
        return null
      }
      return { path, sha256, bytes: bytes.length, revision }
    } catch {
      return null
    }
  }

  /**
   * 下载并校验全栈包；SHA-256 或字节数不匹配时清理临时文件后抛错。
   * @param detail - 含 `payloadUrl`、`payloadSha256` 与 `payloadBytes` 的资源详情。
   * @returns 已落盘的包。
   * @throws {CloudApiError} 缺少完整性字段、下载失败或摘要不匹配。
   */
  async downloadPackage(detail: CloudResourceDetail): Promise<CachedCloudStarterPackage> {
    if (detail.payloadUrl === undefined || detail.payloadSha256 === undefined
      || detail.payloadBytes === undefined) {
      throw new CloudApiError({ code: 'payload_integrity', message: '资源包缺少下载地址或完整性字段。' })
    }
    const expectedSha = detail.payloadSha256.trim().toLowerCase()
    const expectedBytes = detail.payloadBytes
    if (!/^[0-9a-f]{64}$/u.test(expectedSha) || !Number.isInteger(expectedBytes) || expectedBytes <= 0) {
      throw new CloudApiError({ code: 'payload_integrity', message: '资源包完整性字段不合法。' })
    }
    if (expectedBytes > CLOUD_STARTER_MAX_BYTES) {
      throw new CloudApiError({ code: 'payload_too_large', message: '资源包超过 5 MiB 上限。' })
    }
    const cached = this.readPackage(detail.id)
    if (cached !== null && cached.revision === detail.revision && cached.sha256 === expectedSha
      && cached.bytes === expectedBytes) return cached

    let response: Response
    try {
      response = await this.fetchImpl(detail.payloadUrl)
    } catch {
      throw new CloudApiError({ code: 'offline', message: '下载资源包失败，请稍后重试。' })
    }
    if (!response.ok) {
      throw new CloudApiError({
        code: 'download_failed',
        message: `下载资源包失败（${String(response.status)}）。`,
        status: response.status,
      })
    }
    const bytes = Buffer.from(await response.arrayBuffer())
    const path = join(this.packagesDir, `${safeResourceKey(detail.id)}-r${String(detail.revision)}.tar.gz`)
    mkdirSync(this.packagesDir, { recursive: true })
    const temporary = join(this.packagesDir, `.tmp-${randomUUID()}.tar.gz`)
    try {
      writeFileSync(temporary, bytes)
      const actualSha = sha256Hex(bytes)
      if (actualSha !== expectedSha || bytes.length !== expectedBytes) {
        throw new CloudApiError({
          code: 'payload_integrity',
          message: '资源包 SHA-256 或字节数校验失败，已拒绝写入缓存。',
        })
      }
      renameSync(temporary, path)
      return { path, sha256: actualSha, bytes: bytes.length, revision: detail.revision }
    } catch (error: unknown) {
      rmSync(temporary, { force: true })
      throw error
    }
  }
}

/**
 * 把工作区脱敏打包成 `.tar.gz`。
 *
 * 复用项目模板的黑名单；跳过 `.git`、`node_modules`、`.env*`、`*.db*` 与构建产物、
 * 符号链接、超过 512 KB 或第 200 个之后的文件。整包超过 5 MiB 直接拒收。
 * @param workspacePath - 工作区根目录。
 * @param maxBytes - 可选上限；缺省 5 MiB，测试可收紧。
 * @returns 包字节、SHA-256、字节数与跳过项。
 * @throws 工作区不存在、没有可打包文件或包超过上限。
 */
export async function packWorkspaceForCloudStarter(
  workspacePath: string,
  maxBytes = CLOUD_STARTER_MAX_BYTES,
): Promise<CloudStarterPackage> {
  const root = resolve(workspacePath)
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    throw new Error(`工作区不存在或不是目录：${workspacePath}`)
  }
  const entries = listWorkspacePackageEntries(root)
  const selected: string[] = []
  const skipped: string[] = []
  for (const entry of entries) {
    if (selected.length >= CLOUD_STARTER_MAX_FILES) {
      skipped.push(`文件总数超过 ${String(CLOUD_STARTER_MAX_FILES)} 个，后续文件未打包`)
      break
    }
    if (entry.size > CLOUD_STARTER_MAX_FILE_BYTES) {
      skipped.push(`${entry.relativePath}：超过 512 KB`)
      continue
    }
    selected.push(entry.relativePath)
  }
  if (selected.length === 0) throw new Error('工作区没有可打包的文件')

  const archive = await new Promise<Buffer>((resolveArchive, rejectArchive) => {
    const chunks: Buffer[] = []
    const stream = create({
      gzip: true,
      cwd: root,
      portable: true,
      follow: false,
    }, selected)
    stream.on('data', (chunk: Buffer | string) => {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
    })
    stream.on('end', () => { resolveArchive(Buffer.concat(chunks)) })
    stream.on('error', (error: unknown) => { rejectArchive(error instanceof Error ? error : new Error(String(error))) })
  })
  if (archive.length > maxBytes) {
    throw new Error(`全栈 starter 包 ${String(archive.length)} 字节，超过 ${String(maxBytes)} 字节上限`)
  }
  return {
    bytes: archive,
    sha256: sha256Hex(archive),
    byteLength: archive.length,
    fileCount: selected.length,
    skipped,
  }
}
