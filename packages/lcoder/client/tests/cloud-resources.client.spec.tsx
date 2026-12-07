// @vitest-environment jsdom
/** 资源库云端合并、版本同步、本机覆盖与发布前质检。 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { translate, type Translate } from '../src/locale.ts'
import { PrototypeLibraryPage } from '../src/pages/prototype-library.tsx'
import {
  CLOUD_OVERRIDES_STORAGE_KEY,
  cloudSyncStatusOf,
  readCloudOverrides,
  saveCloudOverride,
  templateOfCloudResource,
  validateDesignLibraryForCloud,
  validatePrototypeTemplateForCloud,
  type CloudResourceDetail,
  type CloudResourceKind,
  type CloudResourceSummary,
} from '../src/cloud/resources.ts'
import type { PrototypeTemplate } from '../src/prototype/templates.ts'

const zh: Translate = (key, params) => translate('zh', key, params)

let container: HTMLDivElement
let root: Root

function meta(
  id: string,
  slug: string,
  status: 'draft' | 'published',
  name: string,
  revision = 1,
  installedRevision: number | null = null,
  kind: CloudResourceKind = 'design-system',
): CloudResourceSummary {
  return {
    id,
    slug,
    kind,
    scope: 'official',
    status,
    name,
    category: 'modern',
    summary: '云端风格',
    manifest: { palette: ['#006FEE'], densityLabel: 'library.density.balanced' },
    revision,
    installedRevision,
    updatedAt: '2026-11-30T12:00:00.000Z',
  }
}

function detailOf(item: CloudResourceSummary): CloudResourceDetail {
  return {
    ...item,
    payload: {
      tokensCss: ':root { --accent: #006FEE; }\n[data-theme="dark"] { --accent: #338EF7; }',
      baseCss: '',
      designSpec: '# 云端\n\n## 设计原则\n云端风格。',
    },
  }
}

function cloudOk(value: unknown): unknown {
  return { ok: true, value: { ok: true, value } }
}

interface MockOptions {
  readonly canManage?: boolean
  readonly items?: readonly CloudResourceSummary[]
  readonly listError?: { readonly code: string; readonly message: string }
  readonly detail?: (item: CloudResourceSummary) => CloudResourceDetail | null
  /** 更新一律失败于该错误；`forceOverwrite: true` 时改判成功。 */
  readonly updateError?: { readonly code: string; readonly message: string }
}

/** 记录每一次云端调用；`forceRefresh` 与 `forceOverwrite` 直接透传输入。 */
type CloudCall = [string, string, Record<string, unknown>]

function inputOf(entry: CloudCall | undefined): Record<string, unknown> | undefined {
  const input = entry?.[2]['input']
  return typeof input === 'object' && input !== null ? input as Record<string, unknown> : undefined
}

function installCloud(options: MockOptions = {}): ReturnType<typeof vi.fn> {
  const items = options.items ?? []
  /** 本机已安装版本；`forceRefresh` 会把它抬到云端版本，模拟落盘。 */
  const installed = new Map<string, number | null>(
    items.map(item => [item.id, item.installedRevision ?? null] as const),
  )
  const call = vi.fn(async (namespace: string, method: string, args: Record<string, unknown>) => {
    if (namespace === 'projectTemplates' && method === 'list') {
      return { ok: true, value: { templates: [] } }
    }
    if (namespace === 'lcoderCloud' && method === 'state') {
      return cloudOk({
        signedIn: true,
        needsLogin: false,
        user: {
          id: 'u1',
          displayName: '管理员',
          phoneMasked: null,
          status: 'active',
          canManageOfficialResources: options.canManage === true,
        },
        quota: null,
        estimate: null,
        lastError: null,
      })
    }
    if (namespace === 'lcoderCloud' && method === 'resources') {
      if (options.listError !== undefined) return { ok: false, error: options.listError }
      return cloudOk({
        items: items.map(item => ({ ...item, installedRevision: installed.get(item.id) ?? null })),
        fromCache: false,
        etag: null,
      })
    }
    if (namespace === 'lcoderCloud' && method === 'resourceDetail') {
      const input = args['input'] as { readonly id?: string; readonly forceRefresh?: boolean } | undefined
      const item = items.find(entry => entry.id === input?.id)
      if (item === undefined) return { ok: false, error: { code: 'not_found', message: 'missing' } }
      const installedRevision = installed.get(item.id) ?? null
      if (input?.forceRefresh !== true && installedRevision === null) {
        return { ok: false, error: { code: 'not_installed', message: '本机尚未下载此云端资源' } }
      }
      const detail = options.detail?.(item) ?? detailOf(item)
      if (input?.forceRefresh === true) installed.set(item.id, item.revision)
      return cloudOk({
        detail: { ...detail, revision: input?.forceRefresh === true ? item.revision : installedRevision ?? detail.revision },
        fromCache: input?.forceRefresh !== true,
      })
    }
    if (namespace === 'lcoderCloud' && method === 'createResource') {
      return cloudOk(meta('res_created', 'created', 'published', '新建官方风格'))
    }
    if (namespace === 'lcoderCloud' && method === 'updateResource') {
      const input = args['input'] as { readonly forceOverwrite?: boolean } | undefined
      if (options.updateError !== undefined && input?.forceOverwrite !== true) {
        return { ok: false, error: options.updateError }
      }
      return cloudOk(meta('res_cloud', 'cloud-edit', 'published', '云端素材', 4, 4))
    }
    if (namespace === 'lcoderCloud' && method === 'deleteResource') {
      return cloudOk({ id: 'res_cloud', deleted: true })
    }
    return cloudOk({})
  })
  Object.defineProperty(window, 'lcoder', { configurable: true, value: { call, pickDirectory: async () => null } })
  return call
}

async function flush(): Promise<void> {
  for (let index = 0; index < 10; index += 1) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  }
}

async function press(node: Element | null): Promise<void> {
  expect(node).not.toBeNull()
  await act(async () => {
    ;(node as HTMLElement).click()
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  await flush()
}

async function setControl(node: Element | null, value: string, prototype: 'input' | 'textarea'): Promise<void> {
  expect(node).not.toBeNull()
  await act(async () => {
    const proto = prototype === 'textarea' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    // oxlint-disable-next-line typescript/unbound-method -- 原生 value setter 必须绑定当前控件。
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
    setter?.call(node, value)
    node?.dispatchEvent(new Event('input', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  await flush()
}

/** 取某条云端资源在目录里的调用记录。 */
function callsOf(call: ReturnType<typeof vi.fn>, method: string): CloudCall[] {
  return call.mock.calls
    .filter(entry => entry[0] === 'lcoderCloud' && entry[1] === method)
    .map(entry => entry as CloudCall)
}

beforeEach(() => {
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true })
  Object.defineProperty(globalThis, 'CSS', {
    configurable: true,
    value: { escape: (value: string) => value.replace(/[^\w-]/g, '\\$&') },
  })
  if (typeof globalThis.ResizeObserver === 'undefined') {
    Object.defineProperty(globalThis, 'ResizeObserver', {
      configurable: true,
      value: class {
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
      },
    })
  }
  localStorage.clear()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
  Reflect.deleteProperty(window, 'lcoder')
  localStorage.clear()
})

describe('云端资源合并', () => {
  it('同 slug 的云端资源覆盖内置风格', async () => {
    installCloud({ items: [meta('res_glass', 'modern-glass', 'published', '云端微光', 1, 1)] })
    await act(async () => { root.render(<PrototypeLibraryPage t={zh} />) })
    await flush()
    const cards = [...container.querySelectorAll('[data-testid="proto-lib-card"][data-library-id="modern-glass"]')]
    expect(cards).toHaveLength(1)
    expect(cards[0]?.textContent).toContain('云端微光')
    expect(cards[0]?.querySelector('[data-testid="cloud-resource-archive-res_glass"]')).toBeNull()
  })

  it('接口 404 时静默回退内置，不显示错误条', async () => {
    installCloud({ listError: { code: 'not_found', message: '云端接口尚未实现' } })
    await act(async () => { root.render(<PrototypeLibraryPage t={zh} />) })
    await flush()
    expect(container.querySelectorAll('[data-testid="proto-lib-card"]')).toHaveLength(11)
    expect(container.querySelector('[data-testid="cloud-refresh-error"]')).toBeNull()
    expect(container.textContent).not.toContain('云端接口尚未实现')
  })
})

describe('同步状态判定', () => {
  it('未获取、可升级与已同步三种状态', () => {
    expect(cloudSyncStatusOf(meta('a', 'a', 'published', 'A', 3, null))).toBe('not_installed')
    expect(cloudSyncStatusOf(meta('a', 'a', 'published', 'A', 3, 2))).toBe('upgradable')
    expect(cloudSyncStatusOf(meta('a', 'a', 'published', 'A', 3, 3))).toBe('up_to_date')
    // 云端回滚过：本机更高版本仍按已同步处理，不提示「可升级」。
    expect(cloudSyncStatusOf(meta('a', 'a', 'published', 'A', 1, 3))).toBe('up_to_date')
    // 缺省与 null 等价。
    const missing: CloudResourceSummary = {
      id: 'b',
      slug: 'b',
      kind: 'design-system',
      scope: 'official',
      status: 'published',
      name: 'B',
      category: 'modern',
      summary: '',
      manifest: {},
      revision: 1,
      updatedAt: '2026-11-30T12:00:00.000Z',
    }
    expect(cloudSyncStatusOf(missing)).toBe('not_installed')
  })
})

describe('版本同步与手动升级', () => {
  it('目录返回新版不自动下载，只显示待获取与顶栏计数', async () => {
    const call = installCloud({
      items: [
        meta('res_glass', 'modern-glass', 'published', '云端微光', 2, 1),
        meta('res_b2b', 'b2b-wholesale', 'published', 'B2B 批发', 1, null),
      ],
    })
    await act(async () => { root.render(<PrototypeLibraryPage t={zh} />) })
    await flush()

    const detailCalls = callsOf(call, 'resourceDetail')
    expect(detailCalls).toHaveLength(1)
    expect(inputOf(detailCalls[0])?.['forceRefresh']).toBeUndefined()
    // 已安装的那条读本机正文；未安装的不发请求。
    expect(inputOf(detailCalls[0])?.['id']).toBe('res_glass')

    expect(container.querySelector('[data-testid="proto-lib-sync-modern-glass"]')?.textContent).toBe('可升级 v2')
    expect(container.querySelector('[data-testid="proto-lib-sync-b2b-wholesale"]')?.textContent).toBe('待获取')
    expect(container.querySelector('[data-testid="proto-lib-cloud-upgrade-all"]')?.textContent).toBe('全部升级 / 获取 (2)')
    expect(container.querySelector('[data-testid="proto-lib-cloud-refresh"]')).toBeNull()
  })

  it('全部升级才带 forceRefresh，完成后计数清零', async () => {
    const call = installCloud({
      items: [
        meta('res_glass', 'modern-glass', 'published', '云端微光', 2, 1),
        meta('res_b2b', 'b2b-wholesale', 'published', 'B2B 批发', 1, null),
      ],
    })
    await act(async () => { root.render(<PrototypeLibraryPage t={zh} />) })
    await flush()
    await press(container.querySelector('[data-testid="proto-lib-cloud-upgrade-all"]'))

    const forced = callsOf(call, 'resourceDetail').filter(entry => inputOf(entry)?.['forceRefresh'] === true)
    expect(forced).toHaveLength(2)
    expect(container.querySelector('[data-testid="proto-lib-cloud-upgrade-all"]')).toBeNull()
    expect(container.querySelector('[data-testid="proto-lib-cloud-refresh"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="proto-lib-sync-modern-glass"]')?.textContent).toBe('已同步')
  })

  it('单个获取只下载选中的那条，并切换到新版', async () => {
    const call = installCloud({ items: [meta('res_b2b', 'b2b-wholesale', 'published', 'B2B 批发', 3, null)] })
    await act(async () => { root.render(<PrototypeLibraryPage t={zh} />) })
    await flush()
    await press(container.querySelector('[data-testid="proto-lib-card"][data-library-id="b2b-wholesale"] [data-testid="proto-lib-card-select"]'))

    expect(container.querySelector('[data-testid="proto-lib-detail-sync"]')?.getAttribute('data-state'))
      .toBe('not_installed')
    expect(container.querySelector('[data-testid="proto-lib-preview-iframe"]')).toBeNull()

    await press(container.querySelector('[data-testid="proto-lib-detail-sync-upgrade"]'))
    const forced = callsOf(call, 'resourceDetail').filter(entry => inputOf(entry)?.['forceRefresh'] === true)
    expect(forced).toHaveLength(1)
    expect(container.querySelector('[data-testid="proto-lib-detail-sync"]')?.getAttribute('data-state'))
      .toBe('up_to_date')
    expect(container.querySelector('[data-testid="proto-lib-preview-iframe"]')).not.toBeNull()
  })

  it('顶栏「检查更新」只跳过 ETag，不下载正文', async () => {
    const call = installCloud({ items: [meta('res_glass', 'modern-glass', 'published', '云端微光', 1, 1)] })
    await act(async () => { root.render(<PrototypeLibraryPage t={zh} />) })
    await flush()
    await press(container.querySelector('[data-testid="proto-lib-cloud-refresh"]'))

    const forced = callsOf(call, 'resourceDetail').filter(entry => inputOf(entry)?.['forceRefresh'] === true)
    expect(forced).toHaveLength(0)
  })
})

describe('管理员与普通用户', () => {
  it('普通用户看不到维护徽章、草稿开关与上传动作', async () => {
    installCloud({ canManage: false, items: [meta('res_glass', 'modern-glass', 'published', '云端微光', 1, 1)] })
    await act(async () => { root.render(<PrototypeLibraryPage t={zh} />) })
    await flush()
    expect(container.querySelector('[data-testid="cloud-maintenance"]')).toBeNull()
    expect(container.querySelector('[data-testid="cloud-drafts-switch"]')).toBeNull()
    expect(container.querySelector('[data-testid="proto-lib-detail-admin"]')).toBeNull()
    expect(container.querySelector('[data-testid="proto-lib-detail-sync-upload"]')).toBeNull()
    // 「新建」只创建本机素材，普通用户仍可用；官方发布入口仍要管理员。
    await press(container.querySelector('[data-testid="proto-lib-create"]'))
    expect(document.body.querySelector('[data-testid="proto-lib-cloud-publish"]')).toBeNull()
  })

  it('管理员在详情栏底部拿到编辑、下架与上传覆盖', async () => {
    installCloud({ canManage: true, items: [meta('res_glass', 'modern-glass', 'published', '云端微光', 1, 1)] })
    await act(async () => { root.render(<PrototypeLibraryPage t={zh} />) })
    await flush()
    const admin = container.querySelector('[data-testid="proto-lib-detail-admin"]')
    expect(admin).not.toBeNull()
    expect(admin?.querySelector('[data-testid="proto-lib-detail-edit"]')).not.toBeNull()
    expect(admin?.querySelector('[data-testid="proto-lib-detail-archive"]')).not.toBeNull()
    // 没有本机编辑时上传按钮禁用，避免空上传。
    expect((admin?.querySelector('[data-testid="proto-lib-detail-upload"]') as HTMLButtonElement).disabled).toBe(true)
    // 卡片本身零按钮。
    const card = container.querySelector('[data-testid="proto-lib-card"][data-library-id="modern-glass"]')
    expect(card?.querySelector('button[data-testid^="cloud-resource-"]')).toBeNull()
  })
})

describe('本机编辑覆盖', () => {
  it('仅保存本机写入覆盖层并标记待上传，上传成功后清除', async () => {
    const call = installCloud({ canManage: true, items: [meta('res_glass', 'modern-glass', 'published', '云端微光', 1, 1)] })
    await act(async () => { root.render(<PrototypeLibraryPage t={zh} />) })
    await flush()

    await press(container.querySelector('[data-testid="proto-lib-detail-edit"]'))
    await setControl(document.body.querySelector('[data-testid="proto-lib-form-name"]'), '本机改名风格', 'input')
    await press(document.body.querySelector('[data-testid="proto-lib-form-save-local"]'))

    const overrides = readCloudOverrides()
    expect(overrides).toHaveLength(1)
    expect(overrides[0]?.id).toBe('res_glass')
    expect(overrides[0]?.name).toBe('本机改名风格')
    expect(localStorage.getItem(CLOUD_OVERRIDES_STORAGE_KEY)).toContain('本机改名风格')
    expect(container.querySelector('[data-testid="proto-lib-sync-modern-glass"]')?.textContent).toBe('已编辑 · 待上传')
    expect(container.querySelector('[data-testid="proto-lib-detail-sync"]')?.getAttribute('data-state')).toBe('edited')

    await press(container.querySelector('[data-testid="proto-lib-detail-upload"]'))
    const update = callsOf(call, 'updateResource').at(-1)
    expect(inputOf(update)?.['status']).toBe('published')
    expect(inputOf(update)?.['expectedRevision']).toBe(1)
    expect(inputOf(update)?.['forceOverwrite']).toBeUndefined()
    expect(readCloudOverrides()).toHaveLength(0)
    expect(container.querySelector('[data-testid="proto-lib-sync-modern-glass"]')?.textContent).not.toBe('已编辑 · 待上传')
  })

  it('409 冲突保留编辑与提示，强制覆盖后才上传成功', async () => {
    const call = installCloud({
      canManage: true,
      items: [meta('res_glass', 'modern-glass', 'published', '云端微光', 1, 1)],
      updateError: { code: 'conflict', message: 'revision mismatch' },
    })
    await act(async () => { root.render(<PrototypeLibraryPage t={zh} />) })
    await flush()

    await press(container.querySelector('[data-testid="proto-lib-detail-edit"]'))
    await setControl(document.body.querySelector('[data-testid="proto-lib-form-name"]'), '冲突也不丢稿', 'input')
    await press(document.body.querySelector('[data-testid="proto-lib-form-save-local"]'))
    await press(container.querySelector('[data-testid="proto-lib-detail-upload"]'))

    expect(callsOf(call, 'updateResource')).toHaveLength(1)
    expect(readCloudOverrides()[0]?.name).toBe('冲突也不丢稿')
    expect(container.querySelector('[data-testid="proto-lib-detail-force-overwrite"]')).not.toBeNull()
    expect(container.textContent).toContain('云端已有新版本')

    await press(container.querySelector('[data-testid="proto-lib-detail-force-overwrite"]'))
    const forced = callsOf(call, 'updateResource').at(-1)
    expect(inputOf(forced)?.['forceOverwrite']).toBe(true)
    expect(readCloudOverrides()).toHaveLength(0)
  })
})

describe('发布前质检', () => {
  it('缺暗色令牌的设计风格被拦截且不调用发布接口', async () => {
    const call = installCloud({ canManage: true })
    await act(async () => { root.render(<PrototypeLibraryPage t={zh} />) })
    await flush()
    await press(container.querySelector('[data-testid="proto-lib-create"]'))
    await setControl(document.body.querySelector('[data-testid="proto-lib-form-name"]'), '官方新风格', 'input')
    await press(document.body.querySelector('[data-testid="proto-lib-form-advanced"]'))
    await setControl(
      document.body.querySelector('[data-testid="proto-lib-form-tokens"]'),
      ':root { --accent: #006FEE; }',
      'textarea',
    )
    await press(document.body.querySelector('[data-testid="proto-lib-cloud-publish"]'))
    expect(document.body.querySelector('[data-testid="proto-lib-form-error"]')?.textContent)
      .toContain('[data-theme="dark"]')
    expect(call.mock.calls.some(entry => entry[0] === 'lcoderCloud' && entry[1] === 'createResource')).toBe(false)
  })

  it('缺 designGuide 的行业模板被校验函数拦截', () => {
    const template: PrototypeTemplate = {
      id: 'official-template',
      name: '官方模板',
      category: 'retail',
      builtin: false,
      portal: 'mobile',
      libraryId: 'modern-glass',
      summary: '一句话',
      pages: [{ name: '首页', pattern: 'mobile.home', portal: 'user' }],
      designGuide: '   ',
    }
    expect(validatePrototypeTemplateForCloud(template)?.key).toBe('cloudResources.qualityGuide')
    expect(validateDesignLibraryForCloud({
      id: 'style',
      name: '风格',
      summary: '',
      tags: [],
      builtin: false,
      palette: ['#006FEE'],
      tokensCss: ':root { --accent: #006FEE; }',
      baseCss: '',
      designSpec: '# 风格',
      densityLabel: 'library.density.balanced',
      suitability: { bestFor: [], avoidFor: [] },
      designTokens: '',
      componentGuidelines: '',
      previewHtml: '',
    })?.key).toBe('cloudResources.qualityTokens')
  })
})

describe('云端模板外观往返', () => {
  /** 一条云端行业模板摘要；`manifest` 由各用例自行给出。 */
  function templateSummary(manifest: CloudResourceSummary['manifest']): CloudResourceSummary {
    return {
      id: 'res_tpl',
      slug: 'retail-dual',
      kind: 'prototype-template',
      scope: 'official',
      status: 'published',
      name: '云端零售模板',
      category: 'retail',
      summary: '云端模板',
      portal: 'dual',
      manifest,
      revision: 1,
      updatedAt: '2026-11-30T12:00:00.000Z',
    }
  }

  const pages = [{ name: '商城首页', pattern: 'mobile.home', portal: 'user' }]

  it('清单里的主题与主色读进模板；非法值按没有外观数据处理', () => {
    const read = templateOfCloudResource(templateSummary({
      libraryId: 'modern-glass',
      theme: 'dark',
      accentOverride: '#7C3AED',
      pages,
      designGuide: '规范',
    }))
    expect(read.libraryId).toBe('modern-glass')
    expect(read.theme).toBe('dark')
    expect(read.accentOverride).toBe('#7C3AED')

    const invalid = templateOfCloudResource(templateSummary({
      libraryId: 'modern-glass',
      theme: 'sepia',
      accentOverride: 'red',
      pages,
      designGuide: '规范',
    }))
    expect(invalid.theme).toBeUndefined()
    expect(invalid.accentOverride).toBeUndefined()

    const legacy = templateOfCloudResource(templateSummary({
      libraryId: 'modern-glass',
      pages,
      designGuide: '规范',
    }))
    expect(legacy.theme).toBeUndefined()
    expect(legacy.accentOverride).toBeUndefined()
  })

  it('Studio 落下的本机覆盖带上外观，重新打开资源库按已保存外观预览', async () => {
    installCloud({
      canManage: true,
      items: [templateSummary({
        libraryId: 'soft-card',
        pages,
        designGuide: '规范',
      })],
    })
    const saved = saveCloudOverride({
      id: 'res_tpl',
      kind: 'prototype-template',
      revision: 1,
      name: '云端零售模板',
      summary: '云端模板',
      manifest: {
        libraryId: 'soft-card',
        theme: 'dark',
        accentOverride: '#7C3AED',
        pages,
        designGuide: '规范',
      },
      payload: {},
    })
    expect(saved.ok).toBe(true)
    expect(readCloudOverrides()[0]?.manifest['theme']).toBe('dark')

    await act(async () => { root.render(<PrototypeLibraryPage t={zh} initialSection="templates" />) })
    await flush()

    const iframe = container.querySelector('[data-testid="proto-tpl-preview-iframe"]')
    expect(iframe?.getAttribute('data-theme')).toBe('dark')
    expect(iframe?.getAttribute('srcdoc') ?? '').toContain('--accent: #7C3AED')
  })
})
