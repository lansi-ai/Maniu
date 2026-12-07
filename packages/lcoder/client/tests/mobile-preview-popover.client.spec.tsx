// @vitest-environment jsdom
/** 手机扫码预览弹窗：开启、切网卡、切范围、停止四条产品路径。 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { translate, type Translate } from '../src/locale.ts'
import { cloudFace, type CloudMobilePreviewValue, type CloudState } from '../src/account/cloud.ts'
import { MobilePreviewButton } from '../src/prototype/mobile-preview-popover.tsx'
import { defaultMobilePreviewStore } from '../src/state/mobile-preview-store.ts'
import type { MobilePreviewBridge, MobilePreviewState } from '../src/prototype-studio/bridge.ts'

const t: Translate = (key, params) => translate('zh', key, params)
const HTML = '<!doctype html><html><body><p>prototype</p></body></html>'
const IDLE: MobilePreviewState = {
  running: false, port: null, token: null, addresses: [], connectedCount: 0, version: 0,
}
const RUNNING: MobilePreviewState = {
  running: true,
  port: 54321,
  token: 'k9x2m4abcdef',
  addresses: [
    { name: 'WLAN', address: '192.168.31.108', recommended: true, virtual: false },
    { name: 'vEthernet (WSL)', address: '172.24.16.1', recommended: false, virtual: true },
  ],
  connectedCount: 1,
  version: 1,
}
const SIGNED_IN: CloudState = {
  signedIn: true,
  needsLogin: false,
  user: { id: 'u1', displayName: null, phoneMasked: null, status: 'active' },
  quota: null,
  estimate: null,
  lastError: null,
}
const CLOUD_PREVIEW: CloudMobilePreviewValue = {
  id: 'pv_abc123',
  url: 'https://preview.maniu.cn/p/pv_abc123',
  version: 1,
  expiresAt: new Date(Date.now() + 24 * 3_600_000).toISOString(),
}

/** 让云端读到已登录状态，并返回固定的公网短链。 */
function mockCloud(): void {
  vi.spyOn(cloudFace, 'state').mockResolvedValue({ ok: true, value: SIGNED_IN })
  vi.spyOn(cloudFace, 'upsertMobilePreview').mockResolvedValue({ ok: true, value: CLOUD_PREVIEW })
  vi.spyOn(cloudFace, 'deleteMobilePreview').mockResolvedValue({ ok: true, value: { ok: true } })
}

/**
 * 建一个可控的宿主桥替身；开启时广播 RUNNING，停止时广播 IDLE。
 * @returns 桥替身与广播函数。
 */
function makeBridge(): { bridge: MobilePreviewBridge; emit: (state: MobilePreviewState) => void } {
  const listeners = new Set<(state: MobilePreviewState) => void>()
  let current = IDLE
  const emit = (state: MobilePreviewState): void => {
    current = state
    for (const listener of listeners) listener(state)
  }
  return {
    emit,
    bridge: {
      startMobilePreview: vi.fn(async () => { emit(RUNNING); return RUNNING }),
      updateMobilePreview: vi.fn(async () => undefined),
      stopMobilePreview: vi.fn(async () => { emit(IDLE) }),
      getMobilePreviewState: vi.fn(async () => current),
      onMobilePreviewState: vi.fn((listener) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      }),
    },
  }
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  defaultMobilePreviewStore.getState().reset()
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
  vi.restoreAllMocks()
})

/**
 * 渲染按钮并点开弹窗。
 * @param bridge - 宿主桥替身。
 * @param pageId - 当前页标识。
 */
async function open(bridge: MobilePreviewBridge, pageId: string = 'tpl-page-3'): Promise<void> {
  await act(async () => {
    root.render(
      <MobilePreviewButton
        t={t}
        getHtml={() => { return HTML }}
        currentPageId={pageId}
        bridge={bridge}
      />,
    )
  })
  const button = document.body.querySelector('[data-testid="mobile-preview-button"]')
  expect(button).not.toBeNull()
  await act(async () => { button?.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
  await act(async () => { await Promise.resolve() })
}

/** 让异步二维码生成完成并刷新 DOM。 */
async function settleQr(): Promise<void> {
  await act(async () => { await new Promise<void>((resolve) => { setTimeout(resolve, 20) }) })
}

/** 弹窗经 portal 挂到 body，不在渲染容器内。 */
function popover(): HTMLElement | null {
  return document.body.querySelector<HTMLElement>('[data-testid="mobile-preview-popover"]')
}

describe('MobilePreviewButton', () => {
  it('点击开启后渲染 SVG 二维码与局域网 URL', async () => {
    const { bridge } = makeBridge()
    await open(bridge)
    await settleQr()
    expect(bridge.startMobilePreview).toHaveBeenCalledWith({ html: HTML })
    expect(document.body.querySelector('[data-testid="mobile-preview-qr"] svg')).not.toBeNull()
    expect(document.body.querySelector('[data-testid="mobile-preview-url"]')?.textContent)
      .toContain('http://192.168.31.108:54321/p/k9x2m4abcdef')
  })

  it('切换网卡后 URL 与二维码即时更新', async () => {
    const { bridge } = makeBridge()
    await open(bridge)
    await settleQr()
    const before = document.body.querySelector('[data-testid="mobile-preview-qr"]')?.innerHTML
    const select = document.body.querySelector('[data-testid="mobile-preview-nic"]') as HTMLSelectElement
    expect(select).not.toBeNull()
    await act(async () => {
      select.value = '172.24.16.1'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await settleQr()
    expect(document.body.querySelector('[data-testid="mobile-preview-url"]')?.textContent)
      .toContain('http://172.24.16.1:54321/p/k9x2m4abcdef')
    expect(document.body.querySelector('[data-testid="mobile-preview-qr"]')?.innerHTML).not.toBe(before)
  })

  it('切到仅当前页时 URL 拼上 page 查询参数', async () => {
    const { bridge } = makeBridge()
    await open(bridge)
    await act(async () => {
      document.body.querySelector('[data-testid="mobile-preview-scope-current"]')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(document.body.querySelector('[data-testid="mobile-preview-url"]')?.textContent)
      .toContain('?page=tpl-page-3')
  })

  it('syncKey 变化时自动把最新 HTML 推给手机', async () => {
    const { bridge } = makeBridge()
    await open(bridge)
    expect(bridge.updateMobilePreview).not.toHaveBeenCalled()
    const nextHtml = '<!doctype html><html><body><p>updated</p></body></html>'
    await act(async () => {
      root.render(
        <MobilePreviewButton
          t={t}
          getHtml={() => { return nextHtml }}
          currentPageId="tpl-page-3"
          bridge={bridge}
          syncKey="round-2"
        />,
      )
    })
    await act(async () => { await Promise.resolve() })
    expect(bridge.updateMobilePreview).toHaveBeenCalledWith({ html: nextHtml })
  })

  it('点停止调用 stopMobilePreview 并回到已停止', async () => {
    const { bridge } = makeBridge()
    await open(bridge)
    await act(async () => {
      document.body.querySelector('[data-testid="mobile-preview-toggle"]')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(bridge.stopMobilePreview).toHaveBeenCalled()
    expect(defaultMobilePreviewStore.getState().state.running).toBe(false)
  })

  it('触发按钮不用原生 title，aria-label 与 data-tip 保留且支持追加类名', async () => {
    await act(async () => {
      root.render(
        <MobilePreviewButton
          t={t}
          getHtml={() => { return HTML }}
          bridge={makeBridge().bridge}
          className="proto-tpl-icon-btn"
        />,
      )
    })
    const button = container.querySelector('[data-testid="mobile-preview-button"]')
    expect(button?.getAttribute('title')).toBeNull()
    expect(button?.getAttribute('aria-label')).toBe('手机扫码预览')
    expect(button?.getAttribute('data-tip')).toBe('手机扫码预览')
    expect(button?.classList.contains('proto-tpl-icon-btn')).toBe(true)
    expect(button?.getAttribute('style')).toContain('overflow: visible')
  })

  it('二维码 SVG 固定 168 像素并撑满外层容器', async () => {
    const { bridge } = makeBridge()
    await open(bridge)
    await settleQr()
    const box = document.body.querySelector<HTMLElement>('[data-testid="mobile-preview-qr"]')
    const svg = box?.querySelector('svg')
    expect(box?.classList.contains('lcoder-mobile-preview-qr')).toBe(true)
    expect(box?.style.width).toBe('168px')
    expect(box?.style.height).toBe('168px')
    expect(box?.style.display).toBe('block')
    expect(svg?.getAttribute('width')).toBe('168')
    expect(svg?.getAttribute('height')).toBe('168')
  })

  it('弹窗 portal 到 body，按触发按钮定位并夹紧在视口内', async () => {
    const { bridge } = makeBridge()
    await open(bridge)
    const node = popover()
    expect(node).not.toBeNull()
    expect(node?.parentElement).toBe(document.body)
    expect(container.querySelector('[data-testid="mobile-preview-popover"]')).toBeNull()
    expect(node?.style.position).toBe('fixed')
    expect(node?.style.left).toBe('12px')
    expect(node?.style.top).toBe('6px')
    expect(node?.style.maxHeight).toBe('calc(100vh - 24px)')
    expect(node?.style.overflowY).toBe('auto')
    expect(document.body.querySelector('[data-testid="mobile-preview-scrim"]')).not.toBeNull()
  })

  it('点透明遮罩与按 Escape 都能关闭弹窗', async () => {
    const { bridge } = makeBridge()
    await open(bridge)
    expect(popover()).not.toBeNull()
    await act(async () => {
      document.body.querySelector('[data-testid="mobile-preview-scrim"]')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(popover()).toBeNull()
    expect(document.body.querySelector('[data-testid="mobile-preview-scrim"]')).toBeNull()

    await act(async () => {
      document.body.querySelector('[data-testid="mobile-preview-button"]')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(popover()).not.toBeNull()
    await act(async () => {
      popover()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(popover()).toBeNull()
  })

  it('没有可用地址时二维码区域显示占位提示而不是空白', async () => {
    const { bridge, emit } = makeBridge()
    await open(bridge)
    await act(async () => { emit(IDLE) })
    const placeholder = document.body.querySelector('[data-testid="mobile-preview-qr-placeholder"]')
    expect(placeholder?.textContent).toContain('局域网端口已释放')
    expect(document.body.querySelector('[data-testid="mobile-preview-qr"] svg')).toBeNull()
  })

  it('云端模式点开弹窗调用 upsertMobilePreview，展示公网链接与二维码', async () => {
    mockCloud()
    const upsert = vi.mocked(cloudFace.upsertMobilePreview)
    const { bridge } = makeBridge()
    await open(bridge)
    await settleQr()
    expect(upsert).toHaveBeenCalledWith({ html: HTML })
    expect(defaultMobilePreviewStore.getState().mode).toBe('cloud')
    expect(document.body.querySelector('[data-testid="mobile-preview-url"]')?.textContent)
      .toContain('https://preview.maniu.cn/p/pv_abc123')
    expect(document.body.querySelector('[data-testid="mobile-preview-qr"] svg')).not.toBeNull()
    expect(bridge.startMobilePreview).not.toHaveBeenCalled()
  })

  it('挂载按钮不静默上传云端预览，只有点扫码按钮才建链', async () => {
    mockCloud()
    const upsert = vi.mocked(cloudFace.upsertMobilePreview)
    const { bridge } = makeBridge()
    await act(async () => { await defaultMobilePreviewStore.getState().detectCloud() })
    await act(async () => {
      root.render(
        <MobilePreviewButton
          t={t}
          getHtml={() => { return HTML }}
          currentPageId="tpl-page-3"
          bridge={bridge}
        />,
      )
    })
    await act(async () => { await Promise.resolve() })
    expect(upsert).not.toHaveBeenCalled()
    expect(defaultMobilePreviewStore.getState().cloud).toBeNull()
    await act(async () => {
      document.body.querySelector('[data-testid="mobile-preview-button"]')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await act(async () => { await Promise.resolve() })
    expect(upsert).toHaveBeenCalledWith({ html: HTML })
    expect(defaultMobilePreviewStore.getState().cloud?.id).toBe(CLOUD_PREVIEW.id)
  })

  it('已开启项目原型预览后切到模板 HTML，点扫码按钮复用原 id 原地更新', async () => {
    mockCloud()
    const upsert = vi.mocked(cloudFace.upsertMobilePreview)
    const { bridge } = makeBridge()
    const projectHtml = '<!doctype html><html><body><p>project</p></body></html>'
    const templateHtml = '<!doctype html><html><body><p>template</p></body></html>'
    await act(async () => { await defaultMobilePreviewStore.getState().detectCloud() })
    await act(async () => {
      root.render(
        <MobilePreviewButton
          t={t}
          getHtml={() => { return projectHtml }}
          currentPageId="tpl-page-3"
          bridge={bridge}
        />,
      )
    })
    await act(async () => {
      document.body.querySelector('[data-testid="mobile-preview-button"]')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await act(async () => { await Promise.resolve() })
    expect(upsert).toHaveBeenCalledWith({ html: projectHtml })
    expect(defaultMobilePreviewStore.getState().cloud?.id).toBe(CLOUD_PREVIEW.id)

    await act(async () => {
      document.body.querySelector('[data-testid="mobile-preview-scrim"]')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await act(async () => {
      root.render(
        <MobilePreviewButton
          t={t}
          getHtml={() => { return templateHtml }}
          currentPageId="tpl-page-3"
          bridge={bridge}
        />,
      )
    })
    await act(async () => { await Promise.resolve() })
    expect(upsert).toHaveBeenCalledTimes(1)

    await act(async () => {
      document.body.querySelector('[data-testid="mobile-preview-button"]')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await act(async () => { await Promise.resolve() })
    expect(upsert).toHaveBeenLastCalledWith({ id: CLOUD_PREVIEW.id, html: templateHtml })
  })

  it('syncKey 变化携带同一 id 更新云端预览', async () => {
    mockCloud()
    const upsert = vi.mocked(cloudFace.upsertMobilePreview)
    const { bridge } = makeBridge()
    await open(bridge)
    await settleQr()
    expect(upsert).toHaveBeenCalledTimes(1)
    const nextHtml = '<!doctype html><html><body><p>updated</p></body></html>'
    await act(async () => {
      root.render(
        <MobilePreviewButton
          t={t}
          getHtml={() => { return nextHtml }}
          currentPageId="tpl-page-3"
          bridge={bridge}
          syncKey="round-2"
        />,
      )
    })
    await act(async () => { await Promise.resolve() })
    expect(upsert).toHaveBeenLastCalledWith({ id: CLOUD_PREVIEW.id, html: nextHtml })
  })

  it('点停止预览调用 deleteMobilePreview 并切回已停止态', async () => {
    mockCloud()
    const del = vi.mocked(cloudFace.deleteMobilePreview)
    const { bridge } = makeBridge()
    await open(bridge)
    await settleQr()
    await act(async () => {
      document.body.querySelector('[data-testid="mobile-preview-toggle"]')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await act(async () => { await Promise.resolve() })
    expect(del).toHaveBeenCalledWith({ id: CLOUD_PREVIEW.id })
    expect(defaultMobilePreviewStore.getState().cloud).toBeNull()
    expect(document.body.querySelector('[data-testid="mobile-preview-status"]')?.textContent)
      .toContain('已停止')
    expect(bridge.stopMobilePreview).not.toHaveBeenCalled()
  })

  it('切回局域网模式仍正常工作', async () => {
    mockCloud()
    const { bridge } = makeBridge()
    await open(bridge)
    await settleQr()
    await act(async () => {
      document.body.querySelector('[data-testid="mobile-preview-mode-lan"]')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await act(async () => { await Promise.resolve() })
    expect(defaultMobilePreviewStore.getState().mode).toBe('lan')
    expect(bridge.startMobilePreview).toHaveBeenCalledWith({ html: HTML })
    expect(document.body.querySelector('[data-testid="mobile-preview-url"]')?.textContent)
      .toContain('http://192.168.31.108:54321/p/k9x2m4abcdef')
    expect(document.body.querySelector('[data-testid="mobile-preview-qr"] svg')).not.toBeNull()
  })
})
