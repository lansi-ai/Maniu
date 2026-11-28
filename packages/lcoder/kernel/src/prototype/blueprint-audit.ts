/**
 * 蓝图 × PRD 机械覆盖核对：把需求正文里的业务章节与功能清单行抽成候选，
 * 与蓝图各端的功能名、导航分组与关键规则做词块匹配。
 *
 * `prototype_blueprint` 在落盘前调用这里；覆盖率过低时直接拒收，避免模型把
 * PRD 里的功能章节整段漏掉却仍然生成一份看似完整的界面。候选只来自二级/三级
 * 业务标题与可识别的功能清单表；元信息章节（版本、变更记录、术语、附录等）
 * 不参与核对，纯文字需求没有候选时按兼容处理，不拦截。
 */
import type { BlueprintPortal, PrototypeBlueprint } from './blueprint.js'

/** 蓝图对 PRD 的覆盖核对结果。 */
export interface BlueprintPrdCoverage {
  /** 从 PRD 抽出的候选功能数量。 */
  readonly totalCandidates: number
  /** 在蓝图里找到对应功能词的候选数量。 */
  readonly coveredCount: number
  /** 没有在蓝图里找到对应功能词的候选，按 PRD 出现顺序排列。 */
  readonly uncoveredItems: readonly string[]
  /** 覆盖率，保留两位小数；没有候选时按 1 处理。 */
  readonly coverageRate: number
}

/** 文档结构章节而不是业务功能的标题；命中即跳过。 */
const META_HEADING = new RegExp([
  '^(?:系统范围|版本(?:信息|号)?|变更记录|修订历史|修订记录|更新记录|更新日志|术语(?:表)?|附录.*',
  '|文档信息|文档说明|目录|参考资料|参考文档|需求背景|项目背景|背景(?:与目标)?|简介|概述',
  '|需求概述|功能概述|名词解释|需求说明|需求列表|功能需求|功能清单|功能列表|业务流程',
  '|业务规则|交互说明|页面结构|信息架构|验收标准|验收口径|非功能需求|性能要求|安全要求',
  '|风险|里程碑|上线计划|排期)$',
].join(''))

/** 表格表头里代表模块与功能的列名。 */
const MODULE_COLUMN = /模块|页面|菜单|分类|端|系统/
const FEATURE_COLUMN = /功能|特性|场景|名称|流程|需求/

/** 泛化中文词块；它们出现在几乎所有页面里，不能作为覆盖证据。 */
const STOP_FRAGMENTS = new Set([
  '用户', '系统', '功能', '页面', '管理', '信息', '数据', '相关', '支持', '可以', '需要', '进行',
  '列表', '详情', '内容', '展示', '操作',
])

/** 泛化英文单词；避免用页面骨架词误判成功能覆盖。 */
const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'into', 'that', 'this', 'page', 'list', 'user', 'system', 'admin', 'app',
])

/**
 * 去掉标题里的编号、行内标记与尾部标点。
 * @param raw - Markdown 标题正文。
 * @returns 可直接展示与匹配的标题。
 */
function cleanHeading(raw: string): string {
  return raw
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`#]/g, '')
    .replace(/^\s*(?:\d+(?:\.\d+)*[.、)]?|[一二三四五六七八九十]+[、.)]|（[一二三四五六七八九十]+）)\s*/u, '')
    .replace(/[：:。；;、,，\s]+$/u, '')
    .trim()
}

/**
 * 判定一个已清洗的标题是否属于需要核对的功能章节。
 * @param title - 已清洗的标题。
 * @returns 长度足够、不是元信息章节时为 true。
 */
function isBusinessHeading(title: string): boolean {
  if (title.length < 2) return false
  if (/^[\d.\-—_\s]+$/.test(title)) return false
  return !META_HEADING.test(title)
}

/**
 * 抽取 Markdown 二级/三级业务标题；忽略代码块里的伪标题。
 * @param markdown - 需求正文。
 * @returns 候选功能名，按文档顺序。
 */
function headingCandidates(markdown: string): string[] {
  const candidates: string[] = []
  let inFence = false
  for (const line of markdown.split(/\r?\n/)) {
    if (/^\s*(?:```|~~~)/.test(line)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    const match = /^#{2,3}\s+(.+?)\s*#*\s*$/.exec(line)
    if (match === null) continue
    const title = cleanHeading(match[1] ?? '')
    if (isBusinessHeading(title)) candidates.push(title)
  }
  return candidates
}

/**
 * 判定一行是不是 Markdown 表格行。
 * @param line - 一行文本。
 * @returns 以竖线包住内容时为 true。
 */
function isTableLine(line: string): boolean {
  return /^\s*\|.*\|\s*$/.test(line)
}

/**
 * 判定一行是不是表格的对齐分隔行。
 * @param line - 一行文本。
 * @returns 只由竖线、冒号、短横线与空白组成时为 true。
 */
function isTableSeparator(line: string): boolean {
  return /^\s*\|(?:\s*:?-{2,}:?\s*\|)+\s*$/.test(line)
}

/**
 * 把一行表格拆成单元格文本。
 * @param line - 一行表格文本。
 * @returns 去掉首尾竖线后的单元格。
 */
function tableCells(line: string): string[] {
  return line
    .replace(/^\s*\|/, '')
    .replace(/\|\s*$/, '')
    .split('|')
    .map(cell => cell.replace(/[*_`]/g, '').trim())
}

/**
 * 抽取 Markdown 功能清单表里的模块名与关键功能词。
 *
 * 只认表头里出现模块/页面/菜单或功能/特性/场景等列的表格；每行优先取模块列与
 * 功能列，表头不可识别时退回前两个非空单元格。分隔行与空行跳过。
 * @param markdown - 需求正文。
 * @returns 表格行候选，按文档顺序。
 */
function tableCandidates(markdown: string): string[] {
  const lines = markdown.split(/\r?\n/)
  const candidates: string[] = []
  let index = 0
  while (index + 1 < lines.length) {
    const headerLine = lines[index] ?? ''
    const separatorLine = lines[index + 1] ?? ''
    if (!isTableLine(headerLine) || !isTableSeparator(separatorLine)) {
      index += 1
      continue
    }
    const header = tableCells(headerLine)
    const moduleIndex = header.findIndex(cell => MODULE_COLUMN.test(cell))
    const featureIndex = header.findIndex(cell => FEATURE_COLUMN.test(cell))
    if (moduleIndex < 0 && featureIndex < 0) {
      index += 1
      continue
    }
    index += 2
    while (index < lines.length && isTableLine(lines[index] ?? '')) {
      const row = tableCells(lines[index] ?? '')
      const picked: string[] = []
      if (moduleIndex >= 0) picked.push(row[moduleIndex] ?? '')
      if (featureIndex >= 0 && featureIndex !== moduleIndex) picked.push(row[featureIndex] ?? '')
      if (picked.length === 0) picked.push(...row.slice(0, 2))
      const cells = picked.map(cell => cell.trim()).filter(cell => cell !== '')
      if (cells.length > 0) candidates.push(cells.join(' '))
      index += 1
    }
  }
  return candidates
}

/**
 * 生成用于匹配的中文二字以上片段与英文单词。
 *
 * 中文按连续汉字生成二元片段并去掉泛化词块；英文按单词切分并去掉虚词。
 * 一个片段都不剩时退回未过滤的片段集合，避免因为全是泛化词而误判为未覆盖。
 * @param text - 候选或蓝图文本。
 * @returns 去重后的词块。
 */
function tokensOf(text: string): string[] {
  const normalized = text.toLowerCase()
  const all: string[] = []
  for (const word of normalized.match(/[a-z0-9]+/g) ?? []) {
    if (word.length >= 2) all.push(word)
  }
  for (const run of normalized.match(/[\u4e00-\u9fff]+/g) ?? []) {
    if (run.length === 2) {
      all.push(run)
      continue
    }
    for (let start = 0; start + 2 <= run.length; start += 1) all.push(run.slice(start, start + 2))
  }
  const filtered = [...new Set(all.filter(token => !STOP_FRAGMENTS.has(token) && !STOP_WORDS.has(token)))]
  return filtered.length === 0 ? [...new Set(all)] : filtered
}

/**
 * 把蓝图的一端收成用于匹配的文本：功能名、导航分组、关键规则与 id。
 * @param blueprint - 已校验的蓝图。
 * @returns 小写且去掉空白的匹配文本。
 */
function blueprintText(blueprint: PrototypeBlueprint): string {
  const parts: string[] = []
  for (const portal of ['user', 'admin'] as const satisfies readonly BlueprintPortal[]) {
    for (const feature of blueprint.portals[portal] ?? []) {
      parts.push(feature.name, feature.navGroup, feature.id, ...feature.keyRules)
    }
  }
  return parts.join(' ').toLowerCase().replace(/\s+/g, '')
}

/**
 * 判定一个候选功能是否被蓝图覆盖。
 *
 * 整名出现在蓝图文本里直接算覆盖；否则要求至少一半词块能在蓝图文本中找到，
 * 这样「商品管理」可以由导航分组「商品」覆盖，而只有「物流」时「发货物流」仍算遗漏。
 * @param candidate - PRD 候选功能名。
 * @param text - 已归一化的蓝图文本。
 * @returns 覆盖时为 true。
 */
function isCovered(candidate: string, text: string): boolean {
  const compact = candidate.toLowerCase().replace(/\s+/g, '')
  if (compact !== '' && text.includes(compact)) return true
  const tokens = tokensOf(candidate)
  if (tokens.length === 0) return false
  const hits = tokens.filter(token => text.includes(token)).length
  return hits / tokens.length >= 0.5
}

/**
 * 核对蓝图是否覆盖 PRD 里的业务章节。
 * @param blueprint - 已校验的功能蓝图。
 * @param prdMarkdown - 项目全部需求正文按编号拼接后的文本。
 * @returns 候选总数、覆盖数、未覆盖候选与两位小数的覆盖率。
 */
export function auditBlueprintAgainstPrd(
  blueprint: PrototypeBlueprint,
  prdMarkdown: string,
): BlueprintPrdCoverage {
  const seen = new Set<string>()
  const candidates: string[] = []
  for (const candidate of [...headingCandidates(prdMarkdown), ...tableCandidates(prdMarkdown)]) {
    const key = candidate.toLowerCase().replace(/\s+/g, '')
    if (key === '' || seen.has(key)) continue
    seen.add(key)
    candidates.push(candidate)
  }
  const text = blueprintText(blueprint)
  const uncoveredItems = candidates.filter(candidate => !isCovered(candidate, text))
  const coveredCount = candidates.length - uncoveredItems.length
  const coverageRate = candidates.length === 0
    ? 1
    : Math.round((coveredCount / candidates.length) * 100) / 100
  return {
    totalCandidates: candidates.length,
    coveredCount,
    uncoveredItems,
    coverageRate,
  }
}
