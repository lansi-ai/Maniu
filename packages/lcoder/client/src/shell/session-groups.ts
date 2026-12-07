/** 对话页会话列表的可见性与分组判定：纯函数，供界面与单测共用。 */

import type { Translate } from '../locale.ts'
import { translate } from '../locale.ts'
import type { TaskRow } from '../spec/rows.ts'
import type { SessionSummary } from '../store.ts'
import type { ProjectScope, WorkspaceRow } from '../workspace/use-workspaces.ts'
import type { TaskRunRecord } from './task-runs.ts'
import { currentPresetId, isFlowPreset, isFlowSeedText, isIntakePreset } from '../talents/model.ts'

/** 会话的业务归属：项目任务、项目内协作、模板资产或工具辅助。 */
export type SessionCategory = 'task' | 'project' | 'asset' | 'utility'

/** 工具任务会话的固定标题前缀；不进入任何业务项目看板。 */
export const UTILITY_SESSION_TITLE_PREFIX = '工具任务 · '

/** 兼容英文界面下已经产生的工具任务标题。 */
const UTILITY_TITLE_PREFIXES = [UTILITY_SESSION_TITLE_PREFIX, 'Utility · '] as const

/**
 * 按标题判定会话归属：工具任务、模板资产、具体项目任务或项目内协作。
 * @param session - 会话摘要。
 * @returns 四类归属之一。
 */
export function sessionCategoryOf(session: SessionSummary): SessionCategory {
  const title = cleanTitleText(session.title) ?? ''
  if (UTILITY_TITLE_PREFIXES.some(prefix => title.startsWith(prefix))) return 'utility'
  const zh: Translate = (key, params) => translate('zh', key, params)
  if (parseTemplateSessionTitle(title, zh) !== undefined) return 'asset'
  if (/T-\d{2,}|研发实施任务/u.test(title)) return 'task'
  return 'project'
}

/** 会话历史抽屉的三种分类维度：按岗位、按人员、按任务。 */
export type SessionGroupMode = 'role' | 'person' | 'task'

/** 内置角色对应的人员姓名与岗位名；与办公室名册保持一致。 */
export const BUILTIN_PERSON_INFO: Readonly<Record<string, { readonly person: string; readonly role: string }>> = {
  'maniu-intake': { person: '子墨', role: '需求分析师' },
  'maniu-pm': { person: '文轩', role: '项目经理' },
  'maniu-architect': { person: '明远', role: '架构师' },
  'maniu-manager': { person: '志远', role: '研发经理' },
  'maniu-prototype': { person: '若汐', role: '原型设计师' },
  'maniu-requirement-editor': { person: '安然', role: '需求修改' },
  'maniu-review': { person: '清扬', role: '评审专家' },
  maniu: { person: '天成', role: '实施' },
  'maniu-git': { person: '守正', role: 'Git 协管' },
  'maniu-ops': { person: '星河', role: '运维' },
  'maniu-scheduler': { person: '知微', role: '智能调度' },
  'maniu-flow': { person: '流云', role: '流程控制' },
}

export interface SessionGroupBucket {
  readonly key: string
  readonly label: string
  readonly items: readonly SessionSummary[]
}

/** 聚合树分组：同一分组里既有整轮编排，也有不归属任何编排的单条会话。 */
export interface SessionGroupRunBucket {
  readonly key: string
  readonly label: string
  readonly runs: readonly TaskRunRecord[]
  readonly sessions: readonly SessionSummary[]
}

function cleanTitleText(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined
  const trimmed = raw.trim()
  if (trimmed === '') return undefined
  if (/^(?:请检查|请按以下|项目快速启动失败|开始开发任务)/u.test(trimmed)) return undefined
  if (/[A-Za-z]:\\|\/Users\/|\/home\//u.test(trimmed)) return undefined
  return trimmed
}

/** 短会话号：去掉 `session-` 前缀取前 6 位并加 `#`；空串仍返回空串。 */
export function formatShortSessionId(sessionId: string): string {
  const withoutPrefix = sessionId.startsWith('session-') ? sessionId.slice('session-'.length) : sessionId
  const trimmed = withoutPrefix.trim()
  if (trimmed === '') return ''
  return `#${trimmed.slice(0, 6)}`
}

const DAY_MS = 86_400_000

function twoDigits(value: number): string {
  return String(value).padStart(2, '0')
}

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
}

/**
 * 会话相对时间：刚发生说「刚刚」，当天给时分，昨天给「昨天」，更早给月日。
 * @param timestampMs - 会话更新时间。
 * @param nowMs - 当前时间，测试可注入固定值。
 * @param t - 取词函数。
 * @returns 侧栏右侧的紧凑时间文本。
 */
export function formatRelativeSessionTime(timestampMs: number, nowMs: number, t: Translate): string {
  if (!Number.isFinite(timestampMs) || !Number.isFinite(nowMs)) return ''
  const delta = nowMs - timestampMs
  if (delta >= 0 && delta < 2 * 60_000) return t('chat.timeJustNow')
  const then = new Date(timestampMs)
  const now = new Date(nowMs)
  const dayDiff = Math.round((startOfDay(now) - startOfDay(then)) / DAY_MS)
  if (dayDiff <= 0) return `${twoDigits(then.getHours())}:${twoDigits(then.getMinutes())}`
  if (dayDiff === 1) return t('chat.timeYesterday')
  return `${twoDigits(then.getMonth() + 1)}-${twoDigits(then.getDate())}`
}

/** 模板精调标题拆出的模板名与首句意图摘要。 */
export interface TemplateSessionTitleParts {
  readonly templateName: string
  readonly summary?: string
}

/**
 * 按 `studio.templateSessionTitle` 拆模板精调标题：前缀之后依次是模板名与可选摘要。
 * 中英文前缀都认，界面语言切换后旧会话仍能归组。
 * @param rawTitle - 会话标题原文。
 * @param t - 取词函数，提供当前语言的模板标题模板。
 * @returns 拆出的模板名与摘要；不是模板精调标题时为 undefined。
 */
export function parseTemplateSessionTitle(rawTitle: string, t: Translate): TemplateSessionTitleParts | undefined {
  const title = rawTitle.trim()
  if (title === '') return undefined
  const prefixes = [
    t('studio.templateSessionTitle', { name: '\u0000' }),
    translate('zh', 'studio.templateSessionTitle', { name: '\u0000' }),
    translate('en', 'studio.templateSessionTitle', { name: '\u0000' }),
  ].map((template) => {
    const placeholder = template.indexOf('\u0000')
    return (placeholder >= 0 ? template.slice(0, placeholder) : `${template} `).trimEnd()
  })
  const prefix = prefixes.find(candidate => candidate !== '' && title.startsWith(candidate))
  if (prefix === undefined) return undefined
  const rest = title.slice(prefix.length).replace(/^\s*·\s*/u, '').trim()
  if (rest === '') return undefined
  const parts = rest.split(' · ').map(part => part.trim()).filter(part => part !== '')
  const templateName = parts[0]
  if (templateName === undefined) return undefined
  const summary = parts.slice(1).join(' · ')
  return summary === '' ? { templateName } : { templateName, summary }
}

/** 同模板精调会话折叠组：组标题、条数、最新时间与子会话。 */
export interface SessionTemplateGroup {
  readonly key: string
  readonly groupTitle: string
  readonly count: number
  readonly latestTime: number
  readonly children: readonly SessionSummary[]
}

/** 侧栏条目：单条会话，或同模板会话折叠成的一组。 */
export type SessionListEntry =
  | { readonly kind: 'session'; readonly session: SessionSummary }
  | { readonly kind: 'template'; readonly group: SessionTemplateGroup }

function sessionRawTitle(session: SessionSummary, titles: Readonly<Record<string, string>>): string {
  return cleanTitleText(titles[session.sessionId]) ?? cleanTitleText(session.title) ?? ''
}

/**
 * 子行意图摘要：模板精调标题取第三段摘要，旧会话没有摘要时退回短会话号。
 * @param session - 会话摘要。
 * @param titles - 实时标题映射。
 * @param t - 取词函数。
 * @returns 子行展示的一行文本。
 */
export function sessionIntentSummary(
  session: SessionSummary,
  titles: Readonly<Record<string, string>>,
  t: Translate,
): string {
  const parsed = parseTemplateSessionTitle(sessionRawTitle(session, titles), t)
  if (parsed?.summary !== undefined) return parsed.summary
  return formatShortSessionId(session.sessionId)
}

/**
 * 同模板精调会话在同一分组内聚成可折叠子分组；只有一条时保持普通会话行。
 * @param sessions - 分组内的会话，保持调用方顺序。
 * @param titles - 实时标题映射。
 * @param t - 取词函数。
 * @returns 依次排列的单条会话与模板子分组。
 */
export function groupTemplateSessions(
  sessions: readonly SessionSummary[],
  titles: Readonly<Record<string, string>>,
  t: Translate,
): readonly SessionListEntry[] {
  const byTemplate = new Map<string, SessionSummary[]>()
  for (const session of sessions) {
    const parsed = parseTemplateSessionTitle(sessionRawTitle(session, titles), t)
    if (parsed === undefined) continue
    const existing = byTemplate.get(parsed.templateName)
    if (existing === undefined) byTemplate.set(parsed.templateName, [session])
    else existing.push(session)
  }
  const emitted = new Set<string>()
  const entries: SessionListEntry[] = []
  for (const session of sessions) {
    const parsed = parseTemplateSessionTitle(sessionRawTitle(session, titles), t)
    const children = parsed === undefined ? undefined : byTemplate.get(parsed.templateName)
    if (parsed === undefined || children === undefined || children.length < 2) {
      entries.push({ kind: 'session', session })
      continue
    }
    if (emitted.has(parsed.templateName)) continue
    emitted.add(parsed.templateName)
    entries.push({
      kind: 'template',
      group: {
        key: `template:${parsed.templateName}`,
        groupTitle: t('studio.templateSessionTitle', { name: parsed.templateName }),
        count: children.length,
        latestTime: children.reduce((latest, child) => Math.max(latest, child.updatedAt), 0),
        children,
      },
    })
  }
  return entries
}

/**
 * 首句意图摘要：取第一行、去掉列表符号与多余空白，超长时截到 16 字以内。
 * @param text - 用户首轮指令原文。
 * @param maxLength - 最大字数，默认 16。
 * @returns 可直接拼进会话标题的摘要；没有可用文本时为空串。
 */
export function sessionIntentSnippet(text: string, maxLength = 16): string {
  const firstLine = text.split(/\r?\n/u).map(part => part.trim()).find(part => part !== '')
  if (firstLine === undefined) return ''
  const cleaned = firstLine
    .replace(/^(?:[-*+>]+\s*|\d+[.)、]\s*|#\d+\s*)+/u, '')
    .replace(/\*\*|__|`/gu, '')
    .replace(/\s+/gu, ' ')
    .trim()
  if (cleaned === '') return ''
  const chars = Array.from(cleaned)
  if (chars.length <= maxLength) return cleaned
  return `${chars.slice(0, Math.max(1, maxLength - 1)).join('')}…`
}


/**
 * 解析一个角色预设对应的岗位头衔与人员姓名。
 * @param preset - 角色预设 id。
 * @param talentNames - 人才预设显示名映射。
 * @returns 人员姓名与岗位头衔。
 */
export function presetWorkerInfo(
  preset: string | undefined,
  talentNames: Readonly<Record<string, string>>,
): { readonly person?: string; readonly role?: string } {
  if (preset === undefined || preset === '') return {}
  const normalized = currentPresetId(preset)
  const builtin = BUILTIN_PERSON_INFO[normalized]
  if (builtin !== undefined) return builtin
  const display = talentNames[normalized] ?? talentNames[preset]
  if (display !== undefined && display.trim() !== '') {
    const trimmed = display.trim()
    const sep = Math.max(trimmed.lastIndexOf('-'), trimmed.lastIndexOf('—'))
    if (sep > 0 && sep < trimmed.length - 1) {
      return { role: trimmed.slice(0, sep).trim(), person: trimmed.slice(sep + 1).trim() }
    }
    return { person: trimmed }
  }
  return {}
}

/**
 * 解析一条会话对应的岗位人员姓名与岗位头衔。
 * @param session - 会话摘要。
 * @param talentNames - 人才预设显示名映射。
 * @returns 人员姓名与岗位头衔。
 */
export function sessionWorkerInfo(
  session: SessionSummary,
  talentNames: Readonly<Record<string, string>>,
): { readonly person?: string; readonly role?: string } {
  return presetWorkerInfo(session.agentPreset, talentNames)
}

/**
 * 对话窗顶部标题：优先展示「任务标题 · 人名（岗位）」，过滤原始提示词碎片。
 * @param session - 当前会话。
 * @param titles - 会话标题缓存。
 * @param talentNames - 人才预设显示名。
 * @param fallback - 未选中会话时的占位文案。
 * @returns 简洁可读的标题。
 */
export function formatChatHeadTitle(
  session: SessionSummary | null,
  titles: Readonly<Record<string, string>>,
  talentNames: Readonly<Record<string, string>>,
  fallback: string,
): string {
  if (session === null) return fallback
  const worker = sessionWorkerInfo(session, talentNames)
  const workerBadge = worker.person !== undefined && worker.role !== undefined
    ? `${worker.person}（${worker.role}）`
    : worker.person ?? worker.role
  const rawTitle = cleanTitleText(titles[session.sessionId]) ?? cleanTitleText(session.title)
  if (rawTitle !== undefined && workerBadge !== undefined && rawTitle !== worker.person && rawTitle !== worker.role) {
    return `${rawTitle} · ${workerBadge}`
  }
  if (rawTitle !== undefined) return rawTitle
  if (workerBadge !== undefined) return workerBadge
  return session.sessionId.slice(0, 8)
}

/**
 * 按「岗位 / 人员 / 任务」三种维度确定一条记录归入哪个分组。
 * @param mode - 分类维度。
 * @param worker - 归属人员的岗位与姓名。
 * @param task - 任务维度使用的分组键与标题。
 * @param fallbacks - 缺省分组名。
 * @returns 分组键与标题。
 */
function bucketOf(
  mode: SessionGroupMode,
  worker: { readonly person?: string | undefined; readonly role?: string | undefined },
  task: { readonly key: string; readonly label: string },
  fallbacks: { readonly role: string; readonly person: string; readonly task: string },
): { readonly key: string; readonly label: string } {
  if (mode === 'role') {
    const label = worker.role ?? fallbacks.role
    return { key: `role:${label}`, label }
  }
  if (mode === 'person') {
    const label = worker.person !== undefined && worker.role !== undefined
      ? `${worker.role} · ${worker.person}`
      : worker.person ?? worker.role ?? fallbacks.person
    return { key: `person:${label}`, label }
  }
  return { key: `task:${task.key}`, label: task.label }
}

/**
 * 按「岗位 / 人员 / 任务」三种维度对会话列表进行搜索过滤并分组；
 * 已被编排轮次收纳的会话不再平铺，编排按任务优先归入需求分组。
 * @param sessions - 可见会话列表。
 * @param runs - 当前项目的编排轮次，按发起时间倒序。
 * @param mode - 分类维度。
 * @param titles - 会话标题映射。
 * @param talentNames - 人才预设显示名。
 * @param tasks - 项目任务列表。
 * @param query - 搜索关键字；同时匹配父标题、需求名与全部子步骤名。
 * @param fallbacks - 缺省分组名。
 * @returns 分组后的编排树与单条会话。
 */
export function groupSessionsWithRuns(
  sessions: readonly SessionSummary[],
  runs: readonly TaskRunRecord[],
  mode: SessionGroupMode,
  titles: Readonly<Record<string, string>>,
  talentNames: Readonly<Record<string, string>>,
  tasks: readonly TaskRow[],
  query: string,
  fallbacks: { readonly role: string; readonly person: string; readonly task: string },
): readonly SessionGroupRunBucket[] {
  const q = query.trim().toLowerCase()
  const buckets = new Map<string, { label: string; runs: TaskRunRecord[]; sessions: SessionSummary[] }>()
  const bucketFor = (key: string, label: string): { label: string; runs: TaskRunRecord[]; sessions: SessionSummary[] } => {
    const existing = buckets.get(key)
    if (existing !== undefined) return existing
    const created = { label, runs: [], sessions: [] }
    buckets.set(key, created)
    return created
  }
  const claimed = new Set(
    runs.flatMap(run => run.steps.flatMap(step => (step.sessionId === undefined ? [] : [step.sessionId]))),
  )

  for (const run of runs) {
    const worker = presetWorkerInfo(run.agentPreset, talentNames)
    const requirementKey = run.requirementId ?? fallbacks.task
    const requirementLabel = run.requirementLabel ?? run.requirementId ?? fallbacks.task
    if (q !== '') {
      const hay = [
        run.title,
        run.requirementId ?? '',
        run.requirementLabel ?? '',
        worker.person ?? '',
        worker.role ?? '',
        ...run.steps.flatMap(step => [
          step.label,
          step.stageLabel,
          step.description ?? '',
          step.sessionId ?? '',
          ...(step.sessionId === undefined ? [] : [formatShortSessionId(step.sessionId)]),
        ]),
      ].join(' ').toLowerCase()
      if (!hay.includes(q)) continue
    }
    const bucket = bucketOf(mode, worker, { key: requirementKey, label: requirementLabel }, fallbacks)
    bucketFor(bucket.key, bucket.label).runs.push(run)
  }

  for (const session of sessions) {
    if (claimed.has(session.sessionId)) continue
    const worker = sessionWorkerInfo(session, talentNames)
    const rawTitle = cleanTitleText(titles[session.sessionId]) ?? cleanTitleText(session.title) ?? session.sessionId.slice(0, 8)
    const matchedTask = tasks.find(task =>
      task.session === session.sessionId
      || rawTitle.includes(task.id),
    )
    const reqMatch = /\bREQ-\d+\b/u.exec(rawTitle)?.[0]
    const taskLabel = matchedTask !== undefined
      ? `${matchedTask.id} ${matchedTask.title}`
      : reqMatch ?? fallbacks.task

    if (q !== '') {
      const hay = `${rawTitle} ${worker.person ?? ''} ${worker.role ?? ''} ${taskLabel} ${session.sessionId} ${formatShortSessionId(session.sessionId)}`.toLowerCase()
      if (!hay.includes(q)) continue
    }

    const bucket = bucketOf(mode, worker, { key: taskLabel, label: taskLabel }, fallbacks)
    bucketFor(bucket.key, bucket.label).sessions.push(session)
  }

  return Array.from(buckets.entries()).map(([key, value]) => ({
    key,
    label: value.label,
    runs: value.runs,
    sessions: value.sessions,
  }))
}

/**
 * 按「岗位 / 人员 / 任务」三种维度对会话列表进行搜索过滤并分组。
 * @param sessions - 可见会话列表。
 * @param mode - 分类维度。
 * @param titles - 会话标题映射。
 * @param talentNames - 人才预设显示名。
 * @param tasks - 项目任务列表。
 * @param query - 搜索关键字。
 * @param fallbacks - 缺省分组名。
 * @returns 分组后的会话桶。
 */
export function groupSessionsBy(
  sessions: readonly SessionSummary[],
  mode: SessionGroupMode,
  titles: Readonly<Record<string, string>>,
  talentNames: Readonly<Record<string, string>>,
  tasks: readonly TaskRow[],
  query: string,
  fallbacks: { readonly role: string; readonly person: string; readonly task: string },
): readonly SessionGroupBucket[] {
  return groupSessionsWithRuns(sessions, [], mode, titles, talentNames, tasks, query, fallbacks)
    .map(bucket => ({ key: bucket.key, label: bucket.label, items: bucket.sessions }))
}

/**
 * 归一化路径：反斜杠转正斜杠、去末尾斜杠、大小写不敏感。
 * @param path - 会话 cwd 或项目路径。
 * @returns 可比较两个路径的字符串。
 */
export function normalizedPath(path: string): string {
  return path.replaceAll('\\', '/').replace(/\/+$/u, '').toLowerCase()
}

/**
 * 对话页可见会话：只留当前项目且不是非活动空白壳的会话。
 * 工具任务会话不进项目列表，除非用户显式打开它；运行中条目仍由顶栏与执行历史承载。
 * 没有当前项目时只过滤空白壳与工具任务，保持登录门禁前的列表可用。
 * @param sessions - 完整会话列表。
 * @param project - 当前项目；未选择时为 null。
 * @param workspaces - 项目行，提供会话 id 归属。
 * @param active - 当前选中的会话 id。
 * @returns 过滤后的会话。
 */
export function visibleSessionsOf(
  sessions: readonly SessionSummary[],
  project: ProjectScope | null,
  workspaces: readonly WorkspaceRow[],
  active: string | null,
): SessionSummary[] {
  const visible = (session: SessionSummary): boolean =>
    (!session.blank || session.sessionId === active)
    && (session.sessionId === active || sessionCategoryOf(session) !== 'utility')
  if (project === null) return sessions.filter(visible)
  const row = workspaces.find(item => item.workspaceId === project.workspaceId)
  const ids = new Set(row?.sessionIds ?? [])
  const target = normalizedPath(project.path)
  return sessions.filter((session) => {
    if (!visible(session)) return false
    return ids.has(session.sessionId)
      || (session.cwd !== undefined && normalizedPath(session.cwd) === target)
  })
}

/**
 * 会话是否归入「流程执行记录」组。
 * @param session - 会话摘要。
 * @returns 后台流程会话为 true。
 */
export function isFlowSession(session: SessionSummary): boolean {
  return isFlowPreset(session.agentPreset)
}

/**
 * 首条系统种子是否收起：立项整行隐藏，其它后台角色或模板开头的指令同样收起。
 * @param session - 当前选中的会话摘要；未选中时为 null。
 * @param firstUserText - 首条用户消息正文；没有时为 ''。
 * @returns 需要收起时为 true。
 */
export function seedHiddenOf(session: SessionSummary | null, firstUserText: string): boolean {
  if (session === null) return false
  return isIntakePreset(session.agentPreset)
    || isFlowPreset(session.agentPreset)
    || isFlowSeedText(firstUserText)
}
