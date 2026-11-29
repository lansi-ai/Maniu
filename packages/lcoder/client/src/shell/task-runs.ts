/**
 * 多窗口任务编排：一轮任务由若干步骤（主编排与子任务）组成，按项目路径持久化最近 30 轮。
 *
 * 侧栏聚合树、编排总览与子窗口面包屑都从同一份记录读取；写入走「读取-修改-写回」，
 * 同一步骤按 stepId 就地更新而不是重复追加。
 */

import { useCallback, useEffect, useState } from 'react'
import { browserStorage } from '../prefs.ts'
import { normalizedPath } from './session-groups.ts'

/** 单步状态。 */
export type TaskRunStatus = 'pending' | 'running' | 'done' | 'failed'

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
}

/** 一轮完整编排。 */
export interface TaskRunRecord {
  readonly runId: string
  readonly kind: 'prototype' | 'requirement-review' | 'split' | 'custom'
  readonly title: string
  readonly agentPreset: string
  readonly requirementId?: string | undefined
  readonly requirementLabel?: string | undefined
  readonly createdAt: number
  readonly steps: readonly TaskRunStep[]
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
}

/** 更新已有步骤的增量字段。 */
export type TaskRunStepPatch = Partial<Omit<TaskRunStepInput, 'stepId'>>

/** 新建一轮编排的输入。 */
export interface CreateTaskRunInput {
  readonly projectPath: string | null
  readonly kind: TaskRunRecord['kind']
  readonly title: string
  readonly agentPreset: string
  readonly requirementId?: string | undefined
  readonly requirementLabel?: string | undefined
  readonly createdAt?: number | undefined
  readonly runId?: string | undefined
  readonly steps?: readonly TaskRunStepInput[] | undefined
}

/** 某一轮编排的进度摘要。 */
export interface TaskRunSummary {
  readonly total: number
  readonly done: number
  readonly failed: number
  readonly running: number
  readonly pending: number
  /** 已完成步数占比，取整到 0–100。 */
  readonly percent: number
  /** 整轮状态：运行优先，其次有失败，全完成才算完成。 */
  readonly status: TaskRunStatus
}

/** 会话归属查询结果：命中的一轮、所在步骤与步骤序号。 */
export interface TaskRunMatch {
  readonly run: TaskRunRecord
  readonly step: TaskRunStep
  readonly stepIndex: number
}

/** 每个项目保留的最近轮数。 */
export const MAX_TASK_RUNS = 30

const STORAGE_PREFIX = 'lcoder.task-runs.'
const STATUSES: readonly TaskRunStatus[] = ['pending', 'running', 'done', 'failed']
const KINDS: readonly TaskRunRecord['kind'][] = ['prototype', 'requirement-review', 'split', 'custom']

/** 没有项目时的内存账本：不写磁盘，避免切换项目后串账。 */
let memoryRuns: readonly TaskRunRecord[] = []
const listeners = new Set<() => void>()

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function statusOf(value: unknown): TaskRunStatus {
  return STATUSES.find(status => status === value) ?? 'pending'
}

function kindOf(value: unknown): TaskRunRecord['kind'] {
  return KINDS.find(kind => kind === value) ?? 'custom'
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
    startedAt: typeof value.startedAt === 'number' ? value.startedAt : undefined,
    durationMs: typeof value.durationMs === 'number' ? value.durationMs : undefined,
  }
}

function runOf(value: unknown): TaskRunRecord | undefined {
  if (!isRecord(value)) return undefined
  if (typeof value.runId !== 'string' || value.runId === '') return undefined
  if (typeof value.title !== 'string' || typeof value.agentPreset !== 'string') return undefined
  if (typeof value.createdAt !== 'number') return undefined
  const steps = Array.isArray(value.steps)
    ? value.steps.flatMap(step => stepOf(step) ?? [])
    : []
  return {
    runId: value.runId,
    kind: kindOf(value.kind),
    title: value.title,
    agentPreset: value.agentPreset,
    requirementId: typeof value.requirementId === 'string' ? value.requirementId : undefined,
    requirementLabel: typeof value.requirementLabel === 'string' ? value.requirementLabel : undefined,
    createdAt: value.createdAt,
    steps,
  }
}

function storageKeyOf(projectPath: string | null): string | null {
  return projectPath === null ? null : `${STORAGE_PREFIX}${normalizedPath(projectPath)}`
}

/** 读出某个项目已存的轮次；没有项目时读内存账本。 */
function readRuns(projectPath: string | null): TaskRunRecord[] {
  const key = storageKeyOf(projectPath)
  if (key === null) return [...memoryRuns]
  try {
    const raw = browserStorage()?.getItem(key)
    if (raw === null || raw === undefined) return []
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed) || !Array.isArray(parsed.runs)) return []
    return parsed.runs.flatMap(run => runOf(run) ?? [])
  } catch {
    // 坏数据或存储不可用时按空账本处理，界面回到「暂无编排」。
    return []
  }
}

function newerFirst(left: TaskRunRecord, right: TaskRunRecord): number {
  return right.createdAt - left.createdAt
}

function notify(): void {
  for (const listener of listeners) listener()
}

/** 写回并按时间倒序保留最近 30 轮。 */
function writeRuns(projectPath: string | null, runs: readonly TaskRunRecord[]): void {
  const capped = [...runs].sort(newerFirst).slice(0, MAX_TASK_RUNS)
  const key = storageKeyOf(projectPath)
  if (key === null) {
    memoryRuns = capped
    notify()
    return
  }
  try {
    browserStorage()?.setItem(key, JSON.stringify({ version: 1, runs: capped }))
  } catch {
    // 配额满或被禁用时保留本次内存结果，下次读取回落到已落盘内容。
  }
  notify()
}

/**
 * 读取一个项目的编排记录。
 * @param projectPath - 项目根目录；null 时返回内存账本。
 * @returns 按发起时间倒序的轮次。
 */
export function listTaskRuns(projectPath: string | null): readonly TaskRunRecord[] {
  return readRuns(projectPath).sort(newerFirst).slice(0, MAX_TASK_RUNS)
}

/**
 * 订阅编排记录变化。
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
 * 新建一轮编排并写回项目账本。
 * @param input - 轮次元数据与首步。
 * @returns 新写入的记录。
 */
export function createTaskRun(input: CreateTaskRunInput): TaskRunRecord {
  const createdAt = input.createdAt ?? Date.now()
  const run: TaskRunRecord = {
    runId: input.runId ?? `run-${createdAt.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    kind: input.kind,
    title: input.title,
    agentPreset: input.agentPreset,
    requirementId: input.requirementId,
    requirementLabel: input.requirementLabel,
    createdAt,
    steps: mergeSteps([], input.steps ?? []),
  }
  writeRuns(input.projectPath, [run, ...readRuns(input.projectPath)])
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
  const runs = readRuns(projectPath)
  const index = runs.findIndex(run => run.runId === runId)
  const run = runs[index]
  if (run === undefined) return null
  const next: TaskRunRecord = { ...run, steps: mergeSteps(run.steps, steps) }
  writeRuns(projectPath, [...runs.slice(0, index), next, ...runs.slice(index + 1)])
  return next
}

function applyPatch(step: TaskRunStep, patch: TaskRunStepPatch, endedAt: number): TaskRunStep {
  const status = patch.status ?? step.status
  const startedAt = patch.startedAt ?? step.startedAt
  const autoStop = (patch.status === 'done' || patch.status === 'failed')
    && step.durationMs === undefined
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
      ?? (autoStop && startedAt !== undefined ? Math.max(0, endedAt - startedAt) : step.durationMs),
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
  const runs = readRuns(projectPath)
  const index = runs.findIndex(run => run.runId === runId)
  const run = runs[index]
  if (run === undefined) return null
  const stepIndex = run.steps.findIndex(step => step.stepId === stepId)
  const step = run.steps[stepIndex]
  if (step === undefined) return null
  const nextSteps = [...run.steps]
  nextSteps[stepIndex] = applyPatch(step, patch, Date.now())
  const next: TaskRunRecord = { ...run, steps: nextSteps }
  writeRuns(projectPath, [...runs.slice(0, index), next, ...runs.slice(index + 1)])
  return next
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
  return matchRunSession(readRuns(projectPath).sort(newerFirst), sessionId)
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
  }
}

/**
 * 订阅某个项目的编排记录。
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
