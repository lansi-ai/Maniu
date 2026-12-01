/**
 * 固定像素的手机/桌面预览画框：按容器实际宽高等比缩小 iframe，避免窄栏把桌面版内容挤成截断文字。
 *
 * iframe 内部始终按固定像素排版，外层只做 CSS `scale`，因此页型里的四列图标宫格、
 * 按钮与列表文字都按设计宽度换行后再整体缩放，不会被容器宽度二次挤压。
 * 手机画框可按调用方传入的机身尺寸（含宽度滑块）实时改变排版像素。
 */

import { useEffect, useRef, useState } from 'react'
import type { CSSProperties, JSX, Ref } from 'react'

/** 画框内 iframe 的固定像素尺寸。 */
export interface PatternFrameSize {
  readonly width: number
  readonly height: number
}

/** 手机画框缺省机身尺寸：常见 390×844 机型。 */
export const DEFAULT_MOBILE_FRAME_SIZE: PatternFrameSize = { width: 390, height: 844 }

/** 画框内 iframe 的固定像素尺寸；桌面端按 1280×800（16:10）排版。 */
export const PATTERN_FRAME_SIZE = {
  mobile: DEFAULT_MOBILE_FRAME_SIZE,
  desktop: { width: 1280, height: 800 },
} as const

/** 画框设备类型。 */
export type PatternFrameDevice = keyof typeof PATTERN_FRAME_SIZE

/** 缩放模式：`fit` 保证整屏可见，`actual` 按 1:1 让外层自然滚动。 */
export type PatternFrameFitMode = 'fit' | 'actual'

/** 缩放比例下限：再窄就让舞台横向滚动，避免内容缩到不可读。 */
const MIN_SCALE = 0.5

/**
 * 由容器可用宽高求等比缩放比例；宽度与高度任一侧放不下时取更小的比例。
 * @param hostWidth - 画框所在容器的实际宽度。
 * @param hostHeight - 画框所在容器的实际高度；未布局（0）时只按宽度收敛。
 * @param frameWidth - iframe 的固定像素宽度。
 * @param frameHeight - iframe 的固定像素高度。
 * @returns 0.5 到 1 之间的比例；容器尚未布局时按 1 处理。
 */
export function patternFrameScale(
  hostWidth: number,
  hostHeight: number,
  frameWidth: number,
  frameHeight: number,
): number {
  if (hostWidth <= 0 || frameWidth <= 0) return 1
  const widthRatio = hostWidth / frameWidth
  const heightRatio = hostHeight > 0 && frameHeight > 0 ? hostHeight / frameHeight : 1
  return Math.min(1, Math.max(MIN_SCALE, Math.min(widthRatio, heightRatio)))
}

/** 固定像素预览画框属性。 */
export interface ScaledPatternFrameProps {
  readonly device: PatternFrameDevice
  /** 画框标题，同时作为 iframe 的可访问名称。 */
  readonly title: string
  /** 完整单文件 HTML，写进 iframe `srcDoc`。 */
  readonly html: string
  readonly theme: 'light' | 'dark'
  /** iframe 的测试标识；画框容器用同一标识加 `-frame`。 */
  readonly testId: string
  /** 放大预览等场景按固定像素 1:1 展示，不参与缩放。 */
  readonly fixed?: boolean | undefined
  /** 供调用方读取 iframe，例如向预览页发消息。 */
  readonly iframeRef?: Ref<HTMLIFrameElement> | undefined
  /** 追加到 iframe 的内联样式；可覆盖 `pointer-events` 等交互开关。 */
  readonly iframeStyle?: CSSProperties | undefined
  /** 手机机身尺寸；缺省 390×844，桌面画框不使用。 */
  readonly mobileSize?: PatternFrameSize | undefined
  /** 缩放模式；缺省 `fit` 保证整屏可见。 */
  readonly fitMode?: PatternFrameFitMode | undefined
  /** iframe 载入完成后的回调；用于重载后把当前页/主题再同步一次。 */
  readonly onLoad?: (() => void) | undefined
}

/**
 * 固定像素预览画框：iframe 按设计宽度排版，容器宽度或高度变化时整体等比缩放。
 * @param props - 设备、HTML、亮暗、测试标识、机身尺寸与适配模式。
 * @returns 已缩放的画框。
 */
export function ScaledPatternFrame(props: ScaledPatternFrameProps): JSX.Element {
  const frame: PatternFrameSize = props.device === 'mobile'
    ? props.mobileSize ?? PATTERN_FRAME_SIZE.mobile
    : PATTERN_FRAME_SIZE.desktop
  const hostRef = useRef<HTMLDivElement>(null)
  const [hostSize, setHostSize] = useState({ width: 0, height: 0 })
  const fixed = props.fixed === true
  const fitMode: PatternFrameFitMode = props.fitMode ?? 'fit'
  const scaled = !fixed && fitMode === 'fit'
  const scale = scaled
    ? patternFrameScale(hostSize.width, hostSize.height, frame.width, frame.height)
    : 1

  useEffect(() => {
    if (!scaled) return
    const node = hostRef.current
    if (node === null || typeof ResizeObserver === 'undefined') return
    const measure = (): void => {
      const width = node.clientWidth > 0 ? node.clientWidth : node.getBoundingClientRect().width
      const height = node.clientHeight > 0 ? node.clientHeight : node.getBoundingClientRect().height
      if (width > 0 || height > 0) setHostSize({ width, height })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => { observer.disconnect() }
  }, [scaled])

  return (
    <div
      ref={hostRef}
      className={`proto-frame proto-frame-${props.device}`}
      data-testid={`${props.testId}-frame`}
      data-device={props.device}
      data-fit-mode={fitMode}
      data-scale={scale.toFixed(4)}
    >
      <div
        className="proto-frame-canvas"
        style={{ width: `${frame.width * scale}px`, height: `${frame.height * scale}px` }}
      >
        <iframe
          ref={props.iframeRef}
          title={props.title}
          className="proto-frame-iframe"
          data-testid={props.testId}
          data-theme={props.theme}
          sandbox="allow-scripts"
          srcDoc={props.html}
          onLoad={props.onLoad}
          style={{
            width: `${frame.width}px`,
            height: `${frame.height}px`,
            transform: `translateX(-50%) scale(${scale})`,
            ...props.iframeStyle,
          }}
        />
      </div>
    </div>
  )
}
