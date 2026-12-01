// @vitest-environment jsdom
/** 任务执行历史：默认按任务聚合、搜索 RUN 编号、切分组维度、点行切详情与点产出文件预览；产出文件默认折叠。 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { translate, type Translate } from '../src/locale.ts'
import { TaskHistoryPage, type TaskHistoryPageProps } from '../src/pages/task-history-page.tsx'
import type { TaskRunRecord } from '../src/shell/task-runs.ts'
import type { ProjectScope } from '../src/workspace/use-workspaces.ts'

const t: Translate = (key, params) => translate('zh', key, params)

const PROJECT: ProjectScope = {
  workspaceId: 'ws-1',
  scopeSessionId: 'scope-session',
  title: 'seed-sandbox',
  path: 'E:/Projects/LCoder/lcoder/seed-sandbox',
}

const RECORDS: readonly TaskRunRecord[] = [
  {
    runId: 'run-1',
    runSeq: 1,
    displayId: 'RUN-001',
    kind: 'requirement-review',
    title: '需求评审 · R1',
    agentPreset: 'maniu-pm',
    requirementId: 'REQ-01',
    requirementLabel: 'REQ-01 直销系统需求整理稿',
    taskKey: 'REQ-01',
    taskLabel: 'REQ-01 直销系统需求整理稿',
    worker: '文轩 · 项目经理',
    model: 'deepseek-flash',
    createdAt: 1_000,
    startedAt: 1_000,
    endedAt: 61_000,
    durationMs: 60_000,
    usage: { inputTokens: 28_400, cacheReadTokens: 12_000, outputTokens: 4_200, costCny: 0.18 },
    summary: '已完成四维度评审。',
    steps: [{
      stepId: 'role-0',
      role: 'orchestrator',
      stageLabel: '需求评审',
      label: '项目经理',
      sessionId: 'session-review',
      status: 'done',
      startedAt: 1_000,
      durationMs: 60_000,
      usage: { inputTokens: 28_400, cacheReadTokens: 12_000, outputTokens: 4_200, costCny: 0.18 },
    }],
  },
  {
    runId: 'run-2',
    runSeq: 2,
    displayId: 'RUN-002',
    kind: 'prototype',
    title: '生成项目原型（双端）',
    agentPreset: 'maniu-prototype',
    requirementId: 'REQ-01',
    requirementLabel: 'REQ-01 直销系统需求整理稿',
    taskKey: 'REQ-01',
    taskLabel: 'REQ-01 直销系统需求整理稿',
    worker: '若汐 · 原型设计师',
    model: 'deepseek-flash',
    createdAt: 100_000,
    startedAt: 100_000,
    endedAt: 220_000,
    durationMs: 120_000,
    usage: { inputTokens: 214_800, cacheReadTokens: 132_000, outputTokens: 98_400, costCny: 2.36 },
    diagnostic: '最终完整度校验未识别部分分片模块标记。',
    artifacts: [{ path: '.spec/prototypes/__project__/blueprint.json', sizeBytes: 18_848 }],
    params: [
      { label: '生成范围', value: '双端' },
      { label: '生成模式', value: '全量' },
      { label: '用户端配置', value: '轻玻璃 · 自适应 · 商城零售 · 亮色 + 暗夜' },
      { label: '补充说明', value: '参考竞品首页的商品卡片排布' },
    ],
    steps: [{
      stepId: 'blueprint',
      role: 'orchestrator',
      stageLabel: '主执行编排',
      label: '蓝图梳理',
      sessionId: 'session-prototype',
      status: 'failed',
      startedAt: 100_000,
      durationMs: 120_000,
      errorSummary: '完整度校验失败',
      usage: { inputTokens: 214_800, cacheReadTokens: 132_000, outputTokens: 98_400, costCny: 2.36 },
    }],
  },
]

/** 取固定样本记录；越界说明夹具被改坏了。 */
function recordAt(index: number): TaskRunRecord {
  const record = RECORDS[index]
  if (record === undefined) throw new Error(`缺少记录样本 ${String(index)}`)
  return record
}

let container: HTMLDivElement
let root: Root
let call: ReturnType<typeof vi.fn>

function renderPage(
  runs: readonly TaskRunRecord[] = RECORDS,
  extra: Partial<TaskHistoryPageProps> = {},
): void {
  act(() => {
    root.render(
      <TaskHistoryPage
        t={t}
        project={PROJECT}
        runs={runs}
        talentNames={{}}
        onOpenSession={() => {}}
        {...extra}
      />,
    )
  })
}

async function flush(): Promise<void> {
  await act(async () => { await Promise.resolve() })
}

function artifactsToggle(): HTMLButtonElement | null {
  return container.querySelector<HTMLButtonElement>('[data-testid="task-history-artifacts-toggle"]')
}

beforeEach(() => {
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true })
  call = vi.fn(async () => ({ ok: true, value: { text: '# 蓝图' } }))
  Object.defineProperty(window, 'lcoder', { configurable: true, value: { call } })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
  Reflect.deleteProperty(window, 'lcoder')
})

describe('任务执行历史', () => {
  it('默认按开始时间降序、按任务聚合展示 RUN 编号与状态', () => {
    renderPage()
    const rows = container.querySelectorAll('[data-testid="task-history-row"]')
    expect(rows).toHaveLength(2)
    expect(rows[0]?.getAttribute('data-run-id')).toBe('run-2')
    expect(container.textContent).toContain('RUN-002')
    expect(container.querySelectorAll('[data-testid="task-history-group"]')).toHaveLength(1)
    expect(container.textContent).toContain('需处理')
  })

  it('搜索 RUN 编号只保留命中记录', async () => {
    renderPage()
    const input = container.querySelector<HTMLInputElement>('[data-testid="task-history-search"]')
    expect(input).not.toBeNull()
    await act(async () => {
      if (input !== null) {
        // oxlint-disable-next-line typescript/unbound-method -- 需要原型 setter 绕过 React 的 value tracker
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
        if (setter !== undefined) Reflect.apply(setter, input, ['RUN-001'])
        input.dispatchEvent(new Event('input', { bubbles: true }))
      }
    })
    const rows = container.querySelectorAll('[data-testid="task-history-row"]')
    expect(rows).toHaveLength(1)
    expect(rows[0]?.getAttribute('data-run-id')).toBe('run-1')
  })

  it('切换按类型聚合后按执行类型分组', async () => {
    renderPage()
    const tab = container.querySelector<HTMLButtonElement>('[data-testid="task-history-group-kind"]')
    expect(tab).not.toBeNull()
    await act(async () => { tab?.click() })
    const groups = container.querySelectorAll('[data-testid="task-history-group"]')
    expect(groups).toHaveLength(2)
    expect(container.textContent).toContain('需求评审')
    expect(container.textContent).toContain('生成原型')
  })

  it('点行切换右侧详情并展示诊断与产出文件', async () => {
    renderPage()
    const row = container.querySelector<HTMLButtonElement>('[data-run-id="run-2"]')
    expect(row).not.toBeNull()
    await act(async () => { row?.click() })
    const detail = container.querySelector('[data-testid="task-history-detail"]')
    expect(detail?.textContent).toContain('生成项目原型（双端）')
    expect(detail?.textContent).toContain('最终完整度校验未识别部分分片模块标记。')
    expect(container.querySelector('[data-testid="task-history-diagnostic"]')).not.toBeNull()
  })

  it('详情在元信息下展示执行参数两列键值', async () => {
    renderPage()
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-run-id="run-2"]')?.click()
    })
    const params = container.querySelector('[data-testid="task-history-params"]')
    expect(params).not.toBeNull()
    expect(params?.textContent).toContain('生成范围')
    expect(params?.textContent).toContain('双端')
    expect(params?.textContent).toContain('用户端配置')
    expect(params?.textContent).toContain('参考竞品首页的商品卡片排布')
    const items = params?.querySelectorAll('.th-param') ?? []
    expect(items).toHaveLength(4)
  })

  it('点产出文件经只读文件通道打开预览（默认折叠，先展开）', async () => {
    renderPage()
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-run-id="run-2"]')?.click()
    })
    expect(container.querySelector('[data-testid="task-history-artifacts"]')).toBeNull()
    await act(async () => { artifactsToggle()?.click() })
    const artifact = container.querySelector<HTMLButtonElement>('[data-testid="task-history-artifact"]')
    expect(artifact).not.toBeNull()
    await act(async () => { artifact?.click() })
    await flush()
    expect(call).toHaveBeenCalledWith('workspaceFiles', 'read', expect.objectContaining({
      path: '.spec/prototypes/__project__/blueprint.json',
    }))
    expect(document.querySelector('[data-testid="chat-file-viewer"]')).not.toBeNull()
  })

  it('产出文件默认收起，标题行只有一个箭头按钮控制展开', async () => {
    renderPage()
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-run-id="run-2"]')?.click()
    })
    expect(container.querySelector('[data-testid="task-history-artifacts"]')).toBeNull()
    expect(artifactsToggle()?.getAttribute('aria-expanded')).toBe('false')
    expect(artifactsToggle()?.getAttribute('aria-label')).toBe('展开产出文件')
    expect(container.textContent).toContain('产出文件（1）')
    expect(container.textContent).not.toContain('点击预览')

    await act(async () => { artifactsToggle()?.click() })
    const list = container.querySelector('[data-testid="task-history-artifacts"]')
    expect(list?.querySelectorAll('[data-testid="task-history-artifact"]')).toHaveLength(1)
    expect(artifactsToggle()?.getAttribute('aria-expanded')).toBe('true')
    expect(artifactsToggle()?.getAttribute('aria-label')).toBe('收起产出文件')

    await act(async () => { artifactsToggle()?.click() })
    expect(container.querySelector('[data-testid="task-history-artifacts"]')).toBeNull()
    expect(artifactsToggle()?.getAttribute('aria-expanded')).toBe('false')
  })

  it('换选另一条记录不继承上一条的展开状态', async () => {
    renderPage()
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-run-id="run-2"]')?.click()
    })
    await act(async () => { artifactsToggle()?.click() })
    expect(container.querySelector('[data-testid="task-history-artifacts"]')).not.toBeNull()

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-run-id="run-1"]')?.click()
    })
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-run-id="run-2"]')?.click()
    })
    expect(container.querySelector('[data-testid="task-history-artifacts"]')).toBeNull()
    expect(artifactsToggle()?.getAttribute('aria-expanded')).toBe('false')
  })

  it('折叠再展开后文件行仍可打开预览', async () => {
    renderPage()
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-run-id="run-2"]')?.click()
    })
    await act(async () => { artifactsToggle()?.click() })
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="task-history-artifact"]')?.click()
    })
    await flush()
    expect(document.querySelector('[data-testid="chat-file-viewer"]')).not.toBeNull()
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="chat-file-viewer-close"]')?.click()
    })
    expect(document.querySelector('[data-testid="chat-file-viewer"]')).toBeNull()

    await act(async () => { artifactsToggle()?.click() })
    await act(async () => { artifactsToggle()?.click() })
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="task-history-artifact"]')?.click()
    })
    await flush()
    expect(document.querySelector('[data-testid="chat-file-viewer"]')).not.toBeNull()
    const reads = call.mock.calls.filter(([namespace, method, args]) => namespace === 'workspaceFiles'
      && method === 'read'
      && (args as { readonly path?: string }).path === '.spec/prototypes/__project__/blueprint.json')
    expect(reads).toHaveLength(2)
  })

  it('步骤行在没有单步成本时省略成本列，且不再提供直达对话入口', () => {
    const base = recordAt(0)
    const step = base.steps[0]
    if (step === undefined) throw new Error('缺少步骤样本')
    renderPage([{ ...base, steps: [{ ...step, usage: undefined }] }])
    const row = container.querySelector('[data-testid="task-history-step"]')
    expect(row).not.toBeNull()
    expect(row?.textContent).not.toContain('—')
    expect(container.textContent).not.toContain('点击直达对话')
    expect(row?.tagName).toBe('DIV')
    expect(row?.closest('button')).toBeNull()
  })

  it('有运行中记录时按秒刷新耗时，结束后不再跳动', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 0, 1, 10, 0, 0))
    const base = recordAt(0)
    const step = base.steps[0]
    if (step === undefined) throw new Error('缺少步骤样本')
    const running: TaskRunRecord = {
      ...base,
      startedAt: Date.now(),
      endedAt: undefined,
      durationMs: undefined,
      steps: [{ ...step, status: 'running', startedAt: Date.now(), durationMs: undefined }],
    }
    renderPage([running])
    const durationOf = (): string | null =>
      container.querySelector('[data-testid="task-history-step"] .th-tl-meta span:nth-child(2)')?.textContent ?? null
    expect(durationOf()).toBe('0.0s')

    await act(async () => { vi.advanceTimersByTime(3_000) })
    expect(durationOf()).toBe('3s')
    expect(container.querySelector('[data-testid="task-history-kpi"]')?.textContent).toContain('3s')
    vi.useRealTimers()
  })

  it('失败的原型记录给出从失败步继续、先预览已生成与忽略', async () => {
    const failed = recordAt(1)
    const onResume = vi.fn(async () => ({ ok: true, message: '已继续执行。' }))
    const onReassemble = vi.fn(async () => ({ ok: true, message: '已装配。' }))
    renderPage([failed], { onResume, onReassemble })
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-run-id="run-2"]')?.click()
    })
    const labels = [...container.querySelectorAll<HTMLButtonElement>('.th-d-actions button')]
      .map(button => button.textContent ?? '')
    expect(labels.some(label => label.includes('从失败步继续'))).toBe(true)
    expect(labels.some(label => label.includes('先预览已生成'))).toBe(true)
    expect(labels.some(label => label.includes('忽略'))).toBe(true)
    const resume = [...container.querySelectorAll<HTMLButtonElement>('.th-d-actions button')]
      .find(button => button.textContent?.includes('从失败步继续'))
    await act(async () => { resume?.click() })
    expect(onResume).toHaveBeenCalledTimes(1)
  })

  it('已忽略的记录显示已忽略，且不计入需处理计数', async () => {
    const dismissed = { ...recordAt(1), dismissed: true }
    renderPage([dismissed])
    expect(container.querySelector('[data-testid="task-history-kpi"]')?.textContent).toContain('0 需处理')
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-run-id="run-2"]')?.click()
    })
    expect(container.querySelector('[data-run-id="run-2"]')?.textContent).toContain('已忽略')
    const labels = [...container.querySelectorAll<HTMLButtonElement>('.th-d-actions button')]
      .map(button => button.textContent ?? '')
    expect(labels.some(label => label.includes('忽略'))).toBe(false)
  })

  it('半路暂停的记录显示已暂停并可一键继续剩余步骤', async () => {
    const base = recordAt(0)
    const doneStep = base.steps[0]
    if (doneStep === undefined) throw new Error('缺少步骤样本')
    const pending: TaskRunRecord = {
      ...base,
      endedAt: undefined,
      durationMs: undefined,
      steps: [
        doneStep,
        {
          stepId: 'role-1',
          role: 'subtask',
          stageLabel: '需求评审',
          label: '架构师',
          status: 'pending',
        },
      ],
    }
    const onResume = vi.fn(async () => ({ ok: true, message: '已继续执行。' }))
    renderPage([pending], { onResume })
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-run-id="run-1"]')?.click()
    })
    expect(container.querySelector('[data-run-id="run-1"]')?.textContent).toContain('已暂停')
    const hint = container.querySelector('[data-testid="task-history-resume-hint"]')
    expect(hint?.textContent).toContain('已完成 1/2 步，剩余 1 步尚未启动')
    expect(hint?.textContent).toContain('点击「继续执行剩余步骤」将自动接续跑完全程')
    const resume = [...container.querySelectorAll<HTMLButtonElement>('.th-d-actions button')]
      .find(button => button.textContent?.includes('继续执行剩余步骤'))
    expect(resume).toBeDefined()
    await act(async () => { resume?.click() })
    expect(onResume).toHaveBeenCalledTimes(1)
  })
})
