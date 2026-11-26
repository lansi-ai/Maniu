/**
 * 人机命令 `task_start` / `task_submit` / `task_reopen` 的行为测。
 *
 * 三条边各钉住：正常转移只改状态；状态不符拒绝；前置不满足拒绝（依赖未收口、
 * 证据缺失或为空）；重复调用拒绝。留痕单独验证字段与写失败后的回执。
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'

import { createTaskReopenCommand, createTaskStartCommand, createTaskSubmitCommand } from '../src/commands/task-flow.js'
import { loadEvidence } from '../src/kernel/evidence-store.js'
import { openTask, saveTask, taskPath } from '../src/kernel/task-store.js'
import { transitionLogPath } from '../src/kernel/transition-log.js'
import { Task } from '../src/schema/spec.js'

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

/** 一个带 `.spec/tasks` 的临时规格根。 */
function makeSpec(): string {
  const repo = mkdtempSync(join(tmpdir(), 'lcoder-task-flow-'))
  dirs.push(repo)
  const root = join(repo, '.spec')
  mkdirSync(join(root, 'tasks'), { recursive: true })
  return root
}

interface TaskShape {
  readonly id?: string
  readonly state?: Task['state']
  readonly depends_on?: string[]
  readonly evidence_required?: string[]
}

/** 写一条任务；缺省是 T-01 的待开发任务。 */
function writeTask(root: string, shape: TaskShape = {}): void {
  const task = Task.parse({
    ...openTask({
      id: shape.id ?? 'T-01',
      title: '任务标题',
      grade: 'B',
      opened_at: '2026-11-04T10:00:00+08:00',
    }),
    state: shape.state ?? 'contracted',
    depends_on: shape.depends_on ?? [],
    evidence_required: shape.evidence_required ?? [],
  })
  saveTask(root, task)
}

/** 写一条非空证据；`content` 为空串时得到空文件。 */
function writeEvidence(root: string, name: string, content = '命令输出'): void {
  const dir = join(root, 'evidence', 'T-01')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, `${name}.log`), content, 'utf8')
}

function stateOf(root: string, id = 'T-01'): string {
  return Task.parse(parseYaml(readFileSync(taskPath(root, id), 'utf8'))).state
}

interface LogLine {
  readonly task_id: string
  readonly from: string
  readonly to: string
  readonly at: string
  readonly trigger: string
  readonly actor: string
  readonly reason?: string
}

/** 读出当前留痕；文件不存在时返回空数组。 */
function readLog(root: string, id = 'T-01'): LogLine[] {
  try {
    return readFileSync(transitionLogPath(root, id), 'utf8')
      .split('\n')
      .filter(line => line.trim() !== '')
      .map(line => JSON.parse(line) as LogLine)
  } catch {
    // 留痕文件还没创建：按空流水处理。
    return []
  }
}

function runStart(root: string, rawInput = 'T-01', at = '2026-11-05T10:00:00+08:00') {
  return createTaskStartCommand(root, () => at).handler({ rawInput })
}

function runSubmit(root: string, rawInput = 'T-01', at = '2026-11-05T10:00:00+08:00') {
  return createTaskSubmitCommand(root, () => at).handler({ rawInput })
}

function runReopen(root: string, rawInput = 'T-01', at = '2026-11-05T10:00:00+08:00') {
  return createTaskReopenCommand(root, () => at).handler({ rawInput })
}

describe('task_start', () => {
  it('待开发且无前置 → 进入开发中，只改状态', () => {
    const root = makeSpec()
    writeTask(root)
    const before = Task.parse(parseYaml(readFileSync(taskPath(root, 'T-01'), 'utf8')))

    const result = runStart(root)
    expect(result.kind).toBe('success')
    expect(result.text).toContain('开发中')
    expect(stateOf(root)).toBe('implementing')

    const after = Task.parse(parseYaml(readFileSync(taskPath(root, 'T-01'), 'utf8')))
    expect(after.title).toBe(before.title)
    expect(after.grade).toBe(before.grade)
    expect(after.closed_at).toBeNull()
  })

  it('状态不符 → 拒绝并给出下一步，任务文件不动', () => {
    const root = makeSpec()
    writeTask(root, { state: 'drafting' })

    const result = runStart(root)
    expect(result.kind).toBe('error')
    expect(result.text ?? '').toContain('起草中')
    expect(result.text ?? '').toContain('待开发')
    expect(stateOf(root)).toBe('drafting')
  })

  it('前置未收口 → 列出是哪条、现在什么状态，状态不变', () => {
    const root = makeSpec()
    writeTask(root, { id: 'T-02', state: 'implementing' })
    writeTask(root, { depends_on: ['T-02'] })

    const result = runStart(root)
    expect(result.kind).toBe('error')
    expect(result.text ?? '').toContain('T-02')
    expect(result.text ?? '').toContain('开发中')
    expect(result.text ?? '').toContain('还没收口')
    expect(stateOf(root)).toBe('contracted')
  })

  it('重复调用 → 第二次因状态不符被拒，留痕只有一行', () => {
    const root = makeSpec()
    writeTask(root)

    expect(runStart(root).kind).toBe('success')
    const again = runStart(root)
    expect(again.kind).toBe('error')
    expect(again.text ?? '').toContain('已经在开发中')
    expect(stateOf(root)).toBe('implementing')
    expect(readLog(root)).toHaveLength(1)
  })

  it('缺少编号或编号非法 → 报用法', () => {
    const root = makeSpec()
    expect((runStart(root, '').text ?? '')).toContain('/task_start')
    expect((runStart(root, '随便').text ?? '')).toContain('非法的任务编号')
    expect((runStart(root, 'T-01 多余参数').text ?? '')).toContain('/task_start')
  })
})

describe('task_submit', () => {
  it('证据齐全 → 进入验收中，留痕记录触发命令', () => {
    const root = makeSpec()
    writeTask(root, { state: 'implementing', evidence_required: ['build', 'test'] })
    writeEvidence(root, 'build')
    writeEvidence(root, 'test')

    const result = runSubmit(root)
    expect(result.kind).toBe('success')
    expect(result.text).toContain('验收中')
    expect(stateOf(root)).toBe('verifying')
    expect(readLog(root)[0]).toMatchObject({
      task_id: 'T-01',
      from: 'implementing',
      to: 'verifying',
      trigger: 'task_submit',
      actor: 'human',
    })
  })

  it('缺证据 → 列出缺哪几项与怎么补，状态不变', () => {
    const root = makeSpec()
    writeTask(root, { state: 'implementing', evidence_required: ['build', 'test'] })
    writeEvidence(root, 'build')

    const result = runSubmit(root)
    expect(result.kind).toBe('error')
    expect(result.text ?? '').toContain('缺 1 项证据')
    expect(result.text ?? '').toContain('test')
    expect(result.text ?? '').toContain('evidence_attach')
    expect(stateOf(root)).toBe('implementing')
    expect(readLog(root)).toHaveLength(0)
  })

  it('证据文件为空 → 与缺失同等拒绝，并说明空文件不算证据', () => {
    const root = makeSpec()
    writeTask(root, { state: 'implementing', evidence_required: ['build'] })
    writeEvidence(root, 'build', '')

    const result = runSubmit(root)
    expect(result.kind).toBe('error')
    expect(result.text ?? '').toContain('是空的')
    expect(stateOf(root)).toBe('implementing')
  })

  it('状态不符与重复调用 → 拒绝并给出下一步', () => {
    const root = makeSpec()
    writeTask(root, { state: 'contracted', evidence_required: [] })
    expect((runSubmit(root).text ?? '')).toContain('/task_start')
    expect(stateOf(root)).toBe('contracted')

    writeTask(root, { state: 'verifying' })
    const again = runSubmit(root)
    expect(again.kind).toBe('error')
    expect(again.text ?? '').toContain('已经在验收中')
    expect(stateOf(root)).toBe('verifying')
  })
})

describe('task_reopen', () => {
  it('可带原因退回开发中，留痕写进 reason', () => {
    const root = makeSpec()
    writeTask(root, { state: 'verifying' })

    const result = runReopen(root, 'T-01 构建证据对不上')
    expect(result.kind).toBe('success')
    expect(result.text).toContain('退回')
    expect(result.text).toContain('构建证据对不上')
    expect(stateOf(root)).toBe('implementing')
    expect(readLog(root)[0]).toMatchObject({
      from: 'verifying',
      to: 'implementing',
      trigger: 'task_reopen',
      actor: 'human',
      reason: '构建证据对不上',
    })
  })

  it('不带原因也能退回，留痕不写 reason', () => {
    const root = makeSpec()
    writeTask(root, { state: 'verifying' })

    expect(runReopen(root, 'T-01').kind).toBe('success')
    expect(stateOf(root)).toBe('implementing')
    expect(readLog(root)[0]?.reason).toBeUndefined()
  })

  it('状态不符与重复调用 → 拒绝', () => {
    const root = makeSpec()
    writeTask(root, { state: 'implementing' })
    expect((runReopen(root).text ?? '')).toContain('已经在开发中')
    expect(stateOf(root)).toBe('implementing')

    writeTask(root, { state: 'verifying' })
    expect(runReopen(root).kind).toBe('success')
    const again = runReopen(root)
    expect(again.kind).toBe('error')
    expect(again.text ?? '').toContain('不需要退回')
    expect(readLog(root)).toHaveLength(1)
  })

  it('原因过长 → 拒绝，状态不变', () => {
    const root = makeSpec()
    writeTask(root, { state: 'verifying' })
    const result = runReopen(root, `T-01 ${'很'.repeat(501)}`)
    expect(result.kind).toBe('error')
    expect(result.text ?? '').toContain('500')
    expect(stateOf(root)).toBe('verifying')
  })
})

describe('状态留痕', () => {
  it('留痕文件放在 transitions 子目录，不会混进证据清单', () => {
    const root = makeSpec()
    writeTask(root)
    expect(runStart(root).kind).toBe('success')

    expect(loadEvidence(root, 'T-01')).toEqual({})
    expect(readLog(root)).toHaveLength(1)
  })

  it('留痕写不进去 → 状态保持已改，回执如实说明失败', () => {
    const root = makeSpec()
    writeTask(root)
    // 把 transitions 占成一个普通文件：mkdir 失败，模拟证据目录不可写。
    mkdirSync(join(root, 'evidence', 'T-01'), { recursive: true })
    writeFileSync(join(root, 'evidence', 'T-01', 'transitions'), '占位', 'utf8')

    const result = runStart(root)
    expect(result.kind).toBe('success')
    expect(result.text ?? '').toContain('状态已变更')
    expect(result.text ?? '').toContain('留痕写不进去')
    expect(stateOf(root)).toBe('implementing')
  })
})
