// @vitest-environment jsdom
/** 任务看板：五栏人话映射、模块端名、可执行/阻塞提示与自然数字排序。 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TasksPage } from '../src/pages/tasks.tsx'
import {
  BOARD_COLUMNS,
  STATE_LABELS,
  blockingDependenciesOf,
  sortTasks,
  trackLabel,
} from '../src/spec/board.ts'
import { emptyProjection, type SpecProjection } from '../src/spec/load.ts'
import type { TaskRow } from '../src/spec/rows.ts'
import type { ProjectScope } from '../src/workspace/use-workspaces.ts'

const PROJECT: ProjectScope = {
  workspaceId: 'ws-1',
  scopeSessionId: 'session-1',
  title: 'seed-sandbox',
  path: 'E:/Projects/LCoder/lcoder/seed-sandbox',
}

function makeTask(overrides: Partial<TaskRow> & Pick<TaskRow, 'id' | 'title'>): TaskRow {
  return {
    state: 'drafting',
    grade: 'B',
    description: '',
    paths: [],
    irreversible: [],
    evidence: [],
    rules: [],
    dependsOn: [],
    attachments: [],
    ...overrides,
  }
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
})

describe('board helpers', () => {
  it('只保留五栏人话阶段，不再展示需求确认或起草/已签约等行话', () => {
    expect(BOARD_COLUMNS.map(col => col.label)).toEqual([
      '待确认',
      '待开发',
      '开发中',
      '待验收',
      '已完成',
    ])
    expect(STATE_LABELS.drafting).toBe('待确认')
    expect(STATE_LABELS.contracted).toBe('待开发')
  })

  it('将内部轨标识映射为人类可读模块名', () => {
    expect(trackLabel('api')).toBe('后端接口')
    expect(trackLabel('h5')).toBe('前端页面')
    expect(trackLabel('general')).toBe('通用基础')
    expect(trackLabel('custom-track')).toBe('custom-track')
    expect(trackLabel(undefined)).toBeUndefined()
  })

  it('按可执行优先、自然数字编号顺序排列任务（T-02 在 T-10 前）', () => {
    const t01 = makeTask({ id: 'T-01', title: '已完成前置', state: 'closed' })
    const t02 = makeTask({ id: 'T-02', title: '可立即开始', state: 'drafting', dependsOn: ['T-01'] })
    const t03 = makeTask({ id: 'T-03', title: '被阻塞任务', state: 'drafting', dependsOn: ['T-02'] })
    const t10 = makeTask({ id: 'T-10', title: '十号可开始', state: 'drafting', dependsOn: [] })

    expect(blockingDependenciesOf(t02, [t01, t02, t03, t10])).toEqual([])
    expect(blockingDependenciesOf(t03, [t01, t02, t03, t10])).toEqual(['T-02'])

    const sorted = sortTasks([t10, t03, t02], [t01, t02, t03, t10])
    expect(sorted.map(t => t.id)).toEqual(['T-02', 'T-10', 'T-03'])
  })
})

describe('TasksPage board cards', () => {
  it('卡片不展示冗余状态与「轨」字，清晰标出可开始与需先完成前置', async () => {
    const t01 = makeTask({ id: 'T-01', title: '基础骨架', state: 'drafting', track: 'general', role: 'api-dev' })
    const t02 = makeTask({
      id: 'T-02',
      title: '报销列表页',
      state: 'drafting',
      track: 'h5',
      dependsOn: ['T-01'],
      role: 'fe-dev',
    })
    const projection: SpecProjection = {
      ...emptyProjection,
      project: {
        kind: 'web',
        repoUrl: '',
        branch: '—',
        docs: { product: '', architecture: '', tests: '' },
        environments: [],
        tracks: [],
      },
      tasks: [t01, t02],
      flow: null,
    }

    await act(async () => {
      root.render(
        <TasksPage
          project={PROJECT}
          projection={projection}
          sessions={[]}
          loading={false}
          error={null}
          requirementFilter={null}
          onClearRequirementFilter={vi.fn()}
          onReload={vi.fn()}
        />,
      )
    })

    const text = container.textContent ?? ''
    expect(text).toContain('待确认')
    expect(text).toContain('可开始')
    expect(text).toContain('需先完成 T-01')
    expect(text).toContain('通用基础')
    expect(text).toContain('前端页面')
    expect(text).not.toContain('起草')
    expect(text).not.toContain('轨 ')
  })
})

describe('任务卡运行态徽标', () => {
  function projectionOf(tasks: readonly TaskRow[]): SpecProjection {
    return {
      ...emptyProjection,
      project: {
        kind: 'web',
        repoUrl: '',
        branch: '—',
        docs: { product: '', architecture: '', tests: '' },
        environments: [],
        tracks: [],
      },
      tasks: [...tasks],
      flow: null,
    }
  }

  async function renderBoard(
    tasks: readonly TaskRow[],
    sessions: readonly { readonly sessionId: string; readonly running: boolean; readonly updatedAt: number; readonly blank: boolean }[],
  ): Promise<void> {
    await act(async () => {
      root.render(
        <TasksPage
          project={PROJECT}
          projection={projectionOf(tasks)}
          sessions={sessions}
          loading={false}
          error={null}
          requirementFilter={null}
          onClearRequirementFilter={vi.fn()}
          onReload={vi.fn()}
        />,
      )
    })
  }

  function cardOf(taskId: string): HTMLElement | null {
    return container.querySelector(`[data-task-id="${taskId}"]`)
  }

  it('验收中且会话在跑：只在右上角显示验收徽标，不显示可开始', async () => {
    const task = makeTask({ id: 'T-01', title: '验收中的任务', state: 'verifying', session: 'session-run' })
    await renderBoard([task], [{ sessionId: 'session-run', running: true, updatedAt: 1, blank: false }])

    const card = cardOf('T-01')
    expect(card?.getAttribute('data-run-status')).toBe('running')
    expect(card?.getAttribute('data-ready')).toBe('false')
    expect(card?.querySelector('[data-testid="task-card-running"]')?.textContent).toBe('验收中')
    expect(card?.querySelector('[data-testid="task-card-ready"]')).toBeNull()
    expect(card?.querySelector('[data-testid="task-card-blocked"]')).toBeNull()
    expect(card?.textContent).not.toContain('可开始')
  })

  it('开发中且会话在跑：显示处理中徽标，底部不再重复运行中', async () => {
    const task = makeTask({ id: 'T-01', title: '开发中的任务', state: 'implementing', session: 'session-run' })
    await renderBoard([task], [{ sessionId: 'session-run', running: true, updatedAt: 1, blank: false }])

    const card = cardOf('T-01')
    expect(card?.getAttribute('data-ready')).toBe('false')
    expect(card?.querySelector('[data-testid="task-card-running"]')?.textContent).toBe('处理中')
    expect(card?.querySelector('[data-testid="task-card-ready"]')).toBeNull()
    expect(card?.textContent).not.toContain('运行中')
  })

  it('开发中未运行：不显示可开始', async () => {
    const task = makeTask({ id: 'T-01', title: '开发中的任务', state: 'implementing', session: 'session-idle' })
    await renderBoard([task], [{ sessionId: 'session-idle', running: false, updatedAt: 1, blank: false }])

    const card = cardOf('T-01')
    expect(card?.getAttribute('data-run-status')).toBe('queued')
    expect(card?.getAttribute('data-ready')).toBe('false')
    expect(card?.querySelector('[data-testid="task-card-ready"]')).toBeNull()
  })

  it('待开发无阻塞未运行：显示可开始，data-ready 同步为 true', async () => {
    const task = makeTask({ id: 'T-01', title: '待开发的任务', state: 'contracted', session: 'session-idle' })
    await renderBoard([task], [{ sessionId: 'session-idle', running: false, updatedAt: 1, blank: false }])

    const card = cardOf('T-01')
    expect(card?.getAttribute('data-ready')).toBe('true')
    expect(card?.querySelector('[data-testid="task-card-ready"]')?.textContent).toBe('可开始')
    expect(card?.querySelector('[data-testid="task-card-running"]')).toBeNull()
  })

  it('被前置阻塞的待开发任务只显示阻塞提示，data-ready 为 false', async () => {
    const prerequisite = makeTask({ id: 'T-01', title: '前置任务', state: 'implementing' })
    const blocked = makeTask({ id: 'T-02', title: '被阻塞任务', state: 'drafting', dependsOn: ['T-01'] })
    await renderBoard([prerequisite, blocked], [])

    const card = cardOf('T-02')
    expect(card?.getAttribute('data-ready')).toBe('false')
    expect(card?.querySelector('[data-testid="task-card-blocked"]')?.textContent).toBe('需先完成 T-01')
    expect(card?.querySelector('[data-testid="task-card-ready"]')).toBeNull()
  })
})
