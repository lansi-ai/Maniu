/**
 * 人机命令 `requirement_import`：直接把已有需求文档（支持多文档与图片/附件）导入成 `draft` 状态需求。
 *
 * 与 `requirement_approve` 分工明确：导入只落盘起草态需求，不跳过评审与定稿门槛，
 * 后续仍需完成至少一轮评审并经人确认后才能进入 `confirmed`。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'

import { createRequirement } from '../kernel/requirement-store.js'
import { resolveRoot } from '../kernel/spec-root.js'
import type { RootInput, SpecRootContext } from '../kernel/spec-root.js'
import { ensureStandardDocs } from '../kernel/standards-store.js'

const MAX_TEXT_CHARS = 512 * 1024
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024
const MAX_TOTAL_ATTACHMENT_BYTES = 15 * 1024 * 1024
const FALLBACK_TITLE = '导入的需求'
const IMAGE_EXT_PATTERN = /\.(png|jpe?g|webp|gif|bmp|svg)$/i

/** 一次人机命令调用里 kernel 用到的部分：会话事实加命令名后的原文。 */
export interface RequirementImportInvocation extends SpecRootContext {
  readonly rawInput: string
}

/** 命令结果；形状与 `dsh-commands` 的 `CommandResult` 一致，本包不依赖那个包。 */
export type RequirementImportResult =
  | { readonly kind: 'success'; readonly text?: string }
  | { readonly kind: 'error'; readonly text: string }

/** 注册进命令面所需的最小定义；与 `CommandDefinition` 结构相容。 */
export interface RequirementImportDefinition {
  readonly name: string
  readonly description: string
  readonly input: { readonly hint: string }
  readonly handler: (invocation: RequirementImportInvocation) => RequirementImportResult
}

interface ParsedDocument {
  readonly name: string
  readonly content: string
}

interface ParsedAttachment {
  readonly safeName: string
  readonly isImage: boolean
  readonly buffer: Buffer
}

/**
 * 建 `requirement_import` 命令定义。
 * @param rootInput - 规格根解析，与工具和其它命令共用同一条会话来源。
 * @param now - 导入时刻的取值；默认取本机时钟，测试可注入。
 * @returns 可直接交给 `ctx.commands.register` 的定义。
 */
export function createRequirementImportCommand(
  rootInput: RootInput,
  now: () => string = () => new Date().toISOString(),
): RequirementImportDefinition {
  return {
    name: 'requirement_import',
    description: '直接将需求文档及参考图片/附件导入为起草态（draft）需求，后续仍需完成一轮评审后才能定稿；只有人能调用',
    input: { hint: '<json>' },
    handler: invocation => importDocument(rootInput, invocation, now),
  }
}

function importDocument(
  rootInput: RootInput,
  invocation: RequirementImportInvocation,
  now: () => string,
): RequirementImportResult {
  const raw = invocation.rawInput.trim()
  if (raw === '') {
    return { kind: 'error', text: '需要导入参数 JSON（包含非空的文档或附件）' }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error: unknown) {
    return { kind: 'error', text: `导入参数不是合法 JSON：${errorMessage(error)}` }
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { kind: 'error', text: '导入参数必须是包含文档或附件字段的 JSON 对象' }
  }

  const record = parsed as Record<string, unknown>
  let documents: ParsedDocument[]
  let attachments: ParsedAttachment[]
  try {
    documents = parseDocuments(record)
    attachments = parseAttachments(record.attachments)
  } catch (error: unknown) {
    return { kind: 'error', text: errorMessage(error) }
  }

  if (documents.length === 0 && attachments.length === 0) {
    return { kind: 'error', text: '导入文档或附件不能为空（至少需要一份非空文档或附件）' }
  }

  const rawSource = typeof record.sourceFile === 'string' ? record.sourceFile.trim() : ''
  const rawTitle = typeof record.title === 'string' ? record.title.trim() : ''
  const firstDoc = documents[0]
  const firstSource = firstDoc?.name ?? (rawSource !== '' ? rawSource : attachments[0]?.safeName)
  const title = rawTitle !== '' ? rawTitle : deriveTitle(firstDoc?.content ?? '', firstSource)

  const body = buildBody(title, documents, attachments)
  const sourceNames = [
    ...documents.map(doc => doc.name),
    ...attachments.map(att => att.safeName),
  ].filter(name => name !== '')
  const note = sourceNames.length > 0 ? `从需求文档导入：${sourceNames.join('、')}` : '从需求文档导入'

  const root = resolveRoot(rootInput, invocation)
  try {
    const draft = createRequirement(root, {
      title,
      content: body,
      opened_at: now(),
      note,
    })
    if (attachments.length > 0) {
      const attDir = join(root, 'requirements', draft.requirement.id, 'attachments')
      mkdirSync(attDir, { recursive: true })
      for (const attachment of attachments) {
        writeFileSync(join(attDir, attachment.safeName), attachment.buffer)
      }
    }
    // 导入后规格库已成型：补齐团队规范文档，后续评审与改稿提示词只引用路径。
    ensureStandardDocs(root)
    return {
      kind: 'success',
      text: `已导入草稿需求 ${draft.requirement.id}（${draft.requirement.title}），请完成一轮评审后再确认定稿。`,
    }
  } catch (error: unknown) {
    return { kind: 'error', text: `导入需求失败：${errorMessage(error)}` }
  }
}

function parseDocuments(record: Record<string, unknown>): ParsedDocument[] {
  const docs: ParsedDocument[] = []
  if (Array.isArray(record.documents)) {
    for (const item of record.documents) {
      if (typeof item !== 'object' || item === null || Array.isArray(item)) {
        throw new Error('documents 数组成员必须是对象')
      }
      const entry = item as Record<string, unknown>
      const content = entry.content
      if (typeof content !== 'string' || content.trim() === '') {
        throw new Error('导入文档内容不能为空（content 必须是非空字符串）')
      }
      const name = typeof entry.name === 'string' && entry.name.trim() !== ''
        ? basename(entry.name.trim())
        : `document-${String(docs.length + 1)}.md`
      docs.push({ name, content })
    }
  } else if (typeof record.content === 'string') {
    if (record.content.trim() === '') {
      throw new Error('导入文档内容不能为空（content 必须是非空字符串）')
    }
    const rawSource = typeof record.sourceFile === 'string' ? record.sourceFile.trim() : ''
    docs.push({
      name: rawSource === '' ? 'document.md' : basename(rawSource),
      content: record.content,
    })
  }

  const totalChars = docs.reduce((sum, doc) => sum + doc.content.length, 0)
  if (totalChars > MAX_TEXT_CHARS) {
    throw new Error(`导入文档总长度过长（超过 ${String(MAX_TEXT_CHARS)} 字符上限）`)
  }
  return docs
}

function parseAttachments(raw: unknown): ParsedAttachment[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) throw new Error('attachments 必须是数组')

  const result: ParsedAttachment[] = []
  const usedNames = new Set<string>()
  let totalBytes = 0

  for (const item of raw) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new Error('attachments 数组成员必须是对象')
    }
    const entry = item as Record<string, unknown>
    const rawName = typeof entry.name === 'string' ? entry.name.trim() : ''
    const dataBase64 = typeof entry.dataBase64 === 'string' ? entry.dataBase64.trim() : ''
    const mediaType = typeof entry.mediaType === 'string' ? entry.mediaType.trim() : ''
    if (rawName === '' || dataBase64 === '') {
      throw new Error('附件必须包含非空的 name 与 dataBase64')
    }
    const safeName = deduplicateName(sanitizeFileName(rawName), usedNames)
    const buffer = Buffer.from(dataBase64, 'base64')
    if (buffer.byteLength === 0) {
      throw new Error(`附件 ${safeName} 内容为空`)
    }
    if (buffer.byteLength > MAX_ATTACHMENT_BYTES) {
      throw new Error(`附件 ${safeName} 超过 5 MB 上限`)
    }
    totalBytes += buffer.byteLength
    if (totalBytes > MAX_TOTAL_ATTACHMENT_BYTES) {
      throw new Error('附件总大小超过 15 MB 上限')
    }
    const isImage = mediaType.startsWith('image/') || IMAGE_EXT_PATTERN.test(safeName)
    result.push({ safeName, isImage, buffer })
  }
  return result
}

function sanitizeFileName(raw: string): string {
  // eslint-disable-next-line no-control-regex
  const cleaned = basename(raw).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim()
  if (cleaned === '' || cleaned === '.' || cleaned === '..') {
    throw new Error(`非法的附件文件名：${raw}`)
  }
  return cleaned
}

function deduplicateName(name: string, used: Set<string>): string {
  if (!used.has(name)) {
    used.add(name)
    return name
  }
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  const ext = dot > 0 ? name.slice(dot) : ''
  let index = 2
  while (used.has(`${stem}-${String(index)}${ext}`)) {
    index += 1
  }
  const unique = `${stem}-${String(index)}${ext}`
  used.add(unique)
  return unique
}

function buildBody(
  title: string,
  documents: readonly ParsedDocument[],
  attachments: readonly ParsedAttachment[],
): string {
  let base: string
  if (documents.length === 1 && documents[0] !== undefined) {
    base = documents[0].content
  } else if (documents.length > 1) {
    base = documents
      .map(doc => `<!-- 来源：${doc.name} -->\n\n${doc.content.trim()}`)
      .join('\n\n---\n\n')
  } else {
    base = `# ${title}\n\n（由上传的参考资料创建，正文待评审补充）`
  }

  if (attachments.length === 0) return base
  const lines = attachments.map(att => att.isImage
    ? `- ![${att.safeName}](attachments/${att.safeName})`
    : `- [${att.safeName}](attachments/${att.safeName})`)
  return `${base.trimEnd()}\n\n## 附件与参考图\n\n${lines.join('\n')}\n`
}

function deriveTitle(content: string, sourceFile?: string): string {
  const heading = /^#{1,6}\s+(.+?)\s*$/m.exec(content)?.[1]?.trim()
  if (heading !== undefined && heading !== '') return heading
  if (sourceFile !== undefined) {
    const stripped = basename(sourceFile).replace(/\.(md|markdown|txt|png|jpe?g|webp|gif|pdf)$/i, '').trim()
    if (stripped !== '') return stripped
  }
  const firstLine = content.split(/\r?\n/).map(line => line.trim()).find(line => line !== '')
  if (firstLine !== undefined) {
    return firstLine.length > 40 ? `${firstLine.slice(0, 40)}…` : firstLine
  }
  return FALLBACK_TITLE
}

/** 把抛出物说成人话：只取消息，不带栈。 */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
