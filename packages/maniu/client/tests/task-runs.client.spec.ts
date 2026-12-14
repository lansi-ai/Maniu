// @vitest-environment jsdom
/** 多窗口任务编排记录：创建、追加、会话绑定、状态与耗时、项目隔离、保留上限与订阅。 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MAX_TASK_RUNS,
  aggregateRunUsage,
  appendRunSteps,
  createTaskRun,
  csvLine,
  dismissTaskRun,
  estimateRunCostCny,
  filterTaskRuns,
  findRunBySessionId,
  finishTaskRun,
  groupTaskRuns,
  isPausedTaskRun,
  listTaskRuns,
  reconcileRunStatus,
  sortTaskRuns,
  summarizeTaskRun,
  subscribeTaskRuns,
  taskRunCsvRows,
  updateRunStep,
  runDuration,
  setTaskRunModel,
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

  it('按发起时间倒序保留最近 200 轮', () => {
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

describe('运行编号与台账字段', () => {
  it('RUN 编号按项目单调递增，同名任务也各自成轮', () => {
    const first = newRun({ title: '生成项目原型' })
    const second = newRun({ title: '生成项目原型' })
    const third = newRun({ title: '生成项目原型' })
    expect([first.displayId, second.displayId, third.displayId]).toEqual(['RUN-001', 'RUN-002', 'RUN-003'])
    expect([first.runSeq, second.runSeq, third.runSeq]).toEqual([1, 2, 3])
    const listed = listTaskRuns(PROJECT)
    expect(listed.map(run => run.displayId)).toEqual(['RUN-003', 'RUN-002', 'RUN-001'])
    // 重新读取仍按水位延续，不重复发号。
    expect(newRun({ title: '生成项目原型' }).displayId).toBe('RUN-004')
  })

  it('多步 Token 与成本自动累加；未知费率不冒充 ¥0.00', () => {
    const run = newRun()
    appendRunSteps(PROJECT, run.runId, [
      {
        stepId: 'user',
        role: 'subtask',
        stageLabel: '用户端',
        label: '用户端',
        status: 'done',
        usage: { inputTokens: 1000, cacheReadTokens: 200, outputTokens: 300, costCny: 0.12 },
      },
      {
        stepId: 'admin',
        role: 'subtask',
        stageLabel: '管理端',
        label: '管理端',
        status: 'done',
        usage: { inputTokens: 2000, cacheReadTokens: 400, outputTokens: 500, costCny: 0.24 },
      },
    ])
    const updated = listTaskRuns(PROJECT)[0] as TaskRunRecord
    expect(aggregateRunUsage(updated)).toEqual({
      inputTokens: 3000,
      cacheReadTokens: 600,
      outputTokens: 800,
      costCny: 0.36,
    })
    const free = estimateRunCostCny('hy4-flash-free', { inputTokens: 100, cacheReadTokens: 0, outputTokens: 10 })
    expect(free).toBe(0)
    expect(estimateRunCostCny('unknown-model', { inputTokens: 100, cacheReadTokens: 0, outputTokens: 10 })).toBeUndefined()
    const noRate = newRun({ model: 'unknown-model' })
    updateRunStep(PROJECT, noRate.runId, 'blueprint', {
      status: 'done',
      usage: { inputTokens: 10, cacheReadTokens: 0, outputTokens: 1 },
    })
    expect(aggregateRunUsage(listTaskRuns(PROJECT)[0] as TaskRunRecord).costCny).toBeUndefined()
    const rated = newRun({ model: 'deepseek-flash' })
    updateRunStep(PROJECT, rated.runId, 'blueprint', {
      status: 'done',
      usage: { inputTokens: 1_000_000, cacheReadTokens: 0, outputTokens: 0 },
    })
    expect(aggregateRunUsage(listTaskRuns(PROJECT)[0] as TaskRunRecord).costCny).toBe(1)
  })

  it('按结束时刻收口并保留诊断与产出文件', () => {
    const run = newRun()
    const finished = finishTaskRun(PROJECT, run.runId, {
      endedAt: 1_600,
      diagnostic: '完整度校验失败',
      artifacts: [{ path: '.spec/prototypes/__project__/blueprint.json' }],
    })
    expect(finished).toMatchObject({
      endedAt: 1_600,
      durationMs: 1_500,
      diagnostic: '完整度校验失败',
      artifacts: [{ path: '.spec/prototypes/__project__/blueprint.json' }],
    })
  })

  it('执行参数随记录持久化，重新读取仍是同一份键值', () => {
    const params = [
      { label: '生成范围', value: '双端' },
      { label: '生成模式', value: '全量' },
      { label: '用户端配置', value: '轻玻璃 · 自适应 · 商城零售 · 亮色 + 暗夜' },
    ]
    const run = newRun({ params })
    const listed = listTaskRuns(PROJECT)[0] as TaskRunRecord
    expect(listed.params).toEqual(params)
    expect(run.params).toEqual(params)
    // 空白键值不入账，避免历史页出现空行。
    const sparse = newRun({ params: [{ label: '', value: 'x' }, { label: '操作类型', value: '' }] })
    expect(listTaskRuns(PROJECT).find(item => item.runId === sparse.runId)?.params).toBeUndefined()
    expect(setTaskRunModel(PROJECT, sparse.runId, 'deepseek-flash')?.model).toBe('deepseek-flash')
  })

  it('已完成但缺 endedAt 的旧记录按子步骤耗时汇总，不随当前时间上涨', () => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)
    const run = createTaskRun({
      projectPath: PROJECT,
      kind: 'prototype',
      title: '旧记录',
      agentPreset: 'maniu-prototype',
      startedAt: 100,
    })
    appendRunSteps(PROJECT, run.runId, [
      { stepId: 'first', role: 'orchestrator', stageLabel: '编排', label: '第一步', status: 'done', startedAt: 100, durationMs: 400 },
      { stepId: 'second', role: 'subtask', stageLabel: '用户端', label: '第二步', status: 'done', startedAt: 500, durationMs: 600 },
    ])
    const stored = listTaskRuns(PROJECT)[0] as TaskRunRecord
    expect(stored.endedAt).toBe(1_100)
    expect(stored.durationMs).toBe(1_000)
    expect(runDuration(stored)).toBe(1_000)
    // 无论过多久重新读取，耗时都沿用子步骤之和，而不是 now - startedAt。
    vi.setSystemTime(10_000 + 86_400_000)
    const reread = listTaskRuns(PROJECT)[0] as TaskRunRecord
    expect(reread.durationMs).toBe(1_000)
    expect(runDuration(reread)).toBe(1_000)
    vi.useRealTimers()
  })

  it('收口不传 usage 时按全部步骤累加，父记录不会只剩最后一步', () => {
    const run = newRun({ model: 'deepseek-flash' })
    appendRunSteps(PROJECT, run.runId, [
      { stepId: 'user', role: 'subtask', stageLabel: '用户端', label: '用户端', status: 'done', usage: { inputTokens: 1_000, cacheReadTokens: 100, outputTokens: 50 } },
      { stepId: 'admin', role: 'subtask', stageLabel: '管理端', label: '管理端', status: 'done', usage: { inputTokens: 2_000, cacheReadTokens: 200, outputTokens: 100 } },
    ])
    updateRunStep(PROJECT, run.runId, 'blueprint', {
      status: 'done',
      usage: { inputTokens: 500, cacheReadTokens: 50, outputTokens: 10 },
    })
    const finished = finishTaskRun(PROJECT, run.runId, { summary: '完成' })
    expect(finished?.usage).toMatchObject({
      inputTokens: 3_500,
      cacheReadTokens: 350,
      outputTokens: 160,
    })
  })
})

describe('reconcileRunStatus', () => {
  it('失败步骤人工续跑并完成后清除旧诊断，重算总状态、耗时与 Token', () => {
    const run = createTaskRun({
      projectPath: PROJECT,
      kind: 'prototype',
      title: '原型分片续跑',
      agentPreset: 'maniu-prototype',
      createdAt: 1_000,
      startedAt: 1_000,
      model: 'deepseek-flash',
      steps: [
        {
          stepId: 'shell-user',
          role: 'subtask',
          stageLabel: '用户端',
          label: '用户端 · 外壳',
          status: 'done',
          startedAt: 1_000,
          durationMs: 1_000,
          usage: { inputTokens: 100, cacheReadTokens: 10, outputTokens: 20 },
        },
        {
          stepId: 'chunk-user-1',
          role: 'subtask',
          stageLabel: '用户端',
          label: '用户端 · 分片 1',
          status: 'failed',
          startedAt: 2_000,
          durationMs: 1_000,
          errorSummary: '网络中断',
        },
      ],
    })
    finishTaskRun(PROJECT, run.runId, { endedAt: 3_000, diagnostic: '网络中断', summary: '生成失败' })

    // 人工续跑：失败步骤切回运行中并清掉自身错误；显式给起点让耗时断言可复现。
    updateRunStep(PROJECT, run.runId, 'chunk-user-1', {
      status: 'running',
      startedAt: 2_000,
      errorSummary: null,
    })
    const resumed = listTaskRuns(PROJECT)[0] as TaskRunRecord
    expect(resumed.steps[1]?.errorSummary).toBeUndefined()

    updateRunStep(PROJECT, run.runId, 'chunk-user-1', {
      status: 'done',
      durationMs: 4_000,
      usage: { inputTokens: 1_000, cacheReadTokens: 100, outputTokens: 500 },
    })
    const reconciled = reconcileRunStatus(PROJECT, run.runId)

    expect(reconciled?.diagnostic).toBeUndefined()
    expect(reconciled?.summary).toBe('生成失败')
    expect(reconciled).toMatchObject({ endedAt: 6_000, durationMs: 5_000 })
    expect(summarizeTaskRun(reconciled as TaskRunRecord)).toMatchObject({ status: 'done', done: 2 })
    expect(reconciled?.usage).toMatchObject({
      inputTokens: 1_100,
      cacheReadTokens: 110,
      outputTokens: 520,
    })
  })

  it('前序已完成、末步等待时保持 pending 且不残留过期诊断', () => {
    const run = createTaskRun({
      projectPath: PROJECT,
      kind: 'prototype',
      title: '剩余步骤待续跑',
      agentPreset: 'maniu-prototype',
      createdAt: 1_000,
      startedAt: 1_000,
      steps: [
        {
          stepId: 'shell-user',
          role: 'subtask',
          stageLabel: '用户端',
          label: '用户端 · 外壳',
          status: 'done',
          startedAt: 1_000,
          durationMs: 1_000,
        },
        {
          stepId: 'chunk-user-1',
          role: 'subtask',
          stageLabel: '用户端',
          label: '用户端 · 分片 1',
          status: 'pending',
        },
      ],
    })
    finishTaskRun(PROJECT, run.runId, {
      endedAt: 2_000,
      diagnostic: '生成中断，可继续剩余步骤',
      summary: '生成失败',
    })

    const reconciled = reconcileRunStatus(PROJECT, run.runId)

    expect(summarizeTaskRun(reconciled as TaskRunRecord)).toMatchObject({ status: 'pending', done: 1, pending: 1 })
    expect(reconciled?.diagnostic).toBeUndefined()
    expect(reconciled?.endedAt).toBeUndefined()
    expect(reconciled?.summary).toBe('生成失败')
  })

  it('轮次不存在时返回 null', () => {
    expect(reconcileRunStatus(PROJECT, 'run-missing')).toBeNull()
  })
})

describe('续跑耗时', () => {
  it('切回运行中清掉旧的结束时刻，耗时只累计活跃步骤', () => {
    const run = newRun()
    updateRunStep(PROJECT, run.runId, 'blueprint', { status: 'failed', startedAt: 100, durationMs: 1_500 })
    finishTaskRun(PROJECT, run.runId, { endedAt: 5_000 })
    const settled = listTaskRuns(PROJECT)[0] as TaskRunRecord
    expect(settled.endedAt).toBe(5_000)
    expect(settled.durationMs).toBe(4_900)

    const resumed = updateRunStep(PROJECT, run.runId, 'blueprint', { status: 'running', startedAt: 10_000 })
    expect(resumed?.endedAt).toBeUndefined()
    expect(resumed?.durationMs).toBeUndefined()
    expect(resumed?.steps[0]?.durationMs).toBe(1_500)
    // 已结束步骤 1500 + 本段已跑 5000；中间 5000–10000 的暂停空档不算。
    expect(runDuration(resumed as TaskRunRecord, 15_000)).toBe(6_500)
  })

  it('续跑再次结束把本段耗时累加回去，不丢失前序耗时', () => {
    const run = newRun()
    updateRunStep(PROJECT, run.runId, 'blueprint', { status: 'failed', startedAt: 100, durationMs: 1_500 })
    updateRunStep(PROJECT, run.runId, 'blueprint', { status: 'running', startedAt: 10_000 })

    vi.useFakeTimers()
    vi.setSystemTime(20_000)
    const done = updateRunStep(PROJECT, run.runId, 'blueprint', { status: 'done' })
    vi.useRealTimers()

    expect(done?.steps[0]?.durationMs).toBe(11_500)
    expect(runDuration(done as TaskRunRecord)).toBe(11_500)
  })

  it('续跑同时清掉忽略标记，重新进入需处理视野', () => {
    const run = newRun()
    updateRunStep(PROJECT, run.runId, 'blueprint', { status: 'failed', startedAt: 100, durationMs: 1_000 })
    dismissTaskRun(PROJECT, run.runId)
    expect(listTaskRuns(PROJECT)[0]?.dismissed).toBe(true)

    updateRunStep(PROJECT, run.runId, 'blueprint', { status: 'running', startedAt: 10_000 })
    expect(listTaskRuns(PROJECT)[0]?.dismissed).toBeUndefined()
  })
})

describe('dismissTaskRun', () => {
  it('忽略后不再进需处理筛选与红灯，历史与用量统计照常保留', () => {
    const run = newRun()
    updateRunStep(PROJECT, run.runId, 'blueprint', {
      status: 'failed',
      errorSummary: '网络中断',
      usage: { inputTokens: 120, cacheReadTokens: 30, outputTokens: 40 },
    })
    expect(filterTaskRuns(listTaskRuns(PROJECT), '', 'failed').map(item => item.runId)).toEqual([run.runId])

    const dismissed = dismissTaskRun(PROJECT, run.runId)
    expect(dismissed?.dismissed).toBe(true)
    expect(summarizeTaskRun(dismissed as TaskRunRecord)).toMatchObject({ status: 'failed', dismissed: true })
    expect(filterTaskRuns(listTaskRuns(PROJECT), '', 'failed')).toEqual([])
    expect(filterTaskRuns(listTaskRuns(PROJECT), '', 'all').map(item => item.runId)).toEqual([run.runId])
    expect(aggregateRunUsage(dismissed as TaskRunRecord)).toMatchObject({
      inputTokens: 120,
      cacheReadTokens: 30,
      outputTokens: 40,
    })
  })

  it('轮次不存在时返回 null，可恢复回未忽略', () => {
    const run = newRun()
    expect(dismissTaskRun(PROJECT, 'run-missing')).toBeNull()
    dismissTaskRun(PROJECT, run.runId)
    expect(dismissTaskRun(PROJECT, run.runId, false)?.dismissed).toBe(false)
  })
})

describe('筛选、分组与排序', () => {
  function seedRuns(): { readonly costRun: TaskRunRecord; readonly durationRun: TaskRunRecord } {
    const costRun = newRun({ title: '评审', createdAt: 300, startedAt: 300, kind: 'requirement-review' })
    updateRunStep(PROJECT, costRun.runId, 'blueprint', {
      status: 'done',
      startedAt: 300,
      durationMs: 3_000,
      usage: { inputTokens: 1, cacheReadTokens: 0, outputTokens: 1, costCny: 0.3 },
    })
    const durationRun = newRun({ title: '原型', createdAt: 200, startedAt: 200 })
    updateRunStep(PROJECT, durationRun.runId, 'blueprint', { status: 'done', startedAt: 200, durationMs: 9_000 })
    return { costRun, durationRun }
  }

  it('搜索 RUN 编号、任务与人员字段', () => {
    const { costRun, durationRun } = seedRuns()
    expect(filterTaskRuns(listTaskRuns(PROJECT), 'RUN-002', 'all').map(run => run.runId))
      .toEqual([durationRun.runId])
    expect(filterTaskRuns(listTaskRuns(PROJECT), '评审', 'all').map(run => run.runId))
      .toEqual([costRun.runId])
    expect(filterTaskRuns(listTaskRuns(PROJECT), '', 'running')).toEqual([])
  })

  it('需处理筛选同时收半路暂停的轮次', () => {
    const paused = createTaskRun({
      projectPath: PROJECT,
      kind: 'prototype',
      title: '半路暂停的原型',
      agentPreset: 'maniu-prototype',
      createdAt: 500,
      steps: [
        { stepId: 'blueprint', role: 'orchestrator', stageLabel: '编排', label: '蓝图', status: 'done', startedAt: 500, durationMs: 1_000 },
        { stepId: 'shell-user', role: 'subtask', stageLabel: '用户端', label: '外壳', status: 'done', startedAt: 1_500, durationMs: 1_000 },
        { stepId: 'chunk-user-c1', role: 'subtask', stageLabel: '用户端', label: '分片 1', status: 'done', startedAt: 2_500, durationMs: 1_000 },
        { stepId: 'chunk-user-c2', role: 'subtask', stageLabel: '用户端', label: '分片 2', status: 'pending' },
        { stepId: 'chunk-user-c3', role: 'subtask', stageLabel: '用户端', label: '分片 3', status: 'pending' },
        { stepId: 'chunk-user-c4', role: 'subtask', stageLabel: '用户端', label: '分片 4', status: 'pending' },
        { stepId: 'chunk-user-c5', role: 'subtask', stageLabel: '用户端', label: '分片 5', status: 'pending' },
        { stepId: 'chunk-user-c6', role: 'subtask', stageLabel: '用户端', label: '分片 6', status: 'pending' },
      ],
    })
    const queued = newRun({ title: '刚排队', createdAt: 600 })
    const runs = listTaskRuns(PROJECT)
    expect(summarizeTaskRun(paused)).toMatchObject({ status: 'pending', done: 3, pending: 5 })
    expect(isPausedTaskRun(paused)).toBe(true)
    expect(isPausedTaskRun(queued)).toBe(false)
    expect(filterTaskRuns(runs, '', 'failed').map(run => run.runId)).toEqual([paused.runId])
  })

  it('按任务与类型聚合，组内汇总耗时及成本', () => {
    seedRuns()
    const runs = listTaskRuns(PROJECT)
    const byTask = groupTaskRuns(runs, 'task')
    expect(byTask[0]?.key).toBe('REQ-01')
    expect(byTask[0]?.runs).toHaveLength(2)
    expect(byTask[0]?.durationMs).toBeGreaterThanOrEqual(12_000)
    const byKind = groupTaskRuns(runs, 'kind')
    expect(byKind.map(group => group.key).sort()).toEqual(['prototype', 'requirement-review'])
  })

  it('按耗时与成本升降序排序，缺成本排最后', () => {
    const { costRun, durationRun } = seedRuns()
    const runs = listTaskRuns(PROJECT)
    expect(sortTaskRuns(runs, 'durationMs', 'desc')[0]?.runId).toBe(durationRun.runId)
    expect(sortTaskRuns(runs, 'costCny', 'asc').at(-1)?.runId).toBe(durationRun.runId)
    expect(sortTaskRuns(runs, 'id', 'asc')[0]?.runId).toBe(costRun.runId)
  })
})

describe('CSV 导出', () => {
  it('含逗号、引号与换行的字段整体加引号并翻倍内部引号', () => {
    expect(csvLine(['a,b', 'he said "hi"', 'line\nbreak']))
      .toBe('"a,b","he said ""hi""","line\nbreak"')
  })

  it('按给定列生成表头与数据行', () => {
    newRun()
    const run = listTaskRuns(PROJECT)[0] as TaskRunRecord
    const csv = taskRunCsvRows([run], [
      { header: 'ID', value: item => item.displayId },
      { header: 'Task', value: item => item.title },
    ])
    expect(csv.split('\r\n')[0]).toBe('ID,Task')
    expect(csv).toContain(run.displayId)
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
