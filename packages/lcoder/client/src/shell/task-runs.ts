/**
 * 任务执行台账：一轮执行由若干步骤（主编排与子任务）组成，按项目路径持久化最近 200 轮。
 *
 * 侧栏聚合树、编排总览、执行历史页与子窗口面包屑都从同一份记录读取；写入走「读取-修改-写回」，
 * 同一步骤按 stepId 就地更新而不是重复追加。每轮带项目内单调递增的 runSeq 与可复制的 RUN 编号，
 * 同名任务的历史轮次因此可以区分。
 */

import { useCallback, useEffect, useState } from 'react'
import { browserStorage } from '../prefs.ts'
import { normalizedPath } from './session-groups.ts'

/** 单步状态。 */
export type TaskRunStatus = 'pending' | 'running' | 'done' | 'failed'

/** 执行类型；需求评审、改稿、拆分与任务开发分开记账。 */
export type TaskRunKind =
  | 'prototype'
  | 'requirement-review'
  | 'requirement-revise'
  | 'split'
  | 'task-dev'
  | 'task-close'
  | 'custom'

/** 一轮执行消耗的 Token 与估算成本；成本缺省表示该模型没有已知费率。 */
export interface TaskRunUsage {
  readonly inputTokens: number
  readonly cacheReadTokens: number
  readonly outputTokens: number
  readonly costCny?: number | undefined
}

/** 一次执行产出的文件；路径相对仓库根目录。 */
export interface TaskRunArtifact {
  readonly path: string
  readonly sizeBytes?: number | undefined
}

/** 一条执行参数：本轮用了什么范围、模式、配置或操作对象，界面按两列键值展示。 */
export interface TaskRunParam {
  readonly label: string
  readonly value: string
}

/** 编排里的一步：主编排自己的动作，或一个独立的子任务窗口。 */
export interface TaskRunStep {
  readonly stepId: string
  readonly role: 'orchestrator' | 'subtask'
  readonly stageLabel: string
  readonly label: string
  readonly description?: string | undefined
  readonly sessionId?: string | undefined
  readonly status: TaskRunStatus
  readonly startedAt?: number | undefined
  readonly durationMs?: number | undefined
  readonly usage?: TaskRunUsage | undefined
  /** 该步失败时的具体卡点；本轮诊断缺省时用最后一条非空值。 */
  readonly errorSummary?: string | undefined
}

/** 一轮完整执行。 */
export interface TaskRunRecord {
  readonly runId: string
  /** 项目内单调递增的执行序号；旧记录在读取时补发。 */
  readonly runSeq: number
  /** 供界面与复制使用的稳定编号，例如 `RUN-042`。 */
  readonly displayId: string
  readonly kind: TaskRunKind
  readonly title: string
  readonly agentPreset: string
  readonly requirementId?: string | undefined
  readonly requirementLabel?: string | undefined
  /** 聚合维度：需求编号、任务编号或 `general`。 */
  readonly taskKey: string
  /** 聚合维度的人话标题；缺省时由 taskKey 与需求标题推导。 */
  readonly taskLabel?: string | undefined
  readonly worker?: string | undefined
  readonly model?: string | undefined
  readonly createdAt: number
  readonly startedAt: number
  readonly endedAt?: number | undefined
  readonly durationMs?: number | undefined
  readonly usage?: TaskRunUsage | undefined
  readonly summary?: string | undefined
  readonly diagnostic?: string | undefined
  readonly artifacts?: readonly TaskRunArtifact[] | undefined
  /** 本轮的执行参数：生成范围、操作类型、需求编号等；界面按两列键值展示。 */
  readonly params?: readonly TaskRunParam[] | undefined
  /** 用户已忽略这条异常：不进「需处理」计数与筛选，历史与统计照常保留。 */
  readonly dismissed?: boolean | undefined
  readonly steps: readonly TaskRunStep[]
}

/** 执行历史页要展示的会话信号：模型与 Token 占用。 */
export interface TaskRunSessionSignal {
  readonly model?: string | undefined
  readonly usage?: TaskRunUsage | undefined
}

/** 登记新步骤时的完整字段；缺省状态为等待中。 */
export interface TaskRunStepInput {
  readonly stepId: string
  readonly role: TaskRunStep['role']
  readonly stageLabel: string
  readonly label: string
  readonly description?: string | undefined
  readonly sessionId?: string | undefined
  readonly status?: TaskRunStatus | undefined
  readonly startedAt?: number | undefined
  readonly durationMs?: number | undefined
  readonly usage?: TaskRunUsage | undefined
  readonly errorSummary?: string | undefined
}

/** 更新已有步骤的增量字段；`errorSummary: null` 表示清除该步的过期错误。 */
export type TaskRunStepPatch = Omit<Partial<Omit<TaskRunStepInput, 'stepId'>>, 'errorSummary'> & {
  readonly errorSummary?: string | null | undefined
}

/** 新建一轮执行的输入。 */
export interface CreateTaskRunInput {
  readonly projectPath: string | null
  readonly kind: TaskRunKind
  readonly title: string
  readonly agentPreset: string
  readonly requirementId?: string | undefined
  readonly requirementLabel?: string | undefined
  readonly taskKey?: string | undefined
  readonly taskLabel?: string | undefined
  readonly worker?: string | undefined
  readonly model?: string | undefined
  readonly createdAt?: number | undefined
  readonly startedAt?: number | undefined
  readonly runId?: string | undefined
  readonly summary?: string | undefined
  readonly artifacts?: readonly TaskRunArtifact[] | undefined
  readonly params?: readonly TaskRunParam[] | undefined
  readonly steps?: readonly TaskRunStepInput[] | undefined
}

/** 收口一轮执行时补写的终态字段。 */
export interface FinishTaskRunInput {
  readonly endedAt?: number | undefined
  readonly durationMs?: number | undefined
  readonly model?: string | undefined
  readonly worker?: string | undefined
  readonly usage?: TaskRunUsage | undefined
  readonly summary?: string | undefined
  readonly diagnostic?: string | undefined
  readonly artifacts?: readonly TaskRunArtifact[] | undefined
  readonly params?: readonly TaskRunParam[] | undefined
}

/** 某一轮执行的进度摘要。 */
export interface TaskRunSummary {
  readonly total: number
  readonly done: number
  readonly failed: number
  readonly running: number
  readonly pending: number
  /** 已完成步数占比，取整到 0–100。 */
  readonly percent: number
  /** 整轮状态：运行优先，其次有失败，全完成才算完成；已忽略的轮次仍保留真实状态，靠 {@link dismissed} 区分。 */
  readonly status: TaskRunStatus
  /** 用户是否已忽略这条异常。 */
  readonly dismissed: boolean
}

/** 会话归属查询结果：命中的一轮、所在步骤与步骤序号。 */
export interface TaskRunMatch {
  readonly run: TaskRunRecord
  readonly step: TaskRunStep
  readonly stepIndex: number
}

/** 执行历史的状态筛选。 */
export type TaskRunStatusFilter = 'all' | 'running' | 'done' | 'failed'

/** 执行历史的聚合维度。 */
export type TaskRunGroupMode = 'task' | 'kind' | 'flat'

/** 执行历史的排序字段与方向。 */
export type TaskRunSortKey = 'id' | 'startedAt' | 'durationMs' | 'costCny'
export type TaskRunSortDirection = 'asc' | 'desc'

/** 一个聚合分组及其汇总。 */
export interface TaskRunGroup {
  readonly key: string
  readonly label: string
  readonly runs: readonly TaskRunRecord[]
  readonly durationMs: number
  readonly usage: TaskRunUsage
  readonly costCny?: number | undefined
}

/** CSV 导出的一列：表头与取值都由调用方本地化。 */
export interface TaskRunCsvColumn {
  readonly header: string
  readonly value: (run: TaskRunRecord) => string | number | undefined
}

/** 每个项目保留的最近轮数。 */
export const MAX_TASK_RUNS = 200

/** 原型产物在 `.spec` 下的根目录；外壳与分片都落在这里。 */
const PROTOTYPE_PORTAL_ROOT = '.spec/prototypes/__project__/portals'

/** 编号前缀与最小位宽；超过三位自然加长。 */
export const TASK_RUN_ID_PREFIX = 'RUN-'
const ID_PAD = 3

const STORAGE_PREFIX = 'lcoder.task-runs.'
const STATUSES: readonly TaskRunStatus[] = ['pending', 'running', 'done', 'failed']
const KINDS: readonly TaskRunKind[] = [
  'prototype', 'requirement-review', 'requirement-revise', 'split', 'task-dev', 'task-close', 'custom',
]

/** 没有项目时的内存账本：不写磁盘，避免切换项目后串账。 */
let memoryLedger: { nextSeq: number; runs: readonly TaskRunRecord[] } = { nextSeq: 1, runs: [] }
const listeners = new Set<() => void>()

/** 模型费率按每百万 Token 的估算价；只用于界面成本，不参与计费。 */
interface ModelRate {
  readonly match: RegExp
  readonly input: number
  readonly cacheRead: number
  readonly output: number
}

const MODEL_RATES: readonly ModelRate[] = [
  { match: /free/iu, input: 0, cacheRead: 0, output: 0 },
  { match: /(?:deepseek|ds)-(?:flash|chat)/iu, input: 1, cacheRead: 0.2, output: 4 },
  { match: /deepseek/iu, input: 4, cacheRead: 1, output: 16 },
  { match: /(?:hy|hunyuan)/iu, input: 2, cacheRead: 0.5, output: 8 },
]

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function statusOf(value: unknown): TaskRunStatus {
  return STATUSES.find(status => status === value) ?? 'pending'
}

function kindOf(value: unknown): TaskRunKind {
  return KINDS.find(kind => kind === value) ?? 'custom'
}

function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function usageOf(value: unknown): TaskRunUsage | undefined {
  if (!isRecord(value)) return undefined
  const inputTokens = numberOrUndefined(value.inputTokens)
  const cacheReadTokens = numberOrUndefined(value.cacheReadTokens)
  const outputTokens = numberOrUndefined(value.outputTokens)
  if (inputTokens === undefined && cacheReadTokens === undefined && outputTokens === undefined) return undefined
  const costCny = numberOrUndefined(value.costCny)
  return {
    inputTokens: inputTokens ?? 0,
    cacheReadTokens: cacheReadTokens ?? 0,
    outputTokens: outputTokens ?? 0,
    ...(costCny === undefined ? {} : { costCny }),
  }
}

function artifactsOf(value: unknown): readonly TaskRunArtifact[] | undefined {
  if (!Array.isArray(value)) return undefined
  const artifacts = value.flatMap((entry) => {
    if (!isRecord(entry) || typeof entry.path !== 'string' || entry.path === '') return []
    const sizeBytes = numberOrUndefined(entry.sizeBytes)
    return [{ path: entry.path, ...(sizeBytes === undefined ? {} : { sizeBytes }) }]
  })
  return artifacts.length === 0 ? undefined : artifacts
}

function paramsOf(value: unknown): readonly TaskRunParam[] | undefined {
  if (!Array.isArray(value)) return undefined
  const params = value.flatMap((entry) => {
    if (!isRecord(entry) || typeof entry.label !== 'string' || entry.label === '') return []
    if (typeof entry.value !== 'string' || entry.value === '') return []
    return [{ label: entry.label, value: entry.value }]
  })
  return params.length === 0 ? undefined : params
}

function stepOf(value: unknown): TaskRunStep | undefined {
  if (!isRecord(value) || typeof value.stepId !== 'string' || value.stepId === '') return undefined
  return {
    stepId: value.stepId,
    role: value.role === 'orchestrator' ? 'orchestrator' : 'subtask',
    stageLabel: typeof value.stageLabel === 'string' ? value.stageLabel : '',
    label: typeof value.label === 'string' && value.label !== '' ? value.label : value.stepId,
    description: typeof value.description === 'string' ? value.description : undefined,
    sessionId: typeof value.sessionId === 'string' ? value.sessionId : undefined,
    status: statusOf(value.status),
    startedAt: numberOrUndefined(value.startedAt),
    durationMs: numberOrUndefined(value.durationMs),
    usage: usageOf(value.usage),
    errorSummary: typeof value.errorSummary === 'string' && value.errorSummary !== '' ? value.errorSummary : undefined,
  }
}

function displayIdOf(seq: number): string {
  return `${TASK_RUN_ID_PREFIX}${String(seq).padStart(ID_PAD, '0')}`
}

/** 全部步骤都已落终态；此时整轮不再推进。 */
function stepsTerminal(steps: readonly TaskRunStep[]): boolean {
  return steps.length > 0 && steps.every(step => step.status === 'done' || step.status === 'failed')
}

/**
 * 补齐一轮的结束时刻与耗时。
 *
 * 旧记录可能已全部完成却没有 `endedAt` / `durationMs`：此时按子步骤耗时之和汇总，
 * 并用最后一步的 `startedAt + durationMs` 反推结束时刻；绝不拿当前时间减开始时间，
 * 否则历史页的耗时会在每次读取时继续变大。
 * @param steps - 已解析的步骤。
 * @param startedAt - 整轮开始时刻。
 * @param endedAt - 记录里的结束时刻；可选。
 * @param explicitDuration - 记录里的显式耗时；可选。
 * @returns 补齐后的结束时刻与耗时。
 */
function runTiming(
  steps: readonly TaskRunStep[],
  startedAt: number,
  endedAt: number | undefined,
  explicitDuration: number | undefined,
): { readonly endedAt: number | undefined; readonly durationMs: number | undefined } {
  const terminal = stepsTerminal(steps)
  const stepSum = steps.reduce((total, step) => total + (step.durationMs ?? 0), 0)
  const lastStepEnd = steps.reduce((latest, step) => (
    step.startedAt === undefined || step.durationMs === undefined
      ? latest
      : Math.max(latest, step.startedAt + step.durationMs)
  ), 0)
  const resolvedEndedAt = endedAt ?? (terminal && lastStepEnd > 0 ? lastStepEnd : undefined)
  const durationMs = explicitDuration
    ?? (endedAt === undefined
      ? (terminal && stepSum > 0 ? stepSum : undefined)
      : Math.max(0, endedAt - startedAt))
  return { endedAt: resolvedEndedAt, durationMs }
}

function runOf(value: unknown): Omit<TaskRunRecord, 'runSeq' | 'displayId'> & {
  readonly runSeq?: number | undefined
  readonly displayId?: string | undefined
} | undefined {
  if (!isRecord(value)) return undefined
  if (typeof value.runId !== 'string' || value.runId === '') return undefined
  if (typeof value.title !== 'string' || typeof value.agentPreset !== 'string') return undefined
  if (typeof value.createdAt !== 'number') return undefined
  const steps = Array.isArray(value.steps)
    ? value.steps.flatMap(step => stepOf(step) ?? [])
    : []
  const requirementId = typeof value.requirementId === 'string' ? value.requirementId : undefined
  const requirementLabel = typeof value.requirementLabel === 'string' ? value.requirementLabel : undefined
  const taskKey = typeof value.taskKey === 'string' && value.taskKey !== ''
    ? value.taskKey
    : requirementId ?? 'general'
  const startedAt = numberOrUndefined(value.startedAt) ?? value.createdAt
  const timing = runTiming(
    steps,
    startedAt,
    numberOrUndefined(value.endedAt),
    numberOrUndefined(value.durationMs),
  )
  return {
    runId: value.runId,
    runSeq: numberOrUndefined(value.runSeq),
    displayId: typeof value.displayId === 'string' && value.displayId !== '' ? value.displayId : undefined,
    kind: kindOf(value.kind),
    title: value.title,
    agentPreset: value.agentPreset,
    requirementId,
    requirementLabel,
    taskKey,
    taskLabel: typeof value.taskLabel === 'string' ? value.taskLabel : requirementLabel,
    worker: typeof value.worker === 'string' && value.worker !== '' ? value.worker : undefined,
    model: typeof value.model === 'string' && value.model !== '' ? value.model : undefined,
    createdAt: value.createdAt,
    startedAt,
    endedAt: timing.endedAt,
    durationMs: timing.durationMs,
    usage: usageOf(value.usage),
    summary: typeof value.summary === 'string' && value.summary !== '' ? value.summary : undefined,
    diagnostic: typeof value.diagnostic === 'string' && value.diagnostic !== '' ? value.diagnostic : undefined,
    artifacts: artifactsOf(value.artifacts),
    params: paramsOf(value.params),
    ...(value.dismissed === true ? { dismissed: true } : {}),
    steps,
  }
}

function assignIdentity(
  runs: ReturnType<typeof runOf>[],
  storedNextSeq: number,
): { runs: TaskRunRecord[]; nextSeq: number } {
  const known = runs.flatMap(run => run === undefined || run.runSeq === undefined ? [] : [run.runSeq])
  let next = Math.max(storedNextSeq, 1, ...known.map(seq => seq + 1))
  // 旧版记录缺编号：按发起时间从早到晚补发，保证同一份账本每次读到的编号一致。
  const legacy = runs
    .filter((run): run is NonNullable<ReturnType<typeof runOf>> => run !== undefined && run.runSeq === undefined)
    .sort((left, right) => left.createdAt - right.createdAt)
  const assigned = new Map<string, number>()
  for (const run of legacy) {
    assigned.set(run.runId, next)
    next += 1
  }
  const result = runs.flatMap((run): TaskRunRecord[] => {
    if (run === undefined) return []
    const runSeq = run.runSeq ?? assigned.get(run.runId) ?? next
    return [{
      ...run,
      runSeq,
      displayId: run.displayId ?? displayIdOf(runSeq),
    }]
  })
  return { runs: result, nextSeq: Math.max(next, ...result.map(run => run.runSeq + 1)) }
}

function storageKeyOf(projectPath: string | null): string | null {
  return projectPath === null ? null : `${STORAGE_PREFIX}${normalizedPath(projectPath)}`
}

/** 读出一份账本；没有项目时读内存账本。 */
function readLedger(projectPath: string | null): { runs: TaskRunRecord[]; nextSeq: number } {
  if (projectPath === null) {
    return assignIdentity([...memoryLedger.runs], memoryLedger.nextSeq)
  }
  const key = storageKeyOf(projectPath)
  if (key === null) return { runs: [], nextSeq: 1 }
  try {
    const raw = browserStorage()?.getItem(key)
    if (raw === null || raw === undefined) return { runs: [], nextSeq: 1 }
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed) || !Array.isArray(parsed.runs)) return { runs: [], nextSeq: 1 }
    const nextSeq = numberOrUndefined(parsed.nextSeq) ?? 1
    const runs = assignIdentity(parsed.runs.map(run => runOf(run)), nextSeq)
    return runs
  } catch {
    // 坏数据或存储不可用时按空账本处理，界面回到「暂无编排」。
    return { runs: [], nextSeq: 1 }
  }
}

function newerFirst(left: TaskRunRecord, right: TaskRunRecord): number {
  return right.startedAt - left.startedAt || right.runSeq - left.runSeq
}

function notify(): void {
  for (const listener of listeners) listener()
}

/** 写回并按发起时间倒序保留最近 200 轮；序号水位一并持久化。 */
function writeLedger(
  projectPath: string | null,
  runs: readonly TaskRunRecord[],
  nextSeq: number,
): void {
  const capped = [...runs].sort(newerFirst).slice(0, MAX_TASK_RUNS)
  const watermark = Math.max(nextSeq, 1, ...capped.map(run => run.runSeq + 1))
  if (projectPath === null) {
    memoryLedger = { nextSeq: watermark, runs: capped }
    notify()
    return
  }
  try {
    browserStorage()?.setItem(storageKeyOf(projectPath) ?? '', JSON.stringify({
      version: 2,
      nextSeq: watermark,
      runs: capped,
    }))
  } catch {
    // 配额满或被禁用时保留本次内存结果，下次读取回落到已落盘内容。
  }
  notify()
}

/**
 * 读取一个项目的执行台账。
 * @param projectPath - 项目根目录；null 时返回内存账本。
 * @returns 按发起时间倒序的轮次。
 */
export function listTaskRuns(projectPath: string | null): readonly TaskRunRecord[] {
  return readLedger(projectPath).runs.sort(newerFirst).slice(0, MAX_TASK_RUNS)
}

/**
 * 订阅执行台账变化。
 * @param listener - 记录写入后触发的回调。
 * @returns 取消订阅。
 */
export function subscribeTaskRuns(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function stepFromInput(input: TaskRunStepInput): TaskRunStep {
  return {
    stepId: input.stepId,
    role: input.role,
    stageLabel: input.stageLabel,
    label: input.label,
    description: input.description,
    sessionId: input.sessionId,
    status: input.status ?? 'pending',
    startedAt: input.startedAt,
    durationMs: input.durationMs,
    usage: input.usage,
    errorSummary: input.errorSummary,
  }
}

/** 同 stepId 合并而不是追加；未给出的字段保留已有值。 */
function mergeStep(step: TaskRunStep, input: TaskRunStepInput): TaskRunStep {
  return {
    stepId: step.stepId,
    role: input.role,
    stageLabel: input.stageLabel,
    label: input.label,
    description: input.description ?? step.description,
    sessionId: input.sessionId ?? step.sessionId,
    status: input.status ?? step.status,
    startedAt: input.startedAt ?? step.startedAt,
    durationMs: input.durationMs ?? step.durationMs,
    usage: input.usage ?? step.usage,
    errorSummary: input.errorSummary ?? step.errorSummary,
  }
}

/** 把一批步骤并入已有列表：同 stepId 就地合并，其余按顺序追加。 */
function mergeSteps(steps: readonly TaskRunStep[], inputs: readonly TaskRunStepInput[]): TaskRunStep[] {
  const next = [...steps]
  for (const input of inputs) {
    const existing = next.findIndex(item => item.stepId === input.stepId)
    const current = existing < 0 ? undefined : next[existing]
    if (current === undefined) next.push(stepFromInput(input))
    else next[existing] = mergeStep(current, input)
  }
  return next
}

/**
 * 新建一轮执行并写回项目台账。
 * @param input - 轮次元数据与首步。
 * @returns 新写入的记录。
 */
export function createTaskRun(input: CreateTaskRunInput): TaskRunRecord {
  const ledger = readLedger(input.projectPath)
  const createdAt = input.createdAt ?? Date.now()
  const runSeq = Math.max(ledger.nextSeq, 1, ...ledger.runs.map(run => run.runSeq + 1))
  const requirementLabel = input.requirementLabel
  const run: TaskRunRecord = {
    runId: input.runId ?? `run-${createdAt.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    runSeq,
    displayId: displayIdOf(runSeq),
    kind: input.kind,
    title: input.title,
    agentPreset: input.agentPreset,
    requirementId: input.requirementId,
    requirementLabel,
    taskKey: input.taskKey ?? input.requirementId ?? 'general',
    taskLabel: input.taskLabel ?? requirementLabel,
    worker: input.worker,
    model: input.model,
    createdAt,
    startedAt: input.startedAt ?? createdAt,
    summary: input.summary,
    artifacts: input.artifacts,
    params: input.params,
    steps: mergeSteps([], input.steps ?? []),
  }
  writeLedger(input.projectPath, [run, ...ledger.runs], runSeq + 1)
  return run
}

/**
 * 追加整批步骤；同 stepId 的步骤就地合并不重复登记。
 * @param projectPath - 项目根目录；null 时写内存账本。
 * @param runId - 目标轮次。
 * @param steps - 要登记的步骤。
 * @returns 更新后的轮次；轮次不存在时为 null。
 */
export function appendRunSteps(
  projectPath: string | null,
  runId: string,
  steps: readonly TaskRunStepInput[],
): TaskRunRecord | null {
  const ledger = readLedger(projectPath)
  const index = ledger.runs.findIndex(run => run.runId === runId)
  const run = ledger.runs[index]
  if (run === undefined) return null
  const next: TaskRunRecord = { ...run, steps: mergeSteps(run.steps, steps) }
  writeLedger(projectPath, [...ledger.runs.slice(0, index), next, ...ledger.runs.slice(index + 1)], ledger.nextSeq)
  return next
}

function applyPatch(step: TaskRunStep, patch: TaskRunStepPatch, now: number): TaskRunStep {
  const status = patch.status ?? step.status
  const restarted = patch.status === 'running'
  // 切回运行中就开始新的一段计时；之前累计的耗时留在 durationMs 里，结束时再相加。
  const startedAt = patch.startedAt ?? (restarted ? now : step.startedAt)
  const ending = (status === 'done' || status === 'failed')
    && patch.status !== undefined
    && patch.durationMs === undefined
  return {
    stepId: step.stepId,
    role: patch.role ?? step.role,
    stageLabel: patch.stageLabel ?? step.stageLabel,
    label: patch.label ?? step.label,
    description: patch.description ?? step.description,
    sessionId: patch.sessionId ?? step.sessionId,
    status,
    startedAt,
    durationMs: patch.durationMs
      ?? (ending && startedAt !== undefined
        ? (step.durationMs ?? 0) + Math.max(0, now - startedAt)
        : step.durationMs),
    usage: patch.usage ?? step.usage,
    errorSummary: patch.errorSummary === null ? undefined : (patch.errorSummary ?? step.errorSummary),
  }
}

/**
 * 更新一轮里的某一步；进入完成或失败且已有开始时刻时自动补齐耗时。
 * @param projectPath - 项目根目录；null 时写内存账本。
 * @param runId - 目标轮次。
 * @param stepId - 目标步骤。
 * @param patch - 增量字段。
 * @returns 更新后的轮次；轮次或步骤不存在时为 null。
 */
export function updateRunStep(
  projectPath: string | null,
  runId: string,
  stepId: string,
  patch: TaskRunStepPatch,
): TaskRunRecord | null {
  const ledger = readLedger(projectPath)
  const index = ledger.runs.findIndex(run => run.runId === runId)
  const run = ledger.runs[index]
  if (run === undefined) return null
  const stepIndex = run.steps.findIndex(step => step.stepId === stepId)
  const step = run.steps[stepIndex]
  if (step === undefined) return null
  const nextSteps = [...run.steps]
  nextSteps[stepIndex] = applyPatch(step, patch, Date.now())
  // 切回运行中就是新的一段执行：清掉上一次收口留下的结束时刻与总耗时，耗时才重新走起来。
  const restart = patch.status === 'running'
  const next: TaskRunRecord = {
    ...run,
    steps: nextSteps,
    ...(restart ? { endedAt: undefined, durationMs: undefined, dismissed: undefined } : {}),
  }
  writeLedger(projectPath, [...ledger.runs.slice(0, index), next, ...ledger.runs.slice(index + 1)], ledger.nextSeq)
  return next
}

/**
 * 补写一轮的模型：页面在建记录之后拿到首个会话时立即调用。
 * @param projectPath - 项目根目录；null 时写内存账本。
 * @param runId - 目标轮次。
 * @param model - 会话模型标识；空串不写。
 * @returns 更新后的轮次；轮次不存在时为 null。
 */
export function setTaskRunModel(projectPath: string | null, runId: string, model: string): TaskRunRecord | null {
  const trimmed = model.trim()
  if (trimmed === '') return null
  const ledger = readLedger(projectPath)
  const index = ledger.runs.findIndex(run => run.runId === runId)
  const run = ledger.runs[index]
  if (run === undefined) return null
  if (run.model === trimmed) return run
  const next: TaskRunRecord = { ...run, model: trimmed }
  writeLedger(projectPath, [...ledger.runs.slice(0, index), next, ...ledger.runs.slice(index + 1)], ledger.nextSeq)
  return next
}

/**
 * 把一轮执行收口：补结束时刻、耗时、模型、诊断、摘要、产出文件与整轮 Token 汇总。
 * @param projectPath - 项目根目录；null 时写内存账本。
 * @param runId - 目标轮次。
 * @param input - 终态字段；usage 缺省时从各步汇总。
 * @returns 更新后的轮次；轮次不存在时为 null。
 */
export function finishTaskRun(
  projectPath: string | null,
  runId: string,
  input: FinishTaskRunInput = {},
): TaskRunRecord | null {
  const ledger = readLedger(projectPath)
  const index = ledger.runs.findIndex(run => run.runId === runId)
  const run = ledger.runs[index]
  if (run === undefined) return null
  const endedAt = input.endedAt ?? Date.now()
  const usage = input.usage ?? aggregateRunUsage(run)
  const next: TaskRunRecord = {
    ...run,
    model: input.model ?? run.model,
    worker: input.worker ?? run.worker,
    endedAt,
    durationMs: input.durationMs ?? Math.max(0, endedAt - run.startedAt),
    usage: usageHasTokens(usage) ? usage : run.usage,
    summary: input.summary ?? run.summary,
    diagnostic: input.diagnostic ?? run.diagnostic ?? lastErrorSummary(run),
    artifacts: input.artifacts ?? run.artifacts,
    params: input.params ?? run.params,
  }
  writeLedger(projectPath, [...ledger.runs.slice(0, index), next, ...ledger.runs.slice(index + 1)], ledger.nextSeq)
  return next
}

/**
 * 按各步骤当前状态重算一轮执行。
 *
 * 全部步骤完成时落下结束时刻并清除过期诊断；仍有失败步骤时保持失败并取最后一条步骤诊断；
 * 仍有等待步骤时清空诊断，由历史页提示可继续。总状态与 `summarizeTaskRun` 一致。
 * @param projectPath - 项目根目录；null 时写内存账本。
 * @param runId - 目标轮次。
 * @returns 更新后的轮次；轮次不存在时为 null。
 */
export function reconcileRunStatus(projectPath: string | null, runId: string): TaskRunRecord | null {
  const ledger = readLedger(projectPath)
  const index = ledger.runs.findIndex(run => run.runId === runId)
  const run = ledger.runs[index]
  if (run === undefined) return null
  const status = summarizeTaskRun(run).status
  const terminal = status === 'done' || status === 'failed'
  const lastStepEnd = run.steps.reduce((latest, step) => (
    step.startedAt === undefined || step.durationMs === undefined
      ? latest
      : Math.max(latest, step.startedAt + step.durationMs)
  ), 0)
  const endedAt = terminal
    ? (lastStepEnd > 0 ? lastStepEnd : (run.endedAt ?? Date.now()))
    : undefined
  const usage = aggregateRunUsage(run)
  const next: TaskRunRecord = {
    ...run,
    endedAt,
    durationMs: endedAt === undefined ? undefined : Math.max(0, endedAt - run.startedAt),
    usage: usageHasTokens(usage) ? usage : run.usage,
    diagnostic: status === 'failed' ? (lastErrorSummary(run) ?? run.diagnostic) : undefined,
  }
  writeLedger(projectPath, [...ledger.runs.slice(0, index), next, ...ledger.runs.slice(index + 1)], ledger.nextSeq)
  return next
}

/**
 * 忽略或恢复一条执行的异常提示：忽略后不再进「需处理」计数与筛选，历史与统计照常保留。
 * @param projectPath - 项目根目录；null 时写内存账本。
 * @param runId - 目标轮次。
 * @param dismissed - true 标记忽略；false 恢复提醒。
 * @returns 更新后的轮次；轮次不存在时为 null。
 */
export function dismissTaskRun(
  projectPath: string | null,
  runId: string,
  dismissed = true,
): TaskRunRecord | null {
  const ledger = readLedger(projectPath)
  const index = ledger.runs.findIndex(run => run.runId === runId)
  const run = ledger.runs[index]
  if (run === undefined) return null
  const next: TaskRunRecord = { ...run, dismissed }
  writeLedger(projectPath, [...ledger.runs.slice(0, index), next, ...ledger.runs.slice(index + 1)], ledger.nextSeq)
  return next
}

function usageHasTokens(usage: TaskRunUsage | undefined): usage is TaskRunUsage {
  return usage !== undefined && (usage.inputTokens > 0 || usage.cacheReadTokens > 0 || usage.outputTokens > 0)
}

function lastErrorSummary(run: TaskRunRecord): string | undefined {
  return [...run.steps].reverse().find(step => step.errorSummary !== undefined)?.errorSummary
}

/**
 * 汇总一轮的 Token 与估算成本：步骤用量之和；没有步骤用量时退回整轮用量。
 * 任何有量步骤缺成本时整轮成本记为未知（undefined），避免把「—」算成 ¥0.00。
 * @param run - 一轮执行。
 * @returns 汇总用量；没有任何用量时三个 Token 数都是 0，且不带成本。
 */
export function aggregateRunUsage(run: TaskRunRecord): TaskRunUsage {
  let inputTokens = 0
  let cacheReadTokens = 0
  let outputTokens = 0
  let cost: number | undefined = 0
  let counted = false
  for (const step of run.steps) {
    if (step.usage === undefined) continue
    counted = true
    inputTokens += step.usage.inputTokens
    cacheReadTokens += step.usage.cacheReadTokens
    outputTokens += step.usage.outputTokens
    const stepCost = step.usage.costCny ?? estimateRunCostCny(run.model, step.usage)
    if (stepCost === undefined) cost = undefined
    else if (cost !== undefined) cost += stepCost
  }
  if (!counted) {
    if (run.usage === undefined) return { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 }
    const derived = run.usage.costCny ?? estimateRunCostCny(run.model, run.usage)
    return { ...run.usage, ...(derived === undefined ? {} : { costCny: derived }) }
  }
  return {
    inputTokens,
    cacheReadTokens,
    outputTokens,
    ...(cost === undefined ? {} : { costCny: Math.round(cost * 100) / 100 }),
  }
}

/**
 * 按模型估算一次用量的人民币成本。
 * @param model - 会话模型标识；免费路由含 `free`，未知模型返回 undefined。
 * @param usage - 输入、缓存命中与输出 Token。
 * @returns 估算成本；没有已知费率时为 undefined，免费路由为 0。
 */
export function estimateRunCostCny(model: string | undefined, usage: TaskRunUsage): number | undefined {
  if (model === undefined || model.trim() === '') return undefined
  const rate = MODEL_RATES.find(item => item.match.test(model))
  if (rate === undefined) return undefined
  const cost = (usage.inputTokens * rate.input
    + usage.cacheReadTokens * rate.cacheRead
    + usage.outputTokens * rate.output) / 1_000_000
  return Math.round(cost * 100) / 100
}

/**
 * 一轮执行的展示状态：与步骤进度一致，历史页与侧栏共用。
 * @param run - 一轮执行。
 * @returns 运行中、已完成、需处理或等待中。
 */
export function taskRunStatus(run: TaskRunRecord): TaskRunStatus {
  return summarizeTaskRun(run).status
}

/**
 * 本轮执行第一个已绑定会话的步骤；历史页据此打开对话与修复动作。
 * @param run - 一轮执行。
 * @returns 首个带 sessionId 的步骤或 undefined。
 */
export function primarySessionOf(run: TaskRunRecord): TaskRunStep | undefined {
  return run.steps.find(step => step.sessionId !== undefined)
}

/**
 * 在已加载的轮次里找出某个会话所属的步骤。
 * @param runs - 当前项目的编排轮次。
 * @param sessionId - 子窗口会话号。
 * @returns 命中的轮次、步骤与序号；没有归属时为 null。
 */
export function matchRunSession(runs: readonly TaskRunRecord[], sessionId: string): TaskRunMatch | null {
  for (const run of runs) {
    const stepIndex = run.steps.findIndex(step => step.sessionId === sessionId)
    const step = run.steps[stepIndex]
    if (step !== undefined) return { run, step, stepIndex }
  }
  return null
}

/**
 * 找出某个会话所属的编排轮次与步骤。
 * @param projectPath - 项目根目录；null 时查内存账本。
 * @param sessionId - 子窗口会话号。
 * @returns 命中的轮次、步骤与序号；没有归属时为 null。
 */
export function findRunBySessionId(projectPath: string | null, sessionId: string): TaskRunMatch | null {
  return matchRunSession(readLedger(projectPath).runs.sort(newerFirst), sessionId)
}

/**
 * 汇总一轮编排的进度。
 * @param run - 一轮编排。
 * @returns 各状态计数、完成占比与整轮状态。
 */
export function summarizeTaskRun(run: TaskRunRecord): TaskRunSummary {
  const total = run.steps.length
  const done = run.steps.filter(step => step.status === 'done').length
  const failed = run.steps.filter(step => step.status === 'failed').length
  const running = run.steps.filter(step => step.status === 'running').length
  const pending = total - done - failed - running
  const dismissed = run.dismissed === true
  const status: TaskRunStatus = running > 0
    ? 'running'
    : failed > 0
      ? 'failed'
      : total > 0 && done === total ? 'done' : 'pending'
  return {
    total,
    done,
    failed,
    running,
    pending,
    percent: total === 0 ? 0 : Math.round((done / total) * 100),
    status,
    dismissed,
  }
}

/**
 * 半路停住的轮次：前面已有完成步骤，后面还排着没启动的步骤。
 * 与刚排队、一步都没跑的「等待中」区分开，界面据此显示「已暂停」并给出续跑入口。
 * @param run - 一轮编排。
 * @returns 需要用户点击续跑时为 true。
 */
export function isPausedTaskRun(run: TaskRunRecord): boolean {
  const summary = summarizeTaskRun(run)
  return summary.status === 'pending' && summary.done > 0
}

/**
 * 台账步骤对应的原型产物路径；外壳与分片各落一个文件，其余步骤没有可探测产物。
 * @param stepId - 台账步骤标识，例如 `shell-user`、`chunk-admin-c2`。
 * @returns `.spec` 下的相对路径；不可探测时为 null。
 */
export function prototypeStepArtifactPath(stepId: string): string | null {
  if (stepId.startsWith('shell-')) {
    return `${PROTOTYPE_PORTAL_ROOT}/${stepId.slice('shell-'.length)}/shell.html`
  }
  if (!stepId.startsWith('chunk-')) return null
  const rest = stepId.slice('chunk-'.length)
  const separator = rest.indexOf('-')
  if (separator <= 0) return null
  const chunkId = rest.slice(separator + 1)
  if (chunkId === '') return null
  return `${PROTOTYPE_PORTAL_ROOT}/${rest.slice(0, separator)}/chunks/${chunkId}.js`
}

/**
 * 按搜索词与状态筛选执行记录。
 * @param runs - 当前项目的全部执行记录。
 * @param query - 搜索 RUN 编号、标题、任务、需求、执行人、模型或步骤名。
 * @param status - 状态胶囊；`all` 不过滤。
 * @returns 命中的记录，保持输入顺序。
 */
export function filterTaskRuns(
  runs: readonly TaskRunRecord[],
  query: string,
  status: TaskRunStatusFilter,
): TaskRunRecord[] {
  const q = query.trim().toLowerCase()
  return runs.filter((run) => {
    if (status !== 'all') {
      const summary = summarizeTaskRun(run)
      // 「需处理」同时收半路暂停的轮次：它们同样在等用户点续跑，不能漏看。
      const matches = status === 'failed'
        ? !summary.dismissed && (summary.status === 'failed' || (summary.status === 'pending' && summary.done > 0))
        : summary.status === status
      if (!matches) return false
    }
    if (q === '') return true
    const hay = [
      run.displayId,
      run.runId,
      run.title,
      run.kind,
      run.taskKey,
      run.taskLabel ?? '',
      run.requirementId ?? '',
      run.requirementLabel ?? '',
      run.worker ?? '',
      run.model ?? '',
      ...run.steps.flatMap(step => [step.label, step.stageLabel, step.description ?? '']),
    ].join(' ').toLowerCase()
    return hay.includes(q)
  })
}

/**
 * 一轮执行的耗时。
 *
 * 显式 `durationMs` 优先；其次用结束时刻减开始时刻；已全部落终态但两个字段都缺时
 * 退回子步骤耗时之和，避免历史记录随时间持续变大；仍在运行时才按当前时间估算。
 * @param run - 一轮执行。
 * @param now - 计算运行中耗时的当前时刻；调用方定时刷新即可驱动实时跳动。
 * @returns 展示用毫秒数。
 */
export function runDuration(run: TaskRunRecord, now: number = Date.now()): number {
  if (run.steps.some(step => step.status === 'running')) {
    // 本轮还在跑：按各步累计耗时求和，运行中的那一步实时叠加本段时长；
    // 中间暂停等待人工操作的闲置时间不计入，续跑后耗时也不会被旧的 durationMs 冻住。
    return run.steps.reduce((total, step) => {
      const settled = step.durationMs ?? 0
      if (step.status !== 'running' || step.startedAt === undefined) return total + settled
      return total + settled + Math.max(0, now - step.startedAt)
    }, 0)
  }
  if (run.durationMs !== undefined) return run.durationMs
  if (run.endedAt !== undefined) return Math.max(0, run.endedAt - run.startedAt)
  if (stepsTerminal(run.steps)) return run.steps.reduce((total, step) => total + (step.durationMs ?? 0), 0)
  return Math.max(0, now - run.startedAt)
}

function costOf(run: TaskRunRecord): number | undefined {
  return aggregateRunUsage(run).costCny
}

/**
 * 执行记录的排序：缺成本的一律排在最后，再按序号稳定兜底。
 * @param runs - 待排序记录。
 * @param key - 排序字段。
 * @param direction - 升序或降序。
 * @returns 新数组；不修改输入。
 */
export function sortTaskRuns(
  runs: readonly TaskRunRecord[],
  key: TaskRunSortKey,
  direction: TaskRunSortDirection,
): TaskRunRecord[] {
  const factor = direction === 'asc' ? 1 : -1
  return [...runs].sort((left, right) => {
    if (key === 'costCny') {
      const leftCost = costOf(left)
      const rightCost = costOf(right)
      if (leftCost === undefined && rightCost === undefined) return right.runSeq - left.runSeq
      if (leftCost === undefined) return 1
      if (rightCost === undefined) return -1
      return (leftCost - rightCost) * factor || right.runSeq - left.runSeq
    }
    const leftValue = key === 'id' ? left.runSeq : key === 'startedAt' ? left.startedAt : runDuration(left)
    const rightValue = key === 'id' ? right.runSeq : key === 'startedAt' ? right.startedAt : runDuration(right)
    return (leftValue - rightValue) * factor || right.runSeq - left.runSeq
  })
}

/**
 * 按任务或类型聚合执行记录；组内保持输入顺序。
 * @param runs - 已筛选排序的记录。
 * @param mode - 聚合维度；`flat` 不分组，返回单个空键分组。
 * @returns 分组及组内耗时、Token 与成本汇总。
 */
export function groupTaskRuns(
  runs: readonly TaskRunRecord[],
  mode: TaskRunGroupMode,
): readonly TaskRunGroup[] {
  if (mode === 'flat') return [groupOf('flat', '', runs)]
  const buckets = new Map<string, { label: string; runs: TaskRunRecord[] }>()
  for (const run of runs) {
    const key = mode === 'task' ? run.taskKey : run.kind
    const label = mode === 'task' ? (run.taskLabel ?? run.taskKey) : run.kind
    const bucket = buckets.get(key)
    if (bucket === undefined) buckets.set(key, { label, runs: [run] })
    else bucket.runs.push(run)
  }
  return [...buckets.entries()].map(([key, bucket]) => groupOf(key, bucket.label, bucket.runs))
}

function groupOf(key: string, label: string, runs: readonly TaskRunRecord[]): TaskRunGroup {
  let durationMs = 0
  let inputTokens = 0
  let cacheReadTokens = 0
  let outputTokens = 0
  let cost: number | undefined = 0
  for (const run of runs) {
    durationMs += runDuration(run)
    const usage = aggregateRunUsage(run)
    inputTokens += usage.inputTokens
    cacheReadTokens += usage.cacheReadTokens
    outputTokens += usage.outputTokens
    if (usage.costCny === undefined) cost = undefined
    else if (cost !== undefined) cost += usage.costCny
  }
  return {
    key,
    label,
    runs,
    durationMs,
    usage: {
      inputTokens,
      cacheReadTokens,
      outputTokens,
      ...(cost === undefined ? {} : { costCny: Math.round(cost * 100) / 100 }),
    },
    costCny: cost === undefined ? undefined : Math.round(cost * 100) / 100,
  }
}

/**
 * 转义一个 CSV 字段：含逗号、引号或换行时整体加引号，内部引号翻倍。
 * @param value - 单元格文本。
 * @returns 可直接拼接的字段。
 */
export function csvEscape(value: string | number | undefined): string {
  if (value === undefined) return ''
  const text = String(value)
  return /[",\r\n]/u.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

/**
 * 拼一行 CSV。
 * @param values - 按列顺序排列的单元格。
 * @returns 逗号分隔的一行（不含换行）。
 */
export function csvLine(values: readonly (string | number | undefined)[]): string {
  return values.map(csvEscape).join(',')
}

/**
 * 按给定列生成 CSV 行（含表头）；页面负责加 UTF-8 BOM 并写文件。
 * @param runs - 要导出的记录，保持传入顺序。
 * @param columns - 本地化表头与取值函数。
 * @returns 以 `\r\n` 分隔的完整 CSV 文本。
 */
export function taskRunCsvRows(runs: readonly TaskRunRecord[], columns: readonly TaskRunCsvColumn[]): string {
  const header = csvLine(columns.map(column => column.header))
  const body = runs.map(run => csvLine(columns.map(column => column.value(run))))
  return [header, ...body].join('\r\n')
}

/**
 * 订阅某个项目的执行台账。
 * @param projectPath - 项目根目录；null 时读内存账本。
 * @returns 按发起时间倒序的轮次；写入后自动刷新。
 */
export function useTaskRuns(projectPath: string | null): readonly TaskRunRecord[] {
  const [runs, setRuns] = useState<readonly TaskRunRecord[]>(() => listTaskRuns(projectPath))
  const refresh = useCallback(() => { setRuns(listTaskRuns(projectPath)) }, [projectPath])
  useEffect(() => {
    refresh()
    return subscribeTaskRuns(refresh)
  }, [refresh])
  return runs
}
