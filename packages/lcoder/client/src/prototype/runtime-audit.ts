/**
 * 运行期自检的消息协议：外壳注入脚本回传 `lcoder-audit-result`，前端只消费不构造。
 *
 * 回传值跨 iframe 消息边界，属于不可信输入：这里逐字段校验，非法结果直接丢弃，
 * 不把半截数据带进诊断条。问题类别与展示文案的对应关系也集中在这里，调用方按类别
 * 取 i18n 键，不直接展示内部字段名。
 */
import type { MessageKey, Translate } from '../locale.ts'

/** 自检能报出的问题类别。 */
export type RuntimeAuditKind = 'js-error' | 'undefined-text' | 'overflow' | 'squished-table' | 'theme' | 'portal'

/** 一条结构化运行问题。 */
export interface RuntimeAuditIssue {
  readonly kind: RuntimeAuditKind
  /** 外壳给出的中文人话摘要。 */
  readonly message: string
  /** 报错栈或补充说明；可选。 */
  readonly detail?: string
  /** undefined / NaN 出现位置前后约 30 字上下文；可选。 */
  readonly context?: string
  /** 首个超宽元素的选择器；可选。 */
  readonly selector?: string
  /** 横向溢出的像素差；可选。 */
  readonly delta?: number
}

/** 一次自检的完整回传。 */
export interface RuntimeAuditResult {
  readonly auditId: string
  readonly ok: boolean
  readonly issues: readonly RuntimeAuditIssue[]
}

const KINDS: readonly RuntimeAuditKind[] = ['js-error', 'undefined-text', 'overflow', 'squished-table', 'theme', 'portal']

/** 问题类别对应的展示文案键。 */
const LABEL_KEYS: Readonly<Record<RuntimeAuditKind, MessageKey>> = {
  'js-error': 'prototypePage.runtimeAuditIssueJsError',
  'undefined-text': 'prototypePage.runtimeAuditIssueUndefined',
  overflow: 'prototypePage.runtimeAuditIssueOverflow',
  'squished-table': 'prototypePage.runtimeAuditIssueSquished',
  theme: 'prototypePage.runtimeAuditIssueTheme',
  portal: 'prototypePage.runtimeAuditIssuePortal',
}

/**
 * 生成一次自检用的随机标识；每次请求都不同，迟到的旧结果因此会被丢弃。
 * @returns 非空随机标识。
 */
export function createRuntimeAuditId(): string {
  return `audit-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 校验一条回传问题；类别未知或摘要缺失时返回 undefined。
 * @param value - 消息里的一条 issue。
 * @returns 已收紧的问题。
 */
function parseIssue(value: unknown): RuntimeAuditIssue | undefined {
  if (!isRecord(value)) return undefined
  const kind = KINDS.find(candidate => candidate === value.kind)
  if (kind === undefined || typeof value.message !== 'string' || value.message.trim() === '') return undefined
  const optional = (field: string): string | undefined =>
    typeof value[field] === 'string' && value[field].trim() !== '' ? value[field] : undefined
  const detail = optional('detail')
  const context = optional('context')
  const selector = optional('selector')
  const delta = typeof value.delta === 'number' && Number.isFinite(value.delta) ? value.delta : undefined
  return {
    kind,
    message: value.message.trim(),
    ...(detail === undefined ? {} : { detail }),
    ...(context === undefined ? {} : { context }),
    ...(selector === undefined ? {} : { selector }),
    ...(delta === undefined ? {} : { delta }),
  }
}

/**
 * 校验 iframe 回传的自检结果。
 * @param value - `message` 事件里的 `event.data`。
 * @returns 合法结果；不是自检回传或字段不合法时为 undefined。
 */
export function parseRuntimeAuditResult(value: unknown): RuntimeAuditResult | undefined {
  if (!isRecord(value)) return undefined
  if (value.type !== 'lcoder-audit-result') return undefined
  if (typeof value.auditId !== 'string' || value.auditId === '') return undefined
  if (typeof value.ok !== 'boolean' || !Array.isArray(value.issues)) return undefined
  const issues: RuntimeAuditIssue[] = []
  for (const item of value.issues) {
    const issue = parseIssue(item)
    if (issue !== undefined) issues.push(issue)
  }
  return { auditId: value.auditId, ok: value.ok, issues }
}

/**
 * 取问题类别的展示文案键。
 * @param kind - 自检问题类别。
 * @returns 该类别在词典里的键。
 */
export function runtimeAuditIssueLabelKey(kind: RuntimeAuditKind): MessageKey {
  return LABEL_KEYS[kind]
}

/**
 * 拼一句诊断条摘要：问题总数加按类别去重的人话短语。
 * @param issues - 本次自检问题。
 * @param t - 取词函数。
 * @returns 可直接展示的一句话。
 */
export function runtimeAuditSummary(issues: readonly RuntimeAuditIssue[], t: Translate): string {
  const labels = [...new Set(issues.map(issue => t(runtimeAuditIssueLabelKey(issue.kind))))]
  return t('prototypePage.runtimeAuditSummary', {
    count: issues.length,
    items: labels.join(t('prototypePage.runtimeAuditSeparator')),
  })
}

/**
 * 取一条问题的补充说明，供诊断条明细行追加展示。
 * @param issue - 自检问题。
 * @returns 上下文、选择器或报错摘要；没有可展示内容时为 undefined。
 */
export function runtimeAuditIssueDetail(issue: RuntimeAuditIssue): string | undefined {
  if (issue.kind === 'undefined-text') return issue.context
  if (issue.kind === 'overflow') return issue.selector === undefined || issue.selector === '' ? undefined : issue.selector
  if (issue.kind === 'squished-table') {
    const parts = [issue.selector, issue.context].filter((part): part is string => part !== undefined && part !== '')
    return parts.length === 0 ? undefined : parts.join(' · ')
  }
  const text = issue.detail ?? issue.message
  const firstLine = text.split(/\r?\n/)[0]?.trim() ?? ''
  return firstLine === '' ? undefined : firstLine
}
