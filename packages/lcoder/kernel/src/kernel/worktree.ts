/**
 * Git worktree 隔离与合并助手：确定性 argv 调用 `git`，绝不走 shell 拼接。
 *
 * 规则：
 *   - 单任务且 `grade === 'C'` 且无其他 `implementing` / `verifying` 任务时，直接在主工作区开发；
 *   - 否则在主仓 `.worktrees/<任务编号>` 下创建独立分支 `task/<任务编号>` 与工作树，
 *     并将 `.worktrees/` 写入 `<gitCommonDir>/info/exclude`（不污染主仓 `git status`）；
 *   - 合并时使用 `git merge --no-ff`，遇到冲突绝不强行 `reset`，返回冲突文件清单供人或 Git 专家处理。
 */
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { Task } from '../schema/spec.js'

/** 隔离工作树创建结果。 */
export interface CreatedWorktree {
  readonly branch: string
  readonly path: string
}

/** 合并结果：成功或返回冲突清单与报错明细。 */
export type MergeBranchResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly conflicts: readonly string[]; readonly detail: string }

interface GitExecResult {
  readonly ok: boolean
  readonly stdout: string
  readonly stderr: string
}

function runGit(args: readonly string[], cwd: string): GitExecResult {
  try {
    const stdout = execFileSync('git', [...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    return { ok: true, stdout, stderr: '' }
  } catch (error: unknown) {
    const err = error as { readonly stdout?: unknown; readonly stderr?: unknown; readonly message?: unknown }
    return {
      ok: false,
      stdout: typeof err.stdout === 'string' ? err.stdout : Buffer.isBuffer(err.stdout) ? err.stdout.toString('utf8') : '',
      stderr: typeof err.stderr === 'string' ? err.stderr : Buffer.isBuffer(err.stderr) ? err.stderr.toString('utf8') : (typeof err.message === 'string' ? err.message : String(error)),
    }
  }
}

/**
 * 判定任务开始开发时是否需要创建独立 worktree。
 * @param task - 目标任务（含编号与规模等级）。
 * @param allTasks - 当前看板全部任务。
 * @returns 需要隔离开发时返回 true；仅单任务 C 级且无并行任务时返回 false。
 */
export function shouldCreateWorktree(
  task: Pick<Task, 'id' | 'grade'>,
  allTasks: readonly Pick<Task, 'id' | 'state'>[],
): boolean {
  if (task.grade === 'A' || task.grade === 'B') return true
  return allTasks.some(
    other => other.id !== task.id && (other.state === 'implementing' || other.state === 'verifying'),
  )
}

/**
 * 判断目录是否位于可用 git 工作树内。
 * @param dir - 待检测目录。
 * @returns 是 git 工作树返回 true。
 */
export function isGitRepository(dir: string): boolean {
  if (!existsSync(dir)) return false
  const res = runGit(['rev-parse', '--is-inside-work-tree'], dir)
  return res.ok && res.stdout.trim() === 'true'
}

/**
 * 将 `.worktrees/` 写入 git 仓库本地 `info/exclude`，避免污染主仓 `git status` 或改动 `.gitignore`。
 * @param repoRoot - 主仓根目录。
 */
export function ensureWorktreesExcluded(repoRoot: string): void {
  const common = runGit(['rev-parse', '--git-common-dir'], repoRoot)
  if (!common.ok || common.stdout.trim() === '') return
  const gitCommonDir = resolve(repoRoot, common.stdout.trim())
  const infoDir = join(gitCommonDir, 'info')
  mkdirSync(infoDir, { recursive: true })
  const excludePath = join(infoDir, 'exclude')
  const existing = existsSync(excludePath) ? readFileSync(excludePath, 'utf8') : ''
  const lines = existing.split(/\r?\n/u).map(line => line.trim())
  if (lines.includes('.worktrees/') || lines.includes('.worktrees')) return
  const prefix = existing === '' || existing.endsWith('\n') ? '' : '\n'
  appendFileSync(excludePath, `${prefix}.worktrees/\n`, 'utf8')
}

/**
 * 为指定任务创建独立分支 `task/<ID>` 与工作树目录 `.worktrees/<ID>`。
 * @param repoRoot - 主仓根目录。
 * @param taskId - 任务编号。
 * @returns 创建或复用的分支名与工作树绝对路径。
 */
export function createTaskWorktree(repoRoot: string, taskId: string): CreatedWorktree {
  const branch = `task/${taskId}`
  const worktreePath = join(resolve(repoRoot), '.worktrees', taskId)
  ensureWorktreesExcluded(repoRoot)
  mkdirSync(join(resolve(repoRoot), '.worktrees'), { recursive: true })

  if (existsSync(worktreePath) && isGitRepository(worktreePath)) {
    return { branch, path: worktreePath }
  }

  const hasBranch = runGit(['rev-parse', '--verify', `refs/heads/${branch}`], repoRoot)
  const args = hasBranch.ok
    ? ['worktree', 'add', worktreePath, branch]
    : ['worktree', 'add', '-b', branch, worktreePath]
  const created = runGit(args, repoRoot)
  if (!created.ok) {
    throw new Error(`创建独立分支 ${branch} 失败：${created.stderr.trim() || created.stdout.trim()}`)
  }
  return { branch, path: worktreePath }
}

/**
 * 列出工作区内未提交/未跟踪的文件路径。
 * @param cwd - 工作区目录。
 * @param options - 可选过滤 `.spec/` 目录下的规格落盘改动。
 * @returns 脏文件路径列表。
 */
export function listDirtyPaths(
  cwd: string,
  options?: { readonly ignoreSpecDir?: boolean },
): string[] {
  const res = runGit(['status', '--porcelain=v1'], cwd)
  if (!res.ok) return []
  const files: string[] = []
  for (const raw of res.stdout.split(/\r?\n/u)) {
    if (raw.length < 4) continue
    const pathPart = raw.slice(3).trim()
    const normalized = pathPart.includes(' -> ')
      ? pathPart.split(' -> ').pop()?.trim() ?? pathPart
      : pathPart
    if (options?.ignoreSpecDir === true && (normalized === '.spec' || normalized.startsWith('.spec/'))) {
      continue
    }
    if (normalized !== '') files.push(normalized)
  }
  return files
}

/**
 * 列出当前处于未合并冲突状态（unmerged）的文件路径。
 * @param repoRoot - 主仓根目录。
 * @returns 冲突文件路径列表。
 */
export function listConflictFiles(repoRoot: string): string[] {
  const res = runGit(['diff', '--name-only', '--diff-filter=U'], repoRoot)
  if (!res.ok) return []
  return res.stdout
    .split(/\r?\n/u)
    .map(line => line.trim())
    .filter(line => line !== '')
}

/**
 * 将任务分支以 `--no-ff` 合并回主仓当前分支；失败时绝不执行 `git reset`。
 * @param repoRoot - 主仓根目录。
 * @param branch - 任务分支名。
 * @param taskId - 任务编号。
 * @returns 合并结果。
 */
export function mergeTaskBranch(repoRoot: string, branch: string, taskId: string): MergeBranchResult {
  const res = runGit(['merge', '--no-ff', branch, '-m', `Merge branch '${branch}' (${taskId})`], repoRoot)
  if (res.ok) return { ok: true }
  const conflicts = listConflictFiles(repoRoot)
  const detail = [res.stderr.trim(), res.stdout.trim()].filter(Boolean).join('\n')
  return { ok: false, conflicts, detail }
}

/**
 * 清理已合并的任务 worktree 目录与本地分支；清理告警不回滚合并结果。
 * @param repoRoot - 主仓根目录。
 * @param worktree - 分支与工作树路径。
 * @returns 清理过程的可选告警列表。
 */
export function cleanupTaskWorktree(
  repoRoot: string,
  worktree: { readonly branch: string; readonly path: string },
): { readonly warnings: readonly string[] } {
  const warnings: string[] = []
  if (existsSync(worktree.path)) {
    const removed = runGit(['worktree', 'remove', '--force', worktree.path], repoRoot)
    if (!removed.ok) {
      warnings.push(`移除临时工作目录失败（${worktree.path}）：${removed.stderr.trim() || removed.stdout.trim()}`)
    }
  }
  runGit(['worktree', 'prune'], repoRoot)
  const branchCheck = runGit(['rev-parse', '--verify', `refs/heads/${worktree.branch}`], repoRoot)
  if (branchCheck.ok) {
    const deleted = runGit(['branch', '-d', worktree.branch], repoRoot)
    if (!deleted.ok) {
      warnings.push(`删除已合并分支失败（${worktree.branch}）：${deleted.stderr.trim() || deleted.stdout.trim()}`)
    }
  }
  return { warnings }
}
