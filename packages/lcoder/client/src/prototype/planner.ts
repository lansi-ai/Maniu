/**
 * 原型规划工作台的算页、模板覆盖度与主题色改写。
 *
 * 算页优先读功能蓝图，读不到时从需求正文的标题、二三级章节与模块列表推导页面；
 * 每页都带一个最终母版与 Top-2 推荐，供右侧图选面板即时替换。
 * 这里只做纯计算，不读写页面状态，也不调用模型。
 */

import {
  DESKTOP_PAGE_PATTERNS,
  MOBILE_PAGE_PATTERNS,
  isPagePatternId,
  type PrototypePagePattern,
} from './patterns.ts'
import type { PrototypeBlueprint, PrototypeBlueprintFeature } from './blueprint.ts'
import type { PrototypeTemplate } from './templates.ts'
import type { MessageKey, Translate } from '../locale.ts'

/** 页面所属端。 */
export type PlannedPagePortal = 'user' | 'admin'

/** 规划工作台里可增删、可换母版的一页。 */
export interface PlannedPage {
  /** 蓝图功能的稳定标识；手动新增页使用 `planner-` 前缀。 */
  readonly id: string
  readonly portal: PlannedPagePortal
  readonly name: string
  /** 最终母版；`custom` 表示自由排版。 */
  readonly pattern: string
  /** 语义推荐的前两个母版，按匹配度降序。 */
  readonly recommendedPatterns: readonly string[]
}

/** 一套模板对当前页面的覆盖结果。 */
export interface TemplateCoverageResult {
  /** 已被模板页面覆盖的规划页标识。 */
  readonly coveredIds: readonly string[]
  /** 模板里没有对应母版的规划页标识。 */
  readonly missingIds: readonly string[]
  /** 覆盖百分比，0–100；没有页面时为 0。 */
  readonly matchPercent: number
}

/** 规划工作台交给生成流程的最终选择。 */
export interface PrototypePlannerResult {
  /** `template` 表示套用模板，`auto` 表示自由匹配。 */
  readonly mode: 'template' | 'auto'
  readonly templateId?: string
  readonly libraryId: string
  /** 用户改写的主题色；缺省沿用皮肤主色。 */
  readonly customAccent?: string
  readonly pages: readonly PlannedPage[]
  readonly extraNote?: string
}

/** 一条参与算页的需求正文。 */
export interface PlannerRequirementInput {
  readonly id: string
  readonly title: string
  readonly text: string
}

/** 算页输入；`t` 只用于默认起步页的名称。 */
export interface PlannerPlanInput {
  readonly blueprint?: PrototypeBlueprint | null | undefined
  readonly requirements?: readonly PlannerRequirementInput[] | undefined
  readonly t?: Translate | undefined
}

const PORTAL_PATTERNS: Readonly<Record<PlannedPagePortal, readonly PrototypePagePattern[]>> = {
  user: MOBILE_PAGE_PATTERNS,
  admin: DESKTOP_PAGE_PATTERNS,
}

const ADMIN_NAME_HINT = /管理端|管理后台|后台|运营|审核|管理员|配置中心|权限/
const ADMIN_PATTERN_FALLBACK = 'desktop.crud-table'
const USER_PATTERN_FALLBACK = 'mobile.card-grid'

const DEFAULT_PAGE_KEYS: readonly {
  readonly key: MessageKey
  readonly portal: PlannedPagePortal
  readonly pattern: string
}[] = [
  { key: 'planner.defaultHome', portal: 'user', pattern: 'mobile.home' },
  { key: 'planner.defaultBrowse', portal: 'user', pattern: 'mobile.card-grid' },
  { key: 'planner.defaultDetail', portal: 'user', pattern: 'mobile.detail' },
  { key: 'planner.defaultAccount', portal: 'user', pattern: 'mobile.profile-grid' },
  { key: 'planner.defaultAdminDashboard', portal: 'admin', pattern: 'desktop.dashboard' },
  { key: 'planner.defaultAdminList', portal: 'admin', pattern: 'desktop.crud-table' },
]

/**
 * 把需求正文里的一行降成可读页面名。
 * @param raw - 标题或列表项原文。
 * @returns 去掉 Markdown 标记与句末标点后的文本。
 */
function cleanPageName(raw: string): string {
  return raw
    .replace(/^#{1,6}\s+/, '')
    .replace(/^[-*+]\s+/, '')
    .replace(/^\[[ xX]\]\s+/, '')
    .replace(/\*\*/g, '')
    .replace(/`/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[：:；;，,。.、]+$/g, '')
    .trim()
}

/**
 * 判断一个候选页面名是否值得保留。
 * @param name - 已清洗的页面名。
 * @returns 长度合理且不是纯编号时为 true。
 */
function isUsablePageName(name: string): boolean {
  if (name.length < 2 || name.length > 40) return false
  if (/^\d+$/.test(name)) return false
  if (/^(背景|目标|范围|说明|概述|需求|验收|备注|目录)$/.test(name)) return false
  return true
}

/**
 * 从需求正文抽取章节标题与模块列表项。
 * @param requirement - 一条需求。
 * @returns 候选页面名；标题优先，没有标题时退回列表项。
 */
function candidateNames(requirement: PlannerRequirementInput): readonly string[] {
  const lines = requirement.text.split('\n')
  const headings = lines
    .filter(line => /^#{2,3}\s+/.test(line))
    .map(cleanPageName)
    .filter(isUsablePageName)
  if (headings.length > 0) return headings
  const bullets = lines
    .filter(line => /^[-*+]\s+/.test(line) && !line.startsWith('  '))
    .map(cleanPageName)
    .filter(isUsablePageName)
  if (bullets.length > 0) return bullets.slice(0, 12)
  const title = cleanPageName(requirement.title)
  return isUsablePageName(title) ? [title] : []
}

/**
 * 按页面名与需求正文给母版打分。
 * @param pattern - 候选母版。
 * @param text - 页面名、需求标题与正文拼成的检索文本。
 * @returns 命中关键词的次数；越高越匹配。
 */
function patternScore(pattern: PrototypePagePattern, text: string): number {
  const haystack = text.toLowerCase()
  return pattern.keywords.reduce((score, keyword) => (
    haystack.includes(keyword.toLowerCase()) ? score + 1 : score
  ), 0)
}

/**
 * 在指定端内按语义选一套母版。
 * @param portal - 页面所属端。
 * @param text - 页面名与需求语义文本。
 * @returns 母版标识；没有命中时按常见页面形态兜底。
 */
export function inferPagePattern(portal: PlannedPagePortal, text: string): string {
  const ranked = [...PORTAL_PATTERNS[portal]]
    .map((pattern, index) => ({ pattern, index, score: patternScore(pattern, text) }))
    .sort((left, right) => right.score - left.score || left.index - right.index)
  const best = ranked[0]
  if (best !== undefined && best.score > 0) return best.pattern.id
  if (portal === 'admin') {
    return /数据|统计|概览|看板|报表/.test(text) ? 'desktop.dashboard' : ADMIN_PATTERN_FALLBACK
  }
  return /首页|主页|概览|欢迎/.test(text) ? 'mobile.home' : USER_PATTERN_FALLBACK
}

/**
 * 按语义给某一端的母版排序。
 * @param portal - 页面所属端。
 * @param text - 页面名与需求语义文本。
 * @returns 母版；分数为 0 时保持母版登记顺序。
 */
function rankPatterns(portal: PlannedPagePortal, text: string): readonly PrototypePagePattern[] {
  return [...PORTAL_PATTERNS[portal]]
    .map((pattern, index) => ({ pattern, index, score: patternScore(pattern, text) }))
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .map(item => item.pattern)
}

/**
 * 取语义推荐的前两个母版。
 * @param portal - 页面所属端。
 * @param text - 页面名与需求语义文本。
 * @returns 最多两个母版标识。
 */
export function recommendPagePatterns(portal: PlannedPagePortal, text: string): readonly string[] {
  return rankPatterns(portal, text).slice(0, 2).map(pattern => pattern.id)
}

/**
 * 判断页面所属端：页面名或需求标题出现后台语义时归管理端。
 * @param requirement - 需求。
 * @param name - 候选页面名。
 * @returns 页面所属端。
 */
function portalOfRequirementPage(requirement: PlannerRequirementInput, name: string): PlannedPagePortal {
  return ADMIN_NAME_HINT.test(`${name} ${requirement.title}`) ? 'admin' : 'user'
}

/**
 * 把蓝图功能映射成规划页；缺失或未知母版按语义补推。
 * @param blueprint - 功能蓝图。
 * @returns 规划页；两端都没有功能时为空数组。
 */
function pagesFromBlueprint(blueprint: PrototypeBlueprint): readonly PlannedPage[] {
  const pages: PlannedPage[] = []
  for (const portal of ['user', 'admin'] as const) {
    for (const feature of blueprint[portal]) {
      const text = `${feature.name} ${feature.keyRules.join(' ')}`
      const pattern = feature.pattern === undefined || feature.pattern.trim() === ''
        ? inferPagePattern(portal, text)
        : feature.pattern.trim() === 'custom' || isPagePatternId(feature.pattern.trim())
          ? feature.pattern.trim()
          : inferPagePattern(portal, text)
      pages.push({
        id: feature.id,
        portal,
        name: feature.name,
        pattern,
        recommendedPatterns: recommendPagePatterns(portal, text),
      })
    }
  }
  return pages
}

/**
 * 从需求正文推导规划页；每条需求至少落一页。
 * @param requirements - 参与算页的需求。
 * @returns 去重后的规划页。
 */
function pagesFromRequirements(requirements: readonly PlannerRequirementInput[]): readonly PlannedPage[] {
  const seen = new Set<string>()
  const pages: PlannedPage[] = []
  for (const requirement of requirements) {
    for (const name of candidateNames(requirement)) {
      const portal = portalOfRequirementPage(requirement, name)
      const key = `${portal}:${name.toLowerCase()}`
      if (seen.has(key)) continue
      seen.add(key)
      const text = `${name} ${requirement.title} ${requirement.text}`
      pages.push({
        id: `page-${portal}-${String(pages.length + 1)}`,
        portal,
        name,
        pattern: inferPagePattern(portal, text),
        recommendedPatterns: recommendPagePatterns(portal, text),
      })
    }
  }
  return pages
}

/**
 * 需求为空或解析不到页面时的起步清单。
 * @param t - 取词函数；缺省使用英文词典。
 * @returns 用户端四页与管理端两页。
 */
function defaultPages(t: Translate | undefined): readonly PlannedPage[] {
  const say: Translate = t ?? ((key, params) => {
    const en = ENGLISH_PLACEHOLDER
    const template = en[key] ?? key
    if (params === undefined) return template
    return Object.entries(params).reduce((text, [name, value]) => text.replace(`{${name}}`, String(value)), template)
  })
  return DEFAULT_PAGE_KEYS.map((entry, index) => {
    const name = say(entry.key)
    return {
      id: `starter-${entry.portal}-${String(index + 1)}`,
      portal: entry.portal,
      name,
      pattern: entry.pattern,
      recommendedPatterns: recommendPagePatterns(entry.portal, name),
    }
  })
}

/** 没有传入取词函数时的英文兜底；UI 始终传入当前语言词典。 */
const ENGLISH_PLACEHOLDER: Readonly<Partial<Record<MessageKey, string>>> = {
  'planner.defaultHome': 'Home',
  'planner.defaultBrowse': 'Browse',
  'planner.defaultDetail': 'Detail',
  'planner.defaultAccount': 'Account',
  'planner.defaultAdminDashboard': 'Dashboard',
  'planner.defaultAdminList': 'Records',
}

/**
 * 有蓝图时按蓝图算页，否则从需求正文解析；都为空时给默认起步页。
 * @param input - 蓝图、需求与可选取词函数。
 * @returns 规划页清单。
 */
export function planPagesFromBlueprintOrRequirements(input: PlannerPlanInput): readonly PlannedPage[] {
  if (input.blueprint !== null && input.blueprint !== undefined) {
    const pages = pagesFromBlueprint(input.blueprint)
    if (pages.length > 0) return pages
  }
  const requirements = input.requirements ?? []
  const pages = pagesFromRequirements(requirements)
  return pages.length > 0 ? pages : defaultPages(input.t)
}

/**
 * 判断模板是否覆盖一页：母版相同，且端兼容。
 * @param page - 规划页。
 * @param template - 模板。
 * @returns 覆盖时为 true。
 */
function templateCoversPage(page: PlannedPage, template: PrototypeTemplate): boolean {
  return template.pages.some(mapping => (
    mapping.pattern === page.pattern
    && (mapping.portal === 'single' || mapping.portal === page.portal)
  ))
}

/**
 * 计算模板对规划页的覆盖度。
 * @param pages - 规划页。
 * @param template - 模板；缺省时全部算缺页。
 * @returns 已覆盖、缺页与覆盖百分比。
 */
export function computeTemplateCoverage(
  pages: readonly PlannedPage[],
  template: PrototypeTemplate | undefined,
): TemplateCoverageResult {
  if (template === undefined) {
    return {
      coveredIds: [],
      missingIds: pages.map(page => page.id),
      matchPercent: 0,
    }
  }
  const coveredIds = pages.filter(page => templateCoversPage(page, template)).map(page => page.id)
  const missingIds = pages.filter(page => !templateCoversPage(page, template)).map(page => page.id)
  const matchPercent = pages.length === 0 ? 0 : Math.round((coveredIds.length / pages.length) * 100)
  return { coveredIds, missingIds, matchPercent }
}

/**
 * 取页面在蓝图对比里的稳定键。
 * @param page - 规划页。
 * @returns 先按标识、再按端 + 名称归一。
 */
function pageKeys(page: PlannedPage): readonly string[] {
  return [
    `id:${page.id}`,
    `${page.portal}:${page.name.trim().toLowerCase()}`,
  ]
}

/**
 * 找出蓝图里新增、但出发清单没有的页面。
 * @param plannedPages - 启动生成时用户确认的页面。
 * @param blueprint - 蓝图完成后读回的结果。
 * @returns 新增页面的名称；没有补齐时为空数组。
 */
export function blueprintPagesBeyondPlan(
  plannedPages: readonly PlannedPage[],
  blueprint: PrototypeBlueprint,
): readonly string[] {
  const known = new Set(plannedPages.flatMap(pageKeys))
  const added: string[] = []
  for (const portal of ['user', 'admin'] as const) {
    for (const feature of blueprint[portal]) {
      const id = `id:${feature.id}`
      const name = `${portal}:${feature.name.trim().toLowerCase()}`
      if (known.has(id) || known.has(name)) continue
      if (!added.includes(feature.name)) added.push(feature.name)
    }
  }
  return added
}

/**
 * 判断蓝图功能是否对应用户调整后的页面。
 * @param feature - 蓝图功能。
 * @param portal - 所属端。
 * @param pages - 用户调整后的页面。
 * @returns 匹配的页面；被删除时为 undefined。
 */
function matchingPage(
  feature: PrototypeBlueprintFeature,
  portal: PlannedPagePortal,
  pages: readonly PlannedPage[],
): PlannedPage | undefined {
  const normalized = feature.name.trim().toLowerCase()
  return pages.find(page => page.portal === portal && (
    page.id === feature.id || page.name.trim().toLowerCase() === normalized
  ))
}

/**
 * 把卡片墙的增删与换母版合并回蓝图。
 *
 * 保留原功能顺序、交互形态与业务规则；删除的页面被过滤，换过的母版覆盖原值。
 * @param blueprint - 读回的功能蓝图。
 * @param pages - 用户确认后的规划页。
 * @returns 合并后的蓝图。
 */
export function mergeBlueprintWithPlannedPages(
  blueprint: PrototypeBlueprint,
  pages: readonly PlannedPage[],
): PrototypeBlueprint {
  const mergePortal = (portal: PlannedPagePortal): readonly PrototypeBlueprintFeature[] => {
    const features: PrototypeBlueprintFeature[] = []
    for (const feature of blueprint[portal]) {
      const page = matchingPage(feature, portal, pages)
      if (page === undefined) continue
      features.push({ ...feature, pattern: page.pattern })
    }
    for (const page of pages) {
      if (page.portal !== portal) continue
      if (features.some(feature => matchingPage(feature, portal, [page]) !== undefined)) continue
      features.push({
        id: page.id,
        name: page.name,
        navGroup: '页面规划',
        mustHave: [],
        keyRules: [],
        pattern: page.pattern,
      })
    }
    return features
  }
  return { user: mergePortal('user'), admin: mergePortal('admin') }
}

const ACCENT_HEX = /^#[0-9a-fA-F]{6}$/

/**
 * 把十六进制主色转成前景文字色。
 * @param hex - `#RRGGBB`。
 * @returns 深色或白色前景，保证与主色对比。
 */
function accentForeground(hex: string): string {
  const red = Number.parseInt(hex.slice(1, 3), 16) / 255
  const green = Number.parseInt(hex.slice(3, 5), 16) / 255
  const blue = Number.parseInt(hex.slice(5, 7), 16) / 255
  const linear = (value: number): number => (
    value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  )
  const luminance = 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue)
  return luminance > 0.5 ? '#090b10' : '#ffffff'
}

/**
 * 把主色拆成 `rgba()`；用于 `--accent-soft`。
 * @param hex - `#RRGGBB`。
 * @param alpha - 透明度。
 * @returns CSS 颜色。
 */
function accentSoft(hex: string, alpha: number): string {
  const red = Number.parseInt(hex.slice(1, 3), 16)
  const green = Number.parseInt(hex.slice(3, 5), 16)
  const blue = Number.parseInt(hex.slice(5, 7), 16)
  return `rgba(${String(red)}, ${String(green)}, ${String(blue)}, ${String(alpha)})`
}

/**
 * 在 CSS 块里替换或追加一条声明。
 * @param body - 块内正文。
 * @param name - 变量名，含 `--`。
 * @param value - 新值。
 * @returns 更新后的块内正文。
 */
function setDeclaration(body: string, name: string, value: string): string {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = new RegExp(`(^|[\\n\\r])(\\s*)${escaped}\\s*:\\s*[^;]*;`)
  if (pattern.test(body)) {
    return body.replace(pattern, `$1$2${name}: ${value};`)
  }
  return `${body.replace(/\s*$/, '')}\n  ${name}: ${value};\n`
}

/**
 * 改写一个选择器块；选择器不存在时追加整块。
 * @param css - 令牌 CSS。
 * @param selector - 选择器。
 * @param declarations - 变量与新值。
 * @returns 改写后的 CSS。
 */
function writeBlock(
  css: string,
  selector: string,
  declarations: readonly (readonly [string, string])[],
): string {
  const start = css.indexOf(selector)
  if (start < 0) {
    const body = declarations.map(([name, value]) => `  ${name}: ${value};`).join('\n')
    return `${css.replace(/\s*$/, '')}\n${selector} {\n${body}\n}\n`
  }
  const open = css.indexOf('{', start)
  if (open < 0) return css
  let depth = 1
  let end = open + 1
  while (end < css.length && depth > 0) {
    if (css[end] === '{') depth += 1
    if (css[end] === '}') depth -= 1
    end += 1
  }
  if (depth !== 0) return css
  const bodyStart = open + 1
  const bodyEnd = end - 1
  let body = css.slice(bodyStart, bodyEnd)
  for (const [name, value] of declarations) body = setDeclaration(body, name, value)
  return `${css.slice(0, bodyStart)}${body}${css.slice(bodyEnd)}`
}

/**
 * 用自定义主色改写令牌；`:root` 与暗色主题同时更新。
 *
 * 真实令牌源只有 `--accent`、`--accent-fg`、`--accent-soft` 三件套；
 * 自定义皮肤若另带 `--primary*` 也会同步，避免按钮与标签继续用旧品牌色。
 * @param tokensCss - 设计系统的 `tokens.css`。
 * @param accentHex - `#RRGGBB`；空串或非法值原样返回。
 * @returns 改写后的令牌 CSS。
 */
export function applyCustomAccentToTokensCss(tokensCss: string, accentHex: string): string {
  const hex = accentHex.trim()
  if (hex === '' || !ACCENT_HEX.test(hex)) return tokensCss
  const normalized = hex.toLowerCase()
  const foreground = accentForeground(normalized)
  const light: readonly (readonly [string, string])[] = [
    ['--accent', normalized],
    ['--accent-fg', foreground],
    ['--accent-soft', accentSoft(normalized, 0.12)],
  ]
  const dark: readonly (readonly [string, string])[] = [
    ['--accent', normalized],
    ['--accent-fg', foreground],
    ['--accent-soft', accentSoft(normalized, 0.2)],
  ]
  const withRoot = writeBlock(tokensCss, ':root', light)
  const darkSelector = withRoot.includes('[data-theme="dark"]')
    ? '[data-theme="dark"]'
    : withRoot.includes("[data-theme='dark']") ? "[data-theme='dark']" : '[data-theme="dark"]'
  const withDark = writeBlock(withRoot, darkSelector, dark)
  const primary = writePrimaryAccent(withDark, normalized, foreground)
  return primary
}

/**
 * 同步可选的主品牌变量；只有原令牌里已经存在时才改写。
 * @param css - 令牌 CSS。
 * @param hex - 主色。
 * @param foreground - 前景色。
 * @returns 改写后的 CSS。
 */
function writePrimaryAccent(css: string, hex: string, foreground: string): string {
  if (!/--primary\s*:/.test(css)) return css
  return css
    .replace(/(--primary\s*:\s*)[^;]+;/g, `$1${hex};`)
    .replace(/(--primary-fg\s*:\s*)[^;]+;/g, `$1${foreground};`)
    .replace(/(--primary-soft\s*:\s*)[^;]+;/g, `$1${accentSoft(hex, 0.14)};`)
}
