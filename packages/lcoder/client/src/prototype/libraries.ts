/**
 * 原型组件素材库模型、内置 11 套可执行设计系统包、规范包序列化与本地持久化。
 *
 * 每套设计系统由四份内容构成：`tokensCss` 是含亮/暗双主题的单一令牌源，
 * `baseCss` 是风格专属补充样式，`designSpec` 是平台无关的 `DESIGN.md` 正文，
 * `suitability` 与 `densityLabel` 给出适用场景和密度。`designTokens`、
 * `componentGuidelines`、`previewHtml` 保留为派生字段，存量提示词与面板继续可用。
 */

import { useEffect, useState } from 'react'
import { translate, type MessageKey, type Translate } from '../locale.ts'
import { ZH } from '../locale-zh.ts'
import { browserStorage } from '../prefs.ts'
import type { PrototypeDevice } from './recommend.ts'

/** 预览主色覆写只接受合法的 6 位十六进制色值。 */
const ACCENT_HEX_PATTERN = /^#[0-9a-fA-F]{6}$/

/** 素材库的适用与不适用场景；条目都是界面词典键。 */
export interface LibrarySuitability {
  readonly bestFor: readonly MessageKey[]
  readonly avoidFor: readonly MessageKey[]
}

/** 组件素材库数据模型。 */
export interface PrototypeLibrary {
  readonly id: string
  readonly name: string
  readonly summary: string
  readonly tags: readonly string[]
  readonly builtin: boolean
  readonly palette: readonly string[]
  /** 单一设计令牌源；必须同时含 `:root` 与 `[data-theme="dark"]`。 */
  readonly tokensCss: string
  /** 风格专属补充样式，叠加在统一基础组件层之上。 */
  readonly baseCss: string
  /** 平台无关的 `DESIGN.md` 正文。 */
  readonly designSpec: string
  /** 密度名称的界面词典键。 */
  readonly densityLabel: MessageKey
  readonly suitability: LibrarySuitability
  /** 派生字段：完整令牌 CSS。 */
  readonly designTokens: string
  /** 派生字段：`DESIGN.md` 正文。 */
  readonly componentGuidelines: string
  /** 派生字段：统一组件展板的亮色 HTML。 */
  readonly previewHtml: string
  readonly updatedAt?: string | undefined
  /** 来自云端时保留维护字段；本机资源为 undefined。 */
  readonly cloudId?: string | undefined
  readonly cloudStatus?: 'draft' | 'published' | 'archived' | undefined
  readonly cloudRevision?: number | undefined
  /** 本机已安装的云端版本；`null` 表示尚未获取。本机资源为 undefined。 */
  readonly cloudInstalledRevision?: number | null | undefined
}

/** 新建或编辑自定义素材库时的输入载荷。 */
export interface PrototypeLibraryDraft {
  readonly name: string
  readonly summary: string
  readonly tags: readonly string[]
  readonly palette: readonly string[]
  readonly tokensCss: string
  readonly baseCss: string
  readonly designSpec: string
  readonly densityLabel: MessageKey
  readonly suitability: LibrarySuitability
}

/** 读取后的素材库完整状态：内置在前、自定义在后，外加当前默认库标识。 */
export interface PrototypeLibraryState {
  readonly libraries: readonly PrototypeLibrary[]
  readonly customLibraries: readonly PrototypeLibrary[]
  readonly defaultLibraryId: string
}

/** 最小本地存储接口；便于在测试中注入隔离存储。 */
export interface LibraryStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

/** 设计系统包的文件名，也是 `buildDesignSystemFiles` 的键集合。 */
export const DESIGN_SYSTEM_FILE_NAMES = [
  'tokens.css',
  'base.css',
  'DESIGN.md',
  'manifest.json',
] as const

/** 一份设计系统包里的单个文件名。 */
export type DesignSystemFileName = (typeof DESIGN_SYSTEM_FILE_NAMES)[number]

/** 一套设计系统落盘所需的四份内容。 */
export type DesignSystemFiles = Readonly<Record<DesignSystemFileName, string>>

/** 默认内置素材库标识。 */
export const DEFAULT_PROTOTYPE_LIBRARY_ID = 'modern-glass'

/** 旧版本内置标识到当前标识的映射；读取存量偏好与规范包时先解析别名。 */
export const LEGACY_LIBRARY_ID_ALIASES: Readonly<Record<string, string>> = {
  'heroui-glass': 'modern-glass',
  'enterprise-admin': 'crisp-compact',
  'mobile-card': 'soft-card',
}

/** 允许的密度词典键；导入规范包时用来拒绝未知值。 */
export const DENSITY_LABEL_KEYS = [
  'library.density.compact',
  'library.density.balanced',
  'library.density.airy',
  'library.density.roomy',
  'library.density.classic',
  'library.density.arcade',
  'library.density.epic',
] as const satisfies readonly MessageKey[]

/** 自定义素材库 localStorage 存储键。 */
export const PROTOTYPE_LIBRARIES_STORAGE_KEY = 'lcoder.prototype.libraries.v1'

/** 默认素材库偏好 localStorage 存储键。 */
export const PROTOTYPE_DEFAULT_LIBRARY_STORAGE_KEY = 'lcoder.prototype.default-library.v1'

/** 同页内多个组件之间广播素材库变更的事件名。 */
const LIBRARY_CHANGE_EVENT = 'lcoder:prototype-libraries-changed'

/** 导入规范包的格式标识。 */
const DESIGN_SYSTEM_PACK_FORMAT = 'lcoder.design-system-pack'

const DEFAULT_FALLBACK_PALETTE: readonly string[] = ['#6366F1', '#0F172A', '#F8FAFC']

const DEFAULT_DENSITY_LABEL: MessageKey = 'library.density.balanced'

interface BuiltinCopyKeys {
  readonly nameKey: MessageKey
  readonly nameEnKey: MessageKey
  readonly summaryKey: MessageKey
  readonly tagKeys: readonly [MessageKey, MessageKey, MessageKey]
}

const BUILTIN_COPY_KEYS: Readonly<Record<string, BuiltinCopyKeys>> = {
  'modern-glass': {
    nameKey: 'protoLib.builtin.modern-glass.name',
    nameEnKey: 'protoLib.builtin.modern-glass.nameEn',
    summaryKey: 'protoLib.builtin.modern-glass.summary',
    tagKeys: [
      'protoLib.builtin.modern-glass.best1',
      'protoLib.builtin.modern-glass.best2',
      'protoLib.builtin.modern-glass.best3',
    ],
  },
  'crisp-compact': {
    nameKey: 'protoLib.builtin.crisp-compact.name',
    nameEnKey: 'protoLib.builtin.crisp-compact.nameEn',
    summaryKey: 'protoLib.builtin.crisp-compact.summary',
    tagKeys: [
      'protoLib.builtin.crisp-compact.best1',
      'protoLib.builtin.crisp-compact.best2',
      'protoLib.builtin.crisp-compact.best3',
    ],
  },
  'minimal-linear': {
    nameKey: 'protoLib.builtin.minimal-linear.name',
    nameEnKey: 'protoLib.builtin.minimal-linear.nameEn',
    summaryKey: 'protoLib.builtin.minimal-linear.summary',
    tagKeys: [
      'protoLib.builtin.minimal-linear.best1',
      'protoLib.builtin.minimal-linear.best2',
      'protoLib.builtin.minimal-linear.best3',
    ],
  },
  'soft-card': {
    nameKey: 'protoLib.builtin.soft-card.name',
    nameEnKey: 'protoLib.builtin.soft-card.nameEn',
    summaryKey: 'protoLib.builtin.soft-card.summary',
    tagKeys: [
      'protoLib.builtin.soft-card.best1',
      'protoLib.builtin.soft-card.best2',
      'protoLib.builtin.soft-card.best3',
    ],
  },
  'retro-winform': {
    nameKey: 'protoLib.builtin.retro-winform.name',
    nameEnKey: 'protoLib.builtin.retro-winform.nameEn',
    summaryKey: 'protoLib.builtin.retro-winform.summary',
    tagKeys: [
      'protoLib.builtin.retro-winform.best1',
      'protoLib.builtin.retro-winform.best2',
      'protoLib.builtin.retro-winform.best3',
    ],
  },
  'pixel-8bit': {
    nameKey: 'protoLib.builtin.pixel-8bit.name',
    nameEnKey: 'protoLib.builtin.pixel-8bit.nameEn',
    summaryKey: 'protoLib.builtin.pixel-8bit.summary',
    tagKeys: [
      'protoLib.builtin.pixel-8bit.best1',
      'protoLib.builtin.pixel-8bit.best2',
      'protoLib.builtin.pixel-8bit.best3',
    ],
  },
  'rpg-fantasy': {
    nameKey: 'protoLib.builtin.rpg-fantasy.name',
    nameEnKey: 'protoLib.builtin.rpg-fantasy.nameEn',
    summaryKey: 'protoLib.builtin.rpg-fantasy.summary',
    tagKeys: [
      'protoLib.builtin.rpg-fantasy.best1',
      'protoLib.builtin.rpg-fantasy.best2',
      'protoLib.builtin.rpg-fantasy.best3',
    ],
  },
  'bento-pro': {
    nameKey: 'protoLib.builtin.bento-pro.name',
    nameEnKey: 'protoLib.builtin.bento-pro.nameEn',
    summaryKey: 'protoLib.builtin.bento-pro.summary',
    tagKeys: [
      'protoLib.builtin.bento-pro.best1',
      'protoLib.builtin.bento-pro.best2',
      'protoLib.builtin.bento-pro.best3',
    ],
  },
  'fintech-trust': {
    nameKey: 'protoLib.builtin.fintech-trust.name',
    nameEnKey: 'protoLib.builtin.fintech-trust.nameEn',
    summaryKey: 'protoLib.builtin.fintech-trust.summary',
    tagKeys: [
      'protoLib.builtin.fintech-trust.best1',
      'protoLib.builtin.fintech-trust.best2',
      'protoLib.builtin.fintech-trust.best3',
    ],
  },
  'warm-editorial': {
    nameKey: 'protoLib.builtin.warm-editorial.name',
    nameEnKey: 'protoLib.builtin.warm-editorial.nameEn',
    summaryKey: 'protoLib.builtin.warm-editorial.summary',
    tagKeys: [
      'protoLib.builtin.warm-editorial.best1',
      'protoLib.builtin.warm-editorial.best2',
      'protoLib.builtin.warm-editorial.best3',
    ],
  },
  'cyber-dashboard': {
    nameKey: 'protoLib.builtin.cyber-dashboard.name',
    nameEnKey: 'protoLib.builtin.cyber-dashboard.nameEn',
    summaryKey: 'protoLib.builtin.cyber-dashboard.summary',
    tagKeys: [
      'protoLib.builtin.cyber-dashboard.best1',
      'protoLib.builtin.cyber-dashboard.best2',
      'protoLib.builtin.cyber-dashboard.best3',
    ],
  },
}

/**
 * 统一组件展板的基础组件层：所有设计系统共用这一份 DOM 与语义类名，
 * 换肤只靠 `tokensCss + baseCss`，不改展板结构。
 */
export const SHARED_SPECIMEN_BASE_CSS = `* { box-sizing: border-box; scrollbar-width: thin; scrollbar-color: transparent transparent; }
html, body { overflow-x: hidden; }
::-webkit-scrollbar { width: 4px; height: 4px; }
::-webkit-scrollbar-track { background: transparent; }
::-webkit-scrollbar-thumb { background: transparent; border-radius: 999px; }
::-webkit-scrollbar-thumb:hover,
:hover::-webkit-scrollbar-thumb { background: rgba(71, 85, 105, 0.32); }
.is-scrolling::-webkit-scrollbar-thumb { background: rgba(71, 85, 105, 0.32); }
body {
  margin: 0;
  padding: 22px 24px 32px;
  background: var(--bg-canvas);
  color: var(--fg);
  font-family: var(--font-ui);
  font-size: 13.5px;
  line-height: 1.5;
  -webkit-font-smoothing: antialiased;
}
.spec-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 18px; width: 100%; }
.spec-full { grid-column: 1 / -1; }
.ui-card {
  background: var(--bg-surface);
  border: var(--border-width, 1px) solid var(--border);
  border-radius: var(--radius-card);
  box-shadow: var(--shadow-card);
  padding: 18px 20px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.ui-card-title {
  margin: 0;
  font-family: var(--font-display, var(--font-ui));
  font-size: 14.5px;
  font-weight: 700;
  letter-spacing: var(--heading-track, 0);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.ui-muted { color: var(--fg-muted); font-size: 12px; }
.ui-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.ui-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: var(--control-h);
  padding: 0 14px;
  border-radius: var(--radius-control);
  border: var(--border-width, 1px) solid transparent;
  font-family: inherit;
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
  flex-shrink: 0;
  cursor: pointer;
  transition: transform 80ms ease, opacity 120ms ease, background 120ms ease;
}
.ui-btn:active { transform: translateY(1px); }
.ui-btn-primary { background: var(--accent); color: var(--accent-fg); box-shadow: var(--shadow-btn, none); }
.ui-btn-secondary { background: var(--bg-subtle); color: var(--fg); border-color: var(--border); }
.ui-btn-tertiary { background: transparent; color: var(--fg-secondary); border-color: transparent; }
.ui-btn-tertiary:hover { background: var(--bg-subtle); }
.ui-btn-danger { background: var(--danger); color: #fff; }
.ui-btn:disabled { opacity: 0.45; cursor: not-allowed; }
.ui-input {
  width: 100%;
  height: var(--control-h);
  padding: 0 11px;
  border-radius: var(--radius-control);
  border: var(--border-width, 1px) solid var(--border);
  background: var(--bg-input);
  color: var(--fg);
  font: inherit;
  outline: none;
}
.ui-input:focus { border-color: var(--accent); box-shadow: 0 0 0 2px var(--accent-soft); }
.ui-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 9px;
  border-radius: var(--radius-pill);
  border: var(--border-width, 1px) solid var(--border-subtle);
  background: var(--bg-subtle);
  color: var(--fg-secondary);
  font-size: 11.5px;
  font-weight: 600;
  white-space: nowrap;
}
.ui-chip-accent { background: var(--accent-soft); color: var(--accent); border-color: transparent; }
.ui-chip-success { background: var(--success-soft); color: var(--success); border-color: transparent; }
.ui-chip-warning { background: var(--warning-soft); color: var(--warning); border-color: transparent; }
.ui-chip-danger { background: var(--danger-soft); color: var(--danger); border-color: transparent; }
.ui-switch {
  width: 38px;
  height: 22px;
  border-radius: var(--radius-pill);
  border: var(--border-width, 1px) solid transparent;
  background: var(--accent);
  position: relative;
  cursor: pointer;
  flex-shrink: 0;
}
.ui-switch::after {
  content: "";
  position: absolute;
  top: 2px;
  right: 2px;
  width: 16px;
  height: 16px;
  border-radius: var(--radius-pill);
  background: #fff;
}
.ui-table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
.ui-table th, .ui-table td {
  text-align: left;
  padding: var(--table-py, 9px) 10px;
  border-bottom: var(--border-width, 1px) solid var(--border-subtle);
}
.ui-table th { background: var(--bg-subtle); color: var(--fg-muted); font-size: 11.5px; font-weight: 600; }
.ui-alert {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 11px 14px;
  border-radius: var(--radius-control);
  border: var(--border-width, 1px) solid var(--accent);
  background: var(--accent-soft);
  color: var(--fg);
  font-size: 12.5px;
}
.ui-progress {
  height: 8px;
  border-radius: var(--radius-pill);
  border: var(--border-width, 1px) solid var(--border-subtle);
  background: var(--bg-subtle);
  overflow: hidden;
}
.ui-progress > i { display: block; height: 100%; width: 72%; background: var(--accent); }
/* ── 页面级布局积木：跨行业、全 token 化，10 套母版共用 ── */
.ui-hero-card {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 18px 18px 16px;
  border-radius: var(--radius-card);
  background: var(--accent);
  color: var(--accent-fg);
  box-shadow: var(--shadow-card);
  overflow: hidden;
}
.ui-hero-eyebrow { font-size: 12px; opacity: 0.86; }
.ui-hero-title {
  font-family: var(--font-display, var(--font-ui));
  font-size: 19px;
  font-weight: 700;
  line-height: 1.35;
}
.ui-hero-value { font-size: 26px; font-weight: 700; line-height: 1.2; letter-spacing: -0.01em; }
.ui-hero-meta { display: flex; flex-wrap: wrap; gap: 6px 14px; font-size: 12px; opacity: 0.9; }
.ui-kpi-strip {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  padding-top: 12px;
  border-top: var(--border-width, 1px) solid var(--border-subtle);
}
.ui-kpi {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  border-left: var(--kpi-accent-bar, 0 solid transparent);
}
.ui-kpi-value { font-size: var(--kpi-size, 16px); font-weight: 700; line-height: 1.25; font-variant-numeric: tabular-nums; }
.ui-kpi-label { font-size: 11.5px; color: var(--fg-muted); }
.ui-hero-card .ui-kpi-label { color: inherit; opacity: 0.86; }
.ui-hero-card .ui-kpi { background: transparent; border-left: 0; padding: 0; color: inherit; }
.ui-icon-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 14px 8px;
  padding: 4px 0;
}
.ui-icon-grid-3 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.ui-icon-tile {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-start;
  gap: 6px;
  min-width: 44px;
  min-height: 44px;
  padding: 6px 2px;
  border: 0;
  border-radius: var(--radius-control);
  background: transparent;
  color: var(--fg);
  font: inherit;
  text-align: center;
  cursor: pointer;
}
.ui-icon-tile:hover { background: var(--bg-subtle); }
.ui-icon-badge {
  display: grid;
  place-items: center;
  flex: 0 0 44px;
  width: 44px;
  height: 44px;
  border-radius: var(--radius-control);
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 18px;
  line-height: 1;
}
.ui-icon-label {
  max-width: 100%;
  overflow: hidden;
  font-size: 12px;
  font-weight: 500;
  line-height: 1.35;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.ui-card-grid-2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
.ui-media-card {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--bg-surface);
  color: var(--fg);
  border: var(--border-width, 1px) solid var(--border);
  border-radius: var(--radius-card);
  box-shadow: var(--shadow-card);
}
.ui-media-cover {
  display: grid;
  place-items: center;
  height: 104px;
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 28px;
  line-height: 1;
}
.ui-media-body { display: flex; flex-direction: column; gap: 6px; min-width: 0; padding: 10px 12px 12px; }
.ui-media-title { font-size: 13px; font-weight: 600; line-height: 1.4; }
.ui-media-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11.5px;
  color: var(--fg-muted);
}
.ui-record-list { display: flex; flex-direction: column; gap: 10px; }
.ui-record-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 12px 14px;
  background: var(--bg-surface);
  border: var(--border-width, 1px) solid var(--border);
  border-radius: var(--radius-card);
  box-shadow: var(--shadow-card);
}
.ui-record-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  font-size: 13px;
  font-weight: 600;
}
.ui-record-sub {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  font-size: 11.5px;
  color: var(--fg-muted);
}
.ui-kv-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  padding: 9px 0;
  border-bottom: var(--border-width, 1px) solid var(--border-subtle);
  font-size: 13px;
}
.ui-kv-row:last-child { border-bottom: 0; }
.ui-kv-row > :first-child { flex: 0 0 auto; color: var(--fg-muted); }
.ui-kv-row > :last-child { min-width: 0; text-align: right; }
.ui-subtabs {
  position: sticky;
  top: 0;
  z-index: 2;
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 -2px 12px;
  padding: 8px 2px;
  overflow-x: auto;
  background: var(--bg-canvas);
  -webkit-overflow-scrolling: touch;
  scrollbar-width: none;
  -ms-overflow-style: none;
}
.ui-subtabs::-webkit-scrollbar { display: none; }
.ui-subtab {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  min-height: 32px;
  padding: 0 13px;
  border: var(--border-width, 1px) solid transparent;
  border-radius: var(--radius-pill);
  background: var(--bg-subtle);
  color: var(--fg-secondary);
  font: inherit;
  font-size: 12.5px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
}
.ui-subtab:hover { color: var(--fg); }
.ui-subtab.is-active { background: var(--accent); color: var(--accent-fg); font-weight: 600; }
.ui-setting-list { display: flex; flex-direction: column; }
.ui-setting-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 44px;
  padding: 11px 2px;
  border-bottom: var(--border-width, 1px) solid var(--border-subtle);
  color: var(--fg);
  font-size: 13px;
}
.ui-setting-row:last-child { border-bottom: 0; }
.ui-setting-left { display: flex; align-items: center; gap: 10px; min-width: 0; }
.ui-setting-value { flex: 0 0 auto; color: var(--fg-muted); font-size: 12px; }
.ui-form-group { display: flex; flex-direction: column; gap: 6px; margin-bottom: 14px; }
.ui-form-group:last-child { margin-bottom: 0; }
.ui-form-row { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.ui-form-label { color: var(--fg-secondary); font-size: 12.5px; font-weight: 600; }
.ui-form-hint { color: var(--fg-muted); font-size: 11.5px; }
/* ── 异步与空态：跨行业、全 token 化，明暗主题自动跟随 ── */
@keyframes lcoder-shimmer {
  0% { background-position: 200% 0; }
  100% { background-position: -200% 0; }
}
@keyframes lcoder-spin {
  to { transform: rotate(360deg); }
}
.skeleton {
  display: block;
  min-height: 12px;
  border-radius: 8px;
  background: linear-gradient(90deg, var(--bg-subtle) 25%, var(--border-subtle) 50%, var(--bg-subtle) 75%);
  background-size: 200% 100%;
  animation: lcoder-shimmer 1.4s linear infinite;
}
.spinner {
  display: inline-block;
  flex: 0 0 auto;
  width: 13px;
  height: 13px;
  margin-right: 6px;
  vertical-align: -2px;
  border: 2px solid currentColor;
  border-top-color: transparent;
  border-radius: var(--radius-pill);
  opacity: 0.85;
  animation: lcoder-spin 0.7s linear infinite;
}
.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 40px 20px;
  color: var(--fg-muted);
  font-size: 12.5px;
  text-align: center;
}
.empty-icon {
  display: grid;
  place-items: center;
  width: 52px;
  height: 52px;
  border-radius: var(--radius-card);
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 22px;
  line-height: 1;
}
/* ── 企业级组件矩阵：全 token 化，明暗主题自动跟随 ── */
.specimen-select { display: flex; flex-direction: column; gap: 6px; }
.specimen-select-trigger {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  height: var(--control-h);
  padding: 0 11px;
  border: var(--border-width, 1px) solid var(--border);
  border-radius: var(--radius-control);
  background: var(--bg-input);
  color: var(--fg);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}
.specimen-select-caret { color: var(--fg-muted); font-size: 11px; }
.specimen-menu {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 5px;
  border: var(--border-width, 1px) solid var(--border);
  border-radius: var(--radius-control);
  background: var(--bg-surface);
  box-shadow: var(--shadow-card);
}
.specimen-menu-item {
  padding: 7px 9px;
  border: 0;
  border-radius: calc(var(--radius-control) - 2px);
  background: transparent;
  color: var(--fg-secondary);
  font: inherit;
  font-size: 12.5px;
  text-align: left;
  cursor: pointer;
}
.specimen-menu-item:hover { background: var(--bg-subtle); color: var(--fg); }
.specimen-menu-item.is-active { background: var(--accent-soft); color: var(--accent); font-weight: 600; }
.specimen-multiselect {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-height: var(--control-h);
  padding: 5px 8px;
  border: var(--border-width, 1px) solid var(--border);
  border-radius: var(--radius-control);
  background: var(--bg-input);
}
.specimen-multi-tag {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 4px 0 8px;
  border-radius: var(--radius-pill);
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 11.5px;
  font-weight: 600;
}
.specimen-multi-x {
  padding: 0 3px;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  line-height: 1;
  opacity: 0.7;
  cursor: pointer;
}
.specimen-multi-input {
  flex: 1 1 80px;
  min-width: 60px;
  border: 0;
  background: transparent;
  color: var(--fg);
  font: inherit;
  font-size: 12.5px;
  outline: none;
}
.specimen-date {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: var(--control-h);
  padding: 0 11px;
  border: var(--border-width, 1px) solid var(--border);
  border-radius: var(--radius-control);
  background: var(--bg-input);
  color: var(--fg);
  font-size: 12.5px;
}
.specimen-date-icon { color: var(--accent); font-size: 12px; }
.specimen-calendar {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px;
  border: var(--border-width, 1px) solid var(--border);
  border-radius: var(--radius-card);
  background: var(--bg-surface);
  box-shadow: var(--shadow-card);
}
.specimen-cal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  font-weight: 600;
}
.specimen-cal-nav { color: var(--fg-muted); letter-spacing: 4px; }
.specimen-cal-grid { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 3px; }
.specimen-cal-dow { padding: 2px 0; color: var(--fg-muted); font-size: 10.5px; text-align: center; }
.specimen-cal-day {
  display: grid;
  place-items: center;
  height: 24px;
  border-radius: calc(var(--radius-control) - 4px);
  color: var(--fg-secondary);
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
}
.specimen-cal-day.is-muted { color: var(--fg-muted); opacity: 0.55; }
.specimen-cal-day.is-range { background: var(--accent-soft); color: var(--accent); }
.specimen-cal-day.is-today { border: 1px dashed var(--accent); }
.specimen-cal-day.is-selected { background: var(--accent); color: var(--accent-fg); font-weight: 700; }
.specimen-slider {
  position: relative;
  height: 8px;
  border: var(--border-width, 1px) solid var(--border-subtle);
  border-radius: var(--radius-pill);
  background: var(--bg-subtle);
}
.specimen-slider > i { display: block; height: 100%; border-radius: inherit; background: var(--accent); }
.specimen-slider > b {
  position: absolute;
  top: 50%;
  width: 14px;
  height: 14px;
  margin-left: -7px;
  transform: translateY(-50%);
  border: 2px solid var(--accent);
  border-radius: var(--radius-pill);
  background: var(--bg-surface);
  box-shadow: var(--shadow-card);
}
.specimen-check,
.specimen-radio {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  color: var(--fg-secondary);
  font-size: 12.5px;
  cursor: pointer;
}
.specimen-check input,
.specimen-radio input {
  width: 15px;
  height: 15px;
  margin: 0;
  accent-color: var(--accent);
}
.specimen-radio input { border-radius: var(--radius-pill); }
.specimen-stepper {
  display: inline-flex;
  align-items: center;
  height: var(--control-h);
  overflow: hidden;
  border: var(--border-width, 1px) solid var(--border);
  border-radius: var(--radius-control);
  background: var(--bg-input);
}
.specimen-stepper button {
  width: 28px;
  height: 100%;
  border: 0;
  background: var(--bg-subtle);
  color: var(--fg-secondary);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}
.specimen-stepper span {
  min-width: 34px;
  text-align: center;
  font-size: 12.5px;
  font-variant-numeric: tabular-nums;
}
.specimen-tabs {
  display: flex;
  gap: 2px;
  padding: 3px;
  border-radius: var(--radius-pill);
  background: var(--bg-subtle);
}
.specimen-tab {
  flex: 1;
  padding: 6px 10px;
  border-radius: var(--radius-pill);
  color: var(--fg-muted);
  font-size: 12px;
  font-weight: 500;
  text-align: center;
}
.specimen-tab.is-active {
  background: var(--bg-surface);
  color: var(--fg);
  font-weight: 600;
  box-shadow: var(--shadow-card);
}
.specimen-breadcrumb {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--fg-muted);
  font-size: 12px;
}
.specimen-breadcrumb i { font-style: normal; opacity: 0.6; }
.specimen-breadcrumb b { color: var(--fg); font-weight: 600; }
.specimen-steps { display: flex; align-items: center; gap: 6px; margin: 0; padding: 0; list-style: none; }
.specimen-steps li { display: flex; align-items: center; gap: 6px; color: var(--fg-muted); font-size: 11.5px; }
.specimen-steps li i {
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  border-radius: var(--radius-pill);
  background: var(--bg-subtle);
  color: var(--fg-secondary);
  font-size: 10.5px;
  font-style: normal;
  font-weight: 700;
}
.specimen-steps li.is-done i { background: var(--accent-soft); color: var(--accent); }
.specimen-steps li.is-active { color: var(--fg); font-weight: 600; }
.specimen-steps li.is-active i { background: var(--accent); color: var(--accent-fg); }
.specimen-pagination { display: flex; align-items: center; gap: 4px; }
.specimen-pagination button {
  min-width: 26px;
  height: 26px;
  padding: 0 7px;
  border: var(--border-width, 1px) solid var(--border);
  border-radius: calc(var(--radius-control) - 4px);
  background: var(--bg-surface);
  color: var(--fg-secondary);
  font: inherit;
  font-size: 11.5px;
  cursor: pointer;
}
.specimen-pagination button.is-active {
  border-color: transparent;
  background: var(--accent);
  color: var(--accent-fg);
  font-weight: 700;
}
.specimen-layer { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.specimen-modal {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border: var(--border-width, 1px) solid var(--border);
  border-radius: var(--radius-card);
  background: var(--bg-surface);
  box-shadow: var(--shadow-card);
}
.specimen-modal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  color: var(--fg);
  font-size: 12.5px;
  font-weight: 700;
}
.specimen-modal-head span { color: var(--fg-muted); font-weight: 400; }
.specimen-modal-foot { display: flex; justify-content: flex-end; gap: 6px; padding-top: 2px; }
.specimen-sheet {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border: var(--border-width, 1px) solid var(--border);
  border-radius: var(--radius-card) var(--radius-card) 0 0;
  background: var(--bg-surface);
  box-shadow: var(--shadow-card);
}
.specimen-sheet-handle {
  align-self: center;
  width: 34px;
  height: 4px;
  border-radius: var(--radius-pill);
  background: var(--border);
}
.specimen-toast {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 9px 13px;
  border: var(--border-width, 1px) solid var(--border);
  border-radius: var(--radius-pill);
  background: var(--bg-surface);
  color: var(--fg);
  box-shadow: var(--shadow-card);
  font-size: 12px;
}
.specimen-toast-icon {
  display: grid;
  place-items: center;
  width: 16px;
  height: 16px;
  border-radius: var(--radius-pill);
  background: var(--success-soft);
  color: var(--success);
  font-size: 10px;
  font-weight: 700;
}
.specimen-popconfirm {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 11px 12px;
  border: var(--border-width, 1px) solid var(--border);
  border-radius: var(--radius-control);
  background: var(--bg-surface);
  color: var(--fg);
  box-shadow: var(--shadow-card);
  font-size: 12px;
}
.specimen-popconfirm-actions { display: flex; justify-content: flex-end; gap: 6px; }
.specimen-popconfirm button {
  height: 24px;
  padding: 0 9px;
  border: var(--border-width, 1px) solid var(--border);
  border-radius: calc(var(--radius-control) - 4px);
  background: var(--bg-subtle);
  color: var(--fg-secondary);
  font: inherit;
  font-size: 11.5px;
  cursor: pointer;
}
.specimen-popconfirm .specimen-popconfirm-ok { border-color: transparent; background: var(--danger); color: #fff; }
.specimen-alert {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 12px;
  border: var(--border-width, 1px) solid transparent;
  border-radius: var(--radius-control);
  color: var(--fg);
  font-size: 12px;
}
.specimen-alert strong { font-weight: 700; }
.specimen-alert.is-info { background: var(--accent-soft); border-color: var(--accent); }
.specimen-alert.is-success { background: var(--success-soft); border-color: var(--success); }
.specimen-alert.is-warning { background: var(--warning-soft); border-color: var(--warning); }
.specimen-alert.is-danger { background: var(--danger-soft); border-color: var(--danger); }
.specimen-upload {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 14px;
  border: 1px dashed var(--border);
  border-radius: var(--radius-card);
  background: var(--bg-subtle);
  color: var(--fg-secondary);
  font-size: 12px;
}
.specimen-upload-icon {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  border-radius: var(--radius-control);
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 15px;
}
.specimen-upload b { display: block; color: var(--fg); font-size: 12.5px; font-weight: 600; }
.specimen-avatars { display: inline-flex; align-items: center; }
.specimen-avatar {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  margin-left: -8px;
  border: 2px solid var(--bg-surface);
  border-radius: var(--radius-pill);
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 11px;
  font-weight: 700;
}
.specimen-avatar:first-child { margin-left: 0; }
.specimen-avatar.is-more { background: var(--bg-subtle); color: var(--fg-muted); }
.specimen-rating {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  color: var(--warning);
  font-size: 14px;
  letter-spacing: 1px;
}
.specimen-rating span { margin-left: 4px; color: var(--fg-muted); font-size: 11.5px; letter-spacing: 0; }
.specimen-badge {
  display: inline-grid;
  place-items: center;
  min-width: 20px;
  height: 20px;
  padding: 0 6px;
  border-radius: var(--radius-pill);
  background: var(--bg-subtle);
  color: var(--fg-secondary);
  font-size: 10.5px;
  font-weight: 700;
}
.specimen-badge.is-accent { background: var(--accent); color: var(--accent-fg); }
.specimen-badge.is-danger { background: var(--danger); color: #fff; }
.specimen-kpi { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
.specimen-kpi-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 10px 11px;
  border: var(--border-width, 1px) solid var(--border);
  border-radius: var(--radius-control);
  background: var(--bg-subtle);
}
.specimen-kpi-value { font-size: 17px; font-weight: 700; line-height: 1.2; font-variant-numeric: tabular-nums; }
.specimen-kpi-label { color: var(--fg-muted); font-size: 11px; }
.specimen-kpi-delta { color: var(--fg-muted); font-size: 10.5px; font-weight: 600; }
.specimen-kpi-delta.is-up { color: var(--success); }
.specimen-kpi-delta.is-down { color: var(--danger); }
.specimen-timeline { display: flex; flex-direction: column; gap: 10px; margin: 0; padding: 0 0 0 2px; list-style: none; }
.specimen-timeline li { position: relative; display: flex; align-items: flex-start; gap: 9px; padding-left: 12px; font-size: 12px; }
.specimen-timeline li::before {
  content: "";
  position: absolute;
  top: 4px;
  left: 0;
  width: 7px;
  height: 7px;
  border-radius: var(--radius-pill);
  background: var(--border);
}
.specimen-timeline li::after {
  content: "";
  position: absolute;
  top: 14px;
  bottom: -10px;
  left: 3px;
  width: 1px;
  background: var(--border-subtle);
}
.specimen-timeline li:last-child::after { display: none; }
.specimen-timeline li.is-done::before { background: var(--accent); }
.specimen-timeline li.is-active::before { background: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft); }
.specimen-timeline div { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.specimen-timeline b { color: var(--fg); font-weight: 600; }
.specimen-accordion {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: var(--border-width, 1px) solid var(--border);
  border-radius: var(--radius-control);
}
.specimen-accordion-item + .specimen-accordion-item { border-top: var(--border-width, 1px) solid var(--border-subtle); }
.specimen-accordion-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 9px 11px;
  background: var(--bg-subtle);
  color: var(--fg);
  font-size: 12px;
  font-weight: 600;
}
.specimen-accordion-head span { color: var(--fg-muted); font-weight: 400; }
.specimen-accordion-body {
  padding: 9px 11px;
  border-top: var(--border-width, 1px) solid var(--border-subtle);
  color: var(--fg-secondary);
  font-size: 11.5px;
}
.specimen-tree { margin: 0; padding: 0; list-style: none; color: var(--fg-secondary); font-size: 12px; }
.specimen-tree ul { margin: 0; padding-left: 16px; list-style: none; }
.specimen-tree li { padding: 3px 0; }
.specimen-tree li.is-active { color: var(--accent); font-weight: 600; }
.specimen-tree em { margin-right: 5px; color: var(--fg-muted); font-style: normal; }
.specimen-skeleton-row { display: flex; align-items: center; gap: 10px; }
.specimen-skeleton-lines { display: flex; flex: 1 1 auto; flex-direction: column; gap: 6px; }
/* ── 交互底线：hover/active 反馈 + 键盘焦点环，所有可交互元素统一 2px 强调色描边 ── */
.ui-btn:hover { filter: brightness(1.06); }
.ui-btn:active,
.ui-icon-tile:active,
.ui-subtab:active { transform: translateY(1px); }
.ui-icon-tile,
.ui-subtab,
.specimen-select-trigger,
.specimen-menu-item,
.specimen-pagination button,
.specimen-stepper button,
.specimen-multi-x,
.specimen-popconfirm button,
.ui-carousel-arrow,
.ui-carousel-dot,
.ui-carousel-cta { transition: background 150ms ease, border-color 150ms ease, transform 100ms ease; }
.ui-carousel-cta:active,
.ui-carousel-dot:active { transform: scale(0.96); }
/* 箭头用 translateY(-50%) 垂直居中；按下时保留位移，只缩 ::before，避免整颗按钮下跳。 */
.ui-carousel-arrow:active { transform: translateY(-50%); }
.ui-carousel-arrow:active::before { transform: scale(0.96); }
button:focus-visible,
a:focus-visible,
input:focus-visible,
select:focus-visible,
textarea:focus-visible,
[role="button"]:focus-visible,
[tabindex]:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
/* 金额与指标一律等宽数字，刷新时列宽不跳动 */
.ui-table td,
.ui-kpi-value,
.ui-hero-value,
.ui-step-num,
.specimen-kpi-value,
.specimen-cal-day,
.specimen-stepper span { font-variant-numeric: tabular-nums; }
/* ── .ui-carousel：44×44 透明箭头热区 + 扩大热区的指示点 ── */
.ui-carousel {
  position: relative;
  overflow: hidden;
  border: var(--border-width, 1px) solid var(--border);
  border-radius: var(--radius-card);
  background: var(--bg-surface);
  box-shadow: var(--shadow-card);
}
.ui-carousel-track {
  display: flex;
  transition: transform 320ms cubic-bezier(0.22, 0.61, 0.36, 1);
}
.ui-carousel-slide {
  box-sizing: border-box;
  display: flex;
  flex: 0 0 100%;
  min-width: 100%;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  /* 左右留出 44px 箭头热区，底部留出指示点高度；固定四边距避免叠字。 */
  padding: 18px 48px 34px;
  background: var(--accent);
  color: var(--accent-fg);
}
.ui-carousel-slide > * { min-width: 0; }
/* 轮播帧内的徽章/标签不跟随 flex 拉伸，按内容宽度贴左对齐。 */
.ui-carousel-slide .ui-carousel-kicker,
.ui-carousel-slide .ui-chip,
.ui-carousel-slide .ui-badge,
.ui-carousel-slide .ui-tag {
  align-self: flex-start;
  width: fit-content;
  max-width: 100%;
  flex: 0 0 auto;
}
.ui-carousel-slide.s1 { background: var(--accent-soft); color: var(--fg); }
.ui-carousel-slide.s2 { background: var(--bg-subtle); color: var(--fg); }
.ui-carousel-kicker { font-size: 11px; letter-spacing: 0.03em; opacity: 0.9; }
.ui-carousel-title {
  margin: 3px 0 4px;
  font-family: var(--font-display, var(--font-ui));
  font-size: 17px;
  font-weight: 700;
  line-height: 1.25;
}
.ui-carousel-sub { font-size: 11.5px; opacity: 0.9; }
.ui-carousel-cta {
  min-height: 36px;
  padding: 0 13px;
  border: 1px solid currentColor;
  border-radius: var(--radius-pill);
  background: color-mix(in srgb, currentColor 12%, transparent);
  color: inherit;
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
}
.ui-carousel-cta:hover { background: color-mix(in srgb, currentColor 22%, transparent); }
.ui-carousel-arrow {
  position: absolute;
  top: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--fg);
  cursor: pointer;
  transform: translateY(-50%);
}
.ui-carousel-arrow::before {
  content: attr(data-glyph);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: var(--radius-pill);
  background: color-mix(in srgb, var(--bg-surface) 76%, transparent);
  color: var(--fg);
  font-size: 15px;
  line-height: 1;
  transition: transform 100ms ease;
}
.ui-carousel-arrow:hover::before { background: var(--bg-surface); }
.ui-carousel-arrow.prev { left: 2px; }
.ui-carousel-arrow.next { right: 2px; }
.ui-carousel-dots {
  position: absolute;
  bottom: 0;
  left: 50%;
  display: flex;
  align-items: center;
  transform: translateX(-50%);
}
.ui-carousel-dot {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 44px;
  padding: 0 6px;
  border: 0;
  background: transparent;
  cursor: pointer;
}
.ui-carousel-dot span {
  display: block;
  width: 6px;
  height: 6px;
  border-radius: var(--radius-pill);
  background: color-mix(in srgb, var(--fg) 40%, transparent);
  transition: width 200ms ease, background 200ms ease;
}
.ui-carousel-dot.active span { width: 18px; background: var(--accent); }
/* ── .ui-stepper：已完成 / 进行中 / 待开始三步流程 ── */
.ui-stepper {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 11px 14px;
  border: var(--border-width, 1px) solid var(--border);
  border-radius: var(--radius-card);
  background: var(--bg-surface);
  box-shadow: var(--shadow-card);
}
.ui-step {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--fg-muted);
  font-size: 12px;
  white-space: nowrap;
}
.ui-step-num {
  display: inline-grid;
  place-items: center;
  width: 22px;
  height: 22px;
  border: var(--border-width, 1px) solid var(--border);
  border-radius: var(--radius-pill);
  background: var(--bg-subtle);
  color: var(--fg-secondary);
  font-size: 11px;
  font-weight: 600;
}
.ui-step.done { color: var(--fg-secondary); }
.ui-step.done .ui-step-num {
  border-color: transparent;
  background: var(--success);
  color: var(--bg-surface);
}
.ui-step.active { color: var(--fg); font-weight: 600; }
.ui-step.active .ui-step-num {
  border-color: transparent;
  background: var(--accent);
  color: var(--accent-fg);
}
.ui-step-line { flex: 1 1 auto; min-width: 12px; height: 1px; background: var(--border); }
/* ── .ui-empty：SVG/字符图标 + 标题 + 说明的空状态 ── */
.ui-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding: 34px 16px;
  text-align: center;
}
.ui-empty-ico {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 48px;
  height: 48px;
  border: var(--border-width, 1px) solid var(--border);
  border-radius: var(--radius-card);
  background: var(--bg-subtle);
  color: var(--fg-muted);
  font-size: 20px;
  line-height: 1;
}
.ui-empty-title { color: var(--fg); font-size: 13.5px; font-weight: 600; }
.ui-empty-sub { color: var(--fg-muted); font-size: 12px; }
@media (max-width: 720px) {
  .spec-grid { grid-template-columns: minmax(0, 1fr); }
  .spec-full { grid-column: auto; }
  .specimen-layer { grid-template-columns: minmax(0, 1fr); }
  /* 移动端主按钮热区不低于 44px */
  .ui-btn-primary { min-height: 44px; }
}
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
    scroll-behavior: auto !important;
  }
  .skeleton, .spinner { animation: none; }
  .ui-carousel-track { transition: none; }
}
`

/** 统一组件展板的 DOM：10 块企业级组件矩阵，11 套设计系统共用同一份结构。 */
const SPECIMEN_BODY = `<div class="spec-grid">
  <section class="ui-card">
    <h3 class="ui-card-title"><span>① 按钮与语义标签</span><span class="ui-muted">Buttons &amp; Tags</span></h3>
    <div class="ui-row">
      <button type="button" class="ui-btn ui-btn-primary">主要操作</button>
      <button type="button" class="ui-btn ui-btn-secondary">次要操作</button>
      <button type="button" class="ui-btn ui-btn-tertiary">文字按钮</button>
      <button type="button" class="ui-btn ui-btn-danger">危险确认</button>
      <button type="button" class="ui-btn ui-btn-secondary" disabled>禁用态</button>
    </div>
    <div class="ui-row">
      <span class="ui-chip ui-chip-accent">强调状态</span>
      <span class="ui-chip ui-chip-success">已完成</span>
      <span class="ui-chip ui-chip-warning">待审批</span>
      <span class="ui-chip ui-chip-danger">异常告警</span>
      <span class="ui-chip">默认标签</span>
    </div>
    <div class="ui-row">
      <button type="button" class="ui-btn ui-btn-secondary" style="height:28px;padding:0 11px;font-size:12px;"><span class="spinner"></span>加载中</button>
      <span class="ui-muted">图标按钮、文字按钮与内联加载共用同一套语义色。</span>
    </div>
  </section>

  <section class="ui-card">
    <h3 class="ui-card-title"><span>② 输入、下拉与日期</span><span class="ui-muted">Form &amp; Picker</span></h3>
    <input class="ui-input" value="探索统一设计系统规范" aria-label="示例输入框" />
    <div class="specimen-select">
      <button type="button" class="specimen-select-trigger"><span>企业版 · 年付</span><span class="specimen-select-caret">▾</span></button>
      <div class="specimen-menu">
        <button type="button" class="specimen-menu-item">基础版</button>
        <button type="button" class="specimen-menu-item is-active">企业版</button>
        <button type="button" class="specimen-menu-item">旗舰版</button>
      </div>
    </div>
    <div class="specimen-multiselect">
      <span class="specimen-multi-tag">设计<button type="button" class="specimen-multi-x" aria-label="移除设计">×</button></span>
      <span class="specimen-multi-tag">研发<button type="button" class="specimen-multi-x" aria-label="移除研发">×</button></span>
      <input class="specimen-multi-input" value="" placeholder="搜索标签" aria-label="搜索标签" />
    </div>
    <div class="specimen-date"><span>2026-12-01</span><span class="specimen-date-icon">▦</span></div>
    <div class="specimen-calendar">
      <div class="specimen-cal-head"><span>2026 年 12 月</span><span class="specimen-cal-nav">‹ ›</span></div>
      <div class="specimen-cal-grid">
        <span class="specimen-cal-dow">一</span><span class="specimen-cal-dow">二</span><span class="specimen-cal-dow">三</span><span class="specimen-cal-dow">四</span><span class="specimen-cal-dow">五</span><span class="specimen-cal-dow">六</span><span class="specimen-cal-dow">日</span>
        <span class="specimen-cal-day is-muted">30</span>
        <span class="specimen-cal-day is-today is-range">1</span>
        <span class="specimen-cal-day is-range">2</span>
        <span class="specimen-cal-day is-selected">3</span>
        <span class="specimen-cal-day">4</span>
        <span class="specimen-cal-day">5</span>
        <span class="specimen-cal-day">6</span>
      </div>
    </div>
  </section>

  <section class="ui-card">
    <h3 class="ui-card-title"><span>③ 开关、单复选与进度</span><span class="ui-muted">Selection &amp; Range</span></h3>
    <div class="ui-row">
      <button type="button" class="ui-switch" aria-label="示例开关"></button>
      <span class="ui-muted">自动续费</span>
      <button type="button" class="ui-switch" style="background:var(--bg-subtle);border-color:var(--border);" aria-label="示例关闭开关"></button>
      <span class="ui-muted">暂停推送</span>
    </div>
    <div class="ui-row">
      <label class="specimen-check"><input type="checkbox" checked /><span>记住本次选择</span></label>
      <label class="specimen-check"><input type="checkbox" /><span>同步到云端</span></label>
      <label class="specimen-radio"><input type="radio" name="specimen-radio" checked /><span>标准模式</span></label>
      <label class="specimen-radio"><input type="radio" name="specimen-radio" /><span>紧凑模式</span></label>
    </div>
    <div class="specimen-slider"><i style="width:62%;"></i><b style="left:62%;"></b></div>
    <div class="ui-row">
      <div class="specimen-stepper"><button type="button" aria-label="减少数量">−</button><span>3</span><button type="button" aria-label="增加数量">+</button></div>
      <span class="ui-muted">单次最多 10 份</span>
    </div>
    <div>
      <div class="ui-row" style="justify-content:space-between;margin-bottom:6px;">
        <span class="ui-muted">当前进度 / 能量槽</span>
        <strong style="font-size:12px;">72%</strong>
      </div>
      <div class="ui-progress"><i></i></div>
    </div>
  </section>

  <section class="ui-card">
    <h3 class="ui-card-title"><span>④ 导航、步骤与分页</span><span class="ui-muted">Navigation</span></h3>
    <div class="specimen-tabs">
      <span class="specimen-tab is-active">概览</span>
      <span class="specimen-tab">成员</span>
      <span class="specimen-tab">账单</span>
    </div>
    <div class="specimen-breadcrumb"><span>资源库</span><i>/</i><span>素材</span><i>/</i><b>企业版</b></div>
    <ol class="specimen-steps">
      <li class="is-done"><i>1</i><span>选风格</span></li>
      <li class="is-active"><i>2</i><span>调令牌</span></li>
      <li><i>3</i><span>发布</span></li>
    </ol>
    <div class="specimen-pagination">
      <button type="button" aria-label="上一页">‹</button>
      <button type="button" class="is-active">1</button>
      <button type="button">2</button>
      <button type="button">3</button>
      <button type="button" aria-label="下一页">›</button>
    </div>
  </section>

  <section class="ui-card spec-full">
    <h3 class="ui-card-title"><span>⑤ 数据表格与列表密度</span><span class="ui-muted">Table &amp; Typography</span></h3>
    <table class="ui-table">
      <thead>
        <tr><th>编号</th><th>项目 / 条目名称</th><th>负责人</th><th>数值</th><th>状态</th></tr>
      </thead>
      <tbody>
        <tr><td>#1024</td><td>核心设计令牌规范对齐</td><td>林知行</td><td>98.5%</td><td><span class="ui-chip ui-chip-success">已生效</span></td></tr>
        <tr><td>#1025</td><td>双端原型暗夜主题适配</td><td>陈默</td><td>72.0%</td><td><span class="ui-chip ui-chip-accent">进行中</span></td></tr>
        <tr><td>#1026</td><td>历史样式硬编码清理</td><td>周安</td><td>14 项</td><td><span class="ui-chip ui-chip-warning">待复核</span></td></tr>
      </tbody>
    </table>
  </section>

  <section class="ui-card spec-full">
    <h3 class="ui-card-title"><span>⑥ 弹窗、抽屉与四态告警</span><span class="ui-muted">Overlay &amp; Alert</span></h3>
    <div class="specimen-layer">
      <div class="specimen-modal">
        <div class="specimen-modal-head"><span>发布素材库</span><span>×</span></div>
        <span class="ui-muted">发布后团队所有成员可直接使用这份设计系统。</span>
        <div class="specimen-modal-foot">
          <button type="button" class="ui-btn ui-btn-secondary" style="height:26px;padding:0 10px;font-size:11.5px;">取消</button>
          <button type="button" class="ui-btn ui-btn-primary" style="height:26px;padding:0 10px;font-size:11.5px;">发布</button>
        </div>
      </div>
      <div class="specimen-sheet">
        <div class="specimen-sheet-handle"></div>
        <strong style="font-size:12.5px;">筛选条件</strong>
        <span class="ui-muted">抽屉从右侧滑出，承载列表的二级任务。</span>
        <div class="specimen-slider"><i style="width:40%;"></i><b style="left:40%;"></b></div>
      </div>
      <div class="specimen-toast"><span class="specimen-toast-icon">✓</span><span>已保存到本机</span></div>
      <div class="specimen-popconfirm">
        <span>确认删除这个素材库？</span>
        <div class="specimen-popconfirm-actions">
          <button type="button">取消</button>
          <button type="button" class="specimen-popconfirm-ok">删除</button>
        </div>
      </div>
    </div>
    <div class="specimen-alert is-info"><strong>提示</strong><span>所有组件直接由本素材库的 tokens.css + base.css 驱动。</span></div>
    <div class="specimen-alert is-success"><strong>成功</strong><span>令牌已同步到云端，双主题均通过校验。</span></div>
    <div class="specimen-alert is-warning"><strong>注意</strong><span>有 3 处历史硬编码样式尚未收口。</span></div>
    <div class="specimen-alert is-danger"><strong>错误</strong><span>主色缺少暗夜回退值，发布将被拦截。</span></div>
    <div class="ui-alert">
      <span>语义色不得充当品牌强调色，强调色只走 --accent。</span>
    </div>
  </section>

  <section class="ui-card">
    <h3 class="ui-card-title"><span>⑦ 上传、头像与角标</span><span class="ui-muted">Media &amp; Identity</span></h3>
    <div class="specimen-upload">
      <span class="specimen-upload-icon">↑</span>
      <span><b>拖拽或点击上传</b><span class="ui-muted">支持 .zip / .json，单个文件不超过 20MB</span></span>
    </div>
    <div class="ui-row" style="justify-content:space-between;">
      <span class="specimen-avatars">
        <span class="specimen-avatar">林</span><span class="specimen-avatar">陈</span><span class="specimen-avatar">周</span><span class="specimen-avatar is-more">+5</span>
      </span>
      <span class="specimen-rating">★★★★<span>4.8 · 236 条评价</span></span>
    </div>
    <div class="ui-row">
      <span class="specimen-badge">12</span>
      <span class="specimen-badge is-accent">NEW</span>
      <span class="specimen-badge is-danger">3</span>
      <span class="ui-muted">角标与状态点复用语义色与胶囊圆角。</span>
    </div>
  </section>

  <section class="ui-card">
    <h3 class="ui-card-title"><span>⑧ KPI、时间轴、手风琴与树</span><span class="ui-muted">Data &amp; Structure</span></h3>
    <div class="specimen-kpi">
      <div class="specimen-kpi-item"><span class="specimen-kpi-value">98.5%</span><span class="specimen-kpi-label">令牌覆盖</span><span class="specimen-kpi-delta is-up">+2.4%</span></div>
      <div class="specimen-kpi-item"><span class="specimen-kpi-value">14</span><span class="specimen-kpi-label">待复核</span><span class="specimen-kpi-delta is-down">-3</span></div>
      <div class="specimen-kpi-item"><span class="specimen-kpi-value">7</span><span class="specimen-kpi-label">内置风格</span><span class="specimen-kpi-delta">0</span></div>
    </div>
    <ul class="specimen-timeline">
      <li class="is-done"><div><b>提交评审</b><span class="ui-muted">12-01 10:20 · 林知行</span></div></li>
      <li class="is-active"><div><b>令牌对齐</b><span class="ui-muted">12-01 14:05 · 陈默</span></div></li>
      <li><div><b>发布上线</b><span class="ui-muted">待安排</span></div></li>
    </ul>
    <div class="specimen-accordion">
      <div class="specimen-accordion-item">
        <div class="specimen-accordion-head"><span>语义令牌</span><span>⌃</span></div>
        <div class="specimen-accordion-body">主色、语义色与圆角全部来自 tokens.css，切换明暗不改结构。</div>
      </div>
      <div class="specimen-accordion-item">
        <div class="specimen-accordion-head"><span>组件契约</span><span>⌄</span></div>
      </div>
    </div>
    <ul class="specimen-tree">
      <li><em>▾</em>设计系统
        <ul>
          <li class="is-active"><em>·</em>tokens.css</li>
          <li><em>·</em>base.css</li>
          <li><em>·</em>DESIGN.md</li>
        </ul>
      </li>
    </ul>
  </section>

  <section class="ui-card">
    <h3 class="ui-card-title"><span>⑨ 骨架屏、加载与空状态</span><span class="ui-muted">Async States</span></h3>
    <div class="specimen-skeleton-row">
      <span class="skeleton" style="width:40px;height:40px;border-radius:var(--radius-control);"></span>
      <span class="specimen-skeleton-lines">
        <span class="skeleton" style="width:72%;"></span>
        <span class="skeleton" style="width:46%;"></span>
      </span>
    </div>
    <div class="ui-row">
      <button type="button" class="ui-btn ui-btn-secondary" style="height:28px;padding:0 11px;font-size:12px;"><span class="spinner"></span>正在加载</button>
      <span class="ui-muted">骨架屏与 spinner 共享同一套令牌。</span>
    </div>
    <div class="empty-state">
      <span class="empty-icon">◇</span>
      <span>还没有素材，先导入一份规范包</span>
    </div>
  </section>

  <section class="ui-card spec-full">
    <h3 class="ui-card-title"><span>⑩ 轮播、步骤条与空状态</span><span class="ui-muted">Carousel &amp; Flow</span></h3>
    <div class="ui-carousel">
      <div class="ui-carousel-track">
        <div class="ui-carousel-slide s0">
          <div>
            <div class="ui-carousel-kicker">今日上新</div>
            <div class="ui-carousel-title">春季会员专享礼遇</div>
            <div class="ui-carousel-sub">全场满 299 减 50 · 顺丰直发</div>
          </div>
          <button type="button" class="ui-carousel-cta">去逛逛</button>
        </div>
        <div class="ui-carousel-slide s1">
          <div>
            <div class="ui-carousel-kicker">限时秒杀</div>
            <div class="ui-carousel-title">爆款好物 5 折起</div>
            <div class="ui-carousel-sub">每日 10:00 / 20:00 准点开抢</div>
          </div>
          <button type="button" class="ui-carousel-cta">立即抢</button>
        </div>
        <div class="ui-carousel-slide s2">
          <div>
            <div class="ui-carousel-kicker">会员中心</div>
            <div class="ui-carousel-title">领 88 元无门槛券</div>
            <div class="ui-carousel-sub">积分翻倍 · 专属客服通道</div>
          </div>
          <button type="button" class="ui-carousel-cta">立即领</button>
        </div>
      </div>
      <button type="button" class="ui-carousel-arrow prev" data-glyph="‹" aria-label="上一张"></button>
      <button type="button" class="ui-carousel-arrow next" data-glyph="›" aria-label="下一张"></button>
      <div class="ui-carousel-dots">
        <button type="button" class="ui-carousel-dot active" aria-label="第 1 张"><span></span></button>
        <button type="button" class="ui-carousel-dot" aria-label="第 2 张"><span></span></button>
        <button type="button" class="ui-carousel-dot" aria-label="第 3 张"><span></span></button>
      </div>
    </div>
    <div class="ui-stepper">
      <div class="ui-step done"><span class="ui-step-num">✓</span>商品上架</div>
      <div class="ui-step-line"></div>
      <div class="ui-step active"><span class="ui-step-num">2</span>活动排期</div>
      <div class="ui-step-line"></div>
      <div class="ui-step"><span class="ui-step-num">3</span>灰度发布</div>
    </div>
    <div class="ui-kpi-strip">
      <div class="ui-kpi"><span class="ui-kpi-label">今日成交额</span><span class="ui-kpi-value">¥128,460</span></div>
      <div class="ui-kpi"><span class="ui-kpi-label">有效订单数</span><span class="ui-kpi-value">1,426</span></div>
      <div class="ui-kpi"><span class="ui-kpi-label">支付转化率</span><span class="ui-kpi-value">6.84%</span></div>
    </div>
    <div class="ui-empty">
      <span class="ui-empty-ico">◇</span>
      <span class="ui-empty-title">暂无符合条件的订单</span>
      <span class="ui-empty-sub">调整筛选条件或新建一条演示记录后即可查看</span>
    </div>
  </section>
</div>`

/** 展板只需令牌与补充样式，不必构造完整库对象。 */
export interface DesignSystemThemeSource {
  readonly tokensCss: string
  readonly baseCss: string
}

interface BuiltinDefinition extends DesignSystemThemeSource {
  readonly id: string
  readonly densityLabel: MessageKey
  readonly palette: readonly string[]
  readonly designSpec: string
  readonly bestKeys: readonly [MessageKey, MessageKey, MessageKey]
  readonly avoidKeys: readonly [MessageKey, MessageKey]
}

const MODERN_GLASS: BuiltinDefinition = {
  id: 'modern-glass',
  densityLabel: 'library.density.balanced',
  palette: ['#006FEE', '#7828C8', '#F4F7FB', '#18181B', '#17C964'],
  tokensCss: `:root {
  --bg-canvas: radial-gradient(circle at 15% 20%, rgba(59, 130, 246, 0.20), transparent 45%), radial-gradient(circle at 85% 80%, rgba(139, 92, 246, 0.18), transparent 45%), linear-gradient(135deg, #f3f6fc 0%, #eef2ff 50%, #f8fafc 100%);
  --bg-surface: rgba(255, 255, 255, 0.72);
  --bg-subtle: rgba(15, 23, 42, 0.045);
  --bg-input: rgba(255, 255, 255, 0.86);
  --fg: #11181c;
  --fg-secondary: #3f3f46;
  --fg-muted: #52525b;
  --border: rgba(37, 99, 235, 0.22);
  --border-subtle: rgba(37, 99, 235, 0.12);
  --accent: #006fee;
  --accent-fg: #ffffff;
  --accent-soft: rgba(0, 111, 238, 0.12);
  --success: #17c964;
  --success-soft: rgba(23, 201, 100, 0.14);
  --warning: #f5a524;
  --warning-soft: rgba(245, 165, 36, 0.16);
  --danger: #f31260;
  --danger-soft: rgba(243, 18, 96, 0.14);
  --radius-card: 16px;
  --radius-control: 11px;
  --radius-pill: 999px;
  --control-h: 36px;
  --shadow-card: 0 10px 30px -14px rgba(15, 23, 42, 0.12), inset 0 1px 0 rgba(255, 255, 255, 0.8);
  --font-ui: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif;
  --font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
[data-theme="dark"] {
  --bg-canvas: radial-gradient(circle at 18% 18%, rgba(59, 130, 246, 0.26), transparent 44%), radial-gradient(circle at 84% 78%, rgba(139, 92, 246, 0.24), transparent 44%), #090b10;
  --bg-surface: rgba(20, 30, 56, 0.66);
  --bg-subtle: rgba(255, 255, 255, 0.06);
  --bg-input: rgba(255, 255, 255, 0.04);
  --fg: #ecedee;
  --fg-secondary: #d4d4d8;
  --fg-muted: #a1a1aa;
  --border: rgba(147, 197, 253, 0.24);
  --border-subtle: rgba(147, 197, 253, 0.12);
  --accent: #338ef7;
  --accent-fg: #090b10;
  --accent-soft: rgba(51, 142, 247, 0.18);
  --success: #45d483;
  --success-soft: rgba(69, 212, 131, 0.16);
  --warning: #f7b955;
  --warning-soft: rgba(247, 185, 85, 0.16);
  --danger: #f7558b;
  --danger-soft: rgba(247, 85, 139, 0.16);
  --radius-card: 16px;
  --radius-control: 11px;
  --radius-pill: 999px;
  --control-h: 36px;
  --shadow-card: 0 16px 36px -16px rgba(0, 0, 0, 0.65), inset 0 1px 0 rgba(255, 255, 255, 0.08);
}`,
  baseCss: `.ui-card, .ui-kpi, .ui-stepper {
  backdrop-filter: blur(16px) saturate(140%);
  -webkit-backdrop-filter: blur(16px) saturate(140%);
}
.ui-card { border-color: var(--border); }
.ui-btn-primary:hover { background: color-mix(in srgb, var(--accent) 88%, var(--fg)); }`,
  designSpec: `# 现代微光 Modern Glass

## 设计原则与定位
源自 HeroUI v3 的语义化设计理念：意图优先于装饰，用柔和圆角、轻透玻璃表面与克制的微阴影建立清晰层级。适合现代 Web 应用、AI 工具与 SaaS 产品，桌面与移动端共用同一套语义令牌。

## 核心组件契约

### 语义层级
- primary 表示页面唯一主行动，使用 \`--accent\` 实色与 \`--accent-fg\` 前景；一屏最多一个。
- secondary 用柔和底色 + 1px 描边承载并列操作；tertiary 只用于弱化的文字按钮。
- danger 只用于不可撤销操作，语义色不得充当品牌强调色。

### 尺寸
- 卡片圆角 16px、控件圆角 11px、胶囊 999px，控件高度 36px。
- 卡片内边距 18–20px，组件间距 14px；触控热区不小于 36px。

### 状态
- hover 只降低按钮亮度或提高表面不透明度；focus 用 2px 强调色柔光；disabled 统一 45% 透明度。
- 状态标签一律使用低饱和 soft 底色，禁止高饱和实心色块堆叠。

## 反模式禁令

### Do
- 用一层磨砂表面 + 1px 半透明描边表达层级，阴影保持克制。
- 所有颜色、圆角、控件高度都引用 tokens.css 变量。

### Don't
- 禁止多层嵌套重阴影与 0px 生硬直角。
- 禁止用高饱和渐变覆盖语义色，禁止把状态色当作装饰色。`,
  bestKeys: [
    'protoLib.builtin.modern-glass.best1',
    'protoLib.builtin.modern-glass.best2',
    'protoLib.builtin.modern-glass.best3',
  ],
  avoidKeys: [
    'protoLib.builtin.modern-glass.avoid1',
    'protoLib.builtin.modern-glass.avoid2',
  ],
}

const CRISP_COMPACT: BuiltinDefinition = {
  id: 'crisp-compact',
  densityLabel: 'library.density.compact',
  palette: ['#1D4ED8', '#0F172A', '#F3F6FB', '#CBD5E1', '#047857'],
  tokensCss: `:root {
  --bg-canvas: #f1f5f9;
  --bg-surface: #ffffff;
  --bg-subtle: #f8fafc;
  --bg-input: #ffffff;
  --fg: #0f172a;
  --fg-secondary: #334155;
  --fg-muted: #52637a;
  --border: #d6dfec;
  --border-subtle: #e5ebf4;
  --accent: #1d4ed8;
  --accent-fg: #ffffff;
  --accent-soft: #eff6ff;
  --success: #047857;
  --success-soft: #ecfdf5;
  --warning: #b45309;
  --warning-soft: #fffbeb;
  --danger: #dc2626;
  --danger-soft: #fef2f2;
  --radius-card: 8px;
  --radius-control: 6px;
  --radius-pill: 4px;
  --control-h: 28px;
  --table-py: 6px;
  --shadow-card: 0 1px 2px rgba(15, 23, 42, 0.04);
  --font-ui: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif;
  --font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
[data-theme="dark"] {
  --bg-canvas: #0d1117;
  --bg-surface: #161b22;
  --bg-subtle: #1c232c;
  --bg-input: #111722;
  --fg: #e2e8f0;
  --fg-secondary: #cbd5e1;
  --fg-muted: #9ea7b3;
  --border: #2b364d;
  --border-subtle: #222b3e;
  --accent: #60a5fa;
  --accent-fg: #0b1220;
  --accent-soft: rgba(96, 165, 250, 0.18);
  --success: #34d399;
  --success-soft: rgba(52, 211, 153, 0.14);
  --warning: #fbbf24;
  --warning-soft: rgba(251, 191, 36, 0.14);
  --danger: #f87171;
  --danger-soft: rgba(248, 113, 113, 0.14);
  --radius-card: 8px;
  --radius-control: 6px;
  --radius-pill: 4px;
  --control-h: 28px;
  --table-py: 6px;
  --shadow-card: none;
}`,
  baseCss: `.ui-card { gap: 10px; padding: 12px 14px; }
.ui-btn { font-size: 12.5px; }
.ui-input { font-size: 12.5px; }
.ui-table { font-size: 12px; }
.ui-table th, .ui-table td { border-bottom: 1px solid var(--border-subtle); }
.ui-table th { border-bottom-color: var(--border); }`,
  designSpec: `# 经典规整 Crisp Compact

## 设计原则与定位
信息效率与扫描速度第一。紧凑的 30px 控件、4–6px 小圆角与 1px 清晰边框，让表格与筛选器在一屏内承载更多有效信息，适合数据管理后台、ERP/CRM 与多条件筛选表单。

## 核心组件契约

### 语义层级
- primary 用企业蓝实色承载提交、审批等主路径；secondary 为白底描边按钮，用于并列操作。
- 表格状态用 4px 小圆角矩形标签表达，成功、警示、危险各自对应语义色。
- 标题与正文依靠字重和字号分层，不使用装饰性渐变。

### 尺寸
- 控件高度 30px，控件圆角 4px，卡片与面板圆角 6px，表格行内边距 7px。
- 筛选栅格按 4 列等高排布，按钮与输入框基线对齐。

### 状态
- hover 只加深 1px 边框或浅底色；focus 用 2px 强调色描边；disabled 45% 透明度。
- 数字列统一启用 tabular-nums，避免刷新时列宽跳动。

## 反模式禁令

### Do
- 用 1px 边框与浅色表头划分区域，保持规整对齐。
- 把高频筛选放在列表页顶部，表单与列表分离。

### Don't
- 禁止大于 8px 的大圆角、大模糊玻璃与重阴影。
- 禁止无意义的装饰渐变、插画式空状态与彩色卡片底纹。`,
  bestKeys: [
    'protoLib.builtin.crisp-compact.best1',
    'protoLib.builtin.crisp-compact.best2',
    'protoLib.builtin.crisp-compact.best3',
  ],
  avoidKeys: [
    'protoLib.builtin.crisp-compact.avoid1',
    'protoLib.builtin.crisp-compact.avoid2',
  ],
}

const MINIMAL_LINEAR: BuiltinDefinition = {
  id: 'minimal-linear',
  densityLabel: 'library.density.airy',
  palette: ['#18181B', '#7C3AED', '#FAFAF9', '#E4E4E7', '#71717A'],
  tokensCss: `:root {
  --bg-canvas: #fafaf9;
  --bg-surface: #ffffff;
  --bg-subtle: #f4f4f5;
  --bg-input: #fafaf9;
  --fg: #18181b;
  --fg-secondary: #3f3f46;
  --fg-muted: #52525b;
  --border: #e4e4e7;
  --border-subtle: #f0f0f2;
  --accent: #18181b;
  --accent-fg: #ffffff;
  --accent-soft: rgba(124, 58, 237, 0.1);
  --success: #15803d;
  --success-soft: #f0fdf4;
  --warning: #a16207;
  --warning-soft: #fefce8;
  --danger: #b91c1c;
  --danger-soft: #fef2f2;
  --radius-card: 8px;
  --radius-control: 6px;
  --radius-pill: 999px;
  --control-h: 32px;
  --heading-track: -0.02em;
  --shadow-card: none;
  --font-ui: "Inter", -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
  --font-mono: "JetBrains Mono", ui-monospace, SFMono-Regular, Consolas, monospace;
}
[data-theme="dark"] {
  --bg-canvas: #09090b;
  --bg-surface: #111113;
  --bg-subtle: #18181b;
  --bg-input: #141417;
  --fg: #fafafa;
  --fg-secondary: #d4d4d8;
  --fg-muted: #a1a1aa;
  --border: #27272a;
  --border-subtle: #1f1f23;
  --accent: #fafafa;
  --accent-fg: #09090b;
  --accent-soft: rgba(167, 139, 250, 0.16);
  --success: #4ade80;
  --success-soft: rgba(74, 222, 128, 0.14);
  --warning: #facc15;
  --warning-soft: rgba(250, 204, 21, 0.14);
  --danger: #f87171;
  --danger-soft: rgba(248, 113, 113, 0.14);
  --radius-card: 8px;
  --radius-control: 6px;
  --radius-pill: 999px;
  --control-h: 32px;
  --heading-track: -0.02em;
  --shadow-card: none;
}`,
  baseCss: `.ui-card { box-shadow: none; }
.ui-btn { box-shadow: none; }
.ui-chip-accent { color: var(--accent); border: 1px solid var(--border); }
.ui-btn-secondary:hover { border-color: var(--fg-muted); }
.ui-table th, .ui-table td { border-bottom: 1px solid var(--border-subtle); }`,
  designSpec: `# 极简线性 Minimal Linear

## 设计原则与定位
纸墨极简主义：去装饰、去阴影，只靠黑白灰对比度、1px 极细分割线与充足留白建立秩序。紫罗兰只作单点点睛，适合效率工作台、文档知识库与开发者工具。

## 核心组件契约

### 语义层级
- primary 在亮色用纯黑、暗夜用纯白；紫罗兰只出现在强调标签与少量链接上。
- 卡片完全无阴影，只用 1px 细边框与留白区隔。
- 状态用 6px 圆点或细框胶囊表达，不使用实心色块。

### 尺寸
- 控件高度 32px，控件圆角 6px，卡片圆角 8px；页面外边距 20–28px。
- 标题字距 -0.02em，字重克制在 500–600。

### 状态
- hover 只改变边框深浅或文字对比；focus 用 1px 强调色描边加 2px 柔光。
- 删除、危险操作使用文字按钮 + 二次确认，不使用高饱和红色大按钮。

## 反模式禁令

### Do
- 用细线、留白与字号层级建立结构，保持单色主调。
- 列表去掉斑马纹，仅保留极浅的分隔线。

### Don't
- 禁止多色渐变、彩色卡片底纹与投影堆叠。
- 禁止斑马纹表格与大面积高饱和强调色。`,
  bestKeys: [
    'protoLib.builtin.minimal-linear.best1',
    'protoLib.builtin.minimal-linear.best2',
    'protoLib.builtin.minimal-linear.best3',
  ],
  avoidKeys: [
    'protoLib.builtin.minimal-linear.avoid1',
    'protoLib.builtin.minimal-linear.avoid2',
  ],
}

const SOFT_CARD: BuiltinDefinition = {
  id: 'soft-card',
  densityLabel: 'library.density.roomy',
  palette: ['#E1251B', '#F97316', '#F5F5F7', '#FFFFFF', '#10B981'],
  tokensCss: `:root {
  --bg-canvas: #f3f4f8;
  --bg-surface: #ffffff;
  --bg-subtle: #f8f9fc;
  --bg-input: #f7f8fb;
  --fg: #111827;
  --fg-secondary: #374151;
  --fg-muted: #5b6472;
  --border: rgba(15, 23, 42, 0.08);
  --border-subtle: rgba(15, 23, 42, 0.05);
  --accent: #e1251b;
  --accent-fg: #ffffff;
  --accent-soft: rgba(225, 37, 27, 0.1);
  --success: #047857;
  --success-soft: #ecfdf5;
  --warning: #b45309;
  --warning-soft: #fff7ed;
  --danger: #be123c;
  --danger-soft: #fff1f2;
  --radius-card: 18px;
  --radius-control: 999px;
  --radius-pill: 999px;
  --control-h: 40px;
  --kpi-size: 22px;
  --shadow-card: 0 4px 14px rgba(15, 23, 42, 0.05), 0 12px 32px rgba(15, 23, 42, 0.06);
  --font-ui: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
  --font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
[data-theme="dark"] {
  --bg-canvas: #0f1016;
  --bg-surface: #181a24;
  --bg-subtle: #212432;
  --bg-input: #212432;
  --fg: #f4f4f5;
  --fg-secondary: #d4d4d8;
  --fg-muted: #a1a1aa;
  --border: rgba(255, 255, 255, 0.09);
  --border-subtle: rgba(255, 255, 255, 0.06);
  --accent: #e11d48;
  --accent-fg: #ffffff;
  --accent-soft: rgba(244, 63, 94, 0.18);
  --success: #34d399;
  --success-soft: rgba(52, 211, 153, 0.14);
  --warning: #fb923c;
  --warning-soft: rgba(251, 146, 60, 0.16);
  --danger: #fb7185;
  --danger-soft: rgba(251, 113, 133, 0.16);
  --radius-card: 18px;
  --radius-control: 999px;
  --radius-pill: 999px;
  --control-h: 40px;
  --kpi-size: 22px;
  --shadow-card: 0 6px 20px rgba(0, 0, 0, 0.35), 0 16px 40px rgba(0, 0, 0, 0.28);
}`,
  baseCss: `.ui-input { border-radius: 14px; }
.ui-card { border-color: transparent; }
.ui-kpi { border-radius: calc(var(--radius-card) - 4px); background: var(--bg-surface); }`,
  designSpec: `# 柔和卡片 Soft Card

## 设计原则与定位
轻盈、亲和、高转化感。用浅灰画布托起大圆角纯白卡片，弱化硬边框，放大触控热区，桌面多列、手机单/双列自适应，适合零售商城、内容社区与生活服务 C 端。

## 核心组件契约

### 语义层级
- primary 用鲜明品牌红承载唯一主行动；secondary 用浅灰底或白底承托并列操作。
- 卡片靠 18px 大圆角与轻柔投影浮起，不使用硬外框线。
- 状态标签用胶囊形 soft 底色，避免小号方形徽章。

### 尺寸
- 卡片圆角 18px，按钮与胶囊全圆角 999px，控件高度 40px；可点击热区不低于 40px。
- 卡片内边距 14–18px，卡片间距 12px；输入框圆角 14px。

### 状态
- hover 轻微抬升或加深投影；focus 用强调色柔光；disabled 45% 透明度。
- 危险操作使用独立危险色，不用品牌红冒充错误状态。

## 反模式禁令

### Do
- 用宽松留白与大圆角承载内容，保证移动端拇指触控舒适。
- 列表精简到 3 列以内，保证单屏可读。

### Don't
- 禁止把桌面页面写死为 390px 窄壳；禁止密密麻麻的小号边框表单。
- 禁止在内容卡片上堆叠多层阴影或强描边。`,
  bestKeys: [
    'protoLib.builtin.soft-card.best1',
    'protoLib.builtin.soft-card.best2',
    'protoLib.builtin.soft-card.best3',
  ],
  avoidKeys: [
    'protoLib.builtin.soft-card.avoid1',
    'protoLib.builtin.soft-card.avoid2',
  ],
}

const BENTO_PRO: BuiltinDefinition = {
  id: 'bento-pro',
  densityLabel: 'library.density.roomy',
  palette: ['#6D28D9', '#DB2777', '#F2F2F7', '#14141C', '#0284C7'],
  tokensCss: `:root {
  --bg-canvas: #f2f2f7;
  --bg-surface: #ffffff;
  --bg-subtle: #ebebf0;
  --bg-input: #ffffff;
  --fg: #1d1d1f;
  --fg-secondary: #414144;
  --fg-muted: #56565b;
  --border: rgba(0, 0, 0, 0.08);
  --border-subtle: rgba(0, 0, 0, 0.05);
  --accent: #6d28d9;
  --accent-fg: #ffffff;
  --accent-soft: rgba(109, 40, 217, 0.11);
  --success: #047857;
  --success-soft: rgba(4, 120, 87, 0.12);
  --warning: #b45309;
  --warning-soft: rgba(180, 83, 9, 0.13);
  --danger: #be123c;
  --danger-soft: rgba(190, 18, 60, 0.12);
  --radius-card: 22px;
  --radius-control: 13px;
  --radius-pill: 999px;
  --control-h: 38px;
  --kpi-size: 26px;
  --kpi-accent-bar: 0 solid transparent;
  --shadow-card: 0 14px 36px rgba(0, 0, 0, 0.08);
  --font-ui: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  --font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
[data-theme="dark"] {
  --bg-canvas: #0a0a0e;
  --bg-surface: #14141c;
  --bg-subtle: #1e1e2a;
  --bg-input: #101018;
  --fg: #f5f5f7;
  --fg-secondary: #d4d4d8;
  --fg-muted: #a1a1b5;
  --border: rgba(255, 255, 255, 0.10);
  --border-subtle: rgba(255, 255, 255, 0.06);
  --accent: #a78bfa;
  --accent-fg: #14141c;
  --accent-soft: rgba(167, 139, 250, 0.20);
  --success: #34d399;
  --success-soft: rgba(52, 211, 153, 0.15);
  --warning: #fbbf24;
  --warning-soft: rgba(251, 191, 36, 0.15);
  --danger: #fb7185;
  --danger-soft: rgba(251, 113, 133, 0.15);
  --radius-card: 22px;
  --radius-control: 13px;
  --radius-pill: 999px;
  --control-h: 38px;
  --kpi-size: 26px;
  --kpi-accent-bar: 0 solid transparent;
  --shadow-card: 0 22px 52px rgba(0, 0, 0, 0.65);
}`,
  baseCss: `.ui-btn-primary {
  box-shadow: 0 10px 24px -12px color-mix(in srgb, var(--accent) 70%, transparent);
}
.ui-card, .ui-kpi, .ui-stepper { border-radius: var(--radius-card); }
.ui-kpi-value { letter-spacing: -0.02em; }`,
  designSpec: `# 便当格 Bento Pro

## 设计原则与定位
现代 AI 产品与 SaaS 首页的便当格布局：22px 大圆角、26px 强数字焦点、紫粉与青蓝的活力配色，把信息切成互不重叠的模块卡片。适合 AI 应用、SaaS 产品页与产品运营看板。

## 核心组件契约

### 语义层级
- primary 用紫罗兰实色承载唯一主行动，青蓝只作次级信息与图表点缀。
- 卡片无硬边框，靠 22px 大圆角和柔和投影分区，模块之间保持 14px 以上呼吸感。
- KPI 数字是页面视觉锚点，数值必须大于标题字重与字号。

### 尺寸
- 卡片圆角 22px，控件圆角 13px，控件高度 38px，KPI 字号 26px。
- 卡片内边距 16–20px，移动端模块单列堆叠。

### 状态
- hover 只提高表面不透明度或加深投影；focus 用 2px 强调色描边外扩 2px。
- 金额与指标统一 tabular-nums，避免实时刷新时数字抖动。

## 反模式禁令

### Do
- 用大圆角模块卡片组织信息，一屏最多 3 种强调色。
- 把数值、标签、趋势拆成三层，保持对齐。

### Don't
- 禁止在便当格内再套多层卡片或堆叠阴影。
- 禁止把紫粉渐变用于正文与表格底色。`,
  bestKeys: [
    'protoLib.builtin.bento-pro.best1',
    'protoLib.builtin.bento-pro.best2',
    'protoLib.builtin.bento-pro.best3',
  ],
  avoidKeys: [
    'protoLib.builtin.bento-pro.avoid1',
    'protoLib.builtin.bento-pro.avoid2',
  ],
}

const FINTECH_TRUST: BuiltinDefinition = {
  id: 'fintech-trust',
  densityLabel: 'library.density.balanced',
  palette: ['#1D4ED8', '#047857', '#F2F6FB', '#0A1220', '#B45309'],
  tokensCss: `:root {
  --bg-canvas: #f2f6fb;
  --bg-surface: #ffffff;
  --bg-subtle: #eaf1fa;
  --bg-input: #ffffff;
  --fg: #0f2342;
  --fg-secondary: #33486b;
  --fg-muted: #52678a;
  --border: rgba(15, 35, 66, 0.14);
  --border-subtle: rgba(15, 35, 66, 0.08);
  --accent: #1d4ed8;
  --accent-fg: #ffffff;
  --accent-soft: rgba(29, 78, 216, 0.10);
  --success: #047857;
  --success-soft: rgba(4, 120, 87, 0.12);
  --warning: #b45309;
  --warning-soft: rgba(180, 83, 9, 0.12);
  --danger: #b91c1c;
  --danger-soft: rgba(185, 28, 28, 0.11);
  --radius-card: 10px;
  --radius-control: 8px;
  --radius-pill: 999px;
  --control-h: 34px;
  --kpi-size: 22px;
  --kpi-accent-bar: 3px solid var(--accent);
  --shadow-card: 0 8px 22px rgba(15, 35, 66, 0.08);
  --font-ui: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  --font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
[data-theme="dark"] {
  --bg-canvas: #0a1220;
  --bg-surface: #111d32;
  --bg-subtle: #182844;
  --bg-input: #0e1930;
  --fg: #f0f5ff;
  --fg-secondary: #cddcf2;
  --fg-muted: #9db2d1;
  --border: rgba(148, 184, 235, 0.18);
  --border-subtle: rgba(148, 184, 235, 0.10);
  --accent: #60a5fa;
  --accent-fg: #08111f;
  --accent-soft: rgba(96, 165, 250, 0.18);
  --success: #34d399;
  --success-soft: rgba(52, 211, 153, 0.16);
  --warning: #fbbf24;
  --warning-soft: rgba(251, 191, 36, 0.14);
  --danger: #fca5a5;
  --danger-soft: rgba(252, 165, 165, 0.14);
  --radius-card: 10px;
  --radius-control: 8px;
  --radius-pill: 999px;
  --control-h: 34px;
  --kpi-size: 22px;
  --kpi-accent-bar: 3px solid var(--accent);
  --shadow-card: 0 10px 26px rgba(0, 0, 0, 0.46);
}`,
  baseCss: `.ui-kpi { padding-left: 12px; border-radius: 4px; }
.ui-kpi-value { font-feature-settings: "tnum" 1; }
.ui-table th, .ui-table td { border-bottom: 1px solid var(--border-subtle); }
.ui-chip-success { font-weight: 600; }`,
  designSpec: `# 稳健商务蓝 Fintech Trust

## 设计原则与定位
高信任的深蓝基调配翡翠绿状态色，KPI 用 3px 左侧强调条强化"可核对"的专业感。信息密度中等、圆角克制，适合金融、医疗、政务与企业 B 端控制台。

## 核心组件契约

### 语义层级
- primary 用深蓝实色承载提交、放款、审核等不可逆主行动。
- KPI 左侧 3px 强调条是唯一的强烈描边，其余分隔一律 1px 低对比线。
- 成功、警示、危险严格对应语义色，绝不用翡翠绿装饰普通按钮。

### 尺寸
- 卡片圆角 10px，控件圆角 8px，控件高度 34px。
- KPI 数值 22px 并启用 tabular-nums，金额与比率右对齐。

### 状态
- hover 只加深边框或提高底色；focus 用 2px 强调色描边。
- 状态标签使用低饱和 soft 底色 + 深色文字，保证 AA 对比度。

## 反模式禁令

### Do
- 用左色条、等宽数字与克制圆角建立可信的账务秩序。
- 关键金额同时给出单位与更新时间。

### Don't
- 禁止霓虹渐变、卡通插画与大圆角气泡破坏严肃感。
- 禁止用红绿同时表达非状态语义。`,
  bestKeys: [
    'protoLib.builtin.fintech-trust.best1',
    'protoLib.builtin.fintech-trust.best2',
    'protoLib.builtin.fintech-trust.best3',
  ],
  avoidKeys: [
    'protoLib.builtin.fintech-trust.avoid1',
    'protoLib.builtin.fintech-trust.avoid2',
  ],
}

const WARM_EDITORIAL: BuiltinDefinition = {
  id: 'warm-editorial',
  densityLabel: 'library.density.airy',
  palette: ['#166534', '#C2410C', '#F5F1E8', '#1E1B16', '#6B5D4F'],
  tokensCss: `:root {
  --bg-canvas: #f5f1e8;
  --bg-surface: #fffdf8;
  --bg-subtle: #ede6d8;
  --bg-input: #fffdf8;
  --fg: #241e18;
  --fg-secondary: #4a4038;
  --fg-muted: #6b5d4f;
  --border: rgba(68, 54, 39, 0.16);
  --border-subtle: rgba(68, 54, 39, 0.10);
  --accent: #166534;
  --accent-fg: #ffffff;
  --accent-soft: rgba(22, 101, 52, 0.11);
  --success: #15803d;
  --success-soft: rgba(21, 128, 61, 0.12);
  --warning: #b45309;
  --warning-soft: rgba(180, 83, 9, 0.12);
  --danger: #9a3412;
  --danger-soft: rgba(154, 52, 18, 0.11);
  --radius-card: 14px;
  --radius-control: 10px;
  --radius-pill: 999px;
  --control-h: 36px;
  --kpi-size: 23px;
  --shadow-card: 0 10px 26px rgba(68, 54, 39, 0.09);
  --font-ui: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  --font-display: "Songti SC", "Noto Serif SC", Georgia, "Times New Roman", serif;
  --font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
[data-theme="dark"] {
  --bg-canvas: #14120f;
  --bg-surface: #1e1b16;
  --bg-subtle: #29251f;
  --bg-input: #191612;
  --fg: #f5efe6;
  --fg-secondary: #d9cdbb;
  --fg-muted: #b5a999;
  --border: rgba(235, 222, 202, 0.16);
  --border-subtle: rgba(235, 222, 202, 0.09);
  --accent: #4ade80;
  --accent-fg: #10231a;
  --accent-soft: rgba(74, 222, 128, 0.16);
  --success: #4ade80;
  --success-soft: rgba(74, 222, 128, 0.15);
  --warning: #fbbf24;
  --warning-soft: rgba(251, 191, 36, 0.14);
  --danger: #fdba74;
  --danger-soft: rgba(253, 186, 116, 0.14);
  --radius-card: 14px;
  --radius-control: 10px;
  --radius-pill: 999px;
  --control-h: 36px;
  --kpi-size: 23px;
  --shadow-card: 0 10px 26px rgba(0, 0, 0, 0.48);
}`,
  baseCss: `.ui-card-title, .ui-hero-title, .ui-carousel-title { font-family: var(--font-display, var(--font-ui)); letter-spacing: 0.01em; }
.ui-card-title { font-size: 15.5px; }
.ui-card { background: var(--bg-surface); }
.ui-table th { text-transform: none; }`,
  designSpec: `# 暖调美学 Warm Editorial

## 设计原则与定位
暖米纸底、衬线标题与墨绿/陶土双主色的杂志编辑感。留白充足、线条细腻，让内容本身成为焦点，适合精品零售、内容资讯、预约到店与餐饮品牌。

## 核心组件契约

### 语义层级
- primary 用墨绿实色承载预约、购买等主行动；陶土色只作点缀与提示。
- 标题统一使用衬线字体，正文保持无衬线以保证屏幕可读性。
- 卡片依靠暖白表面与 1px 暖灰描边界定边界，不堆叠阴影。

### 尺寸
- 卡片圆角 14px，控件圆角 10px，控件高度 36px；标题与正文行高 1.5 以上。
- 页面外边距 24–32px，段落之间留出明显呼吸感。

### 状态
- hover 只改变文字对比或底色明度；focus 用 2px 墨绿描边外扩 2px。
- 金额使用 tabular-nums 并保留货币符号，不用花哨的渐变数字。

## 反模式禁令

### Do
- 用衬线标题 + 暖米纸 + 墨绿建立克制的编辑气质。
- 图片与文字比例稳定，单屏只讲一个故事。

### Don't
- 禁止高饱和霓虹色、玻璃拟态与像素硬投影。
- 禁止在正文使用衬线字体或过小的 11px 字号。`,
  bestKeys: [
    'protoLib.builtin.warm-editorial.best1',
    'protoLib.builtin.warm-editorial.best2',
    'protoLib.builtin.warm-editorial.best3',
  ],
  avoidKeys: [
    'protoLib.builtin.warm-editorial.avoid1',
    'protoLib.builtin.warm-editorial.avoid2',
  ],
}

const CYBER_DASHBOARD: BuiltinDefinition = {
  id: 'cyber-dashboard',
  densityLabel: 'library.density.compact',
  palette: ['#0E7490', '#22D3EE', '#ECF5F9', '#060E16', '#8FB5C9'],
  tokensCss: `:root {
  --bg-canvas: #ecf5f9;
  --bg-surface: #ffffff;
  --bg-subtle: #e2f1f7;
  --bg-input: #ffffff;
  --fg: #0c2233;
  --fg-secondary: #2c4a5e;
  --fg-muted: #47667c;
  --border: rgba(8, 145, 178, 0.24);
  --border-subtle: rgba(8, 145, 178, 0.14);
  --accent: #0e7490;
  --accent-fg: #ffffff;
  --accent-soft: rgba(14, 116, 144, 0.12);
  --success: #047857;
  --success-soft: rgba(4, 120, 87, 0.12);
  --warning: #b45309;
  --warning-soft: rgba(180, 83, 9, 0.12);
  --danger: #be123c;
  --danger-soft: rgba(190, 18, 60, 0.11);
  --radius-card: 10px;
  --radius-control: 8px;
  --radius-pill: 999px;
  --control-h: 32px;
  --kpi-size: 23px;
  --kpi-accent-bar: 2px solid var(--accent);
  --shadow-card: 0 8px 24px rgba(8, 145, 178, 0.11);
  --font-ui: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  --font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
[data-theme="dark"] {
  --bg-canvas: #060e16;
  --bg-surface: #0d1a27;
  --bg-subtle: #132638;
  --bg-input: #0a1521;
  --fg: #ecfeff;
  --fg-secondary: #b7d5e4;
  --fg-muted: #8fb5c9;
  --border: rgba(34, 211, 238, 0.24);
  --border-subtle: rgba(34, 211, 238, 0.13);
  --accent: #22d3ee;
  --accent-fg: #04131a;
  --accent-soft: rgba(34, 211, 238, 0.18);
  --success: #34d399;
  --success-soft: rgba(52, 211, 153, 0.16);
  --warning: #fbbf24;
  --warning-soft: rgba(251, 191, 36, 0.14);
  --danger: #fb7185;
  --danger-soft: rgba(251, 113, 133, 0.15);
  --radius-card: 10px;
  --radius-control: 8px;
  --radius-pill: 999px;
  --control-h: 32px;
  --kpi-size: 23px;
  --kpi-accent-bar: 2px solid var(--accent);
  --shadow-card: 0 0 14px rgba(34, 211, 238, 0.10), 0 10px 28px rgba(0, 0, 0, 0.52);
}`,
  baseCss: `body {
  background-image: radial-gradient(rgba(8, 145, 178, 0.16) 1px, transparent 1px);
  background-size: 20px 20px;
}
[data-theme="dark"] body {
  background-image: radial-gradient(rgba(34, 211, 238, 0.14) 1px, transparent 1px);
}
.ui-card, .ui-kpi, .ui-stepper { border-color: var(--border); }
.ui-kpi { padding-left: 10px; }
.ui-kpi-value { color: var(--fg); text-shadow: 0 0 12px color-mix(in srgb, var(--accent) 30%, transparent); }
.ui-table th { letter-spacing: 0.06em; }`,
  designSpec: `# 深空数据 Cyber Dashboard

## 设计原则与定位
深空底色配点阵网格与青蓝微光描边，像一块常亮的监控大屏。信息密度紧凑、数据优先，适合 BI 看板、IoT 设备监控、运维告警与实时指标大屏。

## 核心组件契约

### 语义层级
- primary 用青蓝实色承载筛选、刷新等操作，微光只描边不铺满。
- 卡片以 1px 青蓝描边和点阵底纹取代阴影层级，保持大屏的锐利感。
- 告警、离线、正常分别对应危险、警示、成功语义色，并配图标。

### 尺寸
- 卡片圆角 10px，控件圆角 8px，控件高度 32px，KPI 字号 23px。
- 表格行高紧凑，数值列统一右对齐并启用 tabular-nums。

### 状态
- hover 提高描边亮度而非放大元素；focus 用 2px 青蓝描边外扩 2px。
- 实时刷新时只更新数值，不产生位移或闪烁动画。

## 反模式禁令

### Do
- 用点阵底纹、等宽数字与青蓝描边建立监控大屏秩序。
- 为每个实时指标提供单位与采样时间。

### Don't
- 禁止大面积霓虹渐变填充与跑马灯式动效。
- 禁止用低对比的深灰字压在深空底上。`,
  bestKeys: [
    'protoLib.builtin.cyber-dashboard.best1',
    'protoLib.builtin.cyber-dashboard.best2',
    'protoLib.builtin.cyber-dashboard.best3',
  ],
  avoidKeys: [
    'protoLib.builtin.cyber-dashboard.avoid1',
    'protoLib.builtin.cyber-dashboard.avoid2',
  ],
}

const RETRO_WINFORM: BuiltinDefinition = {
  id: 'retro-winform',
  densityLabel: 'library.density.classic',
  palette: ['#000080', '#C0C0C0', '#DFDFDF', '#808080', '#008080'],
  tokensCss: `:root {
  --bg-canvas: #008080;
  --bg-surface: #c0c0c0;
  --bg-subtle: #d4d0c8;
  --bg-input: #ffffff;
  --fg: #000000;
  --fg-secondary: #1f1f1f;
  --fg-muted: #4a4a4a;
  --border: #808080;
  --border-subtle: #9e9e9e;
  --accent: #000080;
  --accent-fg: #ffffff;
  --accent-soft: #d6e0f5;
  --success: #006400;
  --success-soft: #d5f0d5;
  --warning: #805500;
  --warning-soft: #fff2cc;
  --danger: #8b0000;
  --danger-soft: #f7d6d6;
  --radius-card: 0px;
  --radius-control: 0px;
  --radius-pill: 0px;
  --border-width: 2px;
  --control-h: 28px;
  --table-py: 6px;
  --shadow-card: inset 1.5px 1.5px 0 #ffffff, inset -1.5px -1.5px 0 #404040, 2px 2px 0 rgba(0, 0, 0, 0.35);
  --font-ui: "Tahoma", "MS Sans Serif", "SimSun", "Microsoft YaHei", sans-serif;
  --font-mono: "Courier New", Consolas, monospace;
}
[data-theme="dark"] {
  --bg-canvas: #1d2b36;
  --bg-surface: #3a3d42;
  --bg-subtle: #2e3136;
  --bg-input: #1f2124;
  --fg: #f2f2f2;
  --fg-secondary: #d4d4d4;
  --fg-muted: #a6a6a6;
  --border: #5c6068;
  --border-subtle: #4b4f56;
  --accent: #2b5cb8;
  --accent-fg: #ffffff;
  --accent-soft: #253652;
  --success: #4ade80;
  --success-soft: rgba(74, 222, 128, 0.18);
  --warning: #fbbf24;
  --warning-soft: rgba(251, 191, 36, 0.18);
  --danger: #f87171;
  --danger-soft: rgba(248, 113, 113, 0.18);
  --shadow-card: inset 1.5px 1.5px 0 #666a73, inset -1.5px -1.5px 0 #181a1d, 2px 2px 0 rgba(0, 0, 0, 0.6);
}`,
  baseCss: `.ui-card { border-color: #dfdfdf #404040 #404040 #dfdfdf; }
.ui-card-title { margin: -14px -16px 4px; padding: 5px 10px; background: var(--accent); color: #fff; font-size: 13px; }
.ui-btn { border: 2px solid; border-color: #ffffff #404040 #404040 #ffffff; background: var(--bg-surface); color: var(--fg); }
.ui-btn-primary { background: var(--accent); color: #fff; border-color: #6b8cff #000038 #000038 #6b8cff; }
.ui-btn:active { border-color: #404040 #ffffff #ffffff #404040; transform: translate(1px, 1px); }
.ui-input { border: 2px solid; border-color: #404040 #ffffff #ffffff #404040; }
.ui-switch { border: 2px inset #808080; }
.ui-switch::after { border: 1px outset #fff; border-radius: 0; background: #c0c0c0; }
.ui-chip { border-width: 1px; border-style: solid; border-color: #ffffff #404040 #404040 #ffffff; }`,
  designSpec: `# 复古窗体 Retro WinForm

## 设计原则与定位
致敬经典 WinForm 与 Windows 95–98 桌面美学：绝对 0px 直角、经典银灰表面、3D 凹凸斜切边框与海军蓝窗体标题栏。适合复古工具软件、怀旧专题与工业/老式桌面仿真。

## 核心组件契约

### 语义层级
- primary 用海军蓝实色 + 凸起边框，表示确认、运行等主操作。
- secondary 保持银灰表面与凸起边框，按下时边框反转成凹陷态。
- 状态标签使用 1px 凸起边框的小矩形，不用胶囊。

### 尺寸
- 所有圆角严格 0px，控件高度 28px，边框宽度 2px，表格行内边距 6px。
- 卡片顶部固定一条实色窗体标题条，内容区保持紧凑。

### 状态
- hover 不改变几何，只微调表面明度；active 反转边框并位移 1px。
- focus 用 1px 点线或深色描边；disabled 使用灰色文字与凹陷边框。

## 反模式禁令

### Do
- 用左上亮白、右下深灰的斜切边框表达凸起，输入框反向表达凹陷。
- 保持像素级对齐与 0px 直角。

### Don't
- 禁止任何圆角、柔和阴影、毛玻璃与现代渐变。
- 禁止用胶囊按钮或浮动卡片破坏经典桌面感。`,
  bestKeys: [
    'protoLib.builtin.retro-winform.best1',
    'protoLib.builtin.retro-winform.best2',
    'protoLib.builtin.retro-winform.best3',
  ],
  avoidKeys: [
    'protoLib.builtin.retro-winform.avoid1',
    'protoLib.builtin.retro-winform.avoid2',
  ],
}

const PIXEL_8BIT: BuiltinDefinition = {
  id: 'pixel-8bit',
  densityLabel: 'library.density.arcade',
  palette: ['#FF4D4F', '#FFD43B', '#22C55E', '#111111', '#FFFDF5'],
  tokensCss: `:root {
  --bg-canvas: #f4f1de;
  --bg-surface: #fffdf5;
  --bg-subtle: #ede6cc;
  --bg-input: #ffffff;
  --fg: #141414;
  --fg-secondary: #2b2b2b;
  --fg-muted: #5c5749;
  --border: #141414;
  --border-subtle: #141414;
  --accent: #ff4d4f;
  --accent-fg: #ffffff;
  --accent-soft: #ffe8a3;
  --success: #15803d;
  --success-soft: #bbf7d0;
  --warning: #b45309;
  --warning-soft: #fef08a;
  --danger: #dc2626;
  --danger-soft: #fecaca;
  --radius-card: 0px;
  --radius-control: 0px;
  --radius-pill: 0px;
  --border-width: 2px;
  --control-h: 36px;
  --shadow-card: 4px 4px 0 #141414;
  --shadow-btn: 3px 3px 0 #141414;
  --font-ui: ui-monospace, "Cascadia Mono", "Consolas", "Microsoft YaHei", monospace;
  --font-mono: ui-monospace, "Cascadia Mono", "Consolas", monospace;
}
[data-theme="dark"] {
  --bg-canvas: #12101f;
  --bg-surface: #1e1b33;
  --bg-subtle: #2a2547;
  --bg-input: #141124;
  --fg: #f8fafc;
  --fg-secondary: #e2e8f0;
  --fg-muted: #a5a1c2;
  --border: #ffd43b;
  --border-subtle: #4b4475;
  --accent: #00e5a0;
  --accent-fg: #12101f;
  --accent-soft: rgba(0, 229, 160, 0.2);
  --success: #4ade80;
  --success-soft: rgba(74, 222, 128, 0.2);
  --warning: #fde047;
  --warning-soft: rgba(253, 224, 71, 0.2);
  --danger: #f87171;
  --danger-soft: rgba(248, 113, 113, 0.2);
  --shadow-card: 4px 4px 0 #000000;
  --shadow-btn: 3px 3px 0 #000000;
}`,
  baseCss: `.ui-btn { border: 2px solid var(--border); letter-spacing: 0.04em; text-transform: uppercase; }
.ui-btn:active { transform: translate(2px, 2px); box-shadow: 1px 1px 0 var(--border); }
.ui-chip { border: 2px solid var(--border); }
.ui-progress { height: 12px; border: 2px solid var(--border); }
.ui-progress > i { background: repeating-linear-gradient(90deg, var(--accent) 0 8px, transparent 8px 10px); }
.ui-switch::after { border-radius: 0; }`,
  designSpec: `# 像素风 8-Bit Pixel

## 设计原则与定位
8-bit 像素街机与新粗野块面美学：2px 实色硬边框、零模糊硬偏移投影、鲜明高饱和像素色与等宽字体。适合独立游戏、创意互动页、极客工具与盲盒/社区活动。

## 核心组件契约

### 语义层级
- primary 用高饱和像素色 + 2px 黑边承载主行动，文字转大写并增加字距。
- secondary 与 primary 共用块面几何，仅填充色不同，避免出现柔和过渡。
- 状态标签用 2px 硬边框小方块，成功/警示/危险各自使用像素色。

### 尺寸
- 所有圆角严格 0px，边框一律 2px，控件高度 36px，卡片硬投影 4px 4px 0。
- 进度条高度 12px，用分格像素块表达进度。

### 状态
- hover 只切换背景色；active 向右下位移 2px 并压缩投影。
- focus 用 2px 实线高亮边框；disabled 使用 45% 透明度并保留硬边框。

## 反模式禁令

### Do
- 用零模糊的硬偏移投影与 2px 实线边框建立块面秩序。
- 用 repeating-linear-gradient 表达分格进度与状态条。

### Don't
- 禁止任何柔和模糊阴影、毛玻璃与渐变圆角胶囊。
- 禁止使用细于 2px 的边框或非等宽字体作为正文。`,
  bestKeys: [
    'protoLib.builtin.pixel-8bit.best1',
    'protoLib.builtin.pixel-8bit.best2',
    'protoLib.builtin.pixel-8bit.best3',
  ],
  avoidKeys: [
    'protoLib.builtin.pixel-8bit.avoid1',
    'protoLib.builtin.pixel-8bit.avoid2',
  ],
}

const RPG_FANTASY: BuiltinDefinition = {
  id: 'rpg-fantasy',
  densityLabel: 'library.density.epic',
  palette: ['#C99738', '#8B1E24', '#F6EEDB', '#18141F', '#2E7D5B'],
  tokensCss: `:root {
  --bg-canvas: radial-gradient(circle at top, #f7f0dd, #e8dbb9);
  --bg-surface: #fbf5e6;
  --bg-subtle: #efe3c6;
  --bg-input: #fffaf0;
  --fg: #2b1d12;
  --fg-secondary: #4e3722;
  --fg-muted: #7a5c3e;
  --border: #b88a3b;
  --border-subtle: #d6bc88;
  --accent: #8b1e24;
  --accent-fg: #fdf6e3;
  --accent-soft: rgba(184, 138, 59, 0.18);
  --success: #256b4c;
  --success-soft: rgba(37, 107, 76, 0.14);
  --warning: #9a5b13;
  --warning-soft: rgba(154, 91, 19, 0.16);
  --danger: #991b1b;
  --danger-soft: rgba(153, 27, 27, 0.14);
  --radius-card: 6px;
  --radius-control: 4px;
  --radius-pill: 4px;
  --border-width: 1.5px;
  --control-h: 36px;
  --shadow-card: 0 8px 24px rgba(43, 29, 18, 0.14), inset 0 0 0 3px #fbf5e6, inset 0 0 0 4px rgba(184, 138, 59, 0.45);
  --font-ui: "PingFang SC", "Microsoft YaHei", serif;
  --font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  --font-display: Georgia, "Songti SC", "SimSun", serif;
}
[data-theme="dark"] {
  --bg-canvas: radial-gradient(circle at 50% 0%, #241b35, #0e0b14 70%);
  --bg-surface: #181421;
  --bg-subtle: #241e30;
  --bg-input: #120f1a;
  --fg: #f3e5c8;
  --fg-secondary: #d8c49e;
  --fg-muted: #9a8768;
  --border: #c99738;
  --border-subtle: #3d314d;
  --accent: #b82932;
  --accent-fg: #fff4dc;
  --accent-soft: rgba(201, 151, 56, 0.16);
  --success: #57c08d;
  --success-soft: rgba(87, 192, 141, 0.16);
  --warning: #e0a94a;
  --warning-soft: rgba(224, 169, 74, 0.16);
  --danger: #e05555;
  --danger-soft: rgba(224, 85, 85, 0.16);
  --shadow-card: 0 12px 32px rgba(0, 0, 0, 0.65), inset 0 0 0 3px #181421, inset 0 0 0 4px rgba(201, 151, 56, 0.42);
}`,
  baseCss: `.ui-card-title { padding-bottom: 8px; border-bottom: 1px solid var(--border-subtle); color: var(--border); }
.ui-btn-primary { background: linear-gradient(180deg, #b82932 0%, #7d151b 100%); border: 1.5px solid #d9ab52; box-shadow: inset 0 1px 0 rgba(255, 230, 170, 0.45), 0 3px 10px rgba(0, 0, 0, 0.28); }
.ui-progress { height: 10px; border-color: var(--border); }
.ui-progress > i { background: linear-gradient(90deg, #b82932, #e05344); }
.ui-chip { border-color: var(--border-subtle); }`,
  designSpec: `# RPG 奇幻风 RPG Fantasy

## 设计原则与定位
史诗奇幻 RPG 界面美学：亮色取暖羊皮纸卷轴质感，暗夜取黑曜石圣殿质感，辅以鎏金双层内嵌线框、衬线标题与宝石红/翡翠绿/法力蓝状态语义。适合 RPG 游戏界面、游戏化成长系统与剧情互动/桌游工具。

## 核心组件契约

### 语义层级
- primary 用暗红宝石纵渐变 + 金边高光，表示接受任务、确认战斗等仪式性行动。
- secondary 用羊皮纸底色与鎏金描边，承载查看、切换等日常操作。
- 血量、经验、法力分别用危险红、成功绿与强调色进度条表达。

### 尺寸
- 卡片圆角 6px、控件圆角 4px、控件高度 36px；卡片内嵌 3px 双线框。
- 标题使用衬线字体，配 1px 金线分隔；正文保持 13.5px 可读字号。

### 状态
- hover 提高金边亮度；focus 用双层金色描边；disabled 保留轮廓并降低不透明度。
- 状态标签使用宝石色 soft 底色，避免霓虹色块。

## 反模式禁令

### Do
- 用鎏金双边框、衬线标题与宝石色建立奇幻层次。
- 进度条与状态条对应血量、法力、经验的固定语义。

### Don't
- 禁止现代纯白扁平 SaaS 灰框与冷色玻璃效果。
- 禁止冰冷霓虹青色破坏羊皮纸/黑曜石氛围。`,
  bestKeys: [
    'protoLib.builtin.rpg-fantasy.best1',
    'protoLib.builtin.rpg-fantasy.best2',
    'protoLib.builtin.rpg-fantasy.best3',
  ],
  avoidKeys: [
    'protoLib.builtin.rpg-fantasy.avoid1',
    'protoLib.builtin.rpg-fantasy.avoid2',
  ],
}

const BUILTIN_DEFINITIONS: readonly BuiltinDefinition[] = [
  MODERN_GLASS,
  CRISP_COMPACT,
  MINIMAL_LINEAR,
  SOFT_CARD,
  RETRO_WINFORM,
  PIXEL_8BIT,
  RPG_FANTASY,
  BENTO_PRO,
  FINTECH_TRUST,
  WARM_EDITORIAL,
  CYBER_DASHBOARD,
]

/**
 * 主色覆写层：亮/暗两套令牌同步改 `--accent` 与 `--accent-soft`。
 * @param accentOverride - 可选预览主色；必须是 `#rrggbb`，非法值直接忽略。
 * @returns 可拼进 `<style>` 的 CSS 片段，未覆写时为空串。
 */
function specimenAccentCss(accentOverride?: string): string {
  const accent = accentOverride !== undefined && ACCENT_HEX_PATTERN.test(accentOverride)
    ? accentOverride
    : undefined
  return accent === undefined
    ? ''
    : `
/* 预览调色：主色覆写（亮/暗两套同步） */
:root, [data-theme="dark"] {
  --accent: ${accent};
  --accent-soft: color-mix(in srgb, ${accent} 14%, transparent);
}`
}

/**
 * 生成统一组件展板的完整 HTML；切库与切主题只替换内联样式。
 * @param library - 提供 `tokensCss` 与 `baseCss` 的设计系统。
 * @param theme - 展板主题。
 * @param accentOverride - 可选预览主色；必须是 `#rrggbb`，非法值直接忽略。
 * @returns 可直接写入 iframe `srcDoc` 的单文件 HTML。
 */
export function buildSpecimenPreviewHtml(
  library: DesignSystemThemeSource,
  theme: 'light' | 'dark',
  accentOverride?: string,
): string {
  return `<!doctype html>
<html lang="zh-CN" data-theme="${theme}">
<head>
<meta charset="utf-8">
<title>统一组件展板</title>
<style>
${library.tokensCss}
${SHARED_SPECIMEN_BASE_CSS}
${library.baseCss}${specimenAccentCss(accentOverride)}
</style>
</head>
<body>
${SPECIMEN_BODY}
</body>
</html>`
}

/**
 * 手机端展板的画框层：390px 圆角手机、状态栏微占位、可滚动内容区与 56px 底部导航。
 * 组件仍复用 `.ui-*` 语义类，这里只补移动端尺寸与画框，零脚本零外链。
 */
const MOBILE_SPECIMEN_BASE_CSS = `html, body { height: 100%; }
body {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 100vh;
  padding: 18px 12px 24px;
  background: var(--bg-canvas);
}
.specimen-phone {
  display: flex;
  flex-direction: column;
  width: 390px;
  max-width: 100%;
  height: min(760px, calc(100vh - 36px));
  overflow: hidden;
  border: var(--border-width, 1px) solid var(--border);
  border-radius: 34px;
  background: var(--bg-surface);
  box-shadow: var(--shadow-card), 0 24px 60px -28px rgba(15, 23, 42, 0.45);
}
.specimen-phone-status {
  display: flex;
  flex: 0 0 26px;
  align-items: center;
  justify-content: space-between;
  padding: 0 18px;
  color: var(--fg-muted);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.specimen-phone-status b { color: var(--fg); font-weight: 600; }
.specimen-phone-notch {
  width: 74px;
  height: 5px;
  border-radius: 999px;
  background: var(--bg-subtle);
}
.specimen-phone-status-icons { display: inline-flex; align-items: center; gap: 4px; }
.specimen-phone-scroll {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  padding: 6px 14px 16px;
  background: var(--bg-canvas);
  overflow-y: auto;
  overscroll-behavior: contain;
}
.specimen-phone .ui-carousel-slide { padding: 16px 14px; }
.specimen-phone .ui-carousel-slide.s0 {
  background: linear-gradient(135deg, var(--accent) 0%, color-mix(in srgb, var(--accent) 56%, var(--fg)) 100%);
}
.specimen-phone .ui-carousel-title { font-size: 16px; }
.specimen-phone .ui-carousel-arrow { display: none; }
.specimen-phone .ui-icon-badge { border-radius: 14px; }
.specimen-phone .ui-icon-label { font-size: 11px; }
.specimen-phone .ui-media-cover { height: 92px; }
.specimen-phone .ui-media-body { padding: 9px 10px 10px; }
.specimen-phone .ui-media-title { font-size: 12.5px; }
.specimen-phone .ui-card-grid-2 .ui-btn {
  width: 100%;
  height: 44px;
  min-height: 44px;
  padding: 0 10px;
}
.specimen-phone .ui-subtabs { margin-bottom: 0; }
.specimen-phone .ui-record-card { padding: 11px 12px; }
.specimen-phone-price {
  color: var(--accent);
  font-size: 14px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.specimen-phone-tabbar {
  display: grid;
  flex: 0 0 56px;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  height: 56px;
  border-top: var(--border-width, 1px) solid var(--border-subtle);
  background: var(--bg-surface);
}
.specimen-phone-tab {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--fg-muted);
  font: inherit;
  font-size: 10px;
  line-height: 1.2;
  cursor: pointer;
}
.specimen-phone-tab.is-active { color: var(--accent); font-weight: 600; }
`

/** 手机端展板统一线性图标：24 网格、1.6 描边、跟随 `currentColor`。 */
function mobileLinearIcon(path: string, size = 22): string {
  return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${path}</svg>`
}

const MOBILE_ICON_HOME = '<path d="M4 10.5 12 4l8 6.5"/><path d="M6.5 9.5V20h11V9.5"/><path d="M10 20v-5h4v5"/>'
const MOBILE_ICON_GRID = '<rect x="4" y="4" width="6.5" height="6.5" rx="1.6"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.6"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.6"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.6"/>'
const MOBILE_ICON_CART = '<path d="M3.5 4.5h2.2l2.1 9.6h9.5"/><path d="M7.6 11h10.3l1.6-4.6H6.2"/><circle cx="9" cy="18" r="1.4"/><circle cx="17" cy="18" r="1.4"/>'
const MOBILE_ICON_USER = '<circle cx="12" cy="8" r="3.4"/><path d="M5.4 19.5c1.4-3.1 3.9-4.6 6.6-4.6s5.2 1.5 6.6 4.6"/>'
const MOBILE_ICON_GIFT = '<rect x="3.5" y="8.5" width="17" height="4" rx="1.2"/><path d="M5 12.5V20h14v-7.5"/><path d="M12 8.5V20"/><path d="M12 8.5C10.5 5 8.5 4 7.2 5c-1.4 1-.5 3.5 1.8 3.5z"/><path d="M12 8.5c1.5-3.5 3.5-4.5 4.8-3.5 1.4 1 .5 3.5-1.8 3.5z"/>'
const MOBILE_ICON_FLASH = '<path d="M13.5 3 6 13h5l-1 8 8.5-11h-5.2z"/>'
const MOBILE_ICON_COUPON = '<path d="M4 7.5h16v3a2 2 0 0 0 0 3v3H4v-3a2 2 0 0 0 0-3z"/><path d="M12 9.5v5"/>'
const MOBILE_ICON_MORE = '<circle cx="6" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="18" cy="12" r="1.4"/>'

/** 手机端展板的 DOM：轮播 + 金刚区 + 筛选胶囊 + 双列商品卡 + 记录列表 + 底部导航。 */
const MOBILE_SPECIMEN_BODY = `<div class="specimen-phone">
  <div class="specimen-phone-status">
    <b>9:41</b>
    <span class="specimen-phone-notch" aria-hidden="true"></span>
    <span class="specimen-phone-status-icons" aria-hidden="true">${mobileLinearIcon('<path d="M3 9h2.5l3-4v14l-3-4H3z"/><path d="M16.5 9.5a4 4 0 0 1 0 5"/><path d="M19 7.5a7 7 0 0 1 0 9"/>', 13)}${mobileLinearIcon('<path d="M3 8h15v9H3z"/><path d="M18 10h2.5v5H18"/><path d="M6 20h9"/>', 13)}</span>
  </div>
  <div class="specimen-phone-scroll">
    <div class="ui-carousel">
      <div class="ui-carousel-track">
        <div class="ui-carousel-slide s0">
          <div>
            <div class="ui-carousel-kicker">今日上新</div>
            <div class="ui-carousel-title">春季会员专享礼遇</div>
            <div class="ui-carousel-sub">全场满 299 减 50 · 顺丰直发</div>
          </div>
          <button type="button" class="ui-carousel-cta">去逛逛</button>
        </div>
      </div>
      <div class="ui-carousel-dots">
        <button type="button" class="ui-carousel-dot active" aria-label="第 1 张"><span></span></button>
        <button type="button" class="ui-carousel-dot" aria-label="第 2 张"><span></span></button>
        <button type="button" class="ui-carousel-dot" aria-label="第 3 张"><span></span></button>
      </div>
    </div>
    <div class="ui-icon-grid">
      <button type="button" class="ui-icon-tile"><span class="ui-icon-badge">${mobileLinearIcon(MOBILE_ICON_GIFT)}</span><span class="ui-icon-label">会员日</span></button>
      <button type="button" class="ui-icon-tile"><span class="ui-icon-badge">${mobileLinearIcon(MOBILE_ICON_FLASH)}</span><span class="ui-icon-label">限时抢</span></button>
      <button type="button" class="ui-icon-tile"><span class="ui-icon-badge">${mobileLinearIcon(MOBILE_ICON_COUPON)}</span><span class="ui-icon-label">领券中心</span></button>
      <button type="button" class="ui-icon-tile"><span class="ui-icon-badge">${mobileLinearIcon(MOBILE_ICON_MORE)}</span><span class="ui-icon-label">全部</span></button>
    </div>
    <div class="ui-subtabs" role="group" aria-label="商品筛选">
      <button type="button" class="ui-subtab is-active">全部</button>
      <button type="button" class="ui-subtab">新品</button>
      <button type="button" class="ui-subtab">热销</button>
      <button type="button" class="ui-subtab">优惠</button>
    </div>
    <div class="ui-card-grid-2">
      <article class="ui-media-card">
        <div class="ui-media-cover">${mobileLinearIcon('<path d="M8 8.5 10 6.5h4l2 2"/><path d="M6 10h12l-1.2 9.5H7.2z"/><path d="M10.5 13.5h3"/>', 30)}</div>
        <div class="ui-media-body">
          <span class="ui-media-title">极简通勤双肩包</span>
          <div class="ui-media-meta"><strong class="specimen-phone-price">¥299.00</strong><span class="ui-chip ui-chip-accent">包邮</span></div>
          <button type="button" class="ui-btn ui-btn-primary">加入购物车</button>
        </div>
      </article>
      <article class="ui-media-card">
        <div class="ui-media-cover">${mobileLinearIcon('<path d="M6 18.5 12 5l6 13.5"/><path d="M8.6 13h6.8"/>', 30)}</div>
        <div class="ui-media-body">
          <span class="ui-media-title">轻量缓震跑鞋</span>
          <div class="ui-media-meta"><strong class="specimen-phone-price">¥459.00</strong><span class="ui-chip ui-chip-success">新品</span></div>
          <button type="button" class="ui-btn ui-btn-primary">立即购买</button>
        </div>
      </article>
    </div>
    <div class="ui-record-list">
      <div class="ui-record-card">
        <div class="ui-record-top"><span>订单 #2048</span><span class="ui-chip ui-chip-success">已发货</span></div>
        <div class="ui-record-sub"><span>极简通勤双肩包 · 石墨灰</span><span class="specimen-phone-price">¥299.00</span></div>
      </div>
      <div class="ui-record-card">
        <div class="ui-record-top"><span>订单 #2049</span><span class="ui-chip ui-chip-warning">待付款</span></div>
        <div class="ui-record-sub"><span>轻量缓震跑鞋 · 42 码</span><span class="specimen-phone-price">¥459.00</span></div>
      </div>
    </div>
  </div>
  <nav class="specimen-phone-tabbar" aria-label="底部导航">
    <button type="button" class="specimen-phone-tab is-active" aria-current="page">${mobileLinearIcon(MOBILE_ICON_HOME, 20)}<span>首页</span></button>
    <button type="button" class="specimen-phone-tab">${mobileLinearIcon(MOBILE_ICON_GRID, 20)}<span>分类</span></button>
    <button type="button" class="specimen-phone-tab">${mobileLinearIcon(MOBILE_ICON_CART, 20)}<span>购物车</span></button>
    <button type="button" class="specimen-phone-tab">${mobileLinearIcon(MOBILE_ICON_USER, 20)}<span>我的</span></button>
  </nav>
</div>`

/**
 * 生成手机端统一展板：390px 手机画框内复用同一套 `.ui-*` 组件与令牌。
 * @param library - 提供 `tokensCss` 与 `baseCss` 的设计系统。
 * @param theme - 展板主题。
 * @param accentOverride - 可选预览主色；必须是 `#rrggbb`，非法值直接忽略。
 * @returns 可直接写入 iframe `srcDoc` 的单文件 HTML。
 */
export function buildMobileSpecimenPreviewHtml(
  library: DesignSystemThemeSource,
  theme: 'light' | 'dark',
  accentOverride?: string,
): string {
  return `<!doctype html>
<html lang="zh-CN" data-theme="${theme}">
<head>
<meta charset="utf-8">
<title>手机端统一展板</title>
<style>
${library.tokensCss}
${SHARED_SPECIMEN_BASE_CSS}
${library.baseCss}${specimenAccentCss(accentOverride)}
${MOBILE_SPECIMEN_BASE_CSS}
</style>
</head>
<body>
${MOBILE_SPECIMEN_BODY}
</body>
</html>`
}

/**
 * 右侧实时预览的精简展板基础层：按钮语义、输入与状态、进度条、两行表格。
 * 高度撑满 iframe 且禁止滚动，换库只靠令牌与 baseCss。
 */
export const SHARED_MINI_SPECIMEN_BASE_CSS = `* { box-sizing: border-box; }
html, body { height: 100%; overflow: hidden; }
body {
  margin: 0;
  padding: 11px;
  background: var(--bg-canvas);
  color: var(--fg);
  font-family: var(--font-ui);
  font-size: 12px;
  line-height: 1.4;
  display: flex;
  flex-direction: column;
  gap: 9px;
  -webkit-font-smoothing: antialiased;
}
.mini-card {
  flex: 1 1 0;
  min-height: 0;
  background: var(--bg-surface);
  border: var(--border-width, 1px) solid var(--border);
  border-radius: var(--radius-card);
  box-shadow: var(--shadow-card);
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  overflow: hidden;
}
.mini-title {
  margin: 0;
  font-family: var(--font-display, var(--font-ui));
  font-size: 12.5px;
  font-weight: 700;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.mini-row { display: flex; align-items: center; gap: 6px; flex-wrap: nowrap; min-width: 0; }
.mini-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: min(var(--control-h), 30px);
  padding: 0 10px;
  border-radius: var(--radius-control);
  border: var(--border-width, 1px) solid transparent;
  font: inherit;
  font-size: 11.5px;
  font-weight: 600;
  white-space: nowrap;
  flex-shrink: 0;
  cursor: pointer;
}
.mini-btn-primary { background: var(--accent); color: var(--accent-fg); box-shadow: var(--shadow-btn, none); }
.mini-btn-secondary { background: var(--bg-subtle); color: var(--fg); border-color: var(--border); }
.mini-btn-danger { background: var(--danger); color: #fff; }
.mini-chip {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 7px;
  border-radius: var(--radius-pill);
  border: var(--border-width, 1px) solid var(--border-subtle);
  background: var(--bg-subtle);
  color: var(--fg-secondary);
  font-size: 10.5px;
  font-weight: 600;
  white-space: nowrap;
  flex-shrink: 0;
}
.mini-chip-accent { background: var(--accent-soft); color: var(--accent); border-color: transparent; }
.mini-chip-success { background: var(--success-soft); color: var(--success); border-color: transparent; }
.mini-input {
  flex: 1;
  min-width: 0;
  height: min(var(--control-h), 30px);
  padding: 0 9px;
  border-radius: var(--radius-control);
  border: var(--border-width, 1px) solid var(--border);
  background: var(--bg-input);
  color: var(--fg);
  font: inherit;
  outline: none;
}
.mini-progress {
  height: 6px;
  border-radius: var(--radius-pill);
  border: var(--border-width, 1px) solid var(--border-subtle);
  background: var(--bg-subtle);
  overflow: hidden;
}
.mini-progress > i { display: block; height: 100%; width: 68%; background: var(--accent); }
.mini-table { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: 11.5px; }
.mini-table th, .mini-table td {
  text-align: left;
  padding: 4px 6px;
  border-bottom: var(--border-width, 1px) solid var(--border-subtle);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.mini-table th { background: var(--bg-subtle); color: var(--fg-muted); font-weight: 600; }
`

/** 精简展板的 DOM：与完整展板共用同一套语义类名。 */
const MINI_SPECIMEN_BODY = `<section class="mini-card">
  <h3 class="mini-title"><span>操作与状态</span><span class="mini-chip mini-chip-accent">示例</span></h3>
  <div class="mini-row">
    <button type="button" class="mini-btn mini-btn-primary">主要操作</button>
    <button type="button" class="mini-btn mini-btn-secondary">次要操作</button>
    <button type="button" class="mini-btn mini-btn-danger">删除</button>
  </div>
  <div class="mini-row">
    <input class="mini-input" value="搜索或输入内容…" aria-label="示例输入" />
    <span class="mini-chip mini-chip-success">已生效</span>
  </div>
  <div class="mini-progress"><i></i></div>
</section>
<section class="mini-card">
  <h3 class="mini-title"><span>数据列表密度</span></h3>
  <table class="mini-table">
    <thead><tr><th>条目</th><th>数值</th><th>状态</th></tr></thead>
    <tbody>
      <tr><td>核心业务流程</td><td>98.5%</td><td><span class="mini-chip mini-chip-success">正常</span></td></tr>
      <tr><td>待审单据</td><td>12 笔</td><td><span class="mini-chip mini-chip-accent">处理中</span></td></tr>
    </tbody>
  </table>
</section>`

/**
 * 生成弹窗右侧的紧凑组件预览；单文件、零外链、无脚本。
 * @param library - 提供 `tokensCss` 与 `baseCss` 的设计系统。
 * @param theme - 预览主题。
 * @returns 可直接写入 iframe `srcDoc` 的 HTML。
 */
export function buildMiniSpecimenPreviewHtml(
  library: DesignSystemThemeSource,
  theme: 'light' | 'dark',
): string {
  return `<!doctype html>
<html lang="zh-CN" data-theme="${theme}">
<head>
<meta charset="utf-8">
<title>素材库组件预览</title>
<style>
${library.tokensCss}
${SHARED_MINI_SPECIMEN_BASE_CSS}
${library.baseCss}
</style>
</head>
<body>
${MINI_SPECIMEN_BODY}
</body>
</html>`
}

const SWATCH_TOKENS = ['--accent', '--fg', '--bg-surface'] as const

function tokenValue(tokensCss: string, variable: string): string | undefined {
  const match = new RegExp(`${escapeRegExp(variable)}\\s*:\\s*([^;]+);`).exec(tokensCss)
  const value = match?.[1]?.trim() ?? ''
  return value === '' ? undefined : value
}

/**
 * 取素材库的 3 个色点；自定义库缺色板时从 `tokensCss` 解析强调色、前景与表面色。
 * @param library - 素材库或任意令牌来源。
 * @returns 恰好 3 个可直接用作背景色的 CSS 颜色。
 */
export function librarySwatches(
  library: DesignSystemThemeSource & { readonly palette?: readonly string[] },
): readonly string[] {
  const fromPalette = (library.palette ?? [])
    .map(color => color.trim())
    .filter(color => color !== '')
    .slice(0, 3)
  const swatches = [...fromPalette]
  for (const token of SWATCH_TOKENS) {
    if (swatches.length >= 3) break
    const value = tokenValue(library.tokensCss, token)
    if (value !== undefined) swatches.push(value)
  }
  while (swatches.length < 3) {
    swatches.push(DEFAULT_FALLBACK_PALETTE[swatches.length] ?? '#94A3B8')
  }
  return swatches.slice(0, 3)
}

function isMessageKey(value: string): value is MessageKey {
  return Object.hasOwn(ZH, value)
}

function isDensityLabel(value: string): value is MessageKey {
  return DENSITY_LABEL_KEYS.some(key => key === value)
}

function builtinLibrary(definition: BuiltinDefinition): PrototypeLibrary {
  const copy = BUILTIN_COPY_KEYS[definition.id]
  if (copy === undefined) throw new Error(`素材库缺少词典键：${definition.id}`)
  const source: DesignSystemThemeSource = {
    tokensCss: definition.tokensCss,
    baseCss: definition.baseCss,
  }
  return {
    id: definition.id,
    name: translate('zh', copy.nameKey),
    summary: translate('zh', copy.summaryKey),
    tags: copy.tagKeys.map(key => translate('zh', key)),
    builtin: true,
    palette: [...definition.palette],
    tokensCss: definition.tokensCss,
    baseCss: definition.baseCss,
    designSpec: definition.designSpec,
    densityLabel: definition.densityLabel,
    suitability: {
      bestFor: [...definition.bestKeys],
      avoidFor: [...definition.avoidKeys],
    },
    designTokens: definition.tokensCss,
    componentGuidelines: definition.designSpec,
    previewHtml: buildSpecimenPreviewHtml(source, 'light'),
  }
}

/** 内置 11 套设计系统；第一套 modern-glass 为默认库。 */
export const BUILTIN_PROTOTYPE_LIBRARIES: readonly PrototypeLibrary[] =
  BUILTIN_DEFINITIONS.map(builtinLibrary)

/** 默认内置素材库实例（modern-glass）。 */
export const DEFAULT_PROTOTYPE_LIBRARY: PrototypeLibrary =
  BUILTIN_PROTOTYPE_LIBRARIES[0] ?? builtinLibrary(MODERN_GLASS)

/**
 * 把旧版本内置标识解析成当前标识；未知标识原样返回。
 * @param id - 来自存储、界面或规范包的标识。
 * @returns 当前标识。
 */
export function canonicalPrototypeLibraryId(id: string): string {
  const trimmed = id.trim()
  return LEGACY_LIBRARY_ID_ALIASES[trimmed] ?? trimmed
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringField(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed === '' ? undefined : value
}

function isBuiltinId(id: string): boolean {
  const canonical = canonicalPrototypeLibraryId(id)
  return BUILTIN_PROTOTYPE_LIBRARIES.some(lib => lib.id === canonical)
}

function notifyLibraryChange(): void {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return
  window.dispatchEvent(new Event(LIBRARY_CHANGE_EVENT))
}

function defaultStorage(storage?: LibraryStorage): LibraryStorage | undefined {
  return storage ?? browserStorage()
}

function normalizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((item): item is string => typeof item === 'string')
    .map(item => item.trim())
    .filter(item => item !== '')
}

function normalizeKeyArray(value: unknown): MessageKey[] {
  return normalizeStringArray(value).filter(isMessageKey)
}

function normalizeSuitability(value: unknown): LibrarySuitability {
  if (!isRecord(value)) return { bestFor: [], avoidFor: [] }
  return {
    bestFor: normalizeKeyArray(value.bestFor),
    avoidFor: normalizeKeyArray(value.avoidFor),
  }
}

function legacyDesignSpec(name: string, tokens: string | undefined, guidelines: string | undefined): string {
  return `# ${name}

## 设计原则与定位
${tokens ?? '沿用内置设计系统的令牌组织方式。'}

## 核心组件契约
${guidelines ?? '按钮、表单与表格保持统一的语义层级与尺寸。'}

## 反模式禁令

### Do
- 所有颜色、圆角与控件高度引用 tokens.css 变量。

### Don't
- 不要引入与既有令牌冲突的独立色值与圆角。`
}

function parseCustomLibrary(value: unknown): PrototypeLibrary | null {
  if (!isRecord(value)) return null
  if (typeof value.id !== 'string' || value.id.trim() === '') return null
  const id = value.id.trim()
  if (isBuiltinId(id)) return null
  if (typeof value.name !== 'string' || value.name.trim() === '') return null
  const tokensCss = stringField(value.tokensCss)
  const designSpec = stringField(value.designSpec)
  const legacyTokens = stringField(value.designTokens)
  const legacyGuidelines = stringField(value.componentGuidelines)
  if (
    tokensCss === undefined
    && designSpec === undefined
    && legacyTokens === undefined
    && legacyGuidelines === undefined
  ) return null
  const resolvedTokens = tokensCss ?? DEFAULT_PROTOTYPE_LIBRARY.tokensCss
  const resolvedSpec = designSpec
    ?? (legacyTokens !== undefined || legacyGuidelines !== undefined
      ? legacyDesignSpec(value.name.trim(), legacyTokens, legacyGuidelines)
      : DEFAULT_PROTOTYPE_LIBRARY.designSpec)
  const baseCss = typeof value.baseCss === 'string' ? value.baseCss : ''
  const densityRaw = typeof value.densityLabel === 'string' ? value.densityLabel : ''
  const densityLabel = isDensityLabel(densityRaw) ? densityRaw : DEFAULT_DENSITY_LABEL
  const tags = normalizeStringArray(value.tags)
  const paletteRaw = normalizeStringArray(value.palette)
  const palette = paletteRaw.length > 0 ? paletteRaw : [...DEFAULT_FALLBACK_PALETTE]
  const storedPreview = typeof value.previewHtml === 'string' ? value.previewHtml : ''
  const updatedAt = typeof value.updatedAt === 'string' && value.updatedAt.trim() !== ''
    ? value.updatedAt
    : undefined
  return {
    id,
    name: value.name.trim(),
    summary: typeof value.summary === 'string' ? value.summary.trim() : '',
    tags,
    builtin: false,
    palette,
    tokensCss: resolvedTokens,
    baseCss,
    designSpec: resolvedSpec,
    densityLabel,
    suitability: normalizeSuitability(value.suitability),
    designTokens: resolvedTokens,
    componentGuidelines: resolvedSpec,
    previewHtml: storedPreview.trim() !== ''
      ? storedPreview
      : buildSpecimenPreviewHtml({ tokensCss: resolvedTokens, baseCss }, 'light'),
    ...(updatedAt === undefined ? {} : { updatedAt }),
  }
}

/**
 * 解析素材库在当前语言下的展示名称、英文名、简介与标签。
 * 内置库统一从词典读取，自定义库返回用户保存的内容。
 * @param library - 素材库对象。
 * @param t - 当前界面语言的取词函数。
 * @returns 展示用的名称、简介与标签数组。
 */
export function resolveLibraryCopy(
  library: PrototypeLibrary,
  t: Translate,
): {
  readonly name: string
  readonly nameEn: string | undefined
  readonly summary: string
  readonly tags: readonly string[]
} {
  const keys = library.builtin && library.cloudId === undefined ? BUILTIN_COPY_KEYS[library.id] : undefined
  if (keys === undefined) {
    return {
      name: library.name,
      nameEn: undefined,
      summary: library.summary,
      tags: library.tags,
    }
  }
  return {
    name: t(keys.nameKey),
    nameEn: t(keys.nameEnKey),
    summary: t(keys.summaryKey),
    tags: keys.tagKeys.map(key => t(key)),
  }
}

/**
 * 取素材库的展板 HTML；已存预览优先，缺失时按当前令牌即时生成。
 * @param library - 素材库数据。
 * @returns 可直接写入 iframe `srcDoc` 的完整单文件 HTML。
 */
export function effectivePreviewHtml(library: PrototypeLibrary): string {
  if (library.previewHtml.trim() !== '') return library.previewHtml
  return buildSpecimenPreviewHtml(library, 'light')
}

/**
 * 生成设计系统包的四份内容；`base.css` 是统一基础层加风格增强。
 * @param library - 设计系统。
 * @param device - 该端本次生成采用的设备形态；写入 manifest 供后续研发阶段识别。
 * @returns 以文件名为键的四份内容。
 */
export function buildDesignSystemFiles(library: PrototypeLibrary, device?: PrototypeDevice): DesignSystemFiles {
  const base = library.baseCss.trim() === ''
    ? SHARED_SPECIMEN_BASE_CSS
    : `${SHARED_SPECIMEN_BASE_CSS}\n/* 风格增强 */\n${library.baseCss.trim()}\n`
  const manifest = {
    id: library.id,
    name: library.name,
    version: 1,
    density: library.densityLabel,
    ...(device === undefined ? {} : { device }),
    suitability: {
      bestFor: [...library.suitability.bestFor],
      avoidFor: [...library.suitability.avoidFor],
    },
    files: [...DESIGN_SYSTEM_FILE_NAMES],
  }
  return {
    'tokens.css': library.tokensCss,
    'base.css': base,
    'DESIGN.md': library.designSpec,
    'manifest.json': `${JSON.stringify(manifest, null, 2)}\n`,
  }
}

/**
 * 把素材库序列化成可导入的规范包 JSON。
 * @param library - 设计系统。
 * @returns 带格式标识的 JSON 文本。
 */
export function serializeLibraryPack(library: PrototypeLibrary): string {
  return JSON.stringify({
    format: DESIGN_SYSTEM_PACK_FORMAT,
    version: 1,
    library: {
      id: library.id,
      name: library.name,
      summary: library.summary,
      tags: [...library.tags],
      palette: [...library.palette],
      densityLabel: library.densityLabel,
      suitability: {
        bestFor: [...library.suitability.bestFor],
        avoidFor: [...library.suitability.avoidFor],
      },
      tokensCss: library.tokensCss,
      baseCss: library.baseCss,
      designSpec: library.designSpec,
    },
  }, null, 2)
}

/**
 * 解析并校验一份规范包 JSON；非法输入抛出带人话原因的错误。
 * @param raw - 用户选择的 `.json` 文件正文。
 * @returns 可直接保存为自定义素材库的草稿。
 * @throws 不是 JSON、缺少格式标识、字段类型不符或 CSS/契约为空。
 */
export function parseLibraryPackJson(raw: string): PrototypeLibraryDraft {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new Error(`规范包不是合法的 JSON：${error instanceof Error ? error.message : String(error)}`)
  }
  if (!isRecord(parsed)) throw new Error('规范包必须是 JSON 对象')
  if (parsed.format !== undefined && parsed.format !== DESIGN_SYSTEM_PACK_FORMAT) {
    throw new Error('规范包格式标识不匹配')
  }
  const library = isRecord(parsed.library) ? parsed.library : parsed
  const name = typeof library.name === 'string' ? library.name.trim() : ''
  if (name === '') throw new Error('规范包缺少素材库名称')
  if (typeof library.tokensCss !== 'string' || library.tokensCss.trim() === '') {
    throw new Error('规范包缺少 tokens.css 内容')
  }
  if (typeof library.designSpec !== 'string' || library.designSpec.trim() === '') {
    throw new Error('规范包缺少 DESIGN.md 内容')
  }
  if (library.baseCss !== undefined && typeof library.baseCss !== 'string') {
    throw new Error('规范包的 base.css 必须是字符串')
  }
  if (library.densityLabel !== undefined && typeof library.densityLabel !== 'string') {
    throw new Error('规范包的密度字段必须是词典键')
  }
  if (library.suitability !== undefined && !isRecord(library.suitability)) {
    throw new Error('规范包的适用场景必须是对象')
  }
  const densityRaw = typeof library.densityLabel === 'string' ? library.densityLabel : ''
  const palette = normalizeStringArray(library.palette)
  return {
    name,
    summary: typeof library.summary === 'string' ? library.summary.trim() : '',
    tags: normalizeStringArray(library.tags),
    palette: palette.length > 0 ? palette : [...DEFAULT_FALLBACK_PALETTE],
    tokensCss: library.tokensCss,
    baseCss: typeof library.baseCss === 'string' ? library.baseCss : '',
    designSpec: library.designSpec,
    densityLabel: isDensityLabel(densityRaw) ? densityRaw : DEFAULT_DENSITY_LABEL,
    suitability: normalizeSuitability(library.suitability),
  }
}

/** 快速微调可以覆盖的三类值。 */
export interface QuickTokensOptions {
  /** 主强调色，十六进制。 */
  readonly accent: string
  /** 卡片圆角，如 `12px`。 */
  readonly radius: string
  /** 控件高度，如 `36px`。 */
  readonly controlHeight: string
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function replaceTokenValue(css: string, variable: string, value: string): string {
  const pattern = new RegExp(`(${escapeRegExp(variable)}\\s*:\\s*)[^;]+;`, 'g')
  return css.replace(pattern, `$1${value};`)
}

function safePx(value: string, fallback: string): string {
  const trimmed = value.trim()
  return /^(?:0|\d+(?:\.\d+)?px)$/.test(trimmed) ? trimmed : fallback
}

/**
 * 只替换主色、圆角与控件高度相关变量，`:root` 与暗色块同时生效。
 * @param baseLibrary - 作为底稿的设计系统。
 * @param options - 主色、圆角与控件高度。
 * @returns 新的 tokens.css 文本。
 */
export function generateQuickTokensCss(
  baseLibrary: DesignSystemThemeSource,
  options: QuickTokensOptions,
): string {
  const accent = safeCssColor(options.accent, '#006FEE')
  const radius = safePx(options.radius, '12px')
  const controlHeight = safePx(options.controlHeight, '36px')
  const replacements: readonly (readonly [string, string])[] = [
    ['--accent', accent],
    ['--radius-card', radius],
    ['--radius-control', radius],
    ['--control-h', controlHeight],
  ]
  let css = baseLibrary.tokensCss
  for (const [variable, value] of replacements) {
    css = replaceTokenValue(css, variable, value)
  }
  return css
}

/** 将未知色值收敛为安全的 CSS 颜色串，避免破坏属性引号。 */
function safeCssColor(color: string, fallback: string): string {
  const trimmed = color.trim()
  return /^#[0-9a-fA-F]{3,8}$/.test(trimmed) ? trimmed : fallback
}

/**
 * 从 localStorage 读取自定义素材库和默认库偏好；损坏或未知数据自动容错回退。
 * 旧版本默认库标识经别名解析，不会因改名丢失偏好。
 * @param storage - 可选存储实现，缺省取浏览器 localStorage。
 * @returns 合并内置与自定义库后的完整状态。
 */
export function loadPrototypeLibraryState(storage?: LibraryStorage): PrototypeLibraryState {
  const store = defaultStorage(storage)
  let customLibraries: PrototypeLibrary[] = []
  if (store !== undefined) {
    let rawLibraries: string | null = null
    try {
      rawLibraries = store.getItem(PROTOTYPE_LIBRARIES_STORAGE_KEY)
    } catch (error: unknown) {
      // 存储不可用时退回空自定义列表，不影响内置库使用。
      void error
      rawLibraries = null
    }
    if (rawLibraries !== null && rawLibraries.trim() !== '') {
      try {
        const parsed: unknown = JSON.parse(rawLibraries)
        if (Array.isArray(parsed)) {
          const seen = new Set<string>()
          for (const entry of parsed) {
            const normalized = parseCustomLibrary(entry)
            if (normalized === null || seen.has(normalized.id)) continue
            seen.add(normalized.id)
            customLibraries.push(normalized)
          }
        }
      } catch (error: unknown) {
        // 脏 JSON 数据直接忽略，避免阻塞页面启动。
        void error
        customLibraries = []
      }
    }
  }

  const libraries: readonly PrototypeLibrary[] = [...BUILTIN_PROTOTYPE_LIBRARIES, ...customLibraries]
  let rawDefault: string | null = null
  if (store !== undefined) {
    try {
      rawDefault = store.getItem(PROTOTYPE_DEFAULT_LIBRARY_STORAGE_KEY)
    } catch (error: unknown) {
      void error
      rawDefault = null
    }
  }
  const canonicalDefault = rawDefault === null ? '' : canonicalPrototypeLibraryId(rawDefault)
  const validDefault = canonicalDefault !== '' && libraries.some(lib => lib.id === canonicalDefault)
    ? canonicalDefault
    : DEFAULT_PROTOTYPE_LIBRARY_ID

  return {
    libraries,
    customLibraries,
    defaultLibraryId: validDefault,
  }
}

/**
 * 持久化自定义素材库列表（自动强制 builtin: false 并过滤与内置冲突的标识）。
 * @param libraries - 待保存的自定义素材库集合。
 * @param storage - 可选存储实现。
 * @returns 归一化并成功写入后的自定义素材库数组。
 */
export function saveCustomLibraries(
  libraries: readonly PrototypeLibrary[],
  storage?: LibraryStorage,
): PrototypeLibrary[] {
  const seen = new Set<string>()
  const sanitized: PrototypeLibrary[] = []
  for (const item of libraries) {
    const normalized = parseCustomLibrary({ ...item, builtin: false })
    if (normalized === null || seen.has(normalized.id)) continue
    seen.add(normalized.id)
    sanitized.push(normalized)
  }
  const store = defaultStorage(storage)
  if (store !== undefined) {
    try {
      store.setItem(PROTOTYPE_LIBRARIES_STORAGE_KEY, JSON.stringify(sanitized))
    } catch (error: unknown) {
      // 配额不足或被禁用时忽略写入失败，不中断调用方状态。
      void error
    }
  }
  notifyLibraryChange()
  return sanitized
}

/**
 * 设置全局默认组件素材库标识；旧标识经别名解析，目标不存在时回落到 modern-glass。
 * @param id - 目标素材库 id。
 * @param storage - 可选存储实现。
 * @returns 最终生效的默认素材库 id。
 */
export function setDefaultPrototypeLibraryId(id: string, storage?: LibraryStorage): string {
  const store = defaultStorage(storage)
  const current = loadPrototypeLibraryState(store)
  const canonical = canonicalPrototypeLibraryId(id)
  const resolvedId = current.libraries.some(lib => lib.id === canonical) ? canonical : DEFAULT_PROTOTYPE_LIBRARY_ID
  if (store !== undefined) {
    try {
      store.setItem(PROTOTYPE_DEFAULT_LIBRARY_STORAGE_KEY, resolvedId)
    } catch (error: unknown) {
      void error
    }
  }
  notifyLibraryChange()
  return resolvedId
}

function generateCustomId(existing: readonly PrototypeLibrary[]): string {
  const taken = new Set(existing.map(lib => lib.id))
  for (let index = 1; index < 10000; index += 1) {
    const candidate = `custom-${Date.now().toString(36)}-${String(index)}`
    if (!taken.has(candidate)) return candidate
  }
  return `custom-${String(Date.now())}`
}

function buildCustomLibrary(id: string, draft: PrototypeLibraryDraft): PrototypeLibrary {
  const palette = draft.palette.length > 0 ? [...draft.palette] : [...DEFAULT_FALLBACK_PALETTE]
  const tokensCss = draft.tokensCss.trim()
  const designSpec = draft.designSpec.trim()
  const baseCss = draft.baseCss.trim()
  return {
    id,
    name: draft.name.trim(),
    summary: draft.summary.trim(),
    tags: [...draft.tags],
    builtin: false,
    palette,
    tokensCss,
    baseCss,
    designSpec,
    densityLabel: draft.densityLabel,
    suitability: {
      bestFor: [...draft.suitability.bestFor],
      avoidFor: [...draft.suitability.avoidFor],
    },
    designTokens: tokensCss,
    componentGuidelines: designSpec,
    previewHtml: buildSpecimenPreviewHtml({ tokensCss, baseCss }, 'light'),
    updatedAt: new Date().toISOString(),
  }
}

/**
 * 新建一条自定义组件素材库并持久化。
 * @param draft - 设计系统字段。
 * @param storage - 可选存储实现。
 * @returns 更新后的完整状态与新建对象。
 */
export function createCustomLibrary(
  draft: PrototypeLibraryDraft,
  storage?: LibraryStorage,
): { readonly state: PrototypeLibraryState; readonly created: PrototypeLibrary } {
  const current = loadPrototypeLibraryState(storage)
  const id = generateCustomId(current.libraries)
  const created = buildCustomLibrary(id, draft)
  saveCustomLibraries([...current.customLibraries, created], storage)
  return { state: loadPrototypeLibraryState(storage), created }
}

/**
 * 更新一条已存在的自定义组件素材库；内置库不可修改。
 * @param id - 目标自定义库 id。
 * @param draft - 更新后的字段。
 * @param storage - 可选存储实现。
 * @returns 更新后的完整状态。
 */
export function updateCustomLibrary(
  id: string,
  draft: PrototypeLibraryDraft,
  storage?: LibraryStorage,
): PrototypeLibraryState {
  const current = loadPrototypeLibraryState(storage)
  const existing = current.customLibraries.find(lib => lib.id === id)
  if (existing === undefined) return current
  const updated = buildCustomLibrary(id, draft)
  saveCustomLibraries(
    current.customLibraries.map(lib => lib.id === id ? updated : lib),
    storage,
  )
  return loadPrototypeLibraryState(storage)
}

/**
 * 基于任意内置或自定义素材库复制出一份新的自定义库。
 * @param source - 源素材库。
 * @param name - 新库名称。
 * @param storage - 可选存储实现。
 * @param overrides - 可选覆盖字段。
 * @returns 更新后的完整状态与新复制出的素材库。
 */
export function duplicatePrototypeLibrary(
  source: PrototypeLibrary,
  name: string,
  storage?: LibraryStorage,
  overrides?: Partial<PrototypeLibraryDraft>,
): { readonly state: PrototypeLibraryState; readonly created: PrototypeLibrary } {
  return createCustomLibrary({
    name,
    summary: overrides?.summary ?? source.summary,
    tags: overrides?.tags ?? [...source.tags],
    palette: overrides?.palette ?? [...source.palette],
    tokensCss: overrides?.tokensCss ?? source.tokensCss,
    baseCss: overrides?.baseCss ?? source.baseCss,
    designSpec: overrides?.designSpec ?? source.designSpec,
    densityLabel: overrides?.densityLabel ?? source.densityLabel,
    suitability: overrides?.suitability ?? source.suitability,
  }, storage)
}

/**
 * 删除一条自定义组件素材库；内置库不可删除，若删掉的是当前默认库则回退到 modern-glass。
 * @param id - 目标自定义库 id。
 * @param storage - 可选存储实现。
 * @returns 删除后的完整状态。
 */
export function deleteCustomLibrary(id: string, storage?: LibraryStorage): PrototypeLibraryState {
  const current = loadPrototypeLibraryState(storage)
  if (isBuiltinId(id)) return current
  const nextCustom = current.customLibraries.filter(lib => lib.id !== id)
  if (nextCustom.length === current.customLibraries.length) return current
  saveCustomLibraries(nextCustom, storage)
  if (current.defaultLibraryId === id) {
    setDefaultPrototypeLibraryId(DEFAULT_PROTOTYPE_LIBRARY_ID, storage)
  }
  return loadPrototypeLibraryState(storage)
}

/**
 * 按 id 解析素材库；旧标识先解析别名，未传或未找到时回落到状态默认库。
 * @param id - 目标素材库 id。
 * @param state - 可选素材库状态快照。
 * @returns 匹配的素材库对象。
 */
export function resolvePrototypeLibrary(
  id: string | undefined,
  state?: PrototypeLibraryState,
): PrototypeLibrary {
  const resolved = state ?? loadPrototypeLibraryState()
  if (id !== undefined) {
    const canonical = canonicalPrototypeLibraryId(id)
    const direct = resolved.libraries.find(lib => lib.id === canonical)
    if (direct !== undefined) return direct
  }
  return resolved.libraries.find(lib => lib.id === resolved.defaultLibraryId) ?? DEFAULT_PROTOTYPE_LIBRARY
}

/**
 * 订阅本地组件素材库与默认偏好变化的 React Hook。
 * @returns 当前最新的素材库列表与默认库 id。
 */
export function usePrototypeLibraryState(): PrototypeLibraryState {
  const [state, setState] = useState<PrototypeLibraryState>(() => loadPrototypeLibraryState())

  useEffect(() => {
    const sync = (): void => {
      setState(loadPrototypeLibraryState())
    }
    const onStorage = (event: StorageEvent): void => {
      if (
        event.key === null
        || event.key === PROTOTYPE_LIBRARIES_STORAGE_KEY
        || event.key === PROTOTYPE_DEFAULT_LIBRARY_STORAGE_KEY
      ) {
        sync()
      }
    }
    window.addEventListener(LIBRARY_CHANGE_EVENT, sync)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener(LIBRARY_CHANGE_EVENT, sync)
      window.removeEventListener('storage', onStorage)
    }
  }, [])

  return state
}
