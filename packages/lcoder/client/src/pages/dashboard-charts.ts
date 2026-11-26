/**
 * 总览页图表纯函数数据派生：任务燃尽图、真实进度甘特图、成员负载分布。
 *
 * 全部仅基于 `SpecProjection` 中已有字段（`openedAt`、`closedAt`、`state`、`dependsOn`、`role`）
 * 确定性派生，不编造虚拟截止日期，也不暴露内部英文角色标识。
 */
import type { JobRoleRow, TaskRow } from '../spec/rows.ts'

const DAY_MS = 86_400_000
const MAX_BURNDOWN_DAYS = 30
const MIN_BURNDOWN_DAYS = 5

const BUILTIN_PERSON_MAP: Readonly<Record<string, string>> = {
  'maniu-intake': '子墨',
  'maniu-pm': '文轩',
  'maniu-architect': '明远',
  'maniu-manager': '志远',
  'maniu-prototype': '若汐',
  'maniu-requirement-editor': '安然',
  'maniu-review': '清扬',
  maniu: '天成',
  'maniu-dev': '天成',
  'maniu-git': '守正',
  'maniu-ops': '星河',
  'maniu-scheduler': '知微',
  'maniu-flow': '流云',
}

function toDayKey(date: Date): string {
  const y = String(date.getFullYear())
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function startOfLocalDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate())
}

function parseLocalDay(iso: string | undefined, fallback: Date): Date {
  if (iso === undefined || iso === '') return startOfLocalDay(fallback)
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) return startOfLocalDay(fallback)
  return startOfLocalDay(new Date(ms))
}

function addDays(day: Date, delta: number): Date {
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() + delta)
}

function shortDayLabel(dayKey: string): string {
  return dayKey.slice(5)
}

function splitMemberPersonName(rawName: string): string {
  const trimmed = rawName.trim()
  const sepIndex = Math.max(trimmed.lastIndexOf('-'), trimmed.lastIndexOf('—'))
  if (sepIndex > 0 && sepIndex < trimmed.length - 1) {
    const left = trimmed.slice(0, sepIndex).trim()
    const right = trimmed.slice(sepIndex + 1).trim()
    if (left !== '' && right !== '') return right
  }
  return trimmed
}

/** 燃尽图单个自然日数据点。 */
export interface BurndownPoint {
  readonly dateKey: string
  readonly label: string
  readonly remaining: number
  readonly completed: number
  readonly ideal: number
  readonly isFuture: boolean
}

/** 燃尽图序列。 */
export interface BurndownSeries {
  readonly points: readonly BurndownPoint[]
  readonly maxRemaining: number
  readonly totalTasks: number
  readonly isSingleDay: boolean
}

/**
 * 派生任务燃尽图序列（自然日粒度，最多近 30 天；单日任务至少展开 5 天窗口）。
 * @param tasks - 任务列表。
 * @param now - 当前时刻（测试可注入）。
 * @returns 燃尽图序列与区间极值。
 */
export function buildBurndownSeries(tasks: readonly TaskRow[], now: Date = new Date()): BurndownSeries {
  if (tasks.length === 0) {
    return { points: [], maxRemaining: 0, totalTasks: 0, isSingleDay: false }
  }
  const today = startOfLocalDay(now)
  const parsed = tasks.map((task) => {
    const opened = parseLocalDay(task.openedAt, today)
    const closed = task.state === 'closed' ? parseLocalDay(task.closedAt ?? task.openedAt, today) : null
    return {
      openedMs: opened.getTime(),
      closedMs: closed === null ? null : closed.getTime(),
      state: task.state,
    }
  })

  const firstParsed = parsed[0]
  if (firstParsed === undefined) {
    return { points: [], maxRemaining: 0, totalTasks: 0, isSingleDay: false }
  }
  let earliestMs = firstParsed.openedMs
  for (const item of parsed) {
    if (item.openedMs < earliestMs) earliestMs = item.openedMs
  }
  const earliestDay = new Date(earliestMs)
  const rawSpanDays = Math.max(1, Math.round((today.getTime() - earliestDay.getTime()) / DAY_MS) + 1)
  const isSingleDay = rawSpanDays === 1
  const windowStart = rawSpanDays > MAX_BURNDOWN_DAYS
    ? addDays(today, -(MAX_BURNDOWN_DAYS - 1))
    : earliestDay
  const totalDays = Math.max(MIN_BURNDOWN_DAYS, Math.min(MAX_BURNDOWN_DAYS, rawSpanDays))

  const rawPoints: Omit<BurndownPoint, 'ideal'>[] = []
  let maxRemaining = 0
  for (let i = 0; i < totalDays; i += 1) {
    const day = addDays(windowStart, i)
    const dayMs = day.getTime()
    const isFuture = dayMs > today.getTime()
    let remaining = 0
    let completed = 0
    if (!isFuture) {
      for (const item of parsed) {
        if (item.openedMs > dayMs) continue
        if (item.state === 'closed' && item.closedMs !== null && item.closedMs <= dayMs) {
          completed += 1
        } else {
          remaining += 1
        }
      }
      if (remaining > maxRemaining) maxRemaining = remaining
    }
    const dateKey = toDayKey(day)
    rawPoints.push({
      dateKey,
      label: shortDayLabel(dateKey),
      remaining,
      completed,
      isFuture,
    })
  }

  const denominator = Math.max(1, totalDays - 1)
  const points: BurndownPoint[] = rawPoints.map((pt, index) => ({
    ...pt,
    ideal: Number(((maxRemaining * (denominator - index)) / denominator).toFixed(2)),
  }))

  return {
    points,
    maxRemaining,
    totalTasks: tasks.length,
    isSingleDay,
  }
}

export type GanttFilter = 'all' | 'active'
export type GanttBarKind = 'closed' | 'verifying' | 'implementing' | 'pending'

/** 甘特图单行。 */
export interface GanttRow {
  readonly id: string
  readonly title: string
  readonly state: string
  readonly kind: GanttBarKind
  readonly startKey: string
  readonly endKey: string
  readonly startRatio: number
  readonly widthRatio: number
  readonly endRatio: number
  readonly dependsOn: readonly string[]
}

/** 甘特图依赖连线。 */
export interface GanttDependencyEdge {
  readonly fromId: string
  readonly toId: string
  readonly fromRow: number
  readonly toRow: number
  readonly fromXRatio: number
  readonly toXRatio: number
}

/** 甘特图时间轴刻度。 */
export interface GanttTick {
  readonly ratio: number
  readonly label: string
}

/** 甘特图完整派生数据。 */
export interface GanttData {
  readonly rows: readonly GanttRow[]
  readonly dependencies: readonly GanttDependencyEdge[]
  readonly ticks: readonly GanttTick[]
}

function ganttKindOf(state: string): GanttBarKind {
  if (state === 'closed') return 'closed'
  if (state === 'verifying') return 'verifying'
  if (state === 'implementing') return 'implementing'
  return 'pending'
}

/**
 * 基于真实 `openedAt`、`closedAt`、`state`、`dependsOn` 派生甘特图数据。
 * @param tasks - 任务列表。
 * @param filter - `all` 或 `active`（仅未完成）。
 * @param now - 当前时刻。
 * @returns 甘特图行、依赖连线与时间刻度。
 */
export function buildGanttData(
  tasks: readonly TaskRow[],
  filter: GanttFilter,
  now: Date = new Date(),
): GanttData {
  const filtered = filter === 'active'
    ? tasks.filter(task => task.state !== 'closed')
    : tasks
  if (filtered.length === 0) {
    return { rows: [], dependencies: [], ticks: [] }
  }

  const today = startOfLocalDay(now)
  const prepared = filtered.map((task) => {
    const start = parseLocalDay(task.openedAt, today)
    const rawEnd = task.state === 'closed'
      ? parseLocalDay(task.closedAt ?? task.openedAt, today)
      : today
    const end = rawEnd.getTime() < start.getTime() ? start : rawEnd
    return {
      task,
      startMs: start.getTime(),
      endMs: end.getTime(),
      startKey: toDayKey(start),
      endKey: toDayKey(end),
    }
  }).sort((a, b) => (a.startMs !== b.startMs ? a.startMs - b.startMs : a.task.id.localeCompare(b.task.id)))

  const firstPrepared = prepared[0]
  if (firstPrepared === undefined) {
    return { rows: [], dependencies: [], ticks: [] }
  }
  let minMs = firstPrepared.startMs
  let maxMs = firstPrepared.endMs
  for (const item of prepared) {
    if (item.startMs < minMs) minMs = item.startMs
    if (item.endMs > maxMs) maxMs = item.endMs
  }
  const spanDays = Math.max(1, Math.round((maxMs - minMs) / DAY_MS) + 1)
  const totalMs = spanDays * DAY_MS

  const rows: GanttRow[] = prepared.map((item) => {
    const startRatio = (item.startMs - minMs) / totalMs
    const durationDays = Math.max(1, Math.round((item.endMs - item.startMs) / DAY_MS) + 1)
    const widthRatio = Math.min(1 - startRatio, durationDays / spanDays)
    return {
      id: item.task.id,
      title: item.task.title,
      state: item.task.state,
      kind: ganttKindOf(item.task.state),
      startKey: item.startKey,
      endKey: item.endKey,
      startRatio,
      widthRatio,
      endRatio: startRatio + widthRatio,
      dependsOn: item.task.dependsOn,
    }
  })

  const rowIndexById = new Map<string, number>(rows.map((row, idx) => [row.id, idx]))
  const dependencies: GanttDependencyEdge[] = []
  rows.forEach((row, toRow) => {
    for (const depId of row.dependsOn) {
      const fromRow = rowIndexById.get(depId)
      const from = fromRow === undefined ? undefined : rows[fromRow]
      if (fromRow === undefined || from === undefined) continue
      dependencies.push({
        fromId: depId,
        toId: row.id,
        fromRow,
        toRow,
        fromXRatio: from.endRatio,
        toXRatio: row.startRatio,
      })
    }
  })

  const tickCount = Math.min(5, Math.max(2, spanDays))
  const ticks: GanttTick[] = []
  for (let i = 0; i < tickCount; i += 1) {
    const ratio = i / Math.max(1, tickCount - 1)
    const dayOffset = Math.min(spanDays - 1, Math.round(ratio * (spanDays - 1)))
    const dateKey = toDayKey(addDays(new Date(minMs), dayOffset))
    ticks.push({ ratio: dayOffset / spanDays, label: shortDayLabel(dateKey) })
  }

  return { rows, dependencies, ticks }
}

/** 成员负载分布单行。 */
export interface MemberWorkloadRow {
  readonly memberKey: string
  readonly memberName: string
  readonly pending: number
  readonly implementing: number
  readonly verifying: number
  readonly closed: number
  readonly total: number
  readonly unassigned: boolean
}

function resolveMemberName(
  rawRole: string | undefined,
  roles: readonly JobRoleRow[],
  presetNames: Readonly<Record<string, string>> | undefined,
  unassignedLabel: string,
): { readonly key: string; readonly name: string; readonly unassigned: boolean } {
  const trimmed = rawRole?.trim() ?? ''
  if (trimmed === '') {
    return { key: '__unassigned__', name: unassignedLabel, unassigned: true }
  }
  const cleanId = trimmed.startsWith('preset:') ? trimmed.slice('preset:'.length).trim() : trimmed
  const builtin = BUILTIN_PERSON_MAP[cleanId]
  if (builtin !== undefined) {
    return { key: builtin, name: builtin, unassigned: false }
  }
  const roleRow = roles.find(r => r.id === cleanId || r.id === trimmed)
  if (roleRow !== undefined && roleRow.name.trim() !== '') {
    const person = splitMemberPersonName(roleRow.name)
    return { key: person, name: person, unassigned: false }
  }
  const presetName = presetNames?.[cleanId] ?? presetNames?.[trimmed]
  if (presetName !== undefined && presetName.trim() !== '') {
    const person = splitMemberPersonName(presetName)
    return { key: person, name: person, unassigned: false }
  }
  if (/^[a-z0-9_-]+$/iu.test(cleanId)) {
    const fallback = BUILTIN_PERSON_MAP.maniu ?? '天成'
    return { key: fallback, name: fallback, unassigned: false }
  }
  const person = splitMemberPersonName(cleanId)
  return { key: person, name: person, unassigned: false }
}

/**
 * 按办公室成员人名分组统计各阶段任务数。
 * @param tasks - 任务列表。
 * @param roles - 项目岗位名册。
 * @param presetNames - 内置 preset 显示名映射。
 * @param unassignedLabel - 未指派分组标签。
 * @returns 按任务总数降序排列的成员负载列表（未指派置底）。
 */
export function buildMemberWorkloads(
  tasks: readonly TaskRow[],
  roles: readonly JobRoleRow[],
  presetNames?: Readonly<Record<string, string>>,
  unassignedLabel = '待认领',
): readonly MemberWorkloadRow[] {
  if (tasks.length === 0) return []
  const buckets = new Map<string, {
    memberKey: string
    memberName: string
    pending: number
    implementing: number
    verifying: number
    closed: number
    unassigned: boolean
  }>()

  for (const task of tasks) {
    const member = resolveMemberName(task.role, roles, presetNames, unassignedLabel)
    let bucket = buckets.get(member.key)
    if (bucket === undefined) {
      bucket = {
        memberKey: member.key,
        memberName: member.name,
        pending: 0,
        implementing: 0,
        verifying: 0,
        closed: 0,
        unassigned: member.unassigned,
      }
      buckets.set(member.key, bucket)
    }
    if (task.state === 'closed') bucket.closed += 1
    else if (task.state === 'verifying') bucket.verifying += 1
    else if (task.state === 'implementing') bucket.implementing += 1
    else bucket.pending += 1
  }

  return [...buckets.values()]
    .map(b => ({
      ...b,
      total: b.pending + b.implementing + b.verifying + b.closed,
    }))
    .sort((a, b) => {
      if (a.unassigned !== b.unassigned) return a.unassigned ? 1 : -1
      return b.total - a.total
    })
}
