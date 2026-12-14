/**
 * 设备预览的纯计算：预设尺寸、外框、等比缩放、横竖翻转与自定义尺寸钳制。
 *
 * 手机与平板都按「整块内屏逻辑像素」描述，状态栏与底部指示条绝对定位覆盖在内屏之上，
 * 不额外占用高度，因此 iframe 的 CSS 视口始终等于所选 `width × height`。
 */
import type { MessageKey } from '../locale-zh.ts'

/** 顶栏可切换的预览设备；桌面端保持铺满，不套设备框。 */
export type PreviewDevice = 'desktop' | 'tablet' | 'mobile'

/** 有具体屏幕尺寸的预览设备。 */
export type SizedPreviewDevice = Exclude<PreviewDevice, 'desktop'>

/** 一块屏幕或外框的宽高，单位像素。 */
export interface DeviceViewport {
  readonly width: number
  readonly height: number
}

/** 一个内置设备尺寸预设。 */
export interface DevicePreset extends DeviceViewport {
  /** 稳定的预设标识，同时用作下拉项 key。 */
  readonly id: string
  /** 该预设属于手机还是平板。 */
  readonly device: SizedPreviewDevice
  /** 尺寸名称的词典键。 */
  readonly labelKey: MessageKey
}

/** 四边各 10px 的设备外框边框。 */
export const DEVICE_FRAME_BORDER = 10

/** 自定义尺寸允许的最小边长。 */
export const CUSTOM_SIZE_MIN = 280

/** 自定义尺寸允许的最大边长。 */
export const CUSTOM_SIZE_MAX = 2560

/** 缩放计算时为舞台左右预留的总空隙。 */
export const DEVICE_STAGE_GUTTER_WIDTH = 32

/** 缩放计算时为舞台上下预留的总空隙（含设备说明文字）。 */
export const DEVICE_STAGE_GUTTER_HEIGHT = 48

/** 自定义尺寸的固定标识。 */
export const CUSTOM_SIZE_ID = 'custom'

/** 手机与平板的全部内置尺寸。 */
export const DEVICE_PRESETS: readonly DevicePreset[] = [
  { id: 'phone-small', device: 'mobile', width: 375, height: 667, labelKey: 'prototypePage.sizePhoneSmall' },
  { id: 'phone-standard', device: 'mobile', width: 390, height: 844, labelKey: 'prototypePage.sizePhoneStandard' },
  { id: 'phone-large', device: 'mobile', width: 430, height: 932, labelKey: 'prototypePage.sizePhoneLarge' },
  { id: 'phone-tall', device: 'mobile', width: 360, height: 800, labelKey: 'prototypePage.sizePhoneTall' },
  { id: 'tablet-mini', device: 'tablet', width: 744, height: 1133, labelKey: 'prototypePage.sizeTabletMini' },
  { id: 'tablet-air', device: 'tablet', width: 820, height: 1180, labelKey: 'prototypePage.sizeTabletAir' },
  { id: 'tablet-pro', device: 'tablet', width: 1024, height: 1366, labelKey: 'prototypePage.sizeTabletPro' },
  { id: 'tablet-android', device: 'tablet', width: 800, height: 1280, labelKey: 'prototypePage.sizeTabletAndroid' },
]

/** 每台设备的默认预设：手机标准屏、平板 iPad Air。 */
const DEFAULT_PRESET_ID: Readonly<Record<SizedPreviewDevice, string>> = {
  mobile: 'phone-standard',
  tablet: 'tablet-air',
}

/**
 * 取某台设备的全部预设尺寸。
 * @param device - 手机或平板。
 * @returns 该设备的预设，顺序与下拉菜单一致。
 */
export function presetsForDevice(device: SizedPreviewDevice): readonly DevicePreset[] {
  return DEVICE_PRESETS.filter(preset => preset.device === device)
}

/**
 * 取某台设备的默认预设标识。
 * @param device - 手机或平板。
 * @returns 默认预设的稳定标识。
 */
export function defaultPresetId(device: SizedPreviewDevice): string {
  return DEFAULT_PRESET_ID[device]
}

/**
 * 解析当前选择对应的屏幕尺寸。
 *
 * 预设标识不属于该设备时回落到默认预设，避免设备切换后停留在旧的手机尺寸。
 * @param device - 手机或平板。
 * @param sizeId - 预设标识或 `custom`。
 * @param custom - 自定义尺寸；调用方负责已钳制。
 * @param flipped - 是否横竖互换。
 * @returns 实际渲染的内屏尺寸。
 */
export function resolveDeviceViewport(
  device: SizedPreviewDevice,
  sizeId: string,
  custom: DeviceViewport,
  flipped: boolean,
): DeviceViewport {
  if (sizeId === CUSTOM_SIZE_ID) return flipped ? flipDeviceViewport(custom) : custom
  const presets = presetsForDevice(device)
  const preset = presets.find(item => item.id === sizeId)
    ?? presets.find(item => item.id === defaultPresetId(device))
  const viewport = preset === undefined ? custom : { width: preset.width, height: preset.height }
  return flipped ? flipDeviceViewport(viewport) : viewport
}

/**
 * 计算设备外框尺寸：四边各 10px，因此宽高各加 20。
 * @param viewport - 内屏尺寸。
 * @returns 含边框的外框尺寸。
 */
export function deviceFrameSize(viewport: DeviceViewport): DeviceViewport {
  return {
    width: viewport.width + DEVICE_FRAME_BORDER * 2,
    height: viewport.height + DEVICE_FRAME_BORDER * 2,
  }
}

/**
 * 计算等比缩放比例，上限为 1（不放大）。
 * @param availWidth - 舞台可用宽度。
 * @param availHeight - 舞台可用高度。
 * @param frameWidth - 设备外框宽度。
 * @param frameHeight - 设备外框高度。
 * @returns 0 到 1 之间的比例；舞台尚未布局时返回 null。
 */
export function computePreviewScale(
  availWidth: number,
  availHeight: number,
  frameWidth: number,
  frameHeight: number,
): number | null {
  if (!Number.isFinite(availWidth) || !Number.isFinite(availHeight)) return null
  if (frameWidth <= 0 || frameHeight <= 0) return null
  const scale = Math.min(
    1,
    (availWidth - DEVICE_STAGE_GUTTER_WIDTH) / frameWidth,
    (availHeight - DEVICE_STAGE_GUTTER_HEIGHT) / frameHeight,
  )
  return scale > 0 ? scale : null
}

/**
 * 互换宽高，得到横屏或竖屏尺寸。
 * @param viewport - 当前内屏尺寸。
 * @returns 宽高互换后的尺寸。
 */
export function flipDeviceViewport(viewport: DeviceViewport): DeviceViewport {
  return { width: viewport.height, height: viewport.width }
}

/**
 * 钳制自定义尺寸输入。
 *
 * 空串或非数字保留上一次的有效值；越界值钳制到 280..2560 并报告已调整。
 * @param raw - 输入框原始文本。
 * @param fallback - 无法解析时沿用的有效边长。
 * @returns 生效值与是否发生了钳制。
 */
export function clampCustomSize(raw: string, fallback: number): { readonly value: number; readonly clamped: boolean } {
  const text = raw.trim()
  if (text === '') return { value: fallback, clamped: false }
  const parsed = Number(text)
  if (!Number.isFinite(parsed)) return { value: fallback, clamped: false }
  const rounded = Math.round(parsed)
  const value = Math.min(CUSTOM_SIZE_MAX, Math.max(CUSTOM_SIZE_MIN, rounded))
  return { value, clamped: value !== parsed }
}
