/**
 * 人机命令 `task_contract`：确认契约签署有效，把任务从 `drafting` 推到 `contracted`。
 *
 * 签名可以是人签，也可以是三补偿闸成立时的 AI 自签；本命令按同一套闸复核，
 * 不复核「谁点的这条命令」——人点它、模型没有它，这一层边界仍在命令面上。
 *
 * 为什么单独一条命令、不让签署顺带推：签名与状态是两件事——签了不等于开工，中间隔着
 * 人的决定。两条命令各写一件事，失败也分得清：签名写坏了状态没动，状态推不动签名还在。
 *
 * 只做这一条边。更往后的状态推进由 `/task_start`、`/task_submit`、`/task_reopen` 各自负责，
 * 这里不做通用 advance——通用转移会把状态机判断从「图的合法边」扩成「一张命令表」，收不回来。
 *
 * 与 `contract_sign` 同档：人机命令，不进任何角色或状态的工具面。
 */
import { withSpecLock } from '../kernel/atomic-fs.js'
import { hasSpecRoot, resolveRoot } from '../kernel/spec-root.js'
import type { RootInput, SpecRootContext } from '../kernel/spec-root.js'
import { loadAutomationPolicy } from '../kernel/automation.js'
import { loadContractFact } from '../kernel/contract.js'
import { hasReviewEvidence, loadEvidence } from '../kernel/evidence-store.js'
import { describeSelfSignFailure, evaluateSelfSignGate } from '../kernel/sign-gate.js'
import type { SelfSignGateResult } from '../kernel/sign-gate.js'
import { appendTransition, transitionLogPath } from '../kernel/transition-log.js'
import { assertTaskId, loadTask, saveTask, taskPath, transition } from '../kernel/task-store.js'

/** 一次人机命令调用里 kernel 用到的部分：会话事实加命令名后的原文。 */
export interface ContractAdvanceInvocation extends SpecRootContext {
  readonly rawInput: string
}

/** 命令结果；形状与 `dsh-commands` 的 `CommandResult` 一致，本包不依赖那个包。 */
export type ContractAdvanceResult =
  | { readonly kind: 'success'; readonly text?: string }
  | { readonly kind: 'error'; readonly text: string }

/** 注册进命令面所需的最小定义；与 `CommandDefinition` 结构相容。 */
export interface ContractAdvanceDefinition {
  readonly name: string
  readonly description: string
  readonly input: { readonly hint: string }
  readonly handler: (invocation: ContractAdvanceInvocation) => ContractAdvanceResult
}

/**
 * 建 `task_contract` 命令定义。
 * @param rootInput - 规格根解析，与工具和另外两条命令共用同一条会话来源。
 * @param now - 推进时刻的取值；默认取本机时钟，测试可注入。
 * @returns 可直接交给 `ctx.commands.register` 的定义。
 */
export function createTaskContractCommand(
  rootInput: RootInput,
  now: () => string = () => new Date().toISOString(),
): ContractAdvanceDefinition {
  return {
    name: 'task_contract',
    description: '确认契约签署有效（人签或三闸成立的 AI 自签），把任务从起草推到已签约',
    input: { hint: '<任务编号>' },
    handler: invocation => advance(rootInput, invocation, now),
  }
}

function advance(rootInput: RootInput, invocation: ContractAdvanceInvocation, now: () => string): ContractAdvanceResult {
  const raw = invocation.rawInput.trim()
  if (raw === '') return { kind: 'error', text: '需要任务编号，例如 /task_contract T-01' }

  let taskId: string
  try {
    taskId = assertTaskId(raw)
  } catch (error: unknown) {
    return { kind: 'error', text: errorMessage(error) }
  }

  const root = resolveRoot(rootInput, invocation)
  if (!hasSpecRoot(root)) {
    return { kind: 'error', text: `这个仓库还没有 .spec 规格库（${root}），没有可推进的任务` }
  }

  return withSpecLock(root, () => {
    let task
    try {
      task = loadTask(root, taskId)
    } catch (error: unknown) {
      return { kind: 'error', text: `读不到任务 ${taskId}（${taskPath(root, taskId)}）：${errorMessage(error)}` }
    }
    if (task.state !== 'drafting') {
      return {
        kind: 'error',
        text: `${taskId} 现在在「${task.state}」，只有起草态才需要这一步；已签约之后用 /task_start ${taskId} 开始开发，提交验收与退回开发分别用 /task_submit ${taskId}、/task_reopen ${taskId}`,
      }
    }

    let fact
    try {
      fact = loadContractFact(root, taskId)
    } catch (error: unknown) {
      return { kind: 'error', text: `契约文件读不懂：${errorMessage(error)}` }
    }
    if (fact === null) {
      return { kind: 'error', text: `找不到 ${taskId} 的契约；先起草或手写 .spec/contracts/${taskId}.contract.yaml` }
    }
    if (fact.contract.sig === null) {
      return { kind: 'error', text: `${taskId} 的契约还没签；先在任务详情里点「签署契约」` }
    }
    if (fact.contract.sig.by === 'agent') {
      let gate: SelfSignGateResult
      try {
        gate = evaluateSelfSignGate({
          signAuto: loadAutomationPolicy(root).policy.actions.sign === 'auto',
          irreversible: task.scope.irreversible,
          reviewEvidence: hasReviewEvidence(loadEvidence(root, taskId)),
        })
      } catch (error: unknown) {
        return { kind: 'error', text: `自动化策略读不懂，无法复核 AI 自签：${errorMessage(error)}` }
      }
      if (!gate.allowed) {
        return {
          kind: 'error',
          text: `${taskId} 的契约是 AI 自签，但三补偿闸未同时成立：${describeSelfSignFailure(gate)}；要人重新签`,
        }
      }
    }
    if (fact.contract.sig.hash !== fact.bodyHash) {
      return { kind: 'error', text: `${taskId} 的契约在签署后正文被改过，签名作废；要人重签` }
    }

    const at = now()
    const { task: advanced } = transition(task, 'contracted', at)
    saveTask(root, advanced)

    const logPath = transitionLogPath(root, taskId)
    let logNote: string
    try {
      appendTransition(root, {
        task_id: taskId,
        from: task.state,
        to: 'contracted',
        at,
        trigger: 'task_contract',
        actor: 'human',
      })
      logNote = `状态留痕已记入 ${logPath}`
    } catch (error: unknown) {
      logNote = `状态已变更，但留痕写不进去（${logPath}）：${errorMessage(error)}；状态不回滚，请检查证据目录权限`
    }

    const signedHow = fact.contract.sig.by === 'agent'
      ? `AI 自签（${fact.contract.sig.actor ?? '未记 actor'}）`
      : '人签'
    return {
      kind: 'success',
      text: `${taskId} 已进入「已签约」（${at}）。契约签名（${signedHow}）覆盖当前正文，实施需要的工具面从下一次求值起放开。${logNote}`,
    }
  })
}

/** 把抛出物说成人话：只取消息，不带栈。 */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
