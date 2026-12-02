/** 外观、字体、字号、字重与语言的本地偏好：读取、应用与持久化。 */

import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { isLocaleId, localeTag, type LocaleId } from './locale.ts'

/** 三态外观；system 按系统配色实时解析。 */
export const APPEARANCES = ['light', 'dark', 'system'] as const

/** 外观标识。 */
export type AppearanceId = (typeof APPEARANCES)[number]

/** 八套界面字体；不做本机字体探测，找不到时按栈内回退。 */
export const FONTS = ['system', 'modern', 'yahei', 'dengxian', 'noto', 'serif', 'kai', 'mono'] as const

/** 字体标识。 */
export type FontId = (typeof FONTS)[number]

/** 四档界面字重。 */
export const FONT_WEIGHTS = ['light', 'normal', 'medium', 'bold'] as const

/** 界面字重标识。 */
export type FontWeightId = (typeof FONT_WEIGHTS)[number]

/** 默认外观：深邃暗黑。 */
export const DEFAULT_APPEARANCE: AppearanceId = 'dark'

/** 默认字体。 */
export const DEFAULT_FONT: FontId = 'system'

/** 界面字号下限；与字号上限一起定义可调范围。 */
export const MIN_FONT_SIZE = 12

/** 界面字号上限。 */
export const MAX_FONT_SIZE = 18

/** 默认界面字号；`applyPreferences` 以它为缩放基准。 */
export const DEFAULT_FONT_SIZE = 14

/** 默认界面字重。 */
export const DEFAULT_FONT_WEIGHT: FontWeightId = 'normal'

/**
 * 字体标识对应的 CSS 字体栈。
 *
 * 预览菜单逐项用自身字体渲染；`index.css` 的 `:root[data-font='…']` 写同一组栈。
 */
export const FONT_STACKS: Readonly<Record<FontId, string>> = {
  system: '-apple-system, "SF Pro Text", "Segoe UI Variable Text", "Segoe UI", "Microsoft YaHei", system-ui, sans-serif',
  modern: '"Inter Variable", Inter, "Segoe UI Variable Text", "Segoe UI", "Microsoft YaHei", system-ui, sans-serif',
  yahei: '"Microsoft YaHei", "PingFang SC", sans-serif',
  dengxian: 'DengXian, "Microsoft YaHei", sans-serif',
  noto: '"Noto Sans SC", "Source Han Sans SC", "Microsoft YaHei", sans-serif',
  serif: '"Songti SC", SimSun, "Noto Serif SC", serif',
  kai: 'KaiTi, STKaiti, "Kaiti SC", serif',
  mono: '"Cascadia Mono", Consolas, "Courier New", monospace',
}

/** 本地存储键；只存标识，不存宿主侧设置。字段名 skin 保持与 IPC 载荷一致。 */
export const PREFERENCE_KEYS = {
  skin: 'lcoder.skin',
  font: 'lcoder.font',
  fontSize: 'lcoder.fontSize',
  fontWeight: 'lcoder.fontWeight',
  locale: 'lcoder.locale',
  welcomeSeen: 'lcoder.welcome-seen',
} as const

/** 当前偏好；skin 字段保留主进程契约名，取值是三态外观。 */
export interface Preferences {
  readonly skin: AppearanceId
  readonly font: FontId
  /** 界面字号，1 px 步进的 12–18 整数。 */
  readonly fontSize: number
  readonly fontWeight: FontWeightId
  readonly locale: LocaleId
}

/** 偏好需要的最小存储接口。 */
export interface PreferenceStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

/**
 * 判定任意值是已知外观。
 * @param value - 来自存储或调用的值。
 * @returns value 是 `AppearanceId` 时为 true。
 */
export function isAppearanceId(value: unknown): value is AppearanceId {
  return typeof value === 'string' && APPEARANCES.some(appearance => appearance === value)
}

/**
 * 判定任意值是已知字体。
 * @param value - 来自存储或调用的值。
 * @returns value 是 `FontId` 时为 true。
 */
export function isFontId(value: unknown): value is FontId {
  return typeof value === 'string' && FONTS.some(font => font === value)
}

/**
 * 判定任意值是已知界面字重。
 * @param value - 来自存储或调用的值。
 * @returns value 是 `FontWeightId` 时为 true。
 */
export function isFontWeightId(value: unknown): value is FontWeightId {
  return typeof value === 'string' && FONT_WEIGHTS.some(weight => weight === value)
}

/**
 * 判定任意值是可用的界面字号。
 * @param value - 来自存储或调用的值。
 * @returns value 是 12–18 的整数时为 true。
 */
export function isFontSize(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= MIN_FONT_SIZE && value <= MAX_FONT_SIZE
}

/**
 * 把任意值折成界面字号；无法解析时用回落值，越界时夹到 12–18。
 * @param value - 来自磁盘、存储或 IPC 的值。
 * @param fallback - 无法解析时的回落字号。
 * @returns 12–18 之间的整数字号。
 */
export function fontSizeOf(value: unknown, fallback: number = DEFAULT_FONT_SIZE): number {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, Math.round(parsed)))
}

/**
 * 取浏览器本地存储；禁用存储时返回 undefined。
 * @returns 可用存储或 undefined。
 */
export function browserStorage(): PreferenceStorage | undefined {
  try {
    return globalThis.localStorage
  } catch (error: unknown) {
    // 禁用本地存储的 WebView 在属性访问时抛 SecurityError；本次用默认偏好。
    void error
    return undefined
  }
}

/**
 * 读一次偏好；缺失、未知或读取失败时回默认值。
 * @param storage - 本地存储；不可用时传 undefined。
 * @returns 完整偏好。
 */
export function readPreferences(storage: PreferenceStorage | undefined): Preferences {
  const read = (key: string): string | null => {
    if (storage === undefined) return null
    try {
      return storage.getItem(key)
    } catch (error: unknown) {
      // 同 browserStorage：读取失败按缺失处理。
      void error
      return null
    }
  }
  const skin = read(PREFERENCE_KEYS.skin)
  const font = read(PREFERENCE_KEYS.font)
  const fontSize = read(PREFERENCE_KEYS.fontSize)
  const fontWeight = read(PREFERENCE_KEYS.fontWeight)
  const locale = read(PREFERENCE_KEYS.locale)
  return {
    skin: isAppearanceId(skin) ? skin : DEFAULT_APPEARANCE,
    font: isFontId(font) ? font : DEFAULT_FONT,
    fontSize: fontSizeOf(fontSize, DEFAULT_FONT_SIZE),
    fontWeight: isFontWeightId(fontWeight) ? fontWeight : DEFAULT_FONT_WEIGHT,
    locale: isLocaleId(locale) ? locale : 'zh',
  }
}

/**
 * 保存一个偏好；存储不可用时本次切换仍然生效。
 * @param storage - 本地存储；不可用时传 undefined。
 * @param key - 偏好键。
 * @param value - 本次选择。
 */
export function writePreference(storage: PreferenceStorage | undefined, key: string, value: string): void {
  if (storage === undefined) return
  try {
    storage.setItem(key, value)
  } catch (error: unknown) {
    // 配额满或被禁用时放弃持久化；界面已经切到新值。
    void error
  }
}

/** 记录欢迎屏已看过；下次冷启动直接进登录页。 */
export function markWelcomeSeen(storage: PreferenceStorage | undefined): void {
  writePreference(storage, PREFERENCE_KEYS.welcomeSeen, '1')
}

/**
 * 读欢迎屏是否已看过。
 * @param storage - 本地存储；不可用时视为没看过。
 * @returns 看过为 true。
 */
export function welcomeSeen(storage: PreferenceStorage | undefined): boolean {
  if (storage === undefined) return false
  try {
    return storage.getItem(PREFERENCE_KEYS.welcomeSeen) === '1'
  } catch (error: unknown) {
    void error
    return false
  }
}

/**
 * 把三态外观解析成实际生效的亮暗；system 跟随系统配色，取不到时按暗夜处理。
 * @param skin - 三态外观标识。
 * @returns 实际生效的 'light' 或 'dark'。
 */
export function resolveAppearance(skin: AppearanceId): 'light' | 'dark' {
  if (skin !== 'system') return skin
  const systemDark = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: dark)').matches
    : true
  return systemDark ? 'dark' : 'light'
}

/**
 * 把偏好写到根元素；只改 DOM，不触发持久化。
 *
 * skin 字段值保持三态原文写入 `data-skin`；实际生效主题解析 system 后落到
 * `.dark` / `.light` 类，供 Tailwind 与 HeroUI 读取。`data-theme` 保持
 * `liquid-glass` 作为惰性属性，外观由根元素上的 `dark` / `light` 类承载。
 * 字体写 `data-font`，字重写 `data-font-weight`，字号换算成页面缩放交给 Electron。
 * @param preferences - 当前偏好。
 */
export function applyPreferences(preferences: Preferences): void {
  const root = document.documentElement
  root.dataset.skin = preferences.skin
  root.dataset.font = preferences.font
  root.dataset.fontWeight = preferences.fontWeight
  // 字号用 Electron 页面缩放作用于真实视口；CSS zoom 只缩根元素，HeroUI 弹层仍按未缩放布局定位而错位。
  try {
    window.lcoder.setUiScale(preferences.fontSize / DEFAULT_FONT_SIZE)
  } catch (error: unknown) {
    // Web 构建或旧版壳没有 setUiScale：放弃缩放，其余偏好照常生效。
    void error
  }
  root.lang = localeTag(preferences.locale)
  const resolved = resolveAppearance(preferences.skin)
  root.classList.toggle('dark', resolved === 'dark')
  root.classList.toggle('light', resolved === 'light')
  root.style.colorScheme = resolved
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 把主进程下发的值折成偏好；坏字段逐项回落到本地缓存或默认值。
 * @param value - `readPreferences` 的返回值。
 * @param fallback - 读不到或字段非法时的回落值。
 * @returns 完整偏好。
 */
export function preferencesOf(value: unknown, fallback: Preferences): Preferences {
  if (!isRecord(value)) return fallback
  return {
    skin: isAppearanceId(value.skin) ? value.skin : fallback.skin,
    font: isFontId(value.font) ? value.font : fallback.font,
    fontSize: fontSizeOf(value.fontSize, fallback.fontSize),
    fontWeight: isFontWeightId(value.fontWeight) ? value.fontWeight : fallback.fontWeight,
    locale: isLocaleId(value.locale) ? value.locale : fallback.locale,
  }
}

/** 写进 localStorage 的缓存；主进程仍是权威值。 */
function cachePreferences(preferences: Preferences): void {
  const storage = browserStorage()
  writePreference(storage, PREFERENCE_KEYS.skin, preferences.skin)
  writePreference(storage, PREFERENCE_KEYS.font, preferences.font)
  writePreference(storage, PREFERENCE_KEYS.fontSize, String(preferences.fontSize))
  writePreference(storage, PREFERENCE_KEYS.fontWeight, preferences.fontWeight)
  writePreference(storage, PREFERENCE_KEYS.locale, preferences.locale)
}

let primed: Preferences | undefined

/** 偏好快照的订阅者；每个 `usePreferences()` 挂载时注册，卸载时注销。 */
const listeners = new Set<() => void>()

/** 只含偏好键的列表；storage 事件的其它键（例如欢迎屏）不影响外观。 */
const PREFERENCE_KEY_VALUES: readonly string[] = Object.values(PREFERENCE_KEYS)

/** 通知所有订阅者：模块快照已换新。 */
function notify(): void {
  for (const listener of [...listeners]) listener()
}

let storageWatched = false

/**
 * 监听跨窗口 storage：Studio 独立窗口与主窗共用 localStorage，任一窗口改完另一侧重读。
 *
 * 同一窗口内写入不会触发本窗口的 storage 事件，所以这里只处理外部改动。
 */
function watchStorage(): void {
  if (storageWatched || typeof window === 'undefined') return
  storageWatched = true
  window.addEventListener('storage', (event) => {
    if (event.key !== null && !PREFERENCE_KEY_VALUES.includes(event.key)) return
    primed = readPreferences(browserStorage())
    notify()
  })
}

/**
 * 订阅模块快照；首个订阅者到来时挂上 storage 监听，监听是幂等单例。
 * @param listener - React 的重渲染回调。
 * @returns 注销函数。
 */
function subscribePreferences(listener: () => void): () => void {
  watchStorage()
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/**
 * 偏好是否逐项相同；只比较五个外观字段，用来稳定快照对象身份。
 * @param left - 一份偏好。
 * @param right - 另一份偏好。
 * @returns 五项都相等时为 true。
 */
function samePreferences(left: Preferences, right: Preferences): boolean {
  return left.skin === right.skin && left.font === right.font && left.fontSize === right.fontSize
    && left.fontWeight === right.fontWeight && left.locale === right.locale
}

/**
 * 已就绪的偏好：启动时先取主进程，取不到再退回 localStorage 缓存。
 *
 * 每次读取都与缓存对一次：同一窗口里被直接改过的 localStorage（例如另一个视图
 * 尚未收到 storage 事件）在下次读取时生效；值没变则返回同一个对象，
 * `useSyncExternalStore` 不会自激重渲染。
 * @returns 当前偏好快照。
 */
function initialPreferences(): Preferences {
  const storage = browserStorage()
  if (storage === undefined) {
    primed ??= readPreferences(undefined)
    return primed
  }
  const stored = readPreferences(storage)
  if (primed === undefined || !samePreferences(primed, stored)) primed = stored
  return primed
}

/**
 * 启动时从主进程取一次偏好，并把结果写进本地缓存。
 *
 * 读取有 2 秒上限：IPC 不可用时不能让首屏一直空着，直接用缓存渲染。
 * @returns 主进程的偏好；失败时是本地缓存。
 */
export async function hydratePreferences(): Promise<Preferences> {
  const fallback = readPreferences(browserStorage())
  const fetched = await Promise.race([
    window.lcoder.readPreferences().catch(() => undefined),
    new Promise<undefined>(resolve => setTimeout(() => { resolve(undefined) }, 2_000)),
  ])
  const preferences = fetched === undefined ? fallback : preferencesOf(fetched, fallback)
  cachePreferences(preferences)
  primed = preferences
  notify()
  return preferences
}

/** 一项偏好：本地缓存 + 主进程落盘。 */
function persistPreference(patch: Partial<Preferences>, key: string, value: string): void {
  writePreference(browserStorage(), key, value)
  void window.lcoder.writePreferences(patch).catch(() => undefined)
}

/** 偏好读取与写入面。 */
export interface PreferencesHandle extends Preferences {
  readonly setSkin: (skin: AppearanceId) => void
  readonly setFont: (font: FontId) => void
  readonly setFontSize: (size: number) => void
  readonly setFontWeight: (weight: FontWeightId) => void
  readonly setLocale: (locale: LocaleId) => void
}

/**
 * 订阅并持久化偏好；改完立即应用到根元素。
 *
 * 所有实例共享同一份模块快照：子页面挂载时读到的就是最新值，不会把已改的主题、
 * 字号、字体或语言刷回启动时的旧值。
 * @returns 当前偏好与各个写入口。
 */
export function usePreferences(): PreferencesHandle {
  const preferences = useSyncExternalStore(subscribePreferences, initialPreferences, initialPreferences)

  useEffect(() => {
    // 应用本次渲染拿到的快照；子页面挂载时它就是最新值，不会覆盖别处刚改的偏好。
    applyPreferences(preferences)
  }, [preferences])

  useEffect(() => {
    if (preferences.skin !== 'system' || typeof window.matchMedia !== 'function') return
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = (): void => { applyPreferences(initialPreferences()) }
    media.addEventListener('change', onChange)
    return () => { media.removeEventListener('change', onChange) }
  }, [preferences.skin])

  const write = useCallback((key: string, value: string, patch: Partial<Preferences>) => {
    const next = { ...initialPreferences(), ...patch }
    primed = next
    persistPreference(patch, key, value)
    applyPreferences(next)
    notify()
  }, [])

  return {
    ...preferences,
    setSkin: useCallback((skin: AppearanceId) => { write(PREFERENCE_KEYS.skin, skin, { skin }) }, [write]),
    setFont: useCallback((font: FontId) => { write(PREFERENCE_KEYS.font, font, { font }) }, [write]),
    setFontSize: useCallback((size: number) => {
      const fontSize = fontSizeOf(size, DEFAULT_FONT_SIZE)
      write(PREFERENCE_KEYS.fontSize, String(fontSize), { fontSize })
    }, [write]),
    setFontWeight: useCallback((fontWeight: FontWeightId) => {
      write(PREFERENCE_KEYS.fontWeight, fontWeight, { fontWeight })
    }, [write]),
    setLocale: useCallback((locale: LocaleId) => { write(PREFERENCE_KEYS.locale, locale, { locale }) }, [write]),
  }
}
