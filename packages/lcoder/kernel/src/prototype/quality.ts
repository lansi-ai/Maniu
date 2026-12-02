/**
 * 原型 HTML 的质量门禁：落盘前自动校验，失败返回结构化原因而不写半成品。
 *
 * 校验项全部是机械可判定的：可解析、必需区块、可见正文占位、零脚本零外链、体积与路径、
 * 需求关键词命中；传入可选要求时再校验设计系统令牌、暗夜主题与双端视图。
 * 功能蓝图存在时逐项校验 `data-feature` 模块覆盖，并拒绝「敬请期待」这类空壳占位文案。
 * 模型按失败项修正后可重试 1 到 2 次。
 */
import { Script } from 'node:vm'
import type { BlueprintFeature } from './blueprint.js'
import { MAX_HTML_BYTES } from './paths.js'

/** 一条失败项；`code` 稳定，`message` 给人读。 */
export interface QualityIssue {
  readonly code: string
  readonly message: string
}

/** 关键词命中情况。 */
export interface KeywordCoverage {
  readonly keywords: readonly string[]
  readonly hits: readonly string[]
  readonly misses: readonly string[]
  readonly hitRate: number
}

/** 一次质量校验的完整结果。 */
export interface QualityReport {
  readonly ok: boolean
  readonly passed: readonly string[]
  readonly failed: readonly QualityIssue[]
  readonly keywords: KeywordCoverage
  readonly bytes: number
}

/** 必需应用骨架：`id` 是失败项 code 的一部分，贴合多页面真实应用原型并兼容旧五段式原型。 */
const REQUIRED_SECTIONS: readonly { readonly id: string; readonly label: string; readonly pattern: RegExp }[] = [
  { id: 'navigation', label: '导航结构', pattern: /<nav\b|<aside\b|\brole\s*=\s*["']navigation["']|\bclass\s*=\s*["'][^"']*\b(nav|navbar|sidebar|topbar|tabs)\b/i },
  { id: 'main-view', label: '主视图内容区', pattern: /<main\b|<section\b|\bdata-view\s*=|\bclass\s*=\s*["'][^"']*\b(view|page|workspace|feature|features)\b/i },
  { id: 'interactive-ui', label: '业务交互控件区', pattern: /<form\b|<table\b|<ul\b|<ol\b|<button\b|\bclass\s*=\s*["'][^"']*\b(list|grid|table|card)\b/i },
]

/** 设计系统的基础样式块必须携带的核心变量；缺少任一即判定没有复用落盘的规范。 */
export const DESIGN_SYSTEM_CORE_TOKENS = ['--bg-canvas', '--bg-surface', '--accent', '--radius-card'] as const

/** 空壳占位文案；命中任一即判定界面没有实现真实功能。 */
const STUB_PLACEHOLDER = /敬请期待|功能开发中|暂未实现|\bTODO\b|\bcoming\s+soon\b/i

/**
 * 宿主运行时外壳的样式块；外壳自带暗夜弹窗样式与主题消息，
 * 不能算作模型给页面实现了暗夜主题或复用了设计令牌。
 */
const RUNTIME_SHELL_STYLE = /<style\b[^>]*\bdata-lcoder-runtime-shell\b[^>]*>[\s\S]*?<\/style\s*>/gi

/** 质量门禁的可选附加要求；缺省时不启用，与历史两参调用完全一致。 */
export interface PrototypeQualityOptions {
  /** 逐项要求出现的 CSS 变量名；与 `designSystemRequired` 合并去重。 */
  readonly requiredTokens?: readonly string[]
  /** 要求 HTML 复用设计系统核心变量；`true` 时校验 `DESIGN_SYSTEM_CORE_TOKENS`。 */
  readonly designSystemRequired?: boolean
  /** 要求同时支持亮色与 `[data-theme="dark"]`，并监听 `set-theme` 主题消息。 */
  readonly requireDarkTheme?: boolean
  /** 要求同屏包含 `portal-user` 与 `portal-admin` 两个视图。 */
  readonly requireDualPortal?: boolean
  /** 逐项要求出现的功能模块；每个模块以 `data-feature` 容器或 `window.__lcoderModules` 注册为准。 */
  readonly requiredFeatures?: readonly BlueprintFeature[]
}

/** 关键词命中率下限；低于它判定需求覆盖不足。 */
export const MIN_KEYWORD_HIT_RATE = 0.4

/** 从需求正文提取关键词时忽略的高频虚词与 PRD 文档元信息词（避免逼模型把需求文档抄进软件界面）。 */
const STOP_WORDS = new Set([
  '用户', '系统', '功能', '需求', '原型', '页面', '界面', '设计', '实现', '具备', '可以', '能够',
  '一个', '这个', '那个', '以及', '并且', '或者', '其他', '通过', '进行', '支持', '提供', '相关',
  '需要', '应该', '必须', '使用', '包括', '例如', '如果', '然后', '没有', '不是', '就是',
  '背景与目标', '核心功能', '验收口径', '需求要点', '状态机', '变更记录', '验收', '背景', '目标',
])

/** HTML 结构标签的栈平衡检查；只覆盖常见容器与标题标签。 */
const STACK_TAGS = new RegExp(
  '^(html|head|body|div|section|header|footer|main|nav|article|aside|ul|ol|li|table|'
  + 'thead|tbody|tr|td|th|h[1-6]|p|span|button|form|label|figure|figcaption)$',
)
const VOID_TAGS = /^(meta|link|br|hr|img|input|source|area|base|col|embed|param|track|wbr)$/

/**
 * 剥离 `<script>` 与 `<style>` 的正文内容（保留外层空标签），避免脚本里的 `<` / `>` 比较符干扰标签栈解析。
 * @param html - 原始 HTML。
 * @returns 剥离脚本与样式正文后的 HTML。
 */
function stripRawTextBodies(html: string): string {
  return html
    .replace(/<script\b([^>]*)>[\s\S]*?<\/script\s*>/gi, '<script$1></script>')
    .replace(/<style\b([^>]*)>[\s\S]*?<\/style\s*>/gi, '<style$1></style>')
}

/**
 * 剥离 `<script>` / `<style>` 正文、注释与标签，只保留用户可见正文。
 * @param html - 原始 HTML。
 * @returns 去掉脚本、样式与标签后的文本。
 */
function renderedText(html: string): string {
  return stripRawTextBodies(html)
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]*>/g, ' ')
}

/** 内联脚本块的类别：可执行 JS、结构化 JSON、无需校验的非执行块。 */
type InlineScriptKind = 'js' | 'json' | 'skip'

/** 可执行 JS 的 type 标记；空 type 与 module 都按 JS 处理。 */
const EXECUTABLE_SCRIPT_TYPES = new Set([
  'text/javascript', 'application/javascript', 'text/ecmascript', 'application/ecmascript', 'module',
])

/** 需要用 JSON.parse 校验的结构化脚本类型。 */
const JSON_SCRIPT_TYPES = new Set(['application/json', 'application/ld+json', 'importmap', 'speculationrules'])

/** 一个内联脚本块：归一后的 type、正文与校验类别。 */
interface InlineScriptBlock {
  readonly type: string
  readonly body: string
  readonly kind: InlineScriptKind
}

/**
 * 读取 `<script>` 开标签上的 type 标记：不区分大小写，兼容单双引号与无引号，忽略 `;charset=` 参数。
 * @param attributes - 开标签里标签名之后的属性原文。
 * @returns 小写 type 值；未声明时为空串。
 */
function scriptTypeOf(attributes: string): string {
  const match = /(?:^|\s)type\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i.exec(attributes)
  const value = (match?.[1] ?? match?.[2] ?? match?.[3] ?? '').split(';')[0] ?? ''
  return value.trim().toLowerCase()
}

/**
 * 判定脚本块属于哪类校验：可执行 JS、结构化 JSON，或直接跳过的非执行块。
 * @param type - 归一后的 type 值。
 * @returns 校验类别。
 */
function scriptKindOf(type: string): InlineScriptKind {
  if (type === '' || EXECUTABLE_SCRIPT_TYPES.has(type)) return 'js'
  if (JSON_SCRIPT_TYPES.has(type)) return 'json'
  return 'skip'
}

/** 提取全部非空内联 `<script>` 块，按 type 分类后交给各自的校验。 */
function extractInlineScripts(html: string): InlineScriptBlock[] {
  const blocks: InlineScriptBlock[] = []
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const type = scriptTypeOf(match[1] ?? '')
    const body = match[2] ?? ''
    if (body.trim() === '') continue
    blocks.push({ type, body, kind: scriptKindOf(type) })
  }
  return blocks
}

/**
 * 用 JSON.parse 校验结构化脚本块（JSON、JSON-LD、importmap、speculationrules）。
 * @param blocks - 归为 JSON 类别的脚本块。
 * @returns 语法失败项；全部合格时为空数组。
 */
function checkJsonScripts(blocks: readonly InlineScriptBlock[]): QualityIssue[] {
  const issues: QualityIssue[] = []
  for (const [index, block] of blocks.entries()) {
    try {
      JSON.parse(block.body)
    } catch (cause: unknown) {
      const detail = cause instanceof Error ? cause.message : String(cause)
      issues.push({
        code: 'JSON_SCRIPT_SYNTAX_ERROR',
        message: `内联 <script type="${block.type}"> 第 ${String(index + 1)} 个 JSON 块语法错误：${detail}`,
      })
    }
  }
  return issues
}

/**
 * 校验内联脚本语法与静态 `getElementById` 目标一致性。
 * @param html - 完整单文件 HTML。
 * @param scripts - 提取出的非空内联脚本文本列表。
 * @returns 语法或缺失 DOM id 的失败项（全部合格时为空数组）。
 */
function checkInlineScripts(html: string, scripts: readonly string[]): QualityIssue[] {
  if (scripts.length === 0) return []
  const issues: QualityIssue[] = []
  for (const [index, body] of scripts.entries()) {
    try {
      new Script(body, { filename: `prototype-inline-${String(index + 1)}.js` })
    } catch (cause: unknown) {
      const detail = cause instanceof Error ? cause.message : String(cause)
      issues.push({
        code: 'SCRIPT_SYNTAX_ERROR',
        message: `内联脚本 #${String(index + 1)} 存在语法错误：${detail}`,
      })
    }
  }
  const markup = stripRawTextBodies(html)
  const declaredIds = new Set<string>()
  for (const match of markup.matchAll(/\bid\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi)) {
    const id = match[1] ?? match[2] ?? match[3] ?? ''
    if (id !== '') declaredIds.add(id)
  }
  const combinedScript = scripts.join('\n')
  const missingIds = new Set<string>()
  for (const match of combinedScript.matchAll(/\bgetElementById\s*\(\s*(['"])([^'"]+)\1\s*\)/g)) {
    const id = match[2] ?? ''
    if (id === '' || declaredIds.has(id)) continue
    // 跳过脚本内部动态创建的 id（如 el.id = 'foo' 或模板里 id="foo" / id='foo'）
    const dynamicPattern = new RegExp(`(?:\\.id\\s*=\\s*['"]${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"]|\\bid\\s*=\\s*['"]${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"]|setAttribute\\(\\s*['"]id['"]\\s*,\\s*['"]${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"]\\s*\\))`)
    if (!dynamicPattern.test(combinedScript)) missingIds.add(id)
  }
  if (missingIds.size > 0) {
    issues.push({
      code: 'MISSING_SCRIPT_TARGET',
      message: `内联脚本引用了 HTML 中不存在的 DOM id：${[...missingIds].slice(0, 8).join('、')}`,
    })
  }
  return issues
}

/**
 * 检查 HTML 基本可解析：有根元素、结构标签成对闭合。
 * @param html - 完整 HTML 字符串。
 * @returns 可解析为 true。
 */
export function isParseableHtml(html: string): boolean {
  const trimmed = stripRawTextBodies(html).trim()
  if (!/^<!doctype\s+html\b|^<html\b/i.test(trimmed)) return false
  if (!/<\/html\s*>/i.test(trimmed)) return false
  const stack: string[] = []
  for (const match of trimmed.matchAll(/<\/?([a-zA-Z][a-zA-Z0-9]*)\b[^>]*>/g)) {
    const raw = match[0]
    const tag = (match[1] ?? '').toLowerCase()
    if (VOID_TAGS.test(tag) || raw.startsWith('<!') || raw.endsWith('/>')) continue
    if (!STACK_TAGS.test(tag)) continue
    if (raw.startsWith('</')) {
      if (stack.pop() !== tag) return false
    } else {
      stack.push(tag)
    }
  }
  return stack.length === 0
}

/**
 * 从需求正文提取关键词：中文词块优先，其次英文标题词。
 * @param text - 需求正文 Markdown。
 * @returns 去重后的关键词，最多 20 个。
 */
export function extractKeywords(text: string): string[] {
  const body = text
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/<[^>]*>/g, ' ')
  const cjk = [...body.matchAll(/[\u4e00-\u9fff]{2,8}/g)].map(match => match[0])
  const latin = [...body.matchAll(/\b[A-Za-z][A-Za-z0-9_-]{2,}\b/g)].map(match => match[0])
  const counts = new Map<string, number>()
  for (const word of [...cjk, ...latin]) {
    if (word.length < 2 || STOP_WORDS.has(word)) continue
    counts.set(word, (counts.get(word) ?? 0) + 1)
  }
  return [...counts.entries()]
    .sort((left, right) => right[1] - left[1] || right[0].length - left[0].length)
    .map(([word]) => word)
    .slice(0, 20)
}

/**
 * 统计关键词命中；没有可用关键词时命中率记为 1，不冤枉空需求。
 * @param html - 原型 HTML。
 * @param keywords - 关键词集合。
 * @returns 命中明细。
 */
export function keywordCoverage(html: string, keywords: readonly string[]): KeywordCoverage {
  const haystack = html.toLowerCase()
  const hits = keywords.filter(word => haystack.includes(word.toLowerCase()))
  const misses = keywords.filter(word => !hits.includes(word))
  return {
    keywords,
    hits,
    misses,
    hitRate: keywords.length === 0 ? 1 : hits.length / keywords.length,
  }
}

/**
 * 取模型产物的内联 `<style>` 正文；宿主运行时外壳的样式不计入。
 * @param html - 完整 HTML。
 * @returns 拼接后的样式正文。
 */
function inlineStyles(html: string): string {
  return [...html.replace(RUNTIME_SHELL_STYLE, '').matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)]
    .map(match => match[1] ?? '')
    .join('\n')
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * 判定一个功能模块是否在 HTML 里声明：模块容器带 `data-feature`（HTML 属性、
 * `setAttribute` 或 `dataset.feature`），或脚本向 `window.__lcoderModules`
 * 注册了同 id 的渲染函数（索引赋值、索引读取或对象字面量函数属性）。
 *
 * 每条规则都要求真实的赋值或 DOM 标记语法；功能 id 一律转义后当字面量匹配，
 * 不会把 `user.login` 当成正则。索引赋值与对象字面量函数属性两条只在正文
 * 提到 `__lcoderModules` 时启用，避免普通文案里的 `{ id: fn }` 误放行。
 * @param html - 完整 HTML 或分片脚本。
 * @param id - 功能标识。
 * @returns 已声明时为 true。
 */
export function hasFeatureModule(html: string, id: string): boolean {
  // 先剥 HTML 与块注释：注释里的示例标记不算实现。
  const source = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
  const escaped = escapeRegExp(id)
  const quotedId = `(["'])${escaped}\\1`
  if (new RegExp(`<[^>]*\\sdata-feature\\s*=\\s*${quotedId}`).test(source)) return true
  if (new RegExp(`setAttribute\\(\\s*(["'])data-feature\\1\\s*,\\s*(["'])${escaped}\\2\\s*\\)`).test(source)) return true
  if (new RegExp(`\\bdataset\\.feature\\s*=\\s*${quotedId}`).test(source)) return true
  if (new RegExp(`__lcoderModules\\s*\\[\\s*${quotedId}\\s*\\]`).test(source)) return true
  if (!source.includes('__lcoderModules')) return false
  if (new RegExp(`\\[\\s*${quotedId}\\s*\\]\\s*=`).test(source)) return true
  return new RegExp(
    `${quotedId}\\s*:\\s*(?:async\\s+)?(?:function\\b|\\([^)]*\\)\\s*=>|[A-Za-z_$][\\w$]*\\s*=>)`,
  ).test(source)
}

/**
 * 找出一段 HTML 或脚本里的空壳占位文案。
 * @param text - 待检查的正文或脚本。
 * @returns 命中的占位词；没有命中时返回 undefined。
 */
export function stubPlaceholderIn(text: string): string | undefined {
  return STUB_PLACEHOLDER.exec(text)?.[0]
}

/**
 * 运行全部质量校验；不修改 HTML。
 * @param html - 完整单文件 HTML。
 * @param requirementText - 需求正文，用于关键词命中。
 * @param options - 可选的附加要求；缺省时只运行历史校验项。
 * @returns 通过项、失败项与关键词命中情况。
 */
export function validatePrototypeHtml(
  html: string,
  requirementText: string,
  options?: PrototypeQualityOptions,
): QualityReport {
  const passed: string[] = []
  const failed: QualityIssue[] = []
  const bytes = Buffer.byteLength(html, 'utf8')

  const add = (ok: boolean, name: string, issue: QualityIssue): void => {
    if (ok) passed.push(name)
    else failed.push(issue)
  }

  add(isParseableHtml(html), 'parseable', { code: 'UNPARSEABLE_HTML', message: 'HTML 不可解析：缺少根元素或结构标签未成对闭合' })

  const missingSections = REQUIRED_SECTIONS.filter(section => !section.pattern.test(html))
  add(missingSections.length === 0, 'sections', {
    code: 'MISSING_SECTIONS',
    message: `缺少必需区块：${missingSections.map(section => section.label).join('、')}`,
  })

  const placeholder = /\b(?:undefined|NaN)\b/.exec(renderedText(html))?.[0]
  add(placeholder === undefined, 'rendered-text', {
    code: 'RENDERED_UNDEFINED',
    message: `原型正文出现占位输出「${placeholder ?? ''}」：请补齐真实数据，删除 undefined / NaN 等占位文本`,
  })

  const forbidden: string[] = []
  if (/<script\b[^>]*\bsrc\s*=/i.test(html)) forbidden.push('外部 <script src>')
  if (/<iframe\b/i.test(html)) forbidden.push('<iframe>')
  if (/<object\b|<embed\b/i.test(html)) forbidden.push('<object>/<embed>')
  if (/\b(?:href|src)\s*=\s*["']\s*https?:\/\//i.test(html)) forbidden.push('http(s) 外链')
  if (/@import\b|<link\b[^>]*rel\s*=\s*["']stylesheet/i.test(html)) forbidden.push('外部样式')
  if (/url\(\s*["']?\s*https?:\/\//i.test(html)) forbidden.push('外链资源')
  const scriptBlocks = extractInlineScripts(html)
  const scripts = scriptBlocks.filter(block => block.kind === 'js').map(block => block.body)
  const scriptBody = scripts.join('\n')
  if (/\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon)\b/i.test(scriptBody)) {
    forbidden.push('网络请求 API')
  }
  if (/\b(?:eval\s*\(|new\s+Function\b|window\.open\s*\(|document\.write\s*\()/i.test(scriptBody)) {
    forbidden.push('危险脚本调用')
  }
  add(forbidden.length === 0, 'no-unsafe-markup', {
    code: 'UNSAFE_MARKUP',
    message: `原型含禁止内容：${forbidden.join('、')}；仅允许自包含内联交互脚本，禁止外链脚本、外链资源与网络请求`,
  })

  const scriptIssues = checkInlineScripts(html, scripts)
  const jsonScripts = scriptBlocks.filter(block => block.kind === 'json')
  if (jsonScripts.length > 0) {
    const jsonIssues = checkJsonScripts(jsonScripts)
    if (jsonIssues.length === 0) passed.push('json-script-valid')
    else failed.push(...jsonIssues)
  }
  if (scriptIssues.length === 0) {
    passed.push('script-valid')
  } else {
    failed.push(...scriptIssues)
  }

  add(bytes <= MAX_HTML_BYTES, 'size', {
    code: 'HTML_TOO_LARGE',
    message: `HTML 超过 ${String(MAX_HTML_BYTES)} 字节上限（当前 ${String(bytes)} 字节）`,
  })

  const keywords = keywordCoverage(html, extractKeywords(requirementText))
  add(keywords.hitRate >= MIN_KEYWORD_HIT_RATE, 'keywords', {
    code: 'LOW_KEYWORD_COVERAGE',
    message: `需求关键词命中率 ${String(Math.round(keywords.hitRate * 100))}% 低于 ${String(Math.round(MIN_KEYWORD_HIT_RATE * 100))}%：未命中 ${keywords.misses.slice(0, 8).join('、') || '无'}`,
  })

  const requiredTokens = [...new Set([
    ...(options?.designSystemRequired === true ? DESIGN_SYSTEM_CORE_TOKENS : []),
    ...(options?.requiredTokens ?? []),
  ])]
  if (requiredTokens.length > 0) {
    const styles = inlineStyles(html)
    const missing = requiredTokens.filter(token => !new RegExp(`${escapeRegExp(token)}\\s*:`).test(styles))
    add(missing.length === 0, 'design-system-tokens', {
      code: 'DESIGN_SYSTEM_TOKENS_MISSING',
      message: `原型样式缺少设计系统核心变量：${missing.join('、')}；必须原样内联并复用设计系统包里的 CSS 变量与 .ui-* 基础类`,
    })
  }

  if (options?.requireDarkTheme === true) {
    const hasDarkTheme = /\[data-theme\s*=\s*["']dark["']\]/.test(html.replace(RUNTIME_SHELL_STYLE, ''))
    const listensTheme = /['"]set-theme['"]/.test(html)
    add(hasDarkTheme && listensTheme, 'dark-theme', {
      code: 'DARK_THEME_MISSING',
      message: `暗夜主题不完整：${hasDarkTheme ? '' : '缺少 [data-theme="dark"] 样式；'}${listensTheme ? '' : '缺少 set-theme 主题消息监听；'}需同时支持亮色与暗色`,
    })
  }

  if (options?.requireDualPortal === true) {
    const hasUserPortal = /\bid\s*=\s*["']portal-user["']/.test(html)
    const hasAdminPortal = /\bid\s*=\s*["']portal-admin["']/.test(html)
    const missingPortals = [
      ...(hasUserPortal ? [] : ['portal-user']),
      ...(hasAdminPortal ? [] : ['portal-admin']),
    ]
    add(missingPortals.length === 0, 'dual-portal', {
      code: 'DUAL_PORTAL_MISSING',
      message: `双端原型缺少视图标识：${missingPortals.join('、')}；HTML 必须同时包含 id 为 portal-user 与 portal-admin 的两个视图`,
    })
  }

  const requiredFeatures = options?.requiredFeatures ?? []
  if (requiredFeatures.length > 0) {
    const missing = requiredFeatures.filter(feature => !hasFeatureModule(html, feature.id))
    add(missing.length === 0, 'required-features', {
      code: 'MISSING_FEATURES',
      message: `原型缺少必需功能模块：${missing.map(feature => `${feature.id}（${feature.name}）`).join('、')}；每个模块容器必须带 data-feature="<id>"，或由 window.__lcoderModules['<id>'] 注册渲染函数`,
    })
  }

  const stubWord = stubPlaceholderIn(html)
  add(stubWord === undefined, 'no-stub-placeholder', {
    code: 'STUB_PLACEHOLDER_DETECTED',
    message: `原型含空壳占位文案「${stubWord ?? ''}」：相关模块必须实现真实内容，不能用「敬请期待 / 功能开发中 / 暂未实现 / TODO / coming soon」占位`,
  })

  return { ok: failed.length === 0, passed, failed, keywords, bytes }
}

/**
 * 把质量失败折成可读的一句话，供工具回执与会话重试提示。
 * @param report - 质量结果。
 * @returns 通过时为空串；失败时为逐项说明。
 */
export function describeFailures(report: QualityReport): string {
  return report.failed.map(issue => `${issue.code}: ${issue.message}`).join('；')
}
