/**
 * 资源库 AI 沉淀引擎：构造严格 JSON 提示词、解析并校验模型输出、直接写入本机素材与模板。
 *
 * 沉淀会话固定走若汐岗位与工具任务前缀，既不写 `.spec/tasks/`，也不进入业务项目看板。
 */

import type { RemoteResult, StreamFrame } from '@maniu/desktop/contract'
import { buildPromptContent, modelCatalogOf, type ChatImageMediaType, type ChatPendingImage } from '../chat/composer.ts'
import { messagesOf } from '../discussion/history.ts'
import type { MessageKey } from '../locale.ts'
import { DEFAULT_PROTOTYPE_LIBRARY_ID, createCustomLibrary } from './libraries.ts'
import {
  createUserTemplate, type TemplateIndustryCategory, type TemplatePageMapping,
} from './templates.ts'
import { UTILITY_SESSION_TITLE_PREFIX } from '../shell/session-groups.ts'
import { resolveRoleModel } from '../talents/role-models.ts'

/** 沉淀目标；两者同选时新模板绑定新建的素材库。 */
export interface ResourceDistillTargets {
  readonly style: boolean
  readonly template: boolean
}

/** 一份供提示词使用的代码文件。 */
export interface ResourceDistillCodeFile {
  readonly relativePath: string
  readonly content: string
}

/** 一张随提示词下发的截图；`data` 是不带 data URL 前缀的 base64。 */
export interface ResourceDistillImage {
  readonly name: string
  readonly mediaType: ChatImageMediaType
  readonly data: string
}

/** 模型输出的设计素材。 */
export interface DistilledStyle {
  readonly name: string
  readonly summary: string
  readonly densityLabel: string
  readonly palette: readonly string[]
  readonly tokensCss: string
}

/** 模型输出的页面。 */
export interface DistilledTemplatePage {
  readonly pageName: string
  readonly portal: 'mobile' | 'desktop'
  readonly html: string
}

/** 模型输出的页面模板。 */
export interface DistilledTemplate {
  readonly name: string
  readonly summary: string
  readonly category: string
  readonly portal: 'mobile' | 'desktop'
  readonly pages: readonly DistilledTemplatePage[]
}

/** 校验通过的模型输出。 */
export interface ParsedResourceDistill {
  readonly style?: DistilledStyle
  readonly template?: DistilledTemplate
}

/** 解析结果；失败时带可直接展示的可读原因。 */
export type ResourceDistillParseResult =
  | { readonly ok: true; readonly value: ParsedResourceDistill }
  | { readonly ok: false; readonly reason: string }

/** 一次沉淀的入参。 */
export interface ResourceDistillRequest {
  readonly targets: ResourceDistillTargets
  readonly codeFiles: readonly ResourceDistillCodeFile[]
  readonly images: readonly ResourceDistillImage[]
  readonly note?: string
}

/** 直接入库的结果。 */
export interface ResourceDistillResult {
  readonly libraryId: string | null
  readonly templateId: string | null
}

/** 沉淀会话的岗位；与原型工作室一致。 */
const DISTILL_AGENT_PRESET = 'maniu-prototype'

/** 令牌 CSS 必须同时出现在亮色与暗色块中的变量。 */
const REQUIRED_TOKENS = [
  '--bg-canvas', '--bg-surface', '--bg-subtle', '--fg', '--fg-secondary', '--fg-muted',
  '--border', '--accent', '--accent-fg', '--accent-soft', '--radius-card', '--shadow-card',
] as const

/** 合法行业分类与中文别名的归一化表。 */
const CATEGORY_ALIASES: Readonly<Record<string, TemplateIndustryCategory>> = {
  retail: 'retail', 零售: 'retail', 电商: 'retail',
  booking: 'booking', 预约: 'booking', 预订: 'booking',
  crm: 'crm', 客户管理: 'crm',
  community: 'community', 社区: 'community',
  productivity: 'productivity', 效率: 'productivity', 工具: 'productivity',
  healthcare: 'healthcare', 医疗: 'healthcare',
  custom: 'custom', 自定义: 'custom',
}

/** 密度中文名到设计系统词典键的映射。 */
const DENSITY_KEYS: Readonly<Record<string, MessageKey>> = {
  compact: 'library.density.compact', 紧凑: 'library.density.compact',
  balanced: 'library.density.balanced', 适中: 'library.density.balanced',
  airy: 'library.density.airy', 留白克制: 'library.density.airy',
  roomy: 'library.density.roomy', 宽松: 'library.density.roomy',
  classic: 'library.density.classic', 经典: 'library.density.classic',
}

/** 色值只接受三或六位十六进制。 */
const HEX_COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/u

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function textField(value: unknown, field: string): string | undefined {
  if (typeof value !== 'string' || value.trim() === '') return `${field}不能为空`
  return undefined
}

/**
 * 构造资源库沉淀提示词：只要求一个严格 JSON 代码块，不允许多余解释。
 * @param targets - 要沉淀的目标；两者同选时一次给出两段结构。
 * @param codeFiles - 已扫描的代码文件，按优先级排列。
 * @param hasImages - 是否随请求附带了截图。
 * @param note - 用户的补充要求。
 * @returns 发给若汐岗位的完整提示词。
 */
export function buildResourceDistillPrompt(
  targets: ResourceDistillTargets,
  codeFiles: readonly ResourceDistillCodeFile[],
  hasImages: boolean,
  note?: string,
): string {
  const parts: string[] = [
    '你是慢牛资源库的素材沉淀助手。请分析用户提供的截图与前端代码，提炼可复用的设计素材与页面模板。',
    '只输出一个以 ```json 开头、以 ``` 结尾的代码块，块内是严格 JSON；不要输出任何解释、前言或块外文字。',
    'JSON 顶层只能包含下面被要求的对象，不能增加其它键。',
  ]
  if (targets.style) {
    parts.push(
      '需要键 library，值必须含 name、summary、densityLabel、palette、tokensCss。',
      'name 与 summary 用中文；densityLabel 用「紧凑 / 适中 / 留白克制 / 宽松 / 经典」之一。',
      'palette 是 3 至 8 个 #rrggbb 十六进制色值数组。',
      'tokensCss 是一段完整可直接运行的 CSS：必须同时定义 :root 与 [data-theme="dark"] 两个块，',
      '两个块都要完整定义 --bg-canvas、--bg-surface、--bg-subtle、--fg、--fg-secondary、--fg-muted、',
      '--border、--accent、--accent-fg、--accent-soft、--radius-card、--shadow-card 这些慢牛真实变量；',
      '可补充 --control-h、--radius-control、--success 等变量，不要省略值，不要写注释或占位符。',
    )
  }
  if (targets.template) {
    parts.push(
      '需要键 template，值必须含 name、summary、category、portal、pages。',
      'category 只能是 retail、booking、crm、community、productivity、healthcare、custom 之一。',
      'portal 只能是 mobile 或 desktop。',
      'pages 至少 1 项，每项含 pageName、portal（mobile 或 desktop）、html。',
      '每页 html 都是离线可运行的完整 HTML 文档片段：内联样式、只使用上面提炼的设计令牌变量、',
      '不引用外链脚本字体图片、内容必须中文且对真实姓名手机号等敏感信息脱敏。',
    )
  }
  if (hasImages) parts.push('已附带截图，请结合截图判断配色、密度与页面结构。')
  if (codeFiles.length > 0) {
    parts.push('以下是代码目录的只读正文，路径统一用 /：')
    for (const file of codeFiles) {
      parts.push(`--- ${file.relativePath} ---\n${file.content}`)
    }
  }
  if (note !== undefined && note.trim() !== '') parts.push(`用户补充要求：${note.trim()}`)
  return parts.join('\n')
}

/** 从模型输出里取出第一个 JSON 代码块；没有代码块时退回首尾花括号切片。 */
function jsonBlockOf(text: string): string | undefined {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/iu.exec(text)
  if (fenced?.[1] !== undefined) return fenced[1].trim()
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start >= 0 && end > start) return text.slice(start, end + 1).trim()
  return undefined
}

/** 校验令牌 CSS：亮暗两块都必须含全部必需变量。 */
function tokenProblemOf(css: string, targets: ResourceDistillTargets): string | undefined {
  if (!targets.style) return undefined
  const root = /:root\s*\{([\s\S]*?)\}/u.exec(css)?.[1]
  const dark = /\[data-theme\s*=\s*["']dark["']\]\s*\{([\s\S]*?)\}/u.exec(css)?.[1]
  if (root === undefined) return 'tokensCss 缺少 :root 块'
  if (dark === undefined) return 'tokensCss 缺少 [data-theme="dark"] 块'
  const missing = REQUIRED_TOKENS.filter(variable =>
    !new RegExp(`${variable}\\s*:`, 'u').test(root) || !new RegExp(`${variable}\\s*:`, 'u').test(dark),
  )
  if (missing.length > 0) return `tokensCss 缺少变量：${missing.join('、')}`
  return undefined
}

function styleOf(value: unknown, targets: ResourceDistillTargets): DistilledStyle | undefined {
  if (!targets.style && value === undefined) return undefined
  if (!isRecord(value)) return undefined
  for (const field of ['name', 'summary', 'densityLabel', 'tokensCss'] as const) {
    const problem = textField(value[field], `library.${field}`)
    if (problem !== undefined) throw new Error(problem)
  }
  if (!Array.isArray(value.palette) || value.palette.length === 0) throw new Error('library.palette 不能为空')
  const palette: string[] = []
  for (const entry of value.palette) {
    if (typeof entry !== 'string' || !HEX_COLOR.test(entry)) throw new Error(`palette 色值不合法：${String(entry)}`)
    palette.push(entry)
  }
  const tokensCss = typeof value.tokensCss === 'string' ? value.tokensCss : ''
  const tokenProblem = tokenProblemOf(tokensCss, { style: true, template: false })
  if (tokenProblem !== undefined) throw new Error(tokenProblem)
  return {
    name: typeof value.name === 'string' ? value.name.trim() : '',
    summary: typeof value.summary === 'string' ? value.summary.trim() : '',
    densityLabel: typeof value.densityLabel === 'string' ? value.densityLabel.trim() : '',
    palette,
    tokensCss,
  }
}

function templateOf(value: unknown, targets: ResourceDistillTargets): DistilledTemplate | undefined {
  if (!targets.template && value === undefined) return undefined
  if (!isRecord(value)) return undefined
  for (const field of ['name', 'summary', 'category', 'portal'] as const) {
    const problem = textField(value[field], `template.${field}`)
    if (problem !== undefined) throw new Error(problem)
  }
  if (value.portal !== 'mobile' && value.portal !== 'desktop') throw new Error('template.portal 只能是 mobile 或 desktop')
  if (!Array.isArray(value.pages) || value.pages.length === 0) throw new Error('template.pages 至少要有 1 页')
  const pages: DistilledTemplatePage[] = value.pages.map((entry, index) => {
    if (!isRecord(entry)) throw new Error(`第 ${String(index + 1)} 页必须是对象`)
    for (const field of ['pageName', 'html'] as const) {
      const problem = textField(entry[field], `第 ${String(index + 1)} 页的 ${field}`)
      if (problem !== undefined) throw new Error(problem)
    }
    if (entry.portal !== 'mobile' && entry.portal !== 'desktop') {
      throw new Error(`第 ${String(index + 1)} 页的 portal 只能是 mobile 或 desktop`)
    }
    return {
      pageName: typeof entry.pageName === 'string' ? entry.pageName.trim() : '',
      portal: entry.portal,
      html: typeof entry.html === 'string' ? entry.html : '',
    }
  })
  return {
    name: typeof value.name === 'string' ? value.name.trim() : '',
    summary: typeof value.summary === 'string' ? value.summary.trim() : '',
    category: typeof value.category === 'string' ? value.category.trim() : '',
    portal: value.portal,
    pages,
  }
}

/**
 * 从模型回复中解析并校验沉淀结果。
 *
 * 不改写模型原文；任何字段缺失、色值非法或令牌不全都返回可读原因，材料由调用方保留以便重试。
 * @param output - 助手回复正文。
 * @param targets - 本次要求的沉淀目标；缺省时按输出里实际存在的对象解析。
 * @returns 校验后的素材与模板，或带原因的失败结果。
 */
export function parseResourceDistillOutput(
  output: string,
  targets: ResourceDistillTargets = { style: true, template: true },
): ResourceDistillParseResult {
  const block = jsonBlockOf(output)
  if (block === undefined) return { ok: false, reason: '回复里没有找到 JSON 代码块' }
  let parsed: unknown
  try {
    parsed = JSON.parse(block)
  } catch (cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause)
    return { ok: false, reason: `JSON 解析失败：${detail}` }
  }
  if (!isRecord(parsed)) return { ok: false, reason: 'JSON 顶层必须是对象' }
  try {
    const style = styleOf(parsed.library, targets)
    const template = templateOf(parsed.template, targets)
    if (targets.style && style === undefined) return { ok: false, reason: '缺少 library 对象' }
    if (targets.template && template === undefined) return { ok: false, reason: '缺少 template 对象' }
    if (style === undefined && template === undefined) return { ok: false, reason: '没有任何可沉淀的内容' }
    return { ok: true, value: { ...(style === undefined ? {} : { style }), ...(template === undefined ? {} : { template }) } }
  } catch (cause: unknown) {
    return { ok: false, reason: cause instanceof Error ? cause.message : String(cause) }
  }
}

/** 把模型给的行业字符串归一到模板库允许的分类。 */
function categoryOf(value: string): TemplateIndustryCategory {
  return CATEGORY_ALIASES[value] ?? 'custom'
}

/** 把模型给的页面列表转成模板库页面映射；沉淀页统一用 custom 母版与单端归属。 */
function pagesOf(template: DistilledTemplate): readonly TemplatePageMapping[] {
  return template.pages.map(page => ({
    name: page.pageName,
    pattern: 'custom',
    portal: 'single',
    customHtml: page.html,
    layoutNote: `沉淀自${page.portal === 'mobile' ? '手机' : '桌面'}页面`,
  }))
}

/**
 * 把校验后的输出直接写入本机素材库与模板库。
 * @param parsed - 校验后的沉淀结果。
 * @param targets - 本次要求的沉淀目标。
 * @returns 新建的资源 id；未要求的类型为 null。
 */
export function saveDistilledResources(
  parsed: ParsedResourceDistill,
  targets: ResourceDistillTargets,
): ResourceDistillResult {
  let libraryId: string | null = null
  let templateId: string | null = null
  if (targets.style && parsed.style !== undefined) {
    const style = parsed.style
    const created = createCustomLibrary({
      name: style.name,
      summary: style.summary,
      tags: ['AI 沉淀', style.densityLabel],
      palette: [...style.palette],
      tokensCss: style.tokensCss,
      baseCss: '',
      designSpec: style.summary,
      densityLabel: DENSITY_KEYS[style.densityLabel] ?? 'library.density.balanced',
      suitability: { bestFor: [], avoidFor: [] },
    })
    libraryId = created.created.id
  }
  if (targets.template && parsed.template !== undefined) {
    const template = parsed.template
    const created = createUserTemplate({
      name: template.name,
      category: categoryOf(template.category),
      ...(categoryOf(template.category) === 'custom' ? { customCategoryLabel: template.category } : {}),
      portal: template.portal,
      libraryId: libraryId ?? DEFAULT_PROTOTYPE_LIBRARY_ID,
      summary: template.summary,
      pages: pagesOf(template),
      designGuide: template.summary,
    })
    templateId = created.created.id
  }
  return { libraryId, templateId }
}

/** 把沉淀图片转成 composer 认识的附件。 */
function imagesOf(images: readonly ResourceDistillImage[]): ChatPendingImage[] {
  return images.map(image => ({
    id: image.name,
    kind: 'image' as const,
    name: image.name,
    bytes: 0,
    mediaType: image.mediaType,
    data: image.data,
  }))
}

function isStreamRecord(value: unknown): value is Record<string, unknown> {
  return isRecord(value)
}

/** 从一条 follow item 里提取助手正文增量与结束信号。 */
function assistantFrameOf(value: unknown): { readonly chunk: string; readonly ended: boolean } | undefined {
  if (!isStreamRecord(value) || value.type !== 'assistant-stream' || !isStreamRecord(value.frame)) return undefined
  const frame = value.frame
  if (frame.type === 'chunk' && typeof frame.chunk === 'string') return { chunk: frame.chunk, ended: false }
  if (frame.type === 'end' && isStreamRecord(frame.outcome) && frame.outcome.kind === 'committed') {
    return { chunk: '', ended: true }
  }
  return undefined
}

/** 等待跟随流里本轮助手回复结束；超时或非提交结束都按空正文返回。 */
function waitForAssistant(
  bridge: DistillBridge,
  streamId: string,
  chunks: { index: number; text: string }[],
): Promise<void> {
  return new Promise((resolve) => {
    const state: {
      done: boolean
      off: () => void
      timer?: ReturnType<typeof setTimeout>
    } = { done: false, off: () => {} }
    const finish = (): void => {
      if (state.done) return
      state.done = true
      if (state.timer !== undefined) clearTimeout(state.timer)
      state.off()
      resolve()
    }
    state.off = bridge.onStreamFrame((id: string, frame: StreamFrame) => {
      if (id !== streamId) return
      if (frame.kind === 'end' || frame.kind === 'error') {
        finish()
        return
      }
      if (frame.kind !== 'item') return
      const delta = assistantFrameOf(frame.value)
      if (delta === undefined) return
      if (delta.chunk !== '') chunks.push({ index: chunks.length, text: delta.chunk })
      if (delta.ended) finish()
    })
    state.timer = setTimeout(finish, 5 * 60_000)
  })
}

/** 宿主调用与流订阅；测试可注入替身。 */
export interface DistillBridge {
  readonly call: (namespace: string, method: string, args: object) => Promise<RemoteResult>
  readonly openStream: (namespace: string, method: string, args: object) => Promise<string>
  readonly onStreamFrame: (listener: (streamId: string, frame: StreamFrame) => void) => () => void
  readonly cancelStream?: (streamId: string) => Promise<void>
}

/** 默认桥接直接取渲染端窄 IPC。 */
function defaultBridge(): DistillBridge {
  return {
    call: (namespace, method, args) => window.lcoder.call(namespace, method, args),
    openStream: (namespace, method, args) => window.lcoder.openStream(namespace, method, args),
    onStreamFrame: listener => window.lcoder.onStreamFrame(listener),
    cancelStream: streamId => window.lcoder.cancelStream(streamId),
  }
}

/** 岗位未绑定模型时，按目录默认项（或第一项）对齐原型工作室的有效模型。 */
async function selectCatalogModel(bridge: DistillBridge, sessionId: string): Promise<void> {
  const answer = await bridge.call('session', 'modelCatalog', {}).catch(() => undefined)
  if (answer === undefined || !answer.ok) return
  const catalog = modelCatalogOf(answer.value)
  const choice = catalog.defaultChoice
  const option = (choice === undefined
    ? undefined
    : catalog.options.find(item => item.provider === choice.provider && item.model === choice.model)) ?? catalog.options[0]
  if (option === undefined) return
  await bridge.call('session', 'selectModel', {
    request: { sessionId, provider: option.provider, model: option.model },
  }).catch(() => undefined)
}

/** 从会话事件里读最后一条助手正文，流式块丢帧时用它兜底。 */
async function readFinalReply(call: DistillBridge['call'], sessionId: string): Promise<string> {
  const answer = await call('session', 'events', {
    request: { address: { kind: 'session', sessionId }, maxMessages: 20 },
  })
  if (!answer.ok || !isRecord(answer.value)) return ''
  const messages = messagesOf(answer.value.records)
  const last = messages.filter(message => message.role === 'assistant' && message.text.trim() !== '').at(-1)
  return last?.text ?? ''
}

/**
 * 建工具任务会话、跟随流拿完整回复、解析并直接入库。
 *
 * 会话固定 `maniu-prototype` 岗位，标题以工具任务前缀开头；不触碰项目任务系统。
 * @param request - 材料、目标与补充要求。
 * @param bridge - 可选的宿主桥替身。
 * @returns 新建的素材库与模板 id。
 * @throws 建会话、发消息、解析或入库失败时抛出带原因的错误。
 */
export async function runResourceDistill(
  request: ResourceDistillRequest,
  bridge: DistillBridge = defaultBridge(),
): Promise<ResourceDistillResult> {
  const created = await bridge.call('session', 'create', {
    request: { agentPreset: DISTILL_AGENT_PRESET },
  })
  if (!created.ok) throw new Error(`${created.error.code}: ${created.error.message}`)
  if (!isRecord(created.value) || typeof created.value.sessionId !== 'string') {
    throw new Error('沉淀会话创建失败：没有拿到会话号')
  }
  const sessionId = created.value.sessionId
  await bridge.call('session', 'rename', {
    request: { sessionId, title: `${UTILITY_SESSION_TITLE_PREFIX}沉淀素材与模板` },
  }).catch(() => undefined)

  const binding = resolveRoleModel(DISTILL_AGENT_PRESET)
  if (binding !== null && binding.provider !== '' && binding.model !== '') {
    await bridge.call('session', 'selectModel', {
      request: {
        sessionId,
        provider: binding.provider,
        model: binding.model,
        ...(binding.reasoningEffort === undefined ? {} : { reasoningEffort: binding.reasoningEffort }),
      },
    }).catch(() => undefined)
  } else {
    await selectCatalogModel(bridge, sessionId)
  }

  const chunks: { index: number; text: string }[] = []
  const streamId = await bridge.openStream('session', 'follow', {
    request: { address: { kind: 'session', sessionId }, activate: true, assistantStream: true, maxMessages: 20 },
  })
  const waiting = waitForAssistant(bridge, streamId, chunks)
  const prompt = buildResourceDistillPrompt(request.targets, request.codeFiles, request.images.length > 0, request.note)
  const accepted = await bridge.call('session', 'prompt', {
    request: {
      requestId: `distill-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      sessionId,
      mode: 'queue',
      content: buildPromptContent(prompt, imagesOf(request.images)),
    },
  })
  if (!accepted.ok) {
    await bridge.cancelStream?.(streamId)
    throw new Error(`${accepted.error.code}: ${accepted.error.message}`)
  }
  await waiting
  await bridge.cancelStream?.(streamId)

  const streamed = chunks.sort((left, right) => left.index - right.index).map(chunk => chunk.text).join('')
  const final = await readFinalReply(bridge.call, sessionId)
  const output = final.trim() === '' ? streamed : final
  const parsed = parseResourceDistillOutput(output, request.targets)
  if (!parsed.ok) throw new Error(parsed.reason)
  return saveDistilledResources(parsed.value, request.targets)
}
