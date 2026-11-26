/**
 * 任务对象与状态机：状态的唯一写入口。
 *
 * 三条刻意的设计：
 *   1. **转移表是数据，不是 if-else。** 加状态只改表，不改函数。
 *   2. **transition 不改入参，返回新对象。** 隐式改状态是这类系统最常见的漂移来源。
 *   3. **非法转移抛错，不返回 null。** 上层必须显式处理，而不是静默忽略。
 *
 * 状态机只管图：某条边存不存在。「能不能进 contracted」还取决于契约是否签署，
 * 那是谓词（P3）的事，不塞进这里——否则规则和流程会缠死在一起。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'

import { Task, TaskState } from '../schema/spec.js'
import { listFiles, matchPattern } from '../schema/validate.js'

/** 合法转移表。空数组 = 终态。 */
export const TRANSITIONS: Readonly<Record<TaskState, readonly TaskState[]>> = {
  drafting: ['contracted', 'closed'],
  // contracted → drafting：契约作废，需重签
  contracted: ['implementing', 'drafting', 'closed'],
  // implementing → contracted：中途要改契约，必须重签。**不能直接 closed**——
  // 没经过 verifying 就没有证据，收口等于凭空宣布完成。
  implementing: ['verifying', 'contracted'],
  // verifying → implementing：验收不过，退回改
  verifying: ['closed', 'implementing'],
  closed: [],
}

export function canTransition(from: TaskState, to: TaskState): boolean {
  return TRANSITIONS[from].includes(to)
}

export class IllegalTransitionError extends Error {
  constructor(
    readonly taskId: string,
    readonly from: TaskState,
    readonly to: TaskState,
  ) {
    super(`任务 ${taskId} 不允许从 ${from} 迁移到 ${to}`)
    this.name = 'IllegalTransitionError'
  }
}

export interface TaskEvent {
  type: 'task/transition'
  task_id: string
  from: TaskState
  to: TaskState
  at: string
}

export interface TransitionResult {
  task: Task
  event: TaskEvent
}

/**
 * 申请状态转移。返回新任务与一条可写入会话日志的事件。
 * @param at ISO 时间，由调用方给（保持纯函数的可测性）
 */
export function transition(task: Task, to: TaskState, at: string): TransitionResult {
  if (!canTransition(task.state, to)) {
    throw new IllegalTransitionError(task.id, task.state, to)
  }

  return {
    task: {
      ...task,
      state: to,
      closed_at: to === 'closed' ? at : null,
    },
    event: { type: 'task/transition', task_id: task.id, from: task.state, to, at },
  }
}

export interface OpenTaskInput {
  id: string
  title: string
  /** 模型给的原始文本；长度由 `Task` schema 校验。 */
  description?: string
  /** 模型给的原始分类；枚举由 `Task` schema 校验。 */
  category?: string
  /** 模型给的原始变更类型；枚举由 `Task` schema 校验。 */
  change_type?: string
  /** 模型给的原始附件路径；相对、扩展名与数量由 `Task` schema 校验。 */
  attachments?: string[]
  grade: Task['grade']
  rules?: string[]
  scope?: Task['scope']
  evidence_required?: string[]
  /** 出自哪个方案（`P-01`）；省略表示不是拆出来的。 */
  proposal?: string
  /** 出自哪条需求（`REQ-01`）；省略表示没有需求回指。存在性由 `task_draft` 写前校验。 */
  requirement?: string
  /** 归属的轨 id；省略表示还没标轨。存在性由 `task_draft` 写前校验。 */
  track?: string
  /** 前置任务编号；省略即没有依赖。 */
  depends_on?: string[]
  opened_at: string
}

/** 开新任务：一律从 drafting 起。 */
export function openTask(input: OpenTaskInput): Task {
  return Task.parse({
    ...input,
    state: 'drafting',
    closed_at: null,
  })
}

// ── 落盘 ────────────────────────────────────────────────────

/** 任务编号的唯一形态：与规格条目同一套稳定编号（T-01 / DEMO-014）。 */
const TASK_ID = /^[A-Z]+-\d{2,}$/

/**
 * 校验任务编号形态，不合法就抛。
 * @param id - 调用方（模型或 UI）给出的编号。
 * @returns 原样返回校验过的编号。
 */
export function assertTaskId(id: string): string {
  if (!TASK_ID.test(id)) {
    throw new Error(`非法的任务编号：${id}（应形如 T-014）`)
  }
  return id
}

/**
 * 下一个可用的 `T-<序号>` 编号：取现有 T- 编号的最大序号加一，两位起排。
 * 其它前缀（如 `DEMO-01`）不参与计数，示例数据不会挤占正式编号。
 * @param tasks - 规格库里已有的任务。
 * @returns 未被占用的编号。
 */
export function nextTaskId(tasks: readonly Task[]): string {
  let max = 0
  for (const task of tasks) {
    const digits = /^T-(\d+)$/.exec(task.id)?.[1]
    if (digits !== undefined) max = Math.max(max, Number.parseInt(digits, 10))
  }
  return `T-${String(max + 1).padStart(2, '0')}`
}

/**
 * 依赖里写错的编号：任务不存在。
 * @param tasks - 规格库里已有的任务。
 * @param dependsOn - 将要写入的前置编号。
 * @returns 不认识的那些编号；都认识时为空数组。
 */
export function unknownDependencies(tasks: readonly Task[], dependsOn: readonly string[]): string[] {
  const known = new Set(tasks.map(task => task.id))
  return dependsOn.filter(id => !known.has(id))
}

/**
 * 把 `candidateId` 挂上 `dependsOn` 会不会成环。
 *
 * 允许引用还不存在的任务没有意义（读侧只能显示未知任务），所以存在性由调用方先查；
 * 这里只回答图上的问题：沿着已有依赖能不能走回自己。
 * @param tasks - 规格库里已有的任务。
 * @param candidateId - 将要写入的任务编号。
 * @param dependsOn - 它声明的前置。
 * @returns 成环时给出环上的编号（从 candidate 出发、回到 candidate）；否则 undefined。
 */
export function dependencyCycle(
  tasks: readonly Task[],
  candidateId: string,
  dependsOn: readonly string[],
): string[] | undefined {
  // 直接依赖自己是最短的环：一条边的自环，别报成 t → t 两次。
  if (dependsOn.includes(candidateId)) return [candidateId]
  const byId = new Map(tasks.map(task => [task.id, task]))
  const walk = (from: string, path: string[]): string[] | undefined => {
    if (from === candidateId) return [...path, candidateId]
    const task = byId.get(from)
    if (task === undefined) return undefined
    for (const next of task.depends_on) {
      const found = walk(next, [...path, from])
      if (found !== undefined) return found
    }
    return undefined
  }
  for (const dependency of dependsOn) {
    const found = walk(dependency, [candidateId])
    if (found !== undefined) return found
  }
  return undefined
}

/**
 * 标题查重键：空白一律不算差异，比较不区分大小写——中文标题里的空格常常只是
 * 打字噪声，把连续空白换成一个空格仍会判成两个任务。
 */
function titleKey(title: string): string {
  return title.toLowerCase().replace(/\s+/g, '')
}

/** 标题查重范围：同一需求、同一方案，或都没有回指的任务。 */
export type TitleScope =
  | { readonly kind: 'requirement'; readonly id: string }
  | { readonly kind: 'proposal'; readonly id: string }
  | { readonly kind: 'unscoped' }

/**
 * 任务所属的标题查重范围：需求优先，其次方案，都没有就是无回指范围。
 * @param task - 带需求或方案回指的任务，或准备新建任务的回指字段。
 * @returns 这次标题比对的范围。
 */
export function titleScopeOf(task: {
  readonly requirement?: string | undefined
  readonly proposal?: string | undefined
}): TitleScope {
  const requirement = task.requirement?.trim()
  if (requirement !== undefined && requirement !== '') return { kind: 'requirement', id: requirement }
  const proposal = task.proposal?.trim()
  if (proposal !== undefined && proposal !== '') return { kind: 'proposal', id: proposal }
  return { kind: 'unscoped' }
}

function sameScope(a: TitleScope, b: TitleScope): boolean {
  if (a.kind === 'unscoped' || b.kind === 'unscoped') return a.kind === b.kind
  return a.kind === b.kind && a.id === b.id
}

/**
 * 按标题找已存在的任务——立项时同一个诉求写两遍是常见的重复来源。
 *
 * 只在同一需求、同一方案或无回指任务之间比对：不同需求下的同名任务各自要办的事不同，
 * 靠标题折成一条会吞掉另一条需求。
 * @param tasks - 规格库里已有的任务。
 * @param title - 准备新建的标题。
 * @param scope - 新任务回指的需求或方案；两者都没有时用 `titleScopeOf` 的无回指范围。
 * @returns 同范围内命中的既有任务；没有则 undefined。
 */
export function findByTitle(tasks: readonly Task[], title: string, scope: TitleScope): Task | undefined {
  const key = titleKey(title)
  return tasks.find(task => titleKey(task.title) === key && sameScope(titleScopeOf(task), scope))
}

export function taskPath(root: string, id: string): string {
  return join(root, 'tasks', `${id}.yaml`)
}

export function saveTask(root: string, task: Task): string {
  const path = taskPath(root, task.id)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, stringifyYaml(Task.parse(task)), 'utf8')
  return path
}

export function loadTask(root: string, id: string): Task {
  return Task.parse(parseYaml(readFileSync(taskPath(root, id), 'utf8')))
}

export function listTasks(root: string): Task[] {
  return listFiles(root)
    .filter(f => matchPattern('tasks/*.yaml', f))
    .map(f => Task.parse(parseYaml(readFileSync(join(root, f), 'utf8'))))
    .sort((a, b) => a.id.localeCompare(b.id))
}

/**
 * 这条会话该按哪个任务的状态装工具面。
 *
 * 顺序是「会话认领 → 装配层配置」，两档都不命中就返回 undefined：没认领就不按任何任务
 * 装配，由调用方走未归属工具面。看板顺序只说明任务怎么排，不说明会话归谁——需求评审、
 * 立项这类会话本来就没有任务，按第一条任务装配会把它的状态、写入范围与角色上限
 * 借给这条会话，并行的两条会话也会互相顶掉。
 *
 * 会话号在认领的任务里找不到（换机器、删会话、手写台账）时按未认领处理，不报故障
 * 也不改任务状态。
 * @param tasks - 按 id 排序的看板任务，通常来自 `listTasks`。
 * @param sessionId - 当前会话号；无会话（headless、启动自检）时传 undefined。
 * @param configuredId - 装配层 `Config.taskId`，没有配置时传 undefined。
 * @returns 决定工具面的任务；没有认领也没有配置时返回 undefined。
 */
export function pickTaskForSession(
  tasks: readonly Task[],
  sessionId: string | undefined,
  configuredId?: string,
): Task | undefined {
  if (sessionId !== undefined) {
    const claimed = tasks.find(task => task.session === sessionId)
    if (claimed !== undefined) return claimed
  }
  if (configuredId !== undefined) return tasks.find(task => task.id === configuredId)
  return undefined
}
