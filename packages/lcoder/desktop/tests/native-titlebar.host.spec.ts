/** 主窗口原生标题栏：hidden + overlay 配置与主题切换同步。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'

interface FakeOverlay {
  readonly color?: string
  readonly symbolColor?: string
  readonly height?: number
}

interface FakeOptions {
  readonly frame?: boolean
  readonly titleBarStyle?: string
  readonly titleBarOverlay?: FakeOverlay
  readonly backgroundColor?: string
}

interface FakeWindow {
  readonly options: FakeOptions
  readonly setBackgroundColor: ReturnType<typeof vi.fn>
  readonly setTitleBarOverlay: ReturnType<typeof vi.fn>
  emit(event: string): void
  destroy(): void
}

const electron = vi.hoisted(() => {
  const listeners = new Map<string, Array<() => void>>()
  const windows: FakeWindow[] = []
  const nativeTheme = {
    shouldUseDarkColors: false,
    on: (event: string, listener: () => void): void => {
      listeners.set(event, [...(listeners.get(event) ?? []), listener])
    },
    removeListener: (event: string, listener: () => void): void => {
      listeners.set(event, (listeners.get(event) ?? []).filter(item => item !== listener))
    },
    emit: (event: string): void => { for (const listener of listeners.get(event) ?? []) listener() },
    listenerCount: (event: string): number => (listeners.get(event) ?? []).length,
    clearListeners: (): void => { listeners.clear() },
  }
  class FakeBrowserWindow implements FakeWindow {
    readonly options: FakeOptions
    readonly setBackgroundColor = vi.fn()
    readonly setTitleBarOverlay = vi.fn()
    readonly loadFile = vi.fn(async () => {})
    private readonly handlers = new Map<string, Array<() => void>>()
    private destroyed = false
    constructor(options: FakeOptions) { this.options = options; windows.push(this) }
    once(event: string, listener: () => void): void {
      this.handlers.set(event, [...(this.handlers.get(event) ?? []), listener])
    }
    on(event: string, listener: () => void): void { this.once(event, listener) }
    emit(event: string): void { for (const listener of this.handlers.get(event) ?? []) listener() }
    isDestroyed(): boolean { return this.destroyed }
    destroy(): void { this.destroyed = true }
  }
  return { windows, nativeTheme, BrowserWindow: FakeBrowserWindow, app: { isPackaged: false } }
})
vi.mock('electron', () => ({
  app: electron.app,
  BrowserWindow: electron.BrowserWindow,
  nativeTheme: electron.nativeTheme,
  WebContentsView: class FakeWebContentsView {
    readonly mounted = false
  },
}))

const { createMainWindow, syncWindowThemeBackground, titleBarOverlayOptions } = await import('../src/window.ts')

beforeEach(() => {
  electron.windows.length = 0
  electron.nativeTheme.clearListeners()
  electron.nativeTheme.shouldUseDarkColors = false
  process.env.LCODER_CLIENT_DIST = import.meta.filename
})

afterEach(() => {
  Reflect.deleteProperty(process.env, 'LCODER_CLIENT_DIST')
})

function firstWindow(): FakeWindow {
  const window = electron.windows[0]
  if (window === undefined) throw new Error('没有创建主窗口')
  return window
}

describe('titleBarOverlayOptions', () => {
  it('透明底色，符号色随外观：浅色深灰、深色浅灰，高度与标题栏一致', () => {
    expect(titleBarOverlayOptions()).toEqual({ color: '#00000000', symbolColor: '#3f3f46', height: 52 })
    electron.nativeTheme.shouldUseDarkColors = true
    expect(titleBarOverlayOptions()).toEqual({ color: '#00000000', symbolColor: '#e4e4e7', height: 52 })
  })
})

describe('createMainWindow', () => {
  it('用 hidden + overlay 替代 frame:false，保留系统最小化/最大化/关闭', () => {
    createMainWindow()
    const window = firstWindow()
    expect(window.options.frame).toBeUndefined()
    expect(window.options.titleBarStyle).toBe('hidden')
    expect(window.options.titleBarOverlay).toEqual({ color: '#00000000', symbolColor: '#3f3f46', height: 52 })
    expect(window.options.backgroundColor).toBe('#f3f6fc')
  })

  it('外观切换时同步覆盖层符号色，关窗后注销监听', () => {
    createMainWindow()
    const window = firstWindow()
    electron.nativeTheme.shouldUseDarkColors = true
    electron.nativeTheme.emit('updated')
    expect(window.setTitleBarOverlay).toHaveBeenLastCalledWith({
      color: '#00000000', symbolColor: '#e4e4e7', height: 52,
    })
    expect(window.setBackgroundColor).toHaveBeenLastCalledWith('#111111')

    window.emit('closed')
    expect(electron.nativeTheme.listenerCount('updated')).toBe(0)
  })
})

describe('syncWindowThemeBackground', () => {
  it('未开启覆盖层的窗口只改背景色，不调用 setTitleBarOverlay', () => {
    const fake = new electron.BrowserWindow({ backgroundColor: '#f3f6fc' })
    syncWindowThemeBackground(fake as unknown as BrowserWindow)
    electron.nativeTheme.shouldUseDarkColors = true
    electron.nativeTheme.emit('updated')
    expect(fake.setTitleBarOverlay).not.toHaveBeenCalled()
    expect(fake.setBackgroundColor).toHaveBeenLastCalledWith('#111111')
  })
})
