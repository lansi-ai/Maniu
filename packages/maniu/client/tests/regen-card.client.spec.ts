/**
 * T-356 / T-359：原型生成浮卡按实时阶段真实推进、进度百分比单调有界，且所有文案都是人话。
 */
import { describe, expect, it } from 'vitest'

import { estimatePrototypeProgress, planOverallPercent, planStepLocalPercent, prototypeRegenCardView } from '../src/prototype/regen-card.ts'
import type { PrototypeRegenPhase } from '../src/prototype/regen-card.ts'
import type { OpLiveFeed } from '../src/shell/op-live-feed.ts'
import type { OperationCardView, OperationStatus } from '../src/shell/operation-cards.tsx'
import { translate, type Translate } from '../src/locale.ts'

const t: Translate = (key, params) => translate('zh', key, params)

function feed(overrides: Partial<OpLiveFeed> = {}): OpLiveFeed {
  return { phase: 'connecting', step: 1, snippet: '', lastActivityAt: 1000, ...overrides }
}

function cardView(
  status: OperationStatus,
  liveFeed: OpLiveFeed | undefined,
  isDual = false,
  phase: PrototypeRegenPhase = 'building',
): OperationCardView {
  return prototypeRegenCardView({
    sessionId: 'gen-1',
    status,
    minimized: false,
    t,
    isDual,
    phase,
    ...(liveFeed === undefined ? {} : { liveFeed }),
  })
}

/** 未传阶段的旧调用：需求详情单需求生成仍走三步清单。 */
function legacyView(status: OperationStatus, liveFeed?: OpLiveFeed): OperationCardView {
  return prototypeRegenCardView({
    sessionId: 'gen-panel',
    status,
    minimized: false,
    t,
    ...(liveFeed === undefined ? {} : { liveFeed }),
  })
}

function portalView(
  status: OperationStatus,
  portal: 'user' | 'admin',
  index: number,
  total: number,
  phase?: PrototypeRegenPhase,
): OperationCardView {
  return prototypeRegenCardView({
    sessionId: `gen-${portal}`,
    status,
    minimized: false,
    t,
    portalStep: { portal, index, total },
    ...(phase === undefined ? {} : { phase }),
  })
}

function stepStates(view: OperationCardView): string[] {
  return view.steps.map(step => step.state)
}

describe('原型生成浮卡步骤推进', () => {
  it('标题与四步都是人话，不含工具名', () => {
    const view = cardView('running', undefined)
    expect(view.title).toBe('生成原型')
    expect(view.steps.map(step => step.label)).toEqual([
      '梳理功能清单',
      '绘制交互原型',
      '检查功能完整度',
      '准备预览',
    ])
    expect(JSON.stringify(view.steps)).not.toContain('prototype_')
  })

  it('蓝图阶段停在第一步并显示梳理功能清单', () => {
    const view = cardView('running', feed({ phase: 'thinking' }), false, 'blueprint')
    expect(stepStates(view)).toEqual(['active', 'pending', 'pending', 'pending'])
    expect(view.statusText).toBe('梳理功能清单…')
    expect(view.progressPercent).toBe(8)
    expect(JSON.stringify({ steps: view.steps, statusText: view.statusText })).not.toContain('prototype_blueprint')
  })

  it('刚发起或只读工具阶段停在第一步', () => {
    expect(stepStates(cardView('running', undefined))).toEqual(['done', 'active', 'pending', 'pending'])
    expect(stepStates(legacyView('running'))).toEqual(['active', 'pending', 'pending'])
    expect(stepStates(legacyView('running', feed({ phase: 'connecting' })))).toEqual(['active', 'pending', 'pending'])
    expect(stepStates(legacyView('running', feed({ phase: 'thinking' })))).toEqual(['active', 'pending', 'pending'])
    expect(stepStates(legacyView('running', feed({ phase: 'retrying', retryAttempt: 2 })))).toEqual(['active', 'pending', 'pending'])
    expect(stepStates(legacyView('running', feed({ phase: 'tool-running', toolName: 'file_read' })))).toEqual(['active', 'pending', 'pending'])
  })

  it('未传阶段时保持旧的三步清单，需求详情单需求生成不受影响', () => {
    const view = legacyView('running')
    expect(view.steps.map(step => step.label)).toEqual(['理解需求与风格', '绘制交互原型', '检查并准备预览'])
    expect(view.statusText).toBe('理解需求中…')
    expect(stepStates(legacyView('done'))).toEqual(['done', 'done', 'done'])
    expect(legacyView('running', feed({ phase: 'tool-running', toolName: 'prototype_stage' })).statusText)
      .toBe('准备预览中 · 95%')
  })

  it('流式输出进入第二步，状态文本只写人话', () => {
    const view = cardView('running', feed({ phase: 'tool-streaming', toolName: 'prototype_stage', toolChars: 4200 }))
    expect(stepStates(view)).toEqual(['done', 'active', 'pending', 'pending'])
    expect(view.statusText).toBe(`绘制原型中 · ${String(view.progressPercent)}%`)
    expect(JSON.stringify({ steps: view.steps, statusText: view.statusText })).not.toContain('prototype_stage')
    expect(view.statusText).not.toContain('KB')
  })

  it('开始写原型时进入检查完整度阶段并给 95%', () => {
    const view = cardView('running', feed({ phase: 'tool-running', toolName: 'prototype_stage' }))
    expect(stepStates(view)).toEqual(['done', 'done', 'active', 'pending'])
    expect(view.progressPercent).toBe(95)
    expect(view.statusText).toBe('检查功能完整度与准备预览…')
  })

  it('分片提交同样被视为检查阶段，不暴露分片工具名', () => {
    const view = cardView('running', feed({ phase: 'tool-running', toolName: 'prototype_stage_chunk' }))
    expect(stepStates(view)).toEqual(['done', 'done', 'active', 'pending'])
    expect(view.statusText).not.toContain('prototype_stage_chunk')
  })

  it('收尾阶段停在检查步并给固定进度', () => {
    const view = cardView('running', feed({ phase: 'idle' }), true, 'finalizing')
    expect(stepStates(view)).toEqual(['done', 'done', 'active', 'pending'])
    expect(view.statusText).toBe('检查功能完整度与准备预览…')
    expect(view.progressPercent).toBe(96)
  })

  it('未知的写工具执行中保守停在绘制步，不越过已确定进度', () => {
    expect(stepStates(cardView('running', feed({ phase: 'tool-running', toolName: 'shell_run' }))))
      .toEqual(['done', 'active', 'pending', 'pending'])
    expect(stepStates(legacyView('running', feed({ phase: 'tool-running', toolName: 'shell_run' }))))
      .toEqual(['active', 'pending', 'pending'])
  })

  it('完成时四步全完成、进度 100、状态文本已生成待确认', () => {
    const view = cardView('done', feed({ phase: 'idle' }))
    expect(stepStates(view)).toEqual(['done', 'done', 'done', 'done'])
    expect(view.progressPercent).toBe(100)
    expect(view.statusText).toBe('已生成，待确认')
  })

  it('失败时当前步标失败、之前保持完成、之后待开始', () => {
    const first = legacyView('failed')
    expect(stepStates(first)).toEqual(['failed', 'pending', 'pending'])
    expect(first.statusText).toBe('生成未完成')

    const third = cardView('failed', feed({ phase: 'tool-running', toolName: 'prototype_stage' }))
    expect(stepStates(third)).toEqual(['done', 'done', 'failed', 'pending'])
  })

  it('拆分双端时状态文本按当前端显示绘制进度', () => {
    const user = portalView('running', 'user', 1, 2, 'building')
    expect(user.statusText).toBe('绘制用户端（1/2）· 8%')
    const admin = portalView('running', 'admin', 2, 2, 'building')
    expect(admin.statusText).toBe('绘制管理端（2/2）· 8%')
    const done = portalView('done', 'admin', 2, 2, 'building')
    expect(done.statusText).toBe('已生成，待确认')
    expect(JSON.stringify([user.statusText, admin.statusText])).not.toContain('prototype_')
    // 分片生成时序号是本端内的第几步：外壳 1/3、第一片 2/3。
    expect(portalView('running', 'user', 2, 3, 'building').statusText).toBe('绘制用户端（2/3）· 8%')
  })
})

describe('整套生成计划的全局进度', () => {
  function planView(options: {
    readonly stepIndex: number
    readonly totalSteps?: number
    readonly stageLabel?: string
    readonly moduleNames?: readonly string[]
    readonly status?: OperationStatus
    readonly liveFeed?: OpLiveFeed
    readonly planStartedAt?: number
  }): OperationCardView {
    return prototypeRegenCardView({
      sessionId: `gen-step-${String(options.stepIndex)}`,
      status: options.status ?? 'running',
      minimized: false,
      t,
      isDual: false,
      phase: 'building',
      planProgress: {
        stepIndex: options.stepIndex,
        totalSteps: options.totalSteps ?? 8,
        stageLabel: options.stageLabel ?? '搭建用户端框架',
        ...(options.moduleNames === undefined ? {} : { moduleNames: options.moduleNames }),
      },
      ...(options.liveFeed === undefined ? {} : { liveFeed: options.liveFeed }),
      ...(options.planStartedAt === undefined ? {} : { planStartedAt: options.planStartedAt }),
    })
  }

  it('跨步单调递增不回跳：换步时上一片结束与下一片开始首尾相接', () => {
    let previous = 0
    for (const stepIndex of [0, 1, 2, 3, 4, 5, 6, 7]) {
      for (const estimate of [8, 15, 18, 40, 60, 92, 95, 96]) {
        const percent = planOverallPercent(
          { stepIndex, totalSteps: 8, stageLabel: '绘制用户端' },
          planStepLocalPercent(estimate),
          'running',
        )
        expect(percent).toBeGreaterThanOrEqual(previous)
        expect(percent).toBeLessThanOrEqual(99)
        previous = percent
      }
    }
    expect(previous).toBe(99)
  })

  it('蓝图还没给出步骤总数时只占开头一小段，拿到清单后不退回它之下', () => {
    const prologue = planOverallPercent(
      { stepIndex: 0, totalSteps: 0, stageLabel: '梳理功能清单' },
      planStepLocalPercent(95),
      'running',
    )
    expect(prologue).toBe(5)
    const firstStep = planOverallPercent(
      { stepIndex: 1, totalSteps: 20, stageLabel: '搭建用户端框架' },
      0,
      'running',
    )
    expect(firstStep).toBeGreaterThanOrEqual(prologue)
  })

  it('状态文本写清第几步、共几步与阶段，副标列出正在绘制的模块', () => {
    const view = planView({
      stepIndex: 3,
      stageLabel: '用户端 2/3',
      moduleNames: ['直推网', '团长网', '货币转账'],
      liveFeed: feed({ phase: 'streaming', toolChars: 2000 }),
    })
    expect(view.statusText).toMatch(/^第 4\/8 步 · 用户端 2\/3 · \d+%$/u)
    expect(view.planText).toBe(view.statusText)
    expect(view.detailText).toBe('正在绘制：直推网、团长网、货币转账')
    expect(JSON.stringify(view)).not.toContain('prototype_')
  })

  it('计时按整轮开始时间连续，完成时进度到 100', () => {
    const view = planView({ stepIndex: 2, planStartedAt: 1_700_000_000_000 })
    expect(view.startedAt).toBe(1_700_000_000_000)
    const done = planView({ stepIndex: 7, status: 'done' })
    expect(done.progressPercent).toBe(100)
    expect(done.statusText).toBe('已生成，待确认')
  })
})

describe('estimatePrototypeProgress 曲线', () => {
  const charsSteps = [0, 100, 500, 2000, 6000, 12_000, 18_000, 32_000, 100_000, 1_000_000]

  it('单端从 18 单调逼近 92，不越界也不出现 NaN', () => {
    const values = charsSteps.map(chars => estimatePrototypeProgress(
      'running',
      feed({ phase: 'tool-streaming', toolChars: chars }),
      false,
    ))
    expect(values[0]).toBe(18)
    expect(values[values.length - 1]).toBe(92)
    for (const value of values) {
      expect(Number.isFinite(value)).toBe(true)
      expect(value).toBeGreaterThanOrEqual(18)
      expect(value).toBeLessThanOrEqual(92)
    }
    for (let index = 1; index < values.length; index += 1) {
      expect(values[index]).toBeGreaterThanOrEqual(values[index - 1] ?? 0)
    }
  })

  it('双端同样单调有界，且同一字符数下推进更慢', () => {
    const single = estimatePrototypeProgress('running', feed({ phase: 'streaming', toolChars: 18_000 }), false)
    const dual = estimatePrototypeProgress('running', feed({ phase: 'streaming', toolChars: 18_000 }), true)
    expect(dual).toBeGreaterThanOrEqual(18)
    expect(dual).toBeLessThanOrEqual(92)
    expect(dual).toBeLessThanOrEqual(single)
  })

  it('读需求与完成/失败的边界值', () => {
    expect(estimatePrototypeProgress('running', undefined)).toBe(8)
    expect(estimatePrototypeProgress('running', feed({ phase: 'thinking' }))).toBe(8)
    expect(estimatePrototypeProgress('running', feed({ phase: 'tool-running', toolName: 'spec_query' }))).toBe(15)
    expect(estimatePrototypeProgress('running', undefined, false, 'blueprint')).toBe(8)
    expect(estimatePrototypeProgress('running', feed({ phase: 'streaming', toolChars: 18_000 }), false, 'finalizing')).toBe(96)
    expect(estimatePrototypeProgress('done', undefined)).toBe(100)
    // 失败保留当前阶段估计值，不跳回零。
    expect(estimatePrototypeProgress('failed', feed({ phase: 'tool-streaming', toolChars: 18_000 }))).toBeGreaterThan(18)
  })
})
