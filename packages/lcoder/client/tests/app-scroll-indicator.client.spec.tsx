// @vitest-environment jsdom
/**
 * T-350：全应用滚动条按需显示。
 *
 * 覆盖 App 顶层的捕获阶段滚动监听：滚动中的元素立即带 `is-scrolling`，
 * 停止约 900ms 后收起；连续滚动只保留一个计时器；文档级滚动落到 documentElement；卸载后监听与计时器都被清掉。
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HostEvent, HostWaterfall, HostWaterfallCancel } from '@maniu/desktop/contract'
import { App } from '../src/app.tsx'

let container: HTMLDivElement
let root: Root
let mounted: boolean

beforeEach(() => {
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true })
  mounted = true
  localStorage.clear()
  Object.defineProperty(window, 'lcoder', {
    configurable: true,
    value: {
      call: vi.fn(async (namespace: string, method: string) => {
        if (namespace === 'lcoderCloud' && method === 'state') {
          const state = { signedIn: false, needsLogin: true, user: null, quota: null, estimate: null, lastError: null }
          return { ok: true, value: { ok: true, value: state } }
        }
        if (namespace === 'session' && method === 'list') return { ok: true, value: { items: [] } }
        return { ok: true, value: {} }
      }),
      hostState: () => () => {},
      hostStateNow: async () => ({ kind: 'ready', url: 'http://127.0.0.1:1' }),
      openStream: async () => 'stream-1',
      cancelStream: async () => {},
      onStreamFrame: () => () => {},
      onEvent: (_listener: (event: HostEvent) => void) => () => {},
      onWaterfall: (_listener: (event: HostWaterfall) => void) => () => {},
      onWaterfallCancel: (_listener: (event: HostWaterfallCancel) => void) => () => {},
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
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  if (mounted) act(() => { root.unmount() })
  container.remove()
  Reflect.deleteProperty(window, 'lcoder')
  localStorage.clear()
  document.documentElement.classList.remove('is-scrolling')
  vi.useRealTimers()
})

async function renderApp(): Promise<void> {
  await act(async () => { root.render(<App />) })
  for (let index = 0; index < 8; index += 1) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  }
}

describe('全应用滚动条按需显示', () => {
  it('元素滚动后立即显示，停止 900ms 后收起', async () => {
    await renderApp()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const box = document.createElement('div')
    document.body.append(box)

    act(() => { box.dispatchEvent(new Event('scroll')) })
    expect(box.classList.contains('is-scrolling')).toBe(true)

    act(() => { vi.advanceTimersByTime(899) })
    expect(box.classList.contains('is-scrolling')).toBe(true)

    act(() => { vi.advanceTimersByTime(1) })
    expect(box.classList.contains('is-scrolling')).toBe(false)

    box.remove()
  })

  it('连续滚动只保留一个计时器，并从最后一次滚动重新计时', async () => {
    await renderApp()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const baseline = vi.getTimerCount()
    const box = document.createElement('div')
    document.body.append(box)

    act(() => { box.dispatchEvent(new Event('scroll')) })
    act(() => { vi.advanceTimersByTime(600) })
    expect(box.classList.contains('is-scrolling')).toBe(true)

    act(() => { box.dispatchEvent(new Event('scroll')) })
    expect(vi.getTimerCount()).toBe(baseline + 1)

    act(() => { vi.advanceTimersByTime(899) })
    expect(box.classList.contains('is-scrolling')).toBe(true)

    act(() => { vi.advanceTimersByTime(1) })
    expect(box.classList.contains('is-scrolling')).toBe(false)
    expect(vi.getTimerCount()).toBe(baseline)

    box.remove()
  })

  it('文档级滚动把状态落到 documentElement', async () => {
    await renderApp()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

    act(() => { document.dispatchEvent(new Event('scroll')) })
    expect(document.documentElement.classList.contains('is-scrolling')).toBe(true)

    act(() => { vi.advanceTimersByTime(900) })
    expect(document.documentElement.classList.contains('is-scrolling')).toBe(false)
  })

  it('卸载后收起已显示的元素并解绑监听', async () => {
    await renderApp()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const box = document.createElement('div')
    document.body.append(box)

    act(() => { box.dispatchEvent(new Event('scroll')) })
    expect(box.classList.contains('is-scrolling')).toBe(true)

    act(() => { root.unmount() })
    mounted = false
    expect(box.classList.contains('is-scrolling')).toBe(false)
    expect(vi.getTimerCount()).toBe(0)

    act(() => { box.dispatchEvent(new Event('scroll')) })
    expect(box.classList.contains('is-scrolling')).toBe(false)

    box.remove()
  })
})
