// @vitest-environment jsdom
/** 多窗口任务编排记录：创建、追加、会话绑定、状态与耗时、项目隔离、保留上限与订阅。 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MAX_TASK_RUNS,
  appendRunSteps,
  createTaskRun,
  findRunBySessionId,
  listTaskRuns,
  summarizeTaskRun,
  subscribeTaskRuns,
  updateRunStep,
  type CreateTaskRunInput,
  type TaskRunRecord,
} from '../src/shell/task-runs.ts'

const PROJECT = 'E:\\Repo\\'
const OTHER = 'E:/Other'

function newRun(overrides: Partial<CreateTaskRunInput> = {}): TaskRunRecord {
  return createTaskRun({
    projectPath: PROJECT,
    kind: 'prototype',
    title: '生成项目原型（双端）',
    agentPreset: 'maniu-prototype',
    requirementId: 'REQ-01',
    requirementLabel: 'REQ-01 直销系统需求整理稿',
    createdAt: 100,
    steps: [{
      stepId: 'blueprint',
      role: 'orchestrator',
      stageLabel: '主执行编排',
      label: '蓝图梳理',
      status: 'running',
      startedAt: 100,
    }],
    ...overrides,
  })
}

beforeEach(() => {
  localStorage.clear()
  vi.useRealTimers()
})

describe('createTaskRun', () => {
  it('登记轮次元数据与首步，并按项目路径落盘', () => {
    const run = newRun()
    expect(run.kind).toBe('prototype')
    expect(run.requirementId).toBe('REQ-01')
    expect(run.steps).toHaveLength(1)
    expect(run.steps[0]).toMatchObject({
      stepId: 'blueprint',
      role: 'orchestrator',
      stageLabel: '主执行编排',
      status: 'running',
      startedAt: 100,
    })
    expect(listTaskRuns(PROJECT).map(item => item.runId)).toEqual([run.runId])
    expect(listTaskRuns(OTHER)).toEqual([])
  })

  it('路径归一化后读到同一份记录（斜杠方向、末尾斜杠与大小写）', () => {
    const run = newRun()
    expect(listTaskRuns('e:/repo').map(item => item.runId)).toEqual([run.runId])
    expect(listTaskRuns('E:/Repo///').map(item => item.runId)).toEqual([run.runId])
  })

  it('没有项目时只写进程内账本，不落 localStorage', () => {
    const run = newRun({ projectPath: null })
    expect(listTaskRuns(null).map(item => item.runId)).toEqual([run.runId])
    const keys = Object.keys(localStorage)
    expect(keys.filter(key => key.startsWith('lcoder.task-runs.'))).toEqual([])
  })

  it('按发起时间倒序保留最近 30 轮', () => {
    for (let index = 0; index < MAX_TASK_RUNS + 2; index += 1) {
      newRun({ title: `第 ${index} 轮`, createdAt: index })
    }
    const runs = listTaskRuns(PROJECT)
    expect(runs).toHaveLength(MAX_TASK_RUNS)
    expect(runs[0]?.title).toBe(`第 ${MAX_TASK_RUNS + 1} 轮`)
    expect(runs.at(-1)?.title).toBe('第 2 轮')
  })
})

describe('appendRunSteps', () => {
  it('登记整批子任务，重复登记同一步骤时就地更新而不是追加', () => {
    const run = newRun()
    const first = appendRunSteps(PROJECT, run.runId, [
      {
        stepId: 'portal-user',
        role: 'subtask',
        stageLabel: '用户端（1 步）',
        label: '用户端 · 整体生成',
        description: '覆盖模块：会员登录',
        status: 'pending',
      },
      {
        stepId: 'portal-admin',
        role: 'subtask',
        stageLabel: '管理端（1 步）',
        label: '管理端 · 整体生成',
        status: 'pending',
      },
    ])
    expect(first?.steps.map(step => step.stepId)).toEqual(['blueprint', 'portal-user', 'portal-admin'])

    const second = appendRunSteps(PROJECT, run.runId, [{
      stepId: 'portal-user',
      role: 'subtask',
      stageLabel: '用户端（1 步）',
      label: '用户端 · 整体生成（重跑）',
      status: 'pending',
    }])
    expect(second?.steps).toHaveLength(3)
    const portalUser = second?.steps.find(step => step.stepId === 'portal-user')
    expect(portalUser?.label).toBe('用户端 · 整体生成（重跑）')
    expect(portalUser?.description).toBe('覆盖模块：会员登录')
  })

  it('轮次不存在时返回 null 且不写坏账本', () => {
    expect(appendRunSteps(PROJECT, 'run-missing', [])).toBeNull()
  })
})

describe('updateRunStep', () => {
  it('绑定会话并进入运行态，完成时按开始时刻补齐耗时', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 0, 1, 10, 0, 0))
    const run = newRun({ createdAt: Date.now() })
    updateRunStep(PROJECT, run.runId, 'blueprint', {
      sessionId: 'session-blueprint',
      status: 'running',
      startedAt: Date.now(),
    })
    vi.setSystemTime(new Date(2026, 0, 1, 10, 0, 9, 400))
    const updated = updateRunStep(PROJECT, run.runId, 'blueprint', { status: 'done' })
    expect(updated?.steps[0]).toMatchObject({
      sessionId: 'session-blueprint',
      status: 'done',
      durationMs: 9_400,
    })
    vi.useRealTimers()
  })

  it('失败步骤同样补齐耗时，未知轮次或步骤返回 null', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 0, 1, 10, 0, 0))
    const run = newRun()
    updateRunStep(PROJECT, run.runId, 'blueprint', { startedAt: 1_000 })
    vi.setSystemTime(4_000)
    const updated = updateRunStep(PROJECT, run.runId, 'blueprint', { status: 'failed' })
    expect(updated?.steps[0]?.durationMs).toBe(3_000)
    expect(updateRunStep(PROJECT, 'run-missing', 'blueprint', { status: 'done' })).toBeNull()
    expect(updateRunStep(PROJECT, run.runId, 'step-missing', { status: 'done' })).toBeNull()
    vi.useRealTimers()
  })
})

describe('findRunBySessionId', () => {
  it('返回命中的轮次、步骤与序号', () => {
    const run = newRun()
    appendRunSteps(PROJECT, run.runId, [{
      stepId: 'portal-user',
      role: 'subtask',
      stageLabel: '用户端（1 步）',
      label: '用户端 · 整体生成',
      status: 'running',
      sessionId: 'session-user',
    }])
    const match = findRunBySessionId(PROJECT, 'session-user')
    expect(match?.run.runId).toBe(run.runId)
    expect(match?.step.stepId).toBe('portal-user')
    expect(match?.stepIndex).toBe(1)
    expect(findRunBySessionId(PROJECT, 'session-other')).toBeNull()
  })
})

describe('summarizeTaskRun', () => {
  it('运行优先、其次失败，全完成才算完成', () => {
    const run = newRun()
    appendRunSteps(PROJECT, run.runId, [
      { stepId: 'portal-user', role: 'subtask', stageLabel: '用户端', label: '用户端', status: 'done' },
      { stepId: 'portal-admin', role: 'subtask', stageLabel: '管理端', label: '管理端', status: 'failed' },
    ])
    const pending = listTaskRuns(PROJECT)[0] as TaskRunRecord
    expect(summarizeTaskRun(pending)).toMatchObject({
      total: 3,
      running: 1,
      done: 1,
      failed: 1,
      pending: 0,
      status: 'running',
    })

    updateRunStep(PROJECT, run.runId, 'blueprint', { status: 'done' })
    const failed = listTaskRuns(PROJECT)[0] as TaskRunRecord
    expect(summarizeTaskRun(failed)).toMatchObject({ status: 'failed', percent: 67 })
  })

  it('全部完成时状态为 done，空轮次保持等待中', () => {
    const run = createTaskRun({
      projectPath: PROJECT,
      kind: 'custom',
      title: '空轮次',
      agentPreset: 'maniu-pm',
      createdAt: 1,
    })
    expect(summarizeTaskRun(run)).toMatchObject({ total: 0, percent: 0, status: 'pending' })
    appendRunSteps(PROJECT, run.runId, [{
      stepId: 'only',
      role: 'subtask',
      stageLabel: '单步',
      label: '单步',
      status: 'done',
      durationMs: 10,
    }])
    expect(summarizeTaskRun(listTaskRuns(PROJECT)[0] as TaskRunRecord).status).toBe('done')
  })
})

describe('subscribeTaskRuns', () => {
  it('写入后通知订阅者，取消订阅后不再通知', () => {
    const listener = vi.fn()
    const off = subscribeTaskRuns(listener)
    const run = newRun()
    expect(listener).toHaveBeenCalledTimes(1)
    updateRunStep(PROJECT, run.runId, 'blueprint', { status: 'done' })
    expect(listener).toHaveBeenCalledTimes(2)
    off()
    updateRunStep(PROJECT, run.runId, 'blueprint', { status: 'failed' })
    expect(listener).toHaveBeenCalledTimes(2)
  })
})
