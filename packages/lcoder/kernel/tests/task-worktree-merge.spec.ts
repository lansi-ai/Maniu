import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { createTaskAcceptCommand } from '../src/commands/task-accept.js'
import { createTaskStartCommand, createTaskSubmitCommand } from '../src/commands/task-flow.js'
import { createTaskMergeCommand } from '../src/commands/task-merge.js'
import { loadTask } from '../src/kernel/task-store.js'
import { listConflictFiles, shouldCreateWorktree } from '../src/kernel/worktree.js'

const temps: string[] = []

function git(args: readonly string[], cwd: string): string {
  return execFileSync('git', [...args], { cwd, encoding: 'utf8', windowsHide: true }).trim()
}

function makeGitSpecRepo(): { readonly repoRoot: string; readonly specRoot: string } {
  const repoRoot = mkdtempSync(join(tmpdir(), 'lcoder-worktree-'))
  temps.push(repoRoot)
  git(['init'], repoRoot)
  git(['config', 'user.email', 'test@example.com'], repoRoot)
  git(['config', 'user.name', 'Test User'], repoRoot)

  writeFileSync(join(repoRoot, 'README.md'), 'line 1\n', 'utf8')
  const specRoot = join(repoRoot, '.spec')
  mkdirSync(join(specRoot, 'tasks'), { recursive: true })
  mkdirSync(join(specRoot, 'spec'), { recursive: true })
  mkdirSync(join(specRoot, 'contracts'), { recursive: true })
  writeFileSync(
    join(specRoot, 'env.yaml'),
    'repo:\n  url: https://example.com/repo.git\n  branch: main\n  push_mode: branch\ncommands: []\n',
    'utf8',
  )
  writeFileSync(join(specRoot, 'spec', 'rules.yaml'), 'rules: []\n', 'utf8')
  git(['add', '.'], repoRoot)
  git(['commit', '-m', 'init'], repoRoot)
  return { repoRoot, specRoot }
}

function writeTask(
  specRoot: string,
  id: string,
  opts: { readonly grade?: 'A' | 'B' | 'C'; readonly state?: string } = {},
): void {
  const grade = opts.grade ?? 'C'
  const state = opts.state ?? 'contracted'
  writeFileSync(
    join(specRoot, 'tasks', `${id}.yaml`),
    [
      `id: ${id}`,
      `title: 任务 ${id}`,
      'description: 隔离测试',
      `grade: ${grade}`,
      `state: ${state}`,
      'rules: []',
      'scope:',
      '  allowed_paths: []',
      '  irreversible: []',
      'evidence_required: []',
      'depends_on: []',
      'opened_at: "2026-11-26T00:00:00.000Z"',
      'closed_at: null',
      '',
    ].join('\n'),
    'utf8',
  )
}

afterEach(() => {
  while (temps.length > 0) {
    const dir = temps.pop()
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true })
  }
})

describe('shouldCreateWorktree 判定规则', () => {
  it('单任务 C 级不建 worktree；A/B 级或存在并行任务时建 worktree', () => {
    expect(shouldCreateWorktree({ id: 'T-01', grade: 'C' }, [{ id: 'T-01', state: 'contracted' }])).toBe(false)
    expect(shouldCreateWorktree({ id: 'T-01', grade: 'B' }, [{ id: 'T-01', state: 'contracted' }])).toBe(true)
    expect(shouldCreateWorktree({ id: 'T-01', grade: 'A' }, [{ id: 'T-01', state: 'contracted' }])).toBe(true)
    expect(
      shouldCreateWorktree(
        { id: 'T-02', grade: 'C' },
        [
          { id: 'T-01', state: 'implementing' },
          { id: 'T-02', state: 'contracted' },
        ],
      ),
    ).toBe(true)
  })
})

describe('/task_start 与 /task_merge 真实 Git 仓库闭环', () => {
  it('单任务 C 级直接在主工作区开发，不建 worktree', () => {
    const { specRoot } = makeGitSpecRepo()
    writeTask(specRoot, 'T-01', { grade: 'C', state: 'contracted' })
    const startCmd = createTaskStartCommand(() => specRoot, () => '2026-11-26T01:00:00.000Z')
    const res = startCmd.handler({ rawInput: 'T-01' })
    expect(res.kind).toBe('success')
    expect(loadTask(specRoot, 'T-01').worktree).toBeUndefined()
  })

  it('B 级任务自动起 worktree，未验收禁合并，/task_accept 后 /task_merge 合并并清理目录与分支', () => {
    const { repoRoot, specRoot } = makeGitSpecRepo()
    writeTask(specRoot, 'T-02', { grade: 'B', state: 'contracted' })

    const startCmd = createTaskStartCommand(() => specRoot, () => '2026-11-26T01:00:00.000Z')
    const startRes = startCmd.handler({ rawInput: 'T-02' })
    expect(startRes.kind).toBe('success')

    const started = loadTask(specRoot, 'T-02')
    expect(started.worktree?.branch).toBe('task/T-02')
    expect(started.worktree?.path).toBe(join(repoRoot, '.worktrees', 'T-02'))
    expect(existsSync(started.worktree!.path)).toBe(true)

    // 在 worktree 内提交一次代码改动
    writeFileSync(join(started.worktree!.path, 'feature.ts'), 'export const feature = 1\n', 'utf8')
    git(['add', 'feature.ts'], started.worktree!.path)
    git(['commit', '-m', 'feat: add feature'], started.worktree!.path)

    const submitCmd = createTaskSubmitCommand(() => specRoot, () => '2026-11-26T02:00:00.000Z')
    expect(submitCmd.handler({ rawInput: 'T-02' }).kind).toBe('success')

    const mergeCmd = createTaskMergeCommand(() => specRoot, () => '2026-11-26T04:00:00.000Z')
    // 未验收前严禁合并
    const blockedMerge = mergeCmd.handler({ rawInput: 'T-02' })
    expect(blockedMerge.kind).toBe('error')
    expect(blockedMerge.text).toContain('请先完成验收通过后再合并')

    // 真人验收通过
    const acceptCmd = createTaskAcceptCommand(() => specRoot, () => '2026-11-26T03:00:00.000Z')
    expect(acceptCmd.handler({ rawInput: 'T-02' }).kind).toBe('success')

    // 执行合并
    const mergeRes = mergeCmd.handler({ rawInput: 'T-02' })
    expect(mergeRes.kind).toBe('success')
    expect(existsSync(join(repoRoot, 'feature.ts'))).toBe(true)
    expect(existsSync(started.worktree!.path)).toBe(false)
    expect(loadTask(specRoot, 'T-02').worktree?.merged_at).toBe('2026-11-26T04:00:00.000Z')
  })

  it('存在并行任务时 C 级也自动起 worktree，发生真实合并冲突时返回冲突文件清单且不强行重置', () => {
    const { repoRoot, specRoot } = makeGitSpecRepo()
    writeTask(specRoot, 'T-01', { grade: 'C', state: 'implementing' })
    writeTask(specRoot, 'T-03', { grade: 'C', state: 'contracted' })

    const startCmd = createTaskStartCommand(() => specRoot, () => '2026-11-26T01:00:00.000Z')
    expect(startCmd.handler({ rawInput: 'T-03' }).kind).toBe('success')
    const wtPath = loadTask(specRoot, 'T-03').worktree!.path

    // 分支修改 README.md
    writeFileSync(join(wtPath, 'README.md'), 'branch change\n', 'utf8')
    git(['add', 'README.md'], wtPath)
    git(['commit', '-m', 'branch edit'], wtPath)

    // 主分支也修改 README.md 同一行制造真实冲突
    writeFileSync(join(repoRoot, 'README.md'), 'main change\n', 'utf8')
    git(['add', 'README.md'], repoRoot)
    git(['commit', '-m', 'main edit'], repoRoot)

    const submitCmd = createTaskSubmitCommand(() => specRoot, () => '2026-11-26T02:00:00.000Z')
    expect(submitCmd.handler({ rawInput: 'T-03' }).kind).toBe('success')
    const acceptCmd = createTaskAcceptCommand(() => specRoot, () => '2026-11-26T03:00:00.000Z')
    expect(acceptCmd.handler({ rawInput: 'T-03' }).kind).toBe('success')

    const mergeCmd = createTaskMergeCommand(() => specRoot, () => '2026-11-26T04:00:00.000Z')
    const conflictRes = mergeCmd.handler({ rawInput: 'T-03' })
    expect(conflictRes.kind).toBe('error')
    expect(conflictRes.text).toContain('README.md')
    // 绝不强行 reset：冲突现场仍在
    expect(listConflictFiles(repoRoot)).toContain('README.md')
    expect(readFileSync(join(repoRoot, 'README.md'), 'utf8')).toContain('<<<<<<<')
  })
})
