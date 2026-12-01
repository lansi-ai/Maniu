// @vitest-environment jsdom
/** 偏好回落：主进程下发值坏一项时，只回落那一项；根元素按偏好写字体、字重与缩放。 */
import { describe, expect, it } from 'vitest'
import {
  applyPreferences, fontSizeOf, FONTS, isFontSize, isFontWeightId, MAX_FONT_SIZE, MIN_FONT_SIZE, preferencesOf,
  readPreferences, type PreferenceStorage,
} from '../src/prefs.ts'

const fallback = { skin: 'light', font: 'modern', fontSize: 16, fontWeight: 'medium', locale: 'en' } as const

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
  it('把字体、字重与字号缩放写到根元素', () => {
    applyPreferences({ skin: 'dark', font: 'kai', fontSize: 18, fontWeight: 'bold', locale: 'zh' })
    expect(document.documentElement.dataset.font).toBe('kai')
    expect(document.documentElement.dataset.fontWeight).toBe('bold')
    expect(document.documentElement.style.zoom).toBe(String(18 / 14))
  })

  it('默认字号 14 时缩放为 1', () => {
    applyPreferences({ skin: 'light', font: 'system', fontSize: 14, fontWeight: 'normal', locale: 'zh' })
    expect(document.documentElement.style.zoom).toBe('1')
    expect(document.documentElement.dataset.fontWeight).toBe('normal')
  })
})
