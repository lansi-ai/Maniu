/** 原型测距纯几何：container / sibling 两套规则与缩放换算，不依赖 DOM。 */
import { describe, expect, it } from 'vitest'
import { computeRulerMeasurements } from '../src/prototype-ruler-geometry.ts'

describe('computeRulerMeasurements', () => {
  it('父容器模式量出四边净距与目标尺寸', () => {
    const result = computeRulerMeasurements({
      targetRect: { left: 120, top: 140, width: 200, height: 100 },
      referenceRect: { left: 100, top: 100, width: 400, height: 300 },
      mode: 'container',
      scale: 1,
    })

    expect(result.widthPx).toBe(200)
    expect(result.heightPx).toBe(100)
    // 上、右、下、左：上 40、右 180、下 160、左 20；cross 取目标中线。
    expect(result.guides).toEqual([
      { axis: 'v', start: 140, end: 100, cross: 220, px: 40 },
      { axis: 'h', start: 320, end: 500, cross: 190, px: 180 },
      { axis: 'v', start: 240, end: 400, cross: 220, px: 160 },
      { axis: 'h', start: 120, end: 100, cross: 190, px: 20 },
    ])
  })

  it('按画布缩放把屏幕差值换算成逻辑像素', () => {
    // 屏幕净距 7px：PC 0.5x 缩放下是 14 逻辑像素。
    const halfScale = computeRulerMeasurements({
      targetRect: { left: 100, top: 157, width: 100, height: 50 },
      referenceRect: { left: 100, top: 100, width: 100, height: 50 },
      mode: 'sibling',
      scale: 0.5,
    })
    expect(halfScale.guides).toEqual([{ axis: 'v', start: 157, end: 150, cross: 150, px: 14 }])
    expect(halfScale.widthPx).toBe(200)
    expect(halfScale.heightPx).toBe(100)

    // 无限画布 41%：屏幕净距 41px 与宽 82px 都换算成整数。
    const canvasScale = computeRulerMeasurements({
      targetRect: { left: 100, top: 191, width: 82, height: 41 },
      referenceRect: { left: 100, top: 100, width: 100, height: 50 },
      mode: 'sibling',
      scale: 0.41,
    })
    expect(canvasScale.widthPx).toBe(200)
    expect(canvasScale.heightPx).toBe(100)
    expect(canvasScale.guides).toEqual([{ axis: 'v', start: 191, end: 150, cross: 141, px: 100 }])
  })

  it('同层模式只在不重叠的轴上量一条净距', () => {
    const vertical = computeRulerMeasurements({
      targetRect: { left: 150, top: 164, width: 100, height: 40 },
      referenceRect: { left: 100, top: 100, width: 200, height: 50 },
      mode: 'sibling',
      scale: 1,
    })
    expect(vertical.guides).toEqual([{ axis: 'v', start: 164, end: 150, cross: 200, px: 14 }])
    expect(vertical.guides).toHaveLength(1)
    expect(vertical.widthPx).toBe(100)
    expect(vertical.heightPx).toBe(40)

    const horizontal = computeRulerMeasurements({
      targetRect: { left: 192, top: 110, width: 60, height: 40 },
      referenceRect: { left: 100, top: 100, width: 80, height: 60 },
      mode: 'sibling',
      scale: 1,
    })
    expect(horizontal.guides).toEqual([{ axis: 'h', start: 192, end: 180, cross: 130, px: 12 }])
    expect(horizontal.guides).toHaveLength(1)
  })

  it('贴边零间距不出线段，尺寸胶囊照常给出 W × H', () => {
    const touching = computeRulerMeasurements({
      targetRect: { left: 100, top: 150, width: 120, height: 80 },
      referenceRect: { left: 100, top: 100, width: 200, height: 50 },
      mode: 'sibling',
      scale: 1,
    })
    expect(touching.guides).toEqual([])
    expect(touching.widthPx).toBe(120)
    expect(touching.heightPx).toBe(80)

    const identical = computeRulerMeasurements({
      targetRect: { left: 100, top: 100, width: 120, height: 80 },
      referenceRect: { left: 100, top: 100, width: 120, height: 80 },
      mode: 'container',
      scale: 1,
    })
    // 与容器完全重合时四边净距都是 0，不画线但仍要给尺寸胶囊。
    expect(identical.guides).toEqual([])
    expect(identical.widthPx).toBe(120)
    expect(identical.heightPx).toBe(80)
  })

  it('非法 scale 回退为 1', () => {
    const base = {
      targetRect: { left: 107, top: 100, width: 193, height: 50 },
      referenceRect: { left: 100, top: 100, width: 200, height: 50 },
      mode: 'container',
    } as const

    for (const scale of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const result = computeRulerMeasurements({ ...base, scale })
      expect(result.widthPx).toBe(193)
      expect(result.heightPx).toBe(50)
      expect(result.guides).toEqual([{ axis: 'h', start: 107, end: 100, cross: 125, px: 7 }])
    }
  })
})
