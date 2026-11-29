/** 聊天正文：用户发言与附件、按回合收敛的过程组、助手 Markdown 与流式草稿。 */

import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { JSX, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  Check, CheckSquare, ClipboardCheck, Copy, FilePenLine, FileText, FolderOpen, GitBranch, Layers,
  ListTree, MessageCircleQuestion, Search, Sparkles, Terminal, Wrench, X, type LucideIcon,
} from 'lucide-react'
import type { MessageKey, Translate } from '../locale.ts'
import { renderMarkdown } from '../markdown/markdown.tsx'
import type {
  ChatAttachment, ChatImageAttachment, ChatRow, ChatState, ProcessItem, ToolOutcome,
} from '../store.ts'
import { attachmentImageUrl } from '../chat/attachments.ts'
import { copyText } from '../chat/clipboard.ts'
import { formatBytes } from '../chat/composer.ts'

/** 距底部多近算「在跟读」；超过就暂停自动滚动。 */
const FOLLOW_THRESHOLD = 48

/** 正文属性。 */
export interface ChatTranscriptProps {
  readonly t: Translate
  readonly sessionId: string | null
  readonly chat: ChatState
  /** 立项会话的首条用户指令默认收起为可展开的折叠条；指令仍照常发送并留在会话日志里。 */
  readonly seedHidden?: boolean
  /** 待处理卡；排在消息之后，随对话一起滚动。 */
  readonly pending?: ReactNode
  /** 待处理卡数量；增加时滚到底，让新卡片进入视野。 */
  readonly pendingCount?: number
}

/** 工具调用的语义名称与图标；未命中时显示工具名并用扳手。 */
interface ToolMeta {
  readonly label: string
  readonly Icon: LucideIcon
}

const TOOL_META: Readonly<Record<string, { readonly key: MessageKey; readonly Icon: LucideIcon }>> = {
  file_list: { key: 'chat.tool.fileList', Icon: FolderOpen },
  file_read: { key: 'chat.tool.read', Icon: FileText },
  file_outline: { key: 'chat.tool.fileOutline', Icon: ListTree },
  file_search: { key: 'chat.tool.fileSearch', Icon: Search },
  file_edit: { key: 'chat.tool.edit', Icon: FilePenLine },
  file_write: { key: 'chat.tool.write', Icon: FilePenLine },
  cmd_run: { key: 'chat.tool.terminal', Icon: Terminal },
  ops_shell: { key: 'chat.tool.terminal', Icon: Terminal },
  prototype_blueprint: { key: 'chat.tool.prototypeBlueprint', Icon: Layers },
  prototype_stage: { key: 'chat.tool.prototypeStage', Icon: Layers },
  prototype_stage_chunk: { key: 'chat.tool.prototypeStageChunk', Icon: Layers },
  prototype_draft: { key: 'chat.tool.prototypeDraft', Icon: Layers },
  prototype_patch: { key: 'chat.tool.prototypePatch', Icon: Layers },
  requirement_review_draft: { key: 'chat.tool.requirementReview', Icon: ClipboardCheck },
  requirement_draft: { key: 'chat.tool.requirementDraft', Icon: ClipboardCheck },
  requirement_revise: { key: 'chat.tool.requirementRevise', Icon: ClipboardCheck },
  requirement_amend: { key: 'chat.tool.requirementAmend', Icon: ClipboardCheck },
  spec_query: { key: 'chat.tool.specQuery', Icon: ClipboardCheck },
  spec_draft: { key: 'chat.tool.specDraft', Icon: ClipboardCheck },
  task_read: { key: 'chat.tool.taskRead', Icon: CheckSquare },
  task_draft: { key: 'chat.tool.taskDraft', Icon: CheckSquare },
  ask_user_question: { key: 'chat.tool.ask', Icon: MessageCircleQuestion },
  git_status: { key: 'chat.tool.gitStatus', Icon: GitBranch },
  git_diff: { key: 'chat.tool.gitDiff', Icon: GitBranch },
}

/**
 * 只读文件工具：行内路径可点击打开现有文件预览弹窗。
 * 写入类工具不在此列，避免把「将要写的位置」当成可预览文件。
 */
const READ_ONLY_FILE_TOOLS: ReadonlySet<string> = new Set(['file_read', 'file_outline', 'file_search'])

/**
 * 工具名到语义名称与图标的映射；未命中时保留清晰工具名。
 * @param name - 工具名。
 * @param t - 取词函数。
 * @returns 展示名与图标。
 */
export function toolMeta(name: string, t: Translate): ToolMeta {
  const known = TOOL_META[name]
  if (known !== undefined) return { label: t(known.key), Icon: known.Icon }
  if (name.startsWith('file_search') || name === 'grep' || name === 'glob') {
    return { label: t('chat.tool.search'), Icon: FileText }
  }
  if (name === 'web_search' || name === 'web_fetch') return { label: t('chat.tool.web'), Icon: Wrench }
  return { label: name, Icon: Wrench }
}

/**
 * 思考耗时：不足一分钟写一位小数秒，超过写分钟加两位秒。
 * @param milliseconds - 思考持续毫秒。
 * @returns 形如 `2.4s` / `1m 05s` 的文本。
 */
export function formatThoughtDuration(milliseconds: number): string {
  const seconds = Math.max(0, milliseconds) / 1000
  if (seconds < 60) return `${seconds.toFixed(1)}s`
  const whole = Math.floor(seconds)
  return `${String(Math.floor(whole / 60))}m ${String(whole % 60).padStart(2, '0')}s`
}

/**
 * 工具输出解包：最多解两层 JSON 字符串，消除 `\"` 二次转义。
 * @param output - 工具结果原文。
 * @returns 解包后的值；空输出返回 undefined。
 */
export function parseToolPayload(output: string | undefined): unknown {
  if (output === undefined) return undefined
  let value: unknown = output.trim()
  for (let depth = 0; depth < 2; depth += 1) {
    if (typeof value !== 'string' || value === '') break
    if (!/^[[{"]/u.test(value)) break
    try {
      value = JSON.parse(value)
    } catch {
      break
    }
  }
  return value
}

/**
 * 是否是可在文件阅读器里打开的仓库相对路径。
 * @param text - 候选文本。
 * @returns 像文件路径时为 true。
 */
export function isWorkspacePath(text: string): boolean {
  if (text === '' || text.includes('\n')) return false
  if (text.startsWith('.spec/') || text.startsWith('src/')) return true
  return /^[\w@./-]+\.(?:md|txt|json|ya?ml|ts|tsx|js|jsx|py|go|rs|css|html)$/u.test(text)
}

function unwrapPayload(value: unknown): unknown {
  if (!isRecord(value)) return value
  for (const key of ['value', 'result', 'data']) {
    const inner = value[key]
    if (isRecord(inner) || Array.isArray(inner)) return inner
  }
  return value
}

const TOOL_FIELD_LABELS: Readonly<Record<string, MessageKey>> = {
  path: 'chat.toolFieldPath',
  file: 'chat.toolFieldPath',
  name: 'chat.toolFieldName',
  requirementId: 'chat.toolFieldRequirement',
  round: 'chat.toolFieldRound',
  count: 'chat.toolFieldCount',
  portal: 'chat.toolFieldPortal',
  chunkId: 'chat.toolFieldChunk',
  covered: 'chat.toolFieldCovered',
  missing: 'chat.toolFieldMissing',
}

function fieldLabel(key: string, t: Translate): string {
  const known = TOOL_FIELD_LABELS[key]
  return known === undefined ? key : t(known)
}

/** 工具详情里的一行键值。 */
interface ToolDetailRow {
  readonly label: string
  readonly value: string
  readonly path?: string
}

function detailRowsOf(value: unknown, t: Translate): readonly ToolDetailRow[] {
  const source = unwrapPayload(value)
  if (!isRecord(source)) return []
  const rows: ToolDetailRow[] = []
  for (const [key, raw] of Object.entries(source)) {
    if (key === 'ok' || key === 'tool' || rows.length >= 10) continue
    if (Array.isArray(raw)) {
      rows.push({ label: fieldLabel(key, t), value: t('chat.toolFieldItemCount', { count: raw.length }) })
      continue
    }
    if (isRecord(raw)) continue
    if (typeof raw === 'string') {
      const text = raw.trim()
      if (text === '') continue
      const short = text.length > 200 ? `${text.slice(0, 200)}…` : text
      rows.push({ label: fieldLabel(key, t), value: short, ...(isWorkspacePath(short) ? { path: short } : {}) })
      continue
    }
    if (typeof raw === 'number' || typeof raw === 'boolean') {
      rows.push({ label: fieldLabel(key, t), value: String(raw) })
    }
  }
  return rows.slice(0, 10)
}

function listLinesOf(value: unknown): readonly string[] {
  const source = unwrapPayload(value)
  const entries = Array.isArray(source)
    ? source
    : isRecord(source) && Array.isArray(source.entries)
      ? source.entries
      : isRecord(source) && Array.isArray(source.paths) ? source.paths : undefined
  if (entries === undefined) return []
  const lines: string[] = []
  for (const entry of entries.slice(0, 500)) {
    if (typeof entry === 'string' && entry !== '') {
      lines.push(entry)
      continue
    }
    if (!isRecord(entry) || typeof entry.name !== 'string') continue
    lines.push(entry.type === 'directory' ? `${entry.name}/` : entry.name)
  }
  return lines
}

function plainTextOf(payload: unknown, outcome: ToolOutcome | undefined): string {
  if (typeof payload === 'string') return payload
  if (payload === undefined) return outcome?.summary ?? ''
  if (isRecord(payload) && Object.keys(payload).every(key => key === 'ok' || key === 'tool')) return ''
  try {
    return JSON.stringify(payload, null, 2)
  } catch {
    return outcome?.summary ?? ''
  }
}

function argsPreview(args: string): string {
  const text = args.replace(/\s+/gu, ' ').trim()
  if (text === '' || text === '{}') return ''
  return text.length > 90 ? `${text.slice(0, 90)}…` : text
}

/**
 * 一张已提交图片的预览；字节走宿主的会话附件回执。
 * @param props - 会话、引用与失败文案。
 * @returns 图片或一条就地失败说明。
 */
function MessageImage({ sessionId, image, t }: {
  readonly sessionId: string
  readonly image: ChatImageAttachment
  readonly t: Translate
}): JSX.Element {
  const [url, setUrl] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    setUrl(null)
    setError(null)
    void attachmentImageUrl(sessionId, image)
      .then((next) => { if (live) setUrl(next) })
      .catch((cause: unknown) => {
        if (live) setError(cause instanceof Error ? cause.message : String(cause))
      })
    return () => { live = false }
  }, [sessionId, image])
  if (error !== null) {
    return <span className="attach-chip" data-testid="message-image-error">{t('chat.attachFailed', { detail: error })}</span>
  }
  return (
    <a className="attach-image" href={url ?? undefined} target="_blank" rel="noreferrer">
      {url === null
        ? <span className="attach-chip">{t('chat.imageLoading')}</span>
        : (
          <img
            src={url}
            alt={image.name ?? t('chat.imageAlt')}
            data-testid="message-image"
            data-attachment-id={image.attachmentId}
            width={Math.min(image.width, 260)}
            height={Math.round((Math.min(image.width, 260) / image.width) * image.height)}
          />
        )}
    </a>
  )
}

/**
 * 用户消息里的附件行；图片给缩略图，文件给名字与大小。
 * @param props - 会话、附件与词典。
 * @returns 附件列表；没有附件时为 null。
 */
function MessageAttachments({ sessionId, attachments, t }: {
  readonly sessionId: string
  readonly attachments: readonly ChatAttachment[]
  readonly t: Translate
}): JSX.Element | null {
  if (attachments.length === 0) return null
  return (
    <div className="attach-row" data-testid="message-attachments">
      {attachments.map((attachment, index) => attachment.kind === 'image'
        ? <MessageImage key={`image-${String(index)}`} sessionId={sessionId} image={attachment.image} t={t} />
        : (
          <span key={`file-${String(index)}`} className="attach-chip" data-testid="message-file">
            {t('chat.fileAttachment', { name: attachment.file.name, size: formatBytes(attachment.file.bytes) })}
          </span>
        ))}
    </div>
  )
}

function toolStatus(outcome: ToolOutcome | undefined): { readonly mark: string; readonly failed: boolean } {
  if (outcome === undefined) return { mark: '·', failed: false }
  return outcome.ok ? { mark: '✓', failed: false } : { mark: '!', failed: true }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 单行工具调用要显示的关键对象：优先参数里的路径、查询或命令，否则退回原文摘要。
 * @param args - 工具原始参数 JSON 文本。
 * @returns 一行摘要。
 */
function toolTarget(args: string): string {
  const text = args.trim()
  if (text === '') return ''
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return argsPreview(text)
  }
  if (isRecord(parsed)) {
    for (const key of ['path', 'file', 'pattern', 'query', 'command', 'taskId', 'id']) {
      const value = parsed[key]
      if (typeof value === 'string' && value.trim() !== '') return value.trim()
    }
    // 结构化参数没有可展示的关键对象时留空，避免把整段 JSON 塞进行内。
    return ''
  }
  return argsPreview(text)
}

/**
 * 一段思考：独立折叠行 + Markdown 正文 + 可选耗时。
 * 正文用 hidden 收起，条目始终留在 DOM 里，便于定位与测试。
 * @param props - 思考条目与词典。
 * @returns 思考时间线条目。
 */
function ReasoningItem({ item, t }: {
  readonly item: ProcessItem & { readonly kind: 'reasoning' }
  readonly t: Translate
}): JSX.Element {
  const [open, setOpen] = useState(false)
  const duration = item.startedAt !== undefined && item.endedAt !== undefined
    ? formatThoughtDuration(item.endedAt - item.startedAt)
    : undefined
  return (
    <li className="process-reasoning" data-testid="process-reasoning" data-open={open ? 'true' : 'false'}>
      <button
        type="button"
        className="process-step process-thought-head"
        data-testid="process-thought-head"
        aria-expanded={open}
        onClick={() => { setOpen(value => !value) }}
      >
        <svg className="process-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} aria-hidden="true">
          <path d="m9 18 6-6-6-6" />
        </svg>
        <Sparkles className="process-icon" size={14} aria-hidden="true" />
        <span className="process-label">{t('chat.processThought')}</span>
        {duration === undefined ? null : <span className="process-duration" data-testid="process-duration">· {duration}</span>}
      </button>
      <div className="process-thought-body markdown-body" hidden={!open}>{renderMarkdown(item.text)}</div>
    </li>
  )
}

/**
 * 一轮里的单条工具调用：默认一行「图标 动作 关键对象」，点击才展开轻量详情。
 * `file_read` 只给可点击路径，不在对话流里铺开文件正文。
 * @param props - 工具条目、结果、打开文件回调与词典。
 * @returns 时间线单行。
 */
function ToolItem({ item, outcome, t, onOpenFile }: {
  readonly item: ProcessItem & { readonly kind: 'tool' }
  readonly outcome: ToolOutcome | undefined
  readonly t: Translate
  readonly onOpenFile: (path: string) => void
}): JSX.Element {
  const [open, setOpen] = useState(false)
  const [showAll, setShowAll] = useState(false)
  const meta = toolMeta(item.name, t)
  const target = toolTarget(item.args)
  const status = toolStatus(outcome)
  const isFileRead = item.name === 'file_read'
  const isFileList = item.name === 'file_list'
  const payload = parseToolPayload(outcome?.output)
  const rows = isFileRead ? [] : detailRowsOf(payload, t)
  const fileLines = isFileList ? listLinesOf(payload) : []
  const text = !isFileRead && rows.length === 0 && fileLines.length === 0
    ? plainTextOf(payload, outcome)
    : ''
  const textLines = text === '' ? [] : text.split('\n')
  const clipped = textLines.length > 12 && !showAll ? textLines.slice(0, 12).join('\n') : text
  const hasDetail = !isFileRead && (fileLines.length > 0 || rows.length > 0 || text !== '')
  const targetIsPath = READ_ONLY_FILE_TOOLS.has(item.name) && isWorkspacePath(target)
  return (
    <li className="process-tool" data-testid="process-tool" data-tool={item.name} data-call-id={item.callId}>
      <div className="process-step-row">
        <button
          type="button"
          className="process-step"
          data-testid="process-step"
          aria-expanded={hasDetail ? open : undefined}
          onClick={() => { if (hasDetail) setOpen(value => !value) }}
        >
          <meta.Icon className="process-icon" size={14} aria-hidden="true" />
          <span className="process-label">{meta.label}</span>
          {outcome === undefined
            ? null
            : (
              <span
                className="process-dot"
                data-testid="process-status"
                data-failed={status.failed ? 'true' : undefined}
                data-state={outcome.ok ? 'done' : 'failed'}
                aria-hidden="true"
              />
            )}
        </button>
        {target === '' ? null : targetIsPath
          ? (
            <button
              type="button"
              className="process-link"
              data-testid="process-path-link"
              title={target}
              aria-label={t('chat.toolOpenFile', { path: target })}
              onClick={() => { onOpenFile(target) }}
            >
              {target}
            </button>
          )
          : <code className="process-path">{target}</code>}
      </div>
      {open && hasDetail
        ? (
          <div className="process-detail" data-testid="process-detail">
            {fileLines.length > 0
              ? (
                <ul className="process-file-list" data-testid="process-file-list">
                  {fileLines.map(line => <li key={line}>{line}</li>)}
                </ul>
              )
              : rows.length > 0
                ? (
                  <dl className="process-fields" data-testid="process-fields">
                    {rows.map(row => (
                      <div className="process-field" key={`${row.label}-${row.value}`}>
                        <dt>{row.label}</dt>
                        <dd>
                          {row.path === undefined
                            ? row.value
                            : (
                              <button
                                type="button"
                                className="process-link"
                                data-testid="process-field-link"
                                title={row.path}
                                aria-label={t('chat.toolOpenFile', { path: row.path })}
                                onClick={() => { onOpenFile(row.path ?? '') }}
                              >
                                {row.value}
                              </button>
                            )}
                        </dd>
                      </div>
                    ))}
                  </dl>
                )
                : (
                  <>
                    <pre className="process-text" data-testid="process-text">{clipped}</pre>
                    {textLines.length > 12
                      ? (
                        <button
                          type="button"
                          className="process-more"
                          data-testid="process-more"
                          onClick={() => { setShowAll(value => !value) }}
                        >
                          {showAll ? t('chat.toolCollapse') : t('chat.toolExpandAll')}
                        </button>
                      )
                      : null}
                  </>
                )}
          </div>
        )
        : null}
    </li>
  )
}

/**
 * 一个回合的过程组：思考与工具调用收进一枚可展开的组头，默认折叠。
 * 列表用 hidden 收起，条目仍留在 DOM 里，现有 testid 与展开后的一致。
 * @param props - 过程条目、工具结果与词典。
 * @returns 过程组。
 */
const ProcessGroup = memo(function ProcessGroup({ row, tools, t, onOpenFile }: {
  readonly row: ChatRow & { readonly kind: 'process' }
  readonly tools: Readonly<Record<string, ToolOutcome>>
  readonly t: Translate
  readonly onOpenFile: (path: string) => void
}): JSX.Element {
  const [open, setOpen] = useState(false)
  const toolCount = row.items.reduce((count, item) => count + (item.kind === 'tool' ? 1 : 0), 0)
  const thoughtCount = row.items.reduce((count, item) => count + (item.kind === 'reasoning' ? 1 : 0), 0)
  const title = toolCount > 0
    ? t('chat.processSteps', { count: toolCount })
    : t('chat.processThinking', { count: thoughtCount })
  return (
    <section className="process-group" data-testid="process-group" data-open={open ? 'true' : 'false'}>
      <button type="button" className="process-head" data-testid="process-head" aria-expanded={open} onClick={() => { setOpen(value => !value) }}>
        <svg className="process-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} aria-hidden="true">
          <path d="m9 18 6-6-6-6" />
        </svg>
        <span className="process-title">{title}</span>
        {toolCount > 0 && thoughtCount > 0
          ? <span className="process-sub">· {t('chat.processThinking', { count: thoughtCount })}</span>
          : null}
      </button>
      <ol className="process-list" hidden={!open}>
        {row.items.map((item, index) => {
          if (item.kind === 'reasoning') {
            return <ReasoningItem key={`reasoning-${String(index)}`} item={item} t={t} />
          }
          if (item.kind === 'note') {
            return (
              <li key={`note-${String(index)}`} className="process-note" data-testid="process-note">
                {item.text}
              </li>
            )
          }
          return (
            <ToolItem
              key={`tool-${String(index)}`}
              item={item}
              outcome={tools[item.callId]}
              t={t}
              onOpenFile={onOpenFile}
            />
          )
        })}
      </ol>
    </section>
  )
}, (previous, next) => previous.row === next.row && previous.t === next.t
  && previous.onOpenFile === next.onOpenFile
  && next.row.items.every(item => item.kind !== 'tool'
    || previous.tools[item.callId] === next.tools[item.callId]))

/** 复制按钮的图标：空闲是两张纸，复制成功是勾。 */
function CopyIcon({ copied }: { readonly copied: boolean }): JSX.Element {
  return (
    <svg className="copy-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {copied
        ? <path d="M3.5 8.5l3 3 6-6.5" />
        : (
          <>
            <rect x="5.5" y="5.5" width="8" height="8" rx="1.8" />
            <path d="M10.5 3.5h-7a1 1 0 0 0-1 1v7" />
          </>
        )}
    </svg>
  )
}

/**
 * 一条消息旁的复制按钮：图标化，悬停或键盘聚焦时露出；
 * 复制成功换成勾并短暂标注，失败只在 title 里说明。
 * @param props - 原文、testid 与词典。
 * @returns 复制按钮。
 */
function CopyButton({ text, testId, t }: {
  readonly text: string
  readonly testId: string
  readonly t: Translate
}): JSX.Element {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const timer = useRef<number | null>(null)
  useEffect(() => () => {
    if (timer.current !== null) window.clearTimeout(timer.current)
  }, [])
  const label = state === 'copied' ? t('chat.copied')
    : state === 'failed' ? t('chat.copyFailed')
      : t('chat.copyMessage')
  return (
    <button
      type="button"
      className="copy-button"
      data-testid={testId}
      data-copied={state === 'copied' ? 'true' : undefined}
      data-failed={state === 'failed' ? 'true' : undefined}
      title={label}
      aria-label={label}
      onClick={() => {
        void copyText(text).then((ok) => {
          setState(ok ? 'copied' : 'failed')
          if (timer.current !== null) window.clearTimeout(timer.current)
          timer.current = window.setTimeout(() => { setState('idle') }, 1400)
        })
      }}
    >
      <CopyIcon copied={state === 'copied'} />
      <span className="copy-flash" data-testid={`${testId}-flash`}>{state === 'copied' ? t('chat.copied') : ''}</span>
    </button>
  )
}

/**
 * 一条已提交的用户发言；流式增量不会改动它，靠 memo 跳过重渲。
 * 立项会话的首条指令默认收起成一条可展开的折叠条，正文仍留在会话日志里。
 * @param props - 会话、行、词典与是否为立项首条指令。
 * @returns 用户消息；立项首条指令为默认收起的折叠条。
 */
const UserRow = memo(function UserRow({ sessionId, row, t, seed }: {
  readonly sessionId: string | null
  readonly row: ChatRow & { readonly kind: 'user' }
  readonly t: Translate
  readonly seed?: boolean
}): JSX.Element | null {
  const [open, setOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const copyTimer = useRef<number | null>(null)
  useEffect(() => () => {
    if (copyTimer.current !== null) window.clearTimeout(copyTimer.current)
  }, [])
  if (seed === true) {
    const copySeed = (): void => {
      void copyText(row.text).then((ok) => {
        if (!ok) return
        setCopied(true)
        if (copyTimer.current !== null) window.clearTimeout(copyTimer.current)
        copyTimer.current = window.setTimeout(() => { setCopied(false) }, 1400)
      })
    }
    return (
      <div className="message-line message-seed" data-kind="user" data-row-id={row.id}>
        <div className="message-seed-row">
          <button
            type="button"
            className="message-seed-toggle"
            data-testid="message-seed-toggle"
            data-open={open ? 'true' : 'false'}
            aria-expanded={open}
            onClick={() => { setOpen(current => !current) }}
          >
            <svg className="message-seed-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} aria-hidden="true">
              <path d="m9 18 6-6-6-6" />
            </svg>
            <span>{t('chat.seedInstruction')}</span>
          </button>
          <button
            type="button"
            className="message-seed-copy"
            data-testid="copy-seed"
            data-copied={copied ? 'true' : undefined}
            aria-label={copied ? t('chat.copied') : t('chat.copyMessage')}
            title={copied ? t('chat.copied') : t('chat.copyMessage')}
            onClick={copySeed}
          >
            {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
          </button>
        </div>
        {open
          ? (
            <article className="message user" data-testid="message-user">
              {row.text === '' ? null : <div className="markdown-body message-text">{renderMarkdown(row.text)}</div>}
              {sessionId === null ? null : (
                <MessageAttachments sessionId={sessionId} attachments={row.attachments} t={t} />
              )}
              {row.text.trim() === '' ? null : <CopyButton text={row.text} testId="copy-user" t={t} />}
            </article>
          )
          : null}
      </div>
    )
  }
  return (
    <div className="message-line" data-kind="user" data-row-id={row.id}>
      <article className="message user" data-testid="message-user">
        {row.text === '' ? null : <p className="message-text">{row.text}</p>}
        {sessionId === null ? null : (
          <MessageAttachments sessionId={sessionId} attachments={row.attachments} t={t} />
        )}
      </article>
      {row.text.trim() === '' ? null : <CopyButton text={row.text} testId="copy-user" t={t} />}
    </div>
  )
})

/**
 * 一条已提交的助手正文；Markdown 渲染只随行内容变化。
 * @param props - 行与词典。
 * @returns 助手消息。
 */
const AssistantRow = memo(function AssistantRow({ row, t }: {
  readonly row: ChatRow & { readonly kind: 'assistant' }
  readonly t: Translate
}): JSX.Element {
  return (
    <div className="message-line" data-kind="assistant" data-row-id={row.id}>
      <article className="message assistant" data-testid="message-assistant">
        <div className="markdown-body">{renderMarkdown(row.text)}</div>
      </article>
      <div className="message-actions">
        <CopyButton text={row.text} testId="copy-assistant" t={t} />
      </div>
    </div>
  )
})

/**
 * 思考态：一行提示、动态耗时、三个点，以及跟着流式增量长出来的思考原文。
 * 原文在小窗里滚动，正文一开始出现就由调用方整个移除。
 * @param props - 实时思考文本、开始时间与词典。
 * @returns 思考面板。
 */
function ThinkingRow({ reasoning, startedAt, t }: {
  readonly reasoning: string
  readonly startedAt: number | null
  readonly t: Translate
}): JSX.Element {
  const box = useRef<HTMLDivElement>(null)
  const [now, setNow] = useState(() => Date.now())
  useLayoutEffect(() => {
    if (box.current !== null) box.current.scrollTop = box.current.scrollHeight
  }, [reasoning])
  useEffect(() => {
    if (startedAt === null) return undefined
    const timer = window.setInterval(() => { setNow(Date.now()) }, 200)
    return () => { window.clearInterval(timer) }
  }, [startedAt])
  const duration = startedAt === null ? undefined : formatThoughtDuration(now - startedAt)
  return (
    <div className="message assistant thinking" data-testid="chat-thinking" role="status">
      <div className="thinking-head">
        <Sparkles className="process-icon" size={14} aria-hidden="true" />
        <span>{t('chat.thinking')}</span>
        {duration === undefined ? null : <span className="thinking-duration" data-testid="chat-thinking-duration">· {duration}</span>}
        <span className="thinking-dots" aria-hidden="true"><i /><i /><i /></span>
      </div>
      {reasoning.trim() === '' ? null : (
        <div className="thinking-process markdown-body" data-testid="chat-thinking-reasoning" ref={box}>
          {renderMarkdown(reasoning)}
        </div>
      )}
    </div>
  )
}

/**
 * 聊天正文。
 * @param props - 会话标识、折叠状态、立项收起、待处理卡与词典。
 * @returns 已提交行、思考态指示、流式草稿、待处理卡与流错误。
 */
export function ChatTranscript({
  t, sessionId, chat, seedHidden, pending, pendingCount = 0,
}: ChatTranscriptProps): JSX.Element {
  const list = useRef<HTMLDivElement>(null)
  const scrollTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [scrolling, setScrolling] = useState(false)
  // 只有用户停在底部附近时才跟着长高；主动上滚后暂停，回到底部自动恢复。
  const follow = useRef(true)
  // 待处理卡出现前可能已经停在别处；卡片一多出来就必须滚到它。
  const seenPending = useRef(0)
  useEffect(() => { follow.current = true }, [sessionId])
  useEffect(() => () => {
    if (scrollTimer.current !== null) window.clearTimeout(scrollTimer.current)
  }, [])
  useLayoutEffect(() => {
    const node = list.current
    if (node === null) return
    if (pendingCount > seenPending.current) follow.current = true
    seenPending.current = pendingCount
    if (follow.current) node.scrollTop = node.scrollHeight
  }, [
    chat.rows, chat.liveText, chat.liveReasoning, chat.attempt, chat.retry, chat.failure, chat.streamError,
    pendingCount,
  ])
  // 思考态只在正文还没开始时出现；流式草稿一旦有字就让位。
  const thinking = chat.attempt !== null && chat.liveText === ''
  const seedId = seedHidden === true ? chat.rows.find(row => row.kind === 'user')?.id : undefined

  // 工具详情里的路径点击后按仓库相对路径读取，.md 按 Markdown 渲染，其余按等宽展示。
  const [viewer, setViewer] = useState<{
    readonly path: string
    readonly loading: boolean
    readonly text: string | null
    readonly error: string | null
  } | null>(null)
  const closeViewer = useCallback((): void => { setViewer(null) }, [])
  const openFile = useCallback((path: string): void => {
    if (sessionId === null || path === '') return
    setViewer({ path, loading: true, text: null, error: null })
    void window.lcoder.call('workspaceFiles', 'read', {
      workspaceFileScopeId: sessionId,
      path,
      range: { offset: 1, limit: 4000 },
    }).then((answer) => {
      setViewer((current) => {
        if (current === null || current.path !== path) return current
        if (!answer.ok) {
          return { ...current, loading: false, error: `${answer.error.code}: ${answer.error.message}` }
        }
        const text = isRecord(answer.value) && typeof answer.value.text === 'string' ? answer.value.text : ''
        return { ...current, loading: false, text }
      })
    }).catch((cause: unknown) => {
      setViewer(current => current === null || current.path !== path
        ? current
        : { ...current, loading: false, error: cause instanceof Error ? cause.message : String(cause) })
    })
  }, [sessionId])
  useEffect(() => {
    if (viewer === null) return undefined
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') closeViewer()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => { window.removeEventListener('keydown', onKeyDown) }
  }, [closeViewer, viewer])

  const userAnchors = chat.rows
    .filter((row): row is ChatRow & { readonly kind: 'user' } => row.kind === 'user' && row.id !== seedId)
    .map((row) => {
      const clean = row.text.replace(/\s+/gu, ' ').trim()
      return { id: row.id, preview: clean.length > 26 ? `${clean.slice(0, 26)}…` : clean }
    })
  const fallbackAnchors = userAnchors.length > 0
    ? userAnchors
    : chat.rows
      .filter((row): row is ChatRow & { readonly kind: 'assistant' } => row.kind === 'assistant')
      .map((row) => {
        const clean = row.text.replace(/\s+/gu, ' ').trim()
        return { id: row.id, preview: clean.length > 26 ? `${clean.slice(0, 26)}…` : clean }
      })
  const [activeAnchorId, setActiveAnchorId] = useState<string | null>(null)
  const effectiveAnchor = activeAnchorId ?? fallbackAnchors[fallbackAnchors.length - 1]?.id ?? null

  const jumpToRow = (rowId: string): void => {
    setActiveAnchorId(rowId)
    const el = list.current?.querySelector(`[data-row-id="${rowId}"]`)
    if (el instanceof HTMLElement && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }
  }

  return (
    <div className="chat-transcript-wrap">
      {fallbackAnchors.length >= 2 && (
        <nav className="chat-jump-rail" data-testid="chat-jump-rail" aria-label={t('chat.outlineLabel')}>
          {fallbackAnchors.map((anchor, index) => {
            const active = anchor.id === effectiveAnchor
            return (
              <button
                key={anchor.id}
                type="button"
                data-testid={`chat-jump-item-${anchor.id}`}
                className={active ? 'chat-jump-item active' : 'chat-jump-item'}
                aria-label={anchor.preview || String(index + 1)}
                onClick={() => { jumpToRow(anchor.id) }}
              >
                <span className="chat-jump-tick" />
                {anchor.preview !== '' && <span className="chat-jump-label">{anchor.preview}</span>}
              </button>
            )
          })}
        </nav>
      )}
      <div
        className={scrolling ? 'messages is-scrolling' : 'messages'}
        data-testid="messages"
        ref={list}
        onScroll={() => {
          const node = list.current
          if (node === null) return
          follow.current = node.scrollHeight - node.scrollTop - node.clientHeight <= FOLLOW_THRESHOLD
          setScrolling(true)
          if (scrollTimer.current !== null) window.clearTimeout(scrollTimer.current)
          scrollTimer.current = window.setTimeout(() => { setScrolling(false) }, 900)
        }}
      >
        <div className="messages-inner">
          {chat.rows.map((row) => {
            if (row.kind === 'process') {
              return (
                <ProcessGroup
                  key={row.id}
                  row={row}
                  tools={chat.toolResults}
                  t={t}
                  onOpenFile={openFile}
                />
              )
            }
            if (row.kind === 'user') {
              return <UserRow key={row.id} sessionId={sessionId} row={row} t={t} seed={row.id === seedId} />
            }
            return <AssistantRow key={row.id} row={row} t={t} />
          })}
          {thinking && <ThinkingRow reasoning={chat.liveReasoning} startedAt={chat.reasoningStartedAt} t={t} />}
          {chat.liveText !== '' && (
            <article className="message assistant live" data-testid="message-assistant" data-live="true">
              {chat.liveText}
            </article>
          )}
          {chat.retry !== null && (
            <p className="notice model-retry" data-testid="chat-retry" role="status">
              {t('chat.modelRetrying', {
                attempt: chat.retry.attempt,
                max: chat.retry.max ?? '∞',
              })}
            </p>
          )}
          {chat.failure !== null && (
            <p
              className="notice model-failure"
              data-testid="chat-failure"
              data-request-id={chat.failure.requestId ?? undefined}
            >
              <span>{t('chat.modelFailed', {
                detail: chat.failure.message === '' ? t('chat.modelFailedGeneric') : chat.failure.message,
              })}</span>
              {chat.failure.requestId === null ? null : (
                <span className="failure-request">{t('chat.modelFailedRequest', { id: chat.failure.requestId })}</span>
              )}
            </p>
          )}
          {chat.streamError !== null && <p className="notice" data-testid="stream-error">{chat.streamError}</p>}
          {pending}
        </div>
      </div>
      {viewer === null ? null : createPortal(
        <div
          className="chat-file-backdrop"
          data-testid="chat-file-viewer"
          onClick={(event) => { if (event.target === event.currentTarget) closeViewer() }}
        >
          <section className="chat-file-panel" role="dialog" aria-modal="true" aria-label={t('chat.fileViewerTitle')}>
            <header className="chat-file-head">
              <span className="chat-file-path" title={viewer.path}>{viewer.path}</span>
              <button
                type="button"
                className="chat-file-close"
                data-testid="chat-file-viewer-close"
                aria-label={t('chat.fileViewerClose')}
                title={t('chat.fileViewerClose')}
                onClick={closeViewer}
              >
                <X size={16} aria-hidden="true" />
              </button>
            </header>
            <div className="chat-file-body">
              {viewer.loading
                ? <p className="chat-file-note">{t('chat.fileViewerLoading')}</p>
                : viewer.error !== null
                  ? <p className="chat-file-note" data-testid="chat-file-error">{t('chat.fileViewerFailed', { detail: viewer.error })}</p>
                  : viewer.text === null || viewer.text.trim() === ''
                    ? <p className="chat-file-note">{t('chat.fileViewerEmpty')}</p>
                    : viewer.path.endsWith('.md')
                      ? <div className="markdown-body" data-testid="chat-file-markdown">{renderMarkdown(viewer.text)}</div>
                      : <pre className="chat-file-code" data-testid="chat-file-code">{viewer.text}</pre>}
            </div>
          </section>
        </div>,
        document.body,
      )}
    </div>
  )
}
