// @vitest-environment jsdom
/** T-310/T-353：素材库页面导航、7 套设计系统展板、三段详情、渐进披露与导入联动单测。 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { App } from '../src/app.tsx'
import { translate } from '../src/locale.ts'
import { PrototypeLibraryPage } from '../src/pages/prototype-library.tsx'
import { PrototypePanel, type PrototypePanelProps } from '../src/pages/prototype-panel.tsx'
import {
  BUILTIN_PROTOTYPE_LIBRARIES,
  buildMobileSpecimenPreviewHtml,
  buildSpecimenPreviewHtml,
  serializeLibraryPack,
  setDefaultPrototypeLibraryId,
} from '../src/prototype/libraries.ts'
import type { RequirementDocRow } from '../src/spec/rows.ts'

const ROW: RequirementDocRow = {
  id: 'REQ-10',
  title: '移动审批中心',
  text: '# 移动审批中心\n\n支持待办卡片浏览与一键审批。',
  state: 'draft',
  options: [],
  versions: [],
  reviews: [],
}

let container: HTMLDivElement
let root: Root

function setInputValue(node: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = node instanceof HTMLTextAreaElement
    ? window.HTMLTextAreaElement.prototype
    : window.HTMLInputElement.prototype
  // oxlint-disable-next-line typescript/unbound-method -- 原生 value setter 必须通过 call 绑定当前表单元素。
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(node, value)
  node.dispatchEvent(new Event('input', { bubbles: true }))
}

function setSelectValue(node: HTMLSelectElement, value: string): void {
  // oxlint-disable-next-line typescript/unbound-method -- 原生 value setter 必须通过 call 绑定 select 元素。
  const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')?.set
  setter?.call(node, value)
  node.dispatchEvent(new Event('change', { bubbles: true }))
}

async function flush(): Promise<void> {
  for (let index = 0; index < 5; index += 1) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  }
}

async function pressElement(node: Element | null): Promise<void> {
  expect(node).not.toBeNull()
  await act(async () => {
    ;(node as HTMLElement).click()
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  await flush()
}

async function chooseFile(file: File): Promise<void> {
  const input = document.querySelector<HTMLInputElement>('[data-testid="proto-lib-import-input"]')
  expect(input).not.toBeNull()
  Object.defineProperty(input, 'files', { configurable: true, value: [file] })
  await act(async () => {
    input?.dispatchEvent(new Event('change', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  await flush()
}

function installMinimalWindowApi(): void {
  Object.defineProperty(window, 'lcoder', {
    configurable: true,
    value: {
      call: vi.fn(async (namespace: string, method: string) => {
        if (namespace === 'lcoderCloud' && method === 'state') {
          return {
            ok: true,
            value: { ok: true, value: { signedIn: true, needsLogin: false, user: null, quota: null, estimate: null, lastError: null } },
          }
        }
        if (namespace === 'session' && method === 'list') return { ok: true, value: { items: [] } }
        return { ok: true, value: {} }
      }),
      hostState: () => () => {},
      hostStateNow: async () => ({ kind: 'ready', url: 'http://127.0.0.1:1' }),
      openStream: async () => 'stream-1',
      cancelStream: async () => {},
      onStreamFrame: () => () => {},
      onEvent: () => () => {},
      onWaterfall: () => () => {},
      onWaterfallCancel: () => () => {},
      onPendingInteractions: () => () => {},
      getPendingInteractions: async () => [],
      clearSessionPending: async () => {},
      onSessionsChanged: () => () => {},
      eventResult: async () => {},
      window: async () => {},
      onCloseRequest: () => () => {},
      onFocusSession: () => () => {},
      confirmClose: async () => {},
      windowState: () => () => {},
      windowStateNow: async () => ({ maximized: false, fullscreen: false }),
      appInfo: async () => ({ version: '0.0.0' }),
      update: async () => ({ kind: 'unavailable', version: '0.0.0', reason: 'no-feed' }),
      setLocale: async () => {},
      readPreferences: async () => ({ skin: 'dark', font: 'system', locale: 'zh', lastPickedDirectory: null }),
      writePreferences: async () => ({ skin: 'dark', font: 'system', locale: 'zh', lastPickedDirectory: null }),
      pickDirectory: async () => null,
    },
  })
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

describe('左侧菜单与原型库挂载', () => {
  it('原型库菜单位于人才库正下方、项目与设置之上，点击后打开原型库页面', async () => {
    installMinimalWindowApi()
    await act(async () => { root.render(<App />) })
    await flush()

    const navIds = [...container.querySelectorAll('[data-testid^="nav-"]')]
      .map(node => node.getAttribute('data-testid'))
    const talentsIndex = navIds.indexOf('nav-talents')
    const protoIndex = navIds.indexOf('nav-prototype-library')
    const projectsIndex = navIds.indexOf('nav-projects')
    const settingsIndex = navIds.indexOf('nav-settings')

    expect(talentsIndex).toBeGreaterThanOrEqual(0)
    expect(protoIndex).toBe(talentsIndex + 1)
    expect(projectsIndex).toBe(protoIndex + 1)
    expect(settingsIndex).toBe(projectsIndex + 1)

    await pressElement(container.querySelector('[data-testid="nav-prototype-library"]'))
    expect(container.querySelector('[data-testid="page-prototype-library"]')).not.toBeNull()
  })
})

describe('PrototypeLibraryPage', () => {
  it('展示 11 套内置库、统一展板沙箱预览并支持切库与设为默认', async () => {
    await act(async () => { root.render(<PrototypeLibraryPage />) })
    await flush()

    const cards = [...container.querySelectorAll('[data-testid="proto-lib-card"]')]
    expect(cards).toHaveLength(11)
    expect(cards[0]?.getAttribute('data-library-id')).toBe('modern-glass')
    expect(cards[0]?.getAttribute('data-selected')).toBe('true')
    expect(cards[0]?.querySelector('[data-testid="proto-lib-edit"]')).toBeNull()
    expect(cards[0]?.querySelector('[data-testid="proto-lib-delete"]')).toBeNull()
    expect(container.querySelector('[data-testid="proto-lib-detail-export"]')).not.toBeNull()

    const iframe = container.querySelector('iframe[data-testid="proto-lib-preview-iframe"]')
    expect(iframe).not.toBeNull()
    expect(iframe?.getAttribute('sandbox')).toBe('')
    expect(iframe?.hasAttribute('allow-scripts')).toBe(false)
    expect(iframe?.hasAttribute('allow-same-origin')).toBe(false)
    const glass = BUILTIN_PROTOTYPE_LIBRARIES[0]
    const crisp = BUILTIN_PROTOTYPE_LIBRARIES[1]
    expect(glass).toBeDefined()
    expect(crisp).toBeDefined()
    if (glass === undefined || crisp === undefined) return
    // 展板默认预览主题跟随程序主题；测试环境未存偏好，回落到默认真暗。
    expect(iframe?.getAttribute('data-theme')).toBe('dark')
    expect(iframe?.getAttribute('srcdoc')).toBe(buildSpecimenPreviewHtml(glass, 'dark'))

    await pressElement(cards[1]?.querySelector('[data-testid="proto-lib-card-select"]') ?? null)
    expect(container.querySelector('[data-testid="proto-lib-detail"]')?.getAttribute('data-library-id')).toBe('crisp-compact')
    expect(container.querySelector('iframe[data-testid="proto-lib-preview-iframe"]')?.getAttribute('srcdoc'))
      .toBe(buildSpecimenPreviewHtml(crisp, 'dark'))

    await pressElement(cards[2]?.querySelector('[data-testid="proto-lib-card-select"]') ?? null)
    await pressElement(container.querySelector('[data-testid="proto-lib-detail-set-default"]'))
    expect(cards[2]?.querySelector('[data-testid="proto-lib-default-badge"]')).not.toBeNull()
  })

  it('契约与令牌收进弹窗，亮暗预览可临时覆写', async () => {
    await act(async () => { root.render(<PrototypeLibraryPage />) })
    await flush()

    const initialDoc = container.querySelector('iframe[data-testid="proto-lib-preview-iframe"]')?.getAttribute('srcdoc') ?? ''
    expect(initialDoc).toContain('data-theme="dark"')

    await pressElement(container.querySelector('[data-testid="proto-lib-contract-open"]'))
    const modal = document.body.querySelector('[data-testid="proto-lib-contract-modal"]')
    expect(modal).not.toBeNull()
    expect(modal?.textContent).toContain('设计原则与定位')
    expect(document.body.querySelector('[data-testid="proto-lib-tokens-css"]')?.textContent).toContain(':root')
    expect(document.body.querySelector('[data-testid="proto-lib-tokens-css"]')?.textContent).toContain('[data-theme="dark"]')
    expect(document.body.querySelector('[data-testid="proto-lib-base-css"]')?.textContent).toContain('.ui-btn')
    expect(document.body.querySelector('[data-testid="proto-lib-copy-tokens"]')).not.toBeNull()
    await pressElement(document.body.querySelector('[data-testid="proto-lib-contract-close"]'))

    await pressElement(container.querySelector('[data-testid="proto-lib-theme-light"]'))
    const lightDoc = container.querySelector('iframe[data-testid="proto-lib-preview-iframe"]')?.getAttribute('srcdoc') ?? ''
    expect(lightDoc).toContain('data-theme="light"')
    expect(lightDoc).not.toBe(initialDoc)
    expect(container.querySelector('iframe[data-testid="proto-lib-preview-iframe"]')?.getAttribute('data-theme')).toBe('light')

    await pressElement(container.querySelector('[data-testid="proto-lib-theme-dark"]'))
    expect(container.querySelector('iframe[data-testid="proto-lib-preview-iframe"]')?.getAttribute('srcdoc')).toBe(initialDoc)
  })

  it('素材展板可切到 390px 手机画框，主题与主色实时同步且无外链', async () => {
    await act(async () => { root.render(<PrototypeLibraryPage />) })
    await flush()

    const board = (): Element | null => container.querySelector('iframe[data-testid="proto-lib-preview-iframe"]')
    const glass = BUILTIN_PROTOTYPE_LIBRARIES[0]
    if (glass === undefined) throw new Error('缺少内置库')
    const desktopBtn = container.querySelector('[data-testid="proto-lib-device-desktop"]')
    const mobileBtn = container.querySelector('[data-testid="proto-lib-device-mobile"]')
    expect(board()?.getAttribute('srcdoc')).toBe(buildSpecimenPreviewHtml(glass, 'dark'))
    expect(desktopBtn?.getAttribute('aria-pressed')).toBe('true')
    expect(mobileBtn?.getAttribute('aria-pressed')).toBe('false')
    expect(mobileBtn?.getAttribute('aria-label')).toBe(translate('zh', 'protoLib.previewMobile'))
    expect(desktopBtn?.getAttribute('data-tip')).toBe(translate('zh', 'protoLib.previewDesktop'))

    await pressElement(mobileBtn)
    expect(mobileBtn?.getAttribute('aria-pressed')).toBe('true')
    expect(desktopBtn?.getAttribute('aria-pressed')).toBe('false')
    expect(board()?.getAttribute('srcdoc')).toBe(buildMobileSpecimenPreviewHtml(glass, 'dark'))
    const mobileDoc = board()?.getAttribute('srcdoc') ?? ''
    expect(mobileDoc).toContain('width: 390px;')
    expect(mobileDoc).toContain('ui-carousel')
    expect(mobileDoc).toContain('specimen-phone-tabbar')
    expect(mobileDoc).not.toMatch(/https?:\/\//u)
    expect(board()?.getAttribute('sandbox')).toBe('')

    await pressElement(container.querySelector('[data-testid="proto-lib-theme-light"]'))
    expect(board()?.getAttribute('data-theme')).toBe('light')
    expect(board()?.getAttribute('srcdoc') ?? '').toContain('data-theme="light"')

    await pressElement(container.querySelector('[data-testid="proto-lib-accent-swatch-059669"]'))
    const tinted = board()?.getAttribute('srcdoc') ?? ''
    expect(tinted).toContain('--accent: #059669;')
    expect(tinted).toContain('specimen-phone')
    expect(board()?.getAttribute('srcdoc')).toBe(buildMobileSpecimenPreviewHtml(glass, 'light', '#059669'))

    await pressElement(desktopBtn)
    expect(board()?.getAttribute('srcdoc')).toBe(buildSpecimenPreviewHtml(glass, 'light', '#059669'))
  })

  it('展板默认预览主题跟随程序主题，亮暗按钮仍可临时覆写', async () => {
    localStorage.setItem('lcoder.skin', 'light')
    await act(async () => { root.render(<PrototypeLibraryPage />) })
    await flush()

    const board = (): Element | null => container.querySelector('iframe[data-testid="proto-lib-preview-iframe"]')
    expect(board()?.getAttribute('data-theme')).toBe('light')
    expect(board()?.getAttribute('srcdoc') ?? '').toContain('data-theme="light"')

    await pressElement(container.querySelector('[data-testid="proto-lib-theme-dark"]'))
    expect(board()?.getAttribute('data-theme')).toBe('dark')
    expect(board()?.getAttribute('srcdoc') ?? '').toContain('data-theme="dark"')

    await pressElement(container.querySelector('[data-testid="proto-lib-theme-light"]'))
    expect(board()?.getAttribute('data-theme')).toBe('light')
  })

  it('复制内置库时渐进披露：默认只有名称/主色/圆角/密度，展开后才出现代码框', async () => {
    await act(async () => { root.render(<PrototypeLibraryPage />) })
    await flush()

    const crisp = BUILTIN_PROTOTYPE_LIBRARIES[1]
    expect(crisp).toBeDefined()
    if (crisp === undefined) return
    const secondCard = container.querySelectorAll('[data-testid="proto-lib-card"]')[1] ?? null
    await pressElement(secondCard?.querySelector('[data-testid="proto-lib-card-select"]') ?? null)
    await pressElement(container.querySelector('[data-testid="proto-lib-detail-duplicate"]'))

    const nameInput = document.querySelector<HTMLInputElement>('[data-testid="proto-lib-form-name"]')
    expect(nameInput?.value).toContain(crisp.name)
    expect(document.querySelector('[data-testid="proto-lib-form-live"]')).not.toBeNull()
    expect(document.querySelector('[data-testid="proto-lib-form-colors"]')).not.toBeNull()
    expect(document.querySelector('[data-testid="proto-lib-form-advanced-area"]')).toBeNull()

    await pressElement(document.querySelector('[data-testid="proto-lib-form-advanced"]'))
    expect(document.querySelector('[data-testid="proto-lib-form-advanced-area"]')).not.toBeNull()
    const tokens = document.querySelector<HTMLTextAreaElement>('[data-testid="proto-lib-form-tokens"]')
    expect(tokens?.value).toBe(crisp.tokensCss)

    // 快捷控件只改主色、圆角与控件高度，其它令牌保持原样。
    await pressElement(document.querySelector('[data-testid="proto-lib-form-color-059669"]'))
    await pressElement(document.querySelector('[data-testid="proto-lib-form-radius-18px"]'))
    await pressElement(document.querySelector('[data-testid="proto-lib-form-density-42px"]'))
    const updated = document.querySelector<HTMLTextAreaElement>('[data-testid="proto-lib-form-tokens"]')?.value ?? ''
    expect(updated).toContain('--accent: #059669;')
    expect(updated).toContain('--radius-card: 18px;')
    expect(updated).toContain('--control-h: 42px;')
    expect(updated).toContain('--success: #047857;')

    await act(async () => {
      if (nameInput !== null) setInputValue(nameInput, '企业绿定制版')
    })
    await pressElement(document.querySelector('[data-testid="proto-lib-form-submit"]'))

    let customCards = [...container.querySelectorAll('[data-testid="proto-lib-card"][data-builtin="false"]')]
    expect(customCards).toHaveLength(1)
    expect(customCards[0]?.textContent).toContain('企业绿定制版')
    expect(container.querySelector('[data-testid="proto-lib-detail"]')?.getAttribute('data-library-id'))
      .toBe(customCards[0]?.getAttribute('data-library-id'))

    // 编辑自定义库
    await pressElement(customCards[0]?.querySelector('[data-testid="proto-lib-card-select"]') ?? null)
    await pressElement(container.querySelector('[data-testid="proto-lib-detail-edit"]'))
    const editName = document.querySelector<HTMLInputElement>('[data-testid="proto-lib-form-name"]')
    await act(async () => {
      if (editName !== null) setInputValue(editName, '企业绿定制版 V2')
    })
    await pressElement(document.querySelector('[data-testid="proto-lib-form-submit"]'))
    customCards = [...container.querySelectorAll('[data-testid="proto-lib-card"][data-builtin="false"]')]
    expect(customCards[0]?.textContent).toContain('企业绿定制版 V2')

    // 空名称校验
    await pressElement(container.querySelector('[data-testid="proto-lib-create"]'))
    await pressElement(document.querySelector('[data-testid="proto-lib-form-submit"]'))
    expect(document.querySelector('[data-testid="proto-lib-form-error"]')).not.toBeNull()
    await pressElement(document.querySelector('[data-testid="proto-lib-form-cancel"]'))

    // 删除自定义库（需确认）
    await pressElement(customCards[0]?.querySelector('[data-testid="proto-lib-card-select"]') ?? null)
    await pressElement(container.querySelector('[data-testid="proto-lib-detail-delete"]'))
    expect(container.querySelector('[data-testid="proto-lib-delete-confirm"]')).not.toBeNull()
    await pressElement(container.querySelector('[data-testid="proto-lib-delete-confirm"]'))
    customCards = [...container.querySelectorAll('[data-testid="proto-lib-card"][data-builtin="false"]')]
    expect(customCards).toHaveLength(0)
  })

  it('导入规范包：合法 JSON 落地为自定义库，非法 JSON 给出人话错误', async () => {
    await act(async () => { root.render(<PrototypeLibraryPage />) })
    await flush()

    const base = BUILTIN_PROTOTYPE_LIBRARIES[0]
    expect(base).toBeDefined()
    if (base === undefined) return
    const pack = JSON.parse(serializeLibraryPack({ ...base, name: '导入的暖纸系统' })) as Record<string, unknown>
    expect(pack).toHaveProperty('library')
    const valid = new File([serializeLibraryPack({ ...base, name: '导入的暖纸系统' })], 'warm.json', { type: 'application/json' })
    await chooseFile(valid)
    const notice = document.querySelector('[data-testid="proto-lib-notice"]')?.textContent ?? ''
    expect(notice).toContain('已导入')
    const customCards = [...container.querySelectorAll('[data-testid="proto-lib-card"][data-builtin="false"]')]
    expect(customCards).toHaveLength(1)
    expect(customCards[0]?.textContent).toContain('导入的暖纸系统')

    const invalid = new File(['{broken-json'], 'broken.json', { type: 'application/json' })
    await chooseFile(invalid)
    const failure = document.querySelector('[data-testid="proto-lib-notice"]')?.textContent ?? ''
    expect(failure).toContain('导入失败')
    expect(document.querySelectorAll('[data-testid="proto-lib-card"][data-builtin="false"]')).toHaveLength(1)
  })
})

describe('PrototypePanel 素材库联动', () => {
  it('默认选中默认库、支持同步默认变更、将所选素材库注入提示词并可跳转素材库', async () => {
    const generate = vi.fn(async (_prompt: string) => ({ ok: true, message: 'ok' }))
    const manage = vi.fn()
    const props: PrototypePanelProps = {
      row: ROW,
      scopeSessionId: 'session-1',
      running: false,
      onGenerate: generate,
      onReload: vi.fn(),
      onManageLibraries: manage,
      call: vi.fn(async () => ({ ok: true as const, value: { ok: true } })),
    }

    await act(async () => { root.render(<PrototypePanel {...props} />) })
    await flush()

    const select = container.querySelector<HTMLSelectElement>('[data-testid="prototype-library-select"]')
    expect(select).not.toBeNull()
    expect(select?.value).toBe('modern-glass')

    // 外部切换默认库后自动同步
    await act(async () => {
      setDefaultPrototypeLibraryId('minimal-linear')
    })
    await flush()
    expect(container.querySelector<HTMLSelectElement>('[data-testid="prototype-library-select"]')?.value).toBe('minimal-linear')

    // 在面板中切换到 soft-card 并生成
    await act(async () => {
      const node = container.querySelector<HTMLSelectElement>('[data-testid="prototype-library-select"]')
      if (node !== null) setSelectValue(node, 'soft-card')
    })
    await pressElement(container.querySelector('[data-testid="prototype-generate"]'))
    await pressElement(document.body.querySelector('[data-testid="prototype-generate-confirm"]'))

    const soft = BUILTIN_PROTOTYPE_LIBRARIES[3]
    expect(soft).toBeDefined()
    expect(generate).toHaveBeenCalledTimes(1)
    const prompt = generate.mock.calls[0]?.[0] ?? ''
    expect(prompt).toContain(soft?.name ?? '')
    expect(prompt).toContain(soft?.designTokens ?? '')
    expect(prompt).toContain(soft?.componentGuidelines ?? '')

    await pressElement(container.querySelector('[data-testid="prototype-library-manage"]'))
    expect(manage).toHaveBeenCalledTimes(1)
  })
})
