/**
 * 总览页直观图表（纯 SVG + CSS token，零第三方图表库）：
 *   1. 任务燃尽图：实际剩余数（主题色实线 + 渐变填充）与参考匀速线（虚线）+ 悬停详情浮卡；
 *   2. 成员负载条：按办公室成员人名分组展示各阶段分布与总数；
 *   3. 真实进度甘特图：筛选胶囊 + 4 种状态进度条 + 依赖连线（悬停高亮）+ 点击跳转任务详情。
 */
import { useMemo, useState } from 'react'
import type { JSX } from 'react'
import { Button, Card } from '@heroui/react'

import type { Translate } from '../locale.ts'
import type { JobRoleRow, TaskRow } from '../spec/rows.ts'
import {
  buildBurndownSeries, buildGanttData, buildMemberWorkloads, type GanttFilter,
} from './dashboard-charts.ts'

export interface DashboardChartsSectionProps {
  readonly t: Translate
  readonly tasks: readonly TaskRow[]
  readonly roles: readonly JobRoleRow[]
  readonly presetNames?: Readonly<Record<string, string>> | undefined
  readonly onOpenTask?: ((taskId: string) => void) | undefined
}

const CHART_W = 560
const CHART_H = 196
const PAD_L = 34
const PAD_R = 16
const PAD_T = 16
const PAD_B = 28

function BurndownChartCard(props: {
  readonly t: Translate
  readonly tasks: readonly TaskRow[]
}): JSX.Element {
  const { t, tasks } = props
  const series = useMemo(() => buildBurndownSeries(tasks), [tasks])
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null)

  const plotW = CHART_W - PAD_L - PAD_R
  const plotH = CHART_H - PAD_T - PAD_B
  const maxY = Math.max(1, series.maxRemaining)
  const count = series.points.length
  const xOf = (idx: number): number => PAD_L + (count <= 1 ? plotW / 2 : (idx / (count - 1)) * plotW)
  const yOf = (val: number): number => PAD_T + plotH - (val / maxY) * plotH

  const actualPoints = series.points
    .map((pt, idx) => (pt.isFuture ? null : { pt, idx, x: xOf(idx), y: yOf(pt.remaining) }))
    .filter((item): item is NonNullable<typeof item> => item !== null)

  const actualPath = actualPoints
    .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
    .join(' ')

  const firstActual = actualPoints[0]
  const lastActual = actualPoints[actualPoints.length - 1]
  const areaPath = firstActual === undefined || lastActual === undefined
    ? ''
    : `${actualPath} L ${lastActual.x.toFixed(1)} ${(PAD_T + plotH).toFixed(1)} L ${firstActual.x.toFixed(1)} ${(PAD_T + plotH).toFixed(1)} Z`

  const idealPath = series.points
    .map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${xOf(idx).toFixed(1)} ${yOf(pt.ideal).toFixed(1)}`)
    .join(' ')

  const yTicks = maxY <= 2 ? [0, maxY] : [0, Math.round(maxY / 2), maxY]
  const labelStep = count <= 7 ? 1 : Math.ceil(count / 6)
  const hovered = hoveredIdx !== null ? series.points[hoveredIdx] : undefined

  return (
    <Card className="info-card dashboard-chart-card" data-testid="dashboard-burndown">
      <div className="dashboard-chart-head">
        <div>
          <h3>{t('dashboard.charts.burndownTitle')}</h3>
          <p className="detail-note">{t('dashboard.charts.burndownSub')}</p>
        </div>
        <div className="dashboard-chart-legend">
          <span className="chart-legend-item">
            <span className="chart-legend-line is-actual" aria-hidden="true" />
            <span>{t('dashboard.charts.actualRemaining')}</span>
          </span>
          <span className="chart-legend-item">
            <span className="chart-legend-line is-ideal" aria-hidden="true" />
            <span>{t('dashboard.charts.idealPace')}</span>
          </span>
        </div>
      </div>

      {series.points.length === 0
        ? <p className="empty" data-testid="dashboard-burndown-empty">{t('dashboard.charts.emptyTasks')}</p>
        : (
          <div className="burndown-wrap">
            {series.isSingleDay && (
              <p className="detail-note" data-testid="dashboard-burndown-single-day">
                {t('dashboard.charts.singleDayHint')}
              </p>
            )}
            <svg
              className="burndown-svg"
              viewBox={`0 0 ${String(CHART_W)} ${String(CHART_H)}`}
              role="img"
              aria-label={t('dashboard.charts.burndownTitle')}
            >
              <defs>
                <linearGradient id="burndownAreaGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.24" />
                  <stop offset="100%" stopColor="var(--accent)" stopOpacity="0.02" />
                </linearGradient>
              </defs>

              {yTicks.map((val) => {
                const y = yOf(val)
                return (
                  <g key={`y-${String(val)}`}>
                    <line
                      x1={PAD_L}
                      y1={y}
                      x2={CHART_W - PAD_R}
                      y2={y}
                      className="burndown-grid-line"
                    />
                    <text x={PAD_L - 8} y={y + 4} textAnchor="end" className="burndown-axis-text">
                      {val}
                    </text>
                  </g>
                )
              })}

              {series.points.map((pt, idx) => {
                if (idx % labelStep !== 0 && idx !== count - 1) return null
                return (
                  <text
                    key={pt.dateKey}
                    x={xOf(idx)}
                    y={CHART_H - 6}
                    textAnchor="middle"
                    className="burndown-axis-text"
                  >
                    {pt.label}
                  </text>
                )
              })}

              {idealPath !== '' && <path d={idealPath} className="burndown-ideal-line" fill="none" />}
              {areaPath !== '' && <path d={areaPath} fill="url(#burndownAreaGrad)" />}
              {actualPath !== '' && <path d={actualPath} className="burndown-actual-line" fill="none" />}

              {actualPoints.map(p => (
                <g
                  key={p.pt.dateKey}
                  className="burndown-node-group"
                  onMouseEnter={() => { setHoveredIdx(p.idx) }}
                  onMouseLeave={() => { setHoveredIdx(null) }}
                >
                  <circle cx={p.x} cy={p.y} r={10} fill="transparent" />
                  <circle
                    cx={p.x}
                    cy={p.y}
                    r={hoveredIdx === p.idx ? 4.5 : 3}
                    className="burndown-node-dot"
                  />
                </g>
              ))}
            </svg>

            {hovered !== undefined && hoveredIdx !== null && (
              <div
                className="burndown-tooltip"
                data-testid="dashboard-burndown-tooltip"
                style={{ left: `${String(Math.min(78, Math.max(8, (xOf(hoveredIdx) / CHART_W) * 100)))}%` }}
              >
                <strong className="mono">{hovered.dateKey}</strong>
                <span>{t('dashboard.charts.tooltipRemaining', { count: hovered.remaining })}</span>
                <span>{t('dashboard.charts.tooltipCompleted', { count: hovered.completed })}</span>
              </div>
            )}
          </div>
        )}
    </Card>
  )
}

function MemberWorkloadCard(props: {
  readonly t: Translate
  readonly tasks: readonly TaskRow[]
  readonly roles: readonly JobRoleRow[]
  readonly presetNames?: Readonly<Record<string, string>> | undefined
}): JSX.Element {
  const { t, tasks, roles, presetNames } = props
  const workloads = useMemo(
    () => buildMemberWorkloads(tasks, roles, presetNames, t('dashboard.charts.unassigned')),
    [presetNames, roles, t, tasks],
  )
  const maxTotal = Math.max(1, ...workloads.map(w => w.total))

  return (
    <Card className="info-card dashboard-chart-card" data-testid="dashboard-workload">
      <div className="dashboard-chart-head">
        <div>
          <h3>{t('dashboard.charts.workloadTitle')}</h3>
          <p className="detail-note">{t('dashboard.charts.workloadSub')}</p>
        </div>
        <div className="dashboard-chart-legend">
          <span className="chart-legend-item">
            <span className="chart-legend-dot is-pending" aria-hidden="true" />
            <span>{t('task.stage.pending')}</span>
          </span>
          <span className="chart-legend-item">
            <span className="chart-legend-dot is-implementing" aria-hidden="true" />
            <span>{t('task.stage.implementing')}</span>
          </span>
          <span className="chart-legend-item">
            <span className="chart-legend-dot is-verifying" aria-hidden="true" />
            <span>{t('task.stage.verifying')}</span>
          </span>
          <span className="chart-legend-item">
            <span className="chart-legend-dot is-closed" aria-hidden="true" />
            <span>{t('task.stage.closed')}</span>
          </span>
        </div>
      </div>

      {workloads.length === 0
        ? <p className="empty" data-testid="dashboard-workload-empty">{t('dashboard.charts.emptyTasks')}</p>
        : (
          <ul className="workload-list">
            {workloads.map(row => (
              <li key={row.memberKey} className="workload-row" data-testid="dashboard-workload-row">
                <span className="workload-name" title={row.memberName}>{row.memberName}</span>
                <div className="workload-bar-track" aria-label={`${row.memberName} ${String(row.total)}`}>
                  <div className="workload-bar-fill" style={{ width: `${String((row.total / maxTotal) * 100)}%` }}>
                    {row.pending > 0 && (
                      <span
                        className="workload-seg is-pending"
                        style={{ flexGrow: row.pending }}
                        title={`${t('task.stage.pending')}: ${String(row.pending)}`}
                      />
                    )}
                    {row.implementing > 0 && (
                      <span
                        className="workload-seg is-implementing"
                        style={{ flexGrow: row.implementing }}
                        title={`${t('task.stage.implementing')}: ${String(row.implementing)}`}
                      />
                    )}
                    {row.verifying > 0 && (
                      <span
                        className="workload-seg is-verifying"
                        style={{ flexGrow: row.verifying }}
                        title={`${t('task.stage.verifying')}: ${String(row.verifying)}`}
                      />
                    )}
                    {row.closed > 0 && (
                      <span
                        className="workload-seg is-closed"
                        style={{ flexGrow: row.closed }}
                        title={`${t('task.stage.closed')}: ${String(row.closed)}`}
                      />
                    )}
                  </div>
                </div>
                <span className="workload-total mono">{row.total}</span>
              </li>
            ))}
          </ul>
        )}
    </Card>
  )
}

const GANTT_ROW_H = 34

function GanttChartCard(props: {
  readonly t: Translate
  readonly tasks: readonly TaskRow[]
  readonly onOpenTask?: ((taskId: string) => void) | undefined
}): JSX.Element {
  const { t, tasks, onOpenTask } = props
  const [filter, setFilter] = useState<GanttFilter>('all')
  const [hoveredTaskId, setHoveredTaskId] = useState<string | null>(null)
  const gantt = useMemo(() => buildGanttData(tasks, filter), [filter, tasks])

  const svgHeight = Math.max(1, gantt.rows.length * GANTT_ROW_H)

  return (
    <Card className="info-card dashboard-chart-card dashboard-gantt-card" data-testid="dashboard-gantt">
      <div className="dashboard-chart-head">
        <div>
          <h3>{t('dashboard.charts.ganttTitle')}</h3>
          <p className="detail-note">{t('dashboard.charts.ganttSub')}</p>
        </div>
        <div className="gantt-filter-pills" role="group" aria-label={t('dashboard.charts.ganttTitle')}>
          <Button
            size="sm"
            variant={filter === 'all' ? 'primary' : 'ghost'}
            data-testid="gantt-filter-all"
            onPress={() => { setFilter('all') }}
          >
            {t('dashboard.charts.filterAll')}
          </Button>
          <Button
            size="sm"
            variant={filter === 'active' ? 'primary' : 'ghost'}
            data-testid="gantt-filter-active"
            onPress={() => { setFilter('active') }}
          >
            {t('dashboard.charts.filterActive')}
          </Button>
        </div>
      </div>

      {gantt.rows.length === 0
        ? <p className="empty" data-testid="dashboard-gantt-empty">{t('dashboard.charts.emptyGantt')}</p>
        : (
          <div className="gantt-shell">
            <div className="gantt-ticks-row">
              <div className="gantt-label-spacer" />
              <div className="gantt-ticks-track">
                {gantt.ticks.map(tick => (
                  <span
                    key={`${String(tick.ratio)}-${tick.label}`}
                    className="gantt-tick mono"
                    style={{ left: `${String(tick.ratio * 100)}%` }}
                  >
                    {tick.label}
                  </span>
                ))}
              </div>
            </div>

            <div className="gantt-body">
              {gantt.dependencies.length > 0 && (
                <svg
                  className="gantt-deps-svg"
                  viewBox={`0 0 1000 ${String(svgHeight)}`}
                  preserveAspectRatio="none"
                  aria-hidden="true"
                >
                  {gantt.dependencies.map((edge) => {
                    const active = hoveredTaskId === edge.fromId || hoveredTaskId === edge.toId
                    const x1 = Math.min(994, Math.max(6, edge.fromXRatio * 1000))
                    const y1 = edge.fromRow * GANTT_ROW_H + GANTT_ROW_H / 2
                    const x2 = Math.min(994, Math.max(6, edge.toXRatio * 1000))
                    const y2 = edge.toRow * GANTT_ROW_H + GANTT_ROW_H / 2
                    const midX = Math.max(4, Math.min(996, (x1 + x2) / 2))
                    const d = `M ${x1.toFixed(1)} ${y1.toFixed(1)} L ${midX.toFixed(1)} ${y1.toFixed(1)} L ${midX.toFixed(1)} ${y2.toFixed(1)} L ${x2.toFixed(1)} ${y2.toFixed(1)}`
                    return (
                      <path
                        key={`${edge.fromId}->${edge.toId}`}
                        d={d}
                        className={`gantt-dep-line${active ? ' is-highlighted' : ''}`}
                        fill="none"
                      />
                    )
                  })}
                </svg>
              )}

              {gantt.rows.map((row) => {
                const isRelated = hoveredTaskId === row.id
                  || gantt.dependencies.some(
                    edge => (edge.fromId === hoveredTaskId && edge.toId === row.id)
                      || (edge.toId === hoveredTaskId && edge.fromId === row.id),
                  )
                return (
                  <button
                    key={row.id}
                    type="button"
                    className={`gantt-row${isRelated ? ' is-hovered' : ''}`}
                    data-testid="dashboard-gantt-row"
                    data-task-id={row.id}
                    onMouseEnter={() => { setHoveredTaskId(row.id) }}
                    onMouseLeave={() => { setHoveredTaskId(null) }}
                    onClick={() => { onOpenTask?.(row.id) }}
                  >
                    <span className="gantt-row-label" title={`${row.id} ${row.title}`}>
                      <span className={`gantt-state-dot is-${row.kind}`} aria-hidden="true" />
                      <span className="gantt-row-id mono">{row.id}</span>
                      <span className="gantt-row-title">{row.title}</span>
                    </span>
                    <span className="gantt-row-track">
                      <span
                        className={`gantt-bar is-${row.kind}`}
                        style={{
                          left: `${String(row.startRatio * 100)}%`,
                          width: `${String(Math.max(2.5, row.widthRatio * 100))}%`,
                        }}
                        title={`${row.startKey} → ${row.endKey}`}
                      />
                    </span>
                  </button>
                )
              })}
            </div>
          </div>
        )}
    </Card>
  )
}

/**
 * 总览页图表区：上排燃尽图 + 团队负载，下排通栏进度甘特图。
 * @param props - 任务、成员名册与跳转回调。
 * @returns 图表区 JSX。
 */
export function DashboardChartsSection(props: DashboardChartsSectionProps): JSX.Element {
  return (
    <section className="dashboard-charts" data-testid="dashboard-charts">
      <div className="dashboard-charts-top">
        <BurndownChartCard t={props.t} tasks={props.tasks} />
        <MemberWorkloadCard
          t={props.t}
          tasks={props.tasks}
          roles={props.roles}
          presetNames={props.presetNames}
        />
      </div>
      <GanttChartCard
        t={props.t}
        tasks={props.tasks}
        onOpenTask={props.onOpenTask}
      />
    </section>
  )
}
