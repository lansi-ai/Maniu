/**
 * `lcoder/scripts/sync-builtin-to-cloud.ts` 的单测：直接驱动脚本导出的
 * `runSync`，用内存假云端 mock 全局 fetch，覆盖三类资源往返、dry-run、
 * 幂等重跑、覆盖版本、remote-only 与非管理员中止。
 */

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  libraryOfCloudResource,
  pagePatternOfCloudResource,
  templateOfCloudResource,
} from '../src/cloud/resources.ts'
import {
  buildBuiltinResources,
  runSync,
  toCloudDetail,
  toCloudSummary,
  type ManagedKind,
  type SyncEntry,
  type SyncReport,
  type RunSyncOptions,
} from '../src/cloud/sync-builtin.ts'
import { translate, type Translate } from '../src/locale.ts'
import { BUILTIN_PROTOTYPE_LIBRARIES } from '../src/prototype/libraries.ts'
import {
  PROTOTYPE_PAGE_PATTERNS,
  buildPatternPreviewHtml,
  builtinPatternBodyHtml,
} from '../src/prototype/patterns.ts'

type Portal = 'dual' | 'mobile' | 'desktop'
type CloudStatus = 'draft' | 'published' | 'archived'

interface StoredResource {
  readonly id: string
  readonly slug: string
  readonly kind: ManagedKind | 'project-starter'
  readonly scope: 'official'
  readonly status: CloudStatus
  readonly name: string
  readonly category: string
  readonly summary: string
  readonly portal?: Portal
  readonly manifest: Record<string, unknown>
  readonly payload: Record<string, unknown>
  readonly revision: number
  readonly updatedAt: string
}

interface RecordedCall {
  readonly method: string
  readonly path: string
  readonly body?: Record<string, unknown>
}

interface FakeCloud {
  readonly fetch: ReturnType<typeof vi.fn>
  readonly calls: RecordedCall[]
  readonly resources: Map<string, StoredResource>
  seed(input: {
    readonly slug: string
    readonly kind: ManagedKind | 'project-starter'
    readonly name?: string
    readonly category?: string
    readonly summary?: string
    readonly portal?: Portal
    readonly manifest?: Record<string, unknown>
    readonly payload?: Record<string, unknown>
    readonly status?: CloudStatus
    readonly revision?: number
  }): StoredResource
}

const BASE = 'http://cloud.test/v1'
const TOKEN = 'unit-test-token'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function managedKindOf(value: unknown): ManagedKind {
  if (value === 'design-system' || value === 'page-pattern' || value === 'prototype-template') {
    return value
  }
  throw new Error(`unexpected kind: ${String(value)}`)
}

function cloudStatusOf(value: unknown): CloudStatus {
  if (value === 'draft' || value === 'published' || value === 'archived') return value
  return 'draft'
}

function portalOf(value: unknown): Portal | undefined {
  if (value === 'dual' || value === 'mobile' || value === 'desktop') return value
  return undefined
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined
}

function stringOf(record: Record<string, unknown>, key: string, fallback: string): string {
  const value = record[key]
  return typeof value === 'string' ? value : fallback
}

function requestBody(init: RequestInit | undefined): Record<string, unknown> | undefined {
  if (typeof init?.body !== 'string') return undefined
  try {
    const parsed: unknown = JSON.parse(init.body)
    return recordOf(parsed)
  } catch {
    return undefined
  }
}

function requestUrl(input: string | URL | Request): URL {
  if (typeof input === 'string') return new URL(input)
  if (input instanceof URL) return new URL(input.href)
  return new URL(input.url)
}

function summaryOf(resource: StoredResource): Omit<StoredResource, 'payload'> {
  const { payload: _payload, ...summary } = resource
  return summary
}

function fakeCloud(options: { readonly admin?: boolean } = {}): FakeCloud {
  const admin = options.admin !== false
  const resources = new Map<string, StoredResource>()
  const calls: RecordedCall[] = []
  let nextId = 1

  const seed = (input: Parameters<FakeCloud['seed']>[0]): StoredResource => {
    const resource: StoredResource = {
      id: `r${String(nextId += 1)}`,
      slug: input.slug,
      kind: input.kind,
      scope: 'official',
      status: input.status ?? 'published',
      name: input.name ?? input.slug,
      category: input.category ?? 'test',
      summary: input.summary ?? '',
      ...(input.portal === undefined ? {} : { portal: input.portal }),
      manifest: input.manifest ?? {},
      payload: input.payload ?? {},
      revision: input.revision ?? 1,
      updatedAt: '2026-01-01T00:00:00.000Z',
    }
    resources.set(resource.id, resource)
    return resource
  }

  const fetchMock = vi.fn(async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = requestUrl(input)
    const method = (init?.method ?? 'GET').toUpperCase()
    const body = requestBody(init)
    calls.push({ method, path: `${url.pathname}${url.search}`, ...(body === undefined ? {} : { body }) })

    const authorization = new Headers(init?.headers).get('authorization')
    if (authorization === null || !authorization.startsWith('Bearer ')) {
      return json(401, { error: { code: 'unauthorized', message: 'missing token' } })
    }

    if (method === 'GET' && url.pathname === '/v1/me') {
      return json(200, {
        user: { id: 'u-1', canManageOfficialResources: admin },
        quota: { grantedMicroUsd: 0, reservedMicroUsd: 0, spentMicroUsd: 0, availableMicroUsd: 0, currency: 'USD' },
      })
    }

    if (method === 'GET' && url.pathname === '/v1/resources') {
      const items = [...resources.values()]
        .map(summaryOf)
        .sort((left, right) => `${left.kind}/${left.slug}`.localeCompare(`${right.kind}/${right.slug}`))
      return json(200, { items })
    }

    if (method === 'POST' && url.pathname === '/v1/resources') {
      if (body === undefined) return json(400, { error: { code: 'invalid_request', message: 'missing body' } })
      const kind = managedKindOf(body['kind'])
      const slug = stringOf(body, 'slug', '')
      if ([...resources.values()].some(item => item.kind === kind && item.slug === slug)) {
        return json(409, { error: { code: 'conflict', message: 'slug exists' } })
      }
      const requestPortal = portalOf(body['portal'])
      const created = seed({
        kind,
        slug,
        name: stringOf(body, 'name', slug),
        category: stringOf(body, 'category', 'test'),
        summary: stringOf(body, 'summary', ''),
        ...(requestPortal === undefined ? {} : { portal: requestPortal }),
        manifest: recordOf(body['manifest']) ?? {},
        payload: recordOf(body['payload']) ?? {},
        status: cloudStatusOf(body['status']),
        revision: 1,
      })
      return json(201, created)
    }

    const match = /^\/v1\/resources\/([^/]+)$/u.exec(url.pathname)
    if (match !== null) {
      const id = decodeURIComponent(match[1] ?? '')
      const current = resources.get(id)
      if (current === undefined) return json(404, { error: { code: 'not_found', message: 'missing' } })

      if (method === 'GET') return json(200, current)

      if (method === 'PATCH') {
        if (body === undefined) return json(400, { error: { code: 'invalid_request', message: 'missing body' } })
        const expected = body['expectedRevision']
        if (typeof expected !== 'number' || expected !== current.revision) {
          return json(409, { error: { code: 'revision_mismatch', message: '资源已被他人更新' } })
        }
        const portal = portalOf(body['portal']) ?? current.portal
        const updated: StoredResource = {
          ...current,
          name: stringOf(body, 'name', current.name),
          category: stringOf(body, 'category', current.category),
          summary: stringOf(body, 'summary', current.summary),
          ...(portal === undefined ? {} : { portal }),
          manifest: recordOf(body['manifest']) ?? current.manifest,
          payload: recordOf(body['payload']) ?? current.payload,
          status: cloudStatusOf(body['status']),
          revision: current.revision + 1,
          updatedAt: new Date(Date.UTC(2026, 0, 1) + current.revision * 1000).toISOString(),
        }
        resources.set(id, updated)
        return json(200, updated)
      }

      if (method === 'DELETE') {
        resources.delete(id)
        return new Response(null, { status: 204 })
      }
    }

    return json(404, { error: { code: 'not_found', message: `${method} ${url.pathname}` } })
  })

  return { fetch: fetchMock, calls, resources, seed }
}

function required<T>(value: T | undefined, label: string): T {
  if (value === undefined) throw new Error(`缺少测试样本：${label}`)
  return value
}

async function run(options: Partial<RunSyncOptions> = {}): Promise<{ report: SyncReport; logs: string[] }> {
  const logs: string[] = []
  const report = await runSync({
    baseUrl: BASE,
    token: TOKEN,
    log: line => logs.push(line),
    ...options,
  })
  return { report, logs }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('builtin cloud resource round trip', () => {
  it('三类内置资源都能按客户端反序列化契约读回，slug 等于内置 id 且中文正确', () => {
    const resources = buildBuiltinResources()
    expect(resources.filter(item => item.kind === 'design-system')).toHaveLength(11)
    expect(resources.filter(item => item.kind === 'page-pattern')).toHaveLength(10)
    expect(resources.filter(item => item.kind === 'prototype-template')).toHaveLength(6)

    const library = required(
      resources.find(item => item.kind === 'design-system' && item.slug === 'modern-glass'),
      'modern-glass',
    )
    expect(library.slug).toBe('modern-glass')
    expect(library.name).toBe('现代微光')
    const readLibrary = libraryOfCloudResource(toCloudSummary(library), toCloudDetail(library))
    expect(readLibrary.id).toBe('modern-glass')
    expect(readLibrary.name).toBe('现代微光')
    expect(readLibrary.tokensCss).toBe(library.payload['tokensCss'])
    expect(readLibrary.baseCss).toBe(library.payload['baseCss'])
    expect(readLibrary.designSpec).toBe(library.payload['designSpec'])
    expect(readLibrary.palette).toEqual(library.manifest['palette'])
    expect(readLibrary.densityLabel).toBe('library.density.balanced')

    const page = required(
      resources.find(item => item.kind === 'page-pattern' && item.slug === 'mobile.home'),
      'mobile.home',
    )
    expect(page.slug).toBe('mobile.home')
    expect(page.name).toBe('首页聚合')
    const readPage = pagePatternOfCloudResource(toCloudSummary(page), toCloudDetail(page))
    expect(readPage.id).toBe('mobile.home')
    expect(readPage.name).toBe('首页聚合')
    expect(readPage.description).toContain('欢迎卡')
    expect(readPage.device).toBe('mobile')
    expect(readPage.group).toBe('home')
    expect(readPage.html).toContain('ui-hero-card')

    const template = required(
      resources.find(item => item.kind === 'prototype-template' && item.slug === 'retail-dual'),
      'retail-dual',
    )
    expect(template.slug).toBe('retail-dual')
    expect(template.name).toBe('零售商城双端')
    const readTemplate = templateOfCloudResource(toCloudSummary(template))
    expect(readTemplate.id).toBe('retail-dual')
    expect(readTemplate.name).toBe('零售商城双端')
    expect(readTemplate.summary).toContain('手机商城')
    expect(readTemplate.category).toBe('retail')
    expect(readTemplate.portal).toBe('dual')
    expect(readTemplate.libraryId).toBe('soft-card')
    expect(readTemplate.pages).toHaveLength(14)
    expect(readTemplate.pages[0]?.name).toBe('商城首页')
    expect(readTemplate.designGuide.length).toBeGreaterThan(0)
    expect(readTemplate.requirementOutline?.length).toBeGreaterThan(0)
  })

  it('单页模板 payload.html 是真实正文片段，套上预览后与纯内置预览一致', () => {
    const t: Translate = (key, params) => translate('zh', key, params)
    const pages = buildBuiltinResources({ kinds: ['page-pattern'] })
    expect(pages).toHaveLength(10)

    for (const page of pages) {
      const html = page.payload['html']
      expect(typeof html).toBe('string')
      const text = typeof html === 'string' ? html : ''
      expect(text.trim()).not.toBe('')
      expect(text).not.toContain('page-pattern-skeleton')
      expect(text).not.toContain('<!doctype html>')
      expect(text).toBe(builtinPatternBodyHtml(page.slug, t))
    }

    const home = required(pages.find(item => item.slug === 'mobile.home'), 'mobile.home')
    const library = required(
      BUILTIN_PROTOTYPE_LIBRARIES.find(item => item.id === 'modern-glass'),
      'modern-glass',
    )
    const read = pagePatternOfCloudResource(toCloudSummary(home), toCloudDetail(home))
    const merged = PROTOTYPE_PAGE_PATTERNS.map(pattern => (
      pattern.id === read.id && read.html !== undefined ? { ...pattern, html: read.html } : pattern
    ))
    expect(buildPatternPreviewHtml(library, 'mobile.home', 'light', t, merged))
      .toBe(buildPatternPreviewHtml(library, 'mobile.home', 'light', t))
  })
})

describe('sync-builtin-to-cloud runSync', () => {
  it('dry-run 只发读请求，按 kind 列出 CREATE 且不写云端', async () => {
    const cloud = fakeCloud()
    vi.stubGlobal('fetch', cloud.fetch)

    const { report, logs } = await run({ dryRun: true })

    expect(report.counts.create).toBe(27)
    expect(report.counts.diff).toBe(0)
    expect(cloud.calls.filter(call => call.method !== 'GET')).toEqual([])
    expect(cloud.calls.some(call => call.method === 'GET' && call.path === '/v1/resources?includeDrafts=true')).toBe(true)
    const text = logs.join('\n')
    expect(text).toContain('[design-system]')
    expect(text).toContain('[page-pattern]')
    expect(text).toContain('[prototype-template]')
    expect(text).toContain('CREATE')
    expect(text).toContain('dry-run')
    expect(text).not.toContain(TOKEN)
  })

  it('幂等重跑：第二次全部 UNCHANGED，不再新增资源也不升版本', async () => {
    const cloud = fakeCloud()
    vi.stubGlobal('fetch', cloud.fetch)

    const first = await run()
    expect(first.report.counts.create).toBe(27)
    expect(first.report.counts.failed).toBe(0)
    expect(cloud.resources.size).toBe(27)
    const createsAfterFirst = cloud.calls.filter(call => call.method === 'POST').length

    const second = await run()
    expect(second.report.counts.create).toBe(0)
    expect(second.report.counts.unchanged).toBe(27)
    expect(second.report.counts.diff).toBe(0)
    expect(second.report.counts.failed).toBe(0)
    expect(cloud.resources.size).toBe(27)
    expect(cloud.calls.filter(call => call.method === 'POST').length).toBe(createsAfterFirst)
    expect([...cloud.resources.values()].every(item => item.revision === 1)).toBe(true)
    expect(second.logs.join('\n')).toContain('UNCHANGED')
  })

  it('内容差异默认跳过；--overwrite 带 expectedRevision PATCH 并发布', async () => {
    const cloud = fakeCloud()
    const seeded = cloud.seed({
      kind: 'design-system',
      slug: 'modern-glass',
      name: '旧现代微光',
      category: 'modern',
      summary: '旧简介',
      manifest: { palette: ['#000000'], densityLabel: 'library.density.balanced', tags: ['旧'] },
      payload: {
        tokensCss: ':root{--accent:#000}[data-theme="dark"]{--accent:#fff}',
        baseCss: '',
        designSpec: '',
      },
      status: 'published',
      revision: 4,
    })
    vi.stubGlobal('fetch', cloud.fetch)

    const skipped = await run({
      dryRun: true,
      kinds: ['design-system'],
      slugs: ['modern-glass'],
    })
    expect(skipped.report.counts.diff).toBe(1)
    expect(skipped.report.counts.create).toBe(0)
    expect(cloud.calls.some(call => call.method === 'PATCH')).toBe(false)
    expect(skipped.logs.join('\n')).toContain('DIFF-SKIPPED')

    const overwritten = await run({
      overwrite: true,
      kinds: ['design-system'],
      slugs: ['modern-glass'],
    })
    expect(overwritten.report.counts.updated).toBe(1)
    expect(overwritten.report.counts.failed).toBe(0)
    const patch = required(cloud.calls.find(call => call.method === 'PATCH'), 'PATCH call')
    expect(patch.body?.['expectedRevision']).toBe(4)
    expect(patch.body?.['status']).toBe('published')
    expect(patch.body?.['name']).toBe('现代微光')
    expect(cloud.resources.get(seeded.id)?.revision).toBe(5)
    expect(cloud.resources.get(seeded.id)?.name).toBe('现代微光')
  })

  it('remote-only 只列出，不发送删除请求', async () => {
    const cloud = fakeCloud()
    const legacy = cloud.seed({ kind: 'design-system', slug: 'legacy-design', name: '旧官方风格' })
    vi.stubGlobal('fetch', cloud.fetch)

    const { report, logs } = await run({ dryRun: true, kinds: ['design-system'] })

    expect(report.counts.remoteOnly).toBe(1)
    const entry = required(
      report.entries.find((item: SyncEntry) => item.state === 'remote-only'),
      'remote-only entry',
    )
    expect(entry.slug).toBe('legacy-design')
    expect(cloud.calls.some(call => call.method === 'DELETE')).toBe(false)
    expect(cloud.resources.has(legacy.id)).toBe(true)
    expect(logs.join('\n')).toContain('REMOTE-ONLY')
  })

  it('目录混入 project-starter 时跳过非托管资源，托管条目照常分类', async () => {
    const cloud = fakeCloud()
    cloud.seed({ kind: 'project-starter', slug: 'retail-starter', name: '零售全栈项目' })
    const desired = required(
      buildBuiltinResources({ kinds: ['design-system'], slugs: ['modern-glass'] })[0],
      'modern-glass',
    )
    cloud.seed({
      kind: 'design-system',
      slug: desired.slug,
      name: desired.name,
      category: desired.category,
      summary: desired.summary,
      manifest: { ...desired.manifest },
      payload: { ...desired.payload },
    })
    vi.stubGlobal('fetch', cloud.fetch)

    const { report, logs } = await run({ dryRun: true, kinds: ['design-system'] })

    expect(report.counts.unchanged).toBe(1)
    expect(report.counts.create).toBe(10)
    expect(report.counts.remoteOnly).toBe(0)
    expect(report.entries.some(entry => entry.slug === 'retail-starter')).toBe(false)
    expect(logs.join('\n')).toContain('已忽略 1 条非托管资源')
  })

  it('非管理员在 /me 后中止，不发送任何写请求', async () => {
    const cloud = fakeCloud({ admin: false })
    vi.stubGlobal('fetch', cloud.fetch)

    await expect(run({ dryRun: true })).rejects.toMatchObject({ code: 'not_admin' })
    expect(cloud.calls).toHaveLength(1)
    expect(cloud.calls[0]?.method).toBe('GET')
    expect(cloud.calls[0]?.path).toBe('/v1/me')
  })
})
