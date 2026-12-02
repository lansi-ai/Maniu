/**
 * 模板预览的统一运行时：单页精调画框与资源库无限画布共用同一份文档骨架。
 *
 * 两种布局只是同一份 DOM 的两套定位规则：`single` 居中显示激活页并自然滚动，
 * `canvas` 把所有页面同时铺进泳道并叠加状态规范卡与连线。布局开关只改
 * `body[data-canvas-layout]`，不重载 iframe；`lcoder-set-layout` 消息也走同一入口。
 *
 * 零污染红线：`section[data-tpl-page-id]` 内只放 `.lcoder-phone-body` / `.lcoder-desktop-body`
 * 页面正文；画布工具条、泳道标题、SVG 连线层、演练浮层与状态卡都标
 * `data-lcoder-canvas-chrome` / `data-lcoder-overlay-node`，且不落在正文容器内。
 */

import type { Translate } from '../locale.ts'
import { SHARED_SPECIMEN_BASE_CSS, type PrototypeLibrary } from './libraries.ts'
import {
  buildPatternOverlayScript,
  PATTERN_PREVIEW_CSS,
  patternOverlayOptions,
} from './patterns.ts'

/** 画布预览态：正常、加载、弹窗、抽屉与四态提示。 */
export type TemplatePreviewState =
  | 'normal'
  | 'loading'
  | 'modal'
  | 'sheet'
  | 'success'
  | 'error'
  | 'warning'
  | 'info'

/** 预览布局：单页精调或无限画布。 */
export type TemplateCanvasLayout = 'canvas' | 'single'

/** 画布里的页面尺寸；手机端可热更新，桌面端固定 1280×800。 */
export interface TemplateCanvasMobileSize {
  readonly width: number
  readonly height: number
}

/** 手机画板缺省尺寸。 */
export const DEFAULT_CANVAS_MOBILE_SIZE: TemplateCanvasMobileSize = { width: 390, height: 844 }

/** 桌面画板的设计尺寸；画布内按比例缩放显示。 */
export const DESKTOP_CANVAS_SIZE: TemplateCanvasMobileSize = { width: 1280, height: 800 }

/** 桌面画板在画布里的显示比例。 */
const DESKTOP_CANVAS_SCALE = 0.5

/** 画布缩放范围。 */
export const CANVAS_ZOOM_MIN = 0.14
export const CANVAS_ZOOM_MAX = 1.6

/** 连线语义：页面流、弹窗/加载、成功、错误、导航与管理员端。 */
export type TemplateCanvasEdgeKind = 'flow' | 'overlay' | 'success' | 'error' | 'nav' | 'admin'

/** 状态规范卡节点 id。 */
export const CANVAS_STATE_SHEET = 'state:sheet'
export const CANVAS_STATE_MODAL = 'state:modal'
export const CANVAS_STATE_LOADING = 'state:loading'
export const CANVAS_STATE_TOASTS = 'state:toasts'

/** 画布上的一条连线；右侧「当前页跳转与反馈」也读同一份清单。 */
export interface TemplateCanvasEdge {
  readonly id: string
  readonly from: string
  readonly to: string
  readonly kind: TemplateCanvasEdgeKind
  readonly label: string
  /**
   * 触发元素在来源页内的选择器；运行时就地找按钮，把连线钉到它的右缘。
   * 只描述页面已有结构，不向页面正文注入任何属性。
   */
  readonly triggerSelector?: string
  /** 同一选择器在来源页内的序号；与 `triggerSelector` 成对出现。 */
  readonly triggerIndex?: number
}

/** 面板用的连线速览条目。 */
export interface TemplateCanvasLink {
  readonly id: string
  readonly kind: TemplateCanvasEdgeKind
  readonly label: string
  /** 目标页 id；指向状态卡时为 null。 */
  readonly targetPageId: string | null
  /** 目标状态卡对应的演练态；普通页面为 null。 */
  readonly targetState: TemplatePreviewState | null
}

/** 画布文档清单：页面顺序与连线都由构造时算好，运行时不重复推导。 */
export interface TemplateCanvasManifest {
  readonly pages: readonly {
    readonly pageId: string
    readonly pageName: string
    readonly portal: 'mobile' | 'desktop'
  }[]
  readonly edges: readonly TemplateCanvasEdge[]
}

/** 渲染一份模板画布文档的输入。 */
export interface RenderTemplateCanvasInput {
  readonly templateName: string
  readonly theme: 'light' | 'dark'
  /** 画布外壳（泳道、工具条、状态卡）的亮暗；缺省跟随页面主题。 */
  readonly stageTheme?: 'light' | 'dark' | undefined
  readonly library: PrototypeLibrary
  readonly t: Translate
  readonly pages: readonly {
    readonly pageId: string
    readonly pageName: string
    readonly portal: 'mobile' | 'desktop'
    /** 页面母版标识；用于按 pattern 推导导航目标。 */
    readonly pattern?: string | undefined
    /** 页面正文；只含页面内部结构，不带设备壳。 */
    readonly html: string
  }[]
  readonly activePageId: string
  readonly layout?: TemplateCanvasLayout | undefined
  readonly mobileSize?: TemplateCanvasMobileSize | undefined
  /** 写入 body 的初始预览态；运行时会自动演练一次。 */
  readonly previewState?: TemplatePreviewState | undefined
  readonly framed?: boolean | undefined
  readonly accentOverride?: string | undefined
}

/** 主色覆写只接受 `#rrggbb`；非法值一律忽略，避免把任意字符串写进样式。 */
const ACCENT_HEX_PATTERN = /^#[0-9a-fA-F]{6}$/

/** 转义 HTML 属性值。 */
export function escapeCanvasAttribute(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

/** 转义 HTML 文本节点。 */
function escapeCanvasText(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

/**
 * 主色覆写样式：亮暗两套同步，非法值直接忽略。
 * @param accentOverride - 可选 `#rrggbb` 主色。
 * @returns 追加到画布样式后的覆写规则；没有合法主色时为空串。
 */
export function canvasAccentOverrideCss(accentOverride: string | undefined): string {
  if (accentOverride === undefined || !ACCENT_HEX_PATTERN.test(accentOverride)) return ''
  return `
/* 模板精调：主色覆写（亮/暗同步） */
:root, [data-theme="dark"] {
  --accent: ${accentOverride};
  --accent-soft: color-mix(in srgb, ${accentOverride} 14%, transparent);
}`
}

/**
 * 单页精调壳样式：手机框与宽屏画框都内嵌进同一份文档。
 *
 * 手机页固定 390px 宽、36px 圆角、8px 深色描边并居中，不随窗口拉伸；
 * 桌面页居中且最大 1280px 宽。单页与多页模板共用这份样式。
 */
const TEMPLATE_CANVAS_CSS = `html, body { min-height: 100%; }
body { margin: 0; padding: 0; background: #eef0f4; color: var(--fg, #18181b); }
body[data-active-page] .lcoder-tpl-page { display: none; }
.lcoder-canvas-mobile {
  display: flex; align-items: flex-start; justify-content: center;
  min-height: 100vh; padding: 24px; box-sizing: border-box;
  background:
    radial-gradient(circle at 1px 1px, rgba(15, 23, 42, 0.07) 1px, transparent 0) 0 0 / 20px 20px,
    #eef0f4;
}
.lcoder-phone {
  position: relative;
  flex: 0 0 auto; display: flex; flex-direction: column;
  width: 390px; height: 844px; max-height: calc(100vh - 48px); min-height: 640px;
  border: 8px solid #18181b; border-radius: 36px; overflow: hidden;
  background: #f8fafc;
  box-shadow: 0 24px 60px -20px rgba(15, 23, 42, 0.25), 0 0 0 1px rgba(15, 23, 42, 0.08);
}
.lcoder-phone-body { position: relative; flex: 1 1 auto; min-height: 0; overflow-y: auto; background: #f8fafc; }
.lcoder-phone-body > .preview-mobile { min-height: 100%; height: 100%; }
.lcoder-canvas-desktop {
  display: flex; justify-content: center;
  min-height: 100vh; padding: 24px; box-sizing: border-box; background: #f4f4f5;
}
.lcoder-desktop {
  position: relative;
  width: 100%; max-width: 1280px; overflow: hidden;
  border-radius: 14px; border: 1px solid rgba(15, 23, 42, 0.08); background: #ffffff;
  box-shadow: 0 12px 32px -12px rgba(15, 23, 42, 0.16);
}
.lcoder-desktop-body { position: relative; min-height: calc(100vh - 48px); }
/* 预览骨架态：保留画框与导航，正文铺一层可感知的加载骨架。 */
body[data-preview-state="loading"] .lcoder-phone-body::after,
body[data-preview-state="loading"] .lcoder-desktop-body::after {
  content: ''; position: absolute; inset: 0; z-index: 6;
  background-color: var(--bg-canvas, #f8fafc);
  background-image:
    linear-gradient(90deg, var(--bg-subtle, #e4e4e7) 25%, var(--border-subtle, #d4d4d8) 50%, var(--bg-subtle, #e4e4e7) 75%),
    linear-gradient(90deg, var(--bg-subtle, #e4e4e7) 25%, var(--border-subtle, #d4d4d8) 50%, var(--bg-subtle, #e4e4e7) 75%),
    linear-gradient(90deg, var(--bg-subtle, #e4e4e7) 25%, var(--border-subtle, #d4d4d8) 50%, var(--bg-subtle, #e4e4e7) 75%);
  background-repeat: no-repeat;
  background-size: 62% 16px, 82% 12px, 82% 12px;
  background-position: 20px 24px, 20px 56px, 20px 78px;
  animation: lcoder-shimmer 1.4s linear infinite;
}`

/**
 * 嵌入模式（`framed: false`）的画布覆写：去掉 24px 灰底留白与手机外描边/大圆角、
 * 桌面外框与留白，让宿主 `ScaledPatternFrame` 成为唯一的设备画框。
 */
const TEMPLATE_UNFRAMED_CSS = `body { background: #ffffff; }
.lcoder-canvas-mobile { min-height: 100vh; padding: 0; background: transparent; }
.lcoder-phone {
  width: 100%; height: 100vh; min-height: 0; max-height: none;
  border: 0; border-radius: 0; box-shadow: none; background: transparent;
}
.lcoder-canvas-desktop { min-height: 100vh; padding: 0; background: transparent; }
.lcoder-desktop {
  max-width: none; border: 0; border-radius: 0; box-shadow: none; background: transparent;
}
.lcoder-desktop-body { min-height: 100vh; }`

/** 无限画布样式：画布工具条、泳道、画板、连线与状态规范卡。 */
const CANVAS_LAYOUT_CSS = `
/* ── 单页模式：只显示激活页，保持居中画框与自然滚动 ── */
body[data-canvas-layout="single"] .lcoder-inf-stage { position: static; min-height: 100vh; overflow: visible; background: transparent; }
body[data-canvas-layout="single"] .lcoder-inf-grid,
body[data-canvas-layout="single"] [data-lcoder-canvas-chrome],
body[data-canvas-layout="single"] [data-lcoder-overlay-node] { display: none !important; }
body[data-canvas-layout="single"] .lcoder-inf-world { position: static; transform: none !important; width: auto !important; height: auto !important; }
body[data-canvas-layout="single"] .lcoder-tpl-page[data-lcoder-board] {
  position: static !important; left: auto !important; top: auto !important; margin: 0;
  width: 100% !important; height: auto !important;
}
body[data-canvas-layout="single"] .lcoder-inf-board-head { display: none; }
body[data-canvas-layout="single"] .lcoder-inf-frame { display: contents; }
body[data-canvas-layout="single"] .lcoder-inf-scaler { width: auto !important; height: auto !important; transform: none !important; }

/* ── 单页暗夜补丁：外壳点阵底跟随程序主题，手机/宽屏画框仍跟随页面主题 ── */
body[data-stage-theme="dark"][data-canvas-layout="single"] { background: #0f1014; }
body[data-stage-theme="dark"][data-canvas-layout="single"] .lcoder-canvas-mobile,
body[data-stage-theme="dark"][data-canvas-layout="single"] .lcoder-canvas-desktop {
  background-color: #0f1014;
  background-image: radial-gradient(circle, rgba(255, 255, 255, 0.08) 1.2px, transparent 1.2px);
  background-size: 20px 20px;
}
html[data-theme="dark"] body[data-canvas-layout="single"] .lcoder-phone {
  border-color: #1e1e24; background: #141418;
  box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.14), 0 24px 60px rgba(0, 0, 0, 0.55);
}
html[data-theme="dark"] body[data-canvas-layout="single"] .lcoder-desktop {
  border-color: rgba(255, 255, 255, 0.12); background: #141418;
}

/* ── 画布模式：点阵底 + 世界层 ── */
body[data-canvas-layout="canvas"] { overflow: hidden; background: #eef0f4; }
body[data-canvas-layout="canvas"] .lcoder-canvas-mobile,
body[data-canvas-layout="canvas"] .lcoder-canvas-desktop {
  display: block; min-height: 0; height: 100%; padding: 0; background: transparent;
}
body[data-canvas-layout="canvas"] .lcoder-phone,
body[data-canvas-layout="canvas"] .lcoder-desktop {
  width: 100%; height: 100%; max-width: none; max-height: none; min-height: 0;
  border: 0; border-radius: 0; box-shadow: none; background: #f8fafc;
}
body[data-canvas-layout="canvas"] .lcoder-desktop-body { min-height: 100%; height: 100%; }
body[data-canvas-layout="canvas"] .lcoder-tpl-page { display: flex !important; }
body[data-canvas-layout="canvas"] .lcoder-tpl-page[data-lcoder-board] { position: absolute; }
body[data-canvas-layout="canvas"][data-preview-state="loading"] .lcoder-phone-body::after,
body[data-canvas-layout="canvas"][data-preview-state="loading"] .lcoder-desktop-body::after { content: none; }

.lcoder-inf-stage {
  position: fixed; inset: 0; overflow: hidden; cursor: grab;
  background: #eef0f4; color: #18181b;
}
body[data-stage-theme="dark"] .lcoder-inf-stage { background: #0f1014; color: #f4f4f5; }
.lcoder-inf-stage.is-panning { cursor: grabbing; }
.lcoder-inf-grid {
  position: absolute; inset: 0; pointer-events: none;
  background-image: radial-gradient(circle, rgba(15, 23, 42, 0.12) 1.2px, transparent 1.2px);
  background-size: 22px 22px;
}
body[data-stage-theme="dark"] .lcoder-inf-grid { background-image: radial-gradient(circle, rgba(255, 255, 255, 0.09) 1.2px, transparent 1.2px); }
.lcoder-inf-world { position: absolute; top: 0; left: 0; transform-origin: 0 0; }
.lcoder-inf-lane {
  position: absolute; display: inline-flex; align-items: center; gap: 8px;
  padding: 4px 11px; border-radius: 999px; font-size: 11.5px; font-weight: 700;
  border: 1px solid rgba(15, 23, 42, 0.14); background: rgba(255, 255, 255, 0.92); color: #18181b;
  white-space: nowrap;
}
body[data-stage-theme="dark"] .lcoder-inf-lane { border-color: #3a3a46; background: rgba(24, 24, 29, 0.9); color: #f4f4f6; }
.lcoder-inf-lane-dot { width: 8px; height: 8px; border-radius: 50%; }
.lcoder-inf-lane-dot.mobile { background: #e1251b; }
.lcoder-inf-lane-dot.desktop { background: #3b82f6; }
.lcoder-inf-lane-dot.states { background: #d97706; }
.lcoder-inf-lane-meta { color: #64748b; font-weight: 600; font-size: 10.5px; }
body[data-stage-theme="dark"] .lcoder-inf-lane-meta { color: #9898a6; }

.lcoder-tpl-page[data-lcoder-board] { display: flex; flex-direction: column; gap: 6px; }
.lcoder-inf-board-head {
  display: inline-flex; align-items: center; gap: 5px;
  width: fit-content; max-width: 100%;
  padding: 3px 9px 3px 6px; border-radius: 7px;
  border: 1px solid rgba(15, 23, 42, 0.14); background: rgba(255, 255, 255, 0.94); color: #64748b;
  font-size: 11px; cursor: grab; user-select: none; touch-action: none;
}
body[data-stage-theme="dark"] .lcoder-inf-board-head { border-color: #33333d; background: rgba(26, 26, 32, 0.94); color: #a1a1aa; }
.lcoder-inf-board-head:hover { border-color: rgba(15, 23, 42, 0.28); color: #18181b; }
body[data-stage-theme="dark"] .lcoder-inf-board-head:hover { border-color: #4a4a58; color: #f4f4f6; }
.lcoder-inf-board-head:active { cursor: grabbing; }
.lcoder-inf-board-grip { opacity: 0.6; font-weight: 700; letter-spacing: -1px; cursor: grab; }
.lcoder-inf-board-head:hover .lcoder-inf-board-grip { opacity: 1; }
.lcoder-inf-board-title { min-width: 0; font-size: 11px; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.lcoder-inf-board-idx {
  display: inline-grid; place-items: center; min-width: 16px; height: 16px; padding: 0 4px;
  border-radius: 999px; background: rgba(15, 23, 42, 0.08); color: #64748b; font-size: 10px; font-weight: 700;
}
body[data-stage-theme="dark"] .lcoder-inf-board-idx { background: rgba(255, 255, 255, 0.12); color: #a1a1aa; }
.lcoder-inf-board-meta { margin-left: auto; color: #64748b; font-size: 10px; white-space: nowrap; }
body[data-stage-theme="dark"] .lcoder-inf-board-meta { color: #9898a6; }
.lcoder-tpl-page[data-lcoder-board][data-selected="true"] .lcoder-inf-board-head { border-color: #3b82f6; color: #1d4ed8; box-shadow: 0 0 0 2px rgba(59, 130, 246, 0.24); }
body[data-stage-theme="dark"] .lcoder-tpl-page[data-lcoder-board][data-selected="true"] .lcoder-inf-board-head { color: #93c5fd; }
.lcoder-tpl-page[data-lcoder-board][data-selected="true"] .lcoder-inf-board-grip { opacity: 1; }
.lcoder-tpl-page[data-lcoder-board][data-selected="true"] .lcoder-inf-board-idx { background: #3b82f6; color: #fff; }
.lcoder-inf-frame {
  position: relative; overflow: hidden; border-radius: 22px; background: #fff;
  border: 1px solid rgba(15, 23, 42, 0.12); box-shadow: 0 16px 38px rgba(15, 23, 42, 0.18);
}
.lcoder-tpl-page[data-lcoder-board][data-portal="desktop"] .lcoder-inf-frame { border-radius: 12px; }
.lcoder-tpl-page[data-lcoder-board][data-selected="true"] .lcoder-inf-frame {
  border-color: #3b82f6; box-shadow: 0 0 0 3px rgba(59, 130, 246, 0.25), 0 16px 38px rgba(15, 23, 42, 0.2);
}
.lcoder-inf-scaler { transform-origin: 0 0; }

/* 画板内 Loading 演练层（确认后先骨架、再成功提示）。 */
.lcoder-inf-loading {
  position: absolute; inset: 0; z-index: 22; padding: 16px;
  display: flex; flex-direction: column; gap: 12px;
  background: rgba(248, 250, 252, 0.94); backdrop-filter: blur(2px);
}
[data-theme="dark"] .lcoder-inf-loading { background: rgba(20, 20, 24, 0.94); }
.lcoder-inf-loading-bar {
  height: 14px; border-radius: 8px;
  background: linear-gradient(90deg, rgba(148, 163, 184, 0.22) 25%, rgba(148, 163, 184, 0.42) 50%, rgba(148, 163, 184, 0.22) 75%);
  background-size: 200% 100%; animation: lcoder-shimmer 1.2s linear infinite;
}
.lcoder-inf-loading-bar.wide { width: 82%; }
.lcoder-inf-loading-bar.short { width: 56%; }
.lcoder-inf-spinner-pill {
  position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%);
  display: inline-flex; align-items: center; gap: 8px; padding: 8px 14px;
  border-radius: 999px; background: rgba(15, 23, 42, 0.88); color: #fff;
  font-size: 12px; font-weight: 600; box-shadow: 0 8px 24px rgba(0, 0, 0, 0.3);
}
.lcoder-inf-spinner {
  width: 14px; height: 14px; border-radius: 50%;
  border: 2px solid rgba(255, 255, 255, 0.3); border-top-color: #38bdf8;
  animation: lcoder-inf-spin 0.75s linear infinite;
}
@keyframes lcoder-inf-spin { to { transform: rotate(360deg); } }

/* SVG 连线层：走廊正交路由，画板之上；容器放行，单条连线可交互。 */
.lcoder-inf-edges { position: absolute; top: 0; left: 0; overflow: visible; pointer-events: none; z-index: 6; }
.lcoder-inf-edge { pointer-events: auto; cursor: pointer; transition: opacity 0.15s ease; }
.lcoder-inf-edge-hit { fill: none; stroke: transparent; stroke-width: 14; }
.lcoder-inf-edge-path { fill: none; stroke: #3b82f6; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; transition: stroke 0.15s, stroke-width 0.15s; }
.lcoder-inf-edge.kind-overlay .lcoder-inf-edge-path { stroke: #d97706; stroke-dasharray: 6 4; }
.lcoder-inf-edge.kind-success .lcoder-inf-edge-path { stroke: #16a34a; stroke-width: 2.2; }
.lcoder-inf-edge.kind-error .lcoder-inf-edge-path { stroke: #dc2626; stroke-dasharray: 4 4; }
.lcoder-inf-edge.kind-nav .lcoder-inf-edge-path { stroke: #64748b; stroke-dasharray: 5 5; stroke-width: 1.5; }
.lcoder-inf-edge.kind-admin .lcoder-inf-edge-path { stroke: #a855f7; }
.lcoder-inf-edge.is-soft { opacity: 0.48; }
.lcoder-inf-edge.is-dimmed { opacity: 0.1; pointer-events: none; }
.lcoder-inf-edge.is-focused .lcoder-inf-edge-path { stroke-width: 3; filter: drop-shadow(0 0 5px rgba(56, 189, 248, 0.55)); }
.lcoder-inf-edge.is-focused.kind-admin .lcoder-inf-edge-path { filter: drop-shadow(0 0 5px rgba(168, 85, 247, 0.55)); }
.lcoder-inf-edge.is-focused.kind-overlay .lcoder-inf-edge-path { filter: drop-shadow(0 0 5px rgba(217, 119, 6, 0.55)); }
.lcoder-inf-edge.is-focused.kind-success .lcoder-inf-edge-path { filter: drop-shadow(0 0 5px rgba(22, 163, 74, 0.55)); }
.lcoder-inf-edge.is-focused.kind-error .lcoder-inf-edge-path { filter: drop-shadow(0 0 5px rgba(220, 38, 38, 0.55)); }
.lcoder-inf-edge-flow {
  fill: none; stroke: #fff; stroke-width: 2; stroke-dasharray: 5 14; stroke-linecap: round;
  animation: lcoder-inf-edge-dash 1s linear infinite;
}
@keyframes lcoder-inf-edge-dash { from { stroke-dashoffset: 38; } to { stroke-dashoffset: 0; } }
.lcoder-inf-edge-dot { fill: #3b82f6; stroke: #fff; stroke-width: 2; }
.lcoder-inf-edge.kind-overlay .lcoder-inf-edge-dot { fill: #d97706; }
.lcoder-inf-edge.kind-success .lcoder-inf-edge-dot { fill: #16a34a; }
.lcoder-inf-edge.kind-error .lcoder-inf-edge-dot { fill: #dc2626; }
.lcoder-inf-edge.kind-nav .lcoder-inf-edge-dot { fill: #64748b; }
.lcoder-inf-edge.kind-admin .lcoder-inf-edge-dot { fill: #a855f7; }
.lcoder-inf-edge-label-bg { fill: #ffffff; stroke: #3b82f6; stroke-width: 1.2; }
.lcoder-inf-edge.kind-overlay .lcoder-inf-edge-label-bg { stroke: #d97706; }
.lcoder-inf-edge.kind-success .lcoder-inf-edge-label-bg { stroke: #16a34a; }
.lcoder-inf-edge.kind-error .lcoder-inf-edge-label-bg { stroke: #dc2626; }
.lcoder-inf-edge.kind-nav .lcoder-inf-edge-label-bg { stroke: #64748b; }
.lcoder-inf-edge.kind-admin .lcoder-inf-edge-label-bg { stroke: #a855f7; }
body[data-stage-theme="dark"] .lcoder-inf-edge-label-bg { fill: #14161f; }
.lcoder-inf-edge-label {
  fill: #334155; font-size: 10.5px; font-weight: 600; text-anchor: middle; dominant-baseline: central;
}
body[data-stage-theme="dark"] .lcoder-inf-edge-label { fill: #e2e8f0; }
.lcoder-tpl-page[data-lcoder-board][data-target-glow="true"] .lcoder-inf-frame {
  border-color: #38bdf8; box-shadow: 0 0 0 3px rgba(56, 189, 248, 0.32), 0 16px 38px rgba(15, 23, 42, 0.2);
}

/* 状态规范泳道卡。 */
.lcoder-inf-state {
  position: absolute; display: flex; flex-direction: column; gap: 6px;
  padding: 10px; border-radius: 14px; box-sizing: border-box;
  border: 1px dashed rgba(217, 119, 6, 0.55); background: rgba(255, 255, 255, 0.96);
  box-shadow: 0 14px 32px rgba(15, 23, 42, 0.14);
}
body[data-stage-theme="dark"] .lcoder-inf-state { background: rgba(26, 26, 32, 0.96); }
.lcoder-inf-state-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; font-size: 11px; font-weight: 700; }
.lcoder-inf-state-body { position: relative; flex: 1; border-radius: 9px; overflow: hidden; background: #f8fafc; border: 1px solid rgba(15, 23, 42, 0.08); }
body[data-stage-theme="dark"] .lcoder-inf-state-body { background: #14141a; border-color: #2e2e38; }
.lcoder-inf-state-skeleton { display: flex; flex-direction: column; gap: 7px; padding: 10px; }
.lcoder-inf-state-toasts { display: flex; flex-direction: column; gap: 5px; padding: 8px; }
.lcoder-inf-state-toast { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 4px 8px; border-radius: 8px; font-size: 10.5px; font-weight: 600; border: 1px solid; }
.lcoder-inf-state-toast.success { border-color: rgba(22, 163, 74, 0.5); background: rgba(22, 163, 74, 0.12); color: #15803d; }
.lcoder-inf-state-toast.error { border-color: rgba(220, 38, 38, 0.5); background: rgba(220, 38, 38, 0.12); color: #b91c1c; }
.lcoder-inf-state-toast.warning { border-color: rgba(217, 119, 6, 0.5); background: rgba(217, 119, 6, 0.12); color: #b45309; }
.lcoder-inf-state-toast.info { border-color: rgba(59, 130, 246, 0.5); background: rgba(59, 130, 246, 0.12); color: #1d4ed8; }
[data-theme="dark"] .lcoder-inf-state-toast.success { color: #4ade80; }
[data-theme="dark"] .lcoder-inf-state-toast.error { color: #f87171; }
[data-theme="dark"] .lcoder-inf-state-toast.warning { color: #fbbf24; }
[data-theme="dark"] .lcoder-inf-state-toast.info { color: #93c5fd; }
.lcoder-inf-state-sheet {
  position: absolute; left: 8px; right: 8px; bottom: 0; padding: 10px;
  border-radius: 10px 10px 0 0; background: #fff; border: 1px solid rgba(15, 23, 42, 0.1);
  box-shadow: 0 -8px 20px rgba(15, 23, 42, 0.12); font-size: 10px; display: flex; flex-direction: column; gap: 5px;
}
[data-theme="dark"] .lcoder-inf-state-sheet { background: #1e1e26; border-color: #32323e; }
.lcoder-inf-state-sheet b { font-size: 11px; }
.lcoder-inf-state-modal {
  position: absolute; inset: 16px; display: flex; flex-direction: column; gap: 6px; justify-content: center;
  padding: 10px; border-radius: 10px; background: #fff; border: 1px solid rgba(15, 23, 42, 0.1);
  box-shadow: 0 12px 26px rgba(15, 23, 42, 0.2); font-size: 10px;
}
[data-theme="dark"] .lcoder-inf-state-modal { background: #1e1e26; border-color: #32323e; }
.lcoder-inf-state-actions { display: flex; gap: 5px; }
.lcoder-inf-state-actions span { flex: 1; text-align: center; padding: 3px 0; border-radius: 6px; background: rgba(15, 23, 42, 0.08); font-size: 10px; }
.lcoder-inf-state-actions span.primary { background: #3b82f6; color: #fff; }

/* 悬浮工具条：顶部当前页与底部缩放、连线开关。 */
.lcoder-inf-float, .lcoder-inf-bar {
  position: absolute; z-index: 10; display: inline-flex; align-items: center; gap: 4px;
  border-radius: 999px; border: 1px solid rgba(15, 23, 42, 0.16);
  background: rgba(255, 255, 255, 0.94); color: #334155;
  box-shadow: 0 8px 22px rgba(15, 23, 42, 0.14); backdrop-filter: blur(8px);
  font-size: 11px; white-space: nowrap;
}
body[data-stage-theme="dark"] .lcoder-inf-float, body[data-stage-theme="dark"] .lcoder-inf-bar {
  border-color: #3a3a46; background: rgba(20, 20, 25, 0.9); color: #cbd5e1;
}
.lcoder-inf-float { top: 10px; left: 12px; padding: 4px 11px; max-width: calc(100% - 24px); }
/* 嵌入资源库时宿主已有一枚悬浮标识，画布内不再重复。 */
body[data-framed="false"][data-canvas-layout="canvas"] .lcoder-inf-float { display: none; }
.lcoder-inf-float strong { color: #0f172a; font-weight: 700; overflow: hidden; text-overflow: ellipsis; }
body[data-stage-theme="dark"] .lcoder-inf-float strong { color: #fafafa; }
.lcoder-inf-float span { color: #64748b; font-size: 10.5px; }
body[data-stage-theme="dark"] .lcoder-inf-float span { color: #9898a6; }
.lcoder-inf-bar { bottom: 12px; left: 50%; transform: translateX(-50%); padding: 4px 7px; max-width: calc(100% - 16px); flex-wrap: nowrap; }
/* 工具条全面图标化：26px 圆形图标键，保留缩小 / 缩放读数 / 放大三段。 */
.lcoder-inf-icon {
  position: relative; display: inline-flex; align-items: center; justify-content: center;
  width: 26px; height: 26px; padding: 0; border: 1px solid transparent; border-radius: 999px;
  background: transparent; color: inherit; cursor: pointer;
}
.lcoder-inf-icon:hover { background: rgba(15, 23, 42, 0.08); }
body[data-stage-theme="dark"] .lcoder-inf-icon:hover { background: rgba(255, 255, 255, 0.1); }
.lcoder-inf-icon.is-on { background: rgba(59, 130, 246, 0.16); color: #1d4ed8; border-color: rgba(59, 130, 246, 0.35); }
body[data-stage-theme="dark"] .lcoder-inf-icon.is-on { color: #93c5fd; }
.lcoder-inf-icon svg { width: 14px; height: 14px; stroke: currentColor; fill: none; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
.lcoder-inf-pill {
  padding: 3px 8px; border: 0; border-radius: 999px; background: transparent;
  color: inherit; font: inherit; font-size: 11px; font-weight: 600; cursor: pointer;
}
.lcoder-inf-pill:hover { background: rgba(15, 23, 42, 0.08); }
body[data-stage-theme="dark"] .lcoder-inf-pill:hover { background: rgba(255, 255, 255, 0.1); }
.lcoder-inf-pill.is-on { background: rgba(59, 130, 246, 0.16); color: #1d4ed8; }
body[data-stage-theme="dark"] .lcoder-inf-pill.is-on { color: #93c5fd; }
/* 底部工具条 Tooltip 一律向上弹；首尾两枚改贴边对齐，1100 宽也不越界。 */
.lcoder-inf-bar [data-tip] { position: relative; }
.lcoder-inf-bar [data-tip]:hover::after,
.lcoder-inf-bar [data-tip]:focus-visible::after {
  content: attr(data-tip);
  position: absolute; bottom: calc(100% + 8px); left: 50%; transform: translateX(-50%);
  z-index: 20; padding: 3px 8px; border: 1px solid rgba(15, 23, 42, 0.16); border-radius: 6px;
  background: rgba(255, 255, 255, 0.98); color: #0f172a; font-size: 11px; font-weight: 500;
  line-height: 1.4; white-space: nowrap; box-shadow: 0 6px 18px rgba(15, 23, 42, 0.24);
  pointer-events: none;
}
.lcoder-inf-bar [data-tip-align="start"]:hover::after,
.lcoder-inf-bar [data-tip-align="start"]:focus-visible::after { left: 0; transform: none; }
.lcoder-inf-bar [data-tip-align="end"]:hover::after,
.lcoder-inf-bar [data-tip-align="end"]:focus-visible::after { left: auto; right: 0; transform: none; }
body[data-stage-theme="dark"] .lcoder-inf-bar [data-tip]:hover::after,
body[data-stage-theme="dark"] .lcoder-inf-bar [data-tip]:focus-visible::after {
  border-color: #3a3a46; background: #1f1f27; color: #fafafa;
}
.lcoder-inf-label { padding: 0 4px; color: #64748b; font-size: 10.5px; }
body[data-stage-theme="dark"] .lcoder-inf-label { color: #9898a6; }
.lcoder-inf-sep { width: 1px; height: 14px; margin: 0 2px; background: rgba(15, 23, 42, 0.18); }
body[data-stage-theme="dark"] .lcoder-inf-sep { background: #3a3a46; }
.lcoder-inf-zoom { min-width: 36px; text-align: center; color: #0f172a; font-weight: 700; font-variant-numeric: tabular-nums; }
body[data-stage-theme="dark"] .lcoder-inf-zoom { color: #fafafa; }

/* 窄窗口（1100×660）压缩工具条，保证不换行不溢出。 */
@media (max-width: 980px) {
  .lcoder-inf-bar .lcoder-inf-label { display: none; }
  .lcoder-inf-float { max-width: calc(100% - 24px); }
}
@media (max-width: 860px) {
  .lcoder-inf-float { display: none; }
  .lcoder-inf-pill { padding: 3px 5px; font-size: 10px; }
  .lcoder-inf-bar { gap: 2px; padding: 3px 5px; }
  .lcoder-inf-sep { margin: 0; }
  .lcoder-inf-icon { width: 24px; height: 24px; }
}
@keyframes lcoder-shimmer { from { background-position: 200% 0; } to { background-position: -200% 0; } }
`

/** 状态卡标题与提示文案全部走词典；只作视觉规范展板，不再挂演练按钮。 */
function stateCardsHtml(t: Translate): string {
  const sheetLabel = escapeCanvasText(t('protoPattern.sheet.title'))
  const sheetHint = escapeCanvasText(t('protoPattern.sheet.subtitle'))
  const sheetPrimary = escapeCanvasText(t('protoPattern.sheet.primary'))
  const sheetSecondary = escapeCanvasText(t('protoPattern.sheet.secondary'))
  const modalTitle = escapeCanvasText(t('protoPattern.overlay.confirmTitle'))
  const modalHint = escapeCanvasText(t('protoPattern.overlay.confirmSubtitle'))
  const modalPrimary = escapeCanvasText(t('protoPattern.overlay.confirmPrimary'))
  const modalSecondary = escapeCanvasText(t('protoPattern.overlay.confirmSecondary'))
  const submitting = escapeCanvasText(t('protoPattern.overlay.loading'))
  const toastSuccess = escapeCanvasText(t('protoPattern.toast.success'))
  const toastError = escapeCanvasText(t('protoPattern.toast.error'))
  const toastWarning = escapeCanvasText(t('protoPattern.toast.warning'))
  const toastInfo = escapeCanvasText(t('protoPattern.toast.info'))
  return `<div class="lcoder-inf-states" data-lcoder-canvas-chrome>
  <article class="lcoder-inf-state" data-lcoder-overlay-node data-state-id="${CANVAS_STATE_SHEET}" data-state-kind="sheet" data-state-width="300" data-state-height="250">
    <header class="lcoder-inf-state-head"><span>${escapeCanvasText(t('protoTpl.canvas.stateSheet'))}</span></header>
    <div class="lcoder-inf-state-body">
      <div class="lcoder-inf-state-skeleton"><div class="lcoder-inf-loading-bar"></div><div class="lcoder-inf-loading-bar wide"></div><div class="lcoder-inf-loading-bar short"></div></div>
      <div class="lcoder-inf-state-sheet"><b>${sheetLabel}</b><span>${sheetHint}</span><div class="lcoder-inf-state-actions"><span>${sheetSecondary}</span><span class="primary">${sheetPrimary}</span></div></div>
    </div>
  </article>
  <article class="lcoder-inf-state" data-lcoder-overlay-node data-state-id="${CANVAS_STATE_MODAL}" data-state-kind="modal" data-state-width="300" data-state-height="250">
    <header class="lcoder-inf-state-head"><span>${escapeCanvasText(t('protoTpl.canvas.stateModal'))}</span></header>
    <div class="lcoder-inf-state-body" style="background: rgba(15, 23, 42, 0.08);">
      <div class="lcoder-inf-state-modal"><b>${modalTitle}</b><span>${modalHint}</span><div class="lcoder-inf-state-actions"><span>${modalSecondary}</span><span class="primary">${modalPrimary}</span></div></div>
    </div>
  </article>
  <article class="lcoder-inf-state" data-lcoder-overlay-node data-state-id="${CANVAS_STATE_LOADING}" data-state-kind="loading" data-state-width="300" data-state-height="250">
    <header class="lcoder-inf-state-head"><span>${escapeCanvasText(t('protoTpl.canvas.stateLoading'))}</span></header>
    <div class="lcoder-inf-state-body">
      <div class="lcoder-inf-state-skeleton"><div class="lcoder-inf-loading-bar wide"></div><div class="lcoder-inf-loading-bar"></div><div class="lcoder-inf-loading-bar short"></div><div class="lcoder-inf-loading-bar wide"></div></div>
      <div class="lcoder-inf-spinner-pill"><span class="lcoder-inf-spinner"></span>${submitting}</div>
    </div>
  </article>
  <article class="lcoder-inf-state" data-lcoder-overlay-node data-state-id="${CANVAS_STATE_TOASTS}" data-state-kind="toasts" data-state-width="340" data-state-height="250">
    <header class="lcoder-inf-state-head"><span>${escapeCanvasText(t('protoTpl.canvas.stateToasts'))}</span></header>
    <div class="lcoder-inf-state-body">
      <div class="lcoder-inf-state-toasts">
        <div class="lcoder-inf-state-toast success"><span>${toastSuccess}</span></div>
        <div class="lcoder-inf-state-toast error"><span>${toastError}</span></div>
        <div class="lcoder-inf-state-toast warning"><span>${toastWarning}</span></div>
        <div class="lcoder-inf-state-toast info"><span>${toastInfo}</span></div>
      </div>
    </div>
  </article>
</div>`
}

/** 连接提示词抽取用的属性名；顺序即优先级。 */
const CANVAS_GO_ATTRIBUTES = ['data-go-page', 'data-nav-page', 'data-page'] as const

/** 页面跳转触发元素。 */
const CANVAS_LINK_SELECTOR = '[data-go-page], [data-nav-page], [data-page], a[href^="#tpl-page-"]'

/** 公共导航元素；没有显式目标时按文案或序号落到同端页面。 */
const CANVAS_NAV_SELECTOR = '.preview-tabbar button, .preview-side .preview-nav, .tabbar button, [role="tablist"] button, [data-sidebar-nav]'

/** 表单主提交按钮；只有表单提交才演练状态卡，避免每个主按钮都生成状态网。 */
const CANVAS_SUBMIT_SELECTOR = 'form button[type="submit"], form .ui-btn-primary'

/** 稳定的业务按钮类名：`is-*` 是运行时状态类，不能进选择器。 */
const CANVAS_STABLE_CLASS = /^(?!is-)[A-Za-z_][\w-]*$/u

/** 内置模板没有显式跳转时的兜底起点：页内第一个业务按钮。 */
const CANVAS_FALLBACK_TRIGGER_SELECTOR = '.ui-media-card button, .ui-btn-primary, .ui-btn-secondary, .ui-quick-entry, tbody button'

/** 连线锚点：触发元素的选择器与页内序号。 */
interface CanvasTriggerAnchor {
  readonly selector: string
  readonly index: number
}

/**
 * 触发元素在页面内的可复现选择器：只依赖已有属性与稳定类名。
 * @param element - 页面里的触发元素。
 * @returns 可在画板正文里重新命中的 CSS 选择器。
 */
function canvasTriggerSelector(element: Element): string {
  for (const attribute of CANVAS_GO_ATTRIBUTES) {
    if (element.hasAttribute(attribute)) return `[${attribute}]`
  }
  if (element.hasAttribute('data-open-sheet')) return '[data-open-sheet]'
  if (element.hasAttribute('data-open-modal')) return '[data-open-modal]'
  if (element instanceof HTMLAnchorElement) return 'a[href^="#tpl-page-"]'
  const tag = element.tagName.toLowerCase()
  const classes = [...element.classList].filter(name => CANVAS_STABLE_CLASS.test(name))
  return classes.length === 0 ? tag : `${tag}.${classes.join('.')}`
}

/**
 * 生成触发锚点：选择器与页内序号成对，运行时用同一份选择器找回按钮。
 * @param scope - 页面正文根节点。
 * @param element - 触发元素。
 * @returns 选择器与序号。
 */
function canvasTriggerAnchor(scope: ParentNode, element: Element): CanvasTriggerAnchor {
  const selector = canvasTriggerSelector(element)
  const index = [...scope.querySelectorAll(selector)].indexOf(element)
  return { selector, index: index < 0 ? 0 : index }
}

/** 归一化页面名与导航文案：去空白后比较包含关系。 */
function normalizeCanvasName(value: string | null | undefined): string {
  return (value ?? '').replace(/\s+/gu, '').trim()
}

/**
 * 把一个跳转目标解析成页面 id：先同端、再全量，逐级放宽到包含匹配。
 * @param raw - 属性值、锚点或导航文案。
 * @param pages - 文档里的页面清单。
 * @param portal - 来源页所属端。
 * @returns 目标页 id，或 null。
 */
function resolveCanvasTarget(
  raw: string,
  pages: RenderTemplateCanvasInput['pages'],
  portal: 'mobile' | 'desktop',
): string | null {
  const wanted = raw.trim()
  if (wanted === '') return null
  const normalized = normalizeCanvasName(wanted)
  const ordered = [...pages].sort((left, right) => {
    const leftSame = left.portal === portal ? 0 : 1
    const rightSame = right.portal === portal ? 0 : 1
    return leftSame - rightSame
  })
  const exact = ordered.find(page => page.pageId === wanted)
  if (exact !== undefined) return exact.pageId
  const byName = ordered.find(page => normalizeCanvasName(page.pageName) === normalized)
  if (byName !== undefined) return byName.pageId
  if (normalized === '') return null
  const fuzzy = ordered.find((page) => {
    const name = normalizeCanvasName(page.pageName)
    return name !== '' && (name.includes(normalized) || normalized.includes(name))
  })
  return fuzzy?.pageId ?? null
}

/** 触发元素的可见文案；取不到时退回子节点文本。 */
function canvasTriggerText(element: Element): string {
  return element.textContent.replace(/\s+/gu, ' ').trim()
}

/**
 * 无显式目标的底部/侧栏导航按位置与母版推导目标：首个导航回首页，
 * 末个回个人中心或最后一页，中间按列表/记录/详情页型就近匹配。
 * @param samePortal - 同端页面。
 * @param navIndex - 导航项在同类导航中的序号。
 * @param navCount - 同类导航总数。
 * @returns 目标页，推导不到时返回 undefined。
 */
function inferNavPage(
  samePortal: RenderTemplateCanvasInput['pages'],
  navIndex: number,
  navCount: number,
): RenderTemplateCanvasInput['pages'][number] | undefined {
  if (navIndex < 0 || samePortal.length === 0) return undefined
  if (navIndex === 0) return samePortal[0]
  if (navIndex === navCount - 1) {
    return samePortal.find(page => /profile-grid|settings/iu.test(page.pattern ?? '')) ?? samePortal.at(-1)
  }
  if (navIndex === 1) {
    return samePortal.find(page => /card-grid|record-list|master-detail|crud-table/iu.test(page.pattern ?? ''))
      ?? samePortal[1]
  }
  if (navIndex === 2) {
    return samePortal.find(page => /record-list|detail|master-detail/iu.test(page.pattern ?? ''))
      ?? samePortal[Math.min(navIndex, samePortal.length - 1)]
  }
  return samePortal[Math.min(navIndex, samePortal.length - 1)]
}

/**
 * 计算一套模板的默认跳转与反馈连线。
 *
 * 已标注 `data-go-page` 等属性的元素优先；普通底部/侧栏导航按文案或同端页序解析。
 * 每条连线都记录触发元素的选择器与序号，运行时可把线钉到按钮右缘，而不是画板角。
 * 只有表单提交才演练 Loading 与四态提示；单个主按钮不再衍生状态网。
 * 没有任何跳转的页面（只有导航项也算）按同端页序连到下一页，并优先绑定页内第一个业务按钮。
 * 状态卡自带固定闭环：Sheet/Modal 确认成功、Loading 成功与失败。
 * @param pages - 文档页面。
 * @param t - 取词函数。
 * @returns 去重后的连线清单。
 */
export function collectTemplateCanvasEdges(
  pages: RenderTemplateCanvasInput['pages'],
  t: Translate,
): readonly TemplateCanvasEdge[] {
  const edges: TemplateCanvasEdge[] = []
  const seen = new Set<string>()
  const add = (
    from: string,
    to: string,
    kind: TemplateCanvasEdgeKind,
    label: string,
    trigger?: CanvasTriggerAnchor,
  ): void => {
    if (from === to) return
    const key = `${from}|${to}|${kind}`
    if (seen.has(key)) return
    seen.add(key)
    edges.push({
      id: `edge-${String(edges.length + 1)}`,
      from,
      to,
      kind,
      label,
      ...(trigger === undefined ? {} : { triggerSelector: trigger.selector, triggerIndex: trigger.index }),
    })
  }
  const parser = typeof DOMParser === 'undefined' ? null : new DOMParser()

  for (const page of pages) {
    if (parser === null) continue
    const document = parser.parseFromString(page.html, 'text/html')
    const scope = document.body
    const samePortal = pages.filter(item => item.portal === page.portal)
    const index = samePortal.findIndex(item => item.pageId === page.pageId)

    const sheetTrigger = scope.querySelector('[data-open-sheet]')
    if (sheetTrigger !== null) {
      add(page.pageId, CANVAS_STATE_SHEET, 'overlay', t('protoTpl.canvas.edgeSheet'), canvasTriggerAnchor(scope, sheetTrigger))
    }
    const modalTrigger = scope.querySelector('[data-open-modal]')
    if (modalTrigger !== null) {
      add(page.pageId, CANVAS_STATE_MODAL, 'overlay', t('protoTpl.canvas.edgeModal'), canvasTriggerAnchor(scope, modalTrigger))
    }
    const submitTrigger = scope.querySelector(CANVAS_SUBMIT_SELECTOR)
    if (submitTrigger !== null) {
      const submitAnchor = canvasTriggerAnchor(scope, submitTrigger)
      add(page.pageId, CANVAS_STATE_LOADING, 'overlay', t('protoTpl.canvas.edgeSubmit'), submitAnchor)
      add(page.pageId, CANVAS_STATE_TOASTS, 'success', t('protoTpl.canvas.edgeSuccess'), submitAnchor)
      add(page.pageId, CANVAS_STATE_TOASTS, 'error', t('protoTpl.canvas.edgeError'), submitAnchor)
    }

    let explicitCount = 0
    const triggers = [...scope.querySelectorAll(`${CANVAS_LINK_SELECTOR}, ${CANVAS_NAV_SELECTOR}`)]
    const navTriggers = triggers.filter(trigger => trigger.matches(CANVAS_NAV_SELECTOR))
    for (const trigger of triggers) {
      let target: string | null = null
      let navigational = false
      for (const attribute of CANVAS_GO_ATTRIBUTES) {
        const value = trigger.getAttribute(attribute)
        if (value !== null && value !== '') {
          target = resolveCanvasTarget(value, pages, page.portal)
          break
        }
      }
      if (target === null && trigger instanceof HTMLAnchorElement) {
        const href = trigger.getAttribute('href') ?? ''
        if (href.startsWith('#tpl-page-')) {
          target = resolveCanvasTarget(href.slice(1), pages, page.portal)
        }
      }
      if (target === null) {
        const text = canvasTriggerText(trigger)
        if (text !== '') target = resolveCanvasTarget(text, pages, page.portal)
      }
      if (target === null) {
        const navPosition = navTriggers.indexOf(trigger)
        const inferred = inferNavPage(samePortal, navPosition, navTriggers.length)
        if (inferred !== undefined) {
          target = inferred.pageId
          navigational = true
        }
      }
      if (target === null || target === page.pageId) continue
      const hasExplicit = CANVAS_GO_ATTRIBUTES.some((attribute) => {
        const value = trigger.getAttribute(attribute)
        return value !== null && value !== ''
      }) || (trigger instanceof HTMLAnchorElement
        && (trigger.getAttribute('href') ?? '').startsWith('#tpl-page-'))
      const kind: TemplateCanvasEdgeKind = hasExplicit
        ? (page.portal === 'desktop' ? 'admin' : 'flow')
        : navigational || trigger.matches(CANVAS_NAV_SELECTOR) ? 'nav' : 'flow'
      const label = canvasTriggerText(trigger) === ''
        ? t('protoTpl.canvas.edgeContinue')
        : canvasTriggerText(trigger)
      add(page.pageId, target, kind, label, canvasTriggerAnchor(scope, trigger))
      // 公共导航不算业务跳转：内置模板仍要有一条按页序的兜底业务线。
      if (kind !== 'nav') explicitCount += 1
    }

    if (explicitCount === 0 && index >= 0) {
      const next = samePortal[(index + 1) % samePortal.length]
      if (next !== undefined && next.pageId !== page.pageId) {
        const fallback = scope.querySelector(CANVAS_FALLBACK_TRIGGER_SELECTOR)
        add(
          page.pageId,
          next.pageId,
          page.portal === 'desktop' ? 'admin' : 'flow',
          t('protoTpl.canvas.edgeContinue'),
          fallback === null ? undefined : canvasTriggerAnchor(scope, fallback),
        )
      }
    }
  }

  add(CANVAS_STATE_SHEET, CANVAS_STATE_TOASTS, 'success', t('protoTpl.canvas.edgeSheetConfirm'))
  add(CANVAS_STATE_MODAL, CANVAS_STATE_TOASTS, 'success', t('protoTpl.canvas.edgeModalConfirm'))
  add(CANVAS_STATE_LOADING, CANVAS_STATE_TOASTS, 'success', t('protoTpl.canvas.edgeLoaded'))
  add(CANVAS_STATE_LOADING, CANVAS_STATE_TOASTS, 'error', t('protoTpl.canvas.edgeFailed'))
  return edges
}

/**
 * 把连线折成面板速览条目：页面目标带 pageId，状态目标带对应演练态。
 * @param edges - 画布连线。
 * @returns 面板可直接渲染的条目。
 */
export function templateCanvasLinks(edges: readonly TemplateCanvasEdge[]): readonly TemplateCanvasLink[] {
  return edges.map((edge) => {
    const state = stateIdToPreview(edge.to, edge.kind)
    return {
      id: edge.id,
      kind: edge.kind,
      label: edge.label,
      targetPageId: edge.to.startsWith('state:') ? null : edge.to,
      targetState: state,
    }
  })
}

/** 状态卡目标 → 演练态；toasts 卡按连线语义取四态之一。 */
function stateIdToPreview(target: string, kind: TemplateCanvasEdgeKind): TemplatePreviewState | null {
  if (target === CANVAS_STATE_SHEET) return 'sheet'
  if (target === CANVAS_STATE_MODAL) return 'modal'
  if (target === CANVAS_STATE_LOADING) return 'loading'
  if (target === CANVAS_STATE_TOASTS) return kind === 'error' ? 'error' : 'success'
  return null
}

/** 把一页正文包进手机框或宽屏画框，再套上画板外框。 */
function pageSectionHtml(
  page: RenderTemplateCanvasInput['pages'][number],
  index: number,
  mobileSize: TemplateCanvasMobileSize,
  t: Translate,
): string {
  const desktop = page.portal === 'desktop'
  const naturalWidth = desktop ? DESKTOP_CANVAS_SIZE.width : mobileSize.width
  const naturalHeight = desktop ? DESKTOP_CANVAS_SIZE.height : mobileSize.height
  const cellScale = desktop ? DESKTOP_CANVAS_SCALE : 1
  const frameWidth = Math.round(naturalWidth * cellScale)
  const frameHeight = Math.round(naturalHeight * cellScale)
  const attributes = [
    'class="lcoder-tpl-page"',
    'data-lcoder-board="true"',
    `data-tpl-page-id="${escapeCanvasAttribute(page.pageId)}"`,
    `data-tpl-page-name="${escapeCanvasAttribute(page.pageName)}"`,
    `data-tpl-portal="${page.portal}"`,
    `data-portal="${page.portal}"`,
    `data-frame-width="${String(naturalWidth)}"`,
    `data-frame-height="${String(naturalHeight)}"`,
  ].join(' ')
  const canvas = desktop
    ? `<div class="lcoder-canvas lcoder-canvas-desktop"><div class="lcoder-desktop"><div class="lcoder-desktop-body">${page.html}</div></div></div>`
    : `<div class="lcoder-canvas lcoder-canvas-mobile"><div class="lcoder-phone"><div class="lcoder-phone-body">${page.html}</div></div></div>`
  return `<section ${attributes}>
  <header class="lcoder-inf-board-head" data-lcoder-canvas-chrome title="${escapeCanvasAttribute(t('protoTpl.canvas.boardDragHint'))}"><span class="lcoder-inf-board-grip" aria-hidden="true">⋮⋮</span><span class="lcoder-inf-board-idx">${String(index + 1)}</span><span class="lcoder-inf-board-title">${escapeCanvasText(page.pageName)}</span><span class="lcoder-inf-board-meta" data-lcoder-board-meta>${desktop ? '1280×800' : `${String(mobileSize.width)}×${String(mobileSize.height)}`}</span></header>
  <div class="lcoder-inf-frame" style="width:${String(frameWidth)}px;height:${String(frameHeight)}px">
    <div class="lcoder-inf-scaler" style="width:${String(naturalWidth)}px;height:${String(naturalHeight)}px;transform:scale(${String(cellScale)})">${canvas}</div>
  </div>
</section>`
}

/**
 * 页面切换脚本：body 上的激活页属性是唯一状态，消息与全局函数都走它。
 *
 * 画布内点击直接切页：带 data-go-page / data-nav-page / data-page 的元素或祖先、
 * 指向 `#tpl-page-*` 的锚点按页面 id 或页面名匹配；普通底部导航与侧栏导航没有标注时，
 * 先按文本匹配同端页面名，再按导航序号落到第 N 个同端页面。Alt 点击与选择模式放行给
 * 检查器上报元素，不在这里跳页；同一规则也保护浮层委托，Alt 点按钮不会弹抽屉。
 * @param t - 取词函数；浮层文案与页面可见文案都来自词典。
 * @returns 可直接内联进多页画布的脚本源码。
 */
function templatePageScript(t: Translate): string {
  const overlayOptions = JSON.stringify(patternOverlayOptions(t))
  return `(function () {
  var OVERLAY_OPTIONS = ${overlayOptions};
${buildPatternOverlayScript()};
  var PAGE_SELECTOR = '.lcoder-tpl-page'
  var NAV_SELECTOR = '.preview-tabbar button, .preview-side .preview-nav, .tabbar button, [role="tablist"] button, [data-sidebar-nav]'
  var GO_ATTRIBUTES = ['data-go-page', 'data-nav-page', 'data-page']
  function sections() {
    return Array.prototype.slice.call(document.querySelectorAll(PAGE_SELECTOR))
  }
  function sectionOf(target) {
    return target && target.closest ? target.closest(PAGE_SELECTOR) : null
  }
  function portalOf(section) {
    return section && section.getAttribute('data-tpl-portal') === 'desktop' ? 'desktop' : 'mobile'
  }
  function normalize(text) {
    return String(text || '').replace(/\\s+/g, '')
  }
  function scrollToTop(activeId) {
    var list = sections()
    var current = null
    for (var index = 0; index < list.length; index += 1) {
      if (list[index].getAttribute('data-tpl-page-id') === activeId) current = list[index]
    }
    var scroller = current === null ? null : current.querySelector('.lcoder-phone-body, .lcoder-desktop-body')
    if (scroller !== null) scroller.scrollTop = 0
    if (typeof window.scrollTo === 'function') window.scrollTo(0, 0)
  }
  function navItems(section) {
    if (section === null) return []
    return Array.prototype.slice.call(section.querySelectorAll('.preview-tabbar button, .preview-side .preview-nav, .tabbar button'))
  }
  function goAttributeOf(item) {
    var go = item.getAttribute('data-go-page')
    if (go === null || go === '') go = item.getAttribute('data-nav-page')
    return go === null ? '' : go
  }
  function syncNavActive(section, pageId, clickedIndex) {
    if (section === null) return
    var items = navItems(section)
    var pageName = normalize(section.getAttribute('data-tpl-page-name'))
    for (var reset = 0; reset < items.length; reset += 1) {
      items[reset].classList.remove('is-active')
      items[reset].removeAttribute('aria-current')
    }
    var matched = null
    for (var scan = 0; scan < items.length; scan += 1) {
      var go = goAttributeOf(items[scan])
      var text = normalize(items[scan].textContent)
      var byAttribute = go !== '' && (go === pageId || normalize(go) === pageName)
      var byText = text !== '' && pageName !== '' && (text === pageName || pageName.indexOf(text) >= 0 || text.indexOf(pageName) >= 0)
      if (matched === null && (byAttribute || byText)) matched = items[scan]
    }
    if (matched === null) {
      var position = typeof clickedIndex === 'number' ? clickedIndex : -1
      if (position < 0) {
        var portal = portalOf(section)
        var siblings = sections().filter(function (entry) { return portalOf(entry) === portal })
        position = siblings.indexOf(section)
      }
      if (position >= 0 && items.length > 0) matched = items[Math.min(position, items.length - 1)]
    }
    if (matched !== null) {
      matched.classList.add('is-active')
      matched.setAttribute('aria-current', 'page')
    }
  }
  // 嵌入资源库面板时把页面切换回传宿主：面板据此高亮右侧页面列表，且不重载画布。
  function notifyHostPageChanged(pageId) {
    if (window.parent === window) return
    try {
      window.parent.postMessage({ type: 'lcoder-template-page-changed', pageId: pageId }, '*')
    } catch (error) {
      // 跨域父窗拒绝消息时静默：画布自身切页仍然生效。
    }
  }
  function show(pageId, clickedIndex) {
    if (!pageId) return false
    var list = sections()
    var target = null
    for (var index = 0; index < list.length; index += 1) {
      if (list[index].getAttribute('data-tpl-page-id') === pageId) target = list[index]
    }
    if (target === null) return false
    document.body.setAttribute('data-active-page', pageId)
    syncNavActive(target, pageId, clickedIndex)
    scrollToTop(pageId)
    notifyHostPageChanged(pageId)
    return true
  }
  function showByName(name) {
    var wanted = normalize(name)
    if (wanted === '') return false
    var list = sections()
    for (var index = 0; index < list.length; index += 1) {
      if (normalize(list[index].getAttribute('data-tpl-page-name')) === wanted) {
        return show(list[index].getAttribute('data-tpl-page-id'))
      }
    }
    return false
  }
  function showTarget(value) {
    var wanted = String(value || '').trim()
    if (wanted === '') return false
    if (show(wanted)) return true
    if (showByName(wanted)) return true
    // 导航文案常是页面名的简称：先认完整页名，再认互相包含的一段。
    var list = sections()
    var name = normalize(wanted)
    for (var index = 0; index < list.length; index += 1) {
      var pageName = normalize(list[index].getAttribute('data-tpl-page-name'))
      if (pageName !== '' && (pageName.indexOf(name) >= 0 || name.indexOf(pageName) >= 0)) {
        return show(list[index].getAttribute('data-tpl-page-id'))
      }
    }
    return false
  }
  function attributeTarget(target) {
    for (var index = 0; index < GO_ATTRIBUTES.length; index += 1) {
      var holder = target.closest('[' + GO_ATTRIBUTES[index] + ']')
      if (holder !== null) return holder.getAttribute(GO_ATTRIBUTES[index])
    }
    return null
  }
  function navIndexOf(item) {
    var parent = item.parentElement
    if (parent === null) return -1
    var siblings = Array.prototype.slice.call(parent.children).filter(function (node) {
      return node.matches('button, a, .preview-nav, [data-sidebar-nav]')
    })
    return siblings.indexOf(item)
  }
  function jumpByNav(item) {
    var portal = portalOf(sectionOf(item))
    var list = sections().filter(function (entry) { return portalOf(entry) === portal })
    if (list.length === 0) return false
    var text = normalize(item.textContent)
    var matched = null
    for (var index = 0; index < list.length; index += 1) {
      if (text !== '' && normalize(list[index].getAttribute('data-tpl-page-name')) === text) matched = list[index]
    }
    if (matched === null && text !== '') {
      for (var scan = 0; scan < list.length; scan += 1) {
        var name = normalize(list[scan].getAttribute('data-tpl-page-name'))
        if (name !== '' && (name.indexOf(text) >= 0 || text.indexOf(name) >= 0)) matched = list[scan]
      }
    }
    var position = navIndexOf(item)
    if (matched !== null) return show(matched.getAttribute('data-tpl-page-id'), position)
    if (position < 0) return false
    var fallback = list[Math.min(position, list.length - 1)]
    return fallback === undefined ? false : show(fallback.getAttribute('data-tpl-page-id'), position)
  }
  function handleClick(event) {
    var target = event.target
    if (!(target instanceof Element)) return
    if (event.altKey === true) return
    var root = document.documentElement
    var selectMode = root.dataset === undefined
      ? root.getAttribute('data-lcoder-select-mode')
      : root.dataset.lcoderSelectMode
    if (selectMode === 'true') return
    var sheet = target.closest('[data-open-sheet]')
    var modal = target.closest('[data-open-modal]')
    if (sheet !== null || modal !== null) {
      event.preventDefault()
      var opener = sheet !== null ? window.__lcoderOpenSheet : window.__lcoderOpenModal
      if (typeof opener === 'function') opener(OVERLAY_OPTIONS)
      return
    }
    var go = attributeTarget(target)
    if (go !== null && showTarget(go)) {
      event.preventDefault()
      return
    }
    var link = target.closest('a[href^="#tpl-page-"]')
    if (link !== null && show(String(link.getAttribute('href') || '').slice(1))) {
      event.preventDefault()
      return
    }
    var nav = target.closest(NAV_SELECTOR)
    if (nav !== null && jumpByNav(nav)) event.preventDefault()
  }
  function setTheme(theme) {
    var next = theme === 'dark' ? 'dark' : 'light'
    document.documentElement.setAttribute('data-theme', next)
    return next
  }
  function setStageTheme(theme) {
    var next = theme === 'dark' ? 'dark' : 'light'
    document.body.setAttribute('data-stage-theme', next)
    return next
  }
  function setAccent(color) {
    var value = String(color || '').trim()
    if (!/^#[0-9a-fA-F]{6}$/.test(value)) return false
    var rootStyle = document.documentElement.style
    rootStyle.setProperty('--accent', value)
    rootStyle.setProperty('--accent-soft', 'color-mix(in srgb, ' + value + ' 14%, transparent)')
    return true
  }
  window.__lcoderSwitchTemplatePage = show
  window.__lcoderSetTheme = setTheme
  window.__lcoderSetStageTheme = setStageTheme
  window.__lcoderSetAccent = setAccent
  document.addEventListener('click', handleClick)
  window.addEventListener('message', function (event) {
    var data = event && event.data
    if (!data || typeof data !== 'object') return
    if (data.type === 'lcoder-switch-page') {
      show(String(data.pageId || ''))
      return
    }
    if (data.type === 'lcoder-set-theme') {
      setTheme(data.theme)
      return
    }
    if (data.type === 'lcoder-set-stage-theme') {
      setStageTheme(data.theme)
      return
    }
    if (data.type === 'lcoder-set-accent') setAccent(data.accent)
  })
})()`
}

/**
 * 无限画布运行时：泳道排布、缩放平移、连线、状态演练与一键还原。
 *
 * 只按数据属性与清单工作，不猜业务文案；工具条按钮全部在此绑定。
 * 选择模式（Alt 或 `documentElement.dataset.lcoderSelectMode`）下所有手势直接放行。
 * @param t - 取词函数；工具条与状态卡文案全部来自词典。
 * @returns 可内联进画布文档的脚本源码。
 */
function canvasRuntimeScript(t: Translate): string {
  const overlayOptions = JSON.stringify(patternOverlayOptions(t)).replaceAll('<', '\\u003c')
  const toolbarOptions = JSON.stringify({
    edgeTipSelected: t('protoTpl.canvas.edgeTipSelected'),
    edgeTipAll: t('protoTpl.canvas.edgeTipAll'),
    edgeTipOff: t('protoTpl.canvas.edgeTipOff'),
    statesTipOn: t('protoTpl.canvas.statesTipOn'),
    statesTipOff: t('protoTpl.canvas.statesTipOff'),
    navTipOn: t('protoTpl.canvas.navTipOn'),
    navTipOff: t('protoTpl.canvas.navTipOff'),
  }).replaceAll('<', '\\u003c')
  return `(function () {
  var OPTIONS = ${overlayOptions};
  var TOOLBAR = ${toolbarOptions};
  var MANIFEST = { pages: [], edges: [] };
  var manifestNode = document.getElementById('lcoder-inf-manifest');
  if (manifestNode !== null) {
    try { MANIFEST = JSON.parse(manifestNode.textContent || '{}'); } catch (error) { MANIFEST = { pages: [], edges: [] }; }
  }
  var stage = document.querySelector('.lcoder-inf-stage');
  var world = stage === null ? null : stage.querySelector('.lcoder-inf-world');
  if (stage === null || world === null) return;
  var svg = stage.querySelector('.lcoder-inf-edges');
  var ZOOM_MIN = ${String(CANVAS_ZOOM_MIN)};
  var ZOOM_MAX = ${String(CANVAS_ZOOM_MAX)};
  var MOBILE_COLUMNS = 4;
  var state = {
    scale: 1, x: 0, y: 0,
    selected: document.body.getAttribute('data-active-page') || '',
    edgeMode: 'selected',
    showStates: true,
    showNav: false,
    mobile: { width: 390, height: 844 },
    positions: {},
    custom: {},
    sim: 'normal',
    drag: null,
    pan: null,
    hoveredEdge: '',
    hoveredTriggerEdge: ''
  };
  function isCanvas() { return document.body.getAttribute('data-canvas-layout') === 'canvas'; }
  function selectMode(event) {
    if (event && event.altKey === true) return true;
    var root = document.documentElement;
    var dataset = root.dataset === undefined ? root.getAttribute('data-lcoder-select-mode') : root.dataset.lcoderSelectMode;
    return dataset === 'true';
  }
  function boards() {
    return Array.prototype.slice.call(document.querySelectorAll('.lcoder-tpl-page[data-lcoder-board]'));
  }
  function boardOf(id) {
    var list = boards();
    for (var index = 0; index < list.length; index += 1) {
      if (list[index].getAttribute('data-tpl-page-id') === id) return list[index];
    }
    return null;
  }
  function stateNodeOf(id) {
    return document.querySelector('[data-lcoder-overlay-node][data-state-id="' + id + '"]');
  }
  function laneOf(kind) {
    return document.querySelector('.lcoder-inf-lane[data-lane="' + kind + '"]');
  }
  function clamp(value, min, max) { return Math.min(max, Math.max(min, value)); }
  function readMobileSize() {
    var width = Number(document.body.getAttribute('data-mobile-width') || 0);
    var height = Number(document.body.getAttribute('data-mobile-height') || 0);
    if (width > 0) state.mobile.width = width;
    if (height > 0) state.mobile.height = height;
  }
  function syncBoardSizes() {
    var list = boards();
    for (var index = 0; index < list.length; index += 1) {
      var board = list[index];
      if (board.getAttribute('data-portal') !== 'mobile') continue;
      var frame = board.querySelector('.lcoder-inf-frame');
      var scaler = board.querySelector('.lcoder-inf-scaler');
      if (frame !== null) {
        frame.style.width = state.mobile.width + 'px';
        frame.style.height = state.mobile.height + 'px';
      }
      if (scaler !== null) {
        scaler.style.width = state.mobile.width + 'px';
        scaler.style.height = state.mobile.height + 'px';
      }
      var meta = board.querySelector('[data-lcoder-board-meta]');
      if (meta !== null) meta.textContent = state.mobile.width + '×' + state.mobile.height;
      board.setAttribute('data-frame-width', String(state.mobile.width));
      board.setAttribute('data-frame-height', String(state.mobile.height));
    }
    var laneMeta = document.querySelector('.lcoder-inf-lane[data-lane="mobile"] .lcoder-inf-lane-meta');
    if (laneMeta !== null) laneMeta.textContent = state.mobile.width + '×' + state.mobile.height;
  }
  function boardBox(board) {
    var portal = board.getAttribute('data-portal');
    if (portal === 'desktop') {
      return { w: 1280 * 0.5, h: 800 * 0.5 };
    }
    return { w: state.mobile.width, h: state.mobile.height };
  }
  function layout() {
    var pad = 76, gapX = 120, gapY = 116, laneGap = 140;
    var mobile = boards().filter(function (board) { return board.getAttribute('data-portal') === 'mobile'; });
    var desktop = boards().filter(function (board) { return board.getAttribute('data-portal') === 'desktop'; });
    var mobileSize = { w: state.mobile.width, h: state.mobile.height };
    var desktopSize = { w: 1280 * 0.5, h: 800 * 0.5 };
    var y = pad + 34;
    var maxRight = pad;
    var index;
    for (index = 0; index < mobile.length; index += 1) {
      var col = index % MOBILE_COLUMNS;
      var row = Math.floor(index / MOBILE_COLUMNS);
      var mx = pad + col * (mobileSize.w + gapX);
      var my = y + row * (mobileSize.h + gapY);
      state.positions[mobile[index].getAttribute('data-tpl-page-id')] = { x: mx, y: my, w: mobileSize.w, h: mobileSize.h };
      maxRight = Math.max(maxRight, mx + mobileSize.w);
    }
    var mobileBottom = mobile.length === 0 ? y : y + Math.ceil(mobile.length / MOBILE_COLUMNS) * (mobileSize.h + gapY) - gapY;
    var laneMobile = laneOf('mobile');
    if (laneMobile !== null) {
      laneMobile.style.left = pad + 'px';
      laneMobile.style.top = (y - 56) + 'px';
    }
    var desktopTop = mobileBottom + laneGap;
    var desktopColumns = 3;
    for (index = 0; index < desktop.length; index += 1) {
      var dcol = index % desktopColumns;
      var drow = Math.floor(index / desktopColumns);
      var dx = pad + dcol * (desktopSize.w + gapX);
      var dy = desktopTop + drow * (desktopSize.h + gapY);
      state.positions[desktop[index].getAttribute('data-tpl-page-id')] = { x: dx, y: dy, w: desktopSize.w, h: desktopSize.h };
      maxRight = Math.max(maxRight, dx + desktopSize.w);
    }
    var desktopBottom = desktop.length === 0 ? desktopTop : desktopTop + Math.ceil(desktop.length / desktopColumns) * (desktopSize.h + gapY) - gapY;
    var laneDesktop = laneOf('desktop');
    if (laneDesktop !== null) {
      laneDesktop.style.left = pad + 'px';
      laneDesktop.style.top = (desktopTop - 56) + 'px';
    }
    var statesTop = desktopBottom + laneGap;
    var stateNodes = Array.prototype.slice.call(stage.querySelectorAll('[data-lcoder-overlay-node]'));
    var stateX = pad;
    for (index = 0; index < stateNodes.length; index += 1) {
      var node = stateNodes[index];
      var nodeWidth = Number(node.getAttribute('data-state-width') || 300);
      var nodeHeight = Number(node.getAttribute('data-state-height') || 250);
      state.positions[node.getAttribute('data-state-id')] = { x: stateX, y: statesTop, w: nodeWidth, h: nodeHeight };
      stateX += nodeWidth + 28;
      maxRight = Math.max(maxRight, stateX - 28);
    }
    var laneStates = laneOf('states');
    if (laneStates !== null) {
      laneStates.style.left = pad + 'px';
      laneStates.style.top = (statesTop - 56) + 'px';
    }
    var maxBottom = statesTop + 250;
    world.style.width = (maxRight + pad) + 'px';
    world.style.height = (maxBottom + pad) + 'px';
    if (svg !== null) {
      svg.setAttribute('width', String(maxRight + pad));
      svg.setAttribute('height', String(maxBottom + pad));
      svg.style.width = (maxRight + pad) + 'px';
      svg.style.height = (maxBottom + pad) + 'px';
    }
    applyPositions();
    applyEdgeVisibility();
    renderEdges();
  }
  function applyPositions() {
    var list = boards();
    for (var index = 0; index < list.length; index += 1) {
      var board = list[index];
      var id = board.getAttribute('data-tpl-page-id');
      var box = state.positions[id];
      if (box === undefined) continue;
      var custom = state.custom[id];
      var x = custom === undefined ? box.x : custom.x;
      var y = custom === undefined ? box.y : custom.y;
      board.style.left = x + 'px';
      board.style.top = y + 'px';
      board.style.width = box.w + 'px';
    }
    var stateNodes = Array.prototype.slice.call(stage.querySelectorAll('[data-lcoder-overlay-node]'));
    for (var scan = 0; scan < stateNodes.length; scan += 1) {
      var node = stateNodes[scan];
      var nodeBox = state.positions[node.getAttribute('data-state-id')];
      if (nodeBox === undefined) continue;
      node.style.left = nodeBox.x + 'px';
      node.style.top = nodeBox.y + 'px';
      node.style.width = nodeBox.w + 'px';
      node.style.height = nodeBox.h + 'px';
    }
  }
  function boxOf(id) {
    if (state.positions[id] !== undefined) {
      var box = state.positions[id];
      var custom = state.custom[id];
      if (custom === undefined) return box;
      return { x: custom.x, y: custom.y, w: box.w, h: box.h };
    }
    return null;
  }
  function edgeVisible(edge) {
    if (state.edgeMode === 'off') return false;
    if (edge.kind === 'overlay' || edge.to.indexOf('state:') === 0) {
      if (!state.showStates) return false;
      return edge.from === state.selected || edge.id === state.hoveredEdge;
    }
    if (edge.kind === 'nav') return state.showNav && edge.from === state.selected;
    return true;
  }
  function anchorPointOf(edge, fromBox) {
    var scale = state.scale > 0 ? state.scale : 1;
    if (typeof edge.triggerSelector === 'string' && edge.triggerSelector !== '') {
      var board = boardOf(edge.from);
      if (board !== null) {
        var node = board.querySelectorAll(edge.triggerSelector)[Number(edge.triggerIndex || 0)];
        if (node !== undefined && node !== null) {
          var boardRect = board.getBoundingClientRect();
          var nodeRect = node.getBoundingClientRect();
          return {
            x: fromBox.x + (nodeRect.right - boardRect.left) / scale,
            y: fromBox.y + (nodeRect.top + nodeRect.height / 2 - boardRect.top) / scale
          };
        }
      }
    }
    return { x: fromBox.x + fromBox.w, y: fromBox.y + Math.min(140, fromBox.h * 0.35) };
  }
  function targetPointOf(fromBox, toBox, start) {
    var sameRow = Math.abs(fromBox.y - toBox.y) < 40;
    var gap = toBox.x - (fromBox.x + fromBox.w);
    if (sameRow && gap > 20 && gap < 220) {
      return { x: toBox.x - 2, y: Math.min(toBox.y + toBox.h - 40, Math.max(toBox.y + 70, start.y)) };
    }
    if (toBox.y > fromBox.y) return { x: toBox.x + toBox.w / 2, y: toBox.y + 34 };
    if (toBox.y < fromBox.y) return { x: toBox.x + toBox.w / 2, y: toBox.y + toBox.h - 2 };
    return { x: toBox.x + toBox.w / 2, y: toBox.y + 34 };
  }
  // 走廊正交路由：只走画板之间与行间空隙，折角 14px 圆角，绝不压画板正面。
  function routeCorridorEdge(start, end, fromBox, toBox, laneOffset) {
    var radius = 14;
    var pts = [start];
    var sameRow = Math.abs(fromBox.y - toBox.y) < 40;
    var gap = toBox.x - (fromBox.x + fromBox.w);
    var outX, corridorY;
    if (sameRow && gap > 20 && gap < 220) {
      var midX = fromBox.x + fromBox.w + gap / 2 + laneOffset;
      pts.push({ x: midX, y: start.y }, { x: midX, y: end.y }, end);
    } else if (sameRow) {
      outX = start.x + 28 + laneOffset;
      corridorY = fromBox.y - 46 + laneOffset;
      pts.push({ x: outX, y: start.y }, { x: outX, y: corridorY }, { x: end.x, y: corridorY }, end);
    } else if (toBox.y > fromBox.y) {
      outX = Math.max(start.x + 26, fromBox.x + fromBox.w + 26) + laneOffset;
      corridorY = fromBox.y + fromBox.h + 54 + laneOffset;
      pts.push({ x: outX, y: start.y }, { x: outX, y: corridorY }, { x: end.x, y: corridorY }, end);
    } else {
      outX = Math.max(start.x + 26, fromBox.x + fromBox.w + 26) + laneOffset;
      corridorY = toBox.y + toBox.h + 54 + laneOffset;
      pts.push({ x: outX, y: start.y }, { x: outX, y: corridorY }, { x: end.x, y: corridorY }, end);
    }
    var d = 'M ' + pts[0].x.toFixed(1) + ' ' + pts[0].y.toFixed(1);
    for (var index = 1; index < pts.length - 1; index += 1) {
      var p0 = pts[index - 1], p1 = pts[index], p2 = pts[index + 1];
      var d1 = Math.sqrt((p1.x - p0.x) * (p1.x - p0.x) + (p1.y - p0.y) * (p1.y - p0.y));
      var d2 = Math.sqrt((p2.x - p1.x) * (p2.x - p1.x) + (p2.y - p1.y) * (p2.y - p1.y));
      var rad = Math.min(radius, d1 / 2, d2 / 2);
      var ax = p1.x - ((p1.x - p0.x) / (d1 || 1)) * rad;
      var ay = p1.y - ((p1.y - p0.y) / (d1 || 1)) * rad;
      var bx = p1.x + ((p2.x - p1.x) / (d2 || 1)) * rad;
      var by = p1.y + ((p2.y - p1.y) / (d2 || 1)) * rad;
      d += ' L ' + ax.toFixed(1) + ' ' + ay.toFixed(1) + ' Q ' + p1.x.toFixed(1) + ' ' + p1.y.toFixed(1)
        + ', ' + bx.toFixed(1) + ' ' + by.toFixed(1);
    }
    var last = pts[pts.length - 1];
    d += ' L ' + last.x.toFixed(1) + ' ' + last.y.toFixed(1);
    // 标签落在最长线段中点：横线读字最稳，不会被折角切碎。
    var best = { len: 0, mx: (start.x + end.x) / 2, my: (start.y + end.y) / 2 };
    for (var seg = 0; seg < pts.length - 1; seg += 1) {
      var dx = pts[seg + 1].x - pts[seg].x;
      var dy = pts[seg + 1].y - pts[seg].y;
      var len = Math.sqrt(dx * dx + dy * dy);
      if (len > best.len) best = { len: len, mx: (pts[seg].x + pts[seg + 1].x) / 2, my: (pts[seg].y + pts[seg + 1].y) / 2 };
    }
    return { d: d, mx: best.mx, my: best.my };
  }
  function clearTargetGlow() {
    var glow = Array.prototype.slice.call(stage.querySelectorAll('[data-target-glow="true"]'));
    for (var index = 0; index < glow.length; index += 1) glow[index].removeAttribute('data-target-glow');
  }
  function setTargetGlow(pageId) {
    var board = boardOf(pageId);
    if (board !== null) board.setAttribute('data-target-glow', 'true');
  }
  function triggerEdgeOf(target) {
    if (!(target instanceof Element)) return null;
    var board = target.closest('.lcoder-tpl-page[data-lcoder-board]');
    if (board === null) return null;
    var pageId = board.getAttribute('data-tpl-page-id') || '';
    for (var index = 0; index < MANIFEST.edges.length; index += 1) {
      var edge = MANIFEST.edges[index];
      if (edge.from !== pageId || typeof edge.triggerSelector !== 'string' || edge.triggerSelector === '') continue;
      var node = board.querySelectorAll(edge.triggerSelector)[Number(edge.triggerIndex || 0)];
      if (node !== undefined && node !== null && (node === target || node.contains(target))) return edge;
    }
    return null;
  }
  function openEdgeTarget(edge) {
    if (edge.to === '${CANVAS_STATE_SHEET}') { setPreviewState('sheet'); return; }
    if (edge.to === '${CANVAS_STATE_MODAL}') { setPreviewState('modal'); return; }
    if (edge.to === '${CANVAS_STATE_LOADING}') { setPreviewState('loading'); return; }
    if (edge.to.indexOf('state:') === 0) { setPreviewState(edge.kind === 'error' ? 'error' : 'success'); return; }
    selectPage(edge.to);
    smoothFocus(edge.to);
  }
  function smoothFocus(id) {
    world.style.transition = 'transform 0.26s cubic-bezier(0.22, 1, 0.36, 1)';
    focusBoard(id);
  }
  function bindEdgeHover(edgeGroup, edge) {
    edgeGroup.addEventListener('mouseenter', function () {
      if (state.hoveredEdge === edge.id) return;
      state.hoveredEdge = edge.id;
      setTargetGlow(edge.to);
      renderEdges();
    });
    edgeGroup.addEventListener('mouseleave', function () {
      if (state.hoveredEdge === '') return;
      state.hoveredEdge = '';
      clearTargetGlow();
      renderEdges();
    });
    edgeGroup.addEventListener('click', function (event) {
      event.stopPropagation();
      openEdgeTarget(edge);
    });
  }
  function applyEdgeVisibility() {
    if (svg === null) return;
    svg.style.display = state.edgeMode === 'off' || !isCanvas() ? 'none' : '';
  }
  function renderEdges() {
    if (svg === null || !isCanvas()) return;
    var group = svg.querySelector('[data-inf-edges]');
    if (group === null) return;
    while (group.firstChild !== null) group.removeChild(group.firstChild);
    var defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
    var colors = { flow: '#3b82f6', overlay: '#d97706', success: '#16a34a', error: '#dc2626', nav: '#64748b', admin: '#a855f7' };
    var kinds = Object.keys(colors);
    for (var index = 0; index < kinds.length; index += 1) {
      var kindName = kinds[index];
      var marker = document.createElementNS('http://www.w3.org/2000/svg', 'marker');
      marker.setAttribute('id', 'lcoder-inf-arrow-' + kindName);
      marker.setAttribute('viewBox', '0 0 10 10');
      marker.setAttribute('refX', '8');
      marker.setAttribute('refY', '5');
      marker.setAttribute('markerWidth', '6');
      marker.setAttribute('markerHeight', '6');
      marker.setAttribute('orient', 'auto-start-reverse');
      var head = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      head.setAttribute('d', 'M 1 1.5 L 8.5 5 L 1 8.5 z');
      head.setAttribute('fill', colors[kindName]);
      marker.appendChild(head);
      defs.appendChild(marker);
    }
    group.appendChild(defs);
    for (var scan = 0; scan < MANIFEST.edges.length; scan += 1) {
      var edge = MANIFEST.edges[scan];
      if (!edgeVisible(edge)) continue;
      var from = boxOf(edge.from);
      var to = boxOf(edge.to);
      if (from === null || to === null) continue;
      var related = edge.from === state.selected || edge.to === state.selected;
      var isHovered = edge.id === state.hoveredEdge || edge.id === state.hoveredTriggerEdge;
      var focused = isHovered || (state.edgeMode === 'selected' && related) || (edge.kind === 'overlay' && related);
      var dimmed = !isHovered && state.edgeMode === 'selected' && !related;
      var soft = state.edgeMode === 'all' && !focused && !dimmed;
      var start = anchorPointOf(edge, from);
      var end = targetPointOf(from, to, start);
      var laneOffset = ((scan % 5) - 2) * 11;
      var routed = routeCorridorEdge(start, end, from, to, laneOffset);
      var edgeGroup = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      edgeGroup.setAttribute('class', 'lcoder-inf-edge kind-' + edge.kind
        + (focused ? ' is-focused' : '')
        + (dimmed ? ' is-dimmed' : '')
        + (soft ? ' is-soft' : ''));
      edgeGroup.setAttribute('data-edge-kind', edge.kind);
      var hit = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      hit.setAttribute('class', 'lcoder-inf-edge-hit');
      hit.setAttribute('d', routed.d);
      edgeGroup.appendChild(hit);
      var path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('class', 'lcoder-inf-edge-path');
      path.setAttribute('d', routed.d);
      path.setAttribute('marker-end', 'url(#lcoder-inf-arrow-' + edge.kind + ')');
      edgeGroup.appendChild(path);
      if (focused) {
        var flow = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        flow.setAttribute('class', 'lcoder-inf-edge-flow');
        flow.setAttribute('d', routed.d);
        edgeGroup.appendChild(flow);
      }
      var dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      dot.setAttribute('class', 'lcoder-inf-edge-dot');
      dot.setAttribute('cx', start.x.toFixed(1));
      dot.setAttribute('cy', start.y.toFixed(1));
      dot.setAttribute('r', '4.5');
      edgeGroup.appendChild(dot);
      // 清爽原则：标签只在高亮态出现，全览时不把文案铺满走廊。
      if (focused) {
        var text = edge.label || '';
        var labelWidth = Math.max(66, text.length * 11.5 + 18);
        var labelBg = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
        labelBg.setAttribute('class', 'lcoder-inf-edge-label-bg');
        labelBg.setAttribute('x', (routed.mx - labelWidth / 2).toFixed(1));
        labelBg.setAttribute('y', (routed.my - 12).toFixed(1));
        labelBg.setAttribute('width', labelWidth.toFixed(1));
        labelBg.setAttribute('height', '24');
        labelBg.setAttribute('rx', '11');
        edgeGroup.appendChild(labelBg);
        var label = document.createElementNS('http://www.w3.org/2000/svg', 'text');
        label.setAttribute('class', 'lcoder-inf-edge-label');
        label.setAttribute('x', routed.mx.toFixed(1));
        label.setAttribute('y', routed.my.toFixed(1));
        label.textContent = text;
        edgeGroup.appendChild(label);
      }
      bindEdgeHover(edgeGroup, edge);
      group.appendChild(edgeGroup);
    }
    applyEdgeVisibility();
  }
  function applyTransform() {
    world.style.transform = 'translate(' + state.x + 'px, ' + state.y + 'px) scale(' + state.scale + ')';
    var readout = stage.querySelector('[data-inf-zoom]');
    if (readout !== null) readout.textContent = Math.round(state.scale * 100) + '%';
  }
  function rect() {
    var box = stage.getBoundingClientRect();
    return { w: box.width || 1280, h: box.height || 800 };
  }
  function fitAll() {
    if (!isCanvas()) return;
    world.style.transition = 'none';
    var contentW = parseFloat(world.style.width || '0') || 2000;
    var contentH = parseFloat(world.style.height || '0') || 2000;
    var view = rect();
    var scale = clamp(Math.min((view.w - 90) / contentW, (view.h - 130) / contentH), ZOOM_MIN, 1);
    state.scale = scale;
    state.x = (view.w - contentW * scale) / 2;
    state.y = Math.max(50, (view.h - contentH * scale) / 2);
    applyTransform();
  }
  function focusBoard(id) {
    if (!isCanvas()) return;
    var box = boxOf(id);
    if (box === null) return;
    var view = rect();
    var scale = clamp(Math.min((view.w - 140) / box.w, (view.h - 180) / box.h), ZOOM_MIN, 1);
    state.scale = scale;
    state.x = view.w / 2 - (box.x + box.w / 2) * scale;
    state.y = view.h / 2 - (box.y + box.h / 2) * scale;
    applyTransform();
  }
  function updateFloat() {
    var board = boardOf(state.selected);
    var current = stage.querySelector('[data-inf-current]');
    var meta = stage.querySelector('[data-inf-meta]');
    var list = boards();
    var index = 0;
    for (var scan = 0; scan < list.length; scan += 1) {
      if (list[scan] === board) index = scan;
    }
    if (current !== null) current.textContent = board === null ? '' : (board.getAttribute('data-tpl-page-name') || '');
    if (meta !== null) {
      var portal = board === null ? 'mobile' : board.getAttribute('data-portal');
      var size = portal === 'desktop' ? '1280×800' : (state.mobile.width + '×' + state.mobile.height);
      meta.textContent = (index + 1) + '/' + list.length + ' · ' + size;
    }
  }
  function selectPage(id) {
    if (id === '') return;
    state.selected = id;
    var list = boards();
    for (var index = 0; index < list.length; index += 1) {
      list[index].setAttribute('data-selected', list[index].getAttribute('data-tpl-page-id') === id ? 'true' : 'false');
    }
    if (document.body.getAttribute('data-active-page') !== id) document.body.setAttribute('data-active-page', id);
    updateFloat();
    renderEdges();
  }
  function closeSim() {
    if (typeof window.__lcoderCloseOverlay === 'function') window.__lcoderCloseOverlay();
    if (typeof window.__lcoderCloseToast === 'function') window.__lcoderCloseToast();
    var loading = stage.querySelectorAll('.lcoder-inf-loading');
    for (var index = 0; index < loading.length; index += 1) {
      if (loading[index].parentNode !== null) loading[index].parentNode.removeChild(loading[index]);
    }
  }
  function showBoardLoading(id) {
    var board = boardOf(id);
    if (board === null) return;
    var frame = board.querySelector('.lcoder-inf-frame');
    if (frame === null) return;
    var mask = document.createElement('div');
    mask.className = 'lcoder-inf-loading';
    mask.setAttribute('data-lcoder-canvas-chrome', '');
    mask.innerHTML = '<div class="lcoder-inf-loading-bar wide"></div><div class="lcoder-inf-loading-bar"></div><div class="lcoder-inf-loading-bar short"></div><div class="lcoder-inf-loading-bar wide"></div><div class="lcoder-inf-spinner-pill"><span class="lcoder-inf-spinner"></span>' + OPTIONS.loadingLabel + '</div>';
    frame.appendChild(mask);
  }
  function toastText(kind) {
    if (kind === 'error') return OPTIONS.toastError;
    if (kind === 'warning') return OPTIONS.toastWarning;
    if (kind === 'info') return OPTIONS.toastInfo;
    return OPTIONS.toastSuccess;
  }
  function setPreviewState(value) {
    var next = value === 'loading' || value === 'modal' || value === 'sheet' || value === 'success' || value === 'error' || value === 'warning' || value === 'info' ? value : 'normal';
    state.sim = next;
    document.body.removeAttribute('data-preview-state');
    closeSim();
    if (next === 'normal') return;
    if (next === 'loading') {
      if (!isCanvas()) { document.body.setAttribute('data-preview-state', 'loading'); return; }
      showBoardLoading(state.selected);
      return;
    }
    if (next === 'modal') {
      if (typeof window.__lcoderOpenModal === 'function') {
        window.__lcoderOpenModal({ title: OPTIONS.confirmTitle, subtitle: OPTIONS.confirmSubtitle, bodyHtml: OPTIONS.bodyHtml, primaryLabel: OPTIONS.confirmPrimary, secondaryLabel: OPTIONS.confirmSecondary, closeLabel: OPTIONS.closeLabel, toastLabel: OPTIONS.toastSuccess });
      }
      return;
    }
    if (next === 'sheet') {
      if (typeof window.__lcoderOpenSheet === 'function') window.__lcoderOpenSheet(OPTIONS);
      return;
    }
    if (typeof window.__lcoderShowToast === 'function') window.__lcoderShowToast(toastText(next), next);
  }
  function setEdgeMode(mode) {
    if (mode !== 'selected' && mode !== 'all' && mode !== 'off') return;
    state.edgeMode = mode;
    var tip = mode === 'selected' ? TOOLBAR.edgeTipSelected : (mode === 'all' ? TOOLBAR.edgeTipAll : TOOLBAR.edgeTipOff);
    var cycle = stage.querySelector('[data-inf-edge-cycle]');
    if (cycle !== null) {
      cycle.classList.toggle('is-on', mode !== 'off');
      cycle.setAttribute('data-inf-edge-mode', mode);
      cycle.setAttribute('data-tip', tip);
      cycle.setAttribute('aria-label', tip);
    }
    var buttons = stage.querySelectorAll('[data-inf-edge]');
    for (var index = 0; index < buttons.length; index += 1) {
      buttons[index].classList.toggle('is-on', buttons[index].getAttribute('data-inf-edge') === mode);
    }
    renderEdges();
    applyEdgeVisibility();
  }
  function setToggle(kind, enabled) {
    if (kind === 'states') state.showStates = enabled;
    if (kind === 'nav') state.showNav = enabled;
    var tip = kind === 'states'
      ? (enabled ? TOOLBAR.statesTipOn : TOOLBAR.statesTipOff)
      : (enabled ? TOOLBAR.navTipOn : TOOLBAR.navTipOff);
    var buttons = stage.querySelectorAll('[data-inf-toggle]');
    for (var index = 0; index < buttons.length; index += 1) {
      var button = buttons[index];
      if (button.getAttribute('data-inf-toggle') !== kind) continue;
      button.classList.toggle('is-on', enabled);
      button.setAttribute('aria-pressed', enabled ? 'true' : 'false');
      button.setAttribute('data-tip', tip);
      button.setAttribute('aria-label', tip);
    }
    renderEdges();
  }
  function restoreAll() {
    state.custom = {};
    state.sim = 'normal';
    state.hoveredEdge = '';
    state.hoveredTriggerEdge = '';
    clearTargetGlow();
    setPreviewState('normal');
    setEdgeMode('selected');
    setToggle('states', true);
    setToggle('nav', false);
    layout();
    fitAll();
    var active = document.body.getAttribute('data-active-page') || (boards()[0] === undefined ? '' : boards()[0].getAttribute('data-tpl-page-id'));
    selectPage(active);
  }
  function zoomAt(factor, clientX, clientY) {
    if (!isCanvas()) return;
    world.style.transition = 'none';
    var box = stage.getBoundingClientRect();
    var px = clientX - box.left;
    var py = clientY - box.top;
    var next = clamp(state.scale * factor, ZOOM_MIN, ZOOM_MAX);
    var ratio = next / state.scale;
    state.x = px - (px - state.x) * ratio;
    state.y = py - (py - state.y) * ratio;
    state.scale = next;
    applyTransform();
  }
  function nudge(id, dx, dy) {
    var box = boxOf(id);
    if (box === null) return;
    state.custom[id] = { x: box.x + dx, y: box.y + dy };
    applyPositions();
    renderEdges();
  }
  function notifyOpenSingle(id) {
    if (window.parent === window) return;
    try {
      window.parent.postMessage({ type: 'lcoder-canvas-open-single', pageId: id }, '*');
    } catch (error) {
      // 跨域父窗拒绝时静默：画布自身已聚焦到该页。
    }
  }
  document.addEventListener('click', function (event) {
    if (selectMode(event)) return;
    var target = event.target;
    if (!(target instanceof Element)) return;
    var board = target.closest('.lcoder-tpl-page[data-lcoder-board]');
    if (board !== null) selectPage(board.getAttribute('data-tpl-page-id') || '');
    var zoomButton = target.closest('[data-inf-zoom-action]');
    if (zoomButton !== null) {
      var action = zoomButton.getAttribute('data-inf-zoom-action');
      var view = rect();
      if (action === 'in') zoomAt(1.18, view.w / 2, view.h / 2);
      else if (action === 'out') zoomAt(1 / 1.18, view.w / 2, view.h / 2);
      else if (action === 'fit') fitAll();
      else if (action === 'focus') focusBoard(state.selected);
      else if (action === 'restore') restoreAll();
      return;
    }
    var edgeButton = target.closest('[data-inf-edge-cycle]');
    if (edgeButton !== null) {
      var order = ['selected', 'all', 'off'];
      var current = order.indexOf(state.edgeMode);
      setEdgeMode(order[(current + 1) % order.length] || 'selected');
      return;
    }
    var toggleButton = target.closest('[data-inf-toggle]');
    if (toggleButton !== null) {
      var kind = toggleButton.getAttribute('data-inf-toggle');
      setToggle(kind, kind === 'states' ? !state.showStates : !state.showNav);
    }
  }, true);
  stage.addEventListener('mouseover', function (event) {
    if (!isCanvas() || selectMode(event)) return;
    var target = event.target;
    var edge = triggerEdgeOf(target);
    if (edge === null || edge.id === state.hoveredTriggerEdge) return;
    state.hoveredTriggerEdge = edge.id;
    setTargetGlow(edge.to);
    renderEdges();
  });
  stage.addEventListener('mouseout', function (event) {
    if (state.hoveredTriggerEdge === '') return;
    var target = event.target;
    var related = event.relatedTarget;
    if (related instanceof Element && triggerEdgeOf(related) !== null) return;
    if (target instanceof Element && triggerEdgeOf(target) === null) return;
    state.hoveredTriggerEdge = '';
    clearTargetGlow();
    renderEdges();
  });
  stage.addEventListener('pointerdown', function (event) {
    if (!isCanvas() || selectMode(event) || event.button !== 0) return;
    world.style.transition = 'none';
    var target = event.target;
    if (!(target instanceof Element)) return;
    var head = target.closest('.lcoder-inf-board-head');
    if (head !== null) {
      var board = head.closest('.lcoder-tpl-page[data-lcoder-board]');
      var box = boxOf(board === null ? '' : (board.getAttribute('data-tpl-page-id') || ''));
      if (board === null || box === null) return;
      state.drag = { id: board.getAttribute('data-tpl-page-id'), startX: event.clientX, startY: event.clientY, originX: box.x, originY: box.y };
      selectPage(board.getAttribute('data-tpl-page-id') || '');
      if (typeof stage.setPointerCapture === 'function') stage.setPointerCapture(event.pointerId);
      event.preventDefault();
      return;
    }
    if (target.closest('[data-lcoder-canvas-chrome]') !== null) return;
    if (target.closest('.lcoder-tpl-page[data-lcoder-board]') !== null) return;
    state.pan = { startX: event.clientX, startY: event.clientY, originX: state.x, originY: state.y };
    stage.classList.add('is-panning');
    if (typeof stage.setPointerCapture === 'function') stage.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  stage.addEventListener('pointermove', function (event) {
    if (state.drag !== null) {
      var dx = (event.clientX - state.drag.startX) / state.scale;
      var dy = (event.clientY - state.drag.startY) / state.scale;
      state.custom[state.drag.id] = { x: state.drag.originX + dx, y: state.drag.originY + dy };
      applyPositions();
      renderEdges();
      return;
    }
    if (state.pan !== null) {
      state.x = state.pan.originX + event.clientX - state.pan.startX;
      state.y = state.pan.originY + event.clientY - state.pan.startY;
      applyTransform();
    }
  });
  function endDrag() {
    state.drag = null;
    state.pan = null;
    stage.classList.remove('is-panning');
  }
  stage.addEventListener('pointerup', endDrag);
  stage.addEventListener('pointercancel', endDrag);
  stage.addEventListener('wheel', function (event) {
    if (!isCanvas() || selectMode(event)) return;
    event.preventDefault();
    zoomAt(event.deltaY < 0 ? 1.12 : 1 / 1.12, event.clientX, event.clientY);
  }, { passive: false });
  stage.addEventListener('dblclick', function (event) {
    if (!isCanvas() || selectMode(event)) return;
    var target = event.target;
    if (!(target instanceof Element)) return;
    var board = target.closest('.lcoder-tpl-page[data-lcoder-board]');
    if (board === null) return;
    var id = board.getAttribute('data-tpl-page-id') || '';
    focusBoard(id);
    selectPage(id);
    notifyOpenSingle(id);
  });
  window.addEventListener('message', function (event) {
    var data = event && event.data;
    if (!data || typeof data !== 'object') return;
    if (data.type === 'lcoder-switch-page') {
      selectPage(String(data.pageId || ''));
      if (isCanvas()) focusBoard(state.selected);
      return;
    }
    if (data.type === 'lcoder-set-mobile-size') {
      var width = Number(data.width || 0);
      var height = Number(data.height || 0);
      if (width > 0) state.mobile.width = clamp(width, 320, 480);
      if (height > 0) state.mobile.height = height;
      syncBoardSizes();
      layout();
      if (isCanvas()) focusBoard(state.selected);
      return;
    }
    if (data.type === 'lcoder-preview-state') { setPreviewState(data.state); return; }
    if (data.type === 'lcoder-canvas-restore') { restoreAll(); return; }
    if (data.type === 'lcoder-set-layout') {
      var layoutName = data.layout === 'canvas' ? 'canvas' : 'single';
      document.body.setAttribute('data-canvas-layout', layoutName);
      if (layoutName === 'canvas') { layout(); fitAll(); } else { state.x = 0; state.y = 0; state.scale = 1; }
    }
  });
  window.__lcoderSetPreviewState = setPreviewState;
  window.__lcoderRestoreCanvas = restoreAll;
  window.__lcoderSetMobileSize = function (width, height) {
    state.mobile.width = clamp(Number(width) || state.mobile.width, 320, 480);
    state.mobile.height = Number(height) || state.mobile.height;
    syncBoardSizes();
    layout();
  };
  // 画布内导航切页也会改 body 上的激活页：选中态与浮层挂载点跟着走。
  if (typeof MutationObserver === 'function') {
    new MutationObserver(function () {
      var active = document.body.getAttribute('data-active-page') || '';
      if (active === '' || active === state.selected) return;
      selectPage(active);
      if (isCanvas()) focusBoard(active);
    }).observe(document.body, { attributes: true, attributeFilter: ['data-active-page'] });
  }
  readMobileSize();
  layout();
  if (isCanvas()) fitAll();
  var first = boards()[0];
  selectPage(state.selected !== '' ? state.selected : (first === undefined ? '' : (first.getAttribute('data-tpl-page-id') || '')));
  var initialPreview = document.body.getAttribute('data-preview-state');
  if (initialPreview !== null && initialPreview !== '') setPreviewState(initialPreview);
})()`
}

/**
 * 把页面与连线清单序列化进文档；`<` 转义避免正文里出现提前闭合的 script。
 * @param manifest - 页面顺序与连线。
 * @returns 可直接嵌入 `<script type="application/json">` 的文本。
 */
function serializeCanvasManifest(manifest: TemplateCanvasManifest): string {
  return JSON.stringify(manifest).replaceAll('<', '\\u003c')
}

/**
 * 渲染一份可嵌入 iframe 的模板画布文档。
 * @param input - 页面、主题、设计系统、布局与初始预览态。
 * @returns 单文件 HTML；`body` 上的 `data-canvas-layout` 决定单页或画布。
 */
export function renderTemplateCanvasHtml(input: RenderTemplateCanvasInput): string {
  const layout: TemplateCanvasLayout = input.layout === 'canvas' ? 'canvas' : 'single'
  const stageTheme: 'light' | 'dark' = input.stageTheme ?? input.theme
  const mobileSize = input.mobileSize ?? DEFAULT_CANVAS_MOBILE_SIZE
  const manifest: TemplateCanvasManifest = {
    pages: input.pages.map(page => ({ pageId: page.pageId, pageName: page.pageName, portal: page.portal })),
    edges: collectTemplateCanvasEdges(input.pages, input.t),
  }
  const activeRules = input.pages
    .map(page => `body[data-active-page="${page.pageId}"] .lcoder-tpl-page[data-tpl-page-id="${page.pageId}"] { display: block; }`)
    .join('\n')
  const previewState = input.previewState === undefined || input.previewState === 'normal'
    ? ''
    : ` data-preview-state="${input.previewState}"`
  return `<!doctype html>
<html lang="zh-CN" data-theme="${input.theme}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeCanvasAttribute(input.templateName)}</title>
<style>
${input.library.tokensCss}
${SHARED_SPECIMEN_BASE_CSS}
${input.library.baseCss}
${CANVAS_LAYOUT_CSS}
${canvasAccentOverrideCss(input.accentOverride)}
${PATTERN_PREVIEW_CSS}
${TEMPLATE_CANVAS_CSS}
${input.framed === false ? TEMPLATE_UNFRAMED_CSS : ''}
${activeRules}
</style>
</head>
<body data-active-page="${escapeCanvasAttribute(input.activePageId)}" data-template-name="${escapeCanvasAttribute(input.templateName)}" data-canvas-layout="${layout}" data-framed="${input.framed === false ? 'false' : 'true'}" data-stage-theme="${stageTheme}" data-mobile-width="${String(mobileSize.width)}" data-mobile-height="${String(mobileSize.height)}"${previewState}>
<div class="lcoder-inf-stage">
  <div class="lcoder-inf-grid" aria-hidden="true"></div>
  <div class="lcoder-inf-world">
    <div class="lcoder-inf-lane" data-lane="mobile" data-lcoder-canvas-chrome><span class="lcoder-inf-lane-dot mobile"></span><span>${escapeCanvasText(input.t('protoTpl.canvas.laneMobile'))}</span><span class="lcoder-inf-lane-meta">${String(mobileSize.width)}×${String(mobileSize.height)}</span></div>
    <div class="lcoder-inf-lane" data-lane="desktop" data-lcoder-canvas-chrome><span class="lcoder-inf-lane-dot desktop"></span><span>${escapeCanvasText(input.t('protoTpl.canvas.laneDesktop'))}</span><span class="lcoder-inf-lane-meta">1280×800</span></div>
    <div class="lcoder-inf-lane" data-lane="states" data-lcoder-canvas-chrome><span class="lcoder-inf-lane-dot states"></span><span>${escapeCanvasText(input.t('protoTpl.canvas.laneStates'))}</span></div>
    <svg class="lcoder-inf-edges" data-lcoder-canvas-chrome xmlns="http://www.w3.org/2000/svg"><g data-inf-edges></g></svg>
${input.pages.map((page, index) => pageSectionHtml(page, index, mobileSize, input.t)).join('\n')}
${stateCardsHtml(input.t)}
  </div>
  <div class="lcoder-inf-float" data-lcoder-canvas-chrome><strong data-inf-current></strong><span data-inf-meta></span></div>
  <div class="lcoder-inf-bar" data-lcoder-canvas-chrome>
    <button type="button" class="lcoder-inf-icon" data-inf-zoom-action="out" data-tip-align="start" data-tip="${escapeCanvasAttribute(input.t('protoTpl.canvas.zoomOut'))}" aria-label="${escapeCanvasAttribute(input.t('protoTpl.canvas.zoomOut'))}"><svg viewBox="0 0 24 24" aria-hidden="true"><line x1="5" y1="12" x2="19" y2="12"/></svg></button>
    <span class="lcoder-inf-zoom" data-inf-zoom>100%</span>
    <button type="button" class="lcoder-inf-icon" data-inf-zoom-action="in" data-tip="${escapeCanvasAttribute(input.t('protoTpl.canvas.zoomIn'))}" aria-label="${escapeCanvasAttribute(input.t('protoTpl.canvas.zoomIn'))}"><svg viewBox="0 0 24 24" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg></button>
    <span class="lcoder-inf-sep"></span>
    <button type="button" class="lcoder-inf-icon" data-inf-zoom-action="fit" data-tip="${escapeCanvasAttribute(input.t('protoTpl.canvas.fitAll'))}" aria-label="${escapeCanvasAttribute(input.t('protoTpl.canvas.fitAll'))}"><svg viewBox="0 0 24 24" aria-hidden="true"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg></button>
    <button type="button" class="lcoder-inf-icon" data-inf-zoom-action="restore" data-tip="${escapeCanvasAttribute(input.t('protoTpl.canvas.restore'))}" aria-label="${escapeCanvasAttribute(input.t('protoTpl.canvas.restore'))}"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg></button>
    <span class="lcoder-inf-sep"></span>
    <button type="button" class="lcoder-inf-icon is-on" data-inf-edge-cycle data-inf-edge-mode="selected" data-tip="${escapeCanvasAttribute(input.t('protoTpl.canvas.edgeTipSelected'))}" aria-label="${escapeCanvasAttribute(input.t('protoTpl.canvas.edgeTipSelected'))}"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="18" r="2.5"/><circle cx="19" cy="6" r="2.5"/><path d="M7.5 18H12a3 3 0 0 0 3-3V9a3 3 0 0 1 3-3h-1.5"/></svg></button>
    <button type="button" class="lcoder-inf-icon is-on" data-inf-toggle="states" aria-pressed="true" data-tip="${escapeCanvasAttribute(input.t('protoTpl.canvas.statesTipOn'))}" aria-label="${escapeCanvasAttribute(input.t('protoTpl.canvas.statesTipOn'))}"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="14" rx="2"/><line x1="7" y1="9" x2="17" y2="9"/><line x1="7" y1="13" x2="13" y2="13"/></svg></button>
    <button type="button" class="lcoder-inf-icon" data-inf-toggle="nav" data-tip-align="end" aria-pressed="false" data-tip="${escapeCanvasAttribute(input.t('protoTpl.canvas.navTipOff'))}" aria-label="${escapeCanvasAttribute(input.t('protoTpl.canvas.navTipOff'))}"><svg viewBox="0 0 24 24" aria-hidden="true"><polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg></button>
  </div>
</div>
<script type="application/json" id="lcoder-inf-manifest">${serializeCanvasManifest(manifest)}</script>
<script>
${templatePageScript(input.t)}
</script>
<script>
${canvasRuntimeScript(input.t)}
</script>
</body>
</html>`
}

/**
 * 读取画布文档里的清单；文档缺失或损坏时返回 null。
 * @param html - 画布单文件 HTML。
 * @returns 页面顺序与连线，或 null。
 */
export function readTemplateCanvasManifest(html: string): TemplateCanvasManifest | null {
  if (html.trim() === '' || typeof DOMParser === 'undefined') return null
  const document = new DOMParser().parseFromString(html, 'text/html')
  const node = document.getElementById('lcoder-inf-manifest')
  if (node === null) return null
  try {
    const parsed: unknown = JSON.parse(node.textContent)
    if (typeof parsed !== 'object' || parsed === null) return null
    const value = parsed as { pages?: unknown; edges?: unknown }
    return {
      pages: Array.isArray(value.pages)
        ? value.pages.filter((entry): entry is TemplateCanvasManifest['pages'][number] => (
          typeof entry === 'object' && entry !== null
          && typeof Reflect.get(entry, 'pageId') === 'string'
          && typeof Reflect.get(entry, 'pageName') === 'string'
        ))
        : [],
      edges: Array.isArray(value.edges)
        ? value.edges.filter((entry): entry is TemplateCanvasEdge => (
          typeof entry === 'object' && entry !== null
          && typeof Reflect.get(entry, 'id') === 'string'
          && typeof Reflect.get(entry, 'from') === 'string'
          && typeof Reflect.get(entry, 'to') === 'string'
          && typeof Reflect.get(entry, 'label') === 'string'
        ))
        : [],
    }
  } catch {
    return null
  }
}

/** 改写 body 上的预览态属性；其余状态交给运行时在载入后演练。 */
export function setTemplateStudioPreviewState(
  html: string,
  state: TemplatePreviewState,
): string {
  const cleared = html.replace(/ data-preview-state="[^"]*"/iu, '')
  if (state === 'normal') return cleared
  return cleared.replace(/<body\b/iu, () => `<body data-preview-state="${state}"`)
}

/** 改写 body 上的布局属性；不重载 DOM，只切单页/画布定位规则。 */
export function setTemplateStudioLayout(html: string, layout: TemplateCanvasLayout): string {
  const next: TemplateCanvasLayout = layout === 'canvas' ? 'canvas' : 'single'
  if (/<body[^>]*\bdata-canvas-layout="[^"]*"/iu.test(html)) {
    return html.replace(
      /(<body[^>]*\bdata-canvas-layout=")[^"]*(")/iu,
      (_matched, before: string, after: string) => `${before}${next}${after}`,
    )
  }
  return html.replace(/<body\b/iu, () => `<body data-canvas-layout="${next}"`)
}

/** 改写 body 上的手机画板尺寸；运行时据此热更新画板。 */
export function setTemplateStudioMobileSize(html: string, size: TemplateCanvasMobileSize): string {
  const width = String(Math.max(1, Math.round(size.width)))
  const height = String(Math.max(1, Math.round(size.height)))
  let next = html
    .replace(/ data-mobile-width="[^"]*"/iu, '')
    .replace(/ data-mobile-height="[^"]*"/iu, '')
  next = next.replace(/<body\b/iu, () => `<body data-mobile-width="${width}" data-mobile-height="${height}"`)
  return next
}
