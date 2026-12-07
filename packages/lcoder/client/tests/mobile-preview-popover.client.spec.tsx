// @vitest-environment jsdom
/** 手机扫码预览弹窗：开启、切网卡、切范围、停止四条产品路径。 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { translate, type Translate } from '../src/locale.ts'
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
  defaultMobilePreviewStore.getState().setStatus(IDLE)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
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
  const button = container.querySelector('[data-testid="mobile-preview-button"]')
  expect(button).not.toBeNull()
  await act(async () => { button?.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
  await act(async () => { await Promise.resolve() })
}

/** 让异步二维码生成完成并刷新 DOM。 */
async function settleQr(): Promise<void> {
  await act(async () => { await new Promise<void>((resolve) => { setTimeout(resolve, 20) }) })
}

describe('MobilePreviewButton', () => {
  it('点击开启后渲染 SVG 二维码与局域网 URL', async () => {
    const { bridge } = makeBridge()
    await open(bridge)
    await settleQr()
    expect(bridge.startMobilePreview).toHaveBeenCalledWith({ html: HTML })
    expect(container.querySelector('[data-testid="mobile-preview-qr"] svg')).not.toBeNull()
    expect(container.querySelector('[data-testid="mobile-preview-url"]')?.textContent)
      .toContain('http://192.168.31.108:54321/p/k9x2m4abcdef')
  })

  it('切换网卡后 URL 与二维码即时更新', async () => {
    const { bridge } = makeBridge()
    await open(bridge)
    await settleQr()
    const before = container.querySelector('[data-testid="mobile-preview-qr"]')?.innerHTML
    const select = container.querySelector('[data-testid="mobile-preview-nic"]') as HTMLSelectElement
    expect(select).not.toBeNull()
    await act(async () => {
      select.value = '172.24.16.1'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await settleQr()
    expect(container.querySelector('[data-testid="mobile-preview-url"]')?.textContent)
      .toContain('http://172.24.16.1:54321/p/k9x2m4abcdef')
    expect(container.querySelector('[data-testid="mobile-preview-qr"]')?.innerHTML).not.toBe(before)
  })

  it('切到仅当前页时 URL 拼上 page 查询参数', async () => {
    const { bridge } = makeBridge()
    await open(bridge)
    await act(async () => {
      container.querySelector('[data-testid="mobile-preview-scope-current"]')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(container.querySelector('[data-testid="mobile-preview-url"]')?.textContent)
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
      container.querySelector('[data-testid="mobile-preview-toggle"]')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(bridge.stopMobilePreview).toHaveBeenCalled()
    expect(defaultMobilePreviewStore.getState().state.running).toBe(false)
  })
})
