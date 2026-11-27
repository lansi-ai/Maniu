/**
 * 人机命令 `requirement_import`：直接把已有需求文档导入成 `draft` 状态需求。
 *
 * 与 `requirement_approve` 分工明确：导入只落盘起草态需求，不跳过评审与定稿门槛，
 * 后续仍需完成至少一轮评审并经人确认后才能进入 `confirmed`。
 */
import { basename } from 'node:path'

import { createRequirement } from '../kernel/requirement-store.js'
import { resolveRoot } from '../kernel/spec-root.js'
import type { RootInput, SpecRootContext } from '../kernel/spec-root.js'

const MAX_DOCUMENT_CHARS = 512 * 1024
const FALLBACK_TITLE = '导入的需求'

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
    description: '直接将需求文档导入为起草态（draft）需求，后续仍需完成一轮评审后才能定稿；只有人能调用',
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
    return { kind: 'error', text: '需要导入参数 JSON（包含非空的 content 字段）' }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error: unknown) {
    return { kind: 'error', text: `导入参数不是合法 JSON：${errorMessage(error)}` }
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { kind: 'error', text: '导入参数必须是包含 content 字段的 JSON 对象' }
  }

  const record = parsed as Record<string, unknown>
  const content = record.content
  if (typeof content !== 'string' || content.trim() === '') {
    return { kind: 'error', text: '导入文档内容不能为空（content 必须是非空字符串）' }
  }
  if (content.length > MAX_DOCUMENT_CHARS) {
    return { kind: 'error', text: `导入文档过长（超过 ${String(MAX_DOCUMENT_CHARS)} 字符上限）` }
  }

  const rawSource = typeof record.sourceFile === 'string' ? record.sourceFile.trim() : ''
  const sourceFile = rawSource === '' ? undefined : rawSource
  const rawTitle = typeof record.title === 'string' ? record.title.trim() : ''
  const title = rawTitle !== '' ? rawTitle : deriveTitle(content, sourceFile)

  const root = resolveRoot(rootInput, invocation)
  try {
    const draft = createRequirement(root, {
      title,
      content,
      opened_at: now(),
      note: sourceFile === undefined ? '从需求文档导入' : `从需求文档导入：${sourceFile}`,
    })
    return {
      kind: 'success',
      text: `已导入草稿需求 ${draft.requirement.id}（${draft.requirement.title}），请完成一轮评审后再确认定稿。`,
    }
  } catch (error: unknown) {
    return { kind: 'error', text: `导入需求失败：${errorMessage(error)}` }
  }
}

function deriveTitle(content: string, sourceFile?: string): string {
  const heading = /^#{1,6}\s+(.+?)\s*$/m.exec(content)?.[1]?.trim()
  if (heading !== undefined && heading !== '') return heading
  if (sourceFile !== undefined) {
    const stripped = basename(sourceFile).replace(/\.(md|markdown|txt)$/i, '').trim()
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
