/**
 * 全链路真实文件测试：起草 → 待开发 → 开发中 → 验收中 → 已收口。
 *
 * 每一步都走真实的命令或工具（`/task_split_ready`、`/task_start`、`evidence_attach`、
 * `/task_submit`、`task_close`），任务与证据都落在临时 `.spec` 目录里。中间每一步
 * 也故意试一次跳步，确认前置缺失会停住而不是静默推进。
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'

import { createTaskSplitReadyCommand } from '../src/commands/task-split-ready.js'
import { createTaskStartCommand, createTaskSubmitCommand } from '../src/commands/task-flow.js'
import { transitionLogPath } from '../src/kernel/transition-log.js'
import { openTask, saveTask, taskPath } from '../src/kernel/task-store.js'
import { Task } from '../src/schema/spec.js'
import { createEditTools } from '../src/tools/edit-tools.js'
import { createTaskTools } from '../src/tools/task-tools.js'

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

/** 一个只有 `.spec/tasks` 的临时规格根。 */
function makeSpec(): string {
  const repo = mkdtempSync(join(tmpdir(), 'lcoder-task-chain-'))
  dirs.push(repo)
  const root = join(repo, '.spec')
  mkdirSync(join(root, 'tasks'), { recursive: true })
  return root
}

function writeTask(root: string, state: Task['state'] = 'drafting'): void {
  saveTask(root, Task.parse({
    ...openTask({
      id: 'T-01',
      title: '报销表单补充错误提示',
      grade: 'B',
      opened_at: '2026-11-04T10:00:00+08:00',
      proposal: 'P-01',
      evidence_required: ['build', 'test'],
    }),
    state,
    role: 'dev',
  }))
}

function stateOf(root: string): string {
  return Task.parse(parseYaml(readFileSync(taskPath(root, 'T-01'), 'utf8'))).state
}

async function callTool(
  root: string,
  toolName: string,
  args: Record<string, unknown>,
  factory: (specRoot: string) => readonly { readonly name: string }[] = createTaskTools,
) {
  const tool = factory(root).find(item => item.name === toolName)
  if (tool === undefined) throw new Error(`没有这个工具：${toolName}`)
  const exec = (tool as unknown as { execute: (a: unknown, e: unknown) => Promise<unknown> }).execute
  return await exec(args, {}) as Record<string, unknown>
}

function runSplitReady(root: string) {
  return createTaskSplitReadyCommand(root, () => '2026-11-05T09:00:00+08:00').handler({ rawInput: 'T-01' })
}

function runStart(root: string) {
  return createTaskStartCommand(root, () => '2026-11-05T10:00:00+08:00').handler({ rawInput: 'T-01' })
}

function runSubmit(root: string) {
  return createTaskSubmitCommand(root, () => '2026-11-05T11:00:00+08:00').handler({ rawInput: 'T-01' })
}

interface LogLine {
  readonly from: string
  readonly to: string
  readonly trigger: string
  readonly actor: string
}

function readLog(root: string): LogLine[] {
  return readFileSync(transitionLogPath(root, 'T-01'), 'utf8')
    .split('\n')
    .filter(line => line.trim() !== '')
    .map(line => JSON.parse(line) as LogLine)
}

describe('任务全链路', () => {
  it('起草 → 待开发 → 开发中 → 验收中 → 已收口，每步只有该步能走', async () => {
    const root = makeSpec()
    writeTask(root)

    // 跳步停住：起草态不能直接开始开发，也不能提交验收。
    expect(runStart(root).kind).toBe('error')
    expect(runSubmit(root).kind).toBe('error')
    expect(stateOf(root)).toBe('drafting')

    const split = runSplitReady(root)
    expect(split.kind).toBe('success')
    expect(stateOf(root)).toBe('contracted')

    // 还停在待开发时，提交验收必须停住。
    expect(runSubmit(root).kind).toBe('error')
    expect(stateOf(root)).toBe('contracted')

    const start = runStart(root)
    expect(start.kind).toBe('success')
    expect(stateOf(root)).toBe('implementing')

    // 证据未挂时提交验收必须停住，并指出缺哪几项。
    const blocked = runSubmit(root)
    expect(blocked.kind).toBe('error')
    expect(blocked.text ?? '').toContain('缺 2 项证据')
    expect(stateOf(root)).toBe('implementing')

    await callTool(root, 'evidence_attach', { task_id: 'T-01', kind: 'build', content: 'build ok' }, createEditTools)
    await callTool(root, 'evidence_attach', { task_id: 'T-01', kind: 'test', content: 'test ok' }, createEditTools)

    const submit = runSubmit(root)
    expect(submit.kind).toBe('success')
    expect(stateOf(root)).toBe('verifying')

    const close = await callTool(root, 'task_close', { task_id: 'T-01' })
    expect(close).toMatchObject({
      ok: true,
      state: 'closed',
      transition_log: { written: true },
    })
    expect(stateOf(root)).toBe('closed')

    // 收口后再试前面的命令都应停住。
    expect(runStart(root).kind).toBe('error')
    expect(runSubmit(root).kind).toBe('error')
    expect(stateOf(root)).toBe('closed')

    expect(readLog(root).map(({ from, to, trigger, actor }) => ({ from, to, trigger, actor }))).toEqual([
      { from: 'drafting', to: 'contracted', trigger: 'task_split_ready', actor: 'human' },
      { from: 'contracted', to: 'implementing', trigger: 'task_start', actor: 'human' },
      { from: 'implementing', to: 'verifying', trigger: 'task_submit', actor: 'human' },
      { from: 'verifying', to: 'closed', trigger: 'task_close', actor: 'model' },
    ])
  })

  it('前置依赖未收口时，开始开发在真实文件上停住', () => {
    const root = makeSpec()
    saveTask(root, Task.parse({
      ...openTask({
        id: 'T-02',
        title: '前置任务',
        grade: 'B',
        opened_at: '2026-11-04T09:00:00+08:00',
      }),
      state: 'implementing',
    }))
    saveTask(root, Task.parse({
      ...openTask({
        id: 'T-01',
        title: '依赖前置的任务',
        grade: 'B',
        opened_at: '2026-11-04T10:00:00+08:00',
        depends_on: ['T-02'],
      }),
      state: 'contracted',
    }))

    const result = runStart(root)
    expect(result.kind).toBe('error')
    expect(result.text ?? '').toContain('T-02')
    expect(result.text ?? '').toContain('还没收口')
    expect(stateOf(root)).toBe('contracted')
  })
})
