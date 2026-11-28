/**
 * LCoder 的 Cordis 插件入口。
 *
 * 形态对齐上游最小插件（如 `@deepseek-ai/dsh-persona`）：
 * 具名导出 `name` / `inject` / `apply`，Cordis 的 loader 按包名加载后取这三样。
 *
 * 本插件做两件事：**把模型工具注册进注册表**（工具清单以 `kernel/surface.ts` 的角色表为准），**把签署契约与任务认领注册成人机命令**。
 * 工具面的收放（restrict 掩码）需要 Agent 作用域，由 surface 在会话侧接管，
 * 不在这里做——否则会变成全局限制，把每个 Agent 都罩住（DSH 会直接抛错）。
 */
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { createAgentBindCommand } from './commands/agent-bind.js'
import { createContractSignCommand } from './commands/contract-sign.js'
import { createDeployCommand } from './commands/deploy.js'
import { createFlowLogCommand } from './commands/flow-log.js'
import { createFlowSaveCommand } from './commands/flow-save.js'
import { createFlowStatusCommand } from './commands/flow-status.js'
import { createProposalApproveCommand } from './commands/proposal-approve.js'
import { createProposalRejectCommand } from './commands/proposal-reject.js'
import { createRequirementApproveCommand } from './commands/requirement-approve.js'
import { createRequirementCloseCommand } from './commands/requirement-close.js'
import { createRequirementImportCommand } from './commands/requirement-import.js'
import { createRequirementReleaseCommand } from './commands/requirement-release.js'
import { createRequirementReviewDecideCommand } from './commands/requirement-review-decide.js'
import { createRoleUpsertCommand } from './commands/role-upsert.js'
import { createTaskAssignCommand } from './commands/task-assign.js'
import { createTaskBindCommand } from './commands/task-bind.js'
import { createTaskContractCommand } from './commands/task-contract.js'
import { createTaskDiscardCommand } from './commands/task-discard.js'
import { createTaskAcceptCommand } from './commands/task-accept.js'
import { createTaskMergeCommand } from './commands/task-merge.js'
import { createTaskReopenCommand, createTaskStartCommand, createTaskSubmitCommand } from './commands/task-flow.js'
import { createTaskScheduleCommand } from './commands/task-schedule.js'
import { createTaskSplitReadyCommand } from './commands/task-split-ready.js'
import { createEditTools, spawnRunner } from './tools/edit-tools.js'
import { createDeliverableTools } from './tools/deliverable-tools.js'
import { createGitTools } from './tools/git-tools.js'
import { createProjectTools } from './tools/project-tools.js'
import { createPrototypeTools } from './tools/prototype-tools.js'
import { createProposalTools } from './tools/proposal-tools.js'
import { createRequirementTools } from './tools/requirement-tools.js'
import { createRoleTools } from './tools/role-tools.js'
import { createSpecTools } from './tools/spec-tools.js'
import { createTaskTools } from './tools/task-tools.js'
import { allowedTools, checkSurface, parseRole } from './kernel/surface.js'
import {
  maybeRecoverMaxTokens,
  resolveMaxTokensAutoContinue,
  type RecoveryAgentLike,
} from './kernel/max-tokens-recovery.js'
import { hasSpecRoot, resolveRoot, sessionSpecRoot } from './kernel/spec-root.js'
import type { RootInput, SpecRootContext } from './kernel/spec-root.js'
import { ensureStandardDocs } from './kernel/standards-store.js'
import { listTasks, pickTaskForSession } from './kernel/task-store.js'
import type { Task, TaskState } from './schema/spec.js'

export const name = 'maniu'

/** 依赖工具注册表与人机命令面；两者缺一样本插件都不该激活。 */
export const inject = ['tools', 'commands']

export interface LcoderConfig {
  /**
   * 没有会话 cwd 时使用的 `.spec` 目录（其下是 `tasks/`、`spec/`）。
   * 有会话时规格根固定为 `session.header.cwd/.spec`，本字段不参与。
   * 部署可用 cordis patch 的 `!!js` 读环境变量，例如
   * `root: !!js process.env.LCODER_SPEC_ROOT || undefined`。
   */
  root?: string
  /** 是否在加载时打印工具面自检。默认 true。 */
  selfCheck?: boolean
  /**
   * 装载时按哪个任务的状态决定工具面。
   * 不给则不按任何任务装配：会话经 `/task_bind` 认领了某条任务时以认领的那条为准，
   * 没认领就走未归属工具面（`UNSCOPEED_SURFACE`），不取看板第一条任务。
   */
  taskId?: string
  /**
   * 本插件实例所属角色，取值 `intake` / `architect` / `pm` / `dev` / `git` / `ops` / `review` /
   * `scheduler` / `flow` / `manager` / `requirement-editor`。
   * 角色是工具面的天花板：与任务状态允许的清单求交，只减不加。
   * 不给则不设天花板，保持只有状态一维的行为。每个角色 preset 各挂一行本插件，
   * 所以这一项由装配层的 preset 写死，不由会话运行时决定。
   */
  role?: string
  /**
   * 单回合命中 `max-tokens` 截断时自动通过 `agent.steer()` 续跑的最大次数。
   * 缺省为 1；设为 0 表示关闭自动续跑。
   */
  maxTokensAutoContinue?: number
}

interface ToolRegistry {
  /**
   * 注册工具。`when` 在**每个 model step 求值一次**——返回 false 时该工具
   * 从 executor 描述、PTC 绑定和执行中一并消失。
   *
   * 为什么不用 `restrict`：实测它只对**全局注册**的工具生效，报错原文是
   * `names unknown global tools`，而 README 也写明 `masks intersect,
   * scoped registrations stay visible`。我们在 preset 作用域注册，属于 scoped，
   * restrict 盖不住。`when` 没有这个限制。
   */
  register(definition: unknown, options?: { when?: (context: SpecRootContext) => boolean }): () => void
}

interface PluginContext {
  tools: ToolRegistry
  /**
   * 人机命令面（`@deepseek-ai/dsh-commands`）。命令不经过模型回合：
   * 人点一次，宿主做一件事，`command/run` 与 `command/done` 进会话日志。
   * 签署契约必须走这里——注册成工具就等于模型能给自己签字。
   */
  commands: CommandRegistry
  effect?(callback: () => () => void, label?: string): void
  on?(
    event: 'agent/turn-stopping',
    listener: (payload: { readonly agent: RecoveryAgentLike; readonly turn: number }) => void,
  ): () => void
}

/** 注册人机命令所需的最小面；形状与 dsh-commands 的 `register` 一致。 */
interface CommandRegistry {
  /** 注册一条命令；返回解除注册的句柄。同名重复注册由命令面抛错。 */
  register(definition: unknown): () => void
}

export function apply(ctx: PluginContext, config: LcoderConfig = {}): void {
  // 角色与自动续跑上限在装载时即校验：配错要立刻响，不静默退化。
  const role = parseRole(config.role)
  const maxAutoContinues = resolveMaxTokensAutoContinue(config.maxTokensAutoContinue)
  // 备案根：没有会话 cwd 时（headless、启动自检）落在进程工作目录的 `.spec` 下，
  // 而不是工作目录本身——规格库是一个隐藏目录，`tasks/` 与 `spec/` 都在它里面。
  const fallbackRoot = config.root ?? join(process.cwd(), '.spec')
  /** 每次调用按当前会话解析；没有会话时退回备案根。 */
  const rootInput: RootInput = context => sessionSpecRoot(context, fallbackRoot)
  const taskId = config.taskId
  const reportedRoots = new Set<string>()
  /** 本进程已补齐过规范文档的规格根；补齐只做一次，避免每次工具面求值都扫盘。 */
  const ensuredStandardRoots = new Set<string>()
  /**
   * 每次求值都重读磁盘：契约签了、任务转移了，工具面与写入范围立刻跟着变。
   * 返回 null 表示这条会话没有可依据的任务：没有 `.spec`、`tasks/` 是空的，
   * 或者会话没有认领任务且装配层也没指定 `taskId`。
   */
  const currentTask = (context?: SpecRootContext): Task | null => {
    try {
      const root = resolveRoot(rootInput, context)
      if (!reportedRoots.has(root)) {
        reportedRoots.add(root)
        console.error(`[lcoder] 规格根：${root}`)
      }
      // 没有规格根 = 这个仓库还没立项，走空看板最小面。
      if (!hasSpecRoot(root)) return null
      // 规格库第一次出现时补齐团队规范文档；已存在的文件由 ensureStandardDocs 跳过。
      if (!ensuredStandardRoots.has(root)) {
        ensuredStandardRoots.add(root)
        try {
          ensureStandardDocs(root)
        } catch (error: unknown) {
          // 规范文档只是提示词引用目标，补不上不该把工具面整条关掉。
          console.error(`[lcoder] 补齐 .spec/standards 失败，继续按现有工具面装配：${String(error)}`)
        }
      }
      const tasks = listTasks(root)
      return pickTaskForSession(tasks, context?.agent?.session.header.id, taskId) ?? null
    } catch (error) {
      // 坏 YAML 或读盘失败都退回空看板最小面：立项工具仍然可用，
      // 具体坏在哪由工具调用给出人话错误，不在这里静默禁用一切。
      console.error(`[lcoder] 读任务状态失败，按空看板工具面处理：${String(error)}`)
      return null
    }
  }

  /** 契约签了、任务转移了，工具面立刻跟着变。 */
  const currentState = (context?: SpecRootContext): TaskState | null => currentTask(context)?.state ?? null
  /** 开发与验收阶段的隔离任务工作区自动落入对应 worktree；其余状态或合并冲突处理保持主仓根。 */
  const repoRootInput: RootInput = (context) => {
    const task = currentTask(context)
    if (
      task !== null
      && (task.state === 'implementing' || task.state === 'verifying')
      && task.worktree !== undefined
      && task.worktree.merged_at === undefined
      && existsSync(task.worktree.path)
    ) {
      return task.worktree.path
    }
    return resolve(rootInput(context), '..')
  }
  /** 这条会话所属任务声明的写入范围；没有任务或没声明就返回 null，由 `file_edit` 按不设限处理。 */
  const allowedPaths = (context?: SpecRootContext): readonly string[] | null => {
    const task = currentTask(context)
    return task === null ? null : task.scope.allowed_paths
  }

  const tools = [
    ...createProjectTools(rootInput),
    ...createSpecTools(rootInput),
    ...createTaskTools(rootInput),
    ...createDeliverableTools(rootInput),
    ...createRoleTools(rootInput),
    ...createProposalTools(rootInput),
    ...createRequirementTools(rootInput),
    // 原型面包含 prototype_draft、元素级 prototype_patch 与多轮打磨的 prototype_stage，三者一并注册，可见性交给 surface 白名单。
    ...createPrototypeTools(rootInput),
    ...createGitTools(repoRootInput),
    ...createEditTools(rootInput, { run: spawnRunner, repoRoot: repoRootInput, scope: allowedPaths }),
  ]

  for (const tool of tools) {
    const mount = () =>
      ctx.tools.register(tool, {
        when: (context) => {
          // 取不到任务（没有 `.spec`、`tasks/` 为空，或这条会话没有认领任务）时按未归属面收：
          // 立项与需求侧需要的读写能力留着，改代码、跑命令、绑定落点与起草契约都不放。
          // 角色再收一层：这个 preset 拿不到的工具，任何状态都不会放出来。
          return allowedTools(currentState(context), role).includes(tool.name)
        },
      })
    if (ctx.effect) ctx.effect(mount, `lcoder.tool(${tool.name})`)
    else mount()
  }

  // 人机命令按同一个规格根解析：工具与命令读写同一份 `.spec`，否则签完收口读不到。
  // 认领关系与方案批准都由人写：模型能调就等于自己挑工具面、自己拍板。
  // 签完到开工之间那一步也由人点：签名与状态分开写，失败分得清。
  const commands = [
    createContractSignCommand(rootInput),
    createTaskBindCommand(rootInput),
    createTaskAssignCommand(rootInput),
    createTaskContractCommand(rootInput),
    createTaskStartCommand(rootInput),
    createTaskSubmitCommand(rootInput),
    createTaskAcceptCommand(rootInput),
    createTaskMergeCommand(rootInput),
    createTaskReopenCommand(rootInput),
    createTaskDiscardCommand(rootInput),
    createTaskSplitReadyCommand(rootInput),
    createTaskScheduleCommand(rootInput),
    createFlowStatusCommand(rootInput),
    createFlowLogCommand(rootInput),
    createFlowSaveCommand(rootInput),
    createAgentBindCommand(rootInput),
    createProposalApproveCommand(rootInput),
    createProposalRejectCommand(rootInput),
    createRequirementImportCommand(rootInput),
    createRequirementApproveCommand(rootInput),
    createRequirementReleaseCommand(rootInput),
    createRequirementCloseCommand(rootInput),
    createRequirementReviewDecideCommand(rootInput),
    createRoleUpsertCommand(rootInput),
    createDeployCommand(rootInput),
  ]
  for (const command of commands) {
    const mount = () => ctx.commands.register(command)
    if (ctx.effect) ctx.effect(mount, `lcoder.command(${command.name})`)
    else mount()
  }

  // Harness 层 max-tokens 截断恢复：在回合即将停止时按持久化事件快照决定是否同回合 steer 续跑一次。
  if (maxAutoContinues > 0 && typeof ctx.on === 'function') {
    ctx.on('agent/turn-stopping', (payload) => {
      maybeRecoverMaxTokens(payload, { role: role ?? undefined, maxAutoContinues })
    })
  }

  if (config.selfCheck ?? true) {
    const check = checkSurface(tools.map(t => t.name))
    if (check.missing.length > 0) {
      console.error(`[lcoder] 掩码声明了但未注册的工具：${check.missing.join(', ')}`)
    }
    if (check.orphan.length > 0) {
      console.error(`[lcoder] 已注册但任何状态都看不到的工具：${check.orphan.join(', ')}`)
    }
    console.error(`[lcoder] 已注册 ${tools.length} 个工具与 ${commands.map(command => `/${command.name}`).join('、')} 命令；角色 ${role ?? '未设（只按状态收放）'}，无会话 cwd 时规格根 ${fallbackRoot}，有会话时取 session.header.cwd/.spec`)
  }

}
