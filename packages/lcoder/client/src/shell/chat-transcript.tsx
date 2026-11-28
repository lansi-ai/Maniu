/** 聊天正文：用户发言与附件、按回合收敛的过程组、助手 Markdown 与流式草稿。 */

import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { JSX, ReactNode } from 'react'
import {
  Brain, Check, CheckSquare, ClipboardCheck, Copy, FilePenLine, FileText, FolderOpen, GitBranch, Layers,
  MessageCircleQuestion, Terminal, Wrench, type LucideIcon,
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
        <Brain className="process-icon" size={14} aria-hidden="true" />
        <span className="process-label">{t('chat.processThought')}</span>
        {duration === undefined ? null : <span className="process-duration" data-testid="process-duration">· {duration}</span>}
      </button>
      <div className="process-thought-body markdown-body" hidden={!open}>{renderMarkdown(item.text)}</div>
    </li>
  )
}

/**
 * 一轮里的单条工具调用：默认一行「图标 动作 关键对象」，点击才展开轻量 JSON 详情。
 * @param props - 工具条目、结果与词典。
 * @returns 时间线单行。
 */
function ToolItem({ item, outcome, t }: {
  readonly item: ProcessItem & { readonly kind: 'tool' }
  readonly outcome: ToolOutcome | undefined
  readonly t: Translate
}): JSX.Element {
  const [open, setOpen] = useState(false)
  const meta = toolMeta(item.name, t)
  const target = toolTarget(item.args)
  const status = toolStatus(outcome)
  let parsedArgs: unknown = item.args
  try {
    parsedArgs = JSON.parse(item.args)
  } catch {
    // 参数不是 JSON 时按原文放进详情，便于排查。
  }
  const detail = JSON.stringify({
    tool: item.name,
    args: parsedArgs,
    ...(outcome === undefined ? {} : { ok: outcome.ok, summary: outcome.summary }),
  }, null, 2)
  return (
    <li className="process-tool" data-testid="process-tool" data-tool={item.name} data-call-id={item.callId}>
      <button
        type="button"
        className="process-step"
        data-testid="process-step"
        aria-expanded={open}
        onClick={() => { setOpen(value => !value) }}
      >
        <meta.Icon className="process-icon" size={14} aria-hidden="true" />
        <span className="process-label">{meta.label}</span>
        {target === '' ? null : <code className="process-path">{target}</code>}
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
      {open ? <pre className="process-detail" data-testid="process-detail">{detail}</pre> : null}
    </li>
  )
}

/**
 * 一个回合的过程组：思考与工具调用收进一枚可展开的组头，默认折叠。
 * 列表用 hidden 收起，条目仍留在 DOM 里，现有 testid 与展开后的一致。
 * @param props - 过程条目、工具结果与词典。
 * @returns 过程组。
 */
const ProcessGroup = memo(function ProcessGroup({ row, tools, t }: {
  readonly row: ChatRow & { readonly kind: 'process' }
  readonly tools: Readonly<Record<string, ToolOutcome>>
  readonly t: Translate
}): JSX.Element {
  const [open, setOpen] = useState(false)
  const toolCount = row.items.reduce((count, item) => count + (item.kind === 'tool' ? 1 : 0), 0)
  const thoughtCount = row.items.length - toolCount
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
        {row.items.map((item, index) => item.kind === 'reasoning'
          ? <ReasoningItem key={`reasoning-${String(index)}`} item={item} t={t} />
          : (
            <ToolItem
              key={`tool-${String(index)}`}
              item={item}
              outcome={tools[item.callId]}
              t={t}
            />
          ))}
      </ol>
    </section>
  )
}, (previous, next) => previous.row === next.row && previous.t === next.t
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
              {row.text === '' ? null : <p className="message-text">{row.text}</p>}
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
        <Brain className="process-icon" size={14} aria-hidden="true" />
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
            if (row.kind === 'process') return <ProcessGroup key={row.id} row={row} tools={chat.toolResults} t={t} />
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
    </div>
  )
}
