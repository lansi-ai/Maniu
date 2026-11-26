/**
 * 人机命令 `task_start` / `task_submit` / `task_reopen`：开发与验收之间的三条状态边。
 *
 * 三条命令都只写任务状态这一件事：
 *   - `task_start`：待开发 → 开发中，前置依赖必须全部收口；
 *   - `task_submit`：开发中 → 验收中，`evidence_required` 每项都要有非空证据；
 *   - `task_reopen`：验收中 → 开发中，可带一句退回原因。
 *
 * 为什么不是模型工具：推进状态等于放开下一阶段的工具面，模型能自己推就等于自己
 * 解锁能力。这里只注册为人机命令，不进任何角色或状态的工具面。
 *
 * 每次成功转移都追加一条状态留痕；留痕写不进去只如实上报，不回滚已经落盘的状态。
 */
import { withSpecLock } from '../kernel/atomic-fs.js'
import { resolve } from 'node:path'
import { loadEvidence } from '../kernel/evidence-store.js'
import { hasSpecRoot, resolveRoot } from '../kernel/spec-root.js'
import type { RootInput, SpecRootContext } from '../kernel/spec-root.js'
import { appendTransition, transitionLogPath } from '../kernel/transition-log.js'
import type { TransitionActor } from '../kernel/transition-log.js'
import { assertTaskId, listTasks, loadTask, saveTask, taskPath, transition } from '../kernel/task-store.js'
import { createTaskWorktree, isGitRepository, shouldCreateWorktree } from '../kernel/worktree.js'
import { checkP4 } from '../checkers/index.js'
import type { Task, TaskState } from '../schema/spec.js'

/** 退回原因的上限；超出直接拒绝，免得把整段对话抄进留痕。 */
const MAX_REASON_CHARS = 500

/** 状态的中文说明；错误回执里同时给出状态名，便于对照任务文件。 */
const STATE_TEXT: Readonly<Record<TaskState, string>> = {
  drafting: '起草中（drafting）',
  contracted: '待开发（contracted）',
  implementing: '开发中（implementing）',
  verifying: '验收中（verifying）',
  closed: '已收口（closed）',
}

/** 只报中文的短状态名，用在依赖清单这种已有一层括号的句子里。 */
const STATE_SHORT: Readonly<Record<TaskState, string>> = {
  drafting: '起草中',
  contracted: '待开发',
  implementing: '开发中',
  verifying: '验收中',
  closed: '已收口',
}

/** 一次人机命令调用里 kernel 用到的部分：会话事实加命令名后的原文。 */
export interface TaskFlowInvocation extends SpecRootContext {
  readonly rawInput: string
}

/** 命令结果；形状与 `dsh-commands` 的 `CommandResult` 一致，本包不依赖那个包。 */
export type TaskFlowResult =
  | { readonly kind: 'success'; readonly text?: string }
  | { readonly kind: 'error'; readonly text: string }

/** 注册进命令面所需的最小定义；与 `CommandDefinition` 结构相容。 */
export interface TaskFlowDefinition {
  readonly name: string
  readonly description: string
  readonly input: { readonly hint: string }
  readonly handler: (invocation: TaskFlowInvocation) => TaskFlowResult
}

/** 一次成功转移连同留痕结果。 */
interface CommitOutcome {
  readonly logPath: string
  readonly logError?: string
}

/**
 * 建 `task_start` 命令定义：待开发 → 开发中。
 * @param rootInput - 规格根解析，与工具和另外几条命令共用同一条会话来源。
 * @param now - 推进时刻的取值；默认取本机时钟，测试可注入。
 * @returns 可直接交给 `ctx.commands.register` 的定义。
 */
export function createTaskStartCommand(
  rootInput: RootInput,
  now: () => string = () => new Date().toISOString(),
): TaskFlowDefinition {
  return {
    name: 'task_start',
    description: '开始开发：把已签约的待开发任务推到开发中，前置依赖必须全部收口',
    input: { hint: '<任务编号>' },
    handler: invocation => start(rootInput, invocation, now),
  }
}

/**
 * 建 `task_submit` 命令定义：开发中 → 验收中。
 * @param rootInput - 规格根解析，与工具和另外几条命令共用同一条会话来源。
 * @param now - 推进时刻的取值；默认取本机时钟，测试可注入。
 * @returns 可直接交给 `ctx.commands.register` 的定义。
 */
export function createTaskSubmitCommand(
  rootInput: RootInput,
  now: () => string = () => new Date().toISOString(),
): TaskFlowDefinition {
  return {
    name: 'task_submit',
    description: '提交验收：把开发中的任务推到验收中，验收证据必须齐全',
    input: { hint: '<任务编号>' },
    handler: invocation => submit(rootInput, invocation, now),
  }
}

/**
 * 建 `task_reopen` 命令定义：验收中 → 开发中。
 * @param rootInput - 规格根解析，与工具和另外几条命令共用同一条会话来源。
 * @param now - 推进时刻的取值；默认取本机时钟，测试可注入。
 * @returns 可直接交给 `ctx.commands.register` 的定义。
 */
export function createTaskReopenCommand(
  rootInput: RootInput,
  now: () => string = () => new Date().toISOString(),
): TaskFlowDefinition {
  return {
    name: 'task_reopen',
    description: '退回开发：把验收中的任务退回开发中，可附一句原因',
    input: { hint: '<任务编号> [原因]' },
    handler: invocation => reopen(rootInput, invocation, now),
  }
}

/** 解析出的命令参数：任务编号与可选的退回原因。 */
interface FlowArguments {
  readonly taskId: string
  readonly reason: string
}

/** 解析命令原文；只取第一个空白前的一段作为任务编号。 */
function parseArguments(rawInput: string, allowReason: boolean, usage: string): FlowArguments | TaskFlowResult {
  const raw = rawInput.trim()
  if (raw === '') return { kind: 'error', text: `需要任务编号，例如 ${usage}` }
  const split = raw.search(/\s/u)
  const taskArg = split < 0 ? raw : raw.slice(0, split)
  const rest = split < 0 ? '' : raw.slice(split).trim()

  let taskId: string
  try {
    taskId = assertTaskId(taskArg)
  } catch (error: unknown) {
    return { kind: 'error', text: errorMessage(error) }
  }
  if (!allowReason && rest !== '') {
    return { kind: 'error', text: `只需要任务编号，例如 ${usage}` }
  }
  if (rest.length > MAX_REASON_CHARS) {
    return { kind: 'error', text: `退回原因超过 ${String(MAX_REASON_CHARS)} 字，请写短一点` }
  }
  return { taskId, reason: rest }
}

/** 解析规格根并读出任务；失败时带着路径说人话。 */
function readTask(
  rootInput: RootInput,
  invocation: TaskFlowInvocation,
  taskId: string,
): { readonly root: string; readonly task: Task } | TaskFlowResult {
  const root = resolveRoot(rootInput, invocation)
  if (!hasSpecRoot(root)) {
    return { kind: 'error', text: `这个仓库还没有 .spec 规格库（${root}），没有可推进的任务` }
  }
  try {
    return { root, task: loadTask(root, taskId) }
  } catch (error: unknown) {
    return { kind: 'error', text: `读不到任务 ${taskId}（${taskPath(root, taskId)}）：${errorMessage(error)}` }
  }
}

/** 状态不符时的回执；顺带告诉人下一步该走哪条命令。 */
function wrongState(task: Task, action: string, next: string, usage: string): TaskFlowResult {
  return {
    kind: 'error',
    text: `${task.id} 现在在「${STATE_TEXT[task.state]}」，不能${action}；${next}（${usage}）`,
  }
}

/**
 * 落盘状态并追加留痕。
 *
 * 顺序是状态先落盘、留痕后追加：留痕失败时状态已经是新值，回执必须如实说明，
 * 不能把任务文件改回去掩盖写入问题。
 */
function commit(
  root: string,
  task: Task,
  to: TaskState,
  at: string,
  trigger: string,
  actor: TransitionActor,
  reason?: string,
): CommitOutcome {
  const { task: advanced } = transition(task, to, at)
  saveTask(root, advanced)
  const logPath = transitionLogPath(root, task.id)
  try {
    appendTransition(root, {
      task_id: task.id,
      from: task.state,
      to,
      at,
      trigger,
      actor,
      ...(reason === undefined || reason === '' ? {} : { reason }),
    })
    return { logPath }
  } catch (error: unknown) {
    return { logPath, logError: errorMessage(error) }
  }
}

/** 把成功回执与留痕结果拼成一句话。 */
function committedText(base: string, outcome: CommitOutcome): TaskFlowResult {
  if (outcome.logError === undefined) {
    return { kind: 'success', text: `${base}。状态留痕已记入 ${outcome.logPath}` }
  }
  return {
    kind: 'success',
    text: `${base}。状态已变更，但留痕写不进去（${outcome.logPath}）：${outcome.logError}；状态不回滚，请检查证据目录权限`,
  }
}

function start(rootInput: RootInput, invocation: TaskFlowInvocation, now: () => string): TaskFlowResult {
  const args = parseArguments(invocation.rawInput, false, '/task_start T-01')
  if ('kind' in args) return args

  const root = resolveRoot(rootInput, invocation)
  if (!hasSpecRoot(root)) return { kind: 'error', text: `这个仓库还没有 .spec 规格库（${root}），没有可推进的任务` }
  return withSpecLock(root, () => {
    const loaded = readTask(rootInput, invocation, args.taskId)
    if ('kind' in loaded) return loaded
    const { root, task } = loaded

    if (task.state !== 'contracted') {
      const next = task.state === 'drafting'
        ? '先完成契约并执行 /task_contract（或 /task_split_ready）进入待开发'
        : task.state === 'implementing'
          ? '已经在开发中；证据齐全后用 /task_submit 提交验收'
          : task.state === 'verifying'
            ? '已在验收中；验收不过用 /task_reopen 退回开发'
            : '任务已收口，不需要再开始'
      return wrongState(task, '开始开发', next, '/task_start T-01')
    }

    let tasks: readonly Task[]
    try {
      tasks = listTasks(root)
    } catch (error: unknown) {
      return { kind: 'error', text: `读任务看板失败，无法核前置依赖：${errorMessage(error)}` }
    }
    const byId = new Map(tasks.map(item => [item.id, item]))
    const unfinished = task.depends_on.filter((id) => {
      const dependency = byId.get(id)
      return dependency === undefined || dependency.state !== 'closed'
    })
    if (unfinished.length > 0) {
      const detail = unfinished
        .map((id) => {
          const dependency = byId.get(id)
          return dependency === undefined ? `${id}（任务不存在）` : `${id}（${STATE_SHORT[dependency.state]}）`
        })
        .join('、')
      return {
        kind: 'error',
        text: `${task.id} 还不能开始开发：前置 ${detail} 还没收口；等它们全部收口后再执行 /task_start ${task.id}`,
      }
    }

    const at = now()
    let targetTask = task
    let worktreeNote = ''
    const repoRoot = resolve(root, '..')
    if (task.worktree === undefined && shouldCreateWorktree(task, tasks) && isGitRepository(repoRoot)) {
      try {
        const worktree = createTaskWorktree(repoRoot, task.id)
        targetTask = { ...task, worktree }
        worktreeNote = `，已创建独立分支 ${worktree.branch}`
      } catch (error: unknown) {
        return { kind: 'error', text: errorMessage(error) }
      }
    }
    const outcome = commit(root, targetTask, 'implementing', at, 'task_start', 'human')
    return committedText(`${task.id} 已进入「${STATE_TEXT.implementing}」（${at}${worktreeNote}）`, outcome)
  })
}

function submit(rootInput: RootInput, invocation: TaskFlowInvocation, now: () => string): TaskFlowResult {
  const args = parseArguments(invocation.rawInput, false, '/task_submit T-01')
  if ('kind' in args) return args

  const root = resolveRoot(rootInput, invocation)
  if (!hasSpecRoot(root)) return { kind: 'error', text: `这个仓库还没有 .spec 规格库（${root}），没有可推进的任务` }
  return withSpecLock(root, () => {
    const loaded = readTask(rootInput, invocation, args.taskId)
    if ('kind' in loaded) return loaded
    const { root, task } = loaded

    if (task.state !== 'implementing') {
      const next = task.state === 'contracted'
        ? '先用 /task_start 开始开发'
        : task.state === 'verifying'
          ? '任务已经在验收中，不需要重复提交'
          : task.state === 'closed'
            ? '任务已收口，不需要再提交'
            : '先完成契约并执行 /task_contract（或 /task_split_ready）进入待开发，再用 /task_start 开始开发'
      return wrongState(task, '提交验收', next, '/task_submit T-01')
    }

    let evidence: Readonly<Record<string, number>>
    try {
      evidence = loadEvidence(root, task.id)
    } catch (error: unknown) {
      return { kind: 'error', text: `读任务证据失败，无法判定是否齐全：${errorMessage(error)}` }
    }
    const check = checkP4(task, evidence)
    if (!check.ok) {
      const items = check.violations
        .map(violation => `- ${violation.detail}；${violation.hint}`)
        .join('\n')
      return {
        kind: 'error',
        text: `${task.id} 还不能提交验收，缺 ${String(check.violations.length)} 项证据：\n${items}`,
      }
    }

    const at = now()
    const outcome = commit(root, task, 'verifying', at, 'task_submit', 'human')
    return committedText(`${task.id} 已进入「${STATE_TEXT.verifying}」（${at}）`, outcome)
  })
}

function reopen(rootInput: RootInput, invocation: TaskFlowInvocation, now: () => string): TaskFlowResult {
  const args = parseArguments(invocation.rawInput, true, '/task_reopen T-01 原因')
  if ('kind' in args) return args

  const root = resolveRoot(rootInput, invocation)
  if (!hasSpecRoot(root)) return { kind: 'error', text: `这个仓库还没有 .spec 规格库（${root}），没有可推进的任务` }
  return withSpecLock(root, () => {
    const loaded = readTask(rootInput, invocation, args.taskId)
    if ('kind' in loaded) return loaded
    const { root, task } = loaded

    if (task.state !== 'verifying') {
      const next = task.state === 'implementing'
        ? '任务已经在开发中，不需要退回'
        : task.state === 'contracted'
          ? '先用 /task_start 开始开发'
          : task.state === 'closed'
            ? '任务已收口，不能再退回开发'
            : '先完成契约并进入待开发'
      return wrongState(task, '退回开发', next, '/task_reopen T-01 原因')
    }

    const at = now()
    const reason = args.reason === '' ? undefined : args.reason
    const outcome = commit(root, task, 'implementing', at, 'task_reopen', 'human', reason)
    const reasonNote = reason === undefined ? '' : `，原因：${reason}`
    return committedText(`${task.id} 已退回「${STATE_TEXT.implementing}」（${at}${reasonNote}）`, outcome)
  })
}

/** 把抛出物说成人话：只取消息，不带栈。 */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
