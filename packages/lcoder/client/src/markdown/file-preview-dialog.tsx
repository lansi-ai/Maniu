/**
 * 共享只读文件预览浮层：Markdown 渲染、JSON 格式化着色，以及带行号的轻量代码高亮。
 *
 * 聊天里的工具路径与任务历史的产出文件共用同一份预览，读写都走宿主文件面。
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import type { JSX } from 'react'
import { createPortal } from 'react-dom'
import { Check, Copy, WrapText, X } from 'lucide-react'
import type { MessageKey, Translate } from '../locale.ts'
import { copyText } from '../chat/clipboard.ts'
import { renderMarkdown } from './markdown.tsx'

/** 预览请求一次读取的行数；与聊天里原有的文件读取保持一致。 */
const READ_LINES = 4_000

/** 行数超过这个值时只保留行号与纯文本，避免为超大文件生成海量高亮节点。 */
const HIGHLIGHT_LINE_LIMIT = 1_500

/** 可以带行号与着色展示的代码语种；JSON 走专门的键名字面量着色。 */
type CodeLanguage = 'javascript' | 'typescript' | 'json' | 'css' | 'html' | 'yaml'

/** 文件类型：决定正文渲染方式。 */
type PreviewKind = 'markdown' | 'json' | 'code' | 'text'

/** 一条着色片段。 */
type TokenKind = 'plain' | 'comment' | 'string' | 'key' | 'keyword' | 'number' | 'literal' | 'tag' | 'attr'

interface PreviewToken {
  readonly text: string
  readonly kind: TokenKind
}

const TYPE_KEYS: Readonly<Record<PreviewKind, MessageKey>> = {
  markdown: 'filePreview.type.markdown',
  json: 'filePreview.type.json',
  code: 'filePreview.type.code',
  text: 'filePreview.type.text',
}

const JS_KEYWORDS: ReadonlySet<string> = new Set([
  'as', 'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'default', 'delete', 'do',
  'else', 'enum', 'export', 'extends', 'false', 'finally', 'for', 'from', 'function', 'if', 'implements',
  'import', 'in', 'instanceof', 'interface', 'let', 'new', 'null', 'of', 'return', 'static', 'super',
  'switch', 'this', 'throw', 'true', 'try', 'type', 'typeof', 'undefined', 'var', 'void', 'while', 'with',
  'yield',
])

const YAML_LITERALS: ReadonlySet<string> = new Set(['true', 'false', 'null', 'yes', 'no', 'on', 'off'])

const EXTENSIONS: Readonly<Record<string, { readonly kind: PreviewKind; readonly language?: CodeLanguage }>> = {
  md: { kind: 'markdown' },
  markdown: { kind: 'markdown' },
  json: { kind: 'json' },
  js: { kind: 'code', language: 'javascript' },
  mjs: { kind: 'code', language: 'javascript' },
  cjs: { kind: 'code', language: 'javascript' },
  jsx: { kind: 'code', language: 'javascript' },
  ts: { kind: 'code', language: 'typescript' },
  tsx: { kind: 'code', language: 'typescript' },
  css: { kind: 'code', language: 'css' },
  html: { kind: 'code', language: 'html' },
  htm: { kind: 'code', language: 'html' },
  yaml: { kind: 'code', language: 'yaml' },
  yml: { kind: 'code', language: 'yaml' },
}

// 单行词法正则比拆分字符串更易核对转义。
// oxlint-disable-next-line @stylistic/max-len
const JS_TOKEN = /\/\/.*$|\/\*[\s\S]*?(?:\*\/|$)|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`|\b\d+(?:\.\d+)?\b|@?[A-Za-z_$][\w$]*/gu
// oxlint-disable-next-line @stylistic/max-len
const CSS_TOKEN = /\/\*[\s\S]*?(?:\*\/|$)|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|#[\da-fA-F]{3,8}\b|-?\b\d+(?:\.\d+)?(?:px|rem|em|vh|vw|fr|s|ms)?%?|@[a-zA-Z-]+|[a-zA-Z-]+(?=\s*:)/gu
const HTML_TOKEN = /<!--[\s\S]*?(?:-->|$)|<\/?[A-Za-z][\w:-]*|"[^"]*"|'[^']*'|[A-Za-z_:][\w:.-]*(?=\s*=)/gu
// oxlint-disable-next-line @stylistic/max-len
const YAML_TOKEN = /#.*$|"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|^[\s-]*[A-Za-z0-9_.-]+(?=\s*:)|\b-?\d+(?:\.\d+)?\b|\b(?:true|false|null|yes|no|on|off)\b/gu
const JSON_TOKEN = /"(?:[^"\\]|\\.)*"|-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b|\b(?:true|false|null)\b/gu

interface PreviewFile {
  readonly kind: PreviewKind
  readonly language?: CodeLanguage
}

/**
 * 按扩展名判定渲染方式；未知扩展名按纯文本展示。
 * @param path - 仓库相对路径。
 * @returns 文件类型与代码语种。
 */
function previewFileOf(path: string): PreviewFile {
  const dot = path.lastIndexOf('.')
  if (dot < 0) return { kind: 'text' }
  const entry = EXTENSIONS[path.slice(dot + 1).toLowerCase()]
  if (entry === undefined) return { kind: 'text' }
  return entry
}

/**
 * 格式化 JSON；无法解析时原样返回并标记为无效。
 * @param text - 文件正文。
 * @returns 展示文本与是否为合法 JSON。
 */
function formatJson(text: string): { readonly text: string; readonly valid: boolean } {
  try {
    const parsed: unknown = JSON.parse(text)
    return { text: JSON.stringify(parsed, null, 2), valid: true }
  } catch {
    // 文件可能不是合法 JSON；按原样展示，不做着色。
    return { text, valid: false }
  }
}

/**
 * 按统一换行符切成行。
 * @param text - 文件正文。
 * @returns 每一行的原文。
 */
function linesOf(text: string): readonly string[] {
  return text.replace(/\r\n?/gu, '\n').split('\n')
}

function tokenizeLine(line: string, pattern: RegExp, classify: (match: RegExpExecArray) => TokenKind): PreviewToken[] {
  const tokens: PreviewToken[] = []
  let last = 0
  for (const match of line.matchAll(pattern)) {
    const index = match.index
    if (index > last) tokens.push({ text: line.slice(last, index), kind: 'plain' })
    tokens.push({ text: match[0], kind: classify(match) })
    last = index + match[0].length
  }
  if (last < line.length) tokens.push({ text: line.slice(last), kind: 'plain' })
  return tokens
}

function jsTokenKind(text: string): TokenKind {
  if (text.startsWith('//') || text.startsWith('/*')) return 'comment'
  if (text.startsWith('"') || text.startsWith("'") || text.startsWith('`')) return 'string'
  if (/^\d/u.test(text)) return 'number'
  return JS_KEYWORDS.has(text) ? 'keyword' : 'plain'
}

function cssTokenKind(text: string): TokenKind {
  if (text.startsWith('/*')) return 'comment'
  if (text.startsWith('"') || text.startsWith("'")) return 'string'
  if (text.startsWith('@')) return 'keyword'
  if (/^[#-]?[\d.]/u.test(text)) return 'number'
  return 'keyword'
}

function htmlTokenKind(text: string): TokenKind {
  if (text.startsWith('<!--')) return 'comment'
  if (text.startsWith('<')) return 'tag'
  if (text.startsWith('"') || text.startsWith("'")) return 'string'
  return 'attr'
}

function yamlTokenKind(line: string, match: RegExpExecArray): TokenKind {
  const text = match[0]
  if (text.trimStart().startsWith('#')) return 'comment'
  if (text.startsWith('"') || text.startsWith("'")) return 'string'
  const rest = line.slice(match.index + text.length).trimStart()
  if (rest.startsWith(':')) return 'key'
  if (/^-?\d/u.test(text.trim())) return 'number'
  return YAML_LITERALS.has(text) ? 'literal' : 'plain'
}

function jsonTokenKind(line: string, match: RegExpExecArray): TokenKind {
  const text = match[0]
  if (text.startsWith('"')) {
    const rest = line.slice(match.index + text.length).trimStart()
    return rest.startsWith(':') ? 'key' : 'string'
  }
  return /^(?:true|false|null)$/u.test(text) ? 'literal' : 'number'
}

/**
 * 一行代码的着色片段；行数过多时整行按纯文本返回。
 * @param line - 行正文。
 * @param language - 代码语种。
 * @returns 片段列表。
 */
function highlightLine(line: string, language: CodeLanguage): readonly PreviewToken[] {
  if (line === '') return []
  switch (language) {
    case 'javascript':
    case 'typescript':
      return tokenizeLine(line, JS_TOKEN, match => jsTokenKind(match[0]))
    case 'json':
      return tokenizeLine(line, JSON_TOKEN, match => jsonTokenKind(line, match))
    case 'css':
      return tokenizeLine(line, CSS_TOKEN, match => cssTokenKind(match[0]))
    case 'html':
      return tokenizeLine(line, HTML_TOKEN, match => htmlTokenKind(match[0]))
    case 'yaml':
      return tokenizeLine(line, YAML_TOKEN, match => yamlTokenKind(line, match))
  }
}

function tokensOf(line: string, language: CodeLanguage, enabled: boolean): readonly PreviewToken[] {
  return enabled ? highlightLine(line, language) : [{ text: line, kind: 'plain' }]
}

/**
 * 带行号的代码正文：等宽字体、逐行着色，可切换自动换行。
 * @param props - 正文、语种与是否自动换行。
 * @returns 代码行列表。
 */
function CodeView({ text, language, wrap }: {
  readonly text: string
  readonly language: CodeLanguage
  readonly wrap: boolean
}): JSX.Element {
  const lines = useMemo(() => linesOf(text), [text])
  const highlight = lines.length <= HIGHLIGHT_LINE_LIMIT
  return (
    <div
      className={wrap ? 'chat-file-code is-wrap' : 'chat-file-code is-nowrap'}
      data-testid="chat-file-code"
      data-language={language}
      data-wrap={wrap ? 'true' : 'false'}
    >
      {lines.map((line, lineIndex) => (
        <div className="file-preview-line" key={`line-${String(lineIndex)}`}>
          <span className="file-preview-line-no" aria-hidden="true">{lineIndex + 1}</span>
          <code className="file-preview-line-text">
            {line === ''
              ? '\u00a0'
              : tokensOf(line, language, highlight).map((token, tokenIndex) => (
                token.kind === 'plain'
                  ? <span key={`t-${String(tokenIndex)}`}>{token.text}</span>
                  : (
                    <span className={`file-token file-token-${token.kind}`} key={`t-${String(tokenIndex)}`}>
                      {token.text}
                    </span>
                  )
              ))}
          </code>
        </div>
      ))}
    </div>
  )
}

/** 文件预览浮层属性。 */
export interface FilePreviewDialogProps {
  readonly t: Translate
  /** 文件读取的作用域会话；调用方保证非空。 */
  readonly sessionId: string
  /** 仓库相对路径。 */
  readonly path: string
  readonly onClose: () => void
}

type Loaded =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly text: string }
  | { readonly status: 'failed'; readonly detail: string }

/**
 * 只读文件预览浮层；加载、失败与空文件都在同一层内就地提示。
 * @param props - 作用域会话、文件路径与词典。
 * @returns 预览浮层。
 */
export function FilePreviewDialog({ t, sessionId, path, onClose }: FilePreviewDialogProps): JSX.Element {
  const [loaded, setLoaded] = useState<Loaded>({ status: 'loading' })
  const [wrap, setWrap] = useState(true)
  const [copied, setCopied] = useState<'idle' | 'copied' | 'failed'>('idle')
  const file = useMemo(() => previewFileOf(path), [path])
  const formatted = useMemo(
    () => (loaded.status === 'ready' && file.kind === 'json' ? formatJson(loaded.text) : null),
    [file.kind, loaded],
  )

  useEffect(() => {
    let live = true
    setLoaded({ status: 'loading' })
    setCopied('idle')
    const load = async (): Promise<Loaded> => {
      if (!('lcoder' in window)) return { status: 'failed', detail: t('filePreview.unavailable') }
      const answer = await window.lcoder.call('workspaceFiles', 'read', {
        workspaceFileScopeId: sessionId,
        path,
        range: { offset: 1, limit: READ_LINES },
      })
      if (!answer.ok) return { status: 'failed', detail: `${answer.error.code}: ${answer.error.message}` }
      const text = typeof answer.value === 'object' && answer.value !== null
        && 'text' in answer.value && typeof answer.value.text === 'string'
        ? answer.value.text
        : ''
      return { status: 'ready', text }
    }
    void load()
      .then((next) => { if (live) setLoaded(next) })
      .catch((cause: unknown) => {
        if (!live) return
        setLoaded({ status: 'failed', detail: cause instanceof Error ? cause.message : String(cause) })
      })
    return () => { live = false }
  }, [path, sessionId, t])

  const close = useCallback((): void => { onClose() }, [onClose])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') close()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => { window.removeEventListener('keydown', onKeyDown) }
  }, [close])

  const bodyText = formatted?.text ?? (loaded.status === 'ready' ? loaded.text : '')
  const lineCount = loaded.status === 'ready' ? linesOf(bodyText).length : 0
  const typeLabel = t(TYPE_KEYS[file.kind])

  const copyAll = (): void => {
    if (bodyText === '') return
    void copyText(bodyText).then((ok) => {
      setCopied(ok ? 'copied' : 'failed')
      window.setTimeout(() => { setCopied('idle') }, 1_400)
    })
  }

  const renderBody = (): JSX.Element => {
    if (loaded.status === 'loading') return <p className="chat-file-note">{t('chat.fileViewerLoading')}</p>
    if (loaded.status === 'failed') {
      return <p className="chat-file-note" data-testid="chat-file-error">{t('chat.fileViewerFailed', { detail: loaded.detail })}</p>
    }
    if (loaded.text.trim() === '') return <p className="chat-file-note">{t('chat.fileViewerEmpty')}</p>
    if (file.kind === 'markdown') {
      return <div className="markdown-body" data-testid="chat-file-markdown">{renderMarkdown(loaded.text)}</div>
    }
    if (file.kind === 'json') {
      const json = formatted ?? { text: loaded.text, valid: false }
      return json.valid
        ? <CodeView text={json.text} language="json" wrap={wrap} />
        : (
          <pre
            className={wrap ? 'chat-file-code is-wrap' : 'chat-file-code is-nowrap'}
            data-testid="chat-file-code"
            data-language="json"
            data-json-invalid="true"
            data-wrap={wrap ? 'true' : 'false'}
          >
            {loaded.text}
          </pre>
        )
    }
    if (file.kind === 'code' && file.language !== undefined) {
      return <CodeView text={loaded.text} language={file.language} wrap={wrap} />
    }
    return (
      <pre
        className={wrap ? 'chat-file-code is-wrap' : 'chat-file-code is-nowrap'}
        data-testid="chat-file-code"
        data-language="text"
        data-wrap={wrap ? 'true' : 'false'}
      >
        {loaded.text}
      </pre>
    )
  }

  return createPortal(
    <div
      className="chat-file-backdrop"
      data-testid="chat-file-viewer"
      onClick={(event) => { if (event.target === event.currentTarget) close() }}
    >
      <section className="chat-file-panel" role="dialog" aria-modal="true" aria-label={t('chat.fileViewerTitle')}>
        <header className="chat-file-head">
          <span className="chat-file-path" title={path}>{path}</span>
          <span className="chat-file-meta" data-testid="file-preview-meta">
            {typeLabel}
            {lineCount === 0 ? '' : ` · ${t('filePreview.lines', { count: lineCount })}`}
          </span>
          <div className="chat-file-tools">
            <button
              type="button"
              className="chat-file-tool"
              data-testid="file-preview-wrap"
              data-wrap={wrap ? 'true' : 'false'}
              aria-pressed={wrap}
              aria-label={t('filePreview.wrap')}
              title={t('filePreview.wrap')}
              onClick={() => { setWrap(value => !value) }}
            >
              <WrapText size={16} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="chat-file-tool"
              data-testid="file-preview-copy"
              data-copied={copied === 'copied' ? 'true' : undefined}
              data-failed={copied === 'failed' ? 'true' : undefined}
              aria-label={copied === 'copied' ? t('chat.copied') : t('filePreview.copy')}
              title={copied === 'copied' ? t('chat.copied') : t('filePreview.copy')}
              onClick={copyAll}
            >
              {copied === 'copied' ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
            </button>
            <button
              type="button"
              className="chat-file-close"
              data-testid="chat-file-viewer-close"
              aria-label={t('chat.fileViewerClose')}
              title={t('chat.fileViewerClose')}
              onClick={close}
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        </header>
        <div className="chat-file-body">{renderBody()}</div>
      </section>
    </div>,
    document.body,
  )
}
