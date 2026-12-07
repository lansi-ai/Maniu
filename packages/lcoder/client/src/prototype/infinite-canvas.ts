/**
 * 模板预览的统一运行时：单页精调画框与资源库无限画布共用同一份文档骨架。
 *
 * 两种布局只是同一份 DOM 的两套定位规则：`single` 居中显示激活页并自然滚动，
 * `canvas` 把所有页面同时铺进泳道并叠加状态规范卡。布局开关只改
 * `body[data-canvas-layout]`，不重载 iframe；`lcoder-set-layout` 消息也走同一入口。
 *
 * 零污染红线：`section[data-tpl-page-id]` 内只放 `.lcoder-phone-body` / `.lcoder-desktop-body`
 * 页面正文；画布工具条、泳道标题、演练浮层与状态卡都标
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

/** 状态规范卡节点 id。 */
export const CANVAS_STATE_SHEET = 'state:sheet'
export const CANVAS_STATE_MODAL = 'state:modal'
export const CANVAS_STATE_LOADING = 'state:loading'
export const CANVAS_STATE_TOASTS = 'state:toasts'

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
  /**
   * 是否让有框手机单页预览按画布容器等比缩放；缺省不缩放。
   * 只有工作室的有框单页预览显式开启，嵌入预览与无限画布保持既有行为。
   */
  readonly mobileFit?: boolean | undefined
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

/**
 * 工作室有框单页手机预览的等比缩放样式。
 *
 * 逻辑画板恒为 390×844，四周各 24px 留白，缩放比由运行时写进 `--lcoder-mobile-fit`
 * （挂在 documentElement 上，热更新整块换掉画板节点也不会丢）。
 *
 * 用 `transform` 而不是 CSS `zoom`：标尺、编辑覆盖层、体检红框与点选截图全部按
 * `getBoundingClientRect()` 的屏幕矩形工作，`transform` 下矩形含缩放而 `offsetWidth`
 * 仍是布局宽度，既有换算（`rect.width / offsetWidth`）正好得到缩放比；`zoom` 的
 * 矩形与 offset 语义随 Chromium 版本变化，会把标尺与覆盖层带偏。
 */
const MOBILE_FIT_CSS = `
/* ── 工作室有框单页手机预览：按真实画布容器等比缩放 ── */
body[data-mobile-fit="true"][data-canvas-layout="single"] .lcoder-canvas-mobile {
  height: 100vh; min-height: 100vh; overflow: hidden;
}
body[data-mobile-fit="true"][data-canvas-layout="single"] .lcoder-phone {
  width: 390px; height: 844px; min-height: 844px; max-height: none;
  /* 画框 8px 描边随画板一起缩放：按同一比例上移，390×844 画板正好落在 24px 留白里。 */
  margin-top: calc(-8px * var(--lcoder-mobile-fit, 1));
  transform: scale(var(--lcoder-mobile-fit, 1));
  transform-origin: top center;
}`

/** 无限画布样式：画布工具条、泳道、画板与状态规范卡。 */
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

/* 悬浮工具条：顶部当前页与底部缩放、全览。 */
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
 * 单页内点击直接切页：带 data-go-page / data-nav-page / data-page 的元素或祖先、
 * 指向 `#tpl-page-*` 的锚点按页面 id 或页面名匹配；普通底部导航与侧栏导航没有标注时，
 * 先按文本匹配同端页面名，再按导航序号落到第 N 个同端页面。Alt 点击与选择模式放行给
 * 检查器上报元素，不在这里跳页；同一规则也保护浮层委托，Alt 点按钮不会弹抽屉。
 * 画布总览（body[data-canvas-layout="canvas"]）不接管点击：整页只是一块画板，
 * 单击留给选中、拖动与缩放，双击才进单页，页内跳转只在单页模式生效。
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
    // 画布总览里点击属于画板手势（选中/拖动/缩放），不处理任何页内跳页委托。
    if (document.body.getAttribute('data-canvas-layout') === 'canvas') return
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
      // 带业务标识（如 spec/coupon/ship）的入口由页面自己的抽屉处理，宿主不弹通用占位浮层。
      var entry = sheet !== null ? sheet : modal
      var attr = sheet !== null ? 'data-open-sheet' : 'data-open-modal'
      var value = (entry.getAttribute(attr) || '').trim()
      if (value !== '' && value !== 'true') return
      if (event.defaultPrevented) return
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
 * 无限画布运行时：泳道排布、缩放平移、状态演练与一键还原。
 *
 * 只按数据属性工作，不猜业务文案；工具条按钮全部在此绑定。
 * 选择模式（Alt 或 `documentElement.dataset.lcoderSelectMode`）下所有手势直接放行。
 * @param t - 取词函数；工具条与状态卡文案全部来自词典。
 * @returns 可内联进画布文档的脚本源码。
 */
function canvasRuntimeScript(t: Translate): string {
  const overlayOptions = JSON.stringify(patternOverlayOptions(t)).replaceAll('<', '\\u003c')
  return `(function () {
  var OPTIONS = ${overlayOptions};
  var stage = document.querySelector('.lcoder-inf-stage');
  var world = stage === null ? null : stage.querySelector('.lcoder-inf-world');
  if (stage === null || world === null) return;
  var ZOOM_MIN = ${String(CANVAS_ZOOM_MIN)};
  var ZOOM_MAX = ${String(CANVAS_ZOOM_MAX)};
  var MOBILE_COLUMNS = 4;
  var state = {
    scale: 1, x: 0, y: 0,
    selected: document.body.getAttribute('data-active-page') || '',
    mobile: { width: 390, height: 844 },
    positions: {},
    custom: {},
    sim: 'normal',
    drag: null,
    pan: null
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
    applyPositions();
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
  function restoreAll() {
    state.custom = {};
    state.sim = 'normal';
    setPreviewState('normal');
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
  }, true);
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
    if (data.type === 'lcoder-focus-element') {
      var focusPageId = String(data.pageId || '');
      if (focusPageId !== '' && focusPageId !== state.selected) selectPage(focusPageId);
      if (!isCanvas()) return;
      var focusRect = data.rect;
      if (focusRect === null || typeof focusRect !== 'object') return;
      var focusX = Number(focusRect.x);
      var focusY = Number(focusRect.y);
      var focusWidth = Number(focusRect.width);
      var focusHeight = Number(focusRect.height);
      if (!isFinite(focusX) || !isFinite(focusY) || !isFinite(focusWidth) || !isFinite(focusHeight)) return;
      var focusView = rect();
      var focusScale = state.scale < 0.85 ? 0.85 : state.scale;
      var worldX = (focusX + focusWidth / 2 - state.x) / state.scale;
      var worldY = (focusY + focusHeight / 2 - state.y) / state.scale;
      world.style.transition = 'transform .28s ease';
      state.scale = focusScale;
      state.x = focusView.w / 2 - worldX * focusScale;
      state.y = focusView.h / 2 - worldY * focusScale;
      applyTransform();
      window.setTimeout(function () { world.style.transition = ''; }, 320);
      return;
    }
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
 * 工作室有框单页手机预览的等比缩放运行时。
 *
 * 只按真实画布容器 `.lcoder-canvas-mobile` 的 `clientWidth` / `clientHeight` 测量可用
 * 宽高（四周各 24px 留白、逻辑画板 390×844、上限 1.5 倍），不猜窗口尺寸。触发点覆盖
 * 最大化、还原、拖动窗口与拖动右栏分隔线：容器尺寸变化（ResizeObserver 挂在热更新
 * 不会换掉的舞台上）、切页（body 的激活页属性）与宿主注入并排对比角标（documentElement
 * 子节点）。并排对比由宿主按视口整体缩放，画布展示层不再叠加等比缩放。
 * @returns 可内联进画布文档的脚本源码。
 */
function mobileFitScript(): string {
  return `(function () {
  var ARTBOARD_WIDTH = ${String(DEFAULT_CANVAS_MOBILE_SIZE.width)};
  var ARTBOARD_HEIGHT = ${String(DEFAULT_CANVAS_MOBILE_SIZE.height)};
  var GUTTER = 48;
  var MAX_FIT = 1.5;
  var body = document.body;
  var root = document.documentElement;
  var stage = document.querySelector('.lcoder-inf-stage');
  if (stage === null) return;
  function setFit(value) {
    root.style.setProperty('--lcoder-mobile-fit', String(Math.round(value * 10000) / 10000));
  }
  function container() {
    var active = body.getAttribute('data-active-page') || '';
    if (active === '') return null;
    var section = document.querySelector('.lcoder-tpl-page[data-tpl-page-id="' + active + '"]');
    var found = section === null ? null : section.querySelector('.lcoder-canvas-mobile');
    if (found === null || found.clientWidth <= 0 || found.clientHeight <= 0) return null;
    return found;
  }
  function apply() {
    var enabled = body.getAttribute('data-mobile-fit') === 'true'
      && body.getAttribute('data-canvas-layout') === 'single'
      && document.querySelector('[data-testid="prototype-compare-badge"]') === null;
    if (!enabled) { setFit(1); return; }
    // 量不到真实容器时保持上一帧的缩放：切页与热更新换掉节点的那一帧不会把画板弹回 1 倍。
    var box = container();
    if (box === null) return;
    var fit = Math.min(MAX_FIT, (box.clientWidth - GUTTER) / ARTBOARD_WIDTH, (box.clientHeight - GUTTER) / ARTBOARD_HEIGHT);
    setFit(fit > 0 ? fit : 1);
  }
  if (typeof ResizeObserver === 'function') new ResizeObserver(apply).observe(stage);
  window.addEventListener('resize', apply);
  if (typeof MutationObserver === 'function') {
    new MutationObserver(apply).observe(body, { attributes: true, attributeFilter: ['data-active-page', 'data-canvas-layout'] });
    new MutationObserver(apply).observe(root, { childList: true });
  }
  apply();
})()`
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
  const mobileFit = input.mobileFit === true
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
${mobileFit ? MOBILE_FIT_CSS : ''}
${activeRules}
</style>
</head>
<body data-active-page="${escapeCanvasAttribute(input.activePageId)}" data-template-name="${escapeCanvasAttribute(input.templateName)}" data-canvas-layout="${layout}" data-framed="${input.framed === false ? 'false' : 'true'}" data-stage-theme="${stageTheme}" data-mobile-width="${String(mobileSize.width)}" data-mobile-height="${String(mobileSize.height)}"${previewState}${mobileFit ? ' data-mobile-fit="true"' : ''}>
<div class="lcoder-inf-stage">
  <div class="lcoder-inf-grid" aria-hidden="true"></div>
  <div class="lcoder-inf-world">
    <div class="lcoder-inf-lane" data-lane="mobile" data-lcoder-canvas-chrome><span class="lcoder-inf-lane-dot mobile"></span><span>${escapeCanvasText(input.t('protoTpl.canvas.laneMobile'))}</span><span class="lcoder-inf-lane-meta">${String(mobileSize.width)}×${String(mobileSize.height)}</span></div>
    <div class="lcoder-inf-lane" data-lane="desktop" data-lcoder-canvas-chrome><span class="lcoder-inf-lane-dot desktop"></span><span>${escapeCanvasText(input.t('protoTpl.canvas.laneDesktop'))}</span><span class="lcoder-inf-lane-meta">1280×800</span></div>
    <div class="lcoder-inf-lane" data-lane="states" data-lcoder-canvas-chrome><span class="lcoder-inf-lane-dot states"></span><span>${escapeCanvasText(input.t('protoTpl.canvas.laneStates'))}</span></div>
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
  </div>
</div>
<script>
${templatePageScript(input.t)}
</script>
<script>
${canvasRuntimeScript(input.t)}
</script>
${mobileFit ? `<script>
${mobileFitScript()}
</script>` : ''}
</body>
</html>`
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
