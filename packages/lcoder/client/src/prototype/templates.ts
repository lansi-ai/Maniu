/**
 * 行业模板与「我的模板」：内置 6 套官方页面组合、用户自建模板、
 * 本地持久化、模板包导入导出与蓝图页面抽取。
 *
 * 模板是生成原型时的布局起点，不是业务数据来源：它只记录端形态、设计系统、
 * 页面与母版映射、需求骨架和一份供 AI 参考的设计规范。所有内置文案走界面词典，
 * 业务字段与示例数据仍以需求正文为准。
 *
 * 外观数据（`theme`、`accentOverride`）与 `libraryId` 一起随模板往返：本机存储、
 * 模板包与云端清单都保留它们；旧模板缺这两个字段时继续按调用方当前主题与
 * 素材库默认主色预览。
 */

import { useEffect, useState } from 'react'

import { translate, type MessageKey, type Translate } from '../locale.ts'
import { ZH } from '../locale-zh.ts'
import { browserStorage } from '../prefs.ts'
import type { PrototypeBlueprint } from './blueprint.ts'
import {
  canonicalPrototypeLibraryId,
  DEFAULT_PROTOTYPE_LIBRARY_ID,
  loadPrototypeLibraryState,
  resolvePrototypeLibrary,
  type LibraryStorage,
} from './libraries.ts'
import { PROTOTYPE_PAGE_PATTERNS } from './patterns.ts'

/** 模板覆盖的端形态。 */
export type TemplatePortalKind = 'dual' | 'mobile' | 'desktop'

/** 模板预览与精调使用的亮暗主题。 */
export type TemplateTheme = 'light' | 'dark'

/** 主色覆盖只接受 `#rrggbb`；其他写法一律视为不合法。 */
export const TEMPLATE_ACCENT_PATTERN = /^#[0-9a-fA-F]{6}$/u

/** 模板的行业分类；`custom` 允许填自定义名称。 */
export type TemplateIndustryCategory =
  | 'retail'
  | 'booking'
  | 'crm'
  | 'community'
  | 'productivity'
  | 'healthcare'
  | 'custom'

/** 一个页面与母版、端的映射。 */
export interface TemplatePageMapping {
  /** 页面名称；内置模板存词典键，自建模板存用户输入。 */
  readonly name: string
  /** 页型母版 id，取自 {@link ALLOWED_TEMPLATE_PATTERNS}。 */
  readonly pattern: string
  /** 页面属于用户端、管理端，或单端模板。 */
  readonly portal: 'user' | 'admin' | 'single'
  /** 自由排版页的布局说明；随模板进入提示词，旧数据没有该字段。 */
  readonly layoutNote?: string
  /** Studio 精调后的页面 HTML；缺省时按母版生成预览，旧数据没有该字段。 */
  readonly customHtml?: string
}

/** 一套可复用的原型模板。 */
export interface PrototypeTemplate {
  readonly id: string
  /** 模板名称；内置模板存词典键，自建模板存用户输入。 */
  readonly name: string
  readonly category: TemplateIndustryCategory
  /** 自定义分类的展示名；`category` 为 `custom` 时可填。 */
  readonly customCategoryLabel?: string
  readonly builtin: boolean
  readonly portal: TemplatePortalKind
  readonly libraryId: string
  /**
   * 已保存的预览主题；缺省表示模板没有外观数据，按调用方当前主题预览。
   *
   * 与 `libraryId` 一起构成模板外观：素材库决定默认主色，主题决定亮暗，
   * `accentOverride` 才是用户显式设置的主色。
   */
  readonly theme?: TemplateTheme
  /** 已保存的主色覆盖（`#rrggbb`）；缺省表示沿用素材库令牌。 */
  readonly accentOverride?: string
  /** 简介；内置模板存词典键。 */
  readonly summary: string
  readonly pages: readonly TemplatePageMapping[]
  /** 需求骨架标签；内置模板存一个多行词典键。 */
  readonly requirementOutline?: readonly string[]
  readonly updatedAt?: string
  /** 供 AI 参考的设计规范；内置模板存多行词典键。 */
  readonly designGuide: string
  /** 来自云端时保留维护字段；本机模板为 undefined。 */
  readonly cloudId?: string
  readonly cloudStatus?: 'draft' | 'published' | 'archived'
  readonly cloudRevision?: number
  /** 本机已安装的云端版本；`null` 表示尚未获取。本机模板为 undefined。 */
  readonly cloudInstalledRevision?: number | null
}

/** 新建或导入模板时的输入载荷。 */
export interface PrototypeTemplateDraft {
  readonly name: string
  readonly category: TemplateIndustryCategory
  readonly customCategoryLabel?: string
  readonly portal: TemplatePortalKind
  readonly libraryId: string
  /** 预览主题；缺省表示沿用调用方当前主题。 */
  readonly theme?: TemplateTheme
  /** 主色覆盖（`#rrggbb`）；缺省表示沿用素材库令牌。 */
  readonly accentOverride?: string
  readonly summary: string
  readonly pages: readonly TemplatePageMapping[]
  readonly requirementOutline?: readonly string[]
  readonly designGuide: string
}

/** 读取后的模板状态：内置在前，自建在后。 */
export interface PrototypeTemplateState {
  readonly templates: readonly PrototypeTemplate[]
  readonly userTemplates: readonly PrototypeTemplate[]
}

/** 模板库 localStorage 存储键。 */
export const PROTOTYPE_TEMPLATES_STORAGE_KEY = 'lcoder.prototype.templates.v1'

/** 模板库变更事件名。 */
export const PROTOTYPE_TEMPLATES_CHANGED_EVENT = 'lcoder:prototype-templates-changed'

/** 模板包格式标识。 */
export const TEMPLATE_PACK_FORMAT = 'lcoder.prototype-template-pack'

/** 模板包格式版本。 */
export const TEMPLATE_PACK_VERSION = 1

/** 允许在模板页里出现的母版：第一期 10 套页型加 `custom`。 */
export const ALLOWED_TEMPLATE_PATTERNS: readonly string[] = [
  ...PROTOTYPE_PAGE_PATTERNS.map(pattern => pattern.id),
  'custom',
]

/** 行业分类的展示词典键与顺序。 */
export const TEMPLATE_INDUSTRY_CATEGORIES: readonly {
  readonly id: TemplateIndustryCategory
  readonly labelKey: MessageKey
}[] = [
  { id: 'retail', labelKey: 'protoTpl.category.retail' },
  { id: 'booking', labelKey: 'protoTpl.category.booking' },
  { id: 'crm', labelKey: 'protoTpl.category.crm' },
  { id: 'community', labelKey: 'protoTpl.category.community' },
  { id: 'productivity', labelKey: 'protoTpl.category.productivity' },
  { id: 'healthcare', labelKey: 'protoTpl.category.healthcare' },
  { id: 'custom', labelKey: 'protoTpl.category.custom' },
]

/** 端形态的展示词典键。 */
export const TEMPLATE_PORTAL_KINDS: readonly {
  readonly id: TemplatePortalKind
  readonly labelKey: MessageKey
}[] = [
  { id: 'dual', labelKey: 'protoTpl.portal.dual' },
  { id: 'mobile', labelKey: 'protoTpl.portal.mobile' },
  { id: 'desktop', labelKey: 'protoTpl.portal.desktop' },
]

interface BuiltinTemplateDefinition {
  readonly id: string
  readonly nameKey: MessageKey
  readonly summaryKey: MessageKey
  readonly category: TemplateIndustryCategory
  readonly portal: TemplatePortalKind
  readonly libraryId: string
  readonly pages: readonly { readonly nameKey: MessageKey; readonly pattern: string; readonly portal: 'user' | 'admin' | 'single' }[]
  readonly outlineKey: MessageKey
  readonly guideKey: MessageKey
}

const BUILTIN_TEMPLATE_DEFINITIONS: readonly BuiltinTemplateDefinition[] = [
  {
    id: 'retail-dual',
    nameKey: 'protoTpl.builtin.retail.name',
    summaryKey: 'protoTpl.builtin.retail.summary',
    category: 'retail',
    portal: 'dual',
    libraryId: 'soft-card',
    pages: [
      { nameKey: 'protoTpl.builtin.retail.pageHome', pattern: 'mobile.home', portal: 'user' },
      { nameKey: 'protoTpl.builtin.retail.pageCatalog', pattern: 'mobile.card-grid', portal: 'user' },
      { nameKey: 'protoTpl.builtin.retail.pageDetail', pattern: 'mobile.detail', portal: 'user' },
      { nameKey: 'protoTpl.builtin.retail.pageCart', pattern: 'mobile.record-list', portal: 'user' },
      { nameKey: 'protoTpl.builtin.retail.pageCheckout', pattern: 'mobile.form-step', portal: 'user' },
      { nameKey: 'protoTpl.builtin.retail.pageOrders', pattern: 'mobile.record-list', portal: 'user' },
      { nameKey: 'protoTpl.builtin.retail.pageCoupons', pattern: 'mobile.card-grid', portal: 'user' },
      { nameKey: 'protoTpl.builtin.retail.pageProfile', pattern: 'mobile.profile-grid', portal: 'user' },
      { nameKey: 'protoTpl.builtin.retail.pageDashboard', pattern: 'desktop.dashboard', portal: 'admin' },
      { nameKey: 'protoTpl.builtin.retail.pageAdminTable', pattern: 'desktop.crud-table', portal: 'admin' },
      { nameKey: 'protoTpl.builtin.retail.pageAdminOrders', pattern: 'desktop.master-detail', portal: 'admin' },
      { nameKey: 'protoTpl.builtin.retail.pageAdminMembers', pattern: 'desktop.crud-table', portal: 'admin' },
      { nameKey: 'protoTpl.builtin.retail.pageAdminMarketing', pattern: 'desktop.crud-table', portal: 'admin' },
      { nameKey: 'protoTpl.builtin.retail.pageAdminSettings', pattern: 'desktop.settings', portal: 'admin' },
    ],
    outlineKey: 'protoTpl.builtin.retail.outline',
    guideKey: 'protoTpl.builtin.retail.guide',
  },
  {
    id: 'booking-dual',
    nameKey: 'protoTpl.builtin.booking.name',
    summaryKey: 'protoTpl.builtin.booking.summary',
    category: 'booking',
    portal: 'dual',
    libraryId: 'modern-glass',
    pages: [
      { nameKey: 'protoTpl.builtin.booking.pageHome', pattern: 'mobile.home', portal: 'user' },
      { nameKey: 'protoTpl.builtin.booking.pageServices', pattern: 'mobile.card-grid', portal: 'user' },
      { nameKey: 'protoTpl.builtin.booking.pageBook', pattern: 'mobile.form-step', portal: 'user' },
      { nameKey: 'protoTpl.builtin.booking.pageMine', pattern: 'mobile.profile-grid', portal: 'user' },
      { nameKey: 'protoTpl.builtin.booking.pageSchedule', pattern: 'desktop.master-detail', portal: 'admin' },
    ],
    outlineKey: 'protoTpl.builtin.booking.outline',
    guideKey: 'protoTpl.builtin.booking.guide',
  },
  {
    id: 'crm-desktop',
    nameKey: 'protoTpl.builtin.crm.name',
    summaryKey: 'protoTpl.builtin.crm.summary',
    category: 'crm',
    portal: 'desktop',
    libraryId: 'crisp-compact',
    pages: [
      { nameKey: 'protoTpl.builtin.crm.pageDashboard', pattern: 'desktop.dashboard', portal: 'single' },
      { nameKey: 'protoTpl.builtin.crm.pageCustomers', pattern: 'desktop.crud-table', portal: 'single' },
      { nameKey: 'protoTpl.builtin.crm.pageApproval', pattern: 'desktop.master-detail', portal: 'single' },
      { nameKey: 'protoTpl.builtin.crm.pageSettings', pattern: 'desktop.settings', portal: 'single' },
    ],
    outlineKey: 'protoTpl.builtin.crm.outline',
    guideKey: 'protoTpl.builtin.crm.guide',
  },
  {
    id: 'community-mobile',
    nameKey: 'protoTpl.builtin.community.name',
    summaryKey: 'protoTpl.builtin.community.summary',
    category: 'community',
    portal: 'mobile',
    libraryId: 'minimal-linear',
    pages: [
      { nameKey: 'protoTpl.builtin.community.pageFeed', pattern: 'mobile.card-grid', portal: 'single' },
      { nameKey: 'protoTpl.builtin.community.pageDetail', pattern: 'mobile.detail', portal: 'single' },
      { nameKey: 'protoTpl.builtin.community.pagePublish', pattern: 'mobile.form-step', portal: 'single' },
      { nameKey: 'protoTpl.builtin.community.pageCreator', pattern: 'mobile.profile-grid', portal: 'single' },
    ],
    outlineKey: 'protoTpl.builtin.community.outline',
    guideKey: 'protoTpl.builtin.community.guide',
  },
  {
    id: 'productivity-desktop',
    nameKey: 'protoTpl.builtin.productivity.name',
    summaryKey: 'protoTpl.builtin.productivity.summary',
    category: 'productivity',
    portal: 'desktop',
    libraryId: 'modern-glass',
    pages: [
      { nameKey: 'protoTpl.builtin.productivity.pageDashboard', pattern: 'desktop.dashboard', portal: 'single' },
      { nameKey: 'protoTpl.builtin.productivity.pageTasks', pattern: 'desktop.crud-table', portal: 'single' },
      { nameKey: 'protoTpl.builtin.productivity.pageDetail', pattern: 'desktop.master-detail', portal: 'single' },
      { nameKey: 'protoTpl.builtin.productivity.pageSettings', pattern: 'desktop.settings', portal: 'single' },
    ],
    outlineKey: 'protoTpl.builtin.productivity.outline',
    guideKey: 'protoTpl.builtin.productivity.guide',
  },
  {
    id: 'healthcare-dual',
    nameKey: 'protoTpl.builtin.healthcare.name',
    summaryKey: 'protoTpl.builtin.healthcare.summary',
    category: 'healthcare',
    portal: 'dual',
    libraryId: 'crisp-compact',
    pages: [
      { nameKey: 'protoTpl.builtin.healthcare.pageHome', pattern: 'mobile.home', portal: 'user' },
      { nameKey: 'protoTpl.builtin.healthcare.pageRegister', pattern: 'mobile.form-step', portal: 'user' },
      { nameKey: 'protoTpl.builtin.healthcare.pageReports', pattern: 'mobile.record-list', portal: 'user' },
      { nameKey: 'protoTpl.builtin.healthcare.pageProfile', pattern: 'mobile.profile-grid', portal: 'user' },
      { nameKey: 'protoTpl.builtin.healthcare.pageDoctor', pattern: 'desktop.master-detail', portal: 'admin' },
    ],
    outlineKey: 'protoTpl.builtin.healthcare.outline',
    guideKey: 'protoTpl.builtin.healthcare.guide',
  },
]

/** 内置官方模板；顺序即默认展示顺序。 */
export const BUILTIN_PROTOTYPE_TEMPLATES: readonly PrototypeTemplate[] = BUILTIN_TEMPLATE_DEFINITIONS.map(
  definition => ({
    id: definition.id,
    name: definition.nameKey,
    category: definition.category,
    builtin: true,
    portal: definition.portal,
    libraryId: definition.libraryId,
    summary: definition.summaryKey,
    pages: definition.pages.map(page => ({ name: page.nameKey, pattern: page.pattern, portal: page.portal })),
    requirementOutline: [definition.outlineKey],
    designGuide: definition.guideKey,
  }),
)

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isMessageKey(value: string): value is MessageKey {
  return Object.hasOwn(ZH, value)
}

function canonicalCategory(value: string): TemplateIndustryCategory | undefined {
  return TEMPLATE_INDUSTRY_CATEGORIES.find(category => category.id === value)?.id
}

function canonicalPortal(value: string): TemplatePortalKind | undefined {
  return TEMPLATE_PORTAL_KINDS.find(kind => kind.id === value)?.id
}

/**
 * 解析内置模板里的界面词典键；自建模板原样返回。
 * @param value - 名称、简介或页面名。
 * @param builtin - 是否内置模板。
 * @param t - 取词函数。
 * @returns 可直接展示的文本。
 */
function resolveCopy(value: string, builtin: boolean, t: Translate): string {
  return builtin && isMessageKey(value) ? t(value) : value
}

/**
 * 取模板名称。
 * @param template - 模板。
 * @param t - 取词函数。
 * @returns 展示名称。
 */
export function templateName(template: PrototypeTemplate, t: Translate): string {
  return resolveCopy(template.name, template.builtin, t)
}

/**
 * 取模板简介。
 * @param template - 模板。
 * @param t - 取词函数。
 * @returns 展示简介。
 */
export function templateSummary(template: PrototypeTemplate, t: Translate): string {
  return resolveCopy(template.summary, template.builtin, t)
}

/**
 * 取模板设计规范；内置模板的多行词典键展开成原始换行。
 * @param template - 模板。
 * @param t - 取词函数。
 * @returns 供界面展示与提示词使用的多行文本。
 */
export function templateDesignGuide(template: PrototypeTemplate, t: Translate): string {
  return resolveCopy(template.designGuide, template.builtin, t).trim()
}

/**
 * 取模板页面的展示名。
 * @param page - 页面映射。
 * @param template - 所属模板。
 * @param t - 取词函数。
 * @returns 页面名称。
 */
export function templatePageName(page: TemplatePageMapping, template: PrototypeTemplate, t: Translate): string {
  return resolveCopy(page.name, template.builtin, t)
}

/**
 * 取模板的需求骨架标签；内置模板的多行词典键拆成数组。
 * @param template - 模板。
 * @param t - 取词函数。
 * @returns 非空标签列表。
 */
export function templateOutline(template: PrototypeTemplate, t: Translate): readonly string[] {
  return (template.requirementOutline ?? [])
    .flatMap((item) => {
      const text = resolveCopy(item, template.builtin, t)
      return text.split(/\r?\n/u)
    })
    .map(item => item.trim())
    .filter(item => item !== '')
}

/**
 * 取端形态的展示词典键。
 * @param portal - 端形态。
 * @returns 展示键。
 */
export function templatePortalLabelKey(portal: TemplatePortalKind): MessageKey {
  return TEMPLATE_PORTAL_KINDS.find(kind => kind.id === portal)?.labelKey ?? 'protoTpl.portal.dual'
}

/**
 * 取行业分类的展示词典键。
 * @param category - 行业分类。
 * @returns 展示键。
 */
export function templateCategoryLabelKey(category: TemplateIndustryCategory): MessageKey {
  return TEMPLATE_INDUSTRY_CATEGORIES.find(item => item.id === category)?.labelKey ?? 'protoTpl.category.custom'
}

/**
 * 把本机不存在的设计系统降级到默认素材库。
 *
 * 用 `resolvePrototypeLibrary` 走成熟的别名与默认解析；它只按本机默认库兜底，
 * 这里再显式收敛到 `DEFAULT_PROTOTYPE_LIBRARY_ID`，避免模板被保存成另一套私有默认库。
 * @param libraryId - 模板声明的设计系统标识。
 * @param storage - 可选的素材库存储实现。
 * @returns 本机一定存在的设计系统标识。
 */
export function resolveTemplateLibraryId(libraryId: string, storage?: LibraryStorage): string {
  const canonical = canonicalPrototypeLibraryId(libraryId)
  const resolved = resolvePrototypeLibrary(libraryId, loadPrototypeLibraryState(storage))
  return resolved.id === canonical ? resolved.id : DEFAULT_PROTOTYPE_LIBRARY_ID
}

/**
 * 校验页面与母版的对应关系。
 * @param portal - 模板端形态。
 * @param pages - 页面映射。
 * @throws 母版不在白名单、端与页型冲突或双端页面缺少归属。
 */
function validateTemplatePages(portal: TemplatePortalKind, pages: readonly TemplatePageMapping[]): void {
  for (const [index, page] of pages.entries()) {
    const position = `第 ${String(index + 1)} 个页面「${page.name}」`
    if (!ALLOWED_TEMPLATE_PATTERNS.includes(page.pattern)) {
      throw new Error(`${position}使用了未知母版「${page.pattern}」；只能是 ${ALLOWED_TEMPLATE_PATTERNS.join('、')}`)
    }
    if (portal === 'desktop' && page.pattern.startsWith('mobile.')) {
      throw new Error(`纯桌面模板的${position}不能使用手机母版「${page.pattern}」`)
    }
    if (portal === 'mobile' && page.pattern.startsWith('desktop.')) {
      throw new Error(`纯手机模板的${position}不能使用桌面母版「${page.pattern}」`)
    }
    if (portal === 'dual') {
      if (page.portal === 'single' && page.pattern !== 'custom') {
        throw new Error(`双端模板的${position}必须标为用户端或管理端`)
      }
      if (page.portal === 'user' && page.pattern.startsWith('desktop.')) {
        throw new Error(`双端模板用户端的${position}不能使用桌面母版「${page.pattern}」`)
      }
      if (page.portal === 'admin' && page.pattern.startsWith('mobile.')) {
        throw new Error(`双端模板管理端的${position}不能使用手机母版「${page.pattern}」`)
      }
    }
  }
}

/**
 * 校验模板主题；缺省与 `null` 都表示模板不带外观数据。
 * @param value - 来自创建表单、导入包、localStorage 或云端清单。
 * @returns 合法主题；不带外观数据时为 undefined。
 * @throws 主题既不是 `light` 也不是 `dark`。
 */
function normalizeTemplateTheme(value: unknown): TemplateTheme | undefined {
  if (value === undefined || value === null) return undefined
  if (value !== 'light' && value !== 'dark') {
    throw new Error('模板主题不合法；只能是 light 或 dark')
  }
  return value
}

/**
 * 校验模板主色覆盖；缺省与 `null` 都表示沿用素材库令牌。
 * @param value - 来自创建表单、导入包、localStorage 或云端清单。
 * @returns 合法主色；不带覆盖时为 undefined。
 * @throws 主色不是六位十六进制 `#rrggbb`。
 */
function normalizeTemplateAccent(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string' || !TEMPLATE_ACCENT_PATTERN.test(value)) {
    throw new Error('模板主色不合法；只能是 #rrggbb 六位十六进制')
  }
  return value
}

/**
 * 校验并归一化一份模板输入；不写入存储。
 * @param value - 来自创建表单、导入包或 localStorage。
 * @param storage - 可选的素材库存储实现。
 * @returns 归一化后的草稿。
 * @throws 名称、分类、端形态、页面、设计规范或外观不合法。
 */
function normalizeTemplateDraft(value: unknown, storage?: LibraryStorage): PrototypeTemplateDraft {
  if (!isRecord(value)) throw new Error('模板必须是 JSON 对象')
  const name = typeof value.name === 'string' ? value.name.trim() : ''
  if (name === '') throw new Error('模板名称不能为空')
  const rawCategory = typeof value.category === 'string' ? value.category.trim() : ''
  const category = canonicalCategory(rawCategory)
  if (category === undefined) {
    throw new Error(`模板行业分类「${rawCategory}」不合法；只能是 ${TEMPLATE_INDUSTRY_CATEGORIES.map(item => item.id).join('、')}`)
  }
  const rawPortal = typeof value.portal === 'string' ? value.portal.trim() : ''
  const portal = canonicalPortal(rawPortal)
  if (portal === undefined) {
    throw new Error(`模板端形态「${rawPortal}」不合法；只能是 dual、mobile 或 desktop`)
  }
  const customCategoryLabel = typeof value.customCategoryLabel === 'string'
    ? value.customCategoryLabel.trim()
    : ''
  if (category === 'custom' && customCategoryLabel === '') {
    throw new Error('自定义行业分类需要填写分类名称')
  }
  if (!Array.isArray(value.pages)) throw new Error('模板必须包含页面与母版映射数组')
  if (value.pages.length === 0) throw new Error('模板至少需要 1 个页面')
  const pages: TemplatePageMapping[] = value.pages.map((item, index) => {
    if (!isRecord(item)) throw new Error(`第 ${String(index + 1)} 个页面必须是对象`)
    const pageName = typeof item.name === 'string' ? item.name.trim() : ''
    if (pageName === '') throw new Error(`第 ${String(index + 1)} 个页面缺少名称`)
    const pattern = typeof item.pattern === 'string' ? item.pattern.trim() : ''
    if (pattern === '') throw new Error(`页面「${pageName}」缺少母版标识`)
    const pagePortal = item.portal
    if (pagePortal !== 'user' && pagePortal !== 'admin' && pagePortal !== 'single') {
      throw new Error(`页面「${pageName}」的端归属必须是 user、admin 或 single`)
    }
    const layoutNote = typeof item.layoutNote === 'string' ? item.layoutNote.trim() : ''
    const customHtml = typeof item.customHtml === 'string' ? item.customHtml : ''
    return {
      name: pageName,
      pattern,
      portal: pagePortal,
      ...(layoutNote === '' ? {} : { layoutNote }),
      ...(customHtml.trim() === '' ? {} : { customHtml }),
    }
  })
  validateTemplatePages(portal, pages)
  const rawOutline = Array.isArray(value.requirementOutline)
    ? value.requirementOutline.filter((item): item is string => typeof item === 'string')
    : []
  const outline = rawOutline
    .flatMap(item => item.split(/\r?\n/u))
    .map(item => item.trim())
    .filter(item => item !== '')
  const summary = typeof value.summary === 'string' ? value.summary.trim() : ''
  const designGuide = typeof value.designGuide === 'string' ? value.designGuide.trim() : ''
  const libraryId = typeof value.libraryId === 'string' && value.libraryId.trim() !== ''
    ? value.libraryId.trim()
    : DEFAULT_PROTOTYPE_LIBRARY_ID
  const theme = normalizeTemplateTheme(value.theme)
  const accentOverride = normalizeTemplateAccent(value.accentOverride)
  return {
    name,
    category,
    ...(customCategoryLabel === '' ? {} : { customCategoryLabel }),
    portal,
    libraryId: resolveTemplateLibraryId(libraryId, storage),
    ...(theme === undefined ? {} : { theme }),
    ...(accentOverride === undefined ? {} : { accentOverride }),
    summary,
    pages,
    ...(outline.length === 0 ? {} : { requirementOutline: outline }),
    designGuide,
  }
}

function parseStoredTemplate(value: unknown, storage?: LibraryStorage): PrototypeTemplate | null {
  if (!isRecord(value)) return null
  const id = typeof value.id === 'string' ? value.id.trim() : ''
  if (id === '') return null
  if (value.builtin === true) return null
  const draft = normalizeTemplateDraft(value, storage)
  const updatedAt = typeof value.updatedAt === 'string' && !Number.isNaN(Date.parse(value.updatedAt))
    ? value.updatedAt
    : new Date().toISOString()
  return {
    id,
    name: draft.name,
    category: draft.category,
    ...(draft.customCategoryLabel === undefined ? {} : { customCategoryLabel: draft.customCategoryLabel }),
    builtin: false,
    portal: draft.portal,
    libraryId: draft.libraryId,
    ...(draft.theme === undefined ? {} : { theme: draft.theme }),
    ...(draft.accentOverride === undefined ? {} : { accentOverride: draft.accentOverride }),
    summary: draft.summary,
    pages: draft.pages,
    ...(draft.requirementOutline === undefined ? {} : { requirementOutline: draft.requirementOutline }),
    updatedAt,
    designGuide: draft.designGuide,
  }
}

function defaultStorage(storage?: LibraryStorage): LibraryStorage | undefined {
  return storage ?? browserStorage()
}

function notifyTemplateChange(): void {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return
  window.dispatchEvent(new Event(PROTOTYPE_TEMPLATES_CHANGED_EVENT))
}

/**
 * 读取本机模板：内置 6 套加 localStorage 里的自建模板。
 *
 * 单条模板损坏、母版未知或端与页型冲突时跳过该条，不阻塞整个模板库；
 * 未知设计系统会降级到默认素材库。
 * @param storage - 可选的本地存储实现。
 * @returns 内置与自建模板的完整状态。
 */
export function loadPrototypeTemplates(storage?: LibraryStorage): PrototypeTemplateState {
  const store = defaultStorage(storage)
  const userTemplates: PrototypeTemplate[] = []
  if (store !== undefined) {
    let raw: string | null = null
    try {
      raw = store.getItem(PROTOTYPE_TEMPLATES_STORAGE_KEY)
    } catch {
      // 存储被禁用时只展示内置模板。
      raw = null
    }
    if (raw !== null && raw.trim() !== '') {
      try {
        const parsed: unknown = JSON.parse(raw)
        if (Array.isArray(parsed)) {
          const seen = new Set(BUILTIN_PROTOTYPE_TEMPLATES.map(template => template.id))
          for (const entry of parsed) {
            try {
              const template = parseStoredTemplate(entry, store)
              if (template === null || seen.has(template.id)) continue
              seen.add(template.id)
              userTemplates.push(template)
            } catch {
              // 单条坏模板跳过，其余模板仍可使用。
            }
          }
        }
      } catch {
        // 整份 JSON 损坏时忽略自建模板，内置模板照常展示。
      }
    }
  }
  return {
    templates: [...BUILTIN_PROTOTYPE_TEMPLATES, ...userTemplates],
    userTemplates,
  }
}

function saveUserTemplates(templates: readonly PrototypeTemplate[], storage?: LibraryStorage): void {
  const store = defaultStorage(storage)
  if (store === undefined) return
  const sanitized: PrototypeTemplate[] = []
  const seen = new Set<string>()
  for (const template of templates) {
    if (template.builtin || seen.has(template.id)) continue
    seen.add(template.id)
    sanitized.push(template)
  }
  try {
    store.setItem(PROTOTYPE_TEMPLATES_STORAGE_KEY, JSON.stringify(sanitized))
  } catch {
    // 配额不足或被禁用时保留本次内存结果，不中断保存流程。
  }
  notifyTemplateChange()
}

function generateTemplateId(existing: readonly PrototypeTemplate[]): string {
  const taken = new Set(existing.map(template => template.id))
  for (let index = 1; index < 10000; index += 1) {
    const candidate = `template-${Date.now().toString(36)}-${String(index)}`
    if (!taken.has(candidate)) return candidate
  }
  return `template-${String(Date.now())}`
}

/**
 * 同名模板自动加序号后缀。
 * @param name - 用户输入的名称。
 * @param existing - 已存在的全部模板。
 * @returns 不与现有模板重名的名称。
 */
function uniqueTemplateName(name: string, existing: readonly PrototypeTemplate[]): string {
  const taken = new Set(existing.map(template => template.builtin ? templateNameZh(template) : template.name))
  if (!taken.has(name)) return name
  for (let index = 2; index < 1000; index += 1) {
    const candidate = `${name}（${String(index)}）`
    if (!taken.has(candidate)) return candidate
  }
  return `${name}（${String(Date.now())}）`
}

/**
 * 新建一套自建模板并写入 localStorage。
 *
 * 同名时自动追加「（2）」这类序号后缀；id 稳定唯一；`updatedAt` 写当前时刻。
 * @param draft - 模板输入。
 * @param storage - 可选的本地存储实现。
 * @returns 新状态与新建模板。
 * @throws 输入不合法。
 */
export function createUserTemplate(
  draft: PrototypeTemplateDraft,
  storage?: LibraryStorage,
): { readonly state: PrototypeTemplateState; readonly created: PrototypeTemplate } {
  const normalized = normalizeTemplateDraft(draft, storage)
  const current = loadPrototypeTemplates(storage)
  const name = uniqueTemplateName(normalized.name, current.templates)
  const created: PrototypeTemplate = {
    id: generateTemplateId(current.templates),
    name,
    category: normalized.category,
    ...(normalized.customCategoryLabel === undefined ? {} : { customCategoryLabel: normalized.customCategoryLabel }),
    builtin: false,
    portal: normalized.portal,
    libraryId: normalized.libraryId,
    ...(normalized.theme === undefined ? {} : { theme: normalized.theme }),
    ...(normalized.accentOverride === undefined ? {} : { accentOverride: normalized.accentOverride }),
    summary: normalized.summary,
    pages: normalized.pages,
    ...(normalized.requirementOutline === undefined ? {} : { requirementOutline: normalized.requirementOutline }),
    updatedAt: new Date().toISOString(),
    designGuide: normalized.designGuide,
  }
  saveUserTemplates([...current.userTemplates, created], storage)
  return { state: loadPrototypeTemplates(storage), created }
}

/**
 * 覆盖更新一套自建模板：保留 id，刷新 `updatedAt`，同名处理与新建一致。
 *
 * 名称与他人模板重名时自动加「（2）」这类后缀；与自身原名称相同不算重名。
 * @param id - 目标模板 id；必须是本机自建模板。
 * @param draft - 新的模板内容。
 * @param storage - 可选的本地存储实现。
 * @returns 更新后的完整状态与被更新的模板。
 * @throws 目标不存在、目标是内置模板，或输入不合法。
 */
export function updateUserTemplate(
  id: string,
  draft: PrototypeTemplateDraft,
  storage?: LibraryStorage,
): { readonly state: PrototypeTemplateState; readonly updated: PrototypeTemplate } {
  const normalized = normalizeTemplateDraft(draft, storage)
  const current = loadPrototypeTemplates(storage)
  const target = current.userTemplates.find(template => template.id === id)
  if (target === undefined) throw new Error(`未找到要更新的自建模板「${id}」`)
  const others = current.templates.filter(template => template.id !== id)
  const name = uniqueTemplateName(normalized.name, others)
  const updated: PrototypeTemplate = {
    id,
    name,
    category: normalized.category,
    ...(normalized.customCategoryLabel === undefined ? {} : { customCategoryLabel: normalized.customCategoryLabel }),
    builtin: false,
    portal: normalized.portal,
    libraryId: normalized.libraryId,
    ...(normalized.theme === undefined ? {} : { theme: normalized.theme }),
    ...(normalized.accentOverride === undefined ? {} : { accentOverride: normalized.accentOverride }),
    summary: normalized.summary,
    pages: normalized.pages,
    ...(normalized.requirementOutline === undefined ? {} : { requirementOutline: normalized.requirementOutline }),
    updatedAt: new Date().toISOString(),
    designGuide: normalized.designGuide,
  }
  saveUserTemplates(
    current.userTemplates.map(template => (template.id === id ? updated : template)),
    storage,
  )
  return { state: loadPrototypeTemplates(storage), updated }
}

/**
 * 删除一套自建模板；内置模板不可删除。
 * @param id - 目标模板 id。
 * @param storage - 可选的本地存储实现。
 * @returns 删除后的完整状态。
 */
export function deleteUserTemplate(id: string, storage?: LibraryStorage): PrototypeTemplateState {
  const current = loadPrototypeTemplates(storage)
  const next = current.userTemplates.filter(template => template.id !== id)
  if (next.length === current.userTemplates.length) return current
  saveUserTemplates(next, storage)
  return loadPrototypeTemplates(storage)
}

/**
 * 把模板序列化成可导入的模板包 JSON。
 *
 * 传入取词函数时导出可读文案；不传时原样导出字段（内置模板会保留词典键）。
 * @param template - 模板。
 * @param t - 可选取词函数。
 * @returns 带格式标识的 JSON 文本。
 */
export function serializeTemplatePack(template: PrototypeTemplate, t?: Translate): string {
  const name = t === undefined ? template.name : templateName(template, t)
  const summary = t === undefined ? template.summary : templateSummary(template, t)
  const designGuide = t === undefined ? template.designGuide : templateDesignGuide(template, t)
  const pages = template.pages.map(page => ({
    name: t === undefined ? page.name : templatePageName(page, template, t),
    pattern: page.pattern,
    portal: page.portal,
    ...(page.layoutNote === undefined ? {} : { layoutNote: page.layoutNote }),
    ...(page.customHtml === undefined ? {} : { customHtml: page.customHtml }),
  }))
  return JSON.stringify({
    format: TEMPLATE_PACK_FORMAT,
    version: TEMPLATE_PACK_VERSION,
    template: {
      name,
      category: template.category,
      ...(template.customCategoryLabel === undefined ? {} : { customCategoryLabel: template.customCategoryLabel }),
      portal: template.portal,
      libraryId: template.libraryId,
      ...(template.theme === undefined ? {} : { theme: template.theme }),
      ...(template.accentOverride === undefined ? {} : { accentOverride: template.accentOverride }),
      summary,
      pages,
      ...(template.requirementOutline === undefined
        ? {}
        : { requirementOutline: t === undefined ? [...template.requirementOutline] : templateOutline(template, t) }),
      designGuide,
    },
  }, null, 2)
}

/**
 * 解析并严格校验一份模板包 JSON。
 * @param raw - 用户选择的 `.json` 文件正文。
 * @returns 可直接交给 {@link createUserTemplate} 的草稿。
 * @throws 不是 JSON、格式或版本不符、母版未知、端与页型冲突等。
 */
export function parseTemplatePackJson(raw: string): PrototypeTemplateDraft {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error: unknown) {
    throw new Error(`模板包不是合法的 JSON：${error instanceof Error ? error.message : String(error)}`)
  }
  if (!isRecord(parsed)) throw new Error('模板包必须是 JSON 对象')
  if (parsed.format !== TEMPLATE_PACK_FORMAT) {
    throw new Error(`模板包格式标识不匹配；需要 ${TEMPLATE_PACK_FORMAT}`)
  }
  if (parsed.version !== TEMPLATE_PACK_VERSION) {
    throw new Error(`模板包版本必须是 ${String(TEMPLATE_PACK_VERSION)}`)
  }
  if (!isRecord(parsed.template)) throw new Error('模板包缺少 template 对象')
  return normalizeTemplateDraft(parsed.template)
}

/**
 * 从功能蓝图抽取页面与母版映射。
 *
 * 优先使用功能自带的 `pattern`；缺省时按端与交互要求推断：
 * 表格/筛选 → 记录列表或宽表，表单 → 分步表单或配置页，其余 → 首页或工作台。
 * @param blueprint - 已解析的功能蓝图；null 时返回空数组。
 * @returns 用户端在前、管理端在后的页面映射。
 */
export function extractTemplatePagesFromBlueprint(
  blueprint: PrototypeBlueprint | null,
): readonly TemplatePageMapping[] {
  if (blueprint === null) return []
  const pages: TemplatePageMapping[] = []
  for (const feature of blueprint.user) {
    pages.push({
      name: feature.name,
      pattern: feature.pattern ?? inferUserPattern(feature.mustHave),
      portal: 'user',
    })
  }
  for (const feature of blueprint.admin) {
    pages.push({
      name: feature.name,
      pattern: feature.pattern ?? inferAdminPattern(feature.mustHave),
      portal: 'admin',
    })
  }
  return pages
}

function inferUserPattern(mustHave: readonly string[]): string {
  if (mustHave.includes('table') || mustHave.includes('filter')) return 'mobile.record-list'
  if (mustHave.includes('form')) return 'mobile.form-step'
  return 'mobile.home'
}

function inferAdminPattern(mustHave: readonly string[]): string {
  if (mustHave.includes('table') || mustHave.includes('filter')) return 'desktop.crud-table'
  if (mustHave.includes('form') || mustHave.includes('modal')) return 'desktop.settings'
  return 'desktop.dashboard'
}

/**
 * 按端形态生成一组默认页面，供读不到蓝图时兜底。
 * @param portal - 端形态。
 * @param t - 取词函数。
 * @returns 至少 4 个页面映射。
 */
export function buildDefaultTemplatePages(
  portal: TemplatePortalKind,
  t: Translate,
): readonly TemplatePageMapping[] {
  const page = (nameKey: MessageKey, pattern: string, kind: 'user' | 'admin' | 'single'): TemplatePageMapping => ({
    name: t(nameKey),
    pattern,
    portal: kind,
  })
  if (portal === 'desktop') {
    return [
      page('protoTpl.page.dashboard', 'desktop.dashboard', 'single'),
      page('protoTpl.page.dataTable', 'desktop.crud-table', 'single'),
      page('protoTpl.page.detail', 'desktop.master-detail', 'single'),
      page('protoTpl.page.settings', 'desktop.settings', 'single'),
    ]
  }
  if (portal === 'mobile') {
    return [
      page('protoTpl.page.home', 'mobile.home', 'single'),
      page('protoTpl.page.catalog', 'mobile.card-grid', 'single'),
      page('protoTpl.page.records', 'mobile.record-list', 'single'),
      page('protoTpl.page.profile', 'mobile.profile-grid', 'single'),
    ]
  }
  return [
    page('protoTpl.page.home', 'mobile.home', 'user'),
    page('protoTpl.page.catalog', 'mobile.card-grid', 'user'),
    page('protoTpl.page.records', 'mobile.record-list', 'user'),
    page('protoTpl.page.profile', 'mobile.profile-grid', 'user'),
    page('protoTpl.page.dashboard', 'desktop.dashboard', 'admin'),
    page('protoTpl.page.dataTable', 'desktop.crud-table', 'admin'),
  ]
}

/**
 * 把蓝图页面收窄到目标端形态。
 *
 * 纯手机只保留用户端/单端手机页，纯桌面只保留管理端/单端桌面页；双端保留全部。
 * 目标端完全抽不到可用页面时返回空数组，由调用方退回默认页面。
 * @param pages - 蓝图抽取的页面。
 * @param portal - 目标端形态。
 * @returns 符合端形态的页面。
 */
export function filterTemplatePagesForPortal(
  pages: readonly TemplatePageMapping[],
  portal: TemplatePortalKind,
): readonly TemplatePageMapping[] {
  if (portal === 'dual') {
    return pages.filter((page) => {
      if (page.pattern === 'custom') return true
      if (page.portal === 'user') return !page.pattern.startsWith('desktop.')
      if (page.portal === 'admin') return !page.pattern.startsWith('mobile.')
      // 双端模板的页面必须能归到某一端；单端页留给纯手机/纯桌面模板。
      return false
    })
  }
  if (portal === 'mobile') {
    return pages.filter(page => page.pattern === 'custom' || (page.portal !== 'admin' && !page.pattern.startsWith('desktop.')))
  }
  return pages.filter(page => page.pattern === 'custom' || (page.portal !== 'user' && !page.pattern.startsWith('mobile.')))
}

/**
 * 订阅本机模板变化的 React Hook。
 * @returns 当前最新的模板列表。
 */
export function usePrototypeTemplateState(): PrototypeTemplateState {
  const [state, setState] = useState<PrototypeTemplateState>(() => loadPrototypeTemplates())
  useEffect(() => {
    const sync = (): void => { setState(loadPrototypeTemplates()) }
    const onStorage = (event: StorageEvent): void => {
      if (event.key === null || event.key === PROTOTYPE_TEMPLATES_STORAGE_KEY) sync()
    }
    window.addEventListener(PROTOTYPE_TEMPLATES_CHANGED_EVENT, sync)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener(PROTOTYPE_TEMPLATES_CHANGED_EVENT, sync)
      window.removeEventListener('storage', onStorage)
    }
  }, [])
  return state
}

/**
 * 取内置模板的中文名称，供同名去重使用。
 * @param template - 模板。
 * @returns 模板名称。
 */
function templateNameZh(template: PrototypeTemplate): string {
  return templateName(template, (key, params) => translate('zh', key, params))
}
