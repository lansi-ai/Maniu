// @vitest-environment jsdom
/**
 * 素材库「行业与我的模板」：一级切换、分类筛选、搜索、顶栏合并、等比画框与 Studio 入口。
 */
import { act } from 'react'
import { readFileSync } from 'node:fs'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { translate, type Translate } from '../src/locale.ts'
import { PrototypeLibraryPage } from '../src/pages/prototype-library.tsx'
import type { StudioOpenRequest } from '../src/prototype-studio/bridge.ts'
import { BUILTIN_PROTOTYPE_TEMPLATES, createUserTemplate } from '../src/prototype/templates.ts'
import { CLOUD_OVERRIDES_STORAGE_KEY, readCloudOverrides } from '../src/cloud/resources.ts'
import { chatSessionStorageKey } from '../src/prototype-studio/studio-app.tsx'
import { TEMPLATE_SCOPE_ID } from '../src/prototype/remote.ts'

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

function isRecordLike(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 安装宿主窄面：维护模式决定 Studio 入口是否出现，云端调用只为资源库初始化。
 * @param options - 管理员状态、目录条目与 Studio 开窗替身。
 */
function installHost(options: {
  readonly canManage?: boolean
  readonly items?: readonly Record<string, unknown>[]
  readonly openStudio?: ((request: StudioOpenRequest) => Promise<void>) | undefined
  readonly controlDock?: ((action: 'restore' | 'close') => Promise<void>) | undefined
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
  Object.defineProperty(window, 'maniu', {
    configurable: true,
    value: {
      call,
      pickDirectory: async () => null,
      ...(options.openStudio === undefined ? {} : { openPrototypeStudio: options.openStudio }),
      ...(options.controlDock === undefined ? {} : { controlPrototypeStudioDock: options.controlDock }),
    },
  })
  return call
}

async function flush(): Promise<void> {
  for (let index = 0; index < 5; index += 1) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  }
}

async function press(node: Element | null | undefined): Promise<void> {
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
 * 截获画布 iframe 的 `postMessage`，用于断言零闪烁切页与尺寸热更新。
 * @param testId - iframe 的测试标识。
 * @returns 替身函数。
 */
function stubFramePost(testId: string): ReturnType<typeof vi.fn> {
  const frame = container.querySelector<HTMLIFrameElement>(`[data-testid="${testId}"]`)
  expect(frame).not.toBeNull()
  const postMessage = vi.fn()
  const target = frame?.contentWindow
  if (target !== null && target !== undefined) {
    Object.defineProperty(target, 'postMessage', { configurable: true, value: postMessage })
  }
  return postMessage
}

/**
 * 模拟画布内导航切页：画布向父窗回传 `lcoder-template-page-changed`。
 * @param pageId - 目标页 id。
 */
async function postFramePageChanged(pageId: string): Promise<void> {
  await act(async () => {
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'lcoder-template-page-changed', pageId } }))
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
  Reflect.deleteProperty(window, 'maniu')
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
    expect(firstCard?.querySelectorAll('.proto-tpl-badge')).toHaveLength(1)
    expect(firstCard?.querySelector('.proto-tpl-card-title')?.textContent).toContain('零售商城')
    expect(firstCard?.querySelector('.proto-tpl-card-summary')?.textContent).not.toBe('')
    expect(firstCard?.querySelector('.proto-tpl-card-count')?.textContent).toContain('14 页')
    expect(firstCard?.querySelector('.proto-tpl-card-portal')?.textContent).toContain('双端')

    await press(container.querySelector('[data-testid="proto-tpl-filter-trigger"]'))
    await press(document.body.querySelector('[data-testid="proto-tpl-cat-retail"]'))
    const retailCards = container.querySelectorAll('[data-testid="proto-tpl-card"]')
    expect(retailCards).toHaveLength(1)
    expect(retailCards[0]?.getAttribute('data-template-id')).toBe('retail-dual')

    await press(document.body.querySelector('[data-testid="proto-tpl-portal-desktop"]'))
    expect(container.querySelector('[data-testid="proto-tpl-empty"]')).not.toBeNull()

    await press(document.body.querySelector('[data-testid="proto-tpl-portal-all"]'))
    await press(document.body.querySelector('[data-testid="proto-tpl-cat-all"]'))
    await press(container.querySelector('[data-testid="proto-tpl-filter-trigger"]'))
    await type(container.querySelector<HTMLInputElement>('[data-testid="proto-tpl-search"]'), 'CRM')
    const searched = container.querySelectorAll('[data-testid="proto-tpl-card"]')
    expect(searched).toHaveLength(1)
    expect(searched[0]?.getAttribute('data-template-id')).toBe('crm-desktop')
    expect(container.querySelector('[data-testid="proto-tpl-use-crm-desktop"]')).toBeNull()
    expect(container.querySelector('[data-testid="proto-tpl-use-current"]')).toBeNull()

    const detail = container.querySelector('[data-testid="proto-tpl-detail"]')
    await press(container.querySelector('[data-testid="proto-tpl-rail-tab-pages"]'))
    expect(container.querySelector('[data-testid="proto-tpl-detail-guide"]')?.querySelectorAll('li').length)
      .toBeGreaterThan(2)
    expect(detail?.textContent).toContain('页面')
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
    // 单页模板没有 Studio 入口，但机型图标与行业模板共用同一份控件。
    expect(container.querySelector('[data-testid="proto-tpl-open-studio"]')).toBeNull()
    expect(container.querySelector('[data-testid="proto-pattern-phone-size"]')).not.toBeNull()

    const initial = container.querySelector('[data-testid="proto-pattern-iframe"]')?.getAttribute('srcdoc') ?? ''
    // 单页模板预览默认跟随程序主题；测试环境未存偏好，回落到默认真暗。
    expect(initial).toContain('data-theme="dark"')
    await press(container.querySelector('[data-testid="proto-pattern-skin-modern-glass"]'))
    const skinChanged = container.querySelector('[data-testid="proto-pattern-iframe"]')?.getAttribute('srcdoc') ?? ''
    expect(skinChanged).not.toBe(initial)
    await press(container.querySelector('[data-testid="proto-pattern-theme-light"]'))
    const light = container.querySelector('[data-testid="proto-pattern-iframe"]')?.getAttribute('srcdoc') ?? ''
    expect(light).toContain('data-theme="light"')
    expect(light).not.toBe(skinChanged)
    await press(container.querySelector('[data-testid="proto-pattern-theme-dark"]'))
    expect(container.querySelector('[data-testid="proto-pattern-iframe"]')?.getAttribute('srcdoc')).toBe(skinChanged)

    await press(container.querySelector('[data-testid="proto-pattern-device-desktop"]'))
    expect(container.querySelectorAll('[data-testid^="proto-pattern-item-desktop."]')).toHaveLength(4)
    expect(container.querySelector('.proto-frame-desktop')).not.toBeNull()
    expect(container.querySelector('[data-testid="proto-pattern-phone-size"]')).toBeNull()
    // 单页模板画框与行业模板共用同一套固定像素画框。
    expect(container.querySelector<HTMLElement>('[data-testid="proto-pattern-iframe"]')?.style.width).toBe('1280px')
  })

  it('进入单页模板时初始预览主题跟随程序主题，亮暗按钮仍可覆写', async () => {
    localStorage.setItem('lcoder.skin', 'light')
    await act(async () => {
      root.render(<PrototypeLibraryPage t={zh} initialSection="templates" />)
    })
    await flush()
    await press(container.querySelector('[data-testid="proto-tpl-group-patterns"]'))

    const frame = (): Element | null => container.querySelector('[data-testid="proto-pattern-iframe"]')
    expect(frame()?.getAttribute('data-theme')).toBe('light')
    expect(frame()?.getAttribute('srcdoc') ?? '').toContain('data-theme="light"')

    await press(container.querySelector('[data-testid="proto-pattern-theme-dark"]'))
    expect(frame()?.getAttribute('data-theme')).toBe('dark')
    expect(frame()?.getAttribute('srcdoc') ?? '').toContain('data-theme="dark"')

    await press(container.querySelector('[data-testid="proto-pattern-theme-light"]'))
    expect(frame()?.getAttribute('data-theme')).toBe('light')
  })

  it('画布内切页即时反映到画布与右栏，不再重载 srcDoc', async () => {
    localStorage.setItem('lcoder.skin', 'light')
    await act(async () => {
      root.render(<PrototypeLibraryPage t={zh} initialSection="templates" />)
    })
    await flush()

    await press(container.querySelector('[data-testid="proto-tpl-card-booking-dual"]'))
    const iframe = container.querySelector('[data-testid="proto-tpl-preview-iframe"]')
    expect(iframe?.getAttribute('sandbox')).toBe('allow-scripts')
    const first = iframe?.getAttribute('srcdoc') ?? ''
    expect(first).toContain('data-theme="light"')
    // 多页文档一次排版全部页面，切页只改激活页。
    expect(first).toContain('tpl-page-5')
    expect(container.querySelector('.proto-tpl-skin-dot')).toBeNull()
    expect(container.querySelector('.proto-tpl-skin-dots')).toBeNull()
    expect(container.querySelector('[data-testid="proto-tpl-active-device"]')?.textContent).toContain('手机')

    await postFramePageChanged('tpl-page-5')
    expect(container.querySelector('[data-testid="proto-tpl-active-device"]')?.textContent).toContain('桌面')
    expect(container.querySelector('[data-testid="proto-tpl-canvas-bar"]')?.textContent).toContain('5/5')
    const second = container.querySelector('[data-testid="proto-tpl-preview-iframe"]')?.getAttribute('srcdoc') ?? ''
    expect(second).toBe(first)

    await press(container.querySelector('[data-testid="proto-tpl-preview-theme"]'))
    expect(container.querySelector('[data-testid="proto-tpl-preview-iframe"]')?.getAttribute('data-theme')).toBe('dark')
  })

  it('程序暗夜下面板默认暗黑；切页面主题只亮页面，画布外壳仍保持暗夜', async () => {
    localStorage.setItem('lcoder.skin', 'dark')
    await act(async () => {
      root.render(<PrototypeLibraryPage t={zh} initialSection="templates" />)
    })
    await flush()

    const iframe = container.querySelector('[data-testid="proto-tpl-preview-iframe"]')
    const initial = iframe?.getAttribute('srcdoc') ?? ''
    const initialDoc = new DOMParser().parseFromString(initial, 'text/html')
    expect(iframe?.getAttribute('data-theme')).toBe('dark')
    expect(initialDoc.documentElement.getAttribute('data-theme')).toBe('dark')
    expect(initialDoc.body.getAttribute('data-stage-theme')).toBe('dark')

    await press(container.querySelector('[data-testid="proto-tpl-preview-theme"]'))
    const toggled = container.querySelector('[data-testid="proto-tpl-preview-iframe"]')
    const toggledSrc = toggled?.getAttribute('srcdoc') ?? ''
    const toggledDoc = new DOMParser().parseFromString(toggledSrc, 'text/html')
    // 页面主题覆写为亮色，画布外壳仍跟随程序暗夜，不会爆白。
    expect(toggled?.getAttribute('data-theme')).toBe('light')
    expect(toggledDoc.documentElement.getAttribute('data-theme')).toBe('light')
    expect(toggledDoc.body.getAttribute('data-stage-theme')).toBe('dark')
    expect(toggledSrc).toContain('body[data-stage-theme="dark"] .lcoder-inf-stage')
  })

  it('右栏「页面」Tab 与画布双向联动：切页走 postMessage，回传后高亮跟随', async () => {
    await act(async () => {
      root.render(<PrototypeLibraryPage t={zh} initialSection="templates" />)
    })
    await flush()

    await press(container.querySelector('[data-testid="proto-tpl-card-booking-dual"]'))
    // 悬浮标识点击把右栏切到页面 Tab。
    await press(container.querySelector('[data-testid="proto-tpl-canvas-bar"]'))
    expect(container.querySelector('[data-testid="proto-tpl-rail-tab-pages"]')?.getAttribute('aria-selected')).toBe('true')
    expect(container.querySelector('[data-testid="proto-tpl-page-0"]')).not.toBeNull()

    const postMessage = stubFramePost('proto-tpl-preview-iframe')
    await press(container.querySelector('[data-testid="proto-tpl-page-4"]'))
    expect(container.querySelector('[data-testid="proto-tpl-page-4"]')?.getAttribute('aria-pressed')).toBe('true')
    expect(postMessage).toHaveBeenCalledWith({ type: 'lcoder-switch-page', pageId: 'tpl-page-5' }, '*')
    expect(container.querySelector('[data-testid="proto-tpl-canvas-bar"]')?.textContent).toContain('5/5')

    // 画布内点导航：回传 pageId 后右侧页面列表同步高亮，不重载画布。
    const srcDoc = container.querySelector('[data-testid="proto-tpl-preview-iframe"]')?.getAttribute('srcdoc') ?? ''
    await postFramePageChanged('tpl-page-2')
    expect(container.querySelector('[data-testid="proto-tpl-page-1"]')?.getAttribute('aria-pressed')).toBe('true')
    expect(container.querySelector('[data-testid="proto-tpl-preview-iframe"]')?.getAttribute('srcdoc')).toBe(srcDoc)
  })

  it('右侧窄栏由拖拽变量控制宽度，左画布在前、控制台在后且带手柄', async () => {
    await act(async () => {
      root.render(<PrototypeLibraryPage t={zh} initialSection="templates" />)
    })
    await flush()

    const workspace = container.querySelector('.proto-tpl-workspace')
    expect(workspace).not.toBeNull()
    expect(workspace?.children[0]?.className).toContain('proto-tpl-stage')
    expect(workspace?.children[1]?.getAttribute('data-testid')).toBe('proto-tpl-detail')
    expect(container.querySelector('[data-testid="proto-tpl-rail-resizer"]')).not.toBeNull()
    expect(container.querySelector('.proto-tpl-stage [data-testid="proto-tpl-phone-size"]')).not.toBeNull()
    expect(container.querySelector('.proto-tpl-preview-actions [data-testid="proto-tpl-phone-size"]')).toBeNull()

    const css = readFileSync('packages/maniu/client/src/pages/workbench.css', 'utf8')
    expect(css).toContain('grid-template-columns: minmax(0, 1fr) var(--proto-tpl-rail-w, 272px);')
    expect(css).toContain('.proto-tpl-workspace.rail-collapsed { grid-template-columns: minmax(0, 1fr); }')
    expect(css).not.toContain('.proto-tpl-body { grid-template-columns: 1fr; }')
    expect(css).toContain('width: 14px;')
    expect(css).toContain('left: -14px;')
    expect(css).toContain('left: 6px;')
  })

  it('画布胶囊里的手机尺寸点开弹层后预设与滑块即时热更新，不重载画布', async () => {
    await act(async () => {
      root.render(<PrototypeLibraryPage t={zh} initialSection="templates" />)
    })
    await flush()

    expect(container.querySelector('[data-testid="proto-tpl-phone-size-readout"]')).toBeNull()
    const trigger = container.querySelector('[data-testid="proto-tpl-phone-size"]')
    expect(trigger?.closest('.proto-tpl-canvas-bar')).not.toBeNull()
    expect(trigger?.getAttribute('aria-label')).toBe('机型尺寸')
    const srcBefore = container.querySelector('[data-testid="proto-tpl-preview-iframe"]')?.getAttribute('srcdoc') ?? ''
    expect(srcBefore).toContain('data-canvas-layout="canvas"')
    const postMessage = stubFramePost('proto-tpl-preview-iframe')

    await press(trigger)
    expect(document.body.querySelector('[data-testid="proto-tpl-phone-size-readout"]')?.textContent).toBe('390×844')
    await press(document.body.querySelector('[data-testid="proto-tpl-phone-preset-430x932"]'))
    expect(document.body.querySelector('[data-testid="proto-tpl-phone-size-readout"]')?.textContent).toBe('430×932')
    expect(postMessage).toHaveBeenCalledWith({ type: 'lcoder-set-mobile-size', width: 430, height: 932 }, '*')
    // 热更新只发消息：srcDoc 不变，画布不重载、缩放与选中页都保留。
    expect(container.querySelector('[data-testid="proto-tpl-preview-iframe"]')?.getAttribute('srcdoc')).toBe(srcBefore)

    const slider = document.body.querySelector<HTMLInputElement>('[data-testid="proto-tpl-phone-width"]')
    expect(slider?.min).toBe('320')
    expect(slider?.max).toBe('480')
    expect(slider?.step).toBe('2')
    await act(async () => {
      // oxlint-disable-next-line typescript/unbound-method -- 原生 value setter 必须通过 call 绑定当前输入元素。
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
      setter?.call(slider, '360')
      slider?.dispatchEvent(new Event('input', { bubbles: true }))
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    await flush()
    expect(document.body.querySelector('[data-testid="proto-tpl-phone-size-readout"]')?.textContent).toBe('360×932')
    expect(postMessage).toHaveBeenCalledWith({ type: 'lcoder-set-mobile-size', width: 360, height: 932 }, '*')
    expect(container.querySelector('[data-testid="proto-tpl-preview-iframe"]')?.getAttribute('srcdoc')).toBe(srcBefore)
  })

  it('胶囊里的 390×844 可展开尺寸浮层，右栏不再放尺寸键，桌面页保留纯文本', async () => {
    await act(async () => {
      root.render(<PrototypeLibraryPage t={zh} initialSection="templates" />)
    })
    await flush()
    await press(container.querySelector('[data-testid="proto-tpl-card-booking-dual"]'))

    const stage = container.querySelector('[data-testid="proto-tpl-stage"]')
    const bar = stage?.querySelector('.proto-tpl-canvas-bar')
    expect(bar?.textContent).toContain('390×844')
    expect(stage?.querySelector('[data-testid="proto-tpl-phone-size"]')?.getAttribute('data-tip')).toBe('机型尺寸')
    expect(container.querySelector('[data-testid="proto-tpl-detail"] [data-testid="proto-tpl-phone-size"]')).toBeNull()
    expect(container.querySelector('[data-testid="proto-tpl-detail"] .proto-tpl-preview-actions [data-testid="proto-tpl-preview-theme"]')).not.toBeNull()

    const postMessage = stubFramePost('proto-tpl-preview-iframe')
    await press(stage?.querySelector('[data-testid="proto-tpl-phone-size"]'))
    expect(document.body.querySelector('[data-testid="proto-tpl-phone-size-readout"]')?.textContent).toBe('390×844')
    await press(document.body.querySelector('[data-testid="proto-tpl-phone-preset-430x932"]'))
    expect(postMessage).toHaveBeenCalledWith({ type: 'lcoder-set-mobile-size', width: 430, height: 932 }, '*')

    await postFramePageChanged('tpl-page-5')
    expect(container.querySelector('.proto-tpl-canvas-resolution')?.textContent).toContain('1280×800')
    expect(container.querySelector('[data-testid="proto-tpl-phone-size"]')).toBeNull()
  })

  it('漏斗筛选后列表过滤、已选条件胶囊出现，点胶囊清除', async () => {
    await act(async () => {
      root.render(<PrototypeLibraryPage t={zh} initialSection="templates" />)
    })
    await flush()

    // 常驻筛选胶囊已删除，搜索框右侧只留漏斗图标。
    expect(container.querySelector('[data-testid="proto-tpl-portal-all"]')).toBeNull()
    expect(container.querySelector('[data-testid="proto-tpl-cat-retail"]')).toBeNull()
    const trigger = container.querySelector('[data-testid="proto-tpl-filter-trigger"]')
    expect(trigger?.getAttribute('aria-label')).toBe('筛选模板')
    expect(trigger?.getAttribute('data-filtered')).toBe('false')

    await press(trigger)
    await press(document.body.querySelector('[data-testid="proto-tpl-portal-mobile"]'))
    let cards = container.querySelectorAll('[data-testid="proto-tpl-card"]')
    expect(cards).toHaveLength(1)
    expect(cards[0]?.getAttribute('data-template-id')).toBe('community-mobile')
    expect(container.querySelector('[data-testid="proto-tpl-filter-chip-portal"]')?.textContent).toContain('纯手机')
    expect(trigger?.getAttribute('data-filtered')).toBe('true')

    await press(document.body.querySelector('[data-testid="proto-tpl-cat-community"]'))
    cards = container.querySelectorAll('[data-testid="proto-tpl-card"]')
    expect(cards).toHaveLength(1)
    expect(cards[0]?.getAttribute('data-template-id')).toBe('community-mobile')
    expect(container.querySelector('[data-testid="proto-tpl-filter-chip-category"]')?.textContent).toContain('内容社区')

    await press(container.querySelector('[data-testid="proto-tpl-filter-chip-portal"]'))
    expect(container.querySelector('[data-testid="proto-tpl-filter-chip-portal"]')).toBeNull()
    cards = container.querySelectorAll('[data-testid="proto-tpl-card"]')
    expect(cards).toHaveLength(1)
    expect(cards[0]?.getAttribute('data-template-id')).toBe('community-mobile')

    await press(container.querySelector('[data-testid="proto-tpl-filter-chip-category"]'))
    expect(container.querySelector('[data-testid="proto-tpl-filter-chips"]')).toBeNull()
    expect(container.querySelectorAll('[data-testid="proto-tpl-card"]')).toHaveLength(6)
    expect(trigger?.getAttribute('data-filtered')).toBe('false')
  })

  it('选中胶囊用高对比配色变量，暗色下文字与背景不同', () => {
    const css = readFileSync('packages/maniu/client/src/pages/workbench.css', 'utf8')
    const tokens = readFileSync('packages/maniu/client/src/index.css', 'utf8')
    for (const selector of ['.proto-tpl-pill.active', '.proto-phone-size-preset.active']) {
      const rule = new RegExp(`${selector.replaceAll('.', '\\.')}\\s*\\{[^}]*\\}`, 'u').exec(css)?.[0] ?? ''
      expect(rule).toContain('background: var(--primary-pill-bg);')
      expect(rule).toContain('color: var(--primary-pill-fg);')
      expect(rule).not.toContain('var(--surface)')
    }
    const dark = /\.dark,[\s\S]*?--primary-pill-bg:\s*(#[0-9a-f]{6});[\s\S]*?--primary-pill-fg:\s*(#[0-9a-f]{6});/iu.exec(tokens)
    expect(dark?.[1]?.toLowerCase()).not.toBe(dark?.[2]?.toLowerCase())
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
    // 放大预览固定单页布局，不切到画布总览。
    expect(first).toContain('data-canvas-layout="single"')

    await press(document.body.querySelector('[data-testid="proto-tpl-zoom-page-4"]'))
    const second = zoomSrc()
    expect(second).not.toBe(first)

    await press(document.body.querySelector('[data-testid="proto-tpl-material-trigger"]'))
    await press(document.body.querySelector('[data-testid="proto-tpl-material-minimal-linear"]'))
    expect(zoomSrc()).not.toBe(second)
  })

  it('放大预览单页无内层手机壳，且弹窗内切页/亮暗/素材不回写主画布', async () => {
    await act(async () => {
      root.render(<PrototypeLibraryPage t={zh} initialSection="templates" />)
    })
    await flush()

    await press(container.querySelector('[data-testid="proto-tpl-card-booking-dual"]'))
    // 主画布先切到第 3 页并翻一次亮暗，作为打开弹窗前的快照。
    await press(container.querySelector('[data-testid="proto-tpl-rail-tab-pages"]'))
    await press(container.querySelector('[data-testid="proto-tpl-page-2"]'))
    const mainFrame = (): Element | null =>
      container.querySelector('[data-testid="proto-tpl-preview-iframe"]')
    const initialTheme = mainFrame()?.getAttribute('data-theme') ?? ''
    await press(container.querySelector('[data-testid="proto-tpl-preview-theme"]'))
    const mainTheme = mainFrame()?.getAttribute('data-theme') ?? ''
    expect(mainTheme).not.toBe(initialTheme)
    const beforeTitle = mainFrame()?.getAttribute('title') ?? ''
    const beforeSrc = mainFrame()?.getAttribute('srcdoc') ?? ''
    expect(container.querySelector('[data-testid="proto-tpl-page-2"]')?.getAttribute('aria-pressed')).toBe('true')

    await press(container.querySelector('[data-testid="proto-tpl-zoom-open"]'))
    const zoomFrame = (): Element | null =>
      document.body.querySelector('[data-testid="proto-tpl-zoom-iframe"]')
    const zoomSrc = (): string => zoomFrame()?.getAttribute('srcdoc') ?? ''
    const firstZoom = zoomSrc()
    expect(firstZoom).not.toBe('')
    // 去掉内层设备壳：文档自带 framed=false，外层 ScaledPatternFrame 是唯一手机框。
    expect(firstZoom).toContain('data-framed="false"')
    expect(firstZoom).toContain('data-canvas-layout="single"')
    // 弹窗从主画布当前页与亮暗起步。
    expect(zoomFrame()?.getAttribute('data-theme')).toBe(mainTheme)
    expect(document.body.querySelector('[data-testid="proto-tpl-zoom-page-2"]')?.getAttribute('aria-pressed')).toBe('true')

    // 弹窗内换页、切亮暗、换素材：只改自己那份快照。
    await press(document.body.querySelector('[data-testid="proto-tpl-zoom-page-0"]'))
    expect(zoomSrc()).not.toBe(firstZoom)
    await press(document.body.querySelector('[data-testid="proto-tpl-zoom-theme"]'))
    const zoomDoc = new DOMParser().parseFromString(zoomSrc(), 'text/html')
    expect(zoomDoc.documentElement.getAttribute('data-theme')).toBe(mainTheme === 'light' ? 'dark' : 'light')
    const afterThemeZoom = zoomSrc()
    await press(document.body.querySelector('[data-testid="proto-tpl-material-trigger"]'))
    await press(document.body.querySelector('[data-testid="proto-tpl-material-minimal-linear"]'))
    expect(zoomSrc()).not.toBe(afterThemeZoom)

    await press(document.body.querySelector('[data-testid="proto-tpl-zoom-close"]'))
    expect(document.body.querySelector('[data-testid="proto-tpl-zoom-modal"]')).toBeNull()
    // 关闭后主画布页面、亮暗与素材风格仍是打开前的原值。
    expect(mainFrame()?.getAttribute('title')).toBe(beforeTitle)
    expect(mainFrame()?.getAttribute('data-theme')).toBe(mainTheme)
    expect(mainFrame()?.getAttribute('srcdoc')).toBe(beforeSrc)
    expect(container.querySelector('[data-testid="proto-tpl-page-2"]')?.getAttribute('aria-pressed')).toBe('true')
    expect(container.querySelector('[data-testid="proto-tpl-canvas-bar"]')?.textContent).toContain('3/')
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

  it('画布 iframe 满幅：默认 390×844 手机尺寸写进画布文档，不再按容器缩放', async () => {
    await act(async () => {
      root.render(<PrototypeLibraryPage t={zh} initialSection="templates" />)
    })
    await flush()

    const iframe = container.querySelector<HTMLElement>('[data-testid="proto-tpl-preview-iframe"]')
    expect(iframe).not.toBeNull()
    expect(iframe?.style.width).toBe('')
    expect(iframe?.style.height).toBe('')
    const srcdoc = iframe?.getAttribute('srcdoc') ?? ''
    expect(srcdoc).toContain('data-canvas-layout="canvas"')
    expect(srcdoc).toContain('data-mobile-width="390"')
    expect(srcdoc).toContain('data-mobile-height="844"')
    expect(srcdoc).toContain('lcoder-inf-stage')
    expect(srcdoc).toContain('lcoder-inf-world')
    // 两种布局的正文抽取口径一致：14 页都在 HTML 里，切页不重建文档。
    expect((srcdoc.match(/<section class="lcoder-tpl-page"/gu) ?? [])).toHaveLength(14)
  })

  it('画布同时渲染手机与桌面画板，桌面按 1280×800 等比缩放', async () => {
    await act(async () => {
      root.render(<PrototypeLibraryPage t={zh} initialSection="templates" />)
    })
    await flush()

    await press(container.querySelector('[data-testid="proto-tpl-card-booking-dual"]'))
    const srcdoc = container.querySelector('[data-testid="proto-tpl-preview-iframe"]')?.getAttribute('srcdoc') ?? ''
    expect(srcdoc).toContain('data-tpl-portal="mobile"')
    expect(srcdoc).toContain('data-tpl-portal="desktop"')
    // 桌面画板保留设计像素，画布内用 transform 等比缩到 0.5。
    expect(srcdoc).toContain('data-frame-width="1280"')
    expect(srcdoc).toContain('data-frame-height="800"')
    expect(srcdoc).toContain('transform:scale(0.5)')
    expect(srcdoc).toContain('data-lcoder-overlay-node')
    // 连线层已整体移除：画布不再输出 SVG 连线或锚点脚本。
    expect(srcdoc).not.toContain('lcoder-inf-edges')
    expect(srcdoc).not.toContain('lcoder-inf-edge')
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
    expect(zoom?.style.height).toBe('844px')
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

    await press(container.querySelector('[data-testid="proto-tpl-rail-tab-pages"]'))
    await press(container.querySelector('[data-testid="proto-tpl-page-1"]'))
    expect(container.querySelector('[data-testid="proto-tpl-canvas-bar"]')?.textContent).toContain('2/2')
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

  it('云端模板常态：副标题带版本号，无重复编辑、无常驻已是最新条与禁用上传', async () => {
    const call = installHost({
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
        revision: 2,
        installedRevision: 2,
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
    expect(card?.querySelector('[data-testid="proto-tpl-sync-cloud-retail"]')).toBeNull()

    await press(card?.querySelector('[data-testid="proto-tpl-card-cloud-retail"]') ?? null)
    // 版本号融进副标题，常态不再渲染同步条与灰掉的上传按钮。
    expect(container.querySelector('[data-testid="proto-tpl-active-device"]')?.textContent).toContain('v2')
    expect(container.querySelector('[data-testid="proto-tpl-detail-sync"]')).toBeNull()
    expect(container.querySelector('[data-testid="proto-tpl-change-card"]')).toBeNull()
    expect(container.querySelector('[data-testid="proto-tpl-detail-upload"]')).toBeNull()
    // 重复编辑与常驻下架胶囊已移除，主动作行只留两个入口。
    expect(container.querySelector('[data-testid="proto-tpl-detail-admin"]')).toBeNull()
    const actions = container.querySelector('[data-testid="proto-tpl-detail-actions"]')
    expect(actions?.querySelectorAll('button')).toHaveLength(2)
    expect(actions?.querySelector('[data-testid="proto-tpl-open-studio"]')).not.toBeNull()
    expect(actions?.querySelector('[data-testid="proto-tpl-zoom-open"]')).not.toBeNull()

    // ⋯ 菜单里仍可低频下架官方模板。
    await press(container.querySelector('[data-testid="proto-tpl-more-btn"]'))
    expect(container.querySelector('[data-testid="proto-tpl-more-menu"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="proto-tpl-more-discard"]')).toBeNull()
    await press(container.querySelector('[data-testid="proto-tpl-detail-archive"]'))
    const archived = call.mock.calls.find(entry => entry[1] === 'updateResource')
    const input = isRecordLike(archived?.[2]) && isRecordLike(archived[2].input) ? archived[2].input : undefined
    expect(input?.status).toBe('archived')
  })

  it('普通用户看不到管理菜单，云端新版用蓝色变更卡提示拉取', async () => {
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
    expect(container.querySelector('[data-testid="proto-tpl-more-btn"]')).toBeNull()
    expect(container.querySelector('[data-testid="proto-tpl-active-device"]')?.textContent).toContain('v1 → v2')
    const card = container.querySelector('[data-testid="proto-tpl-change-card"]')
    expect(card?.getAttribute('data-kind')).toBe('upgrade')
    expect(card?.textContent).toContain('云端已发布新版 v2')
    expect(card?.querySelector('[data-testid="proto-tpl-detail-upload"]')).toBeNull()
    expect(card?.querySelector('[data-testid="proto-tpl-detail-upgrade"]')).not.toBeNull()
  })

  it('普通用户的官方与自建模板统一显示「在工作室中编辑」，动作区不再有复制与编辑入口', async () => {
    const openStudio = vi.fn(async (request: StudioOpenRequest) => { void request })
    installHost({ canManage: false, openStudio })
    const created = createUserTemplate({
      name: '我的移动模板',
      category: 'retail',
      portal: 'mobile',
      libraryId: 'soft-card',
      summary: '自建模板',
      pages: [{ name: '首页', pattern: 'mobile.home', portal: 'single' }],
      designGuide: '保持卡片层级。',
    })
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

    // 默认选中的官方模板：标题栏不再重复挂魔棒，动作区只有工作室与放大预览。
    const officialActions = container.querySelector('[data-testid="proto-tpl-detail-actions"]')
    expect(officialActions?.querySelector('[data-testid="proto-tpl-open-studio"]')?.textContent)
      .toContain('在工作室中编辑')
    expect(officialActions?.querySelector('[data-testid="proto-tpl-copy-official"]')).toBeNull()
    expect(officialActions?.querySelector('[data-testid="proto-tpl-edit-mine"]')).toBeNull()
    expect(officialActions?.querySelector('[data-testid="proto-tpl-zoom-open"]')).not.toBeNull()
    expect(container.querySelectorAll('[data-testid="proto-tpl-open-studio"]')).toHaveLength(1)

    await press(officialActions?.querySelector('[data-testid="proto-tpl-open-studio"]') ?? null)
    expect(openStudio).toHaveBeenCalledTimes(1)

    // 自建模板同样统一入口，普通用户也能直接进工作室。
    await press(container.querySelector(`[data-testid="proto-tpl-card-${created.created.id}"]`))
    const mineActions = container.querySelector('[data-testid="proto-tpl-detail-actions"]')
    const mineButton = mineActions?.querySelector('[data-testid="proto-tpl-open-studio"]')
    expect(mineButton).not.toBeNull()
    expect((mineButton as HTMLButtonElement).disabled).toBe(false)
    expect(mineActions?.querySelector('[data-testid="proto-tpl-copy-official"]')).toBeNull()
    expect(mineActions?.querySelector('[data-testid="proto-tpl-edit-mine"]')).toBeNull()
    await press(mineButton ?? null)
    expect(openStudio).toHaveBeenCalledTimes(2)
  })

  /** 直接写一份本机覆盖并派发 storage 事件，模拟 Studio 在另一窗口保存。 */
  async function pushStoredOverride(id: string): Promise<void> {
    localStorage.setItem(CLOUD_OVERRIDES_STORAGE_KEY, JSON.stringify({
      version: 1,
      items: [{
        id,
        kind: 'prototype-template',
        revision: 1,
        name: '本地改过的零售模板',
        summary: '工作室本地修改',
        manifest: { libraryId: 'soft-card', pages: [], designGuide: '规范' },
        payload: {},
        updatedAt: '2026-12-02T00:00:00.000Z',
      }],
    }))
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: CLOUD_OVERRIDES_STORAGE_KEY }))
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    await flush()
  }

  it('Studio 另窗保存覆盖后详情变 dirty，可上传覆盖或放弃本地修改恢复云端', async () => {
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
    await press(container.querySelector('[data-testid="proto-tpl-card-cloud-retail"]'))

    await pushStoredOverride('res_tpl')
    const card = container.querySelector('[data-testid="proto-tpl-change-card"]')
    expect(card?.getAttribute('data-kind')).toBe('dirty')
    expect(container.querySelector('[data-testid="proto-tpl-detail-sync"]')).toBeNull()
    expect(card?.querySelector('[data-testid="proto-tpl-detail-upload"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="proto-tpl-active-device"]')?.textContent).toContain('(已改)')
    expect(container.querySelector('[data-testid="proto-tpl-detail-name"]')?.textContent)
      .toBe('本地改过的零售模板')
    // dirty 时 ⋯ 菜单同时给出放弃本地修改与下架官方模板。
    await press(container.querySelector('[data-testid="proto-tpl-more-btn"]'))
    expect(container.querySelector('[data-testid="proto-tpl-more-discard"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="proto-tpl-detail-archive"]')).not.toBeNull()
    await press(container.querySelector('[data-testid="proto-tpl-more-btn"]'))
    expect(container.querySelector('[data-testid="proto-tpl-more-menu"]')).toBeNull()
    const discard = card?.querySelector('[data-testid="proto-tpl-detail-discard-override"]')
    expect(discard).not.toBeNull()

    await press(discard ?? null)
    expect(readCloudOverrides()).toHaveLength(0)
    expect(container.querySelector('[data-testid="proto-tpl-change-card"]')).toBeNull()
    expect(container.querySelector('[data-testid="proto-tpl-active-device"]')?.textContent).toContain('v1')
    expect(container.querySelector('[data-testid="proto-tpl-detail-name"]')?.textContent)
      .toBe('云端零售模板')
    expect(container.querySelector('[data-testid="proto-tpl-notice"]')?.textContent)
      .toContain('已放弃本地修改')
  })

  it('管理员可把自建模板发布为官方模板，成功后刷新云端列表', async () => {
    const call = installHost({ canManage: true })
    const created = createUserTemplate({
      name: '我的发布模板',
      category: 'retail',
      portal: 'mobile',
      libraryId: 'soft-card',
      summary: '准备发布的自建模板',
      pages: [{ name: '首页', pattern: 'mobile.home', portal: 'single' }],
      designGuide: '保持卡片层级。',
    })
    await act(async () => {
      root.render(<PrototypeLibraryPage t={zh} initialSection="templates" />)
    })
    await flush()
    await press(container.querySelector(`[data-testid="proto-tpl-card-${created.created.id}"]`))

    const publish = container.querySelector('[data-testid="proto-tpl-publish-official"]')
    expect(publish).not.toBeNull()
    await press(publish)

    const createdResource = call.mock.calls.find(entry => entry[1] === 'createResource')
    const input = isRecordLike(createdResource?.[2]) && isRecordLike(createdResource[2].input)
      ? createdResource[2].input
      : undefined
    expect(input?.kind).toBe('prototype-template')
    expect(input?.status).toBe('published')
    expect(input?.name).toBe('我的发布模板')
    expect(container.querySelector('[data-testid="proto-tpl-notice"]')?.textContent)
      .toContain('我的发布模板')
  })

  it('维护者仍保留「+ 新建模板」与云端维护动作，工作室入口仍对所有模板开放', async () => {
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

    expect(container.querySelector('[data-testid="proto-tpl-new-template"]')).not.toBeNull()
    await press(container.querySelector('[data-testid="proto-tpl-card-cloud-retail"]'))
    expect(container.querySelector('[data-testid="proto-tpl-detail-admin"]')).toBeNull()
    const actions = container.querySelector('[data-testid="proto-tpl-detail-actions"]')
    expect(actions?.querySelector('[data-testid="proto-tpl-open-studio"]')?.textContent)
      .toContain('在工作室中编辑')
    expect(actions?.querySelector('[data-testid="proto-tpl-copy-official"]')).toBeNull()
    expect(actions?.querySelector('[data-testid="proto-tpl-edit-mine"]')).toBeNull()
    // 管理动作只从 ⋯ 菜单低频进入。
    await press(container.querySelector('[data-testid="proto-tpl-more-btn"]'))
    expect(container.querySelector('[data-testid="proto-tpl-detail-archive"]')).not.toBeNull()
  })

  it('顶栏右栏开关原地收起与展开，图标与持久化同步镜像左栏', async () => {
    await act(async () => {
      root.render(<PrototypeLibraryPage t={zh} initialSection="templates" />)
    })
    await flush()

    const workspace = container.querySelector('.proto-tpl-workspace')
    const toggle = container.querySelector('[data-testid="proto-tpl-rail-toggle"]')
    expect(toggle).not.toBeNull()
    expect(toggle?.getAttribute('data-collapsed')).toBe('false')
    expect(toggle?.getAttribute('aria-label')).toBe('收起右侧控制面板')
    expect(toggle?.querySelector('svg')?.getAttribute('class')).toContain('panel-right-close')
    expect(workspace?.classList.contains('rail-collapsed')).toBe(false)

    await press(toggle)
    expect(toggle?.getAttribute('data-collapsed')).toBe('true')
    expect(toggle?.getAttribute('aria-label')).toBe('展开右侧控制面板')
    expect(toggle?.querySelector('svg')?.getAttribute('class')).toContain('panel-right-open')
    expect(workspace?.classList.contains('rail-collapsed')).toBe(true)
    expect(localStorage.getItem('lcoder.ui.tplRightRailCollapsed')).toBe('1')

    await press(toggle)
    expect(toggle?.getAttribute('data-collapsed')).toBe('false')
    expect(toggle?.querySelector('svg')?.getAttribute('class')).toContain('panel-right-close')
    expect(workspace?.classList.contains('rail-collapsed')).toBe(false)
    expect(localStorage.getItem('lcoder.ui.tplRightRailCollapsed')).toBe('0')
  })

  it('dirty 且右栏收起时开关右上出现 6px 提醒点，展开后消失', async () => {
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
    await press(container.querySelector('[data-testid="proto-tpl-card-cloud-retail"]'))
    await pushStoredOverride('res_tpl')

    const toggle = container.querySelector('[data-testid="proto-tpl-rail-toggle"]')
    expect(container.querySelector('[data-testid="proto-tpl-rail-dirty-dot"]')).toBeNull()
    await press(toggle)
    expect(container.querySelector('[data-testid="proto-tpl-rail-dirty-dot"]')).not.toBeNull()
    await press(toggle)
    expect(container.querySelector('[data-testid="proto-tpl-rail-dirty-dot"]')).toBeNull()
  })

  it('右栏左缘拖拽钳制 240–480px，双击复位 272px 并持久化宽度', async () => {
    await act(async () => {
      root.render(<PrototypeLibraryPage t={zh} initialSection="templates" />)
    })
    await flush()

    const workspace = container.querySelector<HTMLElement>('.proto-tpl-workspace')
    const resizer = container.querySelector('[data-testid="proto-tpl-rail-resizer"]')
    expect(workspace).not.toBeNull()
    expect(resizer).not.toBeNull()
    expect(resizer?.getAttribute('aria-label')).toBe('拖拽调节面板宽度，双击恢复默认')
    const width = (): string => workspace?.style.getPropertyValue('--proto-tpl-rail-w') ?? ''
    expect(width()).toBe('272px')

    await act(async () => {
      resizer?.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 800, clientY: 0 }))
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    expect(workspace?.getAttribute('data-resizing')).toBe('true')
    expect(container.querySelector<HTMLElement>('[data-testid="proto-tpl-preview-iframe"]')?.style.pointerEvents)
      .toBe('none')
    await act(async () => {
      window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 200, clientY: 0 }))
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    // 向左拖 600px 远超上限，钳制到 480。
    expect(width()).toBe('480px')
    await act(async () => {
      window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 200, clientY: 0 }))
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    expect(workspace?.getAttribute('data-resizing')).toBe('false')
    expect(container.querySelector<HTMLElement>('[data-testid="proto-tpl-preview-iframe"]')?.style.pointerEvents)
      .toBe('')
    expect(localStorage.getItem('lcoder.ui.tplRightRailWidth')).toBe('480')

    await act(async () => {
      resizer?.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 500, clientY: 0 }))
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    await act(async () => {
      window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 1500, clientY: 0 }))
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    // 向右拖 1000px 低于下限，钳制到 240。
    expect(width()).toBe('240px')
    await act(async () => {
      window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 1500, clientY: 0 }))
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    expect(localStorage.getItem('lcoder.ui.tplRightRailWidth')).toBe('240')

    await act(async () => {
      resizer?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    await flush()
    expect(width()).toBe('272px')
    expect(localStorage.getItem('lcoder.ui.tplRightRailWidth')).toBe('272')
  })

  it('放大预览收成 32×32 圆形纯图标键，名称与 Tooltip 走 aria-label', async () => {
    await act(async () => {
      root.render(<PrototypeLibraryPage t={zh} initialSection="templates" />)
    })
    await flush()

    const zoom = container.querySelector('[data-testid="proto-tpl-zoom-open"]')
    expect(zoom).not.toBeNull()
    expect(zoom?.textContent?.trim()).toBe('')
    expect(zoom?.getAttribute('aria-label')).toBe('放大预览')
    expect(zoom?.getAttribute('data-tip')).toBe('放大预览')
    expect(zoom?.querySelector('svg')).not.toBeNull()
    // 主动作仍占满剩余宽度，图标键是它的兄弟。
    expect(zoom?.previousElementSibling?.getAttribute('data-testid')).toBe('proto-tpl-open-studio')
    expect(container.querySelector('[data-testid="proto-tpl-open-studio"]')?.textContent)
      .toContain('在工作室中编辑')
  })
})

describe('Studio 换模板防覆盖', () => {
  type OpenStudio = (request: StudioOpenRequest) => Promise<void>

  /** 渲染已打开工作区的模板面板，并把宿主替身带回来统计播种次数。 */
  async function renderPanel(
    openStudio: OpenStudio,
    controlDock: (action: 'restore' | 'close') => Promise<void>,
  ): Promise<ReturnType<typeof vi.fn>> {
    const call = installHost({ canManage: true, openStudio, controlDock })
    await act(async () => {
      root.render(
        <PrototypeLibraryPage
          t={zh}
          initialSection="templates"
          project={{ path: 'E:\\demo', title: '会员商城' }}
          scopeSessionId="scope-1"
          studioOpen
        />,
      )
    })
    await flush()
    return call
  }

  function seedCount(call: ReturnType<typeof vi.fn>): number {
    return call.mock.calls.filter(entry => entry[0] === 'prototype' && entry[1] === 'seedTemplateStage').length
  }

  it('Studio 已开模板 A 时再点 A 只唤起原窗，不重种模板也不覆盖', async () => {
    const openStudio = vi.fn(async (request: StudioOpenRequest) => { void request })
    const controlDock = vi.fn(async (action: 'restore' | 'close') => { void action })
    const call = await renderPanel(openStudio, controlDock)

    await press(container.querySelector('[data-testid="proto-tpl-open-studio"]'))
    expect(openStudio).toHaveBeenCalledTimes(1)
    expect(seedCount(call)).toBe(1)

    await press(container.querySelector('[data-testid="proto-tpl-open-studio"]'))
    expect(controlDock).toHaveBeenCalledWith('restore')
    expect(openStudio).toHaveBeenCalledTimes(1)
    expect(seedCount(call)).toBe(1)
    expect(document.body.querySelector('[data-testid="proto-tpl-switch-studio-modal"]')).toBeNull()
  })

  it('换模板先弹确认：回到当前只唤起，替换并切换才清旧会话键并打开新模板', async () => {
    const sessionKey = chatSessionStorageKey(TEMPLATE_SCOPE_ID, 'scope-1')
    localStorage.setItem(sessionKey, 'chat-old')
    const openStudio = vi.fn(async (request: StudioOpenRequest) => { void request })
    const controlDock = vi.fn(async (action: 'restore' | 'close') => { void action })
    const call = await renderPanel(openStudio, controlDock)

    // 先打开模板 A（零售商城），让 Studio 上下文落在作用域里。
    await press(container.querySelector('[data-testid="proto-tpl-open-studio"]'))
    expect(openStudio).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem(sessionKey)).toBe('chat-old')

    // 换成模板 B 再点精调：弹确认，不动任何存储。
    await press(container.querySelector('[data-testid="proto-tpl-card-booking-dual"]'))
    await press(container.querySelector('[data-testid="proto-tpl-open-studio"]'))
    expect(document.body.querySelector('[data-testid="proto-tpl-switch-studio-modal"]')).not.toBeNull()
    expect(openStudio).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem(sessionKey)).toBe('chat-old')

    // 回到当前工作室：只唤起原窗，不清会话键。
    await press(document.body.querySelector('[data-testid="proto-tpl-switch-studio-back"]'))
    expect(document.body.querySelector('[data-testid="proto-tpl-switch-studio-modal"]')).toBeNull()
    expect(controlDock).toHaveBeenCalledWith('restore')
    expect(openStudio).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem(sessionKey)).toBe('chat-old')

    // 替换并切换：先清旧会话键，再种模板 B 并打开 Studio。
    await press(container.querySelector('[data-testid="proto-tpl-open-studio"]'))
    await press(document.body.querySelector('[data-testid="proto-tpl-switch-studio-confirm"]'))
    expect(localStorage.getItem(sessionKey)).toBeNull()
    expect(openStudio).toHaveBeenCalledTimes(2)
    expect(seedCount(call)).toBe(2)
    const lastSeed = call.mock.calls.filter(entry => entry[0] === 'prototype' && entry[1] === 'seedTemplateStage').at(-1)
    expect(lastSeed?.[2]).toMatchObject({ input: { sessionId: 'scope-1' } })
  })
})
