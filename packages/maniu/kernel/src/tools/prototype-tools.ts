/**
 * 原型产物工具：`prototype_draft` 是模型把完整单文件 HTML 落盘的唯一入口。
 *
 * 大项目先由 `prototype_blueprint` 落功能蓝图，再用 `prototype_stage_chunk`
 * 按端提交外壳与分片；该工具落盘后自动重建端产物并在两端齐全时装配双端。
 * 蓝图落盘前会用项目全部需求正文核对功能章节覆盖，覆盖率过低时拒收并点名遗漏项。
 * 它只写 `.spec/prototypes/<需求编号>/index.html`，并把路径、生成时刻与参考
 * 信息登记进该需求 YAML 的可选 `prototype` 字段。`prototype_stage` 另有项目级
 * 作用域：不传需求编号时暂存到 `.spec/prototypes/__project__/`，服务项目级统一
 * 活原型。HTML 不执行、不注入：这里只把它当字节写盘，预览由客户端在隔离 iframe
 * 里只读渲染。
 *
 * `prototype_stage` 的第三个作用是模板精调：`requirementId` 传 `__template__` 时只写
 * `.spec/prototypes/__template__/staged.json`，不读需求正文、不产生正文提案，也不接受分端写入。
 * 多页工作区按 `pageId` 提交 `pageEdits` 或 `pageHtml`，统一落到 `staged/<pageId>.html` 再拼装。
 * `patches` / `extraCss` / `extraScript` 会被显式拒绝，避免与逐页分片形成两套事实源。
 */
import { Buffer } from 'node:buffer'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { Script } from 'node:vm'

import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'

import { assertRequirementId, listRequirementIds, loadRequirement, readRequirementDocument, saveRequirement } from '../kernel/requirement-store.js'
import { hasSpecRoot, resolveRoot } from '../kernel/spec-root.js'
import type { RootInput } from '../kernel/spec-root.js'
import {
  assertChunkId, assertPrototypeRelativePath, designSystemDir, isProjectScopeDir, isTemplateScopeDir,
  MAX_HTML_BYTES, prototypePath, prototypeScopeDir, TEMPLATE_SCOPE_DIR, templatePagePath, templateStagedPagePath,
} from '../prototype/paths.js'
import type { PrototypePortalSlot } from '../prototype/paths.js'
import {
  blueprintFeaturesOf, needsSharding, parseBlueprint, partitionFeatures, readBlueprint, writeBlueprint,
} from '../prototype/blueprint.js'
import type { BlueprintFeature } from '../prototype/blueprint.js'
import { auditBlueprintAgainstPrd } from '../prototype/blueprint-audit.js'
import { describeFailures, hasFeatureModule, stubPlaceholderIn, validatePrototypeHtml } from '../prototype/quality.js'
import type { PrototypeQualityOptions } from '../prototype/quality.js'
import {
  assembleDualPortalHtml, assemblePortalModules, injectPrototypeRuntimeShell,
} from '../prototype/runtime-shell.js'
import {
  clearAllPortalArtifacts, clearPortalArtifacts, clearPortalChunks, listPortalChunks, readPrototypeHtml,
  readPrototypePortalHtml, readPortalShell, readStagedPrototype, readTemplateWorkspaceManifest,
  writePortalChunk, writePortalShell, writePrototypePortalHtml, writeStagedPrototype, writeStagedTemplatePage,
} from '../prototype/store.js'
import type { StagedPrototype } from '../prototype/types.js'
import type { RequirementPrototype } from '../schema/spec.js'

const renderJson = (_args: unknown, value: unknown): { type: 'text'; text: string }[] => [
  { type: 'text', text: JSON.stringify(value, null, 2) },
]

/**
 * 校验 HTML 入参：非空、按字节不超过上限。
 * @param html - 模型给出的完整 HTML 字符串。
 * @param tool - 报错时指名的工具名。
 * @returns 原样返回的 HTML。
 */
function assertHtml(html: string, tool = 'prototype_draft'): string {
  if (html.trim() === '') throw new Error(`${tool} 需要非空的 html：给出完整单文件 HTML`)
  if (Buffer.byteLength(html, 'utf8') > MAX_HTML_BYTES) {
    throw new Error(`${tool} 的 html 超过 ${String(MAX_HTML_BYTES)} 字节上限`)
  }
  return html
}

/** 无子元素的内容标签；它们不能作为需要闭合标签的定位目标。 */
const VOID_TAGS = new Set([
  'meta', 'link', 'br', 'hr', 'img', 'input', 'source', 'area', 'base', 'col', 'embed', 'param', 'track', 'wbr',
])

/** HTML 中一个开/闭标签的位置与原文。 */
interface TagToken {
  readonly start: number
  readonly end: number
  readonly closing: boolean
  readonly tag: string
  readonly raw: string
}

/** 一个元素在原型 HTML 里的字符区间。 */
interface ElementSpan {
  readonly start: number
  readonly end: number
}

function safeName(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]/g, '')
}

/** 扫描 HTML 的结构标签；跳过 `<script>` / `<style>` 内部正文，避免比较符号干扰标签栈。 */
function scanTags(html: string): TagToken[] {
  const tokens: TagToken[] = []
  const rawRanges: { readonly start: number; readonly end: number }[] = []
  for (const block of html.matchAll(/<(script|style)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi)) {
    const full = block[0]
    const start = block.index
    const openEnd = full.indexOf('>')
    const closeStart = full.lastIndexOf('</')
    if (openEnd >= 0 && closeStart > openEnd) {
      rawRanges.push({ start: start + openEnd + 1, end: start + closeStart })
    }
  }
  const insideRaw = (index: number): boolean => rawRanges.some(range => index >= range.start && index < range.end)
  for (const match of html.matchAll(/<\/?([a-zA-Z][a-zA-Z0-9-]*)\b[^>]*>/g)) {
    // oxlint-disable-next-line typescript/no-useless-default-assignment -- noUncheckedIndexedAccess 下这两个下标仍可能缺省，默认值供类型检查使用。
    const { 0: raw = '', index: start = 0 } = match
    if (insideRaw(start)) continue
    tokens.push({ start, end: start + raw.length, closing: raw.startsWith('</'), tag: (match[1] ?? '').toLowerCase(), raw })
  }
  return tokens
}

/** 与预览窗口检查器一致的单段标识：标签、可选 id、首个 class 与 nth-child。 */
function segmentOf(openTag: string, tag: string, nth: number): string {
  const id = safeName(/\sid\s*=\s*["']([^"']*)["']/i.exec(openTag)?.[1] ?? '')
  const firstClass = safeName((/\sclass\s*=\s*["']([^"']*)["']/i.exec(openTag)?.[1] ?? '').trim().split(/\s+/)[0] ?? '')
  return `${tag}${id === '' ? '' : `#${id}`}${firstClass === '' ? '' : `.${firstClass}`}:nth-child(${String(nth)})`
}

/** 一个元素在原型 HTML 里的完整标识与字符区间。 */
interface ElementEntry {
  readonly path: string
  readonly tag: string
  readonly id: string
  readonly firstClass: string
  readonly start: number
  readonly end: number
}

/** 从单段标识里取标签、id 与首个 class；没有标签时返回 undefined。 */
function identifySegment(segment: string): { readonly tag: string; readonly id: string; readonly firstClass: string } | undefined {
  const tag = /^\s*([a-zA-Z][a-zA-Z0-9-]*)/.exec(segment)?.[1]?.toLowerCase()
  if (tag === undefined || tag === '') return undefined
  return {
    tag,
    id: /#([A-Za-z0-9_-]+)/.exec(segment)?.[1] ?? '',
    firstClass: /\.([A-Za-z0-9_-]+)/.exec(segment)?.[1] ?? '',
  }
}

/**
 * 读取开标签上的 `data-tpl-page-id`：兼容单双引号与无引号。
 * @param openTag - 开标签原文。
 * @returns 页面 id；没有该属性或值为空时返回 undefined。
 */
function templatePageIdOf(openTag: string): string | undefined {
  const match = /(?:^|\s)data-tpl-page-id\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i.exec(openTag)
  const value = (match?.[1] ?? match?.[2] ?? match?.[3] ?? '').trim()
  return value === '' ? undefined : value
}

/**
 * 扫描 HTML 里每个元素的路径、标识与区间，按文档顺序。
 * @param html - 单文件 HTML。
 * @returns 元素条目；嵌套元素按闭合顺序出现。
 */
function scanElements(html: string): ElementEntry[] {
  interface Frame {
    readonly path: string
    readonly tag: string
    readonly id: string
    readonly firstClass: string
    readonly start: number
    children: number
  }
  const entries: ElementEntry[] = []
  const stack: Frame[] = []
  const entryOf = (frame: Frame, end: number): ElementEntry => ({
    path: frame.path,
    tag: frame.tag,
    id: frame.id,
    firstClass: frame.firstClass,
    start: frame.start,
    end,
  })
  for (const token of scanTags(html)) {
    if (token.closing) {
      const frame = stack.pop()
      if (frame !== undefined && frame.tag === token.tag) entries.push(entryOf(frame, token.end))
      continue
    }
    const parent = stack[stack.length - 1]
    if (parent !== undefined) parent.children += 1
    const nth = parent === undefined ? 1 : parent.children
    const segment = segmentOf(token.raw, token.tag, nth)
    // 模板页 section 是画布的页根：路径固定为 section 选择器，不拼 body 与画框父级；
    // 页内元素在它后面顺延自己的段，画布与内核的 domPath 才能对齐。
    const pageId = token.tag === 'section' ? templatePageIdOf(token.raw) : undefined
    // html 段不进路径：路径从 body 起算，空父段不产生多余的 ' > '。
    const path = token.tag === 'html' ? '' : pageId !== undefined
      ? `section[data-tpl-page-id="${pageId}"]`
      : parent?.path === '' || parent === undefined
        ? segment
        : `${parent.path} > ${segment}`
    const identity = identifySegment(segment)
    const frame: Frame = {
      path,
      tag: token.tag,
      id: identity === undefined ? '' : identity.id,
      firstClass: identity === undefined ? '' : identity.firstClass,
      start: token.start,
      children: 0,
    }
    if (VOID_TAGS.has(token.tag)) {
      if (path !== '') entries.push(entryOf(frame, token.end))
      continue
    }
    stack.push(frame)
  }
  return entries
}

/**
 * 用 domPath 在已落盘 HTML 里定位元素，不做整页重写。
 * @param html - 已落盘的单文件 HTML。
 * @param domPath - 检查器上报的从 body 到元素的路径。
 * @returns 元素的字符区间；找不到时返回 undefined。
 */
function locateByDomPath(html: string, domPath: string): ElementSpan | undefined {
  const found = scanElements(html).find(entry => entry.path === domPath)
  return found === undefined ? undefined : { start: found.start, end: found.end }
}

/**
 * 从 domPath 里读出模板页 section 标识；兼容单双引号，属性名不区分大小写。
 * @param domPath - 画布上报的 DOM 路径。
 * @returns section 选择器与页面 id；不含模板页标识时返回 undefined。
 */
function templateSectionSelectorOf(domPath: string): { readonly selector: string; readonly pageId: string } | undefined {
  const match = /(?:^|>)\s*section\s*\[\s*data-tpl-page-id\s*=\s*(?:"([^"]*)"|'([^']*)')\s*\]/i.exec(domPath)
  if (match === null) return undefined
  const pageId = (match[1] ?? match[2] ?? '').trim()
  if (pageId === '') return undefined
  return { selector: `section[data-tpl-page-id="${pageId}"]`, pageId }
}

/**
 * 只保留模板页 section 范围内的元素条目；section 本身缺失时返回空数组。
 * @param entries - 全文档元素条目。
 * @param selector - 模板页 section 选择器。
 * @returns 该页作用域内的条目。
 */
function entriesInsideSection(entries: readonly ElementEntry[], selector: string): ElementEntry[] {
  const section = entries.find(entry => entry.path === selector)
  if (section === undefined) return []
  return entries.filter(entry => entry.start >= section.start && entry.end <= section.end)
}

/**
 * 按 domPath 定位要改的元素：先整条路径精确匹配，未命中时按末段的标签/id/class 唯一匹配。
 * domPath 里带模板页 section 标识时，降级匹配只在该页作用域内进行，绝不跨页误改。
 * 降级匹配不到唯一元素就报错，绝不猜、也不静默跳过。
 * @param html - 当前 HTML。
 * @param domPath - 画布上报的 DOM 路径。
 * @param tool - 报错时指名的工具名。
 * @returns 命中的元素区间。
 */
function locateForPatch(html: string, domPath: string, tool = 'prototype_stage'): ElementSpan {
  const entries = scanElements(html)
  const exact = entries.find(entry => entry.path === domPath)
  if (exact !== undefined) return { start: exact.start, end: exact.end }
  const scoped = templateSectionSelectorOf(domPath)
  const pool = scoped === undefined ? entries : entriesInsideSection(entries, scoped.selector)
  const segments = domPath.split('>')
  const wanted = identifySegment(segments[segments.length - 1] ?? '')
  if (wanted === undefined) {
    throw new Error(`${tool}：domPath「${domPath}」缺少元素标签，无法定位`)
  }
  if (scoped !== undefined && pool.length === 0) {
    throw new Error(`${tool}：原型里找不到模板页「${scoped.pageId}」的 section，请先在画布重新点选`)
  }
  const candidates = pool.filter(entry => entry.tag === wanted.tag
    && (wanted.id === '' || entry.id === wanted.id)
    && (wanted.firstClass === '' || entry.firstClass === wanted.firstClass))
  const [only] = candidates
  if (candidates.length === 1 && only !== undefined) return { start: only.start, end: only.end }
  if (candidates.length === 0) {
    throw new Error(`${tool}：原型里找不到元素「${domPath}」，请先在画布重新点选`)
  }
  throw new Error(`${tool}：domPath「${domPath}」没有精确命中，按末段标识降级匹配到 ${String(candidates.length)} 个元素；请先在画布重新点选该元素`)
}

/** 一段 CSS 里的一条顶层规则：前导选择器或 at-rule、正文与原文。 */
interface CssRule {
  readonly prelude: string
  readonly body: string
  readonly raw: string
}

/**
 * 找到与 `open` 处左花括号配对的右花括号；缺右括号时收在文本末尾。
 * @param css - CSS 原文。
 * @param open - 左花括号下标。
 * @returns 右花括号下标。
 */
function matchingCssBrace(css: string, open: number): number {
  let depth = 0
  for (let index = open; index < css.length; index += 1) {
    if (css[index] === '{') depth += 1
    if (css[index] === '}') {
      depth -= 1
      if (depth === 0) return index
    }
  }
  return css.length - 1
}

/**
 * 把一段 CSS 拆成顶层规则；跳过注释，保留选择器、声明与嵌套规则原文。
 * @param css - 一段 `<style>` 正文。
 * @returns 顶层规则。
 */
function parseCssRules(css: string): CssRule[] {
  const rules: CssRule[] = []
  let index = 0
  while (index < css.length) {
    while (index < css.length) {
      if (/\s/.test(css[index] ?? '')) {
        index += 1
        continue
      }
      if (css.startsWith('/*', index)) {
        const end = css.indexOf('*/', index + 2)
        index = end < 0 ? css.length : end + 2
        continue
      }
      break
    }
    const open = css.indexOf('{', index)
    if (open < 0) break
    const prelude = css.slice(index, open).trim()
    const close = matchingCssBrace(css, open)
    rules.push({
      prelude,
      body: css.slice(open + 1, close),
      raw: css.slice(index, close + 1).trim(),
    })
    index = close + 1
  }
  return rules
}

/** 把类名转成 CSS 选择器里可安全使用的字面量。 */
function escapeSelectorName(name: string): string {
  return name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * 递归挑出命中类名或关键词的 CSS 规则；`@media` 等分组规则保留外层原文。
 * @param css - 一段 CSS。
 * @param classes - 目标区块出现过的类名。
 * @param keywords - 用户给的关键词。
 * @returns 命中的规则原文。
 */
function matchedCssRules(css: string, classes: readonly string[], keywords: readonly string[]): string[] {
  const matched: string[] = []
  for (const rule of parseCssRules(css)) {
    if (rule.prelude.startsWith('@')) {
      if (/^@(?:media|supports|layer|container|scope)\b/i.test(rule.prelude)) {
        const inner = matchedCssRules(rule.body, classes, keywords)
        if (inner.length > 0) matched.push(`${rule.prelude} {\n${inner.join('\n')}\n}`)
      }
      continue
    }
    const selectorHit = classes.some(name =>
      new RegExp(`\\.${escapeSelectorName(name)}(?![A-Za-z0-9_-])`).test(rule.prelude))
    const lower = rule.raw.toLowerCase()
    const keywordHit = keywords.some(keyword => lower.includes(keyword.toLowerCase()))
    if (selectorHit || keywordHit) matched.push(rule.raw)
  }
  return matched
}

/**
 * 截取一段文本并压到上限内；两端空白先去掉。
 * @param text - 原文。
 * @param max - 最大字符数。
 * @returns 截断后的文本。
 */
function clipText(text: string, max: number): string {
  const trimmed = text.trim()
  return trimmed.length <= max ? trimmed : trimmed.slice(0, max)
}

/**
 * 收集 HTML 里出现过的类名，去重后按首次出现排序。
 * @param html - HTML 片段。
 * @returns 类名清单。
 */
function classNamesOf(html: string): string[] {
  const names: string[] = []
  for (const match of html.matchAll(/\bclass\s*=\s*["']([^"']*)["']/gi)) {
    for (const name of (match[1] ?? '').split(/\s+/)) {
      const value = name.trim()
      if (value !== '' && !names.includes(value)) names.push(value)
    }
  }
  return names
}

/**
 * 读取目标页 section 内的补丁脚本源码；没有页作用域时取全文档的补丁脚本。
 * @param html - 当前 HTML。
 * @param pageSpan - 目标页 section 区间。
 * @returns 脚本正文数组，总长度不超过 4000 字符。
 */
function patchScriptSources(html: string, pageSpan: TemplatePageSpan | undefined): string[] {
  const scripts: string[] = []
  let budget = 4000
  for (const match of html.matchAll(/<script\b[^>]*\bdata-lcoder-patch-script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)) {
    const start = match.index
    if (pageSpan !== undefined && (start < pageSpan.sectionStart || start > pageSpan.sectionEnd)) continue
    const source = (match[1] ?? '').trim()
    if (source === '' || budget <= 0) continue
    const clipped = source.length <= budget ? source : source.slice(0, budget)
    scripts.push(clipped)
    budget -= clipped.length
  }
  return scripts
}

/** 模板页 section 的字符区间，以及要被替换掉的正文区间。 */
interface TemplatePageSpan {
  readonly sectionStart: number
  readonly sectionEnd: number
  readonly bodyStart: number
  readonly bodyEnd: number
}

/**
 * 找开标签配对的闭标签下标；自闭合或缺少闭合标签时返回 undefined。
 * @param tokens - 结构标签序列。
 * @param openIndex - 开标签下标。
 * @returns 闭标签下标。
 */
function matchingCloseIndex(tokens: readonly TagToken[], openIndex: number): number | undefined {
  const open = tokens[openIndex]
  if (open === undefined || open.closing) return undefined
  let depth = 0
  for (let index = openIndex + 1; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (token === undefined || token.tag !== open.tag) continue
    if (token.closing) {
      if (depth === 0) return index
      depth -= 1
    } else {
      depth += 1
    }
  }
  return undefined
}

/**
 * 按 pageId 找模板页 section：正文区间优先落在 `.lcoder-phone-body` / `.lcoder-desktop-body`，
 * 没有设备正文容器时退回 section 内部，section 属性与其它页一律不动。
 * @param html - 当前模板基准 HTML。
 * @param pageId - 模板页 id。
 * @returns 页区间；找不到 section 时返回 undefined。
 */
function templatePageSpanOf(html: string, pageId: string): TemplatePageSpan | undefined {
  const tokens = scanTags(html)
  const openIndex = tokens.findIndex(token => !token.closing && token.tag === 'section'
    && templatePageIdOf(token.raw) === pageId)
  if (openIndex < 0) return undefined
  const open = tokens[openIndex]
  if (open === undefined) return undefined
  const closeIndex = matchingCloseIndex(tokens, openIndex)
  if (closeIndex === undefined) return undefined
  const close = tokens[closeIndex]
  if (close === undefined) return undefined
  for (let index = openIndex + 1; index < closeIndex; index += 1) {
    const token = tokens[index]
    if (token === undefined || token.closing) continue
    if (!/\bclass\s*=\s*["'][^"']*\b(?:lcoder-phone-body|lcoder-desktop-body)\b/i.test(token.raw)) continue
    const innerCloseIndex = matchingCloseIndex(tokens, index)
    const innerClose = innerCloseIndex === undefined ? undefined : tokens[innerCloseIndex]
    if (innerClose === undefined || innerCloseIndex === undefined || innerCloseIndex > closeIndex) continue
    return { sectionStart: open.start, sectionEnd: close.end, bodyStart: token.end, bodyEnd: innerClose.start }
  }
  return { sectionStart: open.start, sectionEnd: close.end, bodyStart: open.end, bodyEnd: close.start }
}

/**
 * 只替换模板页 section 的正文，保留 section 属性、画框与其它页。
 * @param html - 当前模板基准 HTML。
 * @param pageId - 目标模板页 id。
 * @param pageHtml - 该页新的正文 HTML。
 * @returns 替换后的完整模板 HTML。
 * @throws 模板里没有该 pageId 的 section。
 */
function replaceTemplatePageSection(html: string, pageId: string, pageHtml: string): string {
  const span = templatePageSpanOf(html, pageId)
  if (span === undefined) {
    throw new Error(`prototype_stage：模板里找不到 pageId 为「${pageId}」的页面 section，请先在画布确认页面后重试`)
  }
  return html.slice(0, span.bodyStart) + pageHtml + html.slice(span.bodyEnd)
}

/** 按顺序替换页内唯一匹配的原文。 */
function applyPageEdits(source: string, edits: readonly { readonly oldText: string; readonly newText: string }[]): string {
  if (edits.length === 0) throw new Error('prototype_stage：pageEdits 至少需要一项替换')
  let next = source
  for (const [index, { oldText, newText }] of edits.entries()) {
    const item = `prototype_stage：pageEdits 第 ${String(index + 1)} 项`
    if (oldText === '') throw new Error(`${item}的 oldText 不能为空`)
    const first = next.indexOf(oldText)
    if (first === -1) throw new Error(`${item}未匹配到原文，请先 file_read 核对目标页源码`)
    let count = 1
    for (let match = next.indexOf(oldText, first + 1); match !== -1; match = next.indexOf(oldText, match + 1)) {
      count += 1
    }
    if (count > 1) throw new Error(`${item}命中 ${String(count)} 处，请补充前后文使其唯一匹配`)
    next = next.slice(0, first) + newText + next.slice(first + oldText.length)
  }
  return next
}

/** 读取单页暂存源码，只有暂存文件不存在时才读正式分页。 */
function readTemplatePageSource(root: string, pageId: string): string {
  const stagedPath = templateStagedPagePath(root, pageId)
  try {
    return readFileSync(stagedPath, 'utf8')
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
  }
  return readFileSync(templatePagePath(root, pageId), 'utf8')
}

/**
 * 找模板页 section 闭标签的起点；找不到该页时返回 undefined。
 * @param html - 当前 HTML。
 * @param pageId - 模板页 id。
 * @returns 闭标签起点下标。
 */
function templatePageEnd(html: string, pageId: string): number | undefined {
  const tokens = scanTags(html)
  const openIndex = tokens.findIndex(token => !token.closing && token.tag === 'section'
    && templatePageIdOf(token.raw) === pageId)
  if (openIndex < 0) return undefined
  const closeIndex = matchingCloseIndex(tokens, openIndex)
  return closeIndex === undefined ? undefined : tokens[closeIndex]?.start
}

/**
 * 收集 patches 命中的模板页 id，按出现顺序去重。
 * @param patches - 校验后的局部修改。
 * @returns 页面 id 列表；没有页作用域时为空。
 */
function stagePatchPageIds(patches: readonly StagePatch[]): string[] {
  const ids: string[] = []
  for (const patch of patches) {
    const scoped = templateSectionSelectorOf(patch.domPath)
    if (scoped !== undefined && !ids.includes(scoped.pageId)) ids.push(scoped.pageId)
  }
  return ids
}

/** 附加块去重键的 HTML 属性转义：`&`、引号与尖括号都要转义，避免质量门禁把属性值当标签正文。 */
function escapeAttrValue(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** 把 data 属性值里的实体还原成键原文，用于与当前 patch 键比对。 */
function unescapeAttrValue(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

/**
 * 计算本轮附加块的去重键：优先首条 patch 的 domPath（折叠空白），其次目标模板页 id。
 * @param patches - 本轮校验后的局部修改。
 * @param pageIds - patch 命中的模板页 id。
 * @returns 去重键；两者都没有时为空串（等同历史无键块）。
 */
function stageExtraKey(patches: readonly StagePatch[], pageIds: readonly string[]): string {
  const domPath = patches[0]?.domPath.trim().replace(/\s+/g, ' ') ?? ''
  return domPath !== '' ? domPath : pageIds[0] ?? ''
}

/**
 * 读出附加块开标签上的去重键。
 * @param openTag - `<style>` 或 `<script>` 的开标签原文。
 * @param kind - 附加块类型。
 * @returns 键原文；该属性不存在时返回 undefined，历史无键块返回空串。
 */
function extraBlockKey(openTag: string, kind: 'style' | 'script'): string | undefined {
  const attr = new RegExp(
    `(?:^|\\s)data-lcoder-patch-${kind}(?:\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>]+)))?`,
    'i',
  ).exec(openTag)
  if (attr === null) return undefined
  return unescapeAttrValue(attr[1] ?? attr[2] ?? attr[3] ?? '')
}

/**
 * 移除区域内同键与历史无键的附加块；其它键、其它页与普通样式脚本一律原样保留。
 * @param region - 目标 section 正文或整页 HTML。
 * @param kind - 附加块类型。
 * @param key - 本轮去重键。
 * @returns 清掉旧块后的区域。
 */
function withoutPatchBlocks(region: string, kind: 'style' | 'script', key: string): string {
  const block = new RegExp(`<${kind}\\b[^>]*>[\\s\\S]*?<\\/${kind}\\s*>`, 'gi')
  return region.replace(block, (matched) => {
    const openEnd = matched.indexOf('>')
    const existing = extraBlockKey(matched.slice(0, openEnd + 1), kind)
    if (existing === undefined) return matched
    return existing === '' || existing === key ? '' : matched
  })
}

/**
 * 把 patches 模式下的附加样式与脚本挂到目标末尾，同键只保留最新一份。
 *
 * 目标页由 patch 的 domPath 里的 `section[data-tpl-page-id]` 决定：跨多页时每页各挂一份，
 * 没有页作用域时挂页面末尾（`</body>` 前）。带页作用域时，附加样式若不以 `@scope`
 * 开头会自动包成 `@scope (section[data-tpl-page-id="<pageId>"])`，避免一页的局部样式
 * 泄漏到其它页；已经写好的 `@scope` 原样保留，不重复嵌套。块上写入去重键，重新挂载前
 * 先移除目标范围内同键与历史无键的旧块，连续打磨不会叠加多份样式或脚本。未传的 kind
 * 保留原块不动。
 * @param html - 已应用 patches 的 HTML。
 * @param pageIds - patch 命中的模板页 id。
 * @param key - 本轮附加块的去重键。
 * @param css - 附加样式正文；缺省表示不改动已有样式块。
 * @param script - 附加脚本正文；缺省表示不改动已有脚本块。
 * @returns 挂好附加块的 HTML。
 * @throws 附加正文试图提前闭合标签，或目标模板页 section 不存在。
 */
function injectStageExtras(
  html: string,
  pageIds: readonly string[],
  key: string,
  css: string | undefined,
  script: string | undefined,
): string {
  if (css === undefined && script === undefined) return html
  if (css !== undefined && /<\/style/i.test(css)) {
    throw new Error('prototype_stage 的 extraCss 不能含 </style>，请只给样式正文')
  }
  if (script !== undefined && /<\/script/i.test(script)) {
    throw new Error('prototype_stage 的 extraScript 不能含 </script>，请只给脚本正文')
  }
  const keyAttr = key === '' ? '' : `="${escapeAttrValue(key)}"`
  const scopeCss = (cssText: string, pageId: string): string =>
    cssText.trim().startsWith('@scope')
      ? cssText
      : `@scope (section[data-tpl-page-id="${escapeAttrValue(pageId)}"]) {\n${cssText}\n}`
  const snippetFor = (pageId: string | undefined): string => {
    const styled = css === undefined
      ? undefined
      : pageId === undefined ? css : scopeCss(css, pageId)
    return [
      ...styled === undefined ? [] : [`<style data-lcoder-patch-style${keyAttr}>${styled}</style>`],
      ...script === undefined ? [] : [`<script data-lcoder-patch-script${keyAttr}>${script}</script>`],
    ].join('\n')
  }
  const withoutStale = (region: string): string => {
    let cleaned = region
    if (css !== undefined) cleaned = withoutPatchBlocks(cleaned, 'style', key)
    if (script !== undefined) cleaned = withoutPatchBlocks(cleaned, 'script', key)
    return cleaned
  }
  const targets: { readonly start: number; readonly end: number; readonly pageId: string | undefined }[] = []
  for (const pageId of new Set(pageIds)) {
    const span = templatePageSpanOf(html, pageId)
    const end = templatePageEnd(html, pageId)
    if (span === undefined || end === undefined) {
      throw new Error(`prototype_stage：原型里找不到模板页「${pageId}」的 section，附加样式与脚本无处可挂`)
    }
    targets.push({ start: span.sectionStart, end, pageId })
  }
  if (targets.length === 0) {
    const lower = html.toLowerCase()
    const bodyEnd = lower.lastIndexOf('</body>')
    const htmlEnd = lower.lastIndexOf('</html>')
    const end = bodyEnd >= 0 ? bodyEnd : htmlEnd
    targets.push({ start: 0, end: end < 0 ? html.length : end, pageId: undefined })
  }
  let next = html
  for (const target of [...targets].sort((left, right) => right.end - left.end)) {
    const cleaned = withoutStale(next.slice(target.start, target.end))
    next = `${next.slice(0, target.start)}${cleaned}${snippetFor(target.pageId)}\n${next.slice(target.end)}`
  }
  return next
}

/** 校验模型给出的新元素片段：单个成对闭合的根元素，且无脚本与外链。 */
function assertNewHtml(newHtml: string, tool = 'prototype_patch'): string {
  const html = newHtml.trim()
  const tokens = scanTags(html)
  const open = tokens[0]
  // 根元素必须在片段开头；它配对的闭标签必须是最后一个标签并收在片段末尾，
  // 这样根内嵌套同名标签（如 div 里再套 div）不会被误判成多个并列元素。
  const closeIndex = open === undefined || open.closing || open.start !== 0
    ? undefined
    : matchingCloseIndex(tokens, 0)
  const close = closeIndex === undefined ? undefined : tokens[closeIndex]
  if (close === undefined || closeIndex !== tokens.length - 1 || close.end !== html.length) {
    throw new Error(`${tool} 的 newHtml 必须是单个标签成对闭合的 HTML 片段 / 只能替换一个元素`)
  }
  if (/<script\b|<iframe\b|<object\b|<embed\b/i.test(html)
    || /\b(?:href|src)\s*=\s*["']\s*https?:\/\//i.test(html)
    || /@import\b|url\(\s*["']?\s*https?:\/\//i.test(html)) {
    throw new Error(`${tool} 的 newHtml 不能含脚本、外链或外部样式`)
  }
  if (Buffer.byteLength(html, 'utf8') > MAX_HTML_BYTES) {
    throw new Error(`${tool} 的 newHtml 超过 ${String(MAX_HTML_BYTES)} 字节上限`)
  }
  return html
}

/** 校验并规范化 CSS 声明，只允许 `属性: 值` 形式，禁止注入样式表或外链。 */
function assertNewCss(newCss: string, tool = 'prototype_patch'): string {
  const declarations: string[] = []
  for (const part of newCss.split(';')) {
    const declaration = part.trim()
    if (declaration === '') continue
    const match = /^([a-z][a-z0-9-]*)\s*:\s*([^;{}]+)$/i.exec(declaration)
    if (match === null || /url\s*\(|expression\s*\(|https?:/i.test(declaration)) {
      throw new Error(`${tool} 的 newCss 只能是安全的 \`属性: 值\` 声明`)
    }
    declarations.push(`${match[1]}: ${(match[2] ?? '').trim()}`)
  }
  if (declarations.length === 0) throw new Error(`${tool} 的 newCss 没有有效声明`)
  return declarations.join('; ')
}

/**
 * 把内联样式文本解析成「属性 → 值」：属性名小写去空白，同名后者覆盖前者。
 * @param styleText - `style` 属性原文，或 `属性: 值; ...` 声明串。
 * @returns 去重后的声明表，顺序按首次出现。
 */
function styleDeclarationMap(styleText: string): Map<string, string> {
  const declarations = new Map<string, string>()
  for (const part of styleText.split(';')) {
    const declaration = part.trim()
    if (declaration === '') continue
    const colon = declaration.indexOf(':')
    if (colon < 0) continue
    const property = declaration.slice(0, colon).trim().toLowerCase()
    const value = declaration.slice(colon + 1).trim()
    if (!/^[a-z][a-z0-9-]*$/.test(property) || value === '') continue
    declarations.set(property, value)
  }
  return declarations
}

/** 把声明表还原成 `属性: 值; …`，同名属性只保留最后一次的值。 */
function serializeStyleDeclarations(declarations: Map<string, string>): string {
  return [...declarations].map(([property, value]) => `${property}: ${value}`).join('; ')
}

/** 只改目标元素的开标签 style 属性，不触碰页面其余部分；内联声明按属性合并去重。 */
function withCss(html: string, span: ElementSpan, css: string): string {
  const openEnd = html.indexOf('>', span.start)
  if (openEnd < 0 || openEnd >= span.end) throw new Error('prototype_patch 找不到目标元素的开标签')
  const openTag = html.slice(span.start, openEnd + 1)
  const existing = /\sstyle\s*=\s*["']([^"']*)["']/i.exec(openTag)
  const merged = existing === null ? new Map<string, string>() : styleDeclarationMap(existing[1] ?? '')
  for (const [property, value] of styleDeclarationMap(css)) merged.set(property, value)
  const safe = serializeStyleDeclarations(merged).replace(/["']/g, '')
  let next: string
  if (existing === null) {
    next = `${openTag.slice(0, -1).replace(/\s*\/?$/, '')} style="${safe}">`
  } else {
    const [matched = ''] = existing
    next = openTag.replace(matched, ` style="${safe}"`)
  }
  return html.slice(0, span.start) + next + html.slice(openEnd + 1)
}

/** 工具参数里的一条局部修改；字段都由模型直接给，逐条校验后才应用。 */
interface StagePatchArg {
  readonly domPath?: string
  readonly action?: string
  readonly newHtml?: string
  readonly newCss?: string
}

/** 校验后的一条局部修改；载荷随 action 固定，应用时不需要再判空。 */
type StagePatch =
  | { readonly domPath: string; readonly action: 'remove' }
  | { readonly domPath: string; readonly action: 'replace'; readonly newHtml: string }
  | { readonly domPath: string; readonly action: 'style'; readonly newCss: string }

/**
 * 校验局部修改列表：每条都要非空 domPath、明确的 action 与对应载荷。
 * @param raw - 模型给的 patches 数组。
 * @returns 归一后的局部修改，顺序与应用顺序一致。
 */
function stagePatchesOf(raw: readonly StagePatchArg[] | undefined): StagePatch[] {
  const patches: StagePatch[] = []
  for (const [index, patch] of (raw ?? []).entries()) {
    const position = `第 ${String(index + 1)} 条 patch`
    const domPath = (patch.domPath ?? '').trim()
    if (domPath === '') throw new Error(`prototype_stage 的${position}缺 domPath：要改哪个元素`)
    if (patch.action === 'remove') {
      patches.push({ domPath, action: 'remove' })
      continue
    }
    if (patch.action === 'replace') {
      const newHtml = (patch.newHtml ?? '').trim()
      if (newHtml === '') throw new Error(`prototype_stage 的${position}是 replace：必须给非空 newHtml`)
      patches.push({ domPath, action: 'replace', newHtml })
      continue
    }
    if (patch.action === 'style') {
      const newCss = (patch.newCss ?? '').trim()
      if (newCss === '') throw new Error(`prototype_stage 的${position}是 style：必须给非空 newCss`)
      patches.push({ domPath, action: 'style', newCss })
      continue
    }
    throw new Error(`prototype_stage 的${position} action 只能是 remove、replace 或 style`)
  }
  return patches
}

/**
 * 按顺序把局部修改应用到 HTML；每条都必须命中目标元素，不静默跳过。
 * @param html - 基准 HTML。
 * @param patches - 校验后的局部修改。
 * @returns 应用后的 HTML。
 */
function applyStagePatches(html: string, patches: readonly StagePatch[]): string {
  let next = html
  for (const patch of patches) {
    const span = locateForPatch(next, patch.domPath)
    switch (patch.action) {
      case 'remove':
        next = next.slice(0, span.start) + next.slice(span.end)
        break
      case 'replace':
        next = next.slice(0, span.start) + assertNewHtml(patch.newHtml, 'prototype_stage') + next.slice(span.end)
        break
      case 'style':
        next = withCss(next, span, assertNewCss(patch.newCss, 'prototype_stage'))
        break
    }
  }
  return next
}

/**
 * 取局部修改的基准 HTML：优先当前暂存版，其次正式版；都没有就要求先传完整 html。
 * @param root - 规格根。
 * @param scopeDir - 作用域目录名；需求编号或项目级目录。
 * @returns 基准 HTML。
 */
function stageBaseHtml(root: string, scopeDir: string): string {
  const stagedBase = readStagedPrototype(root, scopeDir)
  if (stagedBase !== null && stagedBase.html.trim() !== '') return stagedBase.html
  const committed = readPrototypeHtml(root, scopeDir)
  if (committed !== undefined && committed.trim() !== '') return committed
  throw new Error('prototype_stage：当前作用域还没有原型可供局部修改；先传完整 html 生成首版')
}

/**
 * 取质量门禁用的需求正文：需求级作用域用它自己的正文，项目级作用域用最近一条需求的正文；
 * 模板精调作用域没有业务需求正文，返回空串，让关键词命中率按满分处理。
 * @param root - 规格根。
 * @param scopeDir - 作用域目录名；需求编号、项目级目录或模板精调目录。
 * @returns 需求正文；没有需求时为空串。
 */
function prototypeScopeText(root: string, scopeDir: string): string {
  if (isTemplateScopeDir(scopeDir)) return ''
  if (!isProjectScopeDir(scopeDir)) return readRequirementDocument(root, scopeDir) ?? ''
  const latest = listRequirementIds(root).at(-1)
  return latest === undefined ? '' : readRequirementDocument(root, latest) ?? ''
}

/**
 * 取项目全部需求正文，按需求编号拼接；蓝图覆盖核对看全量 PRD，而不是最近一条。
 * @param root - 规格根。
 * @returns 全部需求正文；没有需求时为空串。
 */
function projectRequirementText(root: string): string {
  return listRequirementIds(root)
    .map(id => readRequirementDocument(root, id) ?? '')
    .filter(text => text.trim() !== '')
    .join('\n\n')
}

/**
 * 读蓝图里的全部功能；没有蓝图时为空数组，质量要求保持历史行为。
 * @param root - 规格根。
 * @returns 两端功能合并后的列表。
 * @throws 蓝图文件存在但内容非法。
 */
function blueprintQualityFeatures(root: string): readonly BlueprintFeature[] {
  const blueprint = readBlueprint(root)
  if (blueprint === undefined) return []
  return [...blueprintFeaturesOf(blueprint, 'user'), ...blueprintFeaturesOf(blueprint, 'admin')]
}

/**
 * 从已落盘的设计系统包推导质量门禁的附加要求。
 *
 * 有 `tokens.css` 就要求原型复用核心变量；`user/` 与 `admin/` 同时存在说明是双端产品，
 * 要求同屏两个视图；任一规范声明了 `[data-theme="dark"]` 就要求原型同样支持暗夜主题。
 * 有蓝图时追加两端全部功能的模块覆盖要求；没有落盘规范与蓝图时返回空要求，历史行为不变。
 * @param root - 规格根。
 * @returns 附加质量要求。
 */
function designSystemQualityOptions(root: string): PrototypeQualityOptions {
  const features = blueprintQualityFeatures(root)
  const featureOption: PrototypeQualityOptions = features.length === 0 ? {} : { requiredFeatures: features }
  const portalTokens = (['user', 'admin'] as const)
    .map(portal => join(designSystemDir(root, portal), 'tokens.css'))
    .filter(path => existsSync(path))
  const sharedTokens = join(designSystemDir(root, 'default'), 'tokens.css')
  const tokenFiles = [...(existsSync(sharedTokens) ? [sharedTokens] : []), ...portalTokens]
  if (tokenFiles.length === 0) return featureOption
  const declaresDark = tokenFiles.some(path => /\[data-theme\s*=\s*["']dark["']\]/.test(readFileSync(path, 'utf8')))
  return {
    designSystemRequired: true,
    ...(portalTokens.length === 2 ? { requireDualPortal: true } : {}),
    ...(declaresDark ? { requireDarkTheme: true } : {}),
    ...featureOption,
  }
}

/**
 * 单端质量门禁的要求：只认该端自己的设计系统包，缺该端时退回默认包。
 *
 * 不要求单端里同时出现两个端标识；端容器由宿主装配时补上，模型只写这一端。
 * 有蓝图时只要求该端自己的功能，不会因为另一端少模块而误判。
 * @param root - 规格根。
 * @param portal - 本次生成的端。
 * @returns 附加质量要求。
 */
function portalQualityOptions(root: string, portal: PrototypePortalSlot): PrototypeQualityOptions {
  const blueprint = readBlueprint(root)
  const features = blueprint === undefined ? [] : blueprintFeaturesOf(blueprint, portal)
  const featureOption: PrototypeQualityOptions = features.length === 0 ? {} : { requiredFeatures: features }
  const portalTokens = join(designSystemDir(root, portal), 'tokens.css')
  const sharedTokens = join(designSystemDir(root, 'default'), 'tokens.css')
  const tokensPath = existsSync(portalTokens) ? portalTokens : existsSync(sharedTokens) ? sharedTokens : undefined
  if (tokensPath === undefined) return featureOption
  const declaresDark = /\[data-theme\s*=\s*["']dark["']\]/.test(readFileSync(tokensPath, 'utf8'))
  return {
    designSystemRequired: true,
    ...(declaresDark ? { requireDarkTheme: true } : {}),
    ...featureOption,
  }
}

/** 分片工具拒绝的引用与调用；命中即不落盘。 */
const CHUNK_FORBIDDEN: readonly { readonly pattern: RegExp; readonly label: string }[] = [
  { pattern: /https?:\/\//i, label: 'http(s) 外链' },
  { pattern: /<iframe\b/i, label: '<iframe>' },
  { pattern: /<object\b|<embed\b/i, label: '<object>/<embed>' },
  { pattern: /<script\b[^>]*\bsrc\s*=/i, label: '外部 <script src>' },
  { pattern: /@import\b|<link\b[^>]*rel\s*=\s*["']stylesheet/i, label: '外部样式' },
  { pattern: /\balert\s*\(/i, label: '原生 alert(' },
]

/**
 * 校验一段分片正文没有外链、内嵌框架与原生弹窗。
 * @param content - 外壳 HTML 或分片脚本。
 * @throws 命中任一禁止项时点名拒绝。
 */
function assertChunkSafety(content: string): void {
  const hit = CHUNK_FORBIDDEN.find(entry => entry.pattern.test(content))
  if (hit !== undefined) {
    throw new Error(`prototype_stage_chunk：content 不能含${hit.label}；只允许自包含的内联样式与脚本`)
  }
}

/**
 * 校验端外壳至少是一段 HTML：纯文本或没有闭合的完整文档都拒收。
 *
 * 外壳不写模块内容：出现 `data-feature` 说明把模块容器提前写进了骨架，
 * 会让覆盖率门禁在缺少分片时误判通过，直接拒收。
 * @param content - 外壳正文。
 * @throws 没有标签、完整文档缺 `</html>`，或提前写了 `data-feature` 模块容器。
 */
function assertShellHtml(content: string): void {
  if (!/<[a-zA-Z][^>]*>/.test(content)) {
    throw new Error('prototype_stage_chunk：kind 为 shell 时 content 必须是 HTML 片段或完整文档，含导航与视图容器')
  }
  if (/^<!doctype\s+html\b|^<html\b/i.test(content) && !/<\/html\s*>/i.test(content)) {
    throw new Error('prototype_stage_chunk：content 是完整文档但缺少 </html>，请补齐后重试')
  }
  if (/data-feature\s*=/i.test(content)) {
    throw new Error('prototype_stage_chunk：kind 为 shell 时不要写 data-feature 模块容器；功能模块只能由分片提交，外壳只放导航与视图容器')
  }
}

/**
 * 校验分片脚本语法。
 * @param content - 分片脚本正文。
 * @throws 语法错误时给出位置与原因。
 */
function assertChunkScript(content: string): void {
  try {
    new Script(content, { filename: 'prototype-chunk.js' })
  } catch (cause: unknown) {
    throw new Error(`prototype_stage_chunk：content 不是合法的 JavaScript：${cause instanceof Error ? cause.message : String(cause)}`)
  }
}

/**
 * 解析 1 到 4 条人话摘要。
 * @param raw - 工具入参里的 summary。
 * @param tool - 报错时指名的工具。
 * @returns 去空白后的摘要。
 * @throws 不是 1 到 4 条非空字符串。
 */
function readSummary(raw: unknown, tool: string): string[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 4
    || raw.some(item => typeof item !== 'string' || item.trim() === '')) {
    throw new Error(`${tool} 的 summary 必须是 1 到 4 条非空的人话摘要`)
  }
  return raw.map((item: string) => item.trim())
}

/**
 * 建原型工具；可见性由 `surface.ts` 白名单决定，新增默认不可见。
 * @param rootInput - 规格根解析（按会话工作区）。
 * @returns 原型落盘、暂存、功能蓝图与分片生成的工具定义。
 */
export function createPrototypeTools(rootInput: RootInput): ToolDefinition[] {
  return [
    defineTool({
      name: 'prototype_draft',
      description:
        '把一条需求的 HTML 原型写到 `.spec/prototypes/<需求编号>/index.html`，并把路径与生成时刻登记进该需求 YAML 的可选 prototype 字段。html 是完整单文件 HTML（内联 CSS、无外部依赖、无脚本），非空且不超过 512KB；requirement 是已存在的需求编号。referenceSummary 是网页样式摘要文本，referenceImages 是参考图在 `.spec` 内的相对路径数组，二者可选。重复调用覆盖同一路径。只落盘与登记，不执行网页内容。',
      parameters: {
        requirement: { type: 'string', required: true, description: '需求编号，如 REQ-01；需求必须已存在' },
        html: { type: 'string', required: true, description: '完整单文件 HTML，内联 CSS、无脚本、无外部依赖；≤512KB' },
        referenceSummary: { type: 'string', description: '网页样式摘要文本；可选' },
        referenceImages: {
          type: 'array',
          items: { type: 'string' },
          description: '参考图在 .spec 内的相对路径，如 prototypes/REQ-01/refs/a.png；可选',
        },
      },
      output: { schema: { type: 'json' }, render: renderJson },
      // oxlint-disable-next-line typescript/require-await -- execute 的契约要求返回 Promise（ToolDefinition.execute），这里是同步实现。
      async execute(args, exec) {
        const root = resolveRoot(rootInput, exec)
        if (!hasSpecRoot(root)) {
          throw new Error('这个仓库还没有 .spec 规格库；先起草一条需求，原型才有落点')
        }

        const id = assertRequirementId(args.requirement.trim())
        const requirement = loadRequirement(root, id)
        const html = assertHtml(args.html)
        const references = (args.referenceImages ?? []).map(path => assertPrototypeRelativePath(root, id, path))
        const referenceSummary = args.referenceSummary?.trim()
        const generatedAt = new Date().toISOString()

        // 质量门禁先于任何写盘：失败只回结构化原因，磁盘上一个字节都不动。
        const quality = validatePrototypeHtml(html, readRequirementDocument(root, id) ?? '')
        if (!quality.ok) {
          return {
            ok: false,
            requirement_id: id,
            failed: quality.failed.map(issue => ({ code: issue.code, message: issue.message })),
            keywords: {
              hitRate: quality.keywords.hitRate,
              hits: [...quality.keywords.hits],
              misses: [...quality.keywords.misses],
            },
            retry: '按 failed 里的失败项修正 HTML 后重试 1 到 2 次；本次没有写入任何文件。',
            reason: describeFailures(quality),
          }
        }

        const target = prototypePath(root, id, 'index.html')
        // 先写好 HTML 与字段对象，再落盘：任一步骤失败都不改磁盘。
        mkdirSync(dirname(target), { recursive: true })
        writeFileSync(target, html, 'utf8')
        const prototype: RequirementPrototype = {
          path: `prototypes/${id}/index.html`,
          generatedAt,
          ...(referenceSummary === undefined || referenceSummary === '' ? {} : { referenceSummary }),
          references,
          quality: {
            passed: [...quality.passed],
            failed: quality.failed.map(issue => ({ code: issue.code, message: issue.message })),
            keywordHitRate: quality.keywords.hitRate,
            keywords: [...quality.keywords.keywords],
            hits: [...quality.keywords.hits],
            misses: [...quality.keywords.misses],
          },
          ...(requirement.prototype?.adoptedAt === undefined ? {} : { adoptedAt: requirement.prototype.adoptedAt }),
        }
        try {
          saveRequirement(root, { ...requirement, prototype })
        } catch (error) {
          // 字段写失败时删掉刚写的 HTML，不留「有文件没有字段」的半成品。
          rmSync(target, { force: true })
          throw error
        }

        return {
          ok: true,
          requirement_id: id,
          path: prototype.path,
          generated_at: generatedAt,
          references,
          bytes: Buffer.byteLength(html, 'utf8'),
          quality: {
            passed: [...quality.passed],
            keywordHitRate: quality.keywords.hitRate,
            keywords: [...quality.keywords.keywords],
            hits: [...quality.keywords.hits],
            misses: [...quality.keywords.misses],
          },
          note: '原型已落盘并登记到需求的 prototype 字段。客户端负责在隔离 iframe 里只读预览；本工具不执行网页内容。',
        }
      },
    }),
    defineTool({
      name: 'prototype_patch',
      description:
        '对已落盘的单文件 HTML 原型做元素级修改：按 domPath 定位一个元素，用 newHtml 替换它或只改它的 style。requirement 是已存在且已有原型的需求编号，domPath 来自预览窗口的点选上报，instruction 是用户修改要求。newHtml 与 newCss 只填一个；newHtml 是单个成对闭合、无脚本无外链的 HTML 片段，newCss 是安全的 `属性: 值` 声明。重新跑质量门禁后才落盘，失败不动任何文件。',
      parameters: {
        requirement: { type: 'string', required: true, description: '需求编号，如 REQ-01；必须已存在原型' },
        domPath: { type: 'string', required: true, description: '从 body 到元素的 DOM 路径，由预览窗口点选上报' },
        instruction: { type: 'string', required: true, description: '用户的元素级修改要求' },
        newHtml: { type: 'string', description: '替换该元素的单个 HTML 片段；与 newCss 二选一' },
        newCss: { type: 'string', description: '只改样式时的 CSS 声明，如 `color: #333`；与 newHtml 二选一' },
      },
      output: { schema: { type: 'json' }, render: renderJson },
      // oxlint-disable-next-line typescript/require-await -- execute 的契约要求返回 Promise（ToolDefinition.execute），这里是同步实现。
      async execute(args, exec) {
        const root = resolveRoot(rootInput, exec)
        if (!hasSpecRoot(root)) {
          throw new Error('这个仓库还没有 .spec 规格库；没有原型可供修改')
        }

        const id = assertRequirementId(args.requirement.trim())
        const requirement = loadRequirement(root, id)
        const domPath = args.domPath.trim()
        const instruction = args.instruction.trim()
        if (domPath === '') throw new Error('prototype_patch 需要非空 domPath')
        if (instruction === '') throw new Error('prototype_patch 需要非空 instruction')

        const hasHtml = typeof args.newHtml === 'string' && args.newHtml.trim() !== ''
        const hasCss = typeof args.newCss === 'string' && args.newCss.trim() !== ''
        if (hasHtml === hasCss) throw new Error('prototype_patch 需要且只需要 newHtml 或 newCss 中的一个')
        const replacement = hasHtml ? assertNewHtml(args.newHtml as string) : undefined
        const css = hasCss ? assertNewCss(args.newCss as string) : undefined

        const target = prototypePath(root, id, 'index.html')
        if (!existsSync(target)) throw new Error('prototype_patch：该需求还没有原型，先用 prototype_draft 生成')
        const original = readFileSync(target, 'utf8')
        const span = locateByDomPath(original, domPath)
        if (span === undefined) throw new Error(`prototype_patch：找不到元素 ${domPath}，请重新在预览窗口点选`)

        const patched = replacement === undefined
          ? withCss(original, span, css as string)
          : original.slice(0, span.start) + replacement + original.slice(span.end)

        // 质量门禁先于任何写盘：失败只回结构化原因，磁盘上一个字节都不动。
        const quality = validatePrototypeHtml(patched, readRequirementDocument(root, id) ?? '')
        if (!quality.ok) {
          return {
            ok: false,
            requirement_id: id,
            domPath,
            failed: quality.failed.map(issue => ({ code: issue.code, message: issue.message })),
            retry: '按 failed 里的失败项修正 patch 后重试 1 到 2 次；本次没有写入任何文件。',
            reason: describeFailures(quality),
          }
        }

        const generatedAt = new Date().toISOString()
        const prototype: RequirementPrototype = {
          path: `prototypes/${id}/index.html`,
          generatedAt,
          ...(requirement.prototype?.referenceSummary === undefined || requirement.prototype.referenceSummary === ''
            ? {}
            : { referenceSummary: requirement.prototype.referenceSummary }),
          references: [...(requirement.prototype?.references ?? [])],
          quality: {
            passed: [...quality.passed],
            failed: quality.failed.map(issue => ({ code: issue.code, message: issue.message })),
            keywordHitRate: quality.keywords.hitRate,
            keywords: [...quality.keywords.keywords],
            hits: [...quality.keywords.hits],
            misses: [...quality.keywords.misses],
          },
          ...(requirement.prototype?.adoptedAt === undefined ? {} : { adoptedAt: requirement.prototype.adoptedAt }),
        }
        writeFileSync(target, patched, 'utf8')
        try {
          saveRequirement(root, { ...requirement, prototype })
        } catch (error) {
          // 字段写失败时恢复原 HTML，不留「新文件配旧字段」的半成品。
          writeFileSync(target, original, 'utf8')
          throw error
        }

        return {
          ok: true,
          requirement_id: id,
          domPath,
          instruction,
          path: prototype.path,
          generated_at: generatedAt,
          bytes: Buffer.byteLength(patched, 'utf8'),
          note: '元素级修改已落盘并通过质量校验。客户端负责刷新预览窗口；本工具不执行网页内容。',
        }
      },
    }),
    defineTool({
      name: 'prototype_stage',
      description:
        '把一次交互/多轮打磨的原型改动暂存为 staged.json，不覆盖正式版 index.html、不改需求正文。requirementId 可选：不传时把改动暂存为项目级统一活原型（.spec/prototypes/__project__/），传需求编号时暂存到该需求自己的原型，传保留值 "__template__" 时暂存到模板精调作用域（.spec/prototypes/__template__/）：模板精调只打磨当前官方模板，不读也不改任何业务需求正文与项目级正式原型，不接受 portal 分端写入。双端产品拆分生成时每次只提交一端：传 portal（user 或 admin）且 html 只写该端完整页面，不要包含另一端、不要手写端切换条；宿主把两端分别落到 .spec/prototypes/__project__/portals/，两端齐全后自动装配成一份双端单文件并注入主题与端切换运行时。html 是完整单文件 HTML（非空、≤512KB、无外链脚本）；多页模板局部小改优先用 pageId + pageEdits 精确替换，免去重吐整页；整页大改再用 pageId + pageHtml 提交完整正文（可带本页局部 `<style>` 与轻量 `<script>`），pageId 填该页 data-tpl-page-id，宿主落盘到 `.spec/prototypes/__template__/staged/<pageId>.html` 并自动做 `@scope` 隔离，避免跨页污染与旧样式堆叠；改页前先 file_read 该页暂存（`staged/<pageId>.html` 优先，否则 `pages/<pageId>.html`），不要读取或搜索 staged.json；pageEdits 与 pageHtml 二选一，不能和 html、portal 混用。多页模板工作区（manifest.json 已存在）只接受按页提交，拒绝 patches、extraCss 与 extraScript；没有多页工作区的模板精调与需求原型仍可用 patches 兜底：按 domPath 对当前基准（暂存版优先，其次正式版）做 remove/replace/style，不必重吐整份 HTML；把点选元素改成轮播、弹窗、抽屉、Tab 等复杂交互组件时用 patches + extraCss + extraScript 一次完成（newHtml 只放结构，样式与脚本分别放 extraCss、extraScript），宿主会把局部样式与脚本挂到目标模板页 section 末尾（有 pageId 作用域时 extraCss 自动包 `@scope (section[data-tpl-page-id="<pageId>"])`，无 pageId 作用域时挂页面末尾），仍要过质量门禁。传 portal 时只收完整 html。changeKind 区分 visual（只动表现）与 business（涉及业务口径），summary 是 1 到 4 条人话摘要，changedDomPaths 是本次涉及的元素路径（patch 的 domPath 会自动并入）。requirementProposedContent 可选，给出拟定的需求正文全文；正文基线由宿主读盘取得，不采信模型传入的旧正文，项目级与模板精调暂存不改任何需求正文。先过质量门禁，失败不动任何文件；确认后由宿主受控提交落盘。',
      parameters: {
        requirementId: { type: 'string', description: '需求编号，如 REQ-01；可选，不传表示项目级统一活原型，传 "__template__" 表示模板精调作用域' },
        portal: {
          type: 'string',
          enum: ['user', 'admin'],
          description: '本次只提交的一端：user 用户端或 admin 管理端；可选，不传表示提交完整单端或双端页面。传了它只写该端完整 html，宿主自动装配双端',
        },
        html: { type: 'string', description: '大范围改版时的完整单文件 HTML，内联 CSS、无脚本外链；与 patches 至少给一个，≤512KB' },
        pageId: { type: 'string', description: '模板精调专用：要替换正文的模板页 id（画布上 section 的 data-tpl-page-id），搭配 pageHtml 或 pageEdits，且 requirementId 只能是 "__template__"' },
        pageHtml: { type: 'string', description: '模板精调专用：该页完整正文，可带本页局部 style 与轻量 script；落盘到 staged/<pageId>.html 并自动 @scope 隔离，保留 section 属性与其它页。与 pageId 同时传，不能和 pageEdits、html、portal、patches 混用' },
        pageEdits: {
          type: 'array',
          description: '多页模板局部小改专用（与 pageId 配合、与 pageHtml 二选一）：对目标页最新源码按顺序做精确唯一替换，免去重抄整页。每项含 oldText（须在页内精确出现 1 次，可带前后文消歧）与 newText。',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              oldText: { type: 'string', required: true },
              newText: { type: 'string', required: true },
            },
          },
        },
        patches: {
          type: 'array',
          description: '局部修改，按顺序应用；每项给 domPath 与 action：remove 删除该元素，replace 配 newHtml 换掉它，style 配 newCss 只改它的内联样式。目标元素必须命中，不静默跳过',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              domPath: { type: 'string', required: true, description: '从 body 到元素的 DOM 路径，来自画布点选上报' },
              action: { type: 'string', enum: ['remove', 'replace', 'style'], required: true, description: 'remove 删除元素；replace 用 newHtml 替换；style 用 newCss 改样式' },
              newHtml: { type: 'string', description: 'action 为 replace 时的新元素片段：单个成对闭合、无脚本无外链' },
              newCss: { type: 'string', description: 'action 为 style 时的安全 CSS 声明，如 `color: #333`' },
            },
          },
        },
        extraCss: { type: 'string', description: '可选：本轮 patches 专用的附加样式正文，自动挂到目标模板页 section 末尾的 <style data-lcoder-patch-style="去重键">（同一 domPath 连续打磨只保留最新一份）；有 pageId 作用域时若正文不以 @scope 开头会自动包成 @scope (section[data-tpl-page-id="<pageId>"])，已写 @scope 则原样保留；没有 pageId 作用域时挂页面末尾。仅 patches 非空时生效' },
        extraScript: { type: 'string', description: '可选：本轮 patches 专用的附加脚本正文，自动挂到目标模板页 section 末尾的 <script data-lcoder-patch-script="去重键">（同一 domPath 连续打磨只保留最新一份）；没有 pageId 作用域时挂页面末尾。仅 patches 非空时生效，语法与安全照常过质量门禁' },
        changeKind: { type: 'string', enum: ['visual', 'business'], required: true, description: 'visual 只动表现；business 涉及业务口径' },
        summary: { type: 'array', items: { type: 'string' }, required: true, description: '1 到 4 条给人读的改动摘要' },
        changedDomPaths: { type: 'array', items: { type: 'string' }, description: '本次改动涉及的 DOM 路径；可选，patches 的路径会自动并入' },
        requirementProposedContent: { type: 'string', description: '拟定的需求正文全文；可选，正文基线仍由宿主读盘' },
      },
      output: { schema: { type: 'json' }, render: renderJson },
      // oxlint-disable-next-line typescript/require-await -- execute 的契约要求返回 Promise（ToolDefinition.execute），这里是同步实现。
      async execute(args, exec) {
        const root = resolveRoot(rootInput, exec)
        if (!hasSpecRoot(root)) {
          throw new Error('这个仓库还没有 .spec 规格库；先起草一条需求，原型才有暂存落点')
        }

        const rawId = typeof args.requirementId === 'string' ? args.requirementId.trim() : ''
        const isTemplate = isTemplateScopeDir(rawId)
        const id = rawId === '' || isTemplate ? undefined : assertRequirementId(rawId)
        const scopeDir = isTemplate ? TEMPLATE_SCOPE_DIR : prototypeScopeDir(id)
        const portal = args.portal
        if (isTemplate && portal !== undefined) {
          throw new Error('prototype_stage：模板精调作用域只收整份模板页面，不能传 portal 分端写入')
        }
        if (id !== undefined) loadRequirement(root, id)
        const rawHtml = typeof args.html === 'string' ? args.html : ''
        const patches = stagePatchesOf(args.patches)
        const hasHtml = rawHtml.trim() !== ''
        const rawPageId = typeof args.pageId === 'string' ? args.pageId.trim() : ''
        const rawPageHtml = typeof args.pageHtml === 'string' ? args.pageHtml : ''
        const hasPageHtml = rawPageHtml.trim() !== ''
        const pageEdits = args.pageEdits
        const hasPage = rawPageId !== '' || hasPageHtml || pageEdits !== undefined
        const extraCss = typeof args.extraCss === 'string' ? args.extraCss.trim() : ''
        const extraScript = typeof args.extraScript === 'string' ? args.extraScript.trim() : ''
        const hasTemplateWorkspace = isTemplate && readTemplateWorkspaceManifest(root) !== undefined
        if (args.pageHtml !== undefined && pageEdits !== undefined) {
          throw new Error('prototype_stage：pageHtml 与 pageEdits 必须二选一，不能同时传')
        }
        // 多页工作区只按页落盘，避免整份 HTML 与逐页分片分开演进。
        if (hasTemplateWorkspace && (!hasPage || args.patches !== undefined
          || args.extraCss !== undefined || args.extraScript !== undefined)) {
          throw new Error('prototype_stage：多页模板工作区已统一为按页提交：请直接 file_read 目标页后使用 pageId + pageEdits 或 pageId + pageHtml，不要再传 patches / extraCss / extraScript。')
        }
        if (hasPage) {
          if (rawPageId === '' || (!hasPageHtml && pageEdits === undefined)) {
            throw new Error('prototype_stage：pageId 和 pageHtml 或 pageEdits 必须同时传，否则不知道改哪一页、改成什么')
          }
          if (!isTemplate) {
            throw new Error('prototype_stage：pageId、pageHtml 与 pageEdits 只用于模板精调作用域（requirementId 传 "__template__"）')
          }
          if (pageEdits !== undefined && !hasTemplateWorkspace) {
            throw new Error('prototype_stage：pageEdits 仅用于已播种的多页模板工作区，请重新打开模板后重试')
          }
          if (hasHtml || portal !== undefined || patches.length > 0) {
            throw new Error('prototype_stage：按页提交时只替换该页正文，不能同时传 html、portal 或 patches')
          }
        }
        if (!hasHtml && patches.length === 0 && !hasPage) {
          throw new Error('prototype_stage 需要 html 或至少一条 patches：大范围改版传完整 html，模板按页改正文传 pageId + pageHtml 或 pageId + pageEdits，其它原型局部修改用 patches')
        }
        // changeKind 的取值由工具参数的 enum 约束，execute 不再重复判定。
        const changeKind = args.changeKind
        const rawSummary = args.summary
        if (!Array.isArray(rawSummary) || rawSummary.length < 1 || rawSummary.length > 4
          || rawSummary.some(item => typeof item !== 'string' || item.trim() === '')) {
          throw new Error('prototype_stage 的 summary 必须是 1 到 4 条非空的人话摘要')
        }
        const summary: string[] = rawSummary.map((item: string) => item.trim())
        const rawPaths = args.changedDomPaths ?? []
        if (!Array.isArray(rawPaths) || rawPaths.some(item => typeof item !== 'string')) {
          throw new Error('prototype_stage 的 changedDomPaths 必须是字符串数组')
        }
        const explicitPaths: string[] = rawPaths.map((item: string) => item.trim()).filter(item => item !== '')
        // patch 的目标元素都属于本轮改动：与显式路径合并去重，界面的改动范围才完整。
        const changedDomPaths: string[] = [...new Set([...patches.map(patch => patch.domPath), ...explicitPaths])]

        // 正文基线只认磁盘当前值：模型既不能指定旧正文，也不能借暂存改写已确认需求。
        const baseContent = prototypeScopeText(root, scopeDir)

        if (hasPage) {
          const nextPageHtml = pageEdits === undefined
            ? rawPageHtml
            : applyPageEdits(readTemplatePageSource(root, rawPageId), pageEdits)
          const pageHtml = assertHtml(nextPageHtml, 'prototype_stage')
          // 用当前完整暂存版或正式模板检查更新后的页面质量。
          const pageBase = stageBaseHtml(root, scopeDir)
          const html = assertHtml(replaceTemplatePageSection(pageBase, rawPageId, pageHtml), 'prototype_stage')
          const stagedHtml = injectPrototypeRuntimeShell(html)
          const pageQuality = validatePrototypeHtml(stagedHtml, baseContent, {})
          if (!pageQuality.ok) {
            return {
              ok: false,
              scope: 'template',
              page_id: rawPageId,
              failed: pageQuality.failed.map(issue => ({ code: issue.code, message: issue.message })),
              retry: '按 failed 里的失败项修正该页正文后重试 1 到 2 次；本次没有写入任何文件。',
              reason: describeFailures(pageQuality),
            }
          }
          const pagePaths: string[] = [...new Set([`section[data-tpl-page-id="${rawPageId}"]`, ...explicitPaths])]
          // 播种过多页模板时工作区清单已落盘：按页改正文只落该页分片，再由工作区拼回暂存 HTML。
          if (hasTemplateWorkspace) {
            const staged = writeStagedTemplatePage(root, {
              pageId: rawPageId,
              pageHtml,
              changeKind,
              summary,
              changedDomPaths: pagePaths,
            })
            return {
              ok: true,
              scope: 'template',
              page_id: rawPageId,
              change_kind: changeKind,
              summary,
              changed_dom_paths: [...staged.changedDomPaths],
              patch_count: 0,
              created_at: staged.createdAt,
              staged_path: `.spec/prototypes/${scopeDir}/staged.json`,
              note: '该页正文已写入 staged 分片并同步 staged.json；模板正式版、section 属性与其它页未改动，确认后由宿主受控提交。',
            }
          }
          const staged: StagedPrototype = {
            requirementId: scopeDir,
            html: stagedHtml,
            changeKind,
            summary,
            changedDomPaths: pagePaths,
            createdAt: new Date().toISOString(),
          }
          writeStagedPrototype(root, scopeDir, staged)
          return {
            ok: true,
            scope: 'template',
            page_id: rawPageId,
            change_kind: changeKind,
            summary,
            changed_dom_paths: pagePaths,
            patch_count: 0,
            created_at: staged.createdAt,
            staged_path: `.spec/prototypes/${scopeDir}/staged.json`,
            note: '该页正文已替换并暂存到 staged.json；模板正式版、section 属性与其它页未改动，确认后由宿主受控提交。',
          }
        }

        if (portal !== undefined) {
          if (id !== undefined) {
            throw new Error('prototype_stage：分端生成只用于项目级统一活原型，传 portal 时不要传 requirementId')
          }
          if (!hasHtml || patches.length > 0) {
            throw new Error('prototype_stage：传 portal 时只提交该端完整 html，不用 patches 做局部修改')
          }
          // 质量门禁看带运行时外壳的单端页面：主题消息由宿主提供，模型不必手写监听。
          const portalHtml = assertHtml(rawHtml, 'prototype_stage')
          const shelled = injectPrototypeRuntimeShell(portalHtml)
          const portalQuality = validatePrototypeHtml(shelled, baseContent, portalQualityOptions(root, portal))
          if (!portalQuality.ok) {
            return {
              ok: false,
              portal,
              scope: 'project',
              failed: portalQuality.failed.map(issue => ({ code: issue.code, message: issue.message })),
              retry: '按 failed 里的失败项修正该端 HTML 后重试 1 到 2 次；本次没有写入任何文件。',
              reason: describeFailures(portalQuality),
            }
          }
          const other: PrototypePortalSlot = portal === 'user' ? 'admin' : 'user'
          const otherHtml = readPrototypePortalHtml(root, other)
          let stagedHtml = shelled
          let assembled = false
          if (otherHtml !== undefined) {
            const combined = assembleDualPortalHtml(
              portal === 'user' ? portalHtml : otherHtml,
              portal === 'admin' ? portalHtml : otherHtml,
            )
            const dualQuality = validatePrototypeHtml(combined, baseContent, {
              ...designSystemQualityOptions(root),
              requireDualPortal: true,
            })
            if (!dualQuality.ok) {
              return {
                ok: false,
                portal,
                assembled: true,
                scope: 'project',
                failed: dualQuality.failed.map(issue => ({ code: issue.code, message: issue.message })),
                retry: '按 failed 里的失败项修正该端 HTML 后重试 1 到 2 次；本次没有写入任何文件。',
                reason: describeFailures(dualQuality),
              }
            }
            stagedHtml = combined
            assembled = true
          }
          const staged: StagedPrototype = {
            requirementId: scopeDir,
            html: stagedHtml,
            changeKind,
            summary,
            changedDomPaths,
            createdAt: new Date().toISOString(),
          }
          // 分端文件只存该端原始 HTML：装配时重新作用域化，避免把运行时外壳重复带进双端文件。
          writePrototypePortalHtml(root, portal, portalHtml)
          writeStagedPrototype(root, scopeDir, staged)
          return {
            ok: true,
            portal,
            scope: 'project',
            change_kind: changeKind,
            summary,
            changed_dom_paths: changedDomPaths,
            patch_count: 0,
            assembled,
            created_at: staged.createdAt,
            staged_path: `.spec/prototypes/${scopeDir}/staged.json`,
            portal_path: `.spec/prototypes/${scopeDir}/portals/${portal}.html`,
            note: assembled
              ? '两端已齐全：宿主已装配成一份双端单文件并注入运行时外壳；正式版 index.html 与需求正文未改动。'
              : '这一端已落盘到 portals/ 并暂存为单端预览；另一端的完整页面落盘后会自动装配成双端。',
          }
        }

        const base = hasHtml ? rawHtml : stageBaseHtml(root, scopeDir)
        const edited = patches.length === 0 ? base : applyStagePatches(base, patches)
        const patchPageIds = stagePatchPageIds(patches)
        const html = assertHtml(
          patches.length === 0
            ? edited
            : injectStageExtras(
              edited,
              patchPageIds,
              stageExtraKey(patches, patchPageIds),
              extraCss === '' ? undefined : extraCss,
              extraScript === '' ? undefined : extraScript,
            ),
          'prototype_stage',
        )
        const stagedHtml = injectPrototypeRuntimeShell(html)
        // 模板精调与项目需求、项目级蓝图、设计系统都无关：只看通用质量门禁。
        const quality = validatePrototypeHtml(
          stagedHtml,
          baseContent,
          isTemplate ? {} : designSystemQualityOptions(root),
        )
        if (!quality.ok) {
          return {
            ok: false,
            ...(id === undefined ? {} : { requirement_id: id }),
            scope: isTemplate ? 'template' : id === undefined ? 'project' : 'requirement',
            failed: quality.failed.map(issue => ({ code: issue.code, message: issue.message })),
            retry: '按 failed 里的失败项修正 HTML 或 patches 后重试 1 到 2 次；本次没有写入任何文件。',
            reason: describeFailures(quality),
          }
        }

        const rawProposed = args.requirementProposedContent
        // 模板精调与项目级暂存都不关联任何需求，正文提案无处可落，直接丢弃而不是留成假提案。
        const proposed: string | undefined = id === undefined || typeof rawProposed !== 'string' || rawProposed.trim() === ''
          ? undefined
          : rawProposed
        const staged: StagedPrototype = {
          requirementId: scopeDir,
          html: stagedHtml,
          changeKind,
          summary,
          changedDomPaths,
          ...(proposed === undefined
            ? {}
            : {
              requirementDiff: {
                baseContent,
                proposedContent: proposed,
                summary: summary.join('；'),
              },
            }),
          createdAt: new Date().toISOString(),
        }
        writeStagedPrototype(root, scopeDir, staged)
        return {
          ok: true,
          ...(id === undefined ? {} : { requirement_id: id }),
          scope: isTemplate ? 'template' : id === undefined ? 'project' : 'requirement',
          change_kind: changeKind,
          summary,
          changed_dom_paths: changedDomPaths,
          patch_count: patches.length,
          created_at: staged.createdAt,
          staged_path: `.spec/prototypes/${scopeDir}/staged.json`,
          ...(proposed === undefined
            ? {}
            : { requirement_diff: { baseLength: baseContent.length, proposedLength: proposed.length } }),
          note: '暂存已写入 staged.json；正式版 index.html 与需求正文未改动，确认后由宿主受控提交。',
        }
      },
    }),
    defineTool({
      name: 'prototype_inspect',
      description:
        '只读查看原型的生效源码与命中样式：排查视觉异常、核对内置 `.ui-*` 基础类、决定怎么改之前直接调用它，不要用 file_search 去找 staged.json。优先读 `.spec/prototypes/<requirementId>/staged.json` 里的 html，没有暂存时读 `index.html`。requirementId 填需求编号，模板精调传 "__template__"，项目级统一活原型传 "__project__"。domPath 定位单个元素返回 targetHtml（≤6000 字符）；pageId 返回该模板页 section 的精简正文（≤8000 字符）。工具会收集目标区块出现过的 class，连同 keywords 扫描整份 HTML 的所有 `<style>`（含 data-lcoder-patch-style），返回命中规则原始 CSS（保留 ::before / ::after / :hover / :active，≤6000 字符），并返回目标页内 `<script data-lcoder-patch-script>` 的脚本源码（≤4000 字符）。返回 source、pageId、targetHtml、matchedCss 与 patchScripts，供定位根因后一次修正。',
      parameters: {
        requirementId: { type: 'string', required: true, description: '需求编号，如 REQ-01；模板精调填 "__template__"，项目级统一活原型填 "__project__"' },
        pageId: { type: 'string', description: '可选：模板页 id（section 的 data-tpl-page-id）；不传时从 domPath 推断' },
        domPath: { type: 'string', description: '可选：画布点选上报的 DOM 路径；传了就定位这个元素并返回它的 targetHtml' },
        keywords: {
          type: 'array',
          items: { type: 'string' },
          description: '可选：额外关键词（类名片段、属性或声明），命中其原文的 CSS 规则一并返回',
        },
      },
      output: { schema: { type: 'json' }, render: renderJson },
      // oxlint-disable-next-line typescript/require-await -- execute 的契约要求返回 Promise（ToolDefinition.execute），这里是同步实现。
      async execute(args, exec) {
        const root = resolveRoot(rootInput, exec)
        if (!hasSpecRoot(root)) {
          throw new Error('这个仓库还没有 .spec 规格库；没有原型源码可供查看')
        }
        const rawId = typeof args.requirementId === 'string' ? args.requirementId.trim() : ''
        if (rawId === '') throw new Error('prototype_inspect 需要非空 requirementId')
        const scopeDir = isProjectScopeDir(rawId) || isTemplateScopeDir(rawId) ? rawId : assertRequirementId(rawId)
        const staged = readStagedPrototype(root, scopeDir)
        const committed = readPrototypeHtml(root, scopeDir)
        let html: string
        let source: 'staged' | 'committed'
        if (staged !== null && staged.html.trim() !== '') {
          html = staged.html
          source = 'staged'
        } else if (committed !== undefined && committed.trim() !== '') {
          html = committed
          source = 'committed'
        } else {
          throw new Error(`prototype_inspect：作用域「${scopeDir}」还没有原型源码；先暂存或生成一版原型`)
        }
        const domPath = typeof args.domPath === 'string' ? args.domPath.trim() : ''
        const rawPageId = typeof args.pageId === 'string' ? args.pageId.trim() : ''
        const pageId = rawPageId !== '' ? rawPageId : templateSectionSelectorOf(domPath)?.pageId ?? ''
        const pageSpan = pageId === '' ? undefined : templatePageSpanOf(html, pageId)
        const pageHtml = pageSpan === undefined ? '' : html.slice(pageSpan.bodyStart, pageSpan.bodyEnd)
        const targetSpan = domPath === '' ? undefined : locateForPatch(html, domPath, 'prototype_inspect')
        const targetHtml = targetSpan === undefined
          ? clipText(pageHtml, 8000)
          : clipText(html.slice(targetSpan.start, targetSpan.end), 6000)
        const classes = classNamesOf(`${targetHtml}\n${pageHtml}`)
        const rawKeywords: unknown = args.keywords
        const keywords = Array.isArray(rawKeywords)
          ? rawKeywords.filter((keyword): keyword is string => typeof keyword === 'string').map(keyword => keyword.trim()).filter(keyword => keyword !== '')
          : typeof rawKeywords === 'string'
            ? rawKeywords.split(/[,，\s]+/).map(keyword => keyword.trim()).filter(keyword => keyword !== '')
            : []
        const matched: string[] = []
        for (const block of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)) {
          matched.push(...matchedCssRules(block[1] ?? '', classes, keywords))
        }
        const matchedCss = clipText(matched.join('\n\n'), 6000)
        return {
          source,
          pageId: pageId === '' ? null : pageId,
          targetHtml,
          matchedCss,
          patchScripts: patchScriptSources(html, pageSpan),
        }
      },
    }),
    defineTool({
      name: 'prototype_blueprint',
      description:
        '把项目需求梳理成功能蓝图并落盘到 `.spec/prototypes/__project__/blueprint.json`，供后续按端分片生成界面。blueprint 必须含 version: 1、generatedAt 与 portals（键只能取 user、admin）；每个功能给 id、name、navGroup、mustHave、keyRules 与可选 pattern：id 在本端唯一（建议 user.login / admin.member 形态），name 与 navGroup 非空，mustHave 只能取 form、table、modal、filter、action，keyRules 是业务规则字符串数组，pattern 从 `.spec/standards/ui-patterns-mobile.md` 或 `.spec/standards/ui-patterns-desktop.md` 的母版 id 里选一个，特殊形态填 custom。两端合计至少 1 个功能。落盘前会拿项目全部需求正文核对覆盖：PRD 的功能章节或功能清单行明显没被蓝图覆盖（覆盖率低于 0.75）时返回 BLUEPRINT_INCOMPLETE 与未覆盖项，不写任何文件。返回各端功能数、是否需要分片、建议分片清单（chunkId 与 featureIds）与本次 PRD 覆盖核对结果。这一步只整理功能清单，不写任何界面与 HTML。',
      parameters: {
        blueprint: { type: 'json', required: true, description: '功能蓝图对象：version、generatedAt、portals.user / portals.admin 的功能数组' },
        supplement_portal: {
          type: 'string',
          enum: ['user', 'admin'],
          description: '本轮只补充缺失的一端时传该端：宿主只清这一端的旧产物，保留另一端；不传表示按新蓝图重做它列出的全部端',
        },
      },
      output: { schema: { type: 'json' }, render: renderJson },
      // oxlint-disable-next-line typescript/require-await -- execute 的契约要求返回 Promise（ToolDefinition.execute），这里是同步实现。
      async execute(args, exec) {
        const root = resolveRoot(rootInput, exec)
        if (!hasSpecRoot(root)) {
          throw new Error('这个仓库还没有 .spec 规格库；先起草一条需求，功能蓝图才有落点')
        }
        const blueprint = parseBlueprint(args.blueprint)
        // 覆盖核对先于写盘：遗漏 PRD 功能章节时只回结构化原因，不写半份蓝图。
        const coverage = auditBlueprintAgainstPrd(blueprint, projectRequirementText(root))
        if (coverage.totalCandidates > 0
          && coverage.uncoveredItems.length > 0
          && coverage.coverageRate < 0.75) {
          return {
            ok: false,
            code: 'BLUEPRINT_INCOMPLETE',
            uncovered: [...coverage.uncoveredItems],
            coverageRate: coverage.coverageRate,
            note: '蓝图遗漏了 PRD 中的这些功能章节，请补全后重试',
          }
        }
        const previous = readBlueprint(root)
        writeBlueprint(root, blueprint)
        const supplement = args.supplement_portal === 'user' || args.supplement_portal === 'admin'
          ? args.supplement_portal
          : undefined
        // 本轮真正重做的端：显式补充只重做待补端，否则蓝图列出的每一端都要重做。
        const rebuilt = (['user', 'admin'] as const).filter(slot => supplement === undefined
          ? blueprintFeaturesOf(blueprint, slot).length > 0
          : supplement === slot)
        if (supplement === undefined && rebuilt.length > 1) {
          // 双端全量重做：上一轮两端的外壳与分片都可能混进本轮，直接清场。
          clearAllPortalArtifacts(root)
        } else {
          for (const slot of rebuilt) clearPortalArtifacts(root, slot)
          if (supplement === undefined && previous !== undefined) {
            // 蓝图把某一端整体删掉（双端收缩到单端）：该端旧产物也要清，避免残留把单端拼回双端。
            for (const slot of ['user', 'admin'] as const) {
              if (blueprintFeaturesOf(previous, slot).length > 0
                && blueprintFeaturesOf(blueprint, slot).length === 0) {
                clearPortalArtifacts(root, slot)
              }
            }
          }
        }
        const plan = (features: readonly BlueprintFeature[]): { chunkId: string; featureIds: string[] }[] =>
          features.length === 0
            ? []
            : partitionFeatures(features).map(chunk => ({
              chunkId: chunk.chunkId,
              featureIds: chunk.features.map(feature => feature.id),
            }))
        const user = blueprintFeaturesOf(blueprint, 'user')
        const admin = blueprintFeaturesOf(blueprint, 'admin')
        return {
          ok: true,
          path: '.spec/prototypes/__project__/blueprint.json',
          generated_at: blueprint.generatedAt,
          portals: { user: user.length, admin: admin.length },
          needs_sharding: { user: needsSharding(user), admin: needsSharding(admin) },
          chunks: { user: plan(user), admin: plan(admin) },
          coverage: {
            totalCandidates: coverage.totalCandidates,
            coveredCount: coverage.coveredCount,
            uncoveredItems: [...coverage.uncoveredItems],
            coverageRate: coverage.coverageRate,
          },
          note: '功能蓝图已落盘。接下来按端生成：先提交该端外壳，再按 chunkId 逐片实现功能模块，每片都要让模块容器带 data-feature 或在 window.__lcoderModules 注册渲染函数。',
        }
      },
    }),
    defineTool({
      name: 'prototype_stage_chunk',
      description:
        '按功能蓝图分片生成一端界面。kind 为 shell 时提交该端骨架：导航、`#app-view` 视图容器、`window.__lcoderStore` Mock 数据与 `window.__lcoderModules = {}` 路由注册，不要预先写带 data-feature 的模块内容；kind 为 chunk 时提交一片脚本（chunkId 必填），只实现本片 3 到 4 个功能，每个模块渲染容器必须带 `data-feature="<功能id>"`，或由 `window.__lcoderModules["<功能id>"]` 注册渲染函数与事件。featureIds 是本片段覆盖的功能 id，缺任一都会被点名拒收。content 不得含 http(s) 外链、iframe、object/embed、外部脚本样式与原生 alert(，也不得出现「敬请期待 / 功能开发中 / 暂未实现 / TODO / coming soon」这类空壳占位。落盘后自动重建 `portals/<端>.html`：该端蓝图功能齐全时装配成单端，两端齐全时再装配双端并写入暂存。返回覆盖率报告（covered / missing）。',
      parameters: {
        portal: { type: 'string', enum: ['user', 'admin'], required: true, description: '本次提交的端：user 用户端或 admin 管理端' },
        kind: { type: 'string', enum: ['shell', 'chunk'], required: true, description: 'shell 提交端骨架；chunk 提交一片功能脚本' },
        chunkId: { type: 'string', description: 'kind 为 chunk 时必填的分片编号，如 c1；shell 不要传' },
        content: { type: 'string', required: true, description: 'shell 的 HTML 骨架，或 chunk 的 JavaScript 正文；≤512KB' },
        featureIds: {
          type: 'array',
          items: { type: 'string' },
          description: '本片段覆盖的功能 id；每个都必须在 content 里以 data-feature 或 window.__lcoderModules 出现',
        },
        summary: { type: 'array', items: { type: 'string' }, required: true, description: '1 到 4 条人话摘要' },
      },
      output: { schema: { type: 'json' }, render: renderJson },
      // oxlint-disable-next-line typescript/require-await -- execute 的契约要求返回 Promise（ToolDefinition.execute），这里是同步实现。
      async execute(args, exec) {
        const root = resolveRoot(rootInput, exec)
        if (!hasSpecRoot(root)) {
          throw new Error('这个仓库还没有 .spec 规格库；先起草一条需求，分片界面才有落点')
        }
        const portal = args.portal
        const kind = args.kind
        const summary = readSummary(args.summary, 'prototype_stage_chunk')
        const content = typeof args.content === 'string' ? args.content.trim() : ''
        if (content === '') throw new Error('prototype_stage_chunk 需要非空 content')
        if (Buffer.byteLength(content, 'utf8') > MAX_HTML_BYTES) {
          throw new Error(`prototype_stage_chunk 的 content 超过 ${String(MAX_HTML_BYTES)} 字节上限`)
        }
        const rawChunkId = typeof args.chunkId === 'string' ? args.chunkId.trim() : ''
        if (kind === 'shell' && rawChunkId !== '') {
          throw new Error('prototype_stage_chunk：kind 为 shell 时不要传 chunkId')
        }
        if (kind === 'chunk' && rawChunkId === '') {
          throw new Error('prototype_stage_chunk：kind 为 chunk 时必须给 chunkId（如 c1）')
        }
        const chunkId = kind === 'chunk' ? assertChunkId(rawChunkId) : undefined
        const rawFeatureIds = args.featureIds ?? []
        if (!Array.isArray(rawFeatureIds) || rawFeatureIds.some(item => typeof item !== 'string')) {
          throw new Error('prototype_stage_chunk 的 featureIds 必须是字符串数组')
        }
        const featureIds = [...new Set(rawFeatureIds.map(item => item.trim()).filter(item => item !== ''))]

        assertChunkSafety(content)
        if (kind === 'shell') assertShellHtml(content)
        else assertChunkScript(content)
        const placeholder = stubPlaceholderIn(content)
        if (placeholder !== undefined) {
          throw new Error(`prototype_stage_chunk：content 含空壳占位文案「${placeholder}」；本片功能必须真实可交互，不能留占位`)
        }
        for (const featureId of featureIds) {
          if (!hasFeatureModule(content, featureId)) {
            throw new Error(`prototype_stage_chunk：content 里找不到功能模块「${featureId}」；每个功能都要有 data-feature="${featureId}" 的容器，或在 window.__lcoderModules["${featureId}"] 注册渲染函数`)
          }
        }

        if (kind === 'shell') {
          // 新一轮外壳落盘前清掉旧分片：旧轮次多出来的 c4.js 不能混进新原型。
          clearPortalChunks(root, portal)
          writePortalShell(root, portal, content)
        } else if (chunkId !== undefined) writePortalChunk(root, portal, chunkId, content)

        const blueprint = readBlueprint(root)
        const features = blueprint === undefined ? [] : blueprintFeaturesOf(blueprint, portal)
        const shell = readPortalShell(root, portal)
        const chunks = listPortalChunks(root, portal)
        // 覆盖率只认分片：外壳不得预写模块容器，缺片时不能靠骨架蒙混过关。
        const covered = features
          .filter(feature => chunks.some(chunk => hasFeatureModule(chunk.content, feature.id)))
          .map(feature => feature.id)
        const missing = features.filter(feature => !covered.includes(feature.id)).map(feature => feature.id)
        const coverage = { required: features.map(feature => feature.id), covered, missing }
        const complete = shell !== undefined && (features.length === 0 ? chunks.length > 0 : missing.length === 0)
        const base = {
          portal,
          kind,
          ...(chunkId === undefined ? {} : { chunk_id: chunkId }),
          summary,
          shell_present: shell !== undefined,
          chunk_count: chunks.length,
          coverage,
          complete,
        }

        const createdAt = new Date().toISOString()
        const stagedOf = (html: string): StagedPrototype => ({
          requirementId: '__project__',
          html,
          changeKind: 'visual',
          summary,
          changedDomPaths: [],
          createdAt,
        })

        if (!complete) {
          // 边生成边预览：外壳与已落盘分片先拼一份可交互的半成品暂存；
          // 不覆盖正式端产物，最终 complete 仍走完整质量校验。
          let partialStaged = false
          if (shell !== undefined) {
            try {
              const partial = assemblePortalModules(shell, chunks)
              const other: PrototypePortalSlot = portal === 'user' ? 'admin' : 'user'
              const otherHtml = readPrototypePortalHtml(root, other)
              const preview = otherHtml === undefined
                ? injectPrototypeRuntimeShell(partial)
                : assembleDualPortalHtml(
                  portal === 'user' ? partial : otherHtml,
                  portal === 'admin' ? partial : otherHtml,
                )
              writeStagedPrototype(root, '__project__', stagedOf(preview))
              partialStaged = true
            } catch {
              // 半成品装配失败不阻断继续提交分片：保留上一版预览，最终仍会全量校验。
            }
          }
          return {
            ok: true,
            ...base,
            assembled: false,
            partial_staged: partialStaged,
            note: missing.length === 0
              ? '这一片已落盘；继续提交其余分片，或先补该端外壳。'
              : `这一片已落盘；该端还缺 ${String(missing.length)} 个功能模块：${missing.slice(0, 8).join('、')}。`,
          }
        }

        const assembled = assemblePortalModules(shell, chunks)
        const shelled = injectPrototypeRuntimeShell(assembled)
        const contentText = prototypeScopeText(root, '__project__')
        const quality = validatePrototypeHtml(shelled, contentText, portalQualityOptions(root, portal))
        if (!quality.ok) {
          return {
            ok: false,
            ...base,
            assembled: false,
            failed: quality.failed.map(issue => ({ code: issue.code, message: issue.message })),
            retry: '按 failed 里的失败项修正本片或外壳后重试；本次未更新装配产物与暂存。',
            reason: describeFailures(quality),
          }
        }
        writePrototypePortalHtml(root, portal, assembled)

        const other: PrototypePortalSlot = portal === 'user' ? 'admin' : 'user'
        const otherHtml = readPrototypePortalHtml(root, other)
        if (otherHtml === undefined) {
          writeStagedPrototype(root, '__project__', stagedOf(shelled))
          return {
            ok: true,
            ...base,
            assembled: true,
            staged: true,
            portal_path: `.spec/prototypes/__project__/portals/${portal}.html`,
            note: '这一端已装配为自包含单端并暂存；另一端的界面落盘后会自动装配成双端。',
          }
        }

        const dual = assembleDualPortalHtml(
          portal === 'user' ? assembled : otherHtml,
          portal === 'admin' ? assembled : otherHtml,
        )
        const dualQuality = validatePrototypeHtml(dual, contentText, {
          ...designSystemQualityOptions(root),
          requireDualPortal: true,
        })
        if (!dualQuality.ok) {
          return {
            ok: false,
            ...base,
            assembled: true,
            staged: false,
            portal_path: `.spec/prototypes/__project__/portals/${portal}.html`,
            failed: dualQuality.failed.map(issue => ({ code: issue.code, message: issue.message })),
            retry: '这一端已重建并通过校验；双端暂存因另一端的质量问题未更新，请先补齐另一端。',
            reason: describeFailures(dualQuality),
          }
        }
        writeStagedPrototype(root, '__project__', stagedOf(dual))
        return {
          ok: true,
          ...base,
          assembled: true,
          staged: true,
          dual: true,
          portal_path: `.spec/prototypes/__project__/portals/${portal}.html`,
          staged_path: '.spec/prototypes/__project__/staged.json',
          created_at: createdAt,
          note: '两端已齐全：已装配成一份双端单文件并写入暂存；正式版 index.html 与需求正文未改动。',
        }
      },
    }),
  ]
}
