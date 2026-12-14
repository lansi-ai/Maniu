/**
 * 人机命令 `task_accept`：真人验收通过并直接收口（verifying → closed）。
 *
 * 与 `task_close` 复用同一套硬检查器（P1 本任务规则落点、P3 契约签名、
 * P4 必需证据非空、D1 交付索引）；任一不过拒绝收口并给出逐条违规与下一步，
 * 全部通过则原子写任务状态为 `closed` 并追加 `actor: 'human'` 的状态留痕。
 */
import { resolve } from 'node:path'

import { checkDeliverable, checkP1, checkP3, checkP4 } from '../checkers/index.js'
import type { Violation } from '../checkers/index.js'
import { withSpecLock } from '../kernel/atomic-fs.js'
import { loadAutomationPolicy } from '../kernel/automation.js'
import { loadContractFact } from '../kernel/contract.js'
import { readDeliverable } from '../kernel/deliverable-store.js'
import { loadEvidence } from '../kernel/evidence-store.js'
import { loadSpec, textCodeIndexFromDir } from '../kernel/spec-store.js'
import { hasSpecRoot, resolveRoot } from '../kernel/spec-root.js'
import type { RootInput } from '../kernel/spec-root.js'
import { assertTaskId, loadTask, saveTask, taskPath, transition } from '../kernel/task-store.js'
import { appendTransition, transitionLogPath } from '../kernel/transition-log.js'
import { mustDeliver } from '../schema/deliverable.js'
import type { Task, TaskState } from '../schema/spec.js'
import type { TaskFlowDefinition, TaskFlowInvocation, TaskFlowResult } from './task-flow.js'

/** 验收备注的上限；超出直接拒绝，避免把整段对话写进留痕。 */
const MAX_REASON_CHARS = 500

const STATE_TEXT: Readonly<Record<TaskState, string>> = {
  drafting: '起草中（drafting）',
  contracted: '待开发（contracted）',
  implementing: '开发中（implementing）',
  verifying: '验收中（verifying）',
  closed: '已收口（closed）',
}

/**
 * 建 `task_accept` 命令定义：真人验收通过（verifying → closed）。
 * @param rootInput - 规格根解析，与工具和其余状态命令共用同一条会话来源。
 * @param now - 收口时刻的取值；默认取本机时钟，测试可注入。
 * @returns 可直接交给 `ctx.commands.register` 的定义。
 */
export function createTaskAcceptCommand(
  rootInput: RootInput,
  now: () => string = () => new Date().toISOString(),
): TaskFlowDefinition {
  return {
    name: 'task_accept',
    description: '真人验收通过：跑齐 P1/P3/P4/D1 检查后将验收中任务转为已收口，可附一句验收备注',
    input: { hint: '<任务编号> [备注]' },
    handler: invocation => accept(rootInput, invocation, now),
  }
}

function parseAcceptArguments(
  rawInput: string,
): { readonly taskId: string; readonly reason: string } | TaskFlowResult {
  const raw = rawInput.trim()
  if (raw === '') return { kind: 'error', text: '需要任务编号，例如 /task_accept T-01' }
  const split = raw.search(/\s/u)
  const taskArg = split < 0 ? raw : raw.slice(0, split)
  const rest = split < 0 ? '' : raw.slice(split).trim()

  let taskId: string
  try {
    taskId = assertTaskId(taskArg)
  } catch (error: unknown) {
    return { kind: 'error', text: errorMessage(error) }
  }
  if (rest.length > MAX_REASON_CHARS) {
    return { kind: 'error', text: `验收备注超过 ${String(MAX_REASON_CHARS)} 字，请写短一点` }
  }
  return { taskId, reason: rest }
}

function wrongStateText(task: Task): string {
  const next = task.state === 'drafting'
    ? '先完成契约并执行 /task_contract（或 /task_split_ready）进入待开发'
    : task.state === 'contracted'
      ? '先用 /task_start 开始开发'
      : task.state === 'implementing'
        ? '开发完成后先用 /task_submit 提交验收'
        : '任务已收口，无需重复验收'
  return `${task.id} 现在在「${STATE_TEXT[task.state]}」，不能验收收口；${next}（/task_accept ${task.id}）`
}

function accept(rootInput: RootInput, invocation: TaskFlowInvocation, now: () => string): TaskFlowResult {
  const args = parseAcceptArguments(invocation.rawInput)
  if ('kind' in args) return args

  const specRoot = resolveRoot(rootInput, invocation)
  if (!hasSpecRoot(specRoot)) {
    return { kind: 'error', text: `这个仓库还没有 .spec 规格库（${specRoot}），没有可验收的任务` }
  }

  return withSpecLock(specRoot, () => {
    let task: Task
    try {
      task = loadTask(specRoot, args.taskId)
    } catch (error: unknown) {
      return {
        kind: 'error',
        text: `读不到任务 ${args.taskId}（${taskPath(specRoot, args.taskId)}）：${errorMessage(error)}`,
      }
    }

    if (task.state !== 'verifying') {
      return { kind: 'error', text: wrongStateText(task) }
    }

    const repoRoot = resolve(specRoot, '..')
    const spec = loadSpec(specRoot)
    const taskRuleIds = new Set(task.rules)
    const scopedSpec = {
      ...spec,
      rules: taskRuleIds.size === 0 ? [] : spec.rules.filter(rule => taskRuleIds.has(rule.id)),
    }
    const evidence = loadEvidence(specRoot, task.id)
    const deliverable = mustDeliver(task)
      ? readDeliverable(specRoot, task.id)
      : ({ kind: 'missing' } as const)

    const violations: Violation[] = [
      ...checkP1(scopedSpec, textCodeIndexFromDir(repoRoot)).violations,
      ...checkP3(task, loadContractFact(specRoot, task.id), {
        policy: loadAutomationPolicy(specRoot).policy,
        evidence,
      }).violations,
      ...checkP4(task, evidence).violations,
      ...checkDeliverable(task, deliverable).violations,
    ]

    if (violations.length > 0) {
      const lines = violations.map((v) => {
        const next = v.hint === '' ? '' : `（下一步：${v.hint}）`
        return `- [${v.checker}] ${v.subject}：${v.detail}${next}`
      })
      return {
        kind: 'error',
        text: `${task.id} 验收收口未通过（共 ${String(violations.length)} 项），状态保持在「${STATE_TEXT.verifying}」：\n${lines.join('\n')}`,
      }
    }

    const at = now()
    const { task: transitioned } = transition(task, 'closed', at)
    const closed: Task = { ...transitioned, closed_at: transitioned.closed_at ?? at }
    saveTask(specRoot, closed)

    const logPath = transitionLogPath(specRoot, closed.id)
    const reasonNote = args.reason === '' ? '' : `，备注：${args.reason}`
    try {
      appendTransition(specRoot, {
        task_id: closed.id,
        from: 'verifying',
        to: 'closed',
        at,
        trigger: 'task_accept',
        actor: 'human',
        ...(args.reason === '' ? {} : { reason: args.reason }),
      })
      return {
        kind: 'success',
        text: `${closed.id} 验收通过，已转为「${STATE_TEXT.closed}」（${at}${reasonNote}）。状态留痕已记入 ${logPath}`,
      }
    } catch (error: unknown) {
      return {
        kind: 'success',
        text: `${closed.id} 验收通过，已转为「${STATE_TEXT.closed}」（${at}${reasonNote}）。但留痕写不进去（${logPath}）：${errorMessage(error)}；状态不回滚，请检查证据目录权限`,
      }
    }
  })
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
