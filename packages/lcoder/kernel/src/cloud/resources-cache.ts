/**
 * 官方资源的本地缓存与全栈 starter 打包。
 *
 * 缓存根默认 `~/.lcoder/cloud-resources-cache/`：`catalog.json` 保存列表与 ETag，
 * `items/<id>-r<revision>.json` 保存单条正文，`packages/<id>-r<revision>.tar.gz`
 * 保存已通过 SHA-256 与字节数校验的全栈项目包。测试可注入临时根目录。
 */

import { createHash, randomUUID } from 'node:crypto'
import {
  existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { create } from 'tar'

import { CloudApiError, parseCloudResourceDetail, parseCloudResourceSummary } from './api.js'
import type { CloudResourceDetail, CloudResourceSummary } from './types.js'
import {
  CLOUD_STARTER_MAX_FILE_BYTES,
  CLOUD_STARTER_MAX_FILES,
  listWorkspacePackageEntries,
} from '../project-templates/store.js'

/** 默认缓存根；测试传临时目录覆盖。 */
export const CLOUD_RESOURCES_CACHE_DIR = join(homedir(), '.lcoder', 'cloud-resources-cache')

/** 全栈 starter 包上限 5 MiB。 */
export const CLOUD_STARTER_MAX_BYTES = 5 * 1024 * 1024

/** `catalog.json` 的形状；版本用于未来迁移。 */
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

  private get catalogPath(): string {
    return join(this.root, 'catalog.json')
  }

  private get itemsDir(): string {
    return join(this.root, 'items')
  }

  private get packagesDir(): string {
    return join(this.root, 'packages')
  }

  /**
   * 读列表缓存。
   * @returns 目录缓存；不存在或损坏时为 null。
   */
  readCatalog(): CloudResourceCatalogCache | null {
    const raw = readJson(this.catalogPath)
    if (!isRecord(raw) || raw.version !== 1 || !Array.isArray(raw.items)) return null
    const items: CloudResourceSummary[] = []
    for (const item of raw.items) {
      const summary = parseCloudResourceSummary(item)
      if (summary !== undefined) items.push(summary)
    }
    return {
      version: 1,
      etag: typeof raw.etag === 'string' && raw.etag !== '' ? raw.etag : null,
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date(0).toISOString(),
      items,
    }
  }

  /**
   * 写列表缓存。
   * @param etag - 云端 ETag。
   * @param items - 资源摘要。
   * @returns 已落盘的缓存对象。
   */
  writeCatalog(etag: string | null, items: readonly CloudResourceSummary[]): CloudResourceCatalogCache {
    const cache: CloudResourceCatalogCache = {
      version: 1,
      etag,
      updatedAt: new Date().toISOString(),
      items,
    }
    writeTextAtomic(this.catalogPath, `${JSON.stringify(cache, null, 2)}\n`)
    return cache
  }

  /**
   * 用单条资源更新列表缓存；没有缓存时不凭空建目录。
   * @param detail - 最新资源。
   */
  upsertCatalogItem(detail: CloudResourceDetail): void {
    const current = this.readCatalog()
    if (current === null) return
    const summary: CloudResourceSummary = {
      id: detail.id,
      slug: detail.slug,
      kind: detail.kind,
      scope: detail.scope,
      status: detail.status,
      name: detail.name,
      category: detail.category,
      summary: detail.summary,
      ...(detail.portal === undefined ? {} : { portal: detail.portal }),
      manifest: detail.manifest,
      revision: detail.revision,
      ...(detail.minClientVersion === undefined ? {} : { minClientVersion: detail.minClientVersion }),
      updatedAt: detail.updatedAt,
    }
    const items = current.items.filter(item => item.id !== detail.id)
    items.push(summary)
    items.sort((left, right) => left.id.localeCompare(right.id))
    this.writeCatalog(current.etag, items)
  }

  /**
   * 从列表缓存移除一条资源。
   * @param id - 资源 id。
   */
  removeCatalogItem(id: string): void {
    const current = this.readCatalog()
    if (current === null) return
    this.writeCatalog(current.etag, current.items.filter(item => item.id !== id))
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
   * 写单条资源正文。
   * @param detail - 资源详情。
   * @returns 落盘路径。
   */
  writeDetail(detail: CloudResourceDetail): string {
    const path = join(this.itemsDir, `${safeResourceKey(detail.id)}-r${String(detail.revision)}.json`)
    writeTextAtomic(path, `${JSON.stringify(detail, null, 2)}\n`)
    return path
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
   * 读已缓存的全栈包。
   * @param id - 资源 id。
   * @returns 包路径与摘要；不存在时为 null。
   */
  readPackage(id: string): CachedCloudStarterPackage | null {
    const path = latestFile(this.packagesDir, safeResourceKey(id), '.tar.gz')
    if (path === undefined) return null
    const detail = this.readDetail(id)
    if (detail === null || detail.payloadSha256 === undefined || detail.payloadBytes === undefined) return null
    const match = /-r(\d+)\.tar\.gz$/u.exec(path)
    const revision = match === null ? detail.revision : Number(match[1])
    try {
      const bytes = readFileSync(path)
      const sha256 = sha256Hex(bytes)
      if (bytes.length !== detail.payloadBytes || sha256 !== detail.payloadSha256.toLowerCase()) {
        rmSync(path, { force: true })
        return null
      }
      return {
        path,
        sha256,
        bytes: bytes.length,
        revision: Number.isFinite(revision) ? revision : detail.revision,
      }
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
