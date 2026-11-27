/** 设备预览纯计算：外框、等比缩放、横竖翻转与自定义尺寸钳制。 */
import { describe, expect, it } from 'vitest'

import {
  CUSTOM_SIZE_MAX,
  CUSTOM_SIZE_MIN,
  clampCustomSize,
  computePreviewScale,
  defaultPresetId,
  deviceFrameSize,
  flipDeviceViewport,
  presetsForDevice,
  resolveDeviceViewport,
} from '../src/prototype/device-preview.ts'

describe('设备预设', () => {
  it('手机与平板各自提供四个预设，默认分别为标准屏与 iPad Air', () => {
    expect(presetsForDevice('mobile').map(preset => `${preset.width}x${preset.height}`))
      .toEqual(['375x667', '390x844', '430x932', '360x800'])
    expect(presetsForDevice('tablet').map(preset => `${preset.width}x${preset.height}`))
      .toEqual(['744x1133', '820x1180', '1024x1366', '800x1280'])
    expect(defaultPresetId('mobile')).toBe('phone-standard')
    expect(defaultPresetId('tablet')).toBe('tablet-air')
    expect(resolveDeviceViewport('tablet', 'tablet-air', { width: 390, height: 844 }, false))
      .toEqual({ width: 820, height: 1180 })
  })

  it('设备切换后旧的预设标识回落到该设备默认尺寸', () => {
    expect(resolveDeviceViewport('tablet', 'phone-standard', { width: 390, height: 844 }, false))
      .toEqual({ width: 820, height: 1180 })
  })

  it('自定义尺寸按原值使用，翻转时互换宽高', () => {
    expect(resolveDeviceViewport('mobile', 'custom', { width: 500, height: 700 }, false))
      .toEqual({ width: 500, height: 700 })
    expect(resolveDeviceViewport('mobile', 'custom', { width: 500, height: 700 }, true))
      .toEqual({ width: 700, height: 500 })
    expect(flipDeviceViewport({ width: 820, height: 1180 })).toEqual({ width: 1180, height: 820 })
  })
})

describe('设备外框', () => {
  it('四边各 10px：宽高各加 20，状态栏与指示条不再额外增高', () => {
    expect(deviceFrameSize({ width: 390, height: 844 })).toEqual({ width: 410, height: 864 })
    expect(deviceFrameSize({ width: 820, height: 1180 })).toEqual({ width: 840, height: 1200 })
    expect(deviceFrameSize({ width: 1024, height: 1366 })).toEqual({ width: 1044, height: 1386 })
  })
})

describe('等比缩放', () => {
  it('缩放比例上限为 1，舞台再大也不放大', () => {
    expect(computePreviewScale(2000, 2000, 410, 864)).toBe(1)
  })

  it('按宽度或高度中更紧的一侧缩小', () => {
    // (800 - 32) / 410 = 1.87，高度 (900 - 48) / 864 = 0.986 → 高度受限。
    expect(computePreviewScale(800, 900, 410, 864)).toBeCloseTo(852 / 864, 6)
    // 宽度 (400 - 32) / 410 = 0.8976，高度充足 → 宽度受限。
    expect(computePreviewScale(400, 2000, 410, 864)).toBeCloseTo(368 / 410, 6)
    // 高度 (480 - 48) / 1200 = 0.36。
    expect(computePreviewScale(2000, 480, 840, 1200)).toBeCloseTo(0.36, 6)
  })

  it('舞台尚未布局或外框无效时返回 null', () => {
    expect(computePreviewScale(0, 0, 410, 864)).toBeNull()
    expect(computePreviewScale(20, 100, 410, 864)).toBeNull()
    expect(computePreviewScale(Number.NaN, 800, 410, 864)).toBeNull()
    expect(computePreviewScale(800, 900, 0, 864)).toBeNull()
  })
})

describe('自定义尺寸钳制', () => {
  it('边界值原样保留', () => {
    expect(clampCustomSize(String(CUSTOM_SIZE_MIN), 390)).toEqual({ value: 280, clamped: false })
    expect(clampCustomSize(String(CUSTOM_SIZE_MAX), 390)).toEqual({ value: 2560, clamped: false })
  })

  it('越界值钳制到 280..2560 并报告已调整', () => {
    expect(clampCustomSize('100', 390)).toEqual({ value: 280, clamped: true })
    expect(clampCustomSize('3000', 390)).toEqual({ value: 2560, clamped: true })
    expect(clampCustomSize('279', 390)).toEqual({ value: 280, clamped: true })
  })

  it('空串或非数字沿用上一次有效值', () => {
    expect(clampCustomSize('', 844)).toEqual({ value: 844, clamped: false })
    expect(clampCustomSize('abc', 844)).toEqual({ value: 844, clamped: false })
  })
})
