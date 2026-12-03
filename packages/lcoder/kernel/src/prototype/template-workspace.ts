/**
 * 模板多页 HTML 与分文件工作区之间的无损折返。
 *
 * Studio 种下的「纯模板源码」是一份平铺多页 HTML：body 上带 `data-active-page`，
 * 每页是一个 `section[data-tpl-page-id]`，head 里是设计令牌与页面显隐规则。
 * 模型按页改正文时，整份 HTML 反复拆分/拼装既费上下文又容易改坏其它页，因此
 * 这里把同一份 HTML 拆成清单、基础样式与逐页正文，改动只落一页，再拼回完整 HTML。
 *
 * 拆分只做文本定位，不执行脚本、不联网：
 * - 页级 `<style>` 留在该页正文里；拼回时若正文不以 `@scope` 开头会自动包成
 *   `@scope (section[data-tpl-page-id="<pageId>"])`，一页的局部样式不会泄漏到其它页。
 * - 基础 `<style>` 收进 `tokens.css`；运行时外壳的样式带 `data-lcoder-runtime-shell`
 *   标记，属于宿主注入物，不进入工作区，也不重复落盘。
 * - 没有 `section[data-tpl-page-id]` 的单页模板不是多文件工作区，拆分返回 null。
 */
import { z } from 'zod'

import { assertTemplatePageId } from './paths.js'

/** 模板页所属端；与 `data-tpl-portal` 的取值一致。 */
export type TemplateWorkspacePortal = 'mobile' | 'desktop'

/** 工作区清单里的一页。 */
export interface TemplateWorkspacePage {
  readonly pageId: string
  readonly pageName: string
  readonly portal: TemplateWorkspacePortal
}

/**
 * 工作区清单：当前激活页与按文档顺序排列的页面。
 *
 * `title` 与 `theme` 是可选的展示信息，拆分时从原 HTML 带回，缺失时拼装走默认值。
 */
export interface TemplateWorkspaceManifest {
  readonly activePageId: string
  readonly pages: readonly TemplateWorkspacePage[]
  readonly title?: string | undefined
  readonly theme?: 'light' | 'dark' | undefined
}

/** 一次拆分的结果：清单、基础样式与逐页正文。 */
export interface TemplateWorkspaceSplit {
  readonly manifest: TemplateWorkspaceManifest
  readonly tokensCss: string
  readonly pages: Readonly<Record<string, string>>
}

/** 拼装模板多页 HTML 的输入；`stagedPages` 优先于 `basePages`。 */
export interface AssembleTemplateHtmlInput {
  readonly manifest: TemplateWorkspaceManifest
  readonly tokensCss: string
  readonly basePages: Readonly<Record<string, string>>
  readonly stagedPages?: Readonly<Record<string, string>> | undefined
}

/** 页面显隐的基础规则；与 `renderTemplateSourceHtml` 的纯模板排版保持一致。 */
const TEMPLATE_VISIBILITY_CSS = `body[data-active-page] .lcoder-tpl-page { display: none; }
.lcoder-tpl-page { min-height: 100vh; }`

/** HTML 中一个开/闭标签的位置与原文。 */
interface TagToken {
  readonly start: number
  readonly end: number
  readonly closing: boolean
  readonly tag: string
  readonly raw: string
}

/** 工作区清单的磁盘校验；页面 id 先过路径规则，非法形状直接拒绝。 */
const TemplateWorkspaceManifestSchema = z.object({
  activePageId: z.string().min(1),
  pages: z.array(z.object({
    pageId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/u),
    pageName: z.string(),
    portal: z.enum(['mobile', 'desktop']),
  }).strict()).min(1),
  title: z.string().optional(),
  theme: z.enum(['light', 'dark']).optional(),
}).strict()

/**
 * 扫描 HTML 的结构标签；跳过 `<script>` / `<style>` 内部正文，避免比较符号干扰标签栈。
 * @param html - 单文件 HTML。
 * @returns 按文档顺序排列的开/闭标签。
 */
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
    const raw = match[0]
    const start = match.index
    if (insideRaw(start)) continue
    tokens.push({
      start,
      end: start + raw.length,
      closing: raw.startsWith('</'),
      tag: (match[1] ?? '').toLowerCase(),
      raw,
    })
  }
  return tokens
}

/**
 * 读取开标签上的属性值：兼容单双引号与无引号。
 * @param openTag - 开标签原文。
 * @param name - 属性名（调用方给的是常量，不含正则元字符）。
 * @returns 属性值；属性不存在时返回 undefined。
 */
function attributeOf(openTag: string, name: string): string | undefined {
  const pattern = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>\x60]+))`, 'i')
  const match = pattern.exec(openTag)
  return match?.[1] ?? match?.[2] ?? match?.[3]
}

/**
 * 找与某个开标签配对的闭标签下标。
 * @param tokens - 文档标签序列。
 * @param openIndex - 开标签下标。
 * @returns 闭标签下标；没有配对时返回 undefined。
 */
function matchingCloseIndex(tokens: readonly TagToken[], openIndex: number): number | undefined {
  const open = tokens[openIndex]
  if (open === undefined) return undefined
  let depth = 0
  for (let index = openIndex; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (token === undefined || token.tag !== open.tag) continue
    if (!token.closing) {
      depth += 1
      continue
    }
    depth -= 1
    if (depth === 0) return index
  }
  return undefined
}

/** 转义 HTML 文本节点。 */
function escapeText(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

/** 转义 HTML 属性值。 */
function escapeAttribute(value: string): string {
  return escapeText(value).replaceAll('"', '&quot;')
}

/**
 * 读出开标签上的模板页 id。
 * @param openTag - 开标签原文。
 * @returns 页面 id；没有该属性或值为空时返回 undefined。
 */
function templatePageIdOf(openTag: string): string | undefined {
  const value = attributeOf(openTag, 'data-tpl-page-id')?.trim() ?? ''
  return value === '' ? undefined : value
}

/**
 * 从多页 HTML 里读出激活页 id。
 * @param tokens - 文档标签序列。
 * @param fallback - 找不到 `body[data-active-page]` 时的回退页 id。
 * @returns 激活页 id。
 */
function activePageIdOf(tokens: readonly TagToken[], fallback: string): string {
  const body = tokens.find(token => !token.closing && token.tag === 'body')
  const value = body === undefined ? '' : attributeOf(body.raw, 'data-active-page')?.trim() ?? ''
  return value === '' ? fallback : value
}

/**
 * 读出文档标题与主题；两者都只用于展示，缺失时拼装走默认值。
 * @param html - 单文件 HTML。
 * @param tokens - 文档标签序列。
 * @returns 标题与主题。
 */
function documentMetaOf(html: string, tokens: readonly TagToken[]): { title: string; theme?: 'light' | 'dark' } {
  const title = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(html)?.[1]?.trim() ?? ''
  const htmlTag = tokens.find(token => !token.closing && token.tag === 'html')
  const theme = htmlTag === undefined ? undefined : attributeOf(htmlTag.raw, 'data-theme')?.trim()
  return {
    title,
    ...(theme === 'dark' ? { theme: 'dark' as const } : theme === 'light' ? { theme: 'light' as const } : {}),
  }
}

/**
 * 把多页模板拆成工作区：清单、基础样式与逐页正文。
 *
 * 页级 `<style>` / `<script>` 留在该页正文里；运行时外壳的样式与脚本属于宿主注入物，
 * 不进入 `tokens.css`，也不出现在任何一页。重复的 pageId 只保留第一次出现。
 * @param html - 纯模板多页 HTML（可带运行时外壳）。
 * @returns 拆分结果；没有模板页 section 时返回 null。
 * @throws 页面 id 含路径字符。
 */
export function splitTemplateHtmlToWorkspace(html: string): TemplateWorkspaceSplit | null {
  const tokens = scanTags(html)
  const manifestPages: TemplateWorkspacePage[] = []
  const pages: Record<string, string> = {}
  const sectionRanges: { readonly start: number; readonly end: number }[] = []
  for (let index = 0; index < tokens.length; index += 1) {
    const open = tokens[index]
    if (open === undefined || open.closing || open.tag !== 'section') continue
    const rawPageId = templatePageIdOf(open.raw)
    if (rawPageId === undefined) continue
    const closeIndex = matchingCloseIndex(tokens, index)
    const close = closeIndex === undefined ? undefined : tokens[closeIndex]
    if (close === undefined) continue
    const pageId = assertTemplatePageId(rawPageId)
    sectionRanges.push({ start: open.start, end: close.end })
    if (pages[pageId] !== undefined) continue
    const pageName = attributeOf(open.raw, 'data-tpl-page-name')?.trim() ?? pageId
    const portal = attributeOf(open.raw, 'data-tpl-portal')?.trim() === 'desktop' ? 'desktop' : 'mobile'
    pages[pageId] = html.slice(open.end, close.start).trim()
    manifestPages.push({ pageId, pageName, portal })
  }
  const [firstPage] = manifestPages
  if (firstPage === undefined) return null

  // 基础样式只收页外的非外壳 style：页级样式已随正文拆走，外壳样式由宿主注入。
  const tokensCss = [...html.matchAll(/<style\b([^>]*)>([\s\S]*?)<\/style\s*>/gi)]
    .filter((match) => {
      const attrs = match[1] ?? ''
      if (/data-lcoder-runtime-shell/i.test(attrs)) return false
      const at = match.index
      return !sectionRanges.some(range => at >= range.start && at < range.end)
    })
    .map(match => (match[2] ?? '').trim())
    .filter(body => body !== '')
    .join('\n\n')

  const meta = documentMetaOf(html, tokens)
  const manifest: TemplateWorkspaceManifest = {
    activePageId: activePageIdOf(tokens, firstPage.pageId),
    pages: manifestPages,
    ...(meta.title === '' ? {} : { title: meta.title }),
    ...(meta.theme === undefined ? {} : { theme: meta.theme }),
  }
  return { manifest, tokensCss, pages }
}

/**
 * 给一页正文里的局部样式加作用域，避免一页的选择器影响其它页。
 *
 * 正文不以 `@scope` 开头的 `<style>` 会包成 `@scope (section[data-tpl-page-id="<pageId>"]) { ... }`；
 * 已经写了 `@scope` 的块原样保留，重复调用不会嵌套。
 * @param pageHtml - 该页 section 内的正文。
 * @param pageId - 该页的模板页 id。
 * @returns 作用域处理后的正文。
 * @throws 页面 id 含路径字符。
 */
export function scopePageStyles(pageHtml: string, pageId: string): string {
  const scope = `section[data-tpl-page-id="${assertTemplatePageId(pageId)}"]`
  return pageHtml.replace(/<style\b([^>]*)>([\s\S]*?)<\/style\s*>/gi, (matched: string, attrs: string, body: string) => {
    if (body.trim().startsWith('@scope')) return matched
    return `<style${attrs}>@scope (${scope}) {\n${body}\n}</style>`
  })
}

/**
 * 生成页面显隐规则：基础规则与每页的激活规则都只在缺失时补上，重复拼装不再增长。
 * @param manifest - 工作区清单。
 * @param tokensCss - 基础样式。
 * @returns 需要追加的规则；都已存在时为空串。
 */
function visibilityRulesOf(manifest: TemplateWorkspaceManifest, tokensCss: string): string {
  const rules: string[] = []
  if (!tokensCss.includes('body[data-active-page] .lcoder-tpl-page')) {
    rules.push(...TEMPLATE_VISIBILITY_CSS.split('\n'))
  }
  for (const page of manifest.pages) {
    const rule = `body[data-active-page="${page.pageId}"] .lcoder-tpl-page[data-tpl-page-id="${page.pageId}"] { display: block; }`
    if (!tokensCss.includes(rule)) rules.push(rule)
  }
  return rules.join('\n')
}

/**
 * 把工作区拼回一份纯模板多页 HTML（不带运行时外壳）。
 *
 * `stagedPages` 优先、`basePages` 兜底；每页正文先经 {@link scopePageStyles} 处理，
 * 再装回平铺 section。head 保留 `tokens.css` 并补齐页面显隐规则，body 保留
 * `data-active-page`；产物可被 `extractTemplateStudioPages` 与云端保存直接识别。
 * @param input - 清单、基础样式、基线页与可选暂存页。
 * @returns 完整多页 HTML。
 * @throws 清单里没有页面。
 */
export function assembleTemplateHtmlFromWorkspace(input: AssembleTemplateHtmlInput): string {
  const { manifest } = input
  const [firstPage] = manifest.pages
  if (firstPage === undefined) throw new Error('prototype: 模板工作区清单里没有页面，无法拼装')
  const activePageId = manifest.pages.some(page => page.pageId === manifest.activePageId)
    ? manifest.activePageId
    : firstPage.pageId
  const tokensCss = input.tokensCss.trim()
  const rules = visibilityRulesOf(manifest, tokensCss)
  const sections = manifest.pages.map((page) => {
    const content = input.stagedPages?.[page.pageId] ?? input.basePages[page.pageId] ?? ''
    return `<section class="lcoder-tpl-page" data-tpl-page-id="${escapeAttribute(page.pageId)}" data-tpl-page-name="${escapeAttribute(page.pageName)}" data-tpl-portal="${page.portal}">
${scopePageStyles(content, page.pageId).trim()}
</section>`
  }).join('\n')
  const title = escapeText(manifest.title ?? firstPage.pageName)
  const theme = manifest.theme === 'dark' ? ' data-theme="dark"' : ' data-theme="light"'
  return `<!doctype html>
<html lang="zh-CN"${theme}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
${tokensCss}
${rules}
</style>
</head>
<body data-active-page="${escapeAttribute(activePageId)}">
${sections}
</body>
</html>`
}

/**
 * 校验并解析工作区清单的磁盘内容；形状不合时显式失败，不静默降级。
 * @param json - `manifest.json` 原文。
 * @returns 校验后的清单。
 */
export function parseTemplateWorkspaceManifest(json: string): TemplateWorkspaceManifest {
  return TemplateWorkspaceManifestSchema.parse(JSON.parse(json))
}
