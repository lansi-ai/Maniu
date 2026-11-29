// @vitest-environment jsdom
/** T-242：评审/改稿/拆分后台发起，完成判定看磁盘事实增量，超时给入口，轮询可清理。 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RequirementsPage } from '../src/pages/requirements.tsx'
import type { ProposalRow, RequirementDocRow, TaskRow } from '../src/spec/rows.ts'
import type { SpecProjection } from '../src/spec/load.ts'
import type { ProjectScope } from '../src/workspace/use-workspaces.ts'
import type { SessionSummary } from '../src/store.ts'

const PROJECT: ProjectScope = {
  workspaceId: 'workspace-1',
  path: 'E:/repo',
  title: 'Repo',
  scopeSessionId: 'session-scope',
}

const DRAFT: RequirementDocRow = {
  id: 'REQ-01',
  title: '草稿需求',
  text: '草稿正文',
  state: 'draft',
  options: [],
  versions: [{ n: 1, at: '2026-11-17T09:00:00+08:00' }],
  reviews: [],
}

const CONFIRMED: RequirementDocRow = {
  id: 'REQ-02',
  title: '待拆分需求',
  text: '已确认正文',
  state: 'confirmed',
  options: [],
  versions: [],
  reviews: [],
}

function task(id: string, requirement: string): TaskRow {
  return {
    id,
    title: '实施任务',
    description: '',
    attachments: [],
    state: 'drafting',
    grade: 'B',
    rules: [],
    evidence: [],
    dependsOn: [],
    paths: [],
    irreversible: [],
    requirement,
  }
}

function projectionOf(
  requirements: readonly RequirementDocRow[],
  tasks: readonly TaskRow[] = [],
  proposals: readonly ProposalRow[] = [],
): SpecProjection {
  return {
    tasks,
    rules: [],
    contracts: [],
    proposals,
    requirements,
    groups: [],
    roles: [],
    project: null,
    secrets: {},
    automation: null,
    agents: null,
    problems: [],
  }
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.useFakeTimers()
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true })
  Object.defineProperty(window, 'lcoder', {
    configurable: true,
    value: { call: vi.fn(async () => ({ ok: true, value: { text: '# 评审报告' } })) },
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
  Reflect.deleteProperty(window, 'lcoder')
  vi.useRealTimers()
})

function element(testId: string): Element | null {
  // 浮卡 portal 到 body 的共享挂载点，查询范围要覆盖整页。
  return document.querySelector(`[data-testid="${testId}"]`)
}

async function press(testId: string): Promise<void> {
  const node = element(testId)
  expect(node).not.toBeNull()
  await act(async () => {
    ;(node as HTMLElement).click()
    await vi.advanceTimersByTimeAsync(0)
  })
}

async function tick(ms: number): Promise<void> {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms) })
}

const PATCH_PROPOSAL: ProposalRow = {
  id: 'P-01',
  title: '修改当前草稿',
  problem: '按用户说明修改',
  options: [],
  recommendation: '建议采纳。',
  decision: 'draft',
  decidedAt: null,
  requirementChange: {
    mode: 'patch',
    target: 'REQ-01',
    baseContent: DRAFT.text,
    content: '# 改好的正文',
    analysis: '按说明改。',
  },
}

async function startModify(note: string): Promise<void> {
  await press('requirement-op-revise')
  const node = element('requirement-modify-note') as HTMLTextAreaElement
  expect(node).not.toBeNull()
  // oxlint-disable-next-line typescript/unbound-method -- 原生 value setter 要用 call 绑定到该输入框。
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set
  setter?.call(node, note)
  node.dispatchEvent(new Event('input', { bubbles: true }))
  await press('requirement-modify-start')
}

interface StartAnswer {
  readonly ok: boolean
  readonly message: string
  readonly sessionId?: string
}

interface Harness {
  readonly reload: ReturnType<typeof vi.fn>
  readonly openSession: ReturnType<typeof vi.fn>
  readonly started: { readonly prompt: string; readonly preset?: string }[]
  render(projection: SpecProjection, loading?: boolean, opts?: {
    readonly awaitingAnswer?: boolean
    readonly sessions?: readonly SessionSummary[]
  }): void
}

function harness(
  answer: StartAnswer = { ok: true, message: 'ok', sessionId: 'session-op-1' },
  rejectWith?: Error,
): Harness {
  const reload = vi.fn()
  const openSession = vi.fn()
  const started: { readonly prompt: string; readonly preset?: string }[] = []
  return {
    reload,
    openSession,
    started,
    render(projection, loading = false, opts = {}) {
      act(() => {
        root.render(
          <RequirementsPage
            project={PROJECT}
            projection={projection}
            sessions={opts.sessions ?? []}
            loading={loading}
            error={null}
            intakeResult={null}
            onClearIntakeResult={() => {}}
            onReload={reload}
            onStartIntake={async () => ({ ok: true, message: 'ok' })}
            onStartSession={async (prompt, preset) => {
              started.push(preset === undefined ? { prompt } : { prompt, preset })
              if (rejectWith !== undefined) throw rejectWith
              return answer
            }}
            onOpenSession={openSession}
            onOpenTasks={() => {}}
            {...(opts.awaitingAnswer === undefined ? {} : { awaitingAnswer: opts.awaitingAnswer })}
          />,
        )
      })
    },
  }
}

describe('后台发起与完成判定', () => {
  it('评审发起后留在需求页并保持忙碌，按间隔轮询，见增轮即完成', async () => {
    const h = harness()
    h.render(projectionOf([DRAFT]))
    await press('requirement-op-review')

    expect(h.started).toHaveLength(1)
    expect(h.started[0]?.preset).toBe('maniu-pm')
    expect(element('requirement-op-running')?.textContent).toContain('草稿需求的评审')
    expect(element('op-assignee')?.textContent).toBe('文轩 · 项目经理')
    expect(element('op-step-progress')?.textContent).toContain('等待开始')
    expect((element('requirement-op-review') as HTMLButtonElement).disabled).toBe(true)
    expect(h.reload).not.toHaveBeenCalled()

    await tick(4000)
    expect(h.reload).toHaveBeenCalledTimes(1)

    const reviewed: RequirementDocRow = {
      ...DRAFT,
      reviews: [...DRAFT.reviews, { round: 2, at: '2026-11-17T11:00:00+08:00', report: 'requirements/REQ-01/reviews/R2.md', decision: 'rejected' }],
    }
    h.render(projectionOf([reviewed]))
    await act(async () => { await Promise.resolve() })

    expect(element('requirement-op-running')).toBeNull()
    expect(element('requirement-op-success')?.textContent).toContain('评审完成')
    expect((element('requirement-op-review') as HTMLButtonElement).disabled).toBe(false)
    expect(element('requirement-detail')?.getAttribute('data-requirement-id')).toBe('REQ-01')
    expect(h.reload).toHaveBeenCalledTimes(2)
  })

  it('草稿修改完成以提案被应用为判据，不靠版本增量', async () => {
    const h = harness()
    h.render(projectionOf([DRAFT]))
    await startModify('按说明改')
    expect(element('requirement-op-running')?.textContent).toContain('草稿需求的修改')

    await tick(4000)
    // 应用只改正文，版本表与 DRAFT 一致；提案 approved 即完成。
    const applied: RequirementDocRow = { ...DRAFT, text: '# 改好的正文' }
    h.render(projectionOf([applied], [], [{ ...PATCH_PROPOSAL, decision: 'approved' }]))
    await act(async () => { await Promise.resolve() })
    expect(element('requirement-op-success')?.textContent).toContain('修改提案已处理')
  })

  it('拆分完成以拆分计划出现为判据', async () => {
    const h = harness()
    const singleSplitFlow = {
      source: 'file' as const,
      nodes: [{ node: 'split' as const, roles: ['maniu-manager'], auto: false }],
    }
    h.render({ ...projectionOf([CONFIRMED]), flow: singleSplitFlow })
    await press('requirement-op-split')
    expect(element('requirement-op-running')?.textContent).toContain('待拆分需求的任务拆分')

    await tick(4000)
    const planned: RequirementDocRow = {
      ...CONFIRMED,
      splitPlan: { at: '2026-11-17T11:00:00+08:00', entries: [{ task: 'T-01', role: 'dev' }] },
    }
    h.render({ ...projectionOf([planned]), flow: singleSplitFlow })
    await act(async () => { await Promise.resolve() })
    expect(element('requirement-op-success')?.textContent).toContain('拆分完成')
  })

  it('拆分完成也以会话回合结束后的关联任务增量为判据', async () => {
    const h = harness()
    const singleSplitFlow = {
      source: 'file' as const,
      nodes: [{ node: 'split' as const, roles: ['maniu-manager'], auto: false }],
    }
    h.render({ ...projectionOf([CONFIRMED]), flow: singleSplitFlow })
    await press('requirement-op-split')

    await tick(4000)
    h.render({ ...projectionOf([CONFIRMED], [task('T-01', 'REQ-02')]), flow: singleSplitFlow }, false, {
      sessions: [{ sessionId: 'session-op-1', updatedAt: 1, running: false, blank: false }],
    })
    await act(async () => { await Promise.resolve() })
    expect(element('requirement-op-success')?.textContent).toContain('拆分完成')
  })

  it('默认两棒生成任务：架构师询问选型并落盘技术方案后，自动接力研发经理并注入方案基线', async () => {
    const h = harness()
    h.render(projectionOf([CONFIRMED]))
    await press('requirement-op-split')
    expect(h.started).toHaveLength(1)
    expect(h.started[0]?.preset).toBe('maniu-architect')
    expect(h.started[0]?.prompt).toContain('ask_user_question')

    const techPlan = {
      id: 'P-01',
      title: '[REQ-02] 报表中心技术方案',
      problem: '明确后端与数据库选型',
      options: [{ name: '方案一', summary: 'TypeScript + PostgreSQL', cost: '低' }],
      recommendation: '采用 TypeScript + PostgreSQL',
      decision: 'draft' as const,
      decidedAt: null,
    }
    // 仍有未回答提问时（awaitingAnswer: true），即使回合状态短暂变化也不提前接力第二棒。
    h.render(projectionOf([CONFIRMED], [], [techPlan]), false, {
      awaitingAnswer: true,
      sessions: [{ sessionId: 'session-op-1', updatedAt: 1, running: false, blank: false }],
    })
    await act(async () => { await Promise.resolve() })
    expect(h.started).toHaveLength(1)

    // 回答完毕且回合结束后，自动接力第二棒研发经理，并将 P-01 技术方案注入提示词。
    h.render(projectionOf([CONFIRMED], [], [techPlan]), false, {
      awaitingAnswer: false,
      sessions: [{ sessionId: 'session-op-1', updatedAt: 2, running: false, blank: false }],
    })
    await act(async () => { await Promise.resolve() })
    expect(h.started).toHaveLength(2)
    expect(h.started[1]?.preset).toBe('maniu-manager')
    expect(h.started[1]?.prompt).toContain('P-01')
    expect(h.started[1]?.prompt).toContain('采用 TypeScript + PostgreSQL')
  })

  it('会话仍在跑时第一条任务落盘不提前报拆分完成', async () => {
    const h = harness()
    h.render(projectionOf([CONFIRMED]))
    await press('requirement-op-split')

    await tick(4000)
    h.render(projectionOf([CONFIRMED], [task('T-01', 'REQ-02')]), false, {
      sessions: [{ sessionId: 'session-op-1', updatedAt: 1, running: true, blank: false }],
    })
    await act(async () => { await Promise.resolve() })
    expect(element('requirement-op-running')).not.toBeNull()
    expect(element('requirement-op-success')).toBeNull()
  })

  it('发起失败清忙碌并给可读提示，不启动轮询', async () => {
    const h = harness({ ok: false, message: '宿主尚未就绪' })
    h.render(projectionOf([DRAFT]))
    await press('requirement-op-review')

    expect(element('requirement-op-result')?.textContent).toContain('宿主尚未就绪')
    expect(element('requirement-op-running')).toBeNull()
    expect((element('requirement-op-review') as HTMLButtonElement).disabled).toBe(false)
    await tick(8000)
    expect(h.reload).not.toHaveBeenCalled()
  })

  it('发起抛错也清忙碌并给可读提示', async () => {
    const h = harness({ ok: true, message: 'ok' }, new Error('IPC 通道断开'))
    h.render(projectionOf([DRAFT]))
    await press('requirement-op-review')

    expect(element('requirement-op-result')?.textContent).toContain('IPC 通道断开')
    expect((element('requirement-op-review') as HTMLButtonElement).disabled).toBe(false)
    await tick(8000)
    expect(h.reload).not.toHaveBeenCalled()
  })
})

describe('轮询纪律', () => {
  it('读取中不叠加请求，读取结束后恢复轮询', async () => {
    const h = harness()
    h.render(projectionOf([DRAFT]))
    await press('requirement-op-review')

    h.render(projectionOf([DRAFT]), true)
    await tick(4000)
    expect(h.reload).not.toHaveBeenCalled()

    h.render(projectionOf([DRAFT]), false)
    await tick(4000)
    expect(h.reload).toHaveBeenCalledTimes(1)
  })

  it('卸载后轮询停止', async () => {
    const h = harness()
    h.render(projectionOf([DRAFT]))
    await press('requirement-op-review')
    await tick(4000)
    expect(h.reload).toHaveBeenCalledTimes(1)

    act(() => { root.unmount() })
    await tick(12000)
    expect(h.reload).toHaveBeenCalledTimes(1)
  })

  it('操作被替换时旧轮询清理，只按新操作计一次', async () => {
    const h = harness()
    h.render(projectionOf([DRAFT]))
    await press('requirement-op-review')
    await tick(5 * 60 * 1000)
    expect(element('requirement-op-timeout')).not.toBeNull()
    const before = h.reload.mock.calls.length

    await startModify('按说明改')
    await tick(4000)
    expect(h.reload.mock.calls.length).toBe(before + 1)
  })
})

describe('超时提示与入口', () => {
  it('超时给可读提示，保留打开会话与手动刷新入口，并停止轮询', async () => {
    const h = harness()
    h.render(projectionOf([DRAFT]))
    await press('requirement-op-review')

    await tick(5 * 60 * 1000)
    expect(element('requirement-op-running')).toBeNull()
    expect(element('requirement-op-timeout')?.textContent).toContain('等待超时')
    expect((element('requirement-op-review') as HTMLButtonElement).disabled).toBe(false)

    const afterTimeout = h.reload.mock.calls.length
    await tick(12000)
    expect(h.reload.mock.calls.length).toBe(afterTimeout)

    await press('requirement-op-timeout-session')
    expect(h.openSession).toHaveBeenCalledWith('session-op-1')

    await press('requirement-op-timeout-reload')
    expect(h.reload.mock.calls.length).toBe(afterTimeout + 1)
    expect(element('requirement-op-timeout')).toBeNull()
  })

  it('发起未带回会话号时超时提示只保留手动刷新', async () => {
    const h = harness({ ok: true, message: 'ok' })
    h.render(projectionOf([DRAFT]))
    await press('requirement-op-review')
    await tick(5 * 60 * 1000)

    expect(element('requirement-op-timeout')).not.toBeNull()
    expect(element('requirement-op-timeout-session')).toBeNull()
    expect(element('requirement-op-timeout-reload')).not.toBeNull()
  })

  it('有等待回答的交互时到点不误判超时，交互结束后才按原口径收口', async () => {
    const h = harness()
    h.render(projectionOf([DRAFT]))
    await press('requirement-op-review')

    // 全局待答交互非空：即便到点也保持进行中，并把 deadline 往后顺延。
    h.render(projectionOf([DRAFT]), false, { awaitingAnswer: true })
    await tick(5 * 60 * 1000 + 4000)
    expect(element('requirement-op-running')).not.toBeNull()
    expect(element('requirement-op-timeout')).toBeNull()

    // 交互结束后，顺延后的 deadline 再到期才转失败卡。
    h.render(projectionOf([DRAFT]), false, { awaitingAnswer: false })
    await tick(5 * 60 * 1000)
    expect(element('requirement-op-timeout')?.textContent).toContain('等待超时')
  })

  it('岗位会话仍在运行（running: true）时超过 5 分钟不误报超时', async () => {
    const h = harness()
    h.render(projectionOf([DRAFT]))
    await press('requirement-op-review')

    h.render(projectionOf([DRAFT]), false, {
      sessions: [{ sessionId: 'session-op-1', updatedAt: 100, running: true, blank: false }],
    })
    await tick(6 * 60 * 1000)
    expect(element('requirement-op-running')).not.toBeNull()
    expect(element('requirement-op-timeout')).toBeNull()
  })

  it('后台会话通过被动流实时展示最新输出，且遇到 max-tokens 终止时不必白等 5 分钟', async () => {
    let streamListener: ((streamId: string, frame: { kind: 'item'; value: unknown }) => void) | null = null
    Object.defineProperty(window, 'lcoder', {
      configurable: true,
      value: {
        call: vi.fn(async () => ({ ok: true, value: { text: '# 评审报告' } })),
        openStream: vi.fn(async () => 'live-stream-1'),
        cancelStream: vi.fn(async () => undefined),
        onStreamFrame: vi.fn((listener: (streamId: string, frame: { kind: 'item'; value: unknown }) => void) => {
          streamListener = listener
          return () => { streamListener = null }
        }),
      },
    })

    const h = harness()
    h.render(projectionOf([DRAFT]))
    await press('requirement-op-review')
    await tick(10)

    act(() => {
      streamListener?.('live-stream-1', {
        kind: 'item',
        value: {
          type: 'assistant-stream',
          frame: {
            type: 'chunk',
            attemptId: 'a1',
            revision: 1,
            index: 0,
            chunk: { type: 'text-delta', index: 0, text: '正在核对 REQ-01 的验收口径与边界条件。' },
          },
        },
      })
    })
    await tick(200)
    expect(element('op-live-output')?.textContent).toContain('正在核对 REQ-01 的验收口径')

    act(() => {
      streamListener?.('live-stream-1', {
        kind: 'item',
        value: {
          type: 'event',
          event: { type: 'turn/end', seq: 9, time: Date.now(), data: { turn: 1, reason: { kind: 'max-tokens' } } },
        },
      })
    })
    await tick(200)
    // 经过 1 轮投影补读宽限后立即报输出超限，不空等 5 分钟。
    await tick(8000)
    expect(element('requirement-op-running')).toBeNull()
    expect(element('requirement-op-timeout')?.textContent).toContain('输出超限')
    expect(element('op-live-output')?.textContent).toContain('正在核对 REQ-01 的验收口径')
  })

  it('Harness 注入截断续跑事件时浮卡实时提示已自动续跑并保持运行态', async () => {
    let streamListener: ((streamId: string, frame: { kind: 'item'; value: unknown }) => void) | null = null
    Object.defineProperty(window, 'lcoder', {
      configurable: true,
      value: {
        call: vi.fn(async () => ({ ok: true, value: { text: '# 评审报告' } })),
        openStream: vi.fn(async () => 'live-stream-2'),
        cancelStream: vi.fn(async () => undefined),
        onStreamFrame: vi.fn((listener: (streamId: string, frame: { kind: 'item'; value: unknown }) => void) => {
          streamListener = listener
          return () => { streamListener = null }
        }),
      },
    })
    const h = harness()
    h.render(projectionOf([DRAFT]))
    await press('requirement-op-review')
    await tick(10)

    act(() => {
      streamListener?.('live-stream-2', {
        kind: 'item',
        value: {
          type: 'event',
          event: {
            type: 'user/message',
            seq: 10,
            time: Date.now(),
            data: { source: { kind: 'maniu-max-tokens-recovery' }, content: [{ type: 'text', text: 'continue' }] },
          },
        },
      })
    })
    await tick(200)
    expect(element('op-live-phase')?.textContent).toContain('自动发起精简续跑')
    await tick(8000)
    expect(element('requirement-op-running')).not.toBeNull()
    expect(element('requirement-op-timeout')).toBeNull()
  })

  it('流式输出高频刷新时不会饿死 4 秒轮询与 deadline 顺延，超过 5 分钟仍正常刷新且不误报超时', async () => {
    let streamListener: ((streamId: string, frame: { kind: 'item'; value: unknown }) => void) | null = null
    Object.defineProperty(window, 'lcoder', {
      configurable: true,
      value: {
        call: vi.fn(async () => ({ ok: true, value: { text: '# 评审报告' } })),
        openStream: vi.fn(async () => 'live-stream-3'),
        cancelStream: vi.fn(async () => undefined),
        onStreamFrame: vi.fn((listener: (streamId: string, frame: { kind: 'item'; value: unknown }) => void) => {
          streamListener = listener
          return () => { streamListener = null }
        }),
      },
    })

    const h = harness({ ok: true, message: 'ok', sessionId: 'live-stream-3' })
    h.render(projectionOf([DRAFT]))
    await press('requirement-op-review')
    await tick(10)

    const initialReloads = h.reload.mock.calls.length
    // 模拟 6 分钟内每 2 秒就有一次流式输出增量（低于 4 秒轮询间隔，过去会一直重置定时器导致假超时）。
    for (let step = 0; step < 180; step += 1) {
      act(() => {
        streamListener?.('live-stream-3', {
          kind: 'item',
          value: {
            type: 'assistant-stream',
            frame: { type: 'chunk', chunk: { type: 'text-delta', text: `进度 ${String(step)}\n` } },
          },
        })
      })
      await tick(2000)
    }

    expect(h.reload.mock.calls.length).toBeGreaterThan(initialReloads)
    expect(element('requirement-op-running')).not.toBeNull()
    expect(element('requirement-op-timeout')).toBeNull()
  })
})

describe('后台会话恢复入口', () => {
  it('刷新后有在跑但不在本地浮卡的会话时补一张运行卡，可直达对话', async () => {
    const h = harness()
    h.render(projectionOf([DRAFT]), false, {
      sessions: [{ sessionId: 'session-bg-1', updatedAt: 1, running: true, blank: false }],
    })
    expect(element('requirement-background-recovery')).toBeNull()
    const card = document.querySelector('[data-op-key="recovered-session-bg-1"]')
    expect(card).not.toBeNull()
    expect(card?.getAttribute('data-testid')).toBe('requirement-op-running')
    expect(card?.textContent).toContain('后台任务')
    expect(element('op-view-session')?.getAttribute('aria-label')).toBe('查看对话')
    await press('op-view-session')
    expect(h.openSession).toHaveBeenCalledWith('session-bg-1')
  })

  it('会话已经在本地浮卡里时不重复补卡', async () => {
    const h = harness()
    h.render(projectionOf([DRAFT]))
    await press('requirement-op-review')
    h.render(projectionOf([DRAFT]), false, {
      sessions: [{ sessionId: 'session-op-1', updatedAt: 1, running: true, blank: false }],
    })
    expect(document.querySelector('[data-op-key="recovered-session-op-1"]')).toBeNull()
    expect(element('requirement-op-running')).not.toBeNull()
  })

  it('没有在跑的会话时不补卡', () => {
    const h = harness()
    h.render(projectionOf([DRAFT]), false, {
      sessions: [{ sessionId: 'session-bg-1', updatedAt: 1, running: false, blank: false }],
    })
    expect(document.querySelector('[data-op-key="recovered-session-bg-1"]')).toBeNull()
  })
})

describe('在途操作并发互斥锁定', () => {
  it('评审在途时列表行与详情业务按钮全部锁定，落盘后恢复按门禁可用', async () => {
    const h = harness()
    h.render(projectionOf([DRAFT]))
    await press('requirement-op-review')

    // 列表行：评审、修改与关闭都按「该需求任意在途」禁用。
    expect((element('requirement-op-review') as HTMLButtonElement).disabled).toBe(true)
    expect((element('requirement-op-revise') as HTMLButtonElement).disabled).toBe(true)
    expect((element('requirement-op-close') as HTMLButtonElement).disabled).toBe(true)

    // 详情：打开后评审/修改/定稿全部锁定，并显示对应提示。
    await press('requirement-row')
    for (const id of ['requirement-detail-review', 'requirement-detail-revise', 'requirement-approve']) {
      expect((element(id) as HTMLButtonElement).disabled).toBe(true)
    }
    expect(element('requirement-op-locked-hint')?.textContent).toContain('需求评审')
    expect((element('requirement-detail-review') as HTMLButtonElement).title).toContain('需求评审')

    // 锁定态点「修改需求」不展开说明栏。
    await press('requirement-detail-revise')
    expect(element('requirement-modify-pane')).toBeNull()

    // 评审落盘后解除锁定，按钮恢复按各自门禁可用。
    const reviewed: RequirementDocRow = {
      ...DRAFT,
      reviews: [...DRAFT.reviews, { round: 2, at: '2026-11-17T11:00:00+08:00', report: 'requirements/REQ-01/reviews/R2.md', decision: 'rejected' }],
    }
    h.render(projectionOf([reviewed]))
    await act(async () => { await Promise.resolve() })
    expect((element('requirement-op-review') as HTMLButtonElement).disabled).toBe(false)
    // 新一轮已送审并被放弃：可复评可定稿，但送审即锁定，原地改稿仍不可用。
    expect((element('requirement-op-revise') as HTMLButtonElement).disabled).toBe(true)
    expect((element('requirement-detail-review') as HTMLButtonElement).disabled).toBe(false)
    expect((element('requirement-detail-revise') as HTMLButtonElement).disabled).toBe(true)
    expect((element('requirement-approve') as HTMLButtonElement).disabled).toBe(false)
    expect(element('requirement-op-locked-hint')).toBeNull()
  })

  it('patch 提案待裁决时其它操作仍锁定，查看差异保持可点', async () => {
    const h = harness()
    h.render(projectionOf([DRAFT]))
    await startModify('按说明改')
    // 提案草稿已落盘但尚未被应用，watch 仍在（未 approved）：处于待裁决在途态。
    h.render(projectionOf([DRAFT], [], [PATCH_PROPOSAL]))
    await act(async () => { await Promise.resolve() })

    expect(element('requirement-op-running')).not.toBeNull()
    expect((element('requirement-detail-review') as HTMLButtonElement).disabled).toBe(true)
    expect((element('requirement-detail-revise') as HTMLButtonElement).disabled).toBe(true)
    expect((element('requirement-op-close') as HTMLButtonElement).disabled).toBe(true)
    expect(element('requirement-op-locked-hint')?.textContent).toContain('修改提案')

    // 待裁决阶段说明栏仍展开，查看差异例外不禁用。
    expect(element('requirement-modify-pane')).not.toBeNull()
    const viewDiff = element('requirement-modify-view-diff') as HTMLButtonElement
    expect(viewDiff).not.toBeNull()
    expect(viewDiff.disabled).toBe(false)
    await press('requirement-modify-view-diff')
    expect(element('requirement-inline-compare')).not.toBeNull()
  })
})

describe('失败卡恢复动作', () => {
  const RUNNING: readonly SessionSummary[] = [{ sessionId: 'session-op-1', updatedAt: 1, running: true, blank: false }]
  const STOPPED: readonly SessionSummary[] = [{ sessionId: 'session-op-1', updatedAt: 2, running: false, blank: false }]

  /** 发起评审后让会话跑起来再结束，触发「回合结束但未落盘」的失败卡。 */
  async function failReviewByEnded(h: Harness): Promise<void> {
    h.render(projectionOf([DRAFT]))
    await press('requirement-op-review')
    h.render(projectionOf([DRAFT]), false, { sessions: RUNNING })
    await tick(10)
    h.render(projectionOf([DRAFT]), false, { sessions: STOPPED })
    await tick(9_000)
  }

  it('回合结束但没落盘：失败卡说明卡点，并在原会话续跑完成落盘', async () => {
    const sent: string[] = []
    Object.defineProperty(window, 'lcoder', {
      configurable: true,
      value: {
        call: vi.fn(async (
          namespace: string,
          method: string,
          args: { request?: { sessionId?: string; content?: readonly { readonly text?: string }[] } },
        ) => {
          if (namespace === 'session' && method === 'prompt') sent.push(args.request?.content?.[0]?.text ?? '')
          return { ok: true, value: { text: '' } }
        }),
      },
    })
    const h = harness()
    await failReviewByEnded(h)

    expect(element('requirement-op-timeout')).not.toBeNull()
    expect(element('op-failure-detail')?.textContent).toContain('未调用落盘工具')
    expect(element('op-failure-action-continue')?.textContent).toBe('继续完成落盘')

    await press('op-failure-action-continue')
    expect(sent).toHaveLength(1)
    expect(sent[0]).toContain('直接调用对应落盘工具')
    expect(sent[0]).toContain('不要重复读取已完成的内容')
    expect(element('requirement-op-timeout')).toBeNull()
    expect(element('requirement-op-running')).not.toBeNull()
  })

  it('「重新发起」用原提示词与岗位重跑，并撤掉失败卡', async () => {
    const h = harness()
    await failReviewByEnded(h)

    expect(element('op-failure-action-retry')?.textContent).toBe('重新发起')
    await press('op-failure-action-retry')
    expect(h.started).toHaveLength(2)
    expect(h.started[1]?.prompt).toBe(h.started[0]?.prompt)
    expect(h.started[1]?.preset).toBe('maniu-pm')
    expect(element('requirement-op-timeout')).toBeNull()
    expect(element('requirement-op-running')).not.toBeNull()
  })

  it('双棒拆分研发经理失败时，主按钮只重跑拆任务并复用已落盘技术方案', async () => {
    const flow = {
      source: 'file' as const,
      nodes: [{ node: 'split' as const, roles: ['maniu-architect', 'maniu-manager'], auto: true }],
    }
    const techPlan: ProposalRow = {
      id: 'P-01',
      title: '[REQ-02] 报表中心技术方案',
      problem: '明确后端与数据库选型',
      options: [{ name: '方案一', summary: 'TypeScript + PostgreSQL', cost: '低' }],
      recommendation: '采用 TypeScript + PostgreSQL',
      decision: 'draft',
      decidedAt: null,
    }
    const h = harness()
    h.render({ ...projectionOf([CONFIRMED]), flow })
    await press('requirement-op-split')
    expect(h.started[0]?.preset).toBe('maniu-architect')

    // 架构师会话先跑起来再结束；方案落盘后自动接力研发经理。
    h.render({ ...projectionOf([CONFIRMED]), flow }, false, { sessions: RUNNING })
    await tick(10)
    h.render({ ...projectionOf([CONFIRMED], [], [techPlan]), flow }, false, { sessions: STOPPED })
    await tick(10)
    expect(h.started).toHaveLength(2)
    expect(h.started[1]?.preset).toBe('maniu-manager')
    // 研发经理会话跑起来后再结束，任务仍未落盘。
    h.render({ ...projectionOf([CONFIRMED], [], [techPlan]), flow }, false, { sessions: RUNNING })
    await tick(10)
    h.render({ ...projectionOf([CONFIRMED], [], [techPlan]), flow }, false, { sessions: STOPPED })
    await tick(9_000)

    expect(element('requirement-op-timeout')).not.toBeNull()
    expect(element('op-failure-action-retry-split')?.textContent).toBe('仅重试拆任务')
    await press('op-failure-action-retry-split')
    expect(h.started).toHaveLength(3)
    expect(h.started[2]?.preset).toBe('maniu-manager')
    expect(h.started[2]?.prompt).toContain('P-01')
    expect(element('requirement-op-timeout')).toBeNull()
  })
})
