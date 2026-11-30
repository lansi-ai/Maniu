// @vitest-environment jsdom
/** 资源库云端合并、维护模式与发布前质检。 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { translate, type Translate } from '../src/locale.ts'
import { PrototypeLibraryPage } from '../src/pages/prototype-library.tsx'
import {
  validateDesignLibraryForCloud,
  validatePrototypeTemplateForCloud,
  type CloudResourceDetail,
  type CloudResourceSummary,
} from '../src/cloud/resources.ts'
import type { PrototypeTemplate } from '../src/prototype/templates.ts'

const zh: Translate = (key, params) => translate('zh', key, params)

let container: HTMLDivElement
let root: Root

function meta(id: string, slug: string, status: 'draft' | 'published', name: string): CloudResourceSummary {
  return {
    id,
    slug,
    kind: 'design-system',
    scope: 'official',
    status,
    name,
    category: 'modern',
    summary: '云端风格',
    manifest: { palette: ['#006FEE'], densityLabel: 'library.density.balanced' },
    revision: 1,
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
}

function installCloud(options: MockOptions = {}): ReturnType<typeof vi.fn> {
  const items = options.items ?? []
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
      return cloudOk({ items, fromCache: false, etag: null })
    }
    if (namespace === 'lcoderCloud' && method === 'resourceDetail') {
      const input = args['input'] as { readonly id?: string } | undefined
      const item = items.find(entry => entry.id === input?.id)
      if (item === undefined) return { ok: false, error: { code: 'not_found', message: 'missing' } }
      const detail = options.detail?.(item) ?? detailOf(item)
      return cloudOk({ detail, fromCache: false })
    }
    if (namespace === 'lcoderCloud' && method === 'createResource') {
      return cloudOk(meta('res_created', 'created', 'published', '新建官方风格'))
    }
    if (namespace === 'lcoderCloud' && method === 'updateResource') {
      return cloudOk(meta('res_cloud_draft', 'cloud-draft', 'published', '云端草稿'))
    }
    if (namespace === 'lcoderCloud' && method === 'deleteResource') {
      return cloudOk({ id: 'res_cloud_draft', deleted: true })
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
    installCloud({ items: [meta('res_glass', 'modern-glass', 'published', '云端微光')] })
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
    expect(container.querySelectorAll('[data-testid="proto-lib-card"]')).toHaveLength(7)
    expect(container.querySelector('[data-testid="cloud-refresh-error"]')).toBeNull()
    expect(container.textContent).not.toContain('云端接口尚未实现')
  })
})

describe('维护模式权限', () => {
  it('普通用户没有维护模式、草稿开关与发布按钮', async () => {
    installCloud({ canManage: false, items: [meta('res_cloud_draft', 'cloud-draft', 'draft', '云端草稿')] })
    await act(async () => { root.render(<PrototypeLibraryPage t={zh} />) })
    await flush()
    expect(container.querySelector('[data-testid="cloud-maintenance"]')).toBeNull()
    expect(container.querySelector('[data-testid="cloud-drafts-switch"]')).toBeNull()
    await press(container.querySelector('[data-testid="proto-lib-create"]'))
    expect(document.body.querySelector('[data-testid="proto-lib-cloud-publish"]')).toBeNull()
  })

  it('管理员看到草稿开关与草稿动作，切开关后请求草稿', async () => {
    const call = installCloud({
      canManage: true,
      items: [meta('res_cloud_draft', 'cloud-draft', 'draft', '云端草稿')],
    })
    await act(async () => { root.render(<PrototypeLibraryPage t={zh} />) })
    await flush()
    expect(container.querySelector('[data-testid="cloud-maintenance"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="cloud-drafts-switch"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="cloud-resource-publish-res_cloud_draft"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="cloud-resource-delete-res_cloud_draft"]')).not.toBeNull()
    const draftsSwitch = container.querySelector('[data-testid="cloud-drafts-switch"]')
    await press(draftsSwitch?.querySelector('input, [role="switch"]') ?? draftsSwitch)
    const listCall = call.mock.calls.filter(entry => entry[0] === 'lcoderCloud' && entry[1] === 'resources').at(-1)
    expect((listCall?.[2] as { readonly input?: { readonly includeDrafts?: boolean } }).input?.includeDrafts)
      .toBe(true)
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
