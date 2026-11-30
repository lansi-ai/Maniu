/**
 * 任务执行历史台账：按任务/类型聚合全部执行记录，提供搜索、状态筛选、排序、CSV 与右侧详情。
 *
 * 数据来自 `task-runs` 的项目账本；本页不直接写账本，修复动作只打开原会话、重新装配原型或回到发起页。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { JSX } from 'react'
import {
  ArrowDown, ArrowUp, ChevronDown, ChevronRight, Copy, Download, History, Search, TriangleAlert,
} from 'lucide-react'
import type { Translate, MessageKey } from '../locale.ts'
import type { ProjectScope } from '../workspace/use-workspaces.ts'
import { presetWorkerInfo } from '../shell/session-groups.ts'
import { FilePreviewDialog } from '../markdown/file-preview-dialog.tsx'
import {
  aggregateRunUsage,
  dismissTaskRun,
  filterTaskRuns,
  groupTaskRuns,
  isPausedTaskRun,
  primarySessionOf,
  runDuration,
  sortTaskRuns,
  summarizeTaskRun,
  taskRunCsvRows,
  taskRunStatus,
  type TaskRunCsvColumn,
  type TaskRunGroupMode,
  type TaskRunRecord,
  type TaskRunSortDirection,
  type TaskRunSortKey,
  type TaskRunStatus,
  type TaskRunStatusFilter,
  type TaskRunStep,
  type TaskRunUsage,
} from '../shell/task-runs.ts'

/** 执行类型到词典键。 */
const KIND_KEYS: Readonly<Record<TaskRunRecord['kind'], MessageKey>> = {
  prototype: 'taskHistory.kind.prototype',
  'requirement-review': 'taskHistory.kind.review',
  'requirement-revise': 'taskHistory.kind.revise',
  split: 'taskHistory.kind.split',
  'task-dev': 'taskHistory.kind.dev',
  'task-close': 'taskHistory.kind.close',
  custom: 'taskHistory.kind.custom',
}

const STATUS_KEYS: Readonly<Record<TaskRunStatus, MessageKey>> = {
  pending: 'taskHistory.status.pending',
  running: 'taskHistory.status.running',
  done: 'taskHistory.status.done',
  failed: 'taskHistory.status.failed',
}

const STATUS_FILTERS: readonly { readonly id: TaskRunStatusFilter; readonly key: MessageKey }[] = [
  { id: 'all', key: 'taskHistory.filter.all' },
  { id: 'running', key: 'taskHistory.filter.running' },
  { id: 'done', key: 'taskHistory.filter.done' },
  { id: 'failed', key: 'taskHistory.filter.failed' },
]

const GROUP_MODES: readonly { readonly id: TaskRunGroupMode; readonly key: MessageKey }[] = [
  { id: 'task', key: 'taskHistory.group.task' },
  { id: 'kind', key: 'taskHistory.group.kind' },
  { id: 'flat', key: 'taskHistory.group.flat' },
]

/** 历史页上「继续落盘」发给原会话的模型可见指令；不随界面语言变化。 */
export const RESUME_RUN_PROMPT = '请继续完成上一次执行未完成的落盘或收口动作，不要重复已完成的内容'

/** 执行历史页属性。 */
export interface TaskHistoryPageProps {
  readonly t: Translate
  readonly project: ProjectScope | null
  readonly runs: readonly TaskRunRecord[]
  readonly talentNames: Readonly<Record<string, string>>
  /** 从操作浮卡「全部历史」带入的选中记录。 */
  readonly selectedRunId?: string | null
  readonly onSelectRun?: ((runId: string) => void) | undefined
  readonly onOpenSession: (sessionId: string) => void
  readonly onOpenRequirement?: ((requirementId: string) => void) | undefined
  readonly onOpenTask?: ((taskId: string) => void) | undefined
  readonly onOpenPrototype?: ((requirementId: string | null) => void) | undefined
  /** 原型失败项的「重新装配并预览」；缺省时退回原会话继续落盘。 */
  readonly onReassemble?: ((run: TaskRunRecord) => Promise<{ readonly ok: boolean; readonly message: string }>) | undefined
  /** 续跑入口；给了就走宿主统一入口，缺省时本页直接发提示词。 */
  readonly onContinue?: ((sessionId: string, prompt: string) => Promise<{ readonly ok: boolean; readonly message: string }>) | undefined
  /** 半路暂停的轮次续跑：宿主先核对磁盘产物，再从第一个缺失步继续；缺省时退回本页续跑。 */
  readonly onResume?: ((run: TaskRunRecord) => Promise<{ readonly ok: boolean; readonly message: string }>) | undefined
}

function pad(value: number, size = 2): string {
  return String(value).padStart(size, '0')
}

/** 会话续跑请求号：不依赖只在安全上下文可用的 `crypto.randomUUID`。 */
function newPromptRequestId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/**
 * 时间戳写成台账习惯的本地时间。
 * @param stamp - 毫秒时间戳。
 * @returns `YYYY-MM-DD HH:mm:ss`。
 */
export function formatRunStamp(stamp: number): string {
  const date = new Date(stamp)
  return `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} `
    + `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function clockOf(stamp: number | undefined): string {
  if (stamp === undefined) return ''
  const date = new Date(stamp)
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/**
 * 毫秒耗时写成 `30m 07s`；不足一秒显示一位小数。
 * @param ms - 耗时毫秒；undefined 显示占位符。
 * @returns 台账展示文本。
 */
export function formatRunDuration(ms: number | undefined): string {
  if (ms === undefined) return '—'
  if (ms < 1_000) return `${(ms / 1_000).toFixed(1)}s`
  const totalSeconds = Math.max(0, Math.round(ms / 1_000))
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return minutes > 0 ? `${String(minutes)}m ${pad(seconds)}s` : `${String(seconds)}s`
}

/**
 * Token 数写成人话；大数用 K/M。
 * @param value - Token 数。
 * @returns `980`、`12.3K`、`1.05M`。
 */
export function formatRunTokens(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`
  return String(Math.max(0, Math.round(value)))
}

function totalTokens(usage: TaskRunUsage): number {
  return usage.inputTokens + usage.cacheReadTokens + usage.outputTokens
}

function costText(cost: number | undefined): string {
  return cost === undefined ? '—' : `¥${cost.toFixed(2)}`
}

/** 汇总一组记录里已知的成本；全部未知才返回 undefined，避免一条旧记录把汇总拖成 —。 */
function sumKnownCost(runs: readonly TaskRunRecord[]): number | undefined {
  let total = 0
  let known = false
  for (const run of runs) {
    const cost = aggregateRunUsage(run).costCny
    if (cost === undefined) continue
    total += cost
    known = true
  }
  return known ? Math.round(total * 100) / 100 : undefined
}

function workerLabel(run: TaskRunRecord, talentNames: Readonly<Record<string, string>>): string {
  if (run.worker !== undefined && run.worker !== '') return run.worker
  const info = presetWorkerInfo(run.agentPreset, talentNames)
  if (info.person !== undefined && info.role !== undefined) return `${info.person} · ${info.role}`
  return info.person ?? info.role ?? ''
}

function afterSort(key: TaskRunSortKey, current: TaskRunSortKey, direction: TaskRunSortDirection): TaskRunSortDirection {
  if (key !== current) return 'desc'
  return direction === 'desc' ? 'asc' : 'desc'
}

/**
 * 台账页。
 * @param props - 账本记录、项目、人员名与页面跳转回调。
 * @returns 执行历史页。
 */
export function TaskHistoryPage(props: TaskHistoryPageProps): JSX.Element {
  const { t, runs, talentNames } = props
  /** 状态文案：已忽略的异常、半路停住的轮次各有明确说法，只有一步未跑时才叫「等待中」。 */
  const statusLabelOf = (run: TaskRunRecord): string => {
    if (run.dismissed === true) return t('taskHistory.status.dismissed')
    return isPausedTaskRun(run) ? t('taskHistory.status.paused') : t(STATUS_KEYS[taskRunStatus(run)])
  }
  /** 状态配色：已忽略的异常按中性灰展示，不再用红色的「需处理」口吻。 */
  const statusToneOf = (run: TaskRunRecord): TaskRunStatus => (
    run.dismissed === true ? 'pending' : taskRunStatus(run)
  )
  const [query, setQuery] = useState('')
  const [groupMode, setGroupMode] = useState<TaskRunGroupMode>('task')
  const [statusFilter, setStatusFilter] = useState<TaskRunStatusFilter>('all')
  const [sortKey, setSortKey] = useState<TaskRunSortKey>('startedAt')
  const [sortDirection, setSortDirection] = useState<TaskRunSortDirection>('desc')
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  const [selectedId, setSelectedId] = useState<string | null>(props.selectedRunId ?? null)
  const [previewPath, setPreviewPath] = useState<string | null>(null)
  /** 哪一条执行记录的产出文件处于展开态；换选另一条记录时收起。 */
  const [artifactsOpenId, setArtifactsOpenId] = useState<string | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // 运行中的记录与步骤按秒刷新，KPI、行内耗时与详情总耗时同步跳动；没有运行任务时不挂定时器。
  const [now, setNow] = useState(() => Date.now())
  const live = useMemo(
    () => runs.some(run => taskRunStatus(run) === 'running'
      || run.steps.some(step => step.status === 'running')),
    [runs],
  )
  useEffect(() => {
    if (!live) return undefined
    setNow(Date.now())
    const timer = window.setInterval(() => { setNow(Date.now()) }, 1_000)
    return () => { window.clearInterval(timer) }
  }, [live])

  const notify = useCallback((message: string) => {
    setToast(message)
    if (toastTimer.current !== null) clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => {
      toastTimer.current = null
      setToast(null)
    }, 2_000)
  }, [])

  useEffect(() => () => {
    if (toastTimer.current !== null) clearTimeout(toastTimer.current)
  }, [])

  useEffect(() => {
    if (props.selectedRunId !== undefined && props.selectedRunId !== null) {
      setSelectedId(props.selectedRunId)
      // 外部带入另一条记录时同样收起产出文件，展开状态不跨记录继承。
      setArtifactsOpenId(null)
    }
  }, [props.selectedRunId])

  const filtered = useMemo(
    () => filterTaskRuns(runs, query, statusFilter),
    [runs, query, statusFilter],
  )
  const sorted = useMemo(
    () => sortTaskRuns(filtered, sortKey, sortDirection),
    [filtered, sortDirection, sortKey],
  )
  const groups = useMemo(() => groupTaskRuns(sorted, groupMode), [groupMode, sorted])
  const selected = sorted.find(run => run.runId === selectedId)
    ?? sorted[0]
    ?? runs.find(run => run.runId === selectedId)
    ?? null

  const kpis = useMemo(() => {
    const statuses = runs.map(run => taskRunStatus(run))
    // 已忽略的异常不再计入「需处理」红灯；执行记录与 Token/耗时照常统计。
    const openFailures = runs.filter((run, index) => statuses[index] === 'failed' && run.dismissed !== true).length
    let durationMs = 0
    let inputTokens = 0
    let cacheReadTokens = 0
    let outputTokens = 0
    let cost = 0
    let hasCost = false
    for (const run of runs) {
      durationMs += runDuration(run, now)
      const usage = aggregateRunUsage(run)
      inputTokens += usage.inputTokens
      cacheReadTokens += usage.cacheReadTokens
      outputTokens += usage.outputTokens
      if (usage.costCny !== undefined) {
        cost += usage.costCny
        hasCost = true
      }
    }
    return {
      total: runs.length,
      done: statuses.filter(status => status === 'done').length,
      failed: openFailures,
      durationMs,
      tokens: inputTokens + cacheReadTokens + outputTokens,
      cost: hasCost ? Math.round(cost * 100) / 100 : undefined,
    }
  }, [runs, now])

  const select = (runId: string): void => {
    setSelectedId(runId)
    // 换记录时收起上一条的产出文件，展开状态不跨记录继承。
    setArtifactsOpenId(null)
    props.onSelectRun?.(runId)
  }

  const toggleGroup = (key: string): void => {
    setCollapsed((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const changeSort = (key: TaskRunSortKey): void => {
    setSortDirection(afterSort(key, sortKey, sortDirection))
    setSortKey(key)
  }

  const exportCsv = (): void => {
    const columns: readonly TaskRunCsvColumn[] = [
      { header: t('taskHistory.csv.id'), value: run => run.displayId },
      { header: t('taskHistory.csv.kind'), value: run => t(KIND_KEYS[run.kind]) },
      { header: t('taskHistory.csv.task'), value: run => taskTitleOf(run, t) },
      { header: t('taskHistory.csv.worker'), value: run => workerLabel(run, talentNames) },
      { header: t('taskHistory.csv.model'), value: run => run.model ?? '' },
      { header: t('taskHistory.csv.startedAt'), value: run => formatRunStamp(run.startedAt) },
      { header: t('taskHistory.csv.endedAt'), value: run => (run.endedAt === undefined ? '' : formatRunStamp(run.endedAt)) },
      { header: t('taskHistory.csv.duration'), value: run => formatRunDuration(runDuration(run)) },
      { header: t('taskHistory.csv.tokens'), value: run => totalTokens(aggregateRunUsage(run)) },
      { header: t('taskHistory.csv.cost'), value: run => costText(aggregateRunUsage(run).costCny) },
      { header: t('taskHistory.csv.status'), value: run => statusLabelOf(run) },
      { header: t('taskHistory.csv.diagnostic'), value: run => run.diagnostic ?? '' },
    ]
    const csv = taskRunCsvRows(sorted, columns)
    const blob = new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = t('taskHistory.exportFile')
    anchor.click()
    URL.revokeObjectURL(url)
    notify(t('taskHistory.exportDone', { count: sorted.length }))
  }

  const resumeRun = async (run: TaskRunRecord): Promise<void> => {
    const step = primarySessionOf(run)
    if (step?.sessionId === undefined) return
    if (props.onContinue !== undefined) {
      const result = await props.onContinue(step.sessionId, RESUME_RUN_PROMPT)
      notify(result.ok ? t('taskHistory.action.continueSent') : result.message)
      return
    }
    if (!('lcoder' in window)) {
      notify(t('taskHistory.action.sessionUnavailable'))
      return
    }
    try {
      const answer = await window.lcoder.call('session', 'prompt', {
        request: {
          requestId: newPromptRequestId(),
          sessionId: step.sessionId,
          mode: 'queue',
          content: [{ type: 'text', text: RESUME_RUN_PROMPT }],
        },
      })
      if (!answer.ok) {
        notify(`${answer.error.code}: ${answer.error.message}`)
        return
      }
      notify(t('taskHistory.action.continueSent'))
    } catch (cause: unknown) {
      notify(cause instanceof Error ? cause.message : String(cause))
    }
  }

  /** 半路暂停的续跑：宿主给了统一入口就先核对磁盘产物，缺省时退回本页的原会话续跑。 */
  const resumeRemaining = async (run: TaskRunRecord): Promise<void> => {
    if (props.onResume === undefined) {
      await resumeRun(run)
      return
    }
    const result = await props.onResume(run)
    notify(result.message)
  }

  /** 忽略一条不再需要处理的异常：写回账本后由订阅触发重渲染，红灯随之消失。 */
  const dismiss = (run: TaskRunRecord): void => {
    const path = props.project?.path ?? null
    if (path === null) {
      notify(t('taskHistory.action.sessionUnavailable'))
      return
    }
    const next = dismissTaskRun(path, run.runId)
    if (next === null) {
      notify(t('taskHistory.action.sessionUnavailable'))
      return
    }
    notify(t('taskHistory.dismissDone', { id: run.displayId }))
  }

  const reassemble = async (run: TaskRunRecord): Promise<void> => {
    if (props.onReassemble === undefined) {
      await resumeRun(run)
      return
    }
    const result = await props.onReassemble(run)
    notify(result.message)
    if (result.ok) props.onOpenPrototype?.(run.requirementId ?? null)
  }

  const retryRun = (run: TaskRunRecord): void => {
    if (run.requirementId !== undefined && props.onOpenRequirement !== undefined) {
      props.onOpenRequirement(run.requirementId)
      return
    }
    if (run.taskKey.startsWith('T-') && props.onOpenTask !== undefined) {
      props.onOpenTask(run.taskKey)
      return
    }
    props.onOpenPrototype?.(run.requirementId ?? null)
  }

  const copyId = (run: TaskRunRecord): void => {
    if (!('clipboard' in navigator)) {
      notify(t('taskHistory.copyFailed'))
      return
    }
    void navigator.clipboard.writeText(run.displayId).then(
      () => { notify(t('taskHistory.copyDone', { id: run.displayId })) },
      () => { notify(t('taskHistory.copyFailed')) },
    )
  }

  const onHistorySort = (key: TaskRunSortKey): boolean => sortKey === key
  const arrowOf = (key: TaskRunSortKey): string => {
    if (sortKey !== key) return ''
    return sortDirection === 'desc' ? '↓' : '↑'
  }
  const statusIconOf = (value: TaskRunStatus): JSX.Element => {
    if (value === 'running') return <span className="th-dot th-dot-running" aria-hidden="true" />
    if (value === 'failed') return <span className="th-dot th-dot-failed" aria-hidden="true" />
    return <span className={value === 'done' ? 'th-dot th-dot-done' : 'th-dot'} aria-hidden="true" />
  }

  const renderRow = (run: TaskRunRecord): JSX.Element => {
    const value = taskRunStatus(run)
    const usage = aggregateRunUsage(run)
    return (
      <button
        key={run.runId}
        type="button"
        className={run.runId === selected?.runId ? 'th-row selected' : 'th-row'}
        data-testid="task-history-row"
        data-run-id={run.runId}
        data-status={value}
        aria-pressed={run.runId === selected?.runId}
        onClick={() => { select(run.runId) }}
      >
        <span className="th-run-id">{run.displayId}</span>
        <span className="th-row-main">
          <span className="th-row-title">{run.title}</span>
          <span className="th-row-sub">
            {workerLabel(run, talentNames) || '—'}
            {run.model === undefined ? '' : ` · ${run.model}`}
            {groupMode === 'task' ? '' : ` · ${run.taskKey}`}
          </span>
        </span>
        <span className="th-num">{formatRunStamp(run.startedAt).slice(5, 16)}</span>
        <span className="th-num">{formatRunDuration(runDuration(run, now))}</span>
        <span className="th-cost-cell">
          <span className="th-cost-cny">{costText(usage.costCny)}</span>
          <span className="th-cost-tok">{formatRunTokens(totalTokens(usage))}</span>
        </span>
        <span className={`th-status-text th-status-${statusToneOf(run)}`}>
          {statusIconOf(statusToneOf(run))}
          {statusLabelOf(run)}
        </span>
      </button>
    )
  }

  const renderGroups = (): JSX.Element => {
    if (sorted.length === 0) {
      return (
        <p className="th-empty" data-testid="task-history-empty">
          {runs.length === 0 ? t('taskHistory.empty') : t('taskHistory.noMatch')}
        </p>
      )
    }
    if (groupMode === 'flat') {
      return <>{sorted.map(renderRow)}</>
    }
    return (
      <>
        {groups.map((group) => {
          const closed = collapsed.has(group.key)
          return (
            <div key={group.key} className="th-group">
              <button
                type="button"
                className="th-group-bar"
                data-testid="task-history-group"
                data-group-key={group.key}
                aria-expanded={!closed}
                onClick={() => { toggleGroup(group.key) }}
              >
                <span className="th-group-left">
                  <ChevronRight size={12} className={closed ? 'th-chev' : 'th-chev open'} aria-hidden="true" />
                  <span className="th-group-name">
                    {groupMode === 'kind' ? t(KIND_KEYS[group.key as TaskRunRecord['kind']]) : group.label}
                  </span>
                </span>
                <span className="th-group-right">
                  <span>{t('taskHistory.groupCount', { count: group.runs.length })}</span>
                  <span>{formatRunDuration(group.runs.reduce((total, run) => total + runDuration(run, now), 0))}</span>
                  <span>{costText(sumKnownCost(group.runs))}</span>
                </span>
              </button>
              {closed ? null : group.runs.map(renderRow)}
            </div>
          )
        })}
      </>
    )
  }

  const renderDetail = (run: TaskRunRecord): JSX.Element => {
    const value = taskRunStatus(run)
    const summary = summarizeTaskRun(run)
    const paused = isPausedTaskRun(run)
    const dismissed = run.dismissed === true
    // 需处理 = 失败或半路暂停，且用户还没忽略它；统一给三件傻瓜式动作。
    const attention = !dismissed && (value === 'failed' || paused)
    const artifactsOpen = artifactsOpenId === run.runId
    const usage = aggregateRunUsage(run)
    const step = primarySessionOf(run)
    const failures: JSX.Element[] = []
    if (attention) {
      if (paused || run.kind === 'prototype') {
        // 原型与半路暂停都走断点续跑：先核对磁盘产物，再从失败或缺失的那一步继续。
        failures.push(
          <button key="resume" type="button" className="th-btn-primary" onClick={() => { void resumeRemaining(run) }}>
            {t(paused ? 'taskHistory.action.resumeRemaining' : 'taskHistory.action.resumeFailedStep')}
          </button>,
        )
      } else if (step?.sessionId !== undefined) {
        failures.push(
          <button key="continue" type="button" className="th-btn-primary" onClick={() => { void resumeRun(run) }}>
            {t('taskHistory.action.continue')}
          </button>,
        )
      } else {
        failures.push(
          <button key="retry" type="button" className="th-btn-primary" onClick={() => { retryRun(run) }}>
            {t('taskHistory.action.retry')}
          </button>,
        )
      }
      if (run.kind === 'prototype') {
        failures.push(
          <button key="assemble-first" type="button" className="th-btn-secondary" onClick={() => { void reassemble(run) }}>
            {t('taskHistory.action.assembleFirst')}
          </button>,
        )
      }
      failures.push(
        <button key="dismiss" type="button" className="th-btn-secondary" onClick={() => { dismiss(run) }}>
          {t('taskHistory.action.dismiss')}
        </button>,
      )
    }
    if (step?.sessionId !== undefined) {
      failures.push(
        <button key="session" type="button" className="th-btn-secondary" onClick={() => { props.onOpenSession(step.sessionId ?? '') }}>
          {t('taskHistory.action.openSession')}
        </button>,
      )
    } else if (attention && value === 'failed') {
      failures.push(
        <button key="retry-2" type="button" className="th-btn-secondary" onClick={() => { retryRun(run) }}>
          {t('taskHistory.action.retry')}
        </button>,
      )
    }
    return (
      <>
        <div className="th-d-id-row">
          <button
            type="button"
            className="th-d-id-chip"
            title={t('taskHistory.copyHint')}
            aria-label={t('taskHistory.copyHint')}
            onClick={() => { copyId(run) }}
          >
            {run.displayId}
            <Copy size={12} aria-hidden="true" />
          </button>
          <span className={`th-status-text th-status-${statusToneOf(run)}`}>
            {statusIconOf(statusToneOf(run))}
            {statusLabelOf(run)}
          </span>
        </div>
        <h2 className="th-d-title">{run.title}</h2>
        <p className="th-d-subtitle">
          {taskTitleOf(run, t)} · {workerLabel(run, talentNames) || t('taskHistory.unknownWorker')}
        </p>

        {failures.length > 0 && <div className="th-d-actions">{failures}</div>}

        {paused && !dismissed && run.diagnostic === undefined && (
          <p className="th-summary-empty" data-testid="task-history-resume-hint">
            {t('taskHistory.hint.paused', {
              done: summary.done,
              total: summary.total,
              remaining: summary.total - summary.done,
            })}
          </p>
        )}

        <div className="th-meta-list">
          <div><span className="th-meta-k">{t('taskHistory.meta.startedAt')}</span><span className="th-meta-v">{formatRunStamp(run.startedAt)}</span></div>
          <div><span className="th-meta-k">{t('taskHistory.meta.endedAt')}</span><span className="th-meta-v">{run.endedAt === undefined ? t('taskHistory.meta.running') : formatRunStamp(run.endedAt)}</span></div>
          <div><span className="th-meta-k">{t('taskHistory.meta.duration')}</span><span className="th-meta-v">{formatRunDuration(runDuration(run, now))}</span></div>
          <div><span className="th-meta-k">{t('taskHistory.meta.cost', { model: run.model ?? t('taskHistory.unknownModel') })}</span><span className="th-meta-v">{costText(usage.costCny)}</span></div>
          <div className="th-meta-wide">
            <span className="th-meta-k">{t('taskHistory.meta.tokens')}</span>
            <span className="th-meta-v">
              {usage.outputTokens === 0 && usage.cacheReadTokens === 0 && usage.inputTokens > 0
                ? t('taskHistory.meta.tokenTotal', { total: formatRunTokens(usage.inputTokens) })
                : t('taskHistory.meta.tokenDetail', {
                  input: formatRunTokens(usage.inputTokens),
                  cached: formatRunTokens(usage.cacheReadTokens),
                  output: formatRunTokens(usage.outputTokens),
                })}
            </span>
          </div>
        </div>

        {run.params !== undefined && run.params.length > 0 && (
          <>
            <div className="th-sec-head"><span>{t('taskHistory.section.params')}</span></div>
            <div className="th-params" data-testid="task-history-params">
              {run.params.map(param => (
                <div key={`${param.label}\u0000${param.value}`} className="th-param">
                  <span className="th-param-k">{param.label}</span>
                  <span className="th-param-v">{param.value}</span>
                </div>
              ))}
            </div>
          </>
        )}

        {run.diagnostic !== undefined && (
          <>
            <div className="th-sec-head"><span>{t('taskHistory.section.diagnostic')}</span></div>
            <div className="th-diag-note" data-testid="task-history-diagnostic">
              <strong>{t('taskHistory.diagnosticLead')}</strong>{run.diagnostic}
            </div>
          </>
        )}

        <div className="th-sec-head"><span>{t('taskHistory.section.summary')}</span></div>
        <div className="th-summary-text">
          {run.summary === undefined
            ? <p className="th-summary-empty">{t('taskHistory.summaryEmpty')}</p>
            : run.summary.split(/\n+/u).filter(line => line.trim() !== '').map((line, index) => (
              <p key={`${String(index)}-${line.slice(0, 8)}`}>{line}</p>
            ))}
        </div>

        {run.artifacts !== undefined && run.artifacts.length > 0 && (
          <>
            <div className="th-sec-head">
              <span>{t('taskHistory.section.artifacts', { count: run.artifacts.length })}</span>
              <button
                type="button"
                className="th-sec-toggle"
                data-testid="task-history-artifacts-toggle"
                aria-expanded={artifactsOpen}
                aria-label={artifactsOpen ? t('taskHistory.artifacts.collapse') : t('taskHistory.artifacts.expand')}
                title={artifactsOpen ? t('taskHistory.artifacts.collapse') : t('taskHistory.artifacts.expand')}
                onClick={() => { setArtifactsOpenId(artifactsOpen ? null : run.runId) }}
              >
                <ChevronDown
                  size={14}
                  className={artifactsOpen ? 'th-sec-toggle-icon open' : 'th-sec-toggle-icon'}
                  aria-hidden="true"
                />
              </button>
            </div>
            {artifactsOpen && (
              <div className="th-file-list" data-testid="task-history-artifacts">
                {run.artifacts.map(artifact => (
                  <button
                    key={artifact.path}
                    type="button"
                    className="th-file-row"
                    data-testid="task-history-artifact"
                    title={artifact.path}
                    onClick={() => { setPreviewPath(artifact.path) }}
                  >
                    <span className="th-file-path">{artifact.path}</span>
                    <span className="th-file-size">
                      {artifact.sizeBytes === undefined ? '' : formatBytes(artifact.sizeBytes)}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </>
        )}

        <div className="th-sec-head">
          <span>{t('taskHistory.section.steps', { count: run.steps.length })}</span>
        </div>
        <div className="th-timeline">
          {run.steps.length === 0
            ? <p className="th-summary-empty">{t('taskHistory.stepsEmpty')}</p>
            : run.steps.map(item => <StepRow key={item.stepId} step={item} now={now} />)}
        </div>
      </>
    )
  }

  const empty = props.project === null

  return (
    <section className="page task-history-page" data-testid="page-task-history">
      <header className="th-header-wrap">
        <div className="th-header-top">
          <h2 className="th-page-title">{t('taskHistory.title')}</h2>
          <div className="th-header-actions">
            <button
              type="button"
              className="th-btn-ghost"
              data-testid="task-history-export"
              disabled={empty || sorted.length === 0}
              onClick={exportCsv}
            >
              <Download size={13} aria-hidden="true" />
              {t('taskHistory.export')}
            </button>
          </div>
        </div>
        <div className="th-kpi-row" data-testid="task-history-kpi">
          <div className="th-kpi">
            <span className="th-kpi-label">{t('taskHistory.kpi.total')}</span>
            <span className="th-kpi-val">
              {kpis.total}
              <span className="th-kpi-note">
                {t('taskHistory.kpi.breakdown', { done: kpis.done, failed: kpis.failed })}
              </span>
            </span>
          </div>
          <div className="th-kpi">
            <span className="th-kpi-label">{t('taskHistory.kpi.duration')}</span>
            <span className="th-kpi-val">{formatRunDuration(kpis.durationMs)}</span>
          </div>
          <div className="th-kpi">
            <span className="th-kpi-label">{t('taskHistory.kpi.tokens')}</span>
            <span className="th-kpi-val">{formatRunTokens(kpis.tokens)}</span>
          </div>
          <div className="th-kpi">
            <span className="th-kpi-label">{t('taskHistory.kpi.cost')}</span>
            <span className="th-kpi-val">{costText(kpis.cost)}</span>
          </div>
        </div>
      </header>

      {empty ? (
        <div className="th-empty-state" data-testid="task-history-project-empty">
          <History size={28} aria-hidden="true" />
          <p>{t('taskHistory.noProject')}</p>
        </div>
      ) : (
        <div className="th-body-split">
          <section className="th-list-pane">
            <div className="th-toolbar">
              <div className="th-toolbar-left">
                <div className="th-search-box">
                  <Search size={13} className="th-search-ico" aria-hidden="true" />
                  <input
                    className="th-search-input"
                    data-testid="task-history-search"
                    type="text"
                    value={query}
                    placeholder={t('taskHistory.searchPlaceholder')}
                    aria-label={t('taskHistory.searchPlaceholder')}
                    onChange={(event) => { setQuery(event.target.value) }}
                  />
                </div>
                <div className="th-seg-tabs" role="tablist" aria-label={t('taskHistory.groupLabel')}>
                  {GROUP_MODES.map(item => (
                    <button
                      key={item.id}
                      type="button"
                      role="tab"
                      aria-selected={groupMode === item.id}
                      className={groupMode === item.id ? 'th-seg-tab active' : 'th-seg-tab'}
                      data-testid={`task-history-group-${item.id}`}
                      onClick={() => { setGroupMode(item.id) }}
                    >
                      {t(item.key)}
                    </button>
                  ))}
                </div>
              </div>
              <div className="th-status-pills" role="tablist" aria-label={t('taskHistory.filterLabel')}>
                {STATUS_FILTERS.map(item => (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={statusFilter === item.id}
                    className={statusFilter === item.id ? 'th-status-pill active' : 'th-status-pill'}
                    data-testid={`task-history-filter-${item.id}`}
                    onClick={() => { setStatusFilter(item.id) }}
                  >
                    {t(item.key)}
                  </button>
                ))}
              </div>
            </div>

            <div className="th-list-scroll">
              <div className="th-col-header">
                <SortHeader label={t('taskHistory.column.id')} sort="id" active={onHistorySort('id')} arrow={arrowOf('id')} onClick={() => { changeSort('id') }} />
                <span className="th-col-label">{t('taskHistory.column.taskWorker')}</span>
                <SortHeader label={t('taskHistory.column.startedAt')} sort="startedAt" active={onHistorySort('startedAt')} arrow={arrowOf('startedAt')} onClick={() => { changeSort('startedAt') }} />
                <SortHeader label={t('taskHistory.column.duration')} sort="durationMs" active={onHistorySort('durationMs')} arrow={arrowOf('durationMs')} onClick={() => { changeSort('durationMs') }} />
                <SortHeader label={t('taskHistory.column.costTokens')} sort="costCny" alignEnd active={onHistorySort('costCny')} arrow={arrowOf('costCny')} onClick={() => { changeSort('costCny') }} />
                <span className="th-col-label th-col-end">{t('taskHistory.column.result')}</span>
              </div>
              <div className="th-list-body" data-testid="task-history-list">{renderGroups()}</div>
            </div>
          </section>

          <aside className="th-detail-pane" data-testid="task-history-detail">
            <div className="th-detail-scroll">
              {selected === null
                ? (
                  <div className="th-detail-empty">
                    <TriangleAlert size={22} aria-hidden="true" />
                    <p>{t('taskHistory.detailEmpty')}</p>
                  </div>
                )
                : renderDetail(selected)}
            </div>
          </aside>
        </div>
      )}

      {previewPath !== null && props.project !== null && (
        <FilePreviewDialog
          t={t}
          sessionId={props.project.scopeSessionId}
          path={previewPath}
          onClose={() => { setPreviewPath(null) }}
        />
      )}

      {toast !== null && (
        <div className="th-toast" role="status" data-testid="task-history-toast">{toast}</div>
      )}
    </section>
  )
}

function taskTitleOf(run: TaskRunRecord, t: Translate): string {
  if (run.taskLabel !== undefined && run.taskLabel !== '') return run.taskLabel
  if (run.taskKey === 'general') return t('taskHistory.generalTask')
  return run.taskKey
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${String(bytes)} B`
}

function StepRow(props: {
  readonly step: TaskRunStep
  readonly now: number
}): JSX.Element {
  const { step, now } = props
  const value = step.status
  const dot = value === 'running' ? 'th-dot th-dot-running'
    : value === 'failed' ? 'th-dot th-dot-failed'
      : value === 'done' ? 'th-dot th-dot-done' : 'th-dot'
  // 运行中的步骤按当前时刻实时走表；已结束的步骤只认落盘的耗时。
  const durationMs = step.durationMs
    ?? (value === 'running' && step.startedAt !== undefined ? Math.max(0, now - step.startedAt) : undefined)
  const cost = step.usage?.costCny
  return (
    <div
      className="th-tl-row"
      data-testid="task-history-step"
      data-status={value}
      title={step.description ?? step.label}
    >
      <span className={dot} aria-hidden="true" />
      <span className="th-tl-name">{step.label}</span>
      <span className="th-tl-meta">
        <span>{clockOf(step.startedAt)}</span>
        <span>{formatRunDuration(durationMs)}</span>
        {cost === undefined ? null : <span>{costText(cost)}</span>}
      </span>
    </div>
  )
}

function SortHeader(props: {
  readonly label: string
  readonly sort: TaskRunSortKey
  readonly active: boolean
  readonly arrow: string
  readonly alignEnd?: boolean
  readonly onClick: () => void
}): JSX.Element {
  const Icon = props.arrow === '↑' ? ArrowUp : props.arrow === '↓' ? ArrowDown : null
  return (
    <button
      type="button"
      className={[
        'th-sort-btn',
        props.active ? 'active' : '',
        props.alignEnd === true ? 'th-col-end' : '',
      ].filter(part => part !== '').join(' ')}
      data-testid={`task-history-sort-${props.sort}`}
      data-sort={props.sort}
      aria-pressed={props.active}
      onClick={props.onClick}
    >
      {props.label}
      {Icon === null ? null : <Icon size={11} aria-hidden="true" />}
    </button>
  )
}
