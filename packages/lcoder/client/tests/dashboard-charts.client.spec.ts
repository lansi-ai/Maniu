import { describe, expect, it } from 'vitest'

import { buildBurndownSeries, buildGanttData, buildMemberWorkloads } from '../src/pages/dashboard-charts.ts'
import type { JobRoleRow, TaskRow } from '../src/spec/rows.ts'

function task(id: string, state: string, overrides: Partial<TaskRow> = {}): TaskRow {
  return {
    id,
    title: `任务 ${id}`,
    description: '',
    attachments: [],
    state,
    grade: 'B',
    rules: [],
    evidence: [],
    dependsOn: [],
    paths: [],
    irreversible: [],
    openedAt: '2026-11-20T08:00:00Z',
    ...overrides,
  }
}

describe('dashboard-charts 纯函数数据派生', () => {
  const now = new Date(2026, 10, 24, 15, 0, 0)

  it('空任务时返回空序列', () => {
    const burndown = buildBurndownSeries([], now)
    expect(burndown.points).toEqual([])
    expect(burndown.totalTasks).toBe(0)

    const gantt = buildGanttData([], 'all', now)
    expect(gantt.rows).toEqual([])
    expect(gantt.dependencies).toEqual([])

    expect(buildMemberWorkloads([], [])).toEqual([])
  })

  it('所有任务同一天开立时至少展开 5 天窗口，不退化成单点', () => {
    const tasks = [
      task('T-01', 'implementing', { openedAt: '2026-11-24T01:00:00Z' }),
      task('T-02', 'closed', { openedAt: '2026-11-24T02:00:00Z', closedAt: '2026-11-24T05:00:00Z' }),
    ]
    const burndown = buildBurndownSeries(tasks, now)
    expect(burndown.isSingleDay).toBe(true)
    expect(burndown.points.length).toBe(5)
    expect(burndown.points[0]?.remaining).toBe(1)
    expect(burndown.points[0]?.completed).toBe(1)
    expect(burndown.points[4]?.isFuture).toBe(true)
    expect(burndown.points[4]?.ideal).toBe(0)
  })

  it('跨多日开立与收口时正确计算每日剩余数与累计完成数', () => {
    const tasks = [
      task('T-01', 'closed', { openedAt: '2026-11-20T08:00:00', closedAt: '2026-11-22T10:00:00' }),
      task('T-02', 'implementing', { openedAt: '2026-11-21T08:00:00' }),
      task('T-03', 'verifying', { openedAt: '2026-11-23T08:00:00' }),
    ]
    const burndown = buildBurndownSeries(tasks, now)
    expect(burndown.isSingleDay).toBe(false)
    expect(burndown.points.length).toBe(5)
    expect(burndown.points[0]).toMatchObject({ dateKey: '2026-11-20', remaining: 1, completed: 0 })
    expect(burndown.points[1]).toMatchObject({ dateKey: '2026-11-21', remaining: 2, completed: 0 })
    expect(burndown.points[2]).toMatchObject({ dateKey: '2026-11-22', remaining: 1, completed: 1 })
    expect(burndown.points[4]).toMatchObject({ dateKey: '2026-11-24', remaining: 2, completed: 1 })
  })

  it('甘特图正确绘制 4 种状态条段、T-09 → T-04 依赖连线与筛选器', () => {
    const tasks = [
      task('T-04', 'closed', { openedAt: '2026-11-20T08:00:00', closedAt: '2026-11-22T09:00:00' }),
      task('T-09', 'implementing', { openedAt: '2026-11-22T10:00:00', dependsOn: ['T-04'] }),
      task('T-10', 'verifying', { openedAt: '2026-11-23T10:00:00' }),
      task('T-11', 'contracted', { openedAt: '2026-11-24T10:00:00' }),
    ]
    const all = buildGanttData(tasks, 'all', now)
    expect(all.rows.map(r => `${r.id}:${r.kind}`)).toEqual([
      'T-04:closed',
      'T-09:implementing',
      'T-10:verifying',
      'T-11:pending',
    ])
    expect(all.dependencies).toHaveLength(1)
    expect(all.dependencies[0]).toMatchObject({ fromId: 'T-04', toId: 'T-09', fromRow: 0, toRow: 1 })

    const active = buildGanttData(tasks, 'active', now)
    expect(active.rows.map(r => r.id)).toEqual(['T-09', 'T-10', 'T-11'])
    expect(active.dependencies).toEqual([])
  })

  it('成员负载按人名分组展示，不暴露英文角色 id', () => {
    const roles: JobRoleRow[] = [
      { id: 'frontend-eng', name: '前端工程师—林川', inherits: 'dev' },
    ]
    const tasks = [
      task('T-01', 'closed', { role: 'preset:maniu-pm' }),
      task('T-02', 'implementing', { role: 'frontend-eng' }),
      task('T-03', 'verifying', { role: 'frontend-eng' }),
      task('T-04', 'drafting'),
    ]
    const workloads = buildMemberWorkloads(tasks, roles, undefined, '待认领')
    expect(workloads[0]).toMatchObject({ memberName: '林川', implementing: 1, verifying: 1, total: 2, unassigned: false })
    expect(workloads[1]).toMatchObject({ memberName: '文轩', closed: 1, total: 1, unassigned: false })
    expect(workloads[2]).toMatchObject({ memberName: '待认领', pending: 1, total: 1, unassigned: true })
    for (const row of workloads) {
      expect(row.memberName).not.toMatch(/maniu|frontend-eng/u)
    }
  })
})
