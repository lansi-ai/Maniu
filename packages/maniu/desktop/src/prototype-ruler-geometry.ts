/**
 * 原型画布 Alt 悬停测距的纯几何：只做屏幕矩形到逻辑像素标记的换算，
 * 不碰 DOM、不读写样式，方便单测覆盖 container / sibling 两套规则。
 */

/** 标尺方向：`h` 为水平线段（量左右间距），`v` 为垂直线段（量上下间距）。 */
export type RulerAxis = 'h' | 'v'

/** 屏幕坐标矩形；与 `DOMRect` 的 left/top/width/height 口径一致。 */
export interface RulerRect {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

/** 一条测距线段；`start`/`end` 沿轴方向，`cross` 是另一轴上的位置。 */
export interface RulerGuide {
  readonly axis: RulerAxis
  /** 线段起点（屏幕坐标，水平轴取 x，垂直轴取 y） */
  readonly start: number
  /** 线段终点（屏幕坐标） */
  readonly end: number
  /** 线段在另一轴上的位置（屏幕坐标） */
  readonly cross: number
  /** 换算后的真实 CSS 逻辑像素，恒为正整数 */
  readonly px: number
}

/** 一次测距结果：目标尺寸供 W × H 胶囊，guides 供红色线段与距离胶囊。 */
export interface RulerMeasurement {
  readonly widthPx: number
  readonly heightPx: number
  readonly guides: readonly RulerGuide[]
}

/** 屏幕像素短于 2px 的线段不画，避免端点与胶囊重叠成一团。 */
const MIN_SCREEN_SPAN = 2

/** 非法缩放（0、负数、NaN、Infinity）一律按 1 处理，宁可不缩放也不出 NaN。 */
function normalizeScale(scale: number): number {
  return Number.isFinite(scale) && scale > 0 ? scale : 1
}

/** 屏幕差值换算为逻辑像素并取整；方向由 start/end 表达，长度只看绝对值。 */
function toLogicalPixels(screenSpan: number, scale: number): number {
  const px = Math.round(Math.abs(screenSpan) / scale)
  return px > 0 ? px : 0
}

/** 目标尺寸胶囊的数值；宽高异常时回退 0，避免把 NaN 交给渲染层。 */
function toLogicalSize(screenSize: number, scale: number): number {
  const px = Math.round(screenSize / scale)
  return Number.isFinite(px) && px > 0 ? px : 0
}

/** 组装一条线段；屏幕长度不足或换算后为 0 时返回 undefined，调用方直接丢弃。 */
function guideOf(
  axis: RulerAxis,
  start: number,
  end: number,
  cross: number,
  scale: number,
): RulerGuide | undefined {
  if (Math.abs(end - start) < MIN_SCREEN_SPAN) return undefined
  const px = toLogicalPixels(end - start, scale)
  if (px <= 0) return undefined
  return { axis, start, end, cross, px }
}

/** 两矩形在某一轴上的重叠长度；不相交时为负值或 0。 */
function overlapOf(
  leftStart: number,
  leftEnd: number,
  rightStart: number,
  rightEnd: number,
): number {
  return Math.min(leftEnd, rightEnd) - Math.max(leftStart, rightStart)
}

/**
 * 父容器模式：目标相对参照容器的上/右/下/左四边净距，各生成一条线段。
 * 线段起点落在目标边上，终点落在容器边上；垂直段取目标水平中线，
 * 水平段取目标垂直中线，保证同一侧标签不互相错位。
 */
function containerGuides(target: RulerRect, reference: RulerRect, scale: number): RulerGuide[] {
  const centerX = target.left + target.width / 2
  const centerY = target.top + target.height / 2
  const referenceRight = reference.left + reference.width
  const referenceBottom = reference.top + reference.height
  const targetRight = target.left + target.width
  const targetBottom = target.top + target.height
  const guides: RulerGuide[] = []
  const push = (guide: RulerGuide | undefined): void => {
    if (guide !== undefined) guides.push(guide)
  }
  // 顺序固定为上、右、下、左，渲染层按同序叠放，测试也能按索引断言。
  push(guideOf('v', target.top, reference.top, centerX, scale))
  push(guideOf('h', targetRight, referenceRight, centerY, scale))
  push(guideOf('v', targetBottom, referenceBottom, centerX, scale))
  push(guideOf('h', target.left, reference.left, centerY, scale))
  return guides
}

/**
 * 同层模式：只在不重叠的轴上量净距；垂直排列给一条垂直段，
 * 水平排列给一条水平段，两轴都重叠说明没有可量的缝。
 */
function siblingGuides(target: RulerRect, reference: RulerRect, scale: number): RulerGuide[] {
  const targetRight = target.left + target.width
  const targetBottom = target.top + target.height
  const referenceRight = reference.left + reference.width
  const referenceBottom = reference.top + reference.height

  const xOverlap = overlapOf(target.left, targetRight, reference.left, referenceRight)
  if (xOverlap > 0) {
    const cross = (Math.max(target.left, reference.left) + Math.min(targetRight, referenceRight)) / 2
    const guide = targetBottom <= reference.top
      ? guideOf('v', targetBottom, reference.top, cross, scale)
      : referenceBottom <= target.top
        ? guideOf('v', target.top, referenceBottom, cross, scale)
        : undefined
    if (guide !== undefined) return [guide]
  }

  const yOverlap = overlapOf(target.top, targetBottom, reference.top, referenceBottom)
  if (yOverlap > 0) {
    const cross = (Math.max(target.top, reference.top) + Math.min(targetBottom, referenceBottom)) / 2
    const guide = targetRight <= reference.left
      ? guideOf('h', targetRight, reference.left, cross, scale)
      : referenceRight <= target.left
        ? guideOf('h', target.left, referenceRight, cross, scale)
        : undefined
    if (guide !== undefined) return [guide]
  }

  return []
}

/**
 * 计算一次悬停测距：W × H 恒按目标尺寸换算，guides 按模式生成。
 * @param input.targetRect - 悬停目标元素的屏幕矩形。
 * @param input.referenceRect - 参照容器或同层元素的屏幕矩形。
 * @param input.mode - `container` 量四边内距，`sibling` 量同层净距。
 * @param input.scale - 屏幕像素到逻辑像素的缩放比；非法值按 1 处理。
 * @returns 目标逻辑尺寸与待绘制的红色线段。
 */
export function computeRulerMeasurements(input: {
  readonly targetRect: RulerRect
  readonly referenceRect: RulerRect
  readonly mode: 'container' | 'sibling'
  readonly scale: number
}): RulerMeasurement {
  const scale = normalizeScale(input.scale)
  const { targetRect, referenceRect } = input
  return {
    widthPx: toLogicalSize(targetRect.width, scale),
    heightPx: toLogicalSize(targetRect.height, scale),
    guides: input.mode === 'sibling'
      ? siblingGuides(targetRect, referenceRect, scale)
      : containerGuides(targetRect, referenceRect, scale),
  }
}
