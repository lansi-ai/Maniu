import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

import {
  IllegalTransitionError,
  assertTaskId,
  canTransition,
  dependencyCycle,
  findByTitle,
  listTasks,
  loadTask,
  nextTaskId,
  openTask,
  pickTaskForSession,
  saveTask,
  titleScopeOf,
  transition,
  unknownDependencies,
} from '../src/kernel/task-store.js'
import { Task } from '../src/schema/spec.js'
import type { TaskState } from '../src/schema/spec.js'

const dirs: string[] = []
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})

const AT = '2026-11-02T15:00:00+08:00'

function newTask() {
  return openTask({ id: 'T-014', title: '佣金支持 0', grade: 'B', opened_at: AT })
}

/** 沿一串状态走到底，中间非法就直接抛。 */
function walk(states: TaskState[]) {
  let t = newTask()
  for (const s of states) t = transition(t, s, AT).task
  return t
}

describe('任务状态机', () => {
  it('主线链路可走通', () => {
    const t = walk(['contracted', 'implementing', 'verifying', 'closed'])
    expect(t.state).toBe('closed')
    expect(t.closed_at).toBe(AT)
  })

  it('开新任务一律从 drafting 起，closed_at 为 null', () => {
    const t = newTask()
    expect(t.state).toBe('drafting')
    expect(t.closed_at).toBeNull()
    expect(t.scope).toEqual({ irreversible: [], allowed_paths: [] })
  })

  it('跳跃转移被拒（drafting 不能直接到 verifying）', () => {
    const t = newTask()
    expect(() => transition(t, 'verifying', AT)).toThrow(IllegalTransitionError)
    try {
      transition(t, 'verifying', AT)
    } catch (err) {
      const e = err as IllegalTransitionError
      expect(e.from).toBe('drafting')
      expect(e.to).toBe('verifying')
      expect(e.taskId).toBe('T-014')
    }
  })

  it('closed 是终态，没有任何出边', () => {
    const t = walk(['contracted', 'implementing', 'verifying', 'closed'])
    for (const s of ['drafting', 'contracted', 'implementing', 'verifying', 'closed'] as const) {
      expect(canTransition('closed', s)).toBe(false)
    }
    expect(() => transition(t, 'implementing', AT)).toThrow(IllegalTransitionError)
  })

  it('退回边是合法的：验收不过回 implementing，契约变更回 contracted', () => {
    const v = walk(['contracted', 'implementing', 'verifying'])
    expect(transition(v, 'implementing', AT).task.state).toBe('implementing')

    const i = walk(['contracted', 'implementing'])
    expect(transition(i, 'contracted', AT).task.state).toBe('contracted')
  })

  it('收口工具的口径不改变状态图：drafting 与 contracted 到 closed 的边仍在', () => {
    // 这两条边留给人手改台账，模型侧的 task_close 另有一道「必须 verifying」的闸。
    expect(canTransition('drafting', 'closed')).toBe(true)
    expect(canTransition('contracted', 'closed')).toBe(true)
  })

  it('transition 不改入参（状态漂移的主要来源就是这个）', () => {
    const before = newTask()
    const snapshot = structuredClone(before)
    const { task: after } = transition(before, 'contracted', AT)

    expect(before).toEqual(snapshot)
    expect(after).not.toBe(before)
    expect(after.state).toBe('contracted')
  })

  it('每次转移产出一条可写日志的事件', () => {
    const { event } = transition(newTask(), 'contracted', AT)
    expect(event).toEqual({
      type: 'task/transition',
      task_id: 'T-014',
      from: 'drafting',
      to: 'contracted',
      at: AT,
    })
  })

  it('落盘后读回内容一致', () => {
    const root = mkdtempSync(join(tmpdir(), 'lcoder-task-'))
    dirs.push(root)

    const t = walk(['contracted', 'implementing'])
    saveTask(root, t)

    const back = loadTask(root, 'T-014')
    expect(back).toEqual(t)
    expect(listTasks(root).map(x => x.id)).toEqual(['T-014'])
  })
})

describe('立项时的编号与标题判定', () => {
  function taskAt(id: string, title = id) {
    return openTask({ id, title, grade: 'C', opened_at: AT })
  }

  it('编号从现有 T- 序号的最大值之后继续，两位起排', () => {
    expect(nextTaskId([])).toBe('T-01')
    expect(nextTaskId([taskAt('T-01'), taskAt('T-07'), taskAt('T-02')])).toBe('T-08')
    expect(nextTaskId([taskAt('T-99')])).toBe('T-100')
  })

  it('其它前缀的编号不参与 T- 计数', () => {
    expect(nextTaskId([taskAt('DEMO-01'), taskAt('W-09')])).toBe('T-01')
    expect(nextTaskId([taskAt('DEMO-01'), taskAt('T-03')])).toBe('T-04')
  })

  it('标题查重忽略全部空白与大小写差异', () => {
    const tasks = [taskAt('T-01', '  佣金下限 可配置 ')]
    const scope = titleScopeOf({})
    expect(findByTitle(tasks, '佣金下限可配置', scope)?.id).toBe('T-01')
    expect(findByTitle(tasks, '佣金下限  可配置', scope)?.id).toBe('T-01')
    expect(findByTitle(tasks, '另一个诉求', scope)).toBeUndefined()
  })

  it('标题查重只看同一需求、同一方案或无回指的任务', () => {
    const tasks = [
      openTask({ id: 'T-01', title: '同名', grade: 'C', opened_at: AT, requirement: 'REQ-01' }),
      openTask({ id: 'T-02', title: '同名', grade: 'C', opened_at: AT, requirement: 'REQ-02' }),
      openTask({ id: 'T-03', title: '同名', grade: 'C', opened_at: AT, proposal: 'P-01' }),
      openTask({ id: 'T-04', title: '同名', grade: 'C', opened_at: AT }),
    ]

    expect(findByTitle(tasks, '同名', titleScopeOf({ requirement: 'REQ-01' }))?.id).toBe('T-01')
    expect(findByTitle(tasks, '同名', titleScopeOf({ requirement: 'REQ-02' }))?.id).toBe('T-02')
    expect(findByTitle(tasks, '同名', titleScopeOf({ proposal: 'P-01' }))?.id).toBe('T-03')
    expect(findByTitle(tasks, '同名', titleScopeOf({}))?.id).toBe('T-04')
    // 需求优先于方案：新任务回指 REQ-02 时不再与同方案的 T-03 比较。
    expect(findByTitle(tasks, '同名', titleScopeOf({ requirement: 'REQ-09', proposal: 'P-01' })))
      .toBeUndefined()
  })

  it('回指字段是空白时按没有回指处理', () => {
    expect(titleScopeOf({ requirement: '   ' })).toEqual({ kind: 'unscoped' })
    expect(titleScopeOf({ proposal: '  ' })).toEqual({ kind: 'unscoped' })
    expect(titleScopeOf({ requirement: '  ', proposal: 'P-01' })).toEqual({ kind: 'proposal', id: 'P-01' })
  })

  it('编号形态与既有校验一致：不合法就抛', () => {
    expect(assertTaskId('T-014')).toBe('T-014')
    expect(() => assertTaskId('t-14')).toThrow(/非法的任务编号/)
  })
})

describe('按会话取任务', () => {
  const t1 = openTask({ id: 'T-01', title: 'T-01', grade: 'C', opened_at: AT })
  const t2 = { ...openTask({ id: 'T-02', title: 'T-02', grade: 'C', opened_at: AT }), session: 'session-B' }
  const tasks = [t1, t2]

  it('已认领该会话的任务优先，两条会话各看各的', () => {
    expect(pickTaskForSession(tasks, 'session-B')?.id).toBe('T-02')
    expect(pickTaskForSession(tasks, 'session-A')).toBeUndefined()
  })

  it('未认领且没配置任务时返回 undefined，不取看板第一条', () => {
    expect(pickTaskForSession(tasks, 'session-A')).toBeUndefined()
    expect(pickTaskForSession(tasks, undefined)).toBeUndefined()
    expect(pickTaskForSession(tasks, '')).toBeUndefined()
  })

  it('没有会话时按配置任务取，配了哪条就是哪条', () => {
    expect(pickTaskForSession(tasks, undefined, 'T-02')?.id).toBe('T-02')
    expect(pickTaskForSession(tasks, undefined, 'T-01')?.id).toBe('T-01')
  })

  it('认领优先于配置任务', () => {
    expect(pickTaskForSession(tasks, 'session-B', 'T-01')?.id).toBe('T-02')
  })

  it('认领失效（换机器或删会话）按未认领处理，只回落到配置任务，不抛', () => {
    expect(pickTaskForSession(tasks, 'session-gone')).toBeUndefined()
    expect(pickTaskForSession(tasks, 'session-gone', 'T-02')?.id).toBe('T-02')
  })

  it('配置的任务读不到就返回 undefined，由调用方按未归属面处理', () => {
    expect(pickTaskForSession([t1], 'session-x', 'T-09')).toBeUndefined()
    expect(pickTaskForSession([], 'session-B')).toBeUndefined()
  })
})
describe('依赖图', () => {
  const task = (id: string, dependsOn: string[] = []) => Task.parse({
    id, title: id, grade: 'B', state: 'drafting', depends_on: dependsOn, opened_at: '2026-11-06T10:00:00+08:00',
  })

  it('不成环时返回 undefined，能走回来时给出环上的编号', () => {
    const tasks = [task('T-01'), task('T-02', ['T-01']), task('T-03', ['T-02'])]

    expect(dependencyCycle(tasks, 'T-04', ['T-03'])).toBeUndefined()
    expect(dependencyCycle(tasks, 'T-01', ['T-03'])).toEqual(['T-01', 'T-03', 'T-02', 'T-01'])
    expect(dependencyCycle(tasks, 'T-02', ['T-02'])).toEqual(['T-02'])
  })

  it('引用不存在的任务由 unknownDependencies 报出来，环判定不受影响', () => {
    const tasks = [task('T-01')]

    expect(unknownDependencies(tasks, ['T-01', 'T-09'])).toEqual(['T-09'])
    expect(dependencyCycle(tasks, 'T-02', ['T-09'])).toBeUndefined()
  })
})
