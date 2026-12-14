/**
 * 素材库「页面母版」：10 套标准页面的元数据与实时换肤预览。
 *
 * 母版 id 与 `.spec/standards/ui-patterns-mobile.md`、`ui-patterns-desktop.md` 一一对应，
 * 蓝图里的 `pattern` 直接引用这些 id。预览只注入设计系统的令牌与共享积木，
 * 文案全部走词典键，不绑定任何具体行业。
 */

import type { MessageKey, Translate } from '../locale.ts'
import { SHARED_SPECIMEN_BASE_CSS, type DesignSystemThemeSource } from './libraries.ts'

/** 母版所属端。 */
export type PatternDevice = 'mobile' | 'desktop'

/** 母版在规划工作台里的功能分组。 */
export type PatternGroupId = 'home' | 'browse' | 'detail' | 'account' | 'free'

/** 规划工作台的分组顺序；`free` 只有自由排版一项。 */
export const PATTERN_GROUP_IDS: readonly PatternGroupId[] = ['home', 'browse', 'detail', 'account', 'free']

/** 一套页面母版的元数据。 */
export interface PrototypePagePattern {
  /** 蓝图 `pattern` 使用的稳定标识。 */
  readonly id: string
  readonly device: PatternDevice
  /** 名称词典键；云端单页模板用 {@link name} 直接存文本。 */
  readonly nameKey?: MessageKey
  /** 说明词典键；云端单页模板用 {@link description} 直接存文本。 */
  readonly descriptionKey?: MessageKey
  /** 云端单页模板的名称；与 {@link nameKey} 二选一。 */
  readonly name?: string
  /** 云端单页模板的说明；与 {@link descriptionKey} 二选一。 */
  readonly description?: string
  /** 规划工作台的筛选分组。 */
  readonly group: PatternGroupId
  /** 语义关键词；用于算页与搜索，中英文都收。 */
  readonly keywords: readonly string[]
  /** 云端单页模板的中性 HTML 骨架；内置母版不填，由预览模板生成。 */
  readonly html?: string
  /** 云端单页模板的来源资源；内置母版与本地新增为空。 */
  readonly cloudId?: string
  readonly cloudStatus?: 'draft' | 'published' | 'archived'
  readonly cloudRevision?: number
  /** 本机已安装的云端版本；`null` 表示尚未获取。内置母版为 undefined。 */
  readonly cloudInstalledRevision?: number | null
}

/** 手机端 6 套母版。 */
export const MOBILE_PAGE_PATTERNS: readonly PrototypePagePattern[] = [
  {
    id: 'mobile.home',
    device: 'mobile',
    nameKey: 'protoPattern.mobile.home.name',
    descriptionKey: 'protoPattern.mobile.home.desc',
    group: 'home',
    keywords: ['首页', '主页', '概览', '欢迎', '工作台', '仪表盘', 'home', 'dashboard', 'overview', 'portal'],
  },
  {
    id: 'mobile.card-grid',
    device: 'mobile',
    nameKey: 'protoPattern.mobile.cardGrid.name',
    descriptionKey: 'protoPattern.mobile.cardGrid.desc',
    group: 'browse',
    keywords: ['分类', '列表', '商品', '课程', '文章', '内容', '社区', '卡片', '浏览', '推荐', 'catalog', 'browse', 'grid', 'feed'],
  },
  {
    id: 'mobile.record-list',
    device: 'mobile',
    nameKey: 'protoPattern.mobile.recordList.name',
    descriptionKey: 'protoPattern.mobile.recordList.desc',
    group: 'browse',
    keywords: ['订单', '记录', '历史', '任务', '消息', '账单', '预约', '记录列表', 'record', 'list', 'orders', 'history', 'tasks'],
  },
  {
    id: 'mobile.profile-grid',
    device: 'mobile',
    nameKey: 'protoPattern.mobile.profileGrid.name',
    descriptionKey: 'protoPattern.mobile.profileGrid.desc',
    group: 'account',
    keywords: ['我的', '个人', '账户', '设置', '会员', '资料', 'profile', 'account', 'settings', 'me'],
  },
  {
    id: 'mobile.detail',
    device: 'mobile',
    nameKey: 'protoPattern.mobile.detail.name',
    descriptionKey: 'protoPattern.mobile.detail.desc',
    group: 'detail',
    keywords: ['详情', '详情页', '内容详情', '商品详情', 'detail', 'view', 'information'],
  },
  {
    id: 'mobile.form-step',
    device: 'mobile',
    nameKey: 'protoPattern.mobile.formStep.name',
    descriptionKey: 'protoPattern.mobile.formStep.desc',
    group: 'detail',
    keywords: ['表单', '填写', '预约', '注册', '发布', '新增', '编辑', '提交', 'form', 'step', 'create', 'edit', 'booking'],
  },
]

/** 桌面端 4 套母版。 */
export const DESKTOP_PAGE_PATTERNS: readonly PrototypePagePattern[] = [
  {
    id: 'desktop.dashboard',
    device: 'desktop',
    nameKey: 'protoPattern.desktop.dashboard.name',
    descriptionKey: 'protoPattern.desktop.dashboard.desc',
    group: 'home',
    keywords: ['看板', '仪表盘', '概览', '统计', '数据', '分析', '报表', 'dashboard', 'analytics', 'overview', 'metrics'],
  },
  {
    id: 'desktop.crud-table',
    device: 'desktop',
    nameKey: 'protoPattern.desktop.crudTable.name',
    descriptionKey: 'protoPattern.desktop.crudTable.desc',
    group: 'browse',
    keywords: ['管理', '列表', '审核', '订单', '用户', '商品', '表格', 'crud', 'table', 'admin', 'manage', 'records'],
  },
  {
    id: 'desktop.master-detail',
    device: 'desktop',
    nameKey: 'protoPattern.desktop.masterDetail.name',
    descriptionKey: 'protoPattern.desktop.masterDetail.desc',
    group: 'detail',
    keywords: ['详情', '审核', '工单', '审批', '处理', '主从', 'detail', 'review', 'approval', 'ticket'],
  },
  {
    id: 'desktop.settings',
    device: 'desktop',
    nameKey: 'protoPattern.desktop.settings.name',
    descriptionKey: 'protoPattern.desktop.settings.desc',
    group: 'account',
    keywords: ['设置', '配置', '参数', '权限', '系统', 'setting', 'config', 'preferences', 'permission'],
  },
]

/** 全部母版；顺序即预览列表顺序。 */
export const PROTOTYPE_PAGE_PATTERNS: readonly PrototypePagePattern[] = [
  ...MOBILE_PAGE_PATTERNS,
  ...DESKTOP_PAGE_PATTERNS,
]

/**
 * 取某一端的母版列表。
 * @param device - 端。
 * @returns 该端母版；未知端返回空数组。
 */
export function pagePatternsOf(device: string): readonly PrototypePagePattern[] {
  if (device === 'mobile') return MOBILE_PAGE_PATTERNS
  if (device === 'desktop') return DESKTOP_PAGE_PATTERNS
  return []
}

/**
 * 判定标识是不是已登记的母版。
 * @param id - 来自界面或蓝图的标识。
 * @returns 已登记时为 true。
 */
export function isPagePatternId(id: string): boolean {
  return PROTOTYPE_PAGE_PATTERNS.some(pattern => pattern.id === id)
}

/**
 * 取母版展示名：内置母版走词典键，云端单页模板用自带文本。
 * @param pattern - 母版元数据。
 * @param t - 取词函数。
 * @returns 可直接展示的名称。
 */
export function pagePatternName(pattern: PrototypePagePattern, t: Translate): string {
  if (pattern.name !== undefined && pattern.name.trim() !== '') return pattern.name
  return pattern.nameKey === undefined ? pattern.id : t(pattern.nameKey)
}

/**
 * 取母版说明：内置母版走词典键，云端单页模板用自带文本。
 * @param pattern - 母版元数据。
 * @param t - 取词函数。
 * @returns 可直接展示的说明；没有说明时为空串。
 */
export function pagePatternDescription(pattern: PrototypePagePattern, t: Translate): string {
  if (pattern.description !== undefined && pattern.description.trim() !== '') return pattern.description
  return pattern.descriptionKey === undefined ? '' : t(pattern.descriptionKey)
}

/**
 * 把云端单页模板并入母版清单：同 id 覆盖，新 id 追加到末尾。
 * @param base - 以内置母版为底的清单。
 * @param cloud - 云端单页模板。
 * @returns 合并后的清单，顺序稳定。
 */
export function mergePagePatterns(
  base: readonly PrototypePagePattern[],
  cloud: readonly PrototypePagePattern[],
): readonly PrototypePagePattern[] {
  const merged = new Map(base.map(pattern => [pattern.id, pattern] as const))
  for (const pattern of cloud) merged.set(pattern.id, pattern)
  return [...merged.values()]
}

/**
 * 判断母版是否命中搜索词；名称、说明、标识与语义关键词都参与匹配。
 * @param pattern - 母版元数据。
 * @param t - 取词函数，用于把名称与说明展开成可搜索文本。
 * @param query - 搜索词；空串表示全部命中。
 * @returns 命中时为 true。
 */
export function patternMatchesQuery(pattern: PrototypePagePattern, t: Translate, query: string): boolean {
  const needle = query.trim().toLowerCase()
  if (needle === '') return true
  const haystack = [
    pattern.id,
    pagePatternName(pattern, t),
    pagePatternDescription(pattern, t),
    ...pattern.keywords,
  ].join(' ').toLowerCase()
  return haystack.includes(needle)
}

/** 母版预览的演示文案；只用于预览画布，不写进生产页面。 */
interface PatternCopy {
  readonly app: string
  readonly nav: readonly string[]
  readonly heroWelcome: string
  readonly heroValue: string
  readonly heroSubtitle: string
  readonly kpis: readonly string[]
  readonly kpiHint: string
  readonly quickAccess: string
  readonly entries: readonly string[]
  readonly pending: string
  readonly recent: string
  readonly basic: string
  readonly advanced: string
  readonly detailSection: string
  readonly tabs: readonly string[]
  readonly steps: readonly string[]
  readonly cardTitle: string
  readonly cardMeta: string
  readonly status: string
  readonly recordTitle: string
  readonly recordMeta: string
  readonly recordTime: string
  readonly statusNormal: string
  readonly statusDone: string
  readonly statusPending: string
  readonly fieldOwner: string
  readonly fieldUpdated: string
  readonly fieldStatus: string
  readonly fieldValue: string
  readonly fieldNumber: string
  readonly fieldName: string
  readonly tableAction: string
  readonly actionCreate: string
  readonly actionFilter: string
  readonly actionEdit: string
  readonly actionView: string
  readonly actionSubmit: string
  readonly actionSave: string
  readonly actionReset: string
  readonly actionProcess: string
  readonly searchPlaceholder: string
  readonly filterPlaceholder: string
  readonly settings: readonly string[]
  readonly formLabel: string
  readonly formLabel2: string
  readonly formHint: string
  readonly detailTitle: string
  readonly masterSummary: string
  readonly trend: string
  readonly todo: string
  readonly adminRole: string
  readonly sheetTitle: string
  readonly sheetSubtitle: string
  readonly sheetPrimary: string
  readonly sheetSecondary: string
}

/**
 * 取预览用演示文案；全部来自界面词典。
 * @param t - 取词函数。
 * @returns 一组可直接嵌入预览的文案。
 */
function patternCopy(t: Translate): PatternCopy {
  return {
    app: t('protoPattern.app.name'),
    nav: [
      t('protoPattern.nav.home'),
      t('protoPattern.nav.browse'),
      t('protoPattern.nav.records'),
      t('protoPattern.nav.profile'),
    ],
    heroWelcome: t('protoPattern.hero.welcome'),
    heroValue: t('protoPattern.hero.balance'),
    heroSubtitle: t('protoPattern.hero.subtitle'),
    kpis: [
      t('protoPattern.kpi.one'),
      t('protoPattern.kpi.two'),
      t('protoPattern.kpi.three'),
      t('protoPattern.kpi.four'),
    ],
    kpiHint: t('protoPattern.kpi.hint'),
    quickAccess: t('protoPattern.section.services'),
    entries: [
      t('protoPattern.entry.orders'),
      t('protoPattern.entry.records'),
      t('protoPattern.entry.reports'),
      t('protoPattern.entry.team'),
      t('protoPattern.entry.address'),
      t('protoPattern.entry.account'),
      t('protoPattern.entry.security'),
      t('protoPattern.entry.support'),
    ],
    pending: t('protoPattern.section.pending'),
    recent: t('protoPattern.section.recent'),
    basic: t('protoPattern.section.basic'),
    advanced: t('protoPattern.section.advanced'),
    detailSection: t('protoPattern.section.detail'),
    tabs: [t('protoPattern.tab.all'), t('protoPattern.tab.one'), t('protoPattern.tab.two')],
    steps: [t('protoPattern.tab.step1'), t('protoPattern.tab.step2')],
    cardTitle: t('protoPattern.card.title'),
    cardMeta: t('protoPattern.card.meta'),
    status: t('protoPattern.card.status'),
    recordTitle: t('protoPattern.record.title'),
    recordMeta: t('protoPattern.record.meta'),
    recordTime: t('protoPattern.record.time'),
    statusNormal: t('protoPattern.status.normal'),
    statusDone: t('protoPattern.status.done'),
    statusPending: t('protoPattern.status.pending'),
    fieldOwner: t('protoPattern.field.owner'),
    fieldUpdated: t('protoPattern.field.updated'),
    fieldStatus: t('protoPattern.field.status'),
    fieldValue: t('protoPattern.field.value'),
    fieldNumber: t('protoPattern.field.number'),
    fieldName: t('protoPattern.field.name'),
    tableAction: t('protoPattern.table.action'),
    actionCreate: t('protoPattern.action.create'),
    actionFilter: t('protoPattern.action.filter'),
    actionEdit: t('protoPattern.action.edit'),
    actionView: t('protoPattern.action.view'),
    actionSubmit: t('protoPattern.action.submit'),
    actionSave: t('protoPattern.action.save'),
    actionReset: t('protoPattern.action.reset'),
    actionProcess: t('protoPattern.action.process'),
    searchPlaceholder: t('protoPattern.search.placeholder'),
    filterPlaceholder: t('protoPattern.filter.placeholder'),
    settings: [
      t('protoPattern.setting.notifications'),
      t('protoPattern.setting.theme'),
      t('protoPattern.setting.language'),
      t('protoPattern.setting.about'),
    ],
    formLabel: t('protoPattern.form.label'),
    formLabel2: t('protoPattern.form.label2'),
    formHint: t('protoPattern.form.hint'),
    detailTitle: t('protoPattern.detail.title'),
    masterSummary: t('protoPattern.master.summary'),
    trend: t('protoPattern.dashboard.trend'),
    todo: t('protoPattern.dashboard.todo'),
    adminRole: t('protoPattern.role.admin'),
    sheetTitle: t('protoPattern.sheet.title'),
    sheetSubtitle: t('protoPattern.sheet.subtitle'),
    sheetPrimary: t('protoPattern.sheet.primary'),
    sheetSecondary: t('protoPattern.sheet.secondary'),
  }
}

/** 预览内联线性图标路径；只用 currentColor，随主题与主色变化。 */
const PREVIEW_ICON_PATHS = {
  home: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5.5 9.5V21h13V9.5"/>',
  grid: '<rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/>',
  receipt: '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2Z"/><path d="M9 8h6M9 12h6"/>',
  user: '<circle cx="12" cy="8" r="3.2"/><path d="M5.5 20a6.5 6.5 0 0 1 13 0"/>',
  bag: '<path d="M5.5 8h13l1 12h-15Z"/><path d="M9 8a3 3 0 0 1 6 0"/>',
  file: '<path d="M7 3h7l4 4v14H7Z"/><path d="M14 3v4h4M10 12h5M10 16h5"/>',
  chart: '<path d="M4 20V4M4 20h16"/><rect x="7" y="12" width="3" height="5"/><rect x="12" y="8" width="3" height="9"/><rect x="17" y="5" width="3" height="12"/>',
  users: '<circle cx="9" cy="8" r="3"/><path d="M3.5 19a5.5 5.5 0 0 1 11 0"/><path d="M16 5.5a3 3 0 0 1 0 5.6"/><path d="M17 14a5 5 0 0 1 3.5 5"/>',
  pin: '<path d="M12 21s7-6.2 7-11a7 7 0 1 0-14 0c0 4.8 7 11 7 11Z"/><circle cx="12" cy="10" r="2.5"/>',
  shield: '<path d="M12 3 5 6v5c0 4.5 3 8 7 10 4-2 7-5.5 7-10V6Z"/><path d="m9 12 2 2 4-4"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.2 2.4c-.7.3-.7 1-.7 1.6"/><circle cx="12" cy="17" r=".8"/>',
  bell: '<path d="M6 9a6 6 0 0 1 12 0c0 5 2 6 2 6H4s2-1 2-6Z"/><path d="M10 19a2 2 0 0 0 4 0"/>',
  palette: '<path d="M12 3a9 9 0 1 0 0 18h1.5a2 2 0 0 0 0-4H12a2 2 0 0 1 0-4h4a4 4 0 0 0 4-4c0-3.3-3.6-6-8-6Z"/><circle cx="8" cy="9" r="1"/><circle cx="12" cy="6.5" r="1"/><circle cx="16" cy="8" r="1"/>',
  table: '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M3.5 9.5h17M9 9.5v10"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5Z"/><path d="m3 12 9 5 9-5"/><path d="m3 16 9 5 9-5"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M12 3v2.2M12 18.8V21M3 12h2.2M18.8 12H21M5.6 5.6l1.6 1.6M16.8 16.8l1.6 1.6M18.4 5.6l-1.6 1.6M7.2 16.8l-1.6 1.6"/>',
} as const

/** 图标标识。 */
type PreviewIconName = keyof typeof PREVIEW_ICON_PATHS

/** 宫格入口图标顺序：订单、记录、报表、团队、地址、账号、安全、支持。 */
const ENTRY_ICONS: readonly PreviewIconName[] = ['bag', 'file', 'chart', 'users', 'pin', 'user', 'shield', 'help']

/** 底部导航图标顺序：首页、分类、记录、我的。 */
const TAB_ICONS: readonly PreviewIconName[] = ['home', 'grid', 'receipt', 'user']

/** 桌面侧栏导航图标顺序：工作台、数据表、主从详情、设置。 */
const DESKTOP_NAV_ICONS: readonly PreviewIconName[] = ['chart', 'table', 'layers', 'settings']

/**
 * 渲染一枚 16px 内联线性图标；不引外链，颜色跟随当前文字。
 * @param name - 图标标识。
 * @returns 可嵌入预览骨架的 SVG。
 */
function previewIcon(name: PreviewIconName): string {
  return `<svg class="ui-icon-svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PREVIEW_ICON_PATHS[name]}</svg>`
}

/** 手机端底部导航。 */
function mobileTabBar(copy: PatternCopy, active: number): string {
  return `<nav class="preview-tabbar">${copy.nav.map((label, index) => (
    `<button class="preview-tab${index === active ? ' is-active' : ''}" type="button"><span class="preview-tab-dot">${previewIcon(TAB_ICONS[index] ?? 'home')}</span><span>${label}</span></button>`
  )).join('')}</nav>`
}

/** 通用四列图标宫格。 */
function iconGrid(copy: PatternCopy, count: number): string {
  return `<div class="ui-icon-grid">${copy.entries.slice(0, count).map((label, index) => (
    `<button class="ui-icon-tile" type="button"><span class="ui-icon-badge">${previewIcon(ENTRY_ICONS[index] ?? 'grid')}</span><span class="ui-icon-label">${label}</span></button>`
  )).join('')}</div>`
}

/** 双列媒体卡片。 */
function mediaCards(copy: PatternCopy, count: number, withSheet: boolean): string {
  return `<section class="ui-card-grid-2">${Array.from({ length: count }, (_unused, index) => `
    <article class="ui-media-card">
      <div class="ui-media-cover">${String(index + 1)}</div>
      <div class="ui-media-body">
        <strong class="ui-media-title">${copy.cardTitle}</strong>
        <div class="ui-media-meta"><span>${copy.cardMeta}</span><span class="ui-chip ui-chip-accent">${copy.status}</span></div>
        ${withSheet
          ? `<button class="ui-btn ui-btn-primary" type="button" data-open-sheet>${copy.actionProcess}</button>`
          : `<button class="ui-btn ui-btn-secondary" type="button">${copy.actionView}</button>`}
      </div>
    </article>`).join('')}</section>`
}

/** 记录卡片列表。 */
function recordCards(copy: PatternCopy, count: number): string {
  const statuses = [copy.statusDone, copy.statusPending, copy.statusNormal]
  return `<section class="ui-record-list">${Array.from({ length: count }, (_unused, index) => `
    <article class="ui-record-card">
      <div class="ui-record-top"><strong>${copy.recordTitle}</strong><span class="ui-chip">${statuses[index % statuses.length] ?? copy.statusNormal}</span></div>
      <div class="ui-record-sub"><span>${copy.recordMeta}</span><span>${copy.recordTime}</span></div>
    </article>`).join('')}</section>`
}

/** 二级分类 Tab。 */
function subTabs(copy: PatternCopy, active = 0): string {
  return `<nav class="ui-subtabs">${copy.tabs.map((label, index) => (
    `<button class="ui-subtab${index === active ? ' is-active' : ''}" type="button">${label}</button>`
  )).join('')}</nav>`
}

/** 手机端页面骨架。 */
function mobileScreen(content: string, copy: PatternCopy, activeTab: number): string {
  return `<div class="preview-mobile"><div class="preview-mobile-body">${content}</div>${mobileTabBar(copy, activeTab)}</div>`
}

/** 手机端母版正文。 */
function mobilePatternBody(patternId: string, copy: PatternCopy): string {
  if (patternId === 'mobile.card-grid') {
    return `${subTabs(copy)}${mediaCards(copy, 4, true)}`
  }
  if (patternId === 'mobile.record-list') {
    return `${subTabs(copy)}${recordCards(copy, 4)}`
  }
  if (patternId === 'mobile.profile-grid') {
    return `<header class="ui-hero-card">
      <span class="ui-hero-eyebrow">${copy.heroWelcome}</span>
      <strong class="ui-hero-title">${copy.app}</strong>
      <div class="ui-kpi-strip">
        <div class="ui-kpi"><strong class="ui-kpi-value">128</strong><span class="ui-kpi-label">${copy.kpis[0]}</span></div>
        <div class="ui-kpi"><strong class="ui-kpi-value">36</strong><span class="ui-kpi-label">${copy.kpis[1]}</span></div>
        <div class="ui-kpi"><strong class="ui-kpi-value">12</strong><span class="ui-kpi-label">${copy.kpis[2]}</span></div>
      </div>
    </header>
    <section class="ui-card">
      <h3 class="ui-card-title">${copy.quickAccess}</h3>
      ${iconGrid(copy, 8)}
      <button class="ui-btn ui-btn-primary" type="button" data-open-sheet>${copy.actionProcess}</button>
    </section>
    <section class="ui-card">
      <div class="ui-setting-list">
        <button class="ui-setting-row" type="button"><span class="ui-setting-left"><span class="ui-icon-badge">${previewIcon('bell')}</span><span>${copy.settings[0]}</span></span><span class="ui-setting-value">›</span></button>
        <button class="ui-setting-row" type="button"><span class="ui-setting-left"><span class="ui-icon-badge">${previewIcon('palette')}</span><span>${copy.settings[1]}</span></span><span class="ui-setting-value">›</span></button>
      </div>
    </section>`
  }
  if (patternId === 'mobile.detail') {
    return `<div class="ui-media-cover">1</div>
      <section class="ui-card">
        <div class="ui-media-meta"><strong class="ui-media-title">${copy.detailTitle}</strong><span class="ui-chip ui-chip-accent">${copy.statusNormal}</span></div>
        <div class="ui-kv-row"><span>${copy.fieldOwner}</span><span>${copy.cardMeta}</span></div>
        <div class="ui-kv-row"><span>${copy.fieldStatus}</span><span>${copy.statusDone}</span></div>
        <div class="ui-kv-row"><span>${copy.fieldUpdated}</span><span>${copy.recordTime}</span></div>
      </section>
      <button class="ui-btn ui-btn-primary" type="button" data-open-sheet>${copy.actionProcess}</button>`
  }
  if (patternId === 'mobile.form-step') {
    return `<nav class="ui-subtabs">${copy.steps.map((label, index) => (
      `<button class="ui-subtab${index === 0 ? ' is-active' : ''}" type="button">${label}</button>`
    )).join('')}</nav>
    <form class="ui-card" onsubmit="return false">
      <div class="ui-form-group">
        <label class="ui-form-label" for="preview-a">${copy.formLabel}</label>
        <input class="ui-input" id="preview-a" name="preview-a" />
        <span class="ui-form-hint">${copy.formHint}</span>
      </div>
      <div class="ui-form-group">
        <label class="ui-form-label" for="preview-b">${copy.formLabel2}</label>
        <input class="ui-input" id="preview-b" name="preview-b" />
      </div>
      <button class="ui-btn ui-btn-primary" type="submit">${copy.actionSubmit}</button>
    </form>`
  }
  return `<header class="ui-hero-card">
      <span class="ui-hero-eyebrow">${copy.heroWelcome}</span>
      <strong class="ui-hero-value">${copy.heroValue}</strong>
      <div class="ui-kpi-strip">
        <div class="ui-kpi"><strong class="ui-kpi-value">128</strong><span class="ui-kpi-label">${copy.kpis[0]}</span></div>
        <div class="ui-kpi"><strong class="ui-kpi-value">36</strong><span class="ui-kpi-label">${copy.kpis[1]}</span></div>
        <div class="ui-kpi"><strong class="ui-kpi-value">12</strong><span class="ui-kpi-label">${copy.kpis[2]}</span></div>
      </div>
    </header>
    <section class="ui-card">
      <h3 class="ui-card-title">${copy.quickAccess}</h3>
      ${iconGrid(copy, 4)}
    </section>
    ${subTabs(copy)}
    ${mediaCards(copy, 2, false)}`
}

/** 桌面端母版正文。 */
function desktopPatternBody(patternId: string, copy: PatternCopy): string {
  if (patternId === 'desktop.crud-table') {
    return `<div class="preview-toolbar">
        <input class="ui-input" placeholder="${copy.searchPlaceholder}" aria-label="${copy.searchPlaceholder}" />
        <button class="ui-btn ui-btn-secondary" type="button">${copy.actionFilter}</button>
        <button class="ui-btn ui-btn-primary" type="button" data-open-modal>${copy.actionCreate}</button>
      </div>
      <section class="ui-card">
        <table class="ui-table">
          <thead><tr><th>${copy.fieldNumber}</th><th>${copy.fieldName}</th><th>${copy.fieldOwner}</th><th>${copy.fieldStatus}</th><th>${copy.tableAction}</th></tr></thead>
          <tbody>${[0, 1, 2].map(index => `<tr>
            <td>#${String(1001 + index)}</td>
            <td>${copy.cardTitle}</td>
            <td>${copy.cardMeta}</td>
            <td><span class="ui-chip ui-chip-success">${copy.statusNormal}</span></td>
            <td><button class="ui-btn ui-btn-secondary" type="button" data-open-modal>${copy.actionEdit}</button></td>
          </tr>`).join('')}</tbody>
        </table>
      </section>`
  }
  if (patternId === 'desktop.master-detail') {
    return `<div class="preview-master-detail">
        <aside class="ui-record-list">${recordCards(copy, 3)}</aside>
        <section class="ui-card">
          <h3 class="ui-card-title"><span>${copy.detailTitle}</span><button class="ui-btn ui-btn-primary" type="button" data-open-modal>${copy.actionProcess}</button></h3>
          <div class="ui-kv-row"><span>${copy.fieldOwner}</span><span>${copy.cardMeta}</span></div>
          <div class="ui-kv-row"><span>${copy.fieldStatus}</span><span>${copy.statusPending}</span></div>
          <div class="ui-kv-row"><span>${copy.fieldUpdated}</span><span>${copy.recordTime}</span></div>
          <div class="ui-kv-row"><span>${copy.fieldValue}</span><span>${copy.masterSummary}</span></div>
        </section>
      </div>`
  }
  if (patternId === 'desktop.settings') {
    return `<section class="ui-card">
        <h3 class="ui-card-title">${copy.basic}</h3>
        <div class="ui-form-row">
          <div class="ui-form-group">
            <label class="ui-form-label" for="preview-setting-a">${copy.formLabel}</label>
            <input class="ui-input" id="preview-setting-a" name="preview-setting-a" value="${copy.fieldValue}" />
            <span class="ui-form-hint">${copy.formHint}</span>
          </div>
          <div class="ui-form-group">
            <label class="ui-form-label" for="preview-setting-b">${copy.formLabel2}</label>
            <input class="ui-input" id="preview-setting-b" name="preview-setting-b" value="${copy.fieldValue}" />
          </div>
        </div>
      </section>
      <section class="ui-card">
        <h3 class="ui-card-title">${copy.advanced}</h3>
        <div class="ui-setting-list">
          <div class="ui-setting-row"><span class="ui-setting-left">${copy.settings[0]}</span><button class="ui-switch" type="button" aria-label="${copy.settings[0]}"></button></div>
          <div class="ui-setting-row"><span class="ui-setting-left">${copy.settings[1]}</span><span class="ui-setting-value">${copy.settings[2]}</span></div>
        </div>
      </section>
      <footer class="preview-footer">
        <button class="ui-btn ui-btn-secondary" type="button">${copy.actionReset}</button>
        <button class="ui-btn ui-btn-primary" type="button">${copy.actionSave}</button>
      </footer>`
  }
  return `<div class="preview-kpi-grid">${copy.kpis.map((label, index) => `
      <article class="ui-card">
        <span class="ui-kpi-label">${label}</span>
        <strong class="ui-kpi-value">${String(1280 + index * 360)}</strong>
        <span class="ui-muted">${copy.kpiHint}</span>
      </article>`).join('')}</div>
    <section class="ui-card">
      <h3 class="ui-card-title"><span>${copy.todo}</span><span class="ui-muted">${copy.trend}</span></h3>
      <table class="ui-table">
        <thead><tr><th>${copy.fieldNumber}</th><th>${copy.fieldName}</th><th>${copy.fieldOwner}</th><th>${copy.fieldStatus}</th><th>${copy.tableAction}</th></tr></thead>
        <tbody>${[0, 1, 2].map(index => `<tr>
          <td>#${String(2001 + index)}</td>
          <td>${copy.cardTitle}</td>
          <td>${copy.cardMeta}</td>
          <td><span class="ui-chip ui-chip-warning">${copy.statusPending}</span></td>
          <td><button class="ui-btn ui-btn-secondary" type="button" data-open-modal>${copy.actionView}</button></td>
        </tr>`).join('')}</tbody>
      </table>
    </section>`
}

/** 桌面端侧边导航。 */
function desktopNav(copy: PatternCopy, active: string): string {
  const items = [
    { id: 'desktop.dashboard', label: copy.nav[0] ?? copy.app },
    { id: 'desktop.crud-table', label: copy.nav[1] ?? copy.app },
    { id: 'desktop.master-detail', label: copy.nav[2] ?? copy.app },
    { id: 'desktop.settings', label: copy.nav[3] ?? copy.app },
  ]
  return `<aside class="preview-side">
      <div class="preview-brand">${copy.app}</div>
      ${items.map((item, index) => `<div class="preview-nav${item.id === active ? ' is-active' : ''}">${previewIcon(DESKTOP_NAV_ICONS[index] ?? 'grid')}<span>${item.label}</span></div>`).join('')}
    </aside>`
}

/** 画布浮层文案与内容；多页 Studio 与单页预览共用。 */
export interface PatternOverlayOptions {
  readonly title: string
  readonly subtitle: string
  readonly bodyHtml: string
  readonly primaryLabel: string
  readonly secondaryLabel: string
  readonly closeLabel: string
  readonly toastLabel: string
  /** 确认弹窗标题；状态演练的 Modal 用它。 */
  readonly confirmTitle: string
  readonly confirmSubtitle: string
  readonly confirmPrimary: string
  readonly confirmSecondary: string
  /** 提交中的 Loading 文案。 */
  readonly loadingLabel: string
  /** 四态提示文案；`success` / `error` / `warning` / `info`。 */
  readonly toastSuccess: string
  readonly toastError: string
  readonly toastWarning: string
  readonly toastInfo: string
  /** 状态演练按钮与还原按钮的文案。 */
  readonly drillLabel: string
  readonly restoreLabel: string
}

/**
 * 生成一份可直接传给画布浮层的演示内容；全部文案来自词典。
 * @param t - 取词函数。
 * @returns 抽屉与弹窗共用的浮层选项。
 */
export function patternOverlayOptions(t: Translate): PatternOverlayOptions {
  const copy = patternCopy(t)
  return {
    title: copy.sheetTitle,
    subtitle: copy.sheetSubtitle,
    bodyHtml: `<div class="ui-form-group"><label class="ui-form-label">${copy.formLabel}</label><input class="ui-input" name="demo-field" /><span class="ui-form-hint">${copy.formHint}</span></div>`,
    primaryLabel: copy.sheetPrimary,
    secondaryLabel: copy.sheetSecondary,
    closeLabel: t('protoLib.modalClose'),
    toastLabel: t('protoPattern.sheet.done'),
    confirmTitle: t('protoPattern.overlay.confirmTitle'),
    confirmSubtitle: t('protoPattern.overlay.confirmSubtitle'),
    confirmPrimary: t('protoPattern.overlay.confirmPrimary'),
    confirmSecondary: t('protoPattern.overlay.confirmSecondary'),
    loadingLabel: t('protoPattern.overlay.loading'),
    toastSuccess: t('protoPattern.toast.success'),
    toastError: t('protoPattern.toast.error'),
    toastWarning: t('protoPattern.toast.warning'),
    toastInfo: t('protoPattern.toast.info'),
    drillLabel: t('protoPattern.overlay.drill'),
    restoreLabel: t('protoPattern.overlay.restore'),
  }
}

/**
 * 画布浮层运行时：抽屉/弹窗、提交 Loading 与成功 Toast。
 *
 * 只注册全局打开函数与 Esc 关闭，不绑定业务点击；调用方（单页预览或多页 Studio）
 * 自己决定在什么条件下委托 `[data-open-sheet]` / `[data-open-modal]`。
 * 挂了 `data-active-page` 的多页画布会把浮层挂进当前手机框或宽屏画框，不越出设备边界。
 * @returns 可内联进画布文档的脚本源码。
 */
export function buildPatternOverlayScript(): string {
  return `(function () {
  var overlay = null
  var toast = null
  var toastTimer = null
  function closeOverlay() {
    if (overlay !== null && overlay.parentNode !== null) overlay.parentNode.removeChild(overlay)
    overlay = null
  }
  function frameFor(kind) {
    var active = document.body.getAttribute('data-active-page')
    if (active === null || active === '') return null
    var section = document.querySelector('.lcoder-tpl-page[data-tpl-page-id="' + active + '"]')
    if (section === null) return null
    return section.querySelector(kind === 'sheet' ? '.lcoder-phone' : '.lcoder-desktop')
  }
  function mountFor(kind) {
    var frame = frameFor(kind)
    return frame === null ? document.body : frame
  }
  function showToast(label, variant) {
    if (toast !== null && toast.parentNode !== null) toast.parentNode.removeChild(toast)
    if (toastTimer !== null) window.clearTimeout(toastTimer)
    var tone = variant === 'success' || variant === 'error' || variant === 'warning' ? variant : 'info'
    toast = document.createElement('div')
    toast.className = 'specimen-toast lcoder-overlay-toast'
    toast.setAttribute('data-variant', tone)
    var icon = document.createElement('span')
    icon.className = 'specimen-toast-icon'
    icon.textContent = tone === 'success' ? '✓' : tone === 'info' ? 'i' : '!'
    var text = document.createElement('span')
    text.textContent = label || ''
    toast.appendChild(icon)
    toast.appendChild(text)
    mountFor('sheet').appendChild(toast)
    toastTimer = window.setTimeout(function () {
      if (toast !== null && toast.parentNode !== null) toast.parentNode.removeChild(toast)
      toast = null
      toastTimer = null
    }, 1800)
  }
  function closeToast() {
    if (toast !== null && toast.parentNode !== null) toast.parentNode.removeChild(toast)
    if (toastTimer !== null) window.clearTimeout(toastTimer)
    toast = null
    toastTimer = null
  }
  function button(label, variant, onClick) {
    var node = document.createElement('button')
    node.type = 'button'
    node.className = 'ui-btn ui-btn-' + variant
    node.textContent = label
    node.addEventListener('click', onClick)
    return node
  }
  function submit(primary, settings) {
    if (primary.getAttribute('data-loading') === 'true') return
    primary.setAttribute('data-loading', 'true')
    primary.disabled = true
    var spinner = document.createElement('span')
    spinner.className = 'spinner'
    primary.insertBefore(spinner, primary.firstChild)
    window.setTimeout(function () {
      closeOverlay()
      // 确认后的闭环：先铺提交中骨架，再以成功提示收尾；画布未定义骨架样式时只留成功提示。
      document.body.setAttribute('data-preview-state', 'loading')
      window.setTimeout(function () {
        if (document.body.getAttribute('data-preview-state') === 'loading') {
          document.body.removeAttribute('data-preview-state')
        }
        showToast(settings.toastLabel || '', 'success')
      }, 600)
    }, 500)
  }
  function openOverlay(kind, options) {
    closeOverlay()
    var settings = options || {}
    var host = mountFor(kind)
    var backdrop = document.createElement('div')
    backdrop.className = 'lcoder-overlay-backdrop'
    backdrop.setAttribute('data-kind', kind)
    backdrop.setAttribute('data-scope', host === document.body ? 'viewport' : 'frame')
    backdrop.addEventListener('click', function (event) {
      if (event.target === backdrop) closeOverlay()
    })
    var panel = document.createElement('div')
    panel.className = 'lcoder-overlay-panel'
    panel.setAttribute('data-kind', kind)
    var head = document.createElement('div')
    head.className = 'lcoder-overlay-head'
    var titles = document.createElement('div')
    var title = document.createElement('div')
    title.className = 'lcoder-overlay-title'
    title.textContent = settings.title || ''
    titles.appendChild(title)
    if (settings.subtitle) {
      var subtitle = document.createElement('div')
      subtitle.className = 'lcoder-overlay-subtitle'
      subtitle.textContent = settings.subtitle
      titles.appendChild(subtitle)
    }
    var close = document.createElement('button')
    close.type = 'button'
    close.className = 'lcoder-overlay-close'
    close.setAttribute('aria-label', settings.closeLabel || settings.title || '')
    close.textContent = '×'
    close.addEventListener('click', closeOverlay)
    head.appendChild(titles)
    head.appendChild(close)
    var body = document.createElement('div')
    body.className = 'lcoder-overlay-body'
    body.innerHTML = settings.bodyHtml || ''
    var foot = document.createElement('div')
    foot.className = 'lcoder-overlay-foot'
    if (settings.secondaryLabel) foot.appendChild(button(settings.secondaryLabel, 'secondary', closeOverlay))
    if (settings.primaryLabel) {
      var primary = button(settings.primaryLabel, 'primary', function () {})
      primary.addEventListener('click', function () { submit(primary, settings) })
      foot.appendChild(primary)
    }
    panel.appendChild(head)
    panel.appendChild(body)
    if (foot.children.length > 0) panel.appendChild(foot)
    backdrop.appendChild(panel)
    host.appendChild(backdrop)
    overlay = backdrop
  }
  window.__lcoderOpenSheet = function (options) { openOverlay('sheet', options) }
  window.__lcoderOpenModal = function (options) { openOverlay('modal', options) }
  window.__lcoderCloseOverlay = closeOverlay
  window.__lcoderShowToast = showToast
  window.__lcoderCloseToast = closeToast
  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && overlay !== null) closeOverlay()
  })
})()`
}

/** 预览专属布局与宿主弹窗样式；颜色全部引用设计令牌。 */
export const PATTERN_PREVIEW_CSS = `body { padding: 0; margin: 0; background: var(--bg-canvas); }
.preview-mobile { display: flex; flex-direction: column; min-height: 100vh; background: var(--bg-canvas); }
.preview-mobile-body { flex: 1 1 auto; display: flex; flex-direction: column; gap: 12px; padding: 12px 14px 18px; overflow-y: auto; scrollbar-width: none; -ms-overflow-style: none; }
.preview-mobile-body > * { flex-shrink: 0; }
.preview-mobile-body::-webkit-scrollbar { display: none; }
.preview-tabbar {
  display: grid; grid-template-columns: repeat(4, 1fr); align-items: center; flex: 0 0 56px;
  border-top: var(--border-width, 1px) solid var(--border); background: var(--bg-surface);
}
.preview-tab {
  display: flex; flex-direction: column; align-items: center; gap: 3px;
  min-height: 44px; padding: 6px 0; border: 0; background: transparent;
  color: var(--fg-muted); font: inherit; font-size: 10.5px; cursor: pointer;
}
.preview-tab.is-active { color: var(--accent); font-weight: 600; }
.preview-tab-dot { display: grid; place-items: center; width: 18px; height: 18px; color: var(--fg-muted); background: transparent; }
.preview-tab.is-active .preview-tab-dot { color: inherit; }
.preview-desktop { display: flex; min-height: 100vh; background: var(--bg-canvas); }
.preview-side {
  display: flex; flex-direction: column; gap: 4px; flex: 0 0 200px;
  padding: 16px 10px; background: var(--bg-surface);
  border-right: var(--border-width, 1px) solid var(--border);
}
.preview-brand { padding: 4px 10px 14px; color: var(--fg); font-size: 14px; font-weight: 700; }
.preview-nav { display: flex; align-items: center; gap: 8px; padding: 9px 10px; border-radius: var(--radius-control); color: var(--fg-secondary); font-size: 12.5px; }
.preview-nav .ui-icon-svg { flex: 0 0 auto; }
.preview-nav.is-active { background: var(--accent-soft); color: var(--accent); font-weight: 600; }
.preview-main { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; }
.preview-top {
  display: flex; align-items: center; justify-content: space-between; flex: 0 0 52px;
  padding: 0 20px; border-bottom: var(--border-width, 1px) solid var(--border); background: var(--bg-surface);
}
.preview-top-title { color: var(--fg); font-size: 14px; font-weight: 600; }
.preview-top-role { color: var(--fg-muted); font-size: 12px; }
.preview-content { display: flex; flex-direction: column; gap: 14px; padding: 18px 20px 24px; overflow-y: auto; }
.preview-toolbar { display: flex; align-items: center; gap: 8px; }
.preview-toolbar .ui-input { width: 240px; }
.preview-kpi-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
.preview-kpi-grid .ui-card { padding: 14px 16px; gap: 4px; }
.preview-master-detail { display: grid; grid-template-columns: 300px minmax(0, 1fr); gap: 14px; align-items: start; }
.preview-master-detail .ui-record-card { width: 100%; text-align: left; font: inherit; color: inherit; cursor: pointer; }
.preview-footer { display: flex; justify-content: flex-end; gap: 8px; }
.lcoder-overlay-backdrop {
  position: fixed; inset: 0; z-index: 30; background: rgba(15, 23, 42, 0.52);
  display: flex; align-items: flex-end; justify-content: center;
}
.lcoder-overlay-backdrop[data-kind="modal"] { align-items: center; padding: 20px; }
.lcoder-overlay-panel {
  width: 100%; max-width: 520px; max-height: 85vh; display: flex; flex-direction: column;
  overflow: hidden; background: var(--bg-surface); color: var(--fg);
  border: var(--border-width, 1px) solid var(--border); box-shadow: 0 20px 50px rgba(15, 23, 42, 0.28);
  border-radius: var(--radius-card) var(--radius-card) 0 0;
}
.lcoder-overlay-panel[data-kind="modal"] { border-radius: var(--radius-card); }
.lcoder-overlay-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 16px 18px 10px; }
.lcoder-overlay-title { font-size: 15px; font-weight: 700; }
.lcoder-overlay-subtitle { margin-top: 2px; color: var(--fg-muted); font-size: 12px; }
.lcoder-overlay-close {
  flex: 0 0 auto; width: 28px; height: 28px; padding: 0; border: 0; border-radius: var(--radius-pill);
  background: var(--bg-subtle); color: var(--fg); font-size: 17px; line-height: 1; cursor: pointer;
}
.lcoder-overlay-body { overflow-y: auto; padding: 12px 18px 4px; }
.lcoder-overlay-foot { display: flex; gap: 10px; padding: 12px 18px 18px; }
.lcoder-overlay-foot .ui-btn { flex: 1 1 0; }
.lcoder-overlay-backdrop[data-scope="frame"] { position: absolute; }
.lcoder-overlay-toast { position: fixed; left: 50%; bottom: 24px; transform: translateX(-50%); z-index: 40; }
.lcoder-phone .lcoder-overlay-toast, .lcoder-desktop .lcoder-overlay-toast { position: absolute; }
/* 四态提示语义色：只用设计令牌与 color-mix，亮暗两套共享。 */
.lcoder-overlay-toast[data-variant="success"], .specimen-toast[data-variant="success"] {
  border-color: var(--success); color: var(--success);
  background: color-mix(in srgb, var(--success) 12%, var(--bg-surface));
}
.lcoder-overlay-toast[data-variant="error"], .specimen-toast[data-variant="error"] {
  border-color: var(--danger); color: var(--danger);
  background: color-mix(in srgb, var(--danger) 12%, var(--bg-surface));
}
.lcoder-overlay-toast[data-variant="warning"], .specimen-toast[data-variant="warning"] {
  border-color: var(--warning); color: var(--warning);
  background: color-mix(in srgb, var(--warning) 12%, var(--bg-surface));
}
.lcoder-overlay-toast[data-variant="info"], .specimen-toast[data-variant="info"] {
  border-color: var(--accent); color: var(--accent);
  background: color-mix(in srgb, var(--accent) 12%, var(--bg-surface));
}
.lcoder-overlay-toast[data-variant="success"] .specimen-toast-icon { background: var(--success-soft); color: var(--success); }
.lcoder-overlay-toast[data-variant="error"] .specimen-toast-icon { background: var(--danger-soft); color: var(--danger); }
.lcoder-overlay-toast[data-variant="warning"] .specimen-toast-icon { background: var(--warning-soft); color: var(--warning); }
.lcoder-overlay-toast[data-variant="info"] .specimen-toast-icon { background: var(--accent-soft); color: var(--accent); }
.ui-setting-row .ui-icon-badge { flex: 0 0 32px; width: 32px; height: 32px; border-radius: 8px; }
.ui-icon-svg { display: block; }`

/**
 * 把一页已精调的页面 HTML 包进当前设计系统的完整预览文档。
 *
 * 精调页只保存页面正文，令牌、基础层与母版预览样式仍由当前素材库提供；
 * 旧模板没有精调页时不会走到这里，继续按母版生成预览。
 * @param library - 提供 `tokensCss` 与 `baseCss` 的设计系统。
 * @param pageHtml - Studio 保存或模板包导入的页面正文。
 * @param theme - 预览主题。
 * @returns 可直接写进 iframe `srcDoc` 的单文件 HTML。
 */
export function buildCustomPagePreviewHtml(
  library: DesignSystemThemeSource,
  pageHtml: string,
  theme: 'light' | 'dark',
): string {
  return `<!doctype html>
<html lang="zh-CN" data-theme="${theme}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title></title>
<style>
${library.tokensCss}
${SHARED_SPECIMEN_BASE_CSS}
${library.baseCss}
${PATTERN_PREVIEW_CSS}
</style>
</head>
<body>
${pageHtml}
</body>
</html>`
}

/**
 * 生成一套母版的实时换肤预览。
 * @param library - 提供 `tokensCss` 与 `baseCss` 的设计系统。
 * @param patternId - 母版标识；未知标识退回首套母版。
 * @param theme - 预览主题。
 * @param t - 取词函数；全部可见文案都来自词典。
 * @param patterns - 参与查找的母版清单；缺省为内置 10 套。
 * @returns 可直接写进 iframe `srcDoc` 的单文件 HTML。
 */
export function buildPatternPreviewHtml(
  library: DesignSystemThemeSource,
  patternId: string,
  theme: 'light' | 'dark',
  t: Translate,
  patterns: readonly PrototypePagePattern[] = PROTOTYPE_PAGE_PATTERNS,
): string {
  const pattern = patterns.find(item => item.id === patternId)
    ?? patterns.find(item => item.device === 'mobile')
    ?? MOBILE_PAGE_PATTERNS[0]
  const copy = patternCopy(t)
  const resolvedId = pattern?.id ?? 'mobile.home'
  const device = pattern?.device ?? 'mobile'
  const title = pattern === undefined ? '' : pagePatternName(pattern, t)
  const skeleton = pattern?.html?.trim() ?? ''
  const body = device === 'mobile'
    ? mobileScreen(
      skeleton === '' ? mobilePatternBody(resolvedId, copy) : skeleton,
      copy,
      resolvedId === 'mobile.profile-grid' ? 3 : resolvedId === 'mobile.detail' ? 2 : 0,
    )
    : `<div class="preview-desktop">${desktopNav(copy, resolvedId)}<div class="preview-main">
        <header class="preview-top"><span class="preview-top-title">${title}</span><span class="preview-top-role">${copy.adminRole}</span></header>
        <div class="preview-content">${skeleton === '' ? desktopPatternBody(resolvedId, copy) : skeleton}</div>
      </div></div>`
  const demoOptions = JSON.stringify(patternOverlayOptions(t))
  return `<!doctype html>
<html lang="zh-CN" data-theme="${theme}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
${library.tokensCss}
${SHARED_SPECIMEN_BASE_CSS}
${library.baseCss}
${PATTERN_PREVIEW_CSS}
</style>
</head>
<body>
${body}
<script>
${buildPatternOverlayScript()};
(function () {
  var demoOptions = ${demoOptions}
  document.addEventListener('click', function (event) {
    var target = event.target
    if (target === null || typeof target.closest !== 'function') return
    if (target.closest('[data-open-sheet]')) {
      window.__lcoderOpenSheet(demoOptions)
      return
    }
    if (target.closest('[data-open-modal]')) window.__lcoderOpenModal(demoOptions)
  })
  window.addEventListener('message', function (event) {
    var data = event && event.data
    if (!data || typeof data !== 'object' || data.type !== 'lcoder-demo-overlay') return
    window.__lcoderOpenSheet(demoOptions)
  })
})()
</script>
</body>
</html>`
}

/**
 * 生成内置母版的正文片段，供云端单页模板的 `payload.html` 使用。
 *
 * 口径与 {@link buildPatternPreviewHtml} 一致：手机端返回插进 `mobileScreen` 的
 * 正文，桌面端返回插进 `.preview-content` 的正文；均不含文档骨架、样式与脚本，
 * 由渲染方套上设计系统后再展示。
 * @param patternId - 母版标识；未知标识退回首套手机母版。
 * @param t - 取词函数；全部可见文案都来自词典。
 * @returns 去掉首尾空白的正文 HTML。
 */
export function builtinPatternBodyHtml(patternId: string, t: Translate): string {
  const pattern = PROTOTYPE_PAGE_PATTERNS.find(item => item.id === patternId)
    ?? MOBILE_PAGE_PATTERNS[0]
  const copy = patternCopy(t)
  if (pattern !== undefined && pattern.device === 'desktop') {
    return desktopPatternBody(pattern.id, copy).trim()
  }
  return mobilePatternBody(pattern?.id ?? 'mobile.home', copy).trim()
}
