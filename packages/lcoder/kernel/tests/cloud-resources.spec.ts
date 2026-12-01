/**
 * 云端官方资源：ETag/离线缓存、归档完整性、脱敏打包与安全释放。
 *
 * 全部使用临时目录与 fetch 替身，不写真实 `~/.lcoder`，也不访问网络。
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { create, list } from 'tar'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { CloudApi } from '../src/cloud/api.ts'
import { CloudController, type CloudObjectPut } from '../src/cloud/controller.ts'
import {
  CloudResourceCache,
  packWorkspaceForCloudStarter,
  sha256Hex,
  type CloudStarterPackage,
} from '../src/cloud/resources-cache.ts'
import { releaseCloudProjectStarter } from '../src/project-templates/store.ts'
import type { CloudResourceDetail, CloudResourceSummary } from '../src/cloud/types.ts'

let root: string
let cacheRoot: string

const SUMMARY: CloudResourceSummary = {
  id: 'res_soft_card',
  slug: 'soft-card',
  kind: 'design-system',
  scope: 'official',
  status: 'published',
  name: '柔和卡片',
  category: 'modern',
  summary: '大圆角轻白卡',
  manifest: { palette: ['#E11D48'] },
  revision: 3,
  updatedAt: '2026-11-30T12:00:00.000Z',
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'lcoder-cloud-resources-'))
  cacheRoot = join(root, 'cache')
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
  vi.unstubAllGlobals()
})

function controller(
  api: CloudApi,
  cache: CloudResourceCache,
  options: {
    readonly signedIn?: boolean
    readonly guestToken?: string
    readonly putObject?: CloudObjectPut
  } = {},
): CloudController {
  const token = options.signedIn === true ? 'access-1' : undefined
  return new CloudController(new Context(), {
    api,
    tokens: {
      hasRefreshToken: () => token !== undefined,
      ensureFresh: async () => token ?? 'access-1',
      authenticated: async <T>(operation: (accessToken: string) => Promise<T>) => operation(token ?? 'access-1'),
    } as never,
    guest: {
      currentToken: async () => options.guestToken,
    } as never,
    fingerprint: () => 'fingerprint',
    cache,
    ...options.putObject === undefined ? {} : { putObject: options.putObject },
  })
}

function apiWith(fetchImpl: typeof fetch): CloudApi {
  return new CloudApi({ baseUrl: 'https://cloud.test/v1', fetchImpl })
}

/** 请求地址；测试只按 URL 与 method 分流。 */
function urlOf(input: RequestInfo | URL): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

/** 构造 JSON 响应；ETag 等额外头直接并进去。 */
function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })
}

describe('资源目录缓存', () => {
  it('/v1/me 的 canManageOfficialResources 缺省归 false', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({
      user: { id: 'u1', displayName: null, phoneMasked: null, status: 'active' },
      quota: { grantedMicroUsd: 0, reservedMicroUsd: 0, spentMicroUsd: 0, availableMicroUsd: 0, currency: 'USD' },
    }), { status: 200, headers: { 'content-type': 'application/json' } }))
    const me = await apiWith(fetchImpl).me('access-1')
    expect(me.user.canManageOfficialResources).toBe(false)
  })

  it('ETag 命中 304 时使用缓存且不重复下载', async () => {
    const cache = new CloudResourceCache({ root: cacheRoot })
    cache.writeCatalog('all', 'W/"v1"', [SUMMARY])
    const calls: string[] = []
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      calls.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
      const headers = new Headers(init?.headers)
      expect(headers.get('if-none-match')).toBe('W/"v1"')
      return new Response(null, { status: 304, headers: { etag: 'W/"v1"' } })
    })
    const answer = await controller(apiWith(fetchImpl), cache).resources({})
    expect(answer).toMatchObject({
      ok: true,
      value: { fromCache: true, etag: 'W/"v1"', items: [{ id: SUMMARY.id }] },
    })
    expect(calls).toEqual(['https://cloud.test/v1/resources'])
  })

  it('断网时回退列表缓存并标记来源', async () => {
    const cache = new CloudResourceCache({ root: cacheRoot })
    cache.writeCatalog('design-system', 'W/"v1"', [SUMMARY])
    const fetchImpl = vi.fn<typeof fetch>(async () => { throw new Error('offline') })
    const answer = await controller(apiWith(fetchImpl), cache).resources({ kind: 'design-system' })
    expect(answer).toMatchObject({
      ok: true,
      value: { fromCache: true, items: [{ id: SUMMARY.id }] },
    })
  })

  it('403 映射为结构化错误且不回退缓存', async () => {
    const cache = new CloudResourceCache({ root: cacheRoot })
    cache.writeCatalog('all', 'W/"v1"', [SUMMARY])
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(
      JSON.stringify({ error: { code: 'forbidden', message: '当前账号无官方资源管理权限', requestId: 'req_1' } }),
      { status: 403, headers: { 'content-type': 'application/json' } },
    ))
    const answer = await controller(apiWith(fetchImpl), cache, { signedIn: true }).updateResource({
      id: SUMMARY.id,
      expectedRevision: 3,
      name: '新名字',
    })
    expect(answer).toMatchObject({
      ok: false,
      error: { code: 'forbidden', message: '当前账号无官方资源管理权限', status: 403, requestId: 'req_1' },
    })
  })
})

describe('全栈归档下载校验', () => {
  it('SHA-256 被篡改时拒收且不留残余文件', async () => {
    const cache = new CloudResourceCache({
      root: cacheRoot,
      fetchImpl: vi.fn<typeof fetch>(async () => new Response(Buffer.from('tampered'))),
    })
    const good = Buffer.from('good-package')
    const detail: CloudResourceDetail = {
      ...SUMMARY,
      kind: 'project-starter',
      payloadUrl: 'https://oss.test/package.tar.gz',
      payloadSha256: sha256Hex(good),
      payloadBytes: good.length,
    }
    cache.writeDetail(detail)
    await expect(cache.downloadPackage(detail)).rejects.toMatchObject({ info: { code: 'payload_integrity' } })
    expect(existsSync(join(cacheRoot, 'packages'))).toBe(true)
    expect(readdirSync(join(cacheRoot, 'packages'))).toEqual([])
  })

  it('校验通过后按 revision 落盘，可再次读取', async () => {
    const bytes = Buffer.from('verified-package')
    const cache = new CloudResourceCache({
      root: cacheRoot,
      fetchImpl: vi.fn<typeof fetch>(async () => new Response(bytes)),
    })
    const detail: CloudResourceDetail = {
      ...SUMMARY,
      kind: 'project-starter',
      payloadUrl: 'https://oss.test/package.tar.gz',
      payloadSha256: sha256Hex(bytes),
      payloadBytes: bytes.length,
    }
    cache.writeDetail(detail)
    const downloaded = await cache.downloadPackage(detail)
    expect(downloaded).toMatchObject({ sha256: sha256Hex(bytes), bytes: bytes.length, revision: detail.revision })
    expect(cache.readPackage(detail.id)?.path).toBe(downloaded.path)
  })
})

describe('工作区脱敏打包', () => {
  it('排除 .env、node_modules 与数据库，并返回可复算的 SHA-256', async () => {
    const workspace = join(root, 'workspace')
    mkdirSync(join(workspace, 'src'), { recursive: true })
    mkdirSync(join(workspace, 'node_modules', 'pkg'), { recursive: true })
    mkdirSync(join(workspace, 'data'), { recursive: true })
    mkdirSync(join(workspace, 'dist'), { recursive: true })
    mkdirSync(join(workspace, '.git'), { recursive: true })
    writeFileSync(join(workspace, 'package.json'), '{"name":"demo"}\n')
    writeFileSync(join(workspace, 'src', 'app.ts'), 'export const value = 1\n')
    writeFileSync(join(workspace, 'src', 'seed.db'), 'secret')
    writeFileSync(join(workspace, '.env'), 'SECRET=1')
    writeFileSync(join(workspace, '.env.local'), 'SECRET=2')
    writeFileSync(join(workspace, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1')
    writeFileSync(join(workspace, 'data', 'app.sqlite'), 'secret')
    writeFileSync(join(workspace, 'dist', 'bundle.js'), 'built')
    writeFileSync(join(workspace, '.git', 'config'), 'git')

    const packageValue: CloudStarterPackage = await packWorkspaceForCloudStarter(workspace)
    expect(packageValue.byteLength).toBe(packageValue.bytes.length)
    expect(packageValue.sha256).toBe(sha256Hex(packageValue.bytes))
    expect(packageValue.fileCount).toBe(2)

    const archive = join(root, 'starter.tar.gz')
    writeFileSync(archive, packageValue.bytes)
    const entries: string[] = []
    await list({ file: archive, onReadEntry: (entry) => { entries.push(entry.path) } })
    expect(entries.sort()).toEqual(['package.json', 'src/app.ts'])
  })
})

describe('归档包安全释放', () => {
  it('Remote 从缓存释放并拒绝 SHA 不匹配的归档', async () => {
    const workspace = join(root, 'remote-pack')
    const target = join(root, 'remote-target')
    mkdirSync(workspace, { recursive: true })
    mkdirSync(target, { recursive: true })
    writeFileSync(join(workspace, 'package.json'), '{"name":"remote"}\n')
    const packageValue = await packWorkspaceForCloudStarter(workspace)
    const cache = new CloudResourceCache({ root: cacheRoot })
    const detail: CloudResourceDetail = {
      ...SUMMARY,
      id: 'res_starter',
      slug: 'official-starter',
      kind: 'project-starter',
      name: '官方起步',
      payloadSha256: packageValue.sha256,
      payloadBytes: packageValue.byteLength,
    }
    cache.writeDetail(detail)
    mkdirSync(join(cacheRoot, 'packages'), { recursive: true })
    const packagePath = join(cacheRoot, 'packages', 'res_starter-r3.tar.gz')
    writeFileSync(packagePath, packageValue.bytes)
    const api = apiWith(vi.fn<typeof fetch>(async () => new Response('{}')))
    const released = await controller(api, cache).releaseProjectStarter({
      id: 'res_starter',
      projectName: '云端项目',
      targetDir: target,
    })
    expect(released).toMatchObject({ ok: true, value: { templateId: 'official-starter', targetDir: target } })
    expect(existsSync(join(target, 'package.json'))).toBe(true)

    writeFileSync(packagePath, Buffer.from('tampered'))
    const target2 = join(root, 'remote-target-2')
    mkdirSync(target2, { recursive: true })
    const rejected = await controller(api, cache).releaseProjectStarter({
      id: 'res_starter',
      projectName: '云端项目',
      targetDir: target2,
    })
    expect(rejected).toMatchObject({ ok: false, error: { code: 'not_cached' } })
    expect(readdirSync(target2)).toEqual([])
  })

  it('校验后释放归档并补齐 .spec 初始化', async () => {
    const workspace = join(root, 'valid-pack')
    const target = join(root, 'valid-target')
    mkdirSync(join(workspace, 'src'), { recursive: true })
    mkdirSync(target, { recursive: true })
    writeFileSync(join(workspace, 'package.json'), '{"name":"demo"}\n')
    writeFileSync(join(workspace, 'src', 'app.ts'), 'export const value = 1\n')
    const packageValue = await packWorkspaceForCloudStarter(workspace)
    const archive = join(root, 'valid.tar.gz')
    writeFileSync(archive, packageValue.bytes)
    const result = await releaseCloudProjectStarter({
      archivePath: archive,
      archiveSha256: packageValue.sha256,
      starterId: 'official-starter',
      starterName: '官方起步',
      projectName: '新项目',
      targetDir: target,
      libraryId: 'modern-glass',
    })
    expect(result.templateId).toBe('official-starter')
    expect(readFileSync(join(target, 'package.json'), 'utf8')).toContain('demo')
    expect(existsSync(join(target, '.spec', 'project.yaml'))).toBe(true)
    expect(existsSync(join(target, '.spec', 'requirements', 'REQ-01.md'))).toBe(true)
    expect(existsSync(join(target, '.spec', 'design-system', 'tokens.css'))).toBe(true)
  })

  it('拒绝 ../ 路径穿越且目标目录保持为空', async () => {
    const workspace = join(root, 'pack')
    const target = join(root, 'target')
    mkdirSync(workspace, { recursive: true })
    mkdirSync(target, { recursive: true })
    writeFileSync(join(workspace, 'safe.txt'), 'safe')
    const archive = join(root, 'malicious.tar.gz')
    await create({
      file: archive,
      cwd: workspace,
      gzip: true,
      onWriteEntry: (entry) => { entry.path = '../escape.txt' },
    }, ['safe.txt'])
    const digest = createHash('sha256').update(readFileSync(archive)).digest('hex')

    await expect(releaseCloudProjectStarter({
      archivePath: archive,
      archiveSha256: digest,
      starterId: 'official-starter',
      starterName: '官方起步',
      projectName: '新项目',
      targetDir: target,
    })).rejects.toThrow('不安全的路径')
    expect(readdirSync(target)).toEqual([])
    expect(existsSync(join(root, 'escape.txt'))).toBe(false)
  })
})

describe('目录分桶与已安装版本', () => {
  it('列表只发一次目录请求，并按本机缓存标注 installedRevision', async () => {
    const cache = new CloudResourceCache({ root: cacheRoot })
    cache.writeDetail({ ...SUMMARY, id: 'res_v1', revision: 1 })
    cache.writeDetail({ ...SUMMARY, id: 'res_v2', revision: 2 })
    const items: CloudResourceSummary[] = [
      { ...SUMMARY, id: 'res_new', slug: 'new', revision: 5 },
      { ...SUMMARY, id: 'res_v1', slug: 'v1', revision: 5 },
      { ...SUMMARY, id: 'res_v2', slug: 'v2', revision: 5 },
    ]
    const calls: string[] = []
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      calls.push(urlOf(input))
      return jsonResponse({ items }, 200, { etag: 'W/"list-1"' })
    })

    const answer = await controller(apiWith(fetchImpl), cache).resources({})

    expect(answer).toMatchObject({
      ok: true,
      value: {
        fromCache: false,
        items: [
          { id: 'res_new', revision: 5, installedRevision: null },
          { id: 'res_v1', revision: 5, installedRevision: 1 },
          { id: 'res_v2', revision: 5, installedRevision: 2 },
        ],
      },
    })
    // 只有目录请求：不拉详情，也不下载归档。
    expect(calls).toEqual(['https://cloud.test/v1/resources'])
  })

  it('按查询口径分桶，kind 列表不覆盖全量桶', async () => {
    const cache = new CloudResourceCache({ root: cacheRoot })
    const pattern: CloudResourceSummary = {
      ...SUMMARY,
      id: 'res_pattern',
      slug: 'pattern',
      kind: 'page-pattern',
      revision: 4,
    }
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = urlOf(input)
      const scoped = url.includes('kind=page-pattern')
      expect(new Headers(init?.headers).get('if-none-match')).toBeNull()
      return jsonResponse(
        { items: scoped ? [pattern] : [SUMMARY] },
        200,
        { etag: scoped ? 'W/"pattern"' : 'W/"all"' },
      )
    })
    const cloud = controller(apiWith(fetchImpl), cache)

    await cloud.resources({ kind: 'page-pattern' })
    await cloud.resources({})

    expect(cache.readCatalog('page-pattern')).toMatchObject({
      etag: 'W/"pattern"',
      items: [{ id: 'res_pattern', kind: 'page-pattern' }],
    })
    expect(cache.readCatalog('all')).toMatchObject({
      etag: 'W/"all"',
      items: [{ id: SUMMARY.id, kind: 'design-system' }],
    })
    expect(existsSync(join(cacheRoot, 'catalog-page-pattern.json'))).toBe(true)
    expect(existsSync(join(cacheRoot, 'catalog-all.json'))).toBe(true)
  })

  it('旧 catalog.json 作为全量桶只读回退，下一次写入落到 catalog-all.json', async () => {
    mkdirSync(cacheRoot, { recursive: true })
    const legacyPath = join(cacheRoot, 'catalog.json')
    writeFileSync(legacyPath, `${JSON.stringify({
      version: 1,
      etag: 'W/"legacy"',
      updatedAt: '2026-11-01T00:00:00.000Z',
      items: [SUMMARY],
    }, null, 2)}\n`)
    const cache = new CloudResourceCache({ root: cacheRoot })

    expect(cache.readCatalog('all')).toMatchObject({
      etag: 'W/"legacy"',
      updatedAt: '2026-11-01T00:00:00.000Z',
      items: [{ id: SUMMARY.id }],
    })

    const fetchImpl = vi.fn<typeof fetch>(async (_input, init) => {
      expect(new Headers(init?.headers).get('if-none-match')).toBe('W/"legacy"')
      return new Response(null, { status: 304, headers: { etag: 'W/"legacy"' } })
    })
    const answer = await controller(apiWith(fetchImpl), cache).resources({})
    expect(answer).toMatchObject({
      ok: true,
      value: { fromCache: true, items: [{ id: SUMMARY.id, installedRevision: null }] },
    })

    // 单条更新写新桶，旧文件保持原样，下一次读取以新桶为准。
    cache.upsertCatalogItem({ ...SUMMARY, revision: 4, name: '柔和卡片 4' })
    expect(existsSync(legacyPath)).toBe(true)
    expect(cache.readCatalog('all')).toMatchObject({ items: [{ id: SUMMARY.id, revision: 4 }] })
    expect(JSON.parse(readFileSync(legacyPath, 'utf8'))).toMatchObject({ items: [{ revision: 3 }] })
  })

  it('回退旧 catalog.json 时过滤草稿条目', () => {
    mkdirSync(cacheRoot, { recursive: true })
    writeFileSync(join(cacheRoot, 'catalog.json'), `${JSON.stringify({
      version: 1,
      etag: 'W/"legacy-drafts"',
      updatedAt: '2026-11-01T00:00:00.000Z',
      items: [
        SUMMARY,
        { ...SUMMARY, id: 'res_draft', slug: 'draft', status: 'draft', revision: 9 },
      ],
    }, null, 2)}\n`)
    const cache = new CloudResourceCache({ root: cacheRoot })

    expect(cache.readCatalog('all')?.items.map(item => [item.id, item.status])).toEqual([
      [SUMMARY.id, 'published'],
    ])
  })

  it('writeDetail 清理同 id 更低 revision 的正文与归档', () => {
    const cache = new CloudResourceCache({ root: cacheRoot })
    cache.writeDetail({ ...SUMMARY, revision: 1 })
    cache.writeDetail({ ...SUMMARY, revision: 2 })
    mkdirSync(join(cacheRoot, 'packages'), { recursive: true })
    for (const revision of [1, 2, 3, 4]) {
      writeFileSync(join(cacheRoot, 'packages', `res_soft_card-r${String(revision)}.tar.gz`), 'old')
    }

    cache.writeDetail({ ...SUMMARY, revision: 3 })

    expect(readdirSync(join(cacheRoot, 'items'))).toEqual(['res_soft_card-r3.json'])
    expect(readdirSync(join(cacheRoot, 'packages')).sort()).toEqual([
      'res_soft_card-r3.tar.gz',
      'res_soft_card-r4.tar.gz',
    ])
  })

  it('listInstalledDetails 只取每个 id 的最新 revision，并过滤缺归档的 starter', () => {
    const cache = new CloudResourceCache({ root: cacheRoot })
    cache.writeDetail({ ...SUMMARY, revision: 1 })
    cache.writeDetail({ ...SUMMARY, revision: 2 })
    cache.writeDetail({ ...SUMMARY, id: 'res_with_package', kind: 'project-starter', revision: 1 })
    cache.writeDetail({ ...SUMMARY, id: 'res_without_package', kind: 'project-starter', revision: 1 })
    mkdirSync(join(cacheRoot, 'packages'), { recursive: true })
    writeFileSync(join(cacheRoot, 'packages', 'res_with_package-r1.tar.gz'), 'archive')

    expect(cache.listInstalledDetails().map(detail => [detail.id, detail.revision])).toEqual([
      ['res_soft_card', 2],
      ['res_with_package', 1],
    ])
    expect(cache.installedRevisionOf('res_soft_card')).toBe(2)
    expect(cache.installedRevisionOf('res_without_package', 'project-starter')).toBeNull()
    expect(cache.installedRevisionOf('res_missing')).toBeNull()
  })
})

describe('单条资源安装与升级', () => {
  it('缺省只读本机缓存且不发请求，缺失时返回 not_installed', async () => {
    const cache = new CloudResourceCache({ root: cacheRoot })
    const fetchImpl = vi.fn<typeof fetch>(async () => { throw new Error('unexpected network') })
    const cloud = controller(apiWith(fetchImpl), cache)

    const missing = await cloud.resourceDetail({ id: SUMMARY.id })
    expect(missing).toMatchObject({ ok: false, error: { code: 'not_installed' } })

    cache.writeDetail({ ...SUMMARY, revision: 2 })
    const read = await cloud.resourceDetail({ id: SUMMARY.id })
    expect(read).toMatchObject({
      ok: true,
      value: { fromCache: true, detail: { id: SUMMARY.id, revision: 2 } },
    })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('forceRefresh 才联网写新 revision，并清掉更低版本', async () => {
    const cache = new CloudResourceCache({ root: cacheRoot })
    cache.writeDetail({ ...SUMMARY, revision: 2 })
    const detail: CloudResourceDetail = { ...SUMMARY, revision: 5, name: '柔和卡片 5' }
    const calls: string[] = []
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      calls.push(urlOf(input))
      return jsonResponse(detail)
    })

    const answer = await controller(apiWith(fetchImpl), cache).resourceDetail({
      id: SUMMARY.id,
      forceRefresh: true,
    })

    expect(answer).toMatchObject({ ok: true, value: { fromCache: false, detail: { revision: 5 } } })
    expect(calls).toEqual(['https://cloud.test/v1/resources/res_soft_card'])
    expect(cache.readDetail(SUMMARY.id)).toMatchObject({ revision: 5 })
    expect(existsSync(join(cacheRoot, 'items', 'res_soft_card-r2.json'))).toBe(false)
  })

  it('project-starter 同时落归档包，下载失败保留已装版本', async () => {
    const bytes = Buffer.from('starter-archive')
    const installed: CloudResourceDetail = {
      ...SUMMARY,
      id: 'res_starter',
      slug: 'starter',
      kind: 'project-starter',
      payloadSha256: sha256Hex(bytes),
      payloadBytes: bytes.length,
    }
    const detail: CloudResourceDetail = {
      ...installed,
      revision: 4,
      payloadUrl: 'https://oss.test/starter-4.tar.gz',
    }
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = urlOf(input)
      if (url === 'https://oss.test/starter-4.tar.gz') return new Response(bytes)
      return jsonResponse(detail)
    })
    const cache = new CloudResourceCache({ root: cacheRoot, fetchImpl })
    cache.writeDetail(installed)
    mkdirSync(join(cacheRoot, 'packages'), { recursive: true })
    writeFileSync(join(cacheRoot, 'packages', 'res_starter-r3.tar.gz'), bytes)
    const cloud = controller(apiWith(fetchImpl), cache)

    const answer = await cloud.resourceDetail({ id: 'res_starter', forceRefresh: true })
    expect(answer).toMatchObject({ ok: true, value: { fromCache: false, detail: { revision: 4 } } })
    expect(cache.readPackage('res_starter')).toMatchObject({ revision: 4, bytes: bytes.length })
    expect(cache.installedRevisionOf('res_starter', 'project-starter')).toBe(4)
    expect(existsSync(join(cacheRoot, 'packages', 'res_starter-r3.tar.gz'))).toBe(false)

    const broken: CloudResourceDetail = {
      ...detail,
      revision: 5,
      payloadUrl: 'https://oss.test/starter-5.tar.gz',
      payloadSha256: sha256Hex(Buffer.from('other')),
      payloadBytes: 5,
    }
    const brokenFetch = vi.fn<typeof fetch>(async (input) => {
      const url = urlOf(input)
      if (url === 'https://oss.test/starter-5.tar.gz') return new Response(bytes)
      return jsonResponse(broken)
    })
    const reopened = new CloudResourceCache({ root: cacheRoot, fetchImpl: brokenFetch })
    const failed = await controller(apiWith(brokenFetch), reopened).resourceDetail({
      id: 'res_starter',
      forceRefresh: true,
    })
    expect(failed).toMatchObject({ ok: false, error: { code: 'payload_integrity' } })
    expect(reopened.readDetail('res_starter')).toMatchObject({ revision: 4 })
    expect(reopened.installedRevisionOf('res_starter', 'project-starter')).toBe(4)
  })

  it('project-starter 缺归档字段时按缺包失败，不写正文也不下载', async () => {
    const cache = new CloudResourceCache({ root: cacheRoot })
    const detail: CloudResourceDetail = {
      ...SUMMARY,
      id: 'res_starter',
      slug: 'starter',
      kind: 'project-starter',
      revision: 2,
    }
    const calls: string[] = []
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      calls.push(urlOf(input))
      return jsonResponse(detail)
    })

    const answer = await controller(apiWith(fetchImpl), cache).resourceDetail({
      id: 'res_starter',
      forceRefresh: true,
    })

    expect(answer).toMatchObject({ ok: false, error: { code: 'missing_package' } })
    // 只发了正文请求：没有下载归档地址，也没有落任何正文。
    expect(calls).toEqual(['https://cloud.test/v1/resources/res_starter'])
    expect(cache.readDetail('res_starter')).toBeNull()
    expect(existsSync(join(cacheRoot, 'packages'))).toBe(false)
  })
})

describe('管理员强制覆盖', () => {
  it('409 且 forceOverwrite 时取最新 revision 重试，缺省保持失败', async () => {
    const cache = new CloudResourceCache({ root: cacheRoot })
    const patches: { expectedRevision: number; name: string }[] = []
    let patchCount = 0
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = urlOf(input)
      if (init?.method === 'PATCH') {
        patchCount += 1
        const body = JSON.parse(typeof init.body === 'string' ? init.body : '{}') as {
          expectedRevision: number
          name: string
        }
        patches.push(body)
        if (patchCount === 1) {
          return jsonResponse({ error: { code: 'conflict', message: '版本已更新' } }, 409)
        }
        return jsonResponse({ ...SUMMARY, revision: 8, name: body.name })
      }
      expect(url).toBe('https://cloud.test/v1/resources/res_soft_card')
      return jsonResponse({ ...SUMMARY, revision: 7, name: '他人修改' })
    })
    const cloud = controller(apiWith(fetchImpl), cache, { signedIn: true })

    const plain = await cloud.updateResource({ id: SUMMARY.id, expectedRevision: 3, name: '新名字' })
    expect(plain).toMatchObject({ ok: false, error: { code: 'conflict' } })
    expect(fetchImpl).toHaveBeenCalledTimes(1)

    patchCount = 0
    const forced = await cloud.updateResource({
      id: SUMMARY.id,
      expectedRevision: 3,
      name: '新名字',
      forceOverwrite: true,
    })
    expect(forced).toMatchObject({ ok: true, value: { revision: 8, name: '新名字' } })
    expect(patches.map(body => body.expectedRevision)).toEqual([3, 3, 7])
    expect(patches.every(body => body.name === '新名字')).toBe(true)
    expect(cache.readDetail(SUMMARY.id)).toMatchObject({ revision: 8 })
  })

  it('publishProjectStarter 带 id 遇 409 时按最新 revision 重试更新', async () => {
    const workspace = join(root, 'publish-workspace')
    mkdirSync(workspace, { recursive: true })
    writeFileSync(join(workspace, 'package.json'), '{"name":"publish"}\n')
    const cache = new CloudResourceCache({ root: cacheRoot })
    const starter: CloudResourceDetail = {
      ...SUMMARY,
      id: 'res_starter',
      slug: 'official-starter',
      kind: 'project-starter',
      revision: 3,
    }
    const revisions: number[] = []
    const bodies: { payloadObjectKey?: string; status?: string }[] = []
    let reads = 0
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = urlOf(input)
      if (url.endsWith('/upload-url')) {
        return jsonResponse({ uploadUrl: 'https://oss.test/put', objectKey: 'objects/starter', expiresInSeconds: 600 })
      }
      if (init?.method === 'PATCH') {
        const body = JSON.parse(typeof init.body === 'string' ? init.body : '{}') as {
          expectedRevision: number
          payloadObjectKey?: string
          status?: string
        }
        bodies.push(body)
        revisions.push(body.expectedRevision)
        if (revisions.length === 1) {
          return jsonResponse({ error: { code: 'conflict', message: '版本已更新' } }, 409)
        }
        return jsonResponse({ ...starter, revision: body.expectedRevision + 1, status: 'published' })
      }
      reads += 1
      // 第一次取到提交前的版本，重试时云端已被他人推进到 5。
      return jsonResponse({ ...starter, revision: reads === 1 ? 3 : 5 })
    })
    const putObject: CloudObjectPut = async () => {}

    const answer = await controller(apiWith(fetchImpl), cache, { signedIn: true, putObject })
      .publishProjectStarter({
        workspacePath: workspace,
        name: '官方起步',
        category: 'modern',
        summary: '一句话',
        portal: 'desktop',
        id: 'res_starter',
        forceOverwrite: true,
      })

    expect(answer).toMatchObject({ ok: true, value: { status: 'published', resource: { revision: 6 } } })
    expect(revisions).toEqual([3, 5])
    expect(bodies.every(body => body.payloadObjectKey === 'objects/starter')).toBe(true)
    expect(reads).toBe(2)
    expect(cache.readDetail('res_starter')).toMatchObject({ revision: 6 })
  })
})
