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
import { CloudController } from '../src/cloud/controller.ts'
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
  options: { readonly signedIn?: boolean; readonly guestToken?: string } = {},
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
  })
}

function apiWith(fetchImpl: typeof fetch): CloudApi {
  return new CloudApi({ baseUrl: 'https://cloud.test/v1', fetchImpl })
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
    cache.writeCatalog('W/"v1"', [SUMMARY])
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
    cache.writeCatalog('W/"v1"', [SUMMARY])
    const fetchImpl = vi.fn<typeof fetch>(async () => { throw new Error('offline') })
    const answer = await controller(apiWith(fetchImpl), cache).resources({ kind: 'design-system' })
    expect(answer).toMatchObject({
      ok: true,
      value: { fromCache: true, items: [{ id: SUMMARY.id }] },
    })
  })

  it('403 映射为结构化错误且不回退缓存', async () => {
    const cache = new CloudResourceCache({ root: cacheRoot })
    cache.writeCatalog('W/"v1"', [SUMMARY])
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
