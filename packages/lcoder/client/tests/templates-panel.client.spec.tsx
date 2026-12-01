// @vitest-environment jsdom
/**
 * 素材库「行业与我的模板」：一级切换、分类筛选、搜索、顶栏合并、等比画框与 Studio 入口。
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { translate, type Translate } from '../src/locale.ts'
import { PrototypeLibraryPage } from '../src/pages/prototype-library.tsx'
import type { StudioOpenRequest } from '../src/prototype-studio/bridge.ts'
import { BUILTIN_PROTOTYPE_TEMPLATES, createUserTemplate } from '../src/prototype/templates.ts'

const zh: Translate = (key, params) => translate('zh', key, params)

let container: HTMLDivElement
let root: Root
const observers: TestResizeObserver[] = []

class TestResizeObserver implements ResizeObserver {
  readonly callback: ResizeObserverCallback

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback
    observers.push(this)
  }

  observe(): void {}

  unobserve(): void {}

  disconnect(): void {}
}

function cloudOk(value: unknown): unknown {
  return { ok: true, value: { ok: true, value } }
}

/**
 * 安装宿主窄面：维护模式决定 Studio 入口是否出现，云端调用只为资源库初始化。
 * @param options - 管理员状态、目录条目与 Studio 开窗替身。
 */
function installHost(options: {
  readonly canManage?: boolean
  readonly items?: readonly Record<string, unknown>[]
  readonly openStudio?: ((request: StudioOpenRequest) => Promise<void>) | undefined
} = {}): ReturnType<typeof vi.fn> {
  const items = options.items ?? []
  const call = vi.fn(async (namespace: string, method: string) => {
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
      return cloudOk({ items, fromCache: false, etag: null })
    }
    return cloudOk({})
  })
  Object.defineProperty(window, 'lcoder', {
    configurable: true,
    value: {
      call,
      pickDirectory: async () => null,
      ...(options.openStudio === undefined ? {} : { openPrototypeStudio: options.openStudio }),
    },
  })
  return call
}

async function flush(): Promise<void> {
  for (let index = 0; index < 5; index += 1) {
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

async function type(node: HTMLInputElement | null, value: string): Promise<void> {
  expect(node).not.toBeNull()
  await act(async () => {
    // oxlint-disable-next-line typescript/unbound-method -- 原生 value setter 必须通过 call 绑定当前输入元素。
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(node, value)
    node?.dispatchEvent(new Event('input', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  await flush()
}

/**
 * 模拟容器宽度变化：改写画框宿主宽度并触发已登记的 ResizeObserver。
 * @param testId - 画框的 iframe 测试标识。
 * @param width - 宿主容器的实际宽度。
 */
async function resizeFrame(testId: string, width: number): Promise<void> {
  const host = container.querySelector(`[data-testid="${testId}-frame"]`)
  expect(host).not.toBeNull()
  Object.defineProperty(host, 'clientWidth', { configurable: true, value: width })
  await act(async () => {
    for (const observer of observers) observer.callback([], observer)
  })
}

/**
 * 取 iframe 的固定宽度与缩放比例。
 * @param testId - iframe 的测试标识。
 * @returns 内联宽度、高度与 transform 文本。
 */
function frameStyle(testId: string): { readonly width: string; readonly height: string; readonly transform: string } {
  const iframe = container.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
  expect(iframe).not.toBeNull()
  return {
    width: iframe?.style.width ?? '',
    height: iframe?.style.height ?? '',
    transform: iframe?.style.transform ?? '',
  }
}

beforeEach(() => {
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true })
  Object.defineProperty(globalThis, 'CSS', {
    configurable: true,
    value: { escape: (value: string) => value.replace(/[^\w-]/g, '\\$&') },
  })
  Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: TestResizeObserver })
  observers.length = 0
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

describe('行业与我的模板面板', () => {
  it('一级分段可在设计风格与模板库之间切换', async () => {
    await act(async () => {
      root.render(<PrototypeLibraryPage t={zh} initialSection="templates" />)
    })
    await flush()
    expect(container.querySelector('[data-testid="proto-tpl-panel"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="proto-lib-workspace"]')).toBeNull()

    await press(container.querySelector('[data-testid="proto-lib-section-styles"]'))
    expect(container.querySelector('[data-testid="proto-lib-section-styles"]')?.getAttribute('aria-selected')).toBe('true')
    expect(container.querySelector('.proto-lib-workspace')).not.toBeNull()
    expect(container.querySelector('[data-testid="proto-tpl-panel"]')).toBeNull()

    await press(container.querySelector('[data-testid="proto-lib-section-templates"]'))
    expect(container.querySelector('[data-testid="proto-tpl-panel"]')).not.toBeNull()
  })

  it('6 套官方模板按行业与搜索筛选，卡片不再提供使用入口', async () => {
    await act(async () => {
      root.render(<PrototypeLibraryPage t={zh} initialSection="templates" />)
    })
    await flush()

    expect(container.querySelectorAll('[data-testid="proto-tpl-card"]')).toHaveLength(6)
    expect(container.querySelector('[data-testid="proto-tpl-rail-note"]')).toBeNull()
    const firstCard = container.querySelector('[data-testid="proto-tpl-card"][data-template-id="retail-dual"]')
    expect(firstCard?.querySelectorAll('.proto-tpl-badge')).toHaveLength(2)
    expect(firstCard?.querySelector('.proto-tpl-card-title')?.textContent).toContain('零售商城')
    expect(firstCard?.querySelector('.proto-tpl-card-summary')?.textContent).not.toBe('')
    expect(firstCard?.querySelector('.proto-tpl-card-meta')?.textContent).toContain('页')

    await press(container.querySelector('[data-testid="proto-tpl-cat-retail"]'))
    const retailCards = container.querySelectorAll('[data-testid="proto-tpl-card"]')
    expect(retailCards).toHaveLength(1)
    expect(retailCards[0]?.getAttribute('data-template-id')).toBe('retail-dual')

    await press(container.querySelector('[data-testid="proto-tpl-portal-desktop"]'))
    expect(container.querySelector('[data-testid="proto-tpl-empty"]')).not.toBeNull()

    await press(container.querySelector('[data-testid="proto-tpl-portal-all"]'))
    await press(container.querySelector('[data-testid="proto-tpl-cat-all"]'))
    await type(container.querySelector<HTMLInputElement>('[data-testid="proto-tpl-search"]'), 'CRM')
    const searched = container.querySelectorAll('[data-testid="proto-tpl-card"]')
    expect(searched).toHaveLength(1)
    expect(searched[0]?.getAttribute('data-template-id')).toBe('crm-desktop')
    expect(container.querySelector('[data-testid="proto-tpl-use-crm-desktop"]')).toBeNull()
    expect(container.querySelector('[data-testid="proto-tpl-use-current"]')).toBeNull()

    const detail = container.querySelector('[data-testid="proto-tpl-detail"]')
    expect(detail?.textContent).toContain('模板设计规范')
    expect(detail?.querySelectorAll('[data-testid="proto-tpl-detail-guide"] li').length).toBeGreaterThan(2)
  })

  it('单页模板二级切换承接 10 套母版并实时换肤', async () => {
    await act(async () => {
      root.render(<PrototypeLibraryPage t={zh} initialSection="templates" />)
    })
    await flush()

    expect(container.querySelector('[data-testid="proto-tpl-group-industry"]')?.getAttribute('aria-selected')).toBe('true')
    await press(container.querySelector('[data-testid="proto-tpl-group-patterns"]'))
    expect(container.querySelector('[data-testid="proto-tpl-group-patterns"]')?.getAttribute('aria-selected')).toBe('true')
    expect(container.querySelector('[data-testid="proto-pattern-pane"]')).not.toBeNull()
    expect(container.querySelectorAll('[data-testid^="proto-pattern-item-mobile."]')).toHaveLength(6)
    expect(container.querySelector('[data-testid="proto-pattern-iframe"]')).not.toBeNull()

    const light = container.querySelector('[data-testid="proto-pattern-iframe"]')?.getAttribute('srcdoc') ?? ''
    expect(light).toContain('data-theme="light"')
    await press(container.querySelector('[data-testid="proto-pattern-skin-modern-glass"]'))
    const skinChanged = container.querySelector('[data-testid="proto-pattern-iframe"]')?.getAttribute('srcdoc') ?? ''
    expect(skinChanged).not.toBe(light)
    await press(container.querySelector('[data-testid="proto-pattern-theme-dark"]'))
    const dark = container.querySelector('[data-testid="proto-pattern-iframe"]')?.getAttribute('srcdoc') ?? ''
    expect(dark).toContain('data-theme="dark"')
    expect(dark).not.toBe(skinChanged)

    await press(container.querySelector('[data-testid="proto-pattern-device-desktop"]'))
    expect(container.querySelectorAll('[data-testid^="proto-pattern-item-desktop."]')).toHaveLength(4)
    expect(container.querySelector('.proto-frame-desktop')).not.toBeNull()
    // 单页模板画框与行业模板共用同一套固定像素画框。
    expect(container.querySelector<HTMLElement>('[data-testid="proto-pattern-iframe"]')?.style.width).toBe('1280px')
  })

  it('点击页面映射行即时切换真实母版预览，且不再有裸色点', async () => {
    await act(async () => {
      root.render(<PrototypeLibraryPage t={zh} initialSection="templates" />)
    })
    await flush()

    await press(container.querySelector('[data-testid="proto-tpl-card-booking-dual"]'))
    const iframe = container.querySelector('[data-testid="proto-tpl-preview-iframe"]')
    expect(iframe?.getAttribute('sandbox')).toBe('allow-scripts')
    const first = iframe?.getAttribute('srcdoc') ?? ''
    expect(first).toContain('data-theme="light"')
    expect(container.querySelector('.proto-tpl-skin-dot')).toBeNull()
    expect(container.querySelector('.proto-tpl-skin-dots')).toBeNull()
    expect(container.querySelector('[data-testid="proto-tpl-active-device"]')?.textContent).toContain('手机')

    await press(container.querySelector('[data-testid="proto-tpl-page-4"]'))
    expect(container.querySelector('[data-testid="proto-tpl-page-4"]')?.getAttribute('aria-pressed')).toBe('true')
    const second = container.querySelector('[data-testid="proto-tpl-preview-iframe"]')?.getAttribute('srcdoc') ?? ''
    expect(second).not.toBe(first)
    expect(second).toContain('preview-desktop')
    expect(container.querySelector('[data-testid="proto-tpl-active-device"]')?.textContent).toContain('桌面')

    await press(container.querySelector('[data-testid="proto-tpl-preview-theme"]'))
    expect(container.querySelector('.proto-tpl-preview-stage')?.getAttribute('data-theme')).toBe('dark')
  })

  it('详情栏可拖拽调宽，双击恢复默认宽度', async () => {
    await act(async () => {
      root.render(<PrototypeLibraryPage t={zh} initialSection="templates" />)
    })
    await flush()

    const body = container.querySelector<HTMLElement>('.proto-tpl-body')
    const handle = container.querySelector('[data-testid="proto-tpl-resize"]')
    expect(body).not.toBeNull()
    expect(handle).not.toBeNull()
    expect(body?.style.gridTemplateColumns).toContain('420px')

    await act(async () => {
      handle?.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 700 }))
    })
    await act(async () => {
      window.dispatchEvent(new MouseEvent('pointermove', { clientX: 600, bubbles: true }))
    })
    expect(body?.style.gridTemplateColumns).toContain('520px')
    expect(container.querySelector<HTMLElement>('[data-testid="proto-tpl-preview-iframe"]')?.style.pointerEvents).toBe('none')

    await act(async () => {
      window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 600 }))
    })
    expect(container.querySelector<HTMLElement>('[data-testid="proto-tpl-preview-iframe"]')?.style.pointerEvents).toBe('')

    await act(async () => {
      handle?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    })
    expect(body?.style.gridTemplateColumns).toContain('420px')
  })

  it('放大预览弹窗可切换页面与素材并实时重算画布', async () => {
    await act(async () => {
      root.render(<PrototypeLibraryPage t={zh} initialSection="templates" />)
    })
    await flush()

    await press(container.querySelector('[data-testid="proto-tpl-card-booking-dual"]'))
    await press(container.querySelector('[data-testid="proto-tpl-zoom-open"]'))
    expect(document.body.querySelector('[data-testid="proto-tpl-zoom-modal"]')).not.toBeNull()

    const zoomSrc = (): string =>
      document.body.querySelector('[data-testid="proto-tpl-zoom-iframe"]')?.getAttribute('srcdoc') ?? ''
    const first = zoomSrc()
    expect(first).not.toBe('')

    await press(document.body.querySelector('[data-testid="proto-tpl-zoom-page-4"]'))
    const second = zoomSrc()
    expect(second).not.toBe(first)

    await press(document.body.querySelector('[data-testid="proto-tpl-material-trigger"]'))
    await press(document.body.querySelector('[data-testid="proto-tpl-material-minimal-linear"]'))
    expect(zoomSrc()).not.toBe(second)
  })

  it('顶栏合成一行：二级胶囊与操作按钮同一 header，没有任何维护开关', async () => {
    installHost({ canManage: true })
    await act(async () => {
      root.render(<PrototypeLibraryPage t={zh} initialSection="templates" />)
    })
    await flush()

    const head = container.querySelector('[data-testid="proto-lib-head"]')
    expect(head).not.toBeNull()
    const switches = head?.querySelector('.proto-lib-head-switches')
    expect(switches?.querySelector('.proto-lib-section-switch')).not.toBeNull()
    expect(switches?.querySelector('.proto-tpl-group-tabs')).not.toBeNull()
    expect(switches?.querySelector('.proto-lib-head-divider')).not.toBeNull()

    const actions = head?.querySelector('.proto-lib-actions')
    expect(actions).not.toBeNull()
    expect(actions?.querySelector('[data-testid="cloud-maintenance"]')).toBeNull()
    expect(actions?.querySelector('[data-testid="cloud-drafts-switch"]')).toBeNull()
    expect(actions?.querySelector('[data-testid="proto-lib-cloud-refresh"]')).not.toBeNull()
    expect(actions?.querySelector('[data-testid="proto-lib-template-import"]')).not.toBeNull()
    expect(actions?.querySelector('[data-testid="proto-tpl-new-template"]')).not.toBeNull()

    // 二级胶囊与「新建模板」都从面板里搬走，面板内不再有自己的一行。
    expect(container.querySelectorAll('.page-actions')).toHaveLength(1)
    expect(container.querySelector('.proto-tpl-group-row')).toBeNull()
    expect(container.querySelector('[data-testid="proto-tpl-panel"] .proto-tpl-group-tabs')).toBeNull()
  })

  it('顶栏「新建模板」直接打开行业模板编辑器，单页模板下隐藏', async () => {
    installHost({ canManage: true })
    await act(async () => {
      root.render(<PrototypeLibraryPage t={zh} initialSection="templates" />)
    })
    await flush()

    await press(container.querySelector('[data-testid="proto-tpl-new-template"]'))
    expect(document.body.querySelector('[data-testid="template-editor-modal"]')).not.toBeNull()

    await press(container.querySelector('[data-testid="proto-tpl-group-patterns"]'))
    expect(container.querySelector('[data-testid="proto-pattern-pane"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="proto-tpl-new-template"]')).toBeNull()
  })

  it('手机画框固定 390×700 并按容器宽度等比缩放', async () => {
    await act(async () => {
      root.render(<PrototypeLibraryPage t={zh} initialSection="templates" />)
    })
    await flush()

    const initial = frameStyle('proto-tpl-preview-iframe')
    expect(initial.width).toBe('390px')
    expect(initial.height).toBe('700px')
    expect(initial.transform).toContain('scale(1)')

    await resizeFrame('proto-tpl-preview-iframe', 195)
    expect(frameStyle('proto-tpl-preview-iframe').transform).toContain('scale(0.5)')
    const frame = container.querySelector<HTMLElement>('[data-testid="proto-tpl-preview-iframe-frame"]')
    expect(frame?.dataset['scale']).toBe('0.5000')
    expect(frame?.querySelector<HTMLElement>('.proto-frame-canvas')?.style.width).toBe('195px')
    expect(frame?.querySelector<HTMLElement>('.proto-frame-canvas')?.style.height).toBe('350px')

    await resizeFrame('proto-tpl-preview-iframe', 780)
    expect(frameStyle('proto-tpl-preview-iframe').transform).toContain('scale(1)')
  })

  it('桌面画框固定 1280×800，窄栏不低于 0.5', async () => {
    await act(async () => {
      root.render(<PrototypeLibraryPage t={zh} initialSection="templates" />)
    })
    await flush()

    await press(container.querySelector('[data-testid="proto-tpl-card-booking-dual"]'))
    await press(container.querySelector('[data-testid="proto-tpl-page-4"]'))

    const initial = frameStyle('proto-tpl-preview-iframe')
    expect(initial.width).toBe('1280px')
    expect(initial.height).toBe('800px')

    await resizeFrame('proto-tpl-preview-iframe', 640)
    expect(frameStyle('proto-tpl-preview-iframe').transform).toContain('scale(0.5)')

    await resizeFrame('proto-tpl-preview-iframe', 256)
    expect(frameStyle('proto-tpl-preview-iframe').transform).toContain('scale(0.5)')

    await resizeFrame('proto-tpl-preview-iframe', 1280)
    expect(frameStyle('proto-tpl-preview-iframe').transform).toContain('scale(1)')
  })

  it('放大预览弹窗保持 1:1，不跟随容器缩放', async () => {
    await act(async () => {
      root.render(<PrototypeLibraryPage t={zh} initialSection="templates" />)
    })
    await flush()

    await press(container.querySelector('[data-testid="proto-tpl-card-booking-dual"]'))
    await press(container.querySelector('[data-testid="proto-tpl-zoom-open"]'))
    const zoom = document.body.querySelector<HTMLElement>('[data-testid="proto-tpl-zoom-iframe"]')
    expect(zoom?.style.width).toBe('390px')
    expect(zoom?.style.height).toBe('700px')
    expect(zoom?.style.transform).toContain('scale(1)')
  })

  it('打开过工作区时「在 Studio 中精调」先种模板作用域，再以 __template__ 打开 Studio', async () => {
    const openStudio = vi.fn(async (request: StudioOpenRequest) => { void request })
    const call = installHost({ canManage: true, openStudio })
    await act(async () => {
      root.render(
        <PrototypeLibraryPage
          t={zh}
          initialSection="templates"
          project={{ path: 'E:\\demo', title: '会员商城' }}
          scopeSessionId="scope-1"
        />,
      )
    })
    await flush()

    const button = container.querySelector('[data-testid="proto-tpl-open-studio"]')
    expect(button).not.toBeNull()
    expect((button as HTMLButtonElement).disabled).toBe(false)
    await press(button)

    const seeded = call.mock.calls.find(entry => entry[0] === 'prototype' && entry[1] === 'seedTemplateStage')
    expect(seeded?.[2]).toMatchObject({ input: { sessionId: 'scope-1' } })
    expect(openStudio).toHaveBeenCalledTimes(1)
    const request = openStudio.mock.calls[0]?.[0]
    expect(request?.requirementId).toBe('__template__')
    expect(request?.sessionId).toBe('scope-1')
    expect(request?.html).toContain('preview-mobile')
    expect(request?.html).toContain('data-active-page="tpl-page-1"')
    // 零售商城模板每页一个 lcoder-tpl-page 段，页数与模板映射一致。
    const retailPages = BUILTIN_PROTOTYPE_TEMPLATES.find(template => template.id === 'retail-dual')?.pages.length ?? 0
    expect(retailPages).toBe(14)
    expect((request?.html?.match(/<section class="lcoder-tpl-page"/gu) ?? [])).toHaveLength(retailPages)
    expect(request?.html).toContain('lcoder-phone')
    expect(request?.html).toBe(request?.beforeHtml)
  })

  it('页面 customHtml 优先渲染，缺失时回退母版预览', async () => {
    const created = createUserTemplate({
      name: '精调零售模板',
      category: 'retail',
      portal: 'mobile',
      libraryId: 'soft-card',
      summary: '已精调首页的自建模板',
      pages: [
        {
          name: '精调首页',
          pattern: 'mobile.home',
          portal: 'single',
          customHtml: '<div class="refined-page">精调后的页面</div>',
        },
        { name: '商品分类', pattern: 'mobile.card-grid', portal: 'single' },
      ],
      designGuide: '保留精调后的首页卡片层级。',
    })
    await act(async () => {
      root.render(<PrototypeLibraryPage t={zh} initialSection="templates" />)
    })
    await flush()

    await press(container.querySelector(`[data-testid="proto-tpl-card-${created.created.id}"]`))
    const custom = container.querySelector('[data-testid="proto-tpl-preview-iframe"]')?.getAttribute('srcdoc') ?? ''
    expect(custom).toContain('class="refined-page"')
    expect(custom).toContain('精调后的页面')

    await press(container.querySelector('[data-testid="proto-tpl-page-1"]'))
    const fallback = container.querySelector('[data-testid="proto-tpl-preview-iframe"]')?.getAttribute('srcdoc') ?? ''
    expect(fallback).toContain('class="preview-mobile"')
  })

  it('没有打开工作区时按钮仍可点，只给引导提示', async () => {
    installHost({ canManage: true })
    await act(async () => {
      root.render(<PrototypeLibraryPage t={zh} initialSection="templates" />)
    })
    await flush()

    const button = container.querySelector('[data-testid="proto-tpl-open-studio"]')
    expect(button).not.toBeNull()
    expect((button as HTMLButtonElement).disabled).toBe(false)
    await press(button)
    expect(container.querySelector('[data-testid="proto-tpl-notice"]')?.textContent)
      .toContain('请先打开任意项目工作区')
  })

  it('行业模板卡片零按钮，管理员的编辑与下架搬进详情栏底部', async () => {
    installHost({
      canManage: true,
      items: [{
        id: 'res_tpl',
        slug: 'cloud-retail',
        kind: 'prototype-template',
        scope: 'official',
        status: 'published',
        name: '云端零售模板',
        category: 'retail',
        summary: '云端模板',
        portal: 'dual',
        manifest: { libraryId: 'soft-card', pages: [], designGuide: '规范' },
        revision: 1,
        installedRevision: 1,
        updatedAt: '2026-12-01T00:00:00.000Z',
      }],
    })
    await act(async () => {
      root.render(<PrototypeLibraryPage t={zh} initialSection="templates" />)
    })
    await flush()

    const card = container.querySelector('[data-testid="proto-tpl-card"][data-template-id="cloud-retail"]')
    expect(card).not.toBeNull()
    expect(card?.querySelectorAll('button[data-testid^="cloud-resource-"]')).toHaveLength(0)
    expect(card?.querySelector('[data-testid="proto-tpl-draft-cloud-retail"]')).toBeNull()
    expect(card?.querySelector('[data-testid="proto-tpl-sync-cloud-retail"]')?.textContent).toBe('已同步')

    await press(card?.querySelector('[data-testid="proto-tpl-card-cloud-retail"]') ?? null)
    expect(container.querySelector('[data-testid="proto-tpl-detail-sync"]')?.getAttribute('data-state'))
      .toBe('up_to_date')
    const admin = container.querySelector('[data-testid="proto-tpl-detail-admin"]')
    expect(admin).not.toBeNull()
    expect(admin?.querySelector('[data-testid="proto-tpl-detail-edit"]')).not.toBeNull()
    expect(admin?.querySelector('[data-testid="proto-tpl-detail-archive"]')).not.toBeNull()
  })

  it('普通用户看不到详情栏底部动作与同步上传入口', async () => {
    installHost({
      canManage: false,
      items: [{
        id: 'res_tpl',
        slug: 'cloud-retail',
        kind: 'prototype-template',
        scope: 'official',
        status: 'published',
        name: '云端零售模板',
        category: 'retail',
        summary: '云端模板',
        portal: 'dual',
        manifest: { libraryId: 'soft-card', pages: [], designGuide: '规范' },
        revision: 2,
        installedRevision: 1,
        updatedAt: '2026-12-01T00:00:00.000Z',
      }],
    })
    await act(async () => {
      root.render(<PrototypeLibraryPage t={zh} initialSection="templates" />)
    })
    await flush()

    await press(container.querySelector('[data-testid="proto-tpl-card-cloud-retail"]'))
    expect(container.querySelector('[data-testid="proto-tpl-detail-admin"]')).toBeNull()
    const banner = container.querySelector('[data-testid="proto-tpl-detail-sync"]')
    expect(banner?.getAttribute('data-state')).toBe('upgradable')
    expect(banner?.textContent).toContain('当前使用 v1，云端已更新至 v2')
    expect(banner?.querySelector('[data-testid="proto-tpl-detail-sync-upload"]')).toBeNull()
  })
})
