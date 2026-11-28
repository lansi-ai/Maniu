/** 对话页会话列表的可见性与分组判定：纯函数，供界面与单测共用。 */

import type { TaskRow } from '../spec/rows.ts'
import type { SessionSummary } from '../store.ts'
import type { ProjectScope, WorkspaceRow } from '../workspace/use-workspaces.ts'
import { currentPresetId, isFlowPreset, isFlowSeedText, isIntakePreset } from '../talents/model.ts'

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

function cleanTitleText(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined
  const trimmed = raw.trim()
  if (trimmed === '') return undefined
  if (/^(?:请检查|请按以下|项目快速启动失败|开始开发任务)/u.test(trimmed)) return undefined
  if (/[A-Za-z]:\\|\/Users\/|\/home\//u.test(trimmed)) return undefined
  return trimmed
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
  const preset = session.agentPreset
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
  const q = query.trim().toLowerCase()
  const buckets = new Map<string, { label: string; items: SessionSummary[] }>()

  for (const session of sessions) {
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
      const hay = `${rawTitle} ${worker.person ?? ''} ${worker.role ?? ''} ${taskLabel}`.toLowerCase()
      if (!hay.includes(q)) continue
    }

    let key: string
    let label: string
    if (mode === 'role') {
      label = worker.role ?? fallbacks.role
      key = `role:${label}`
    } else if (mode === 'person') {
      label = worker.person !== undefined && worker.role !== undefined
        ? `${worker.role} · ${worker.person}`
        : worker.person ?? worker.role ?? fallbacks.person
      key = `person:${label}`
    } else {
      label = taskLabel
      key = `task:${label}`
    }

    const bucket = buckets.get(key)
    if (bucket === undefined) {
      buckets.set(key, { label, items: [session] })
    } else {
      bucket.items.push(session)
    }
  }

  return Array.from(buckets.entries()).map(([key, value]) => ({
    key,
    label: value.label,
    items: value.items,
  }))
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
 * 没有当前项目时只过滤空白壳，保持登录门禁前的列表可用。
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
  const notBlankShell = (session: SessionSummary): boolean =>
    !session.blank || session.sessionId === active
  if (project === null) return sessions.filter(notBlankShell)
  const row = workspaces.find(item => item.workspaceId === project.workspaceId)
  const ids = new Set(row?.sessionIds ?? [])
  const target = normalizedPath(project.path)
  return sessions.filter((session) => {
    if (!notBlankShell(session)) return false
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
