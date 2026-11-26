/**
 * 人机命令 `task_merge`：在真人验收通过（`/task_accept`）后，将任务独立分支合并回主分支并清理工作树。
 *
 * 硬门禁：
 *   1. 任务必须处于 `closed` 且存在 `trigger === 'task_accept'` 的真人验收留痕；
 *   2. 任务必须带有未合并的 `worktree` 分支记录；
 *   3. 合并失败或遇到冲突时绝不强行 `reset`，返回冲突文件清单与下一步选择（手动处理或让 Git 专家介入）。
 */
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { withSpecLock } from '../kernel/atomic-fs.js'
import { hasSpecRoot, resolveRoot } from '../kernel/spec-root.js'
import type { RootInput } from '../kernel/spec-root.js'
import { assertTaskId, loadTask, saveTask, taskPath } from '../kernel/task-store.js'
import { transitionLogPath } from '../kernel/transition-log.js'
import { cleanupTaskWorktree, isGitRepository, listDirtyPaths, mergeTaskBranch } from '../kernel/worktree.js'
import type { Task } from '../schema/spec.js'
import type { TaskFlowDefinition, TaskFlowInvocation, TaskFlowResult } from './task-flow.js'

/**
 * 建 `task_merge` 命令定义：已验收任务分支合并回主分支。
 * @param rootInput - 规格根解析，与工具和其余命令共用同一条会话来源。
 * @param now - 合并完成时刻的取值；默认取本机时钟，测试可注入。
 * @returns 可直接交给 `ctx.commands.register` 的定义。
 */
export function createTaskMergeCommand(
  rootInput: RootInput,
  now: () => string = () => new Date().toISOString(),
): TaskFlowDefinition {
  return {
    name: 'task_merge',
    description: '合并已验收任务的独立分支回主分支，并自动清理临时工作树',
    input: { hint: '<任务编号>' },
    handler: invocation => merge(rootInput, invocation, now),
  }
}

function hasHumanAcceptRecord(specRoot: string, taskId: string): boolean {
  const path = transitionLogPath(specRoot, taskId)
  if (!existsSync(path)) return false
  const lines = readFileSync(path, 'utf8')
    .split(/\r?\n/u)
    .map(line => line.trim())
    .filter(Boolean)
  return lines.some((line) => {
    try {
      const record = JSON.parse(line) as { readonly to?: unknown; readonly trigger?: unknown }
      return record.to === 'closed' && record.trigger === 'task_accept'
    } catch {
      return false
    }
  })
}

function merge(rootInput: RootInput, invocation: TaskFlowInvocation, now: () => string): TaskFlowResult {
  const raw = invocation.rawInput.trim()
  if (raw === '') return { kind: 'error', text: '需要任务编号，例如 /task_merge T-01' }
  if (/\s/u.test(raw)) {
    return { kind: 'error', text: '只需要任务编号，例如 /task_merge T-01' }
  }

  let taskId: string
  try {
    taskId = assertTaskId(raw)
  } catch (error: unknown) {
    return { kind: 'error', text: error instanceof Error ? error.message : String(error) }
  }

  const specRoot = resolveRoot(rootInput, invocation)
  if (!hasSpecRoot(specRoot)) {
    return { kind: 'error', text: `这个仓库还没有 .spec 规格库（${specRoot}），没有可合并的任务` }
  }

  return withSpecLock(specRoot, () => {
    let task: Task
    try {
      task = loadTask(specRoot, taskId)
    } catch (error: unknown) {
      return {
        kind: 'error',
        text: `读不到任务 ${taskId}（${taskPath(specRoot, taskId)}）：${error instanceof Error ? error.message : String(error)}`,
      }
    }

    if (task.state !== 'closed' || !hasHumanAcceptRecord(specRoot, task.id)) {
      return {
        kind: 'error',
        text: `${task.id} 尚未通过真人验收（请先完成验收通过后再合并，当前状态：${task.state}）`,
      }
    }

    if (task.worktree === undefined) {
      return {
        kind: 'error',
        text: `${task.id} 没有关联的独立开发分支，无需执行合并。`,
      }
    }

    if (task.worktree.merged_at !== undefined) {
      return {
        kind: 'error',
        text: `${task.id} 的分支 ${task.worktree.branch} 已于 ${task.worktree.merged_at} 合并完成。`,
      }
    }

    const repoRoot = resolve(specRoot, '..')
    if (!isGitRepository(repoRoot)) {
      return { kind: 'error', text: `主工作区不是 git 仓库（${repoRoot}），无法执行合并。` }
    }

    if (existsSync(task.worktree.path)) {
      const worktreeDirty = listDirtyPaths(task.worktree.path)
      if (worktreeDirty.length > 0) {
        const list = worktreeDirty.map(file => `- ${file}`).join('\n')
        return {
          kind: 'error',
          text: `任务分支目录存在未提交改动，请先提交干净后再合并（分支 ${task.worktree.branch}，目录 ${task.worktree.path}）：\n${list}`,
        }
      }
    }

    const mainDirty = listDirtyPaths(repoRoot, { ignoreSpecDir: true })
    if (mainDirty.length > 0) {
      const list = mainDirty.map(file => `- ${file}`).join('\n')
      return {
        kind: 'error',
        text: `主工作区存在未提交改动，为避免覆盖现场已停止合并：\n${list}`,
      }
    }

    const merged = mergeTaskBranch(repoRoot, task.worktree.branch, task.id)
    if (!merged.ok) {
      const conflictBlock = merged.conflicts.length > 0
        ? `\n冲突文件：\n${merged.conflicts.map(file => `- ${file}`).join('\n')}`
        : ''
      const detailBlock = merged.detail === '' ? '' : `\n详情：${merged.detail}`
      return {
        kind: 'error',
        text: `${task.id} 合并分支 ${task.worktree.branch} 遇到冲突或错误，已保留现场未重置。${conflictBlock}${detailBlock}\n\n分支：${task.worktree.branch}\n工作目录：${task.worktree.path}`,
      }
    }

    const at = now()
    const updated: Task = {
      ...task,
      worktree: {
        ...task.worktree,
        merged_at: at,
      },
    }
    saveTask(specRoot, updated)

    const { warnings } = cleanupTaskWorktree(repoRoot, task.worktree)
    const warningNote = warnings.length > 0 ? `\n注意：${warnings.join('；')}` : ''
    return {
      kind: 'success',
      text: `${task.id} 分支 ${task.worktree.branch} 已成功合并到主分支（${at}），并已清理临时工作目录。${warningNote}`,
    }
  })
}
