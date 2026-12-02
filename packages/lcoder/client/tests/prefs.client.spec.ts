// @vitest-environment jsdom
/** 偏好回落：主进程下发值坏一项时，只回落那一项；根元素按偏好写字体、字重，字号交给页面缩放。 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  applyPreferences, fontSizeOf, FONTS, hydratePreferences, isFontSize, isFontWeightId, MAX_FONT_SIZE, MIN_FONT_SIZE,
  preferencesOf, readPreferences, usePreferences, type PreferenceStorage, type PreferencesHandle,
} from '../src/prefs.ts'

const fallback = { skin: 'light', font: 'modern', fontSize: 16, fontWeight: 'medium', locale: 'en' } as const

const setUiScale = vi.fn()

/** 渲染端 API 的最小面；缺 setUiScale 时模拟 Web 构建或旧版壳。 */
interface ExposedApi {
  readonly setUiScale?: (factor: number) => void
  readonly readPreferences?: () => Promise<unknown>
  readonly writePreferences?: (patch: Record<string, unknown>) => Promise<unknown>
}

/** 装一份渲染端 API。 */
function exposeApi(api: ExposedApi): void {
  Object.defineProperty(window, 'lcoder', { configurable: true, value: api })
}

beforeEach(() => {
  setUiScale.mockClear()
  exposeApi({ setUiScale })
})

describe('preferencesOf', () => {
  it('主进程值合法时原样采用', () => {
    expect(preferencesOf({ skin: 'system', font: 'system', fontSize: 12, fontWeight: 'bold', locale: 'zh' }, fallback))
      .toEqual({ skin: 'system', font: 'system', fontSize: 12, fontWeight: 'bold', locale: 'zh' })
  })

  it('坏字段回落到缓存值', () => {
    expect(preferencesOf({ skin: 'bogus', font: 'system', locale: 'zh' }, fallback))
      .toEqual({ skin: 'light', font: 'system', fontSize: 16, fontWeight: 'medium', locale: 'zh' })
    expect(preferencesOf(undefined, fallback)).toEqual(fallback)
    expect(preferencesOf([], fallback)).toEqual(fallback)
  })

  it('越界字号夹到 12–18，非法字重回缓存值', () => {
    expect(preferencesOf({ fontSize: 40, fontWeight: 'heavy' }, fallback))
      .toEqual({ ...fallback, fontSize: 18 })
    expect(preferencesOf({ fontSize: 2 }, fallback)).toEqual({ ...fallback, fontSize: 12 })
    expect(preferencesOf({ fontSize: '15' }, fallback)).toEqual({ ...fallback, fontSize: 15 })
    expect(preferencesOf({ fontSize: 'big' }, fallback)).toEqual({ ...fallback, fontSize: 16 })
  })
})

describe('readPreferences', () => {
  function storageOf(entries: Readonly<Record<string, string>>): PreferenceStorage {
    return {
      getItem: key => entries[key] ?? null,
      setItem: () => undefined,
    }
  }

  it('缺省与未知值回默认', () => {
    expect(readPreferences(undefined)).toEqual({ skin: 'dark', font: 'system', fontSize: 14, fontWeight: 'normal', locale: 'zh' })
    expect(readPreferences(storageOf({ 'lcoder.skin': 'bogus', 'lcoder.font': 'modern', 'lcoder.locale': 'en' })))
      .toEqual({ skin: 'dark', font: 'modern', fontSize: 14, fontWeight: 'normal', locale: 'en' })
  })

  it('旧缓存缺字号与字重时回默认，其余字段保留', () => {
    expect(readPreferences(storageOf({ 'lcoder.font': 'mono', 'lcoder.fontSize': '18', 'lcoder.fontWeight': 'bold' })))
      .toEqual({ skin: 'dark', font: 'mono', fontSize: 18, fontWeight: 'bold', locale: 'zh' })
  })
})

describe('font validators', () => {
  it('八种字体都是已知标识', () => {
    expect([...FONTS]).toEqual(['system', 'modern', 'yahei', 'dengxian', 'noto', 'serif', 'kai', 'mono'])
  })

  it('字号只接受 12–18 的整数', () => {
    expect(isFontSize(12)).toBe(true)
    expect(isFontSize(18)).toBe(true)
    expect(isFontSize(11)).toBe(false)
    expect(isFontSize(19)).toBe(false)
    expect(isFontSize(14.5)).toBe(false)
    expect(isFontSize('14')).toBe(false)
    expect(MIN_FONT_SIZE).toBe(12)
    expect(MAX_FONT_SIZE).toBe(18)
  })

  it('字体粗细只接受四档', () => {
    expect(['light', 'normal', 'medium', 'bold'].every(isFontWeightId)).toBe(true)
    expect(isFontWeightId('heavy')).toBe(false)
  })

  it('fontSizeOf 解析并夹取值', () => {
    expect(fontSizeOf('16')).toBe(16)
    expect(fontSizeOf(30)).toBe(18)
    expect(fontSizeOf(8)).toBe(12)
    expect(fontSizeOf('nope')).toBe(14)
    expect(fontSizeOf(undefined, 15)).toBe(15)
  })
})

describe('applyPreferences', () => {
  it('把字体、字重写到根元素，字号换算成页面缩放', () => {
    applyPreferences({ skin: 'dark', font: 'kai', fontSize: 18, fontWeight: 'bold', locale: 'zh' })
    expect(document.documentElement.dataset.font).toBe('kai')
    expect(document.documentElement.dataset.fontWeight).toBe('bold')
    expect(setUiScale).toHaveBeenCalledWith(18 / 14)
    expect(document.documentElement.style.zoom).toBe('')
  })

  it('默认字号 14 时页面缩放为 1', () => {
    applyPreferences({ skin: 'light', font: 'system', fontSize: 14, fontWeight: 'normal', locale: 'zh' })
    expect(setUiScale).toHaveBeenCalledWith(1)
    expect(document.documentElement.style.zoom).toBe('')
    expect(document.documentElement.dataset.fontWeight).toBe('normal')
  })

  it('没有 setUiScale 时不抛错，其它偏好照常生效', () => {
    exposeApi({})
    expect(() => {
      applyPreferences({ skin: 'light', font: 'serif', fontSize: 16, fontWeight: 'light', locale: 'en' })
    }).not.toThrow()
    expect(document.documentElement.dataset.font).toBe('serif')
    expect(document.documentElement.dataset.fontWeight).toBe('light')
    expect(document.documentElement.lang).toBe('en')
    expect(document.documentElement.style.zoom).toBe('')
  })
})

describe('usePreferences 共享快照', () => {
  let rootA: Root
  let rootB: Root
  let containerA: HTMLDivElement
  let containerB: HTMLDivElement
  let handleA: PreferencesHandle | undefined
  let handleB: PreferencesHandle | undefined

  /** 模拟设置页：只记录偏好句柄。 */
  function PageA(): null {
    handleA = usePreferences()
    return null
  }

  /** 模拟另一个子页面：挂载时读同一份快照。 */
  function PageB(): null {
    handleB = usePreferences()
    return null
  }

  /** 取已渲染组件的句柄；没渲染算测试写错。 */
  function handleOf(handle: PreferencesHandle | undefined): PreferencesHandle {
    if (handle === undefined) throw new Error('组件还没渲染')
    return handle
  }

  beforeEach(() => {
    Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true })
    localStorage.clear()
    handleA = undefined
    handleB = undefined
    containerA = document.createElement('div')
    containerB = document.createElement('div')
    document.body.append(containerA, containerB)
    rootA = createRoot(containerA)
    rootB = createRoot(containerB)
    exposeApi({
      setUiScale,
      readPreferences: async () => ({ skin: 'dark', font: 'system', fontSize: 14, fontWeight: 'normal', locale: 'zh' }),
      writePreferences: async (patch: Record<string, unknown>) => patch,
    })
  })

  afterEach(() => {
    act(() => { rootA.unmount(); rootB.unmount() })
    containerA.remove()
    containerB.remove()
    localStorage.clear()
    document.documentElement.className = ''
    delete document.documentElement.dataset.skin
    delete document.documentElement.dataset.font
    delete document.documentElement.dataset.fontWeight
    document.documentElement.style.zoom = ''
  })

  it('hydrate 的暗色不会在 B 挂载时把 A 切的浅色刷回', async () => {
    await act(async () => { await hydratePreferences() })
    await act(async () => { rootA.render(createElement(PageA)) })
    expect(handleOf(handleA).skin).toBe('dark')
    expect(document.documentElement.classList.contains('dark')).toBe(true)

    await act(async () => { handleOf(handleA).setSkin('light') })
    expect(handleOf(handleA).skin).toBe('light')
    expect(localStorage.getItem('lcoder.skin')).toBe('light')

    await act(async () => { rootB.render(createElement(PageB)) })
    expect(handleOf(handleB).skin).toBe('light')
    expect(handleOf(handleA).skin).toBe('light')
    expect(document.documentElement.classList.contains('light')).toBe(true)
    expect(document.documentElement.classList.contains('dark')).toBe(false)
    expect(document.documentElement.dataset.skin).toBe('light')
  })
})
