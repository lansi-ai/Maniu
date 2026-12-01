/** 偏好的回落与合并：坏字段只坏自己，未知补丁不覆盖当前选择。 */
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_DESKTOP_PREFERENCES, desktopFontSizeOf, isDesktopFont, isDesktopFontWeight, isDesktopLocale, isDesktopSkin,
  preferencePatchOf, sanitizeDesktopPreferences,
} from '../src/preferences.ts'

const DEFAULTS = {
  skin: DEFAULT_DESKTOP_PREFERENCES.skin,
  font: DEFAULT_DESKTOP_PREFERENCES.font,
  fontSize: DEFAULT_DESKTOP_PREFERENCES.fontSize,
  fontWeight: DEFAULT_DESKTOP_PREFERENCES.fontWeight,
  locale: DEFAULT_DESKTOP_PREFERENCES.locale,
  lastPickedDirectory: null,
}

describe('sanitizeDesktopPreferences', () => {
  it('完整合法值原样保留', () => {
    expect(sanitizeDesktopPreferences({
      skin: 'dark', font: 'modern', fontSize: 16, fontWeight: 'bold', locale: 'en', lastPickedDirectory: 'E:/repo',
    })).toEqual({ skin: 'dark', font: 'modern', fontSize: 16, fontWeight: 'bold', locale: 'en', lastPickedDirectory: 'E:/repo' })
  })

  it('旧文件只有 locale 时，其余字段回默认', () => {
    expect(sanitizeDesktopPreferences({ locale: 'en' }))
      .toEqual({ ...DEFAULTS, locale: 'en' })
  })

  it('旧文件缺字号与字重时回默认，不清空已有字体与外观', () => {
    expect(sanitizeDesktopPreferences({ skin: 'light', font: 'kai', locale: 'zh', lastPickedDirectory: 'E:/repo' }))
      .toEqual({ ...DEFAULTS, skin: 'light', font: 'kai', lastPickedDirectory: 'E:/repo' })
  })

  it('字号越界时夹到 12–18，无法解析时回默认', () => {
    expect(sanitizeDesktopPreferences({ fontSize: 40 }).fontSize).toBe(18)
    expect(sanitizeDesktopPreferences({ fontSize: 2 }).fontSize).toBe(12)
    expect(sanitizeDesktopPreferences({ fontSize: 15.4 }).fontSize).toBe(15)
    expect(sanitizeDesktopPreferences({ fontSize: 'big' }).fontSize).toBe(14)
  })

  it('上次目录为空串或非字符串时回 null', () => {
    expect(sanitizeDesktopPreferences({ lastPickedDirectory: '' })).toEqual(DEFAULTS)
    expect(sanitizeDesktopPreferences({ lastPickedDirectory: 42 })).toEqual(DEFAULTS)
  })

  it('坏字段只回落自己，不污染其他字段', () => {
    expect(sanitizeDesktopPreferences({
      skin: 'bogus', font: 'modern', fontSize: 18, fontWeight: 'bold', locale: 'en', lastPickedDirectory: 'E:/repo',
    })).toEqual({ skin: 'dark', font: 'modern', fontSize: 18, fontWeight: 'bold', locale: 'en', lastPickedDirectory: 'E:/repo' })
    expect(sanitizeDesktopPreferences(null)).toEqual(DEFAULTS)
    expect(sanitizeDesktopPreferences('nope')).toEqual(DEFAULTS)
  })
})

describe('preferencePatchOf', () => {
  it('只接受已知字段', () => {
    expect(preferencePatchOf({ skin: 'light', font: 'modern', fontSize: 17, fontWeight: 'medium', locale: 'en' }))
      .toEqual({ skin: 'light', font: 'modern', fontSize: 17, fontWeight: 'medium', locale: 'en' })
    expect(preferencePatchOf({ skin: 'bogus', font: 'modern' })).toEqual({ font: 'modern' })
    expect(preferencePatchOf({ extra: 'x' })).toEqual({})
    expect(preferencePatchOf(undefined)).toEqual({})
  })

  it('非法字号与字重不进补丁，避免把当前值改回默认', () => {
    expect(preferencePatchOf({ fontSize: 'big', fontWeight: 'heavy' })).toEqual({})
    expect(preferencePatchOf({ fontSize: 30 })).toEqual({ fontSize: 18 })
  })

  it('上次选择的目录只由主进程写', () => {
    expect(preferencePatchOf({ lastPickedDirectory: 'E:/repo' })).toEqual({})
  })
})

describe('validators', () => {
  it('只认已知字面量', () => {
    expect(isDesktopSkin('light')).toBe(true)
    expect(isDesktopSkin('rose')).toBe(false)
    expect(isDesktopFont('system')).toBe(true)
    expect(isDesktopFont('mono')).toBe(true)
    expect(isDesktopFont('comic')).toBe(false)
    expect(isDesktopFontWeight('bold')).toBe(true)
    expect(isDesktopFontWeight('heavy')).toBe(false)
    expect(isDesktopLocale('en')).toBe(true)
    expect(isDesktopLocale('ja')).toBe(false)
  })

  it('八种字体全部通过校验', () => {
    for (const font of ['system', 'modern', 'yahei', 'dengxian', 'noto', 'serif', 'kai', 'mono']) {
      expect(isDesktopFont(font)).toBe(true)
    }
  })

  it('desktopFontSizeOf 夹取值', () => {
    expect(desktopFontSizeOf(16)).toBe(16)
    expect(desktopFontSizeOf(100)).toBe(18)
    expect(desktopFontSizeOf(-1)).toBe(12)
    expect(desktopFontSizeOf('15')).toBe(15)
    expect(desktopFontSizeOf(null)).toBe(14)
  })
})
