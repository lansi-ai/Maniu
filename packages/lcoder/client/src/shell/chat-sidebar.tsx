/** 对话页的会话侧栏：顶行返回/新建/收起，过滤区与按岗位、人员、任务分组的会话与编排树。 */

import { useMemo, useState } from 'react'
import type { JSX, PointerEvent as ReactPointerEvent } from 'react'
import { ArrowLeft, PanelLeftClose, Plus, Search } from 'lucide-react'

import type { Translate } from '../locale.ts'
import type { SessionSummary } from '../store.ts'
import type { TaskRow } from '../spec/rows.ts'
import {
  formatRelativeSessionTime, groupSessionsWithRuns, groupTemplateSessions, presetWorkerInfo, sessionIntentSummary,
  sessionWorkerInfo, type SessionGroupMode, type SessionGroupRunBucket,
} from './session-groups.ts'
import { summarizeTaskRun, type TaskRunRecord, type TaskRunStep } from './task-runs.ts'
import { sessionLabel } from './chat-view.tsx'

/** 会话侧栏属性。 */
export interface ChatSidebarProps {
  readonly t: Translate
  readonly sessions: readonly SessionSummary[]
  readonly titles: Readonly<Record<string, string>>
  readonly active: string | null
  readonly talentNames: Readonly<Record<string, string>>
  readonly tasks?: readonly TaskRow[] | undefined
  /** 当前项目的多窗口任务编排，按发起时间倒序；缺省时只列单条会话。 */
  readonly runs?: readonly TaskRunRecord[] | undefined
  /** 正在查看编排总览的轮次；null 表示在看具体会话。 */
  readonly activeRunId?: string | null | undefined
  /** 当前侧栏宽度（像素）；由页面持有并持久化。 */
  readonly width?: number | undefined
  /** 拖拽右边缘时回报新宽度。 */
  readonly onResize?: ((width: number) => void) | undefined
  readonly onSelect: (sessionId: string) => void
  /** 点击编排父节点：在右侧打开编排总览。 */
  readonly onSelectRun?: ((runId: string) => void) | undefined
  readonly onCreate: () => void
  readonly onBack: () => void
  readonly onCollapse: () => void
}

/** 侧栏可拖拽的宽度范围。 */
export const SIDEBAR_MIN_WIDTH = 200
export const SIDEBAR_MAX_WIDTH = 420

const MODES: readonly (readonly [SessionGroupMode, 'chat.groupByRole' | 'chat.groupByPerson' | 'chat.groupByTask'])[] = [
  ['role', 'chat.groupByRole'],
  ['person', 'chat.groupByPerson'],
  ['task', 'chat.groupByTask'],
]

/**
 * 分组标题：岗位分组在同一组只有一个人时补上人名，人员分组已带岗位。
 * @param bucket - 会话与编排分组。
 * @param mode - 当前分组维度。
 * @param talentNames - 人才预设显示名。
 * @returns 分组标题。
 */
function groupTitle(
  bucket: SessionGroupRunBucket,
  mode: SessionGroupMode,
  talentNames: Readonly<Record<string, string>>,
): string {
  if (mode !== 'role') return bucket.label
  const persons = new Set([
    ...bucket.sessions.map(session => sessionWorkerInfo(session, talentNames).person),
    ...bucket.runs.map(run => presetWorkerInfo(run.agentPreset, talentNames).person),
  ].filter((person): person is string => person !== undefined && person !== ''))
  const person = persons.size === 1 ? [...persons][0] : undefined
  return person === undefined ? bucket.label : `${bucket.label} · ${person}`
}

/** 一步是否已经有可跳转的窗口。 */
function stepClickable(step: TaskRunStep): boolean {
  return step.sessionId !== undefined && step.status !== 'pending'
}

/**
 * 编排树的一轮：父节点折叠箭头只控制展开，点击父节点打开编排总览。
 * @param props - 本轮记录、展开态与选择回调。
 * @returns 编排父节点与按阶段分组的子步骤。
 */
function RunTree(props: {
  readonly t: Translate
  readonly run: TaskRunRecord
  readonly open: boolean
  readonly nowMs: number
  readonly activeRunId: string | null
  readonly activeSession: string | null
  readonly onToggle: () => void
  readonly onSelectRun: (runId: string) => void
  readonly onSelect: (sessionId: string) => void
}): JSX.Element {
  const { t, run, open } = props
  const summary = summarizeTaskRun(run)
  return (
    <li className="chat-run-tree" data-testid="run-tree" data-run-id={run.runId}>
      <div
        className={props.activeRunId === run.runId ? 'chat-run-parent active' : 'chat-run-parent'}
        data-testid="run-parent"
        data-run-id={run.runId}
        role="button"
        tabIndex={0}
        aria-label={run.title}
        title={run.title}
        onClick={() => { props.onSelectRun(run.runId) }}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return
          event.preventDefault()
          props.onSelectRun(run.runId)
        }}
      >
        <button
          type="button"
          className="chat-run-toggle"
          data-testid="run-toggle"
          aria-expanded={open}
          aria-label={t(open ? 'chat.runCollapse' : 'chat.runExpand')}
          onClick={(event) => {
            event.stopPropagation()
            props.onToggle()
          }}
        >
          <svg className="chat-run-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true">
            <path d="m9 18 6-6-6-6" />
          </svg>
        </button>
        <span className={`chat-run-dot ${summary.status}`} aria-hidden="true" />
        <span className="chat-run-title">{run.title}</span>
        <span className="chat-run-progress">{`${summary.done}/${summary.total}`}</span>
        <span className="chat-run-time">{formatRelativeSessionTime(run.startedAt, props.nowMs, t)}</span>
      </div>
      <div className="chat-run-children" data-testid="run-children" hidden={!open}>
        {run.steps.map((step, index) => {
          const stageStart = step.stageLabel !== run.steps[index - 1]?.stageLabel
          const clickable = stepClickable(step)
          return (
            <div className="chat-run-step-slot" key={step.stepId}>
              {stageStart ? <div className="chat-run-sub-group">{step.stageLabel}</div> : null}
              <button
                type="button"
                className={[
                  'chat-run-step',
                  step.sessionId !== undefined && step.sessionId === props.activeSession ? 'active' : '',
                  clickable ? '' : 'disabled',
                ].filter(part => part !== '').join(' ')}
                data-testid="run-step"
                data-step-id={step.stepId}
                data-status={step.status}
                disabled={!clickable}
                title={step.label}
                onClick={() => {
                  if (step.sessionId !== undefined) props.onSelect(step.sessionId)
                }}
              >
                <span className={`chat-run-dot ${step.status}`} aria-hidden="true" />
                <span className="chat-run-step-label">{step.label}</span>
                {step.role === 'orchestrator' ? (
                  <span className="chat-run-role" data-testid="run-step-orchestrator">{t('chat.runMainTag')}</span>
                ) : null}
              </button>
            </div>
          )
        })}
      </div>
    </li>
  )
}

/**
 * 对话页的会话侧栏；与主导航共用左侧唯一一栏，原地切换。
 * @param props - 会话、编排、标题、当前选中、分组维度与动作回调。
 * @returns 会话侧栏。
 */
export function ChatSidebar({
  t, sessions, titles, active, talentNames, tasks = [], runs = [], activeRunId = null,
  width, onResize, onSelect, onSelectRun, onCreate, onBack, onCollapse,
}: ChatSidebarProps): JSX.Element {
  const [groupMode, setGroupMode] = useState<SessionGroupMode>('role')
  const [search, setSearch] = useState('')
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  const [runToggles, setRunToggles] = useState<Readonly<Record<string, boolean>>>({})
  const [templateToggles, setTemplateToggles] = useState<Readonly<Record<string, boolean>>>({})
  const nowMs = Date.now()
  const grouped = useMemo(() => groupSessionsWithRuns(
    sessions,
    runs,
    groupMode,
    titles,
    talentNames,
    tasks,
    search,
    {
      role: t('chat.groupFallbackRole'),
      person: t('chat.groupFallbackPerson'),
      task: t('chat.groupFallbackTask'),
    },
  ), [groupMode, runs, search, sessions, talentNames, tasks, t, titles])
  const newestRunId = runs[0]?.runId ?? null

  const startResize = (event: ReactPointerEvent<HTMLElement>): void => {
    if (onResize === undefined) return
    event.preventDefault()
    const startX = event.clientX
    const startWidth = width ?? SIDEBAR_MIN_WIDTH
    const target = event.currentTarget
    target.setPointerCapture(event.pointerId)
    const onMove = (move: PointerEvent): void => {
      const next = Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, Math.round(startWidth + move.clientX - startX)))
      onResize(next)
    }
    const onUp = (): void => {
      target.releasePointerCapture(event.pointerId)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  return (
    <div className="chat-sidebar" data-testid="chat-sidebar">
      {onResize === undefined
        ? null
        : (
          <div
            className="chat-sidebar-resize"
            data-testid="chat-sidebar-resize"
            role="separator"
            aria-orientation="vertical"
            aria-label={t('chat.resizeSidebar')}
            onPointerDown={startResize}
          />
        )}
      <div className="chat-sidebar-head window-no-drag">
        <button type="button" className="chat-sidebar-back" data-testid="chat-back" onClick={onBack}>
          <ArrowLeft size={14} aria-hidden="true" />
          <span>{t('chat.back')}</span>
        </button>
        <div className="chat-sidebar-actions">
          <button
            type="button"
            className="chat-sidebar-icon"
            data-testid="new-session"
            title={t('chat.newSession')}
            aria-label={t('chat.newSession')}
            onClick={onCreate}
          >
            <Plus size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="chat-sidebar-icon"
            data-testid="chat-sidebar-collapse"
            title={t('chat.collapseSidebar')}
            aria-label={t('chat.collapseSidebar')}
            onClick={onCollapse}
          >
            <PanelLeftClose size={15} aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="chat-sidebar-filters">
        <label className="chat-sidebar-search">
          <Search size={13} aria-hidden="true" />
          <input
            type="text"
            data-testid="session-search"
            value={search}
            placeholder={t('chat.searchPlaceholder')}
            onChange={(event) => { setSearch(event.target.value) }}
          />
        </label>
        <div className="chat-sidebar-modes" role="tablist" aria-label={t('chat.sessions')}>
          {MODES.map(([mode, labelKey]) => (
            <button
              key={mode}
              type="button"
              role="tab"
              aria-selected={groupMode === mode}
              data-testid={`session-group-mode-${mode}`}
              className={groupMode === mode ? 'chat-sidebar-mode active' : 'chat-sidebar-mode'}
              onClick={() => { setGroupMode(mode) }}
            >
              {t(labelKey)}
            </button>
          ))}
        </div>
      </div>

      <ul className="session-list chat-sidebar-list" data-testid="session-list">
        {grouped.length === 0 ? (
          <li className="session-group-empty">{t('chat.drawerEmpty')}</li>
        ) : grouped.map((bucket) => {
          const open = !collapsed.has(bucket.key)
          return (
            <li className="session-group" key={bucket.key} data-testid="session-group-bucket">
              <button
                type="button"
                className="chat-bucket-head chat-group-toggle"
                data-testid="session-group-toggle"
                aria-expanded={open}
                onClick={() => {
                  setCollapsed((current) => {
                    const next = new Set(current)
                    if (next.has(bucket.key)) next.delete(bucket.key)
                    else next.add(bucket.key)
                    return next
                  })
                }}
              >
                <svg className="chat-group-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} aria-hidden="true">
                  <path d="m9 18 6-6-6-6" />
                </svg>
                <span className="session-group-label">{groupTitle(bucket, groupMode, talentNames)}</span>
                <span className="session-group-count">{bucket.runs.length + bucket.sessions.length}</span>
              </button>
              <ul className="session-group-items" hidden={!open}>
                {bucket.runs.map((run) => {
                  const defaultOpen = search.trim() !== ''
                    || summarizeTaskRun(run).status === 'running'
                    || run.runId === newestRunId
                  const runOpen = search.trim() !== '' || (runToggles[run.runId] ?? defaultOpen)
                  return (
                    <RunTree
                      key={run.runId}
                      t={t}
                      run={run}
                      open={runOpen}
                      nowMs={nowMs}
                      activeRunId={activeRunId}
                      activeSession={activeRunId === null ? active : null}
                      onToggle={() => {
                        setRunToggles(current => ({ ...current, [run.runId]: !runOpen }))
                      }}
                      onSelectRun={(runId) => { onSelectRun?.(runId) }}
                      onSelect={onSelect}
                    />
                  )
                })}
                {groupTemplateSessions(bucket.sessions, titles, t).map((entry) => {
                  if (entry.kind === 'template') {
                    const group = entry.group
                    const hasActive = group.children.some(child => child.sessionId === active)
                    const expanded = search.trim() !== '' || (templateToggles[group.key] ?? hasActive)
                    return (
                      <li key={group.key} data-testid="session-template-group">
                        <button
                          type="button"
                          className="session session-template-head"
                          data-testid="session-template-toggle"
                          data-template={group.groupTitle}
                          aria-expanded={expanded}
                          title={group.groupTitle}
                          onClick={() => {
                            setTemplateToggles(current => ({ ...current, [group.key]: !expanded }))
                          }}
                        >
                          <svg className="chat-group-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} aria-hidden="true">
                            <path d="m9 18 6-6-6-6" />
                          </svg>
                          <span className="label">{group.groupTitle}</span>
                          <span className="session-template-count">{group.count}</span>
                          <span className="session-time">{formatRelativeSessionTime(group.latestTime, nowMs, t)}</span>
                        </button>
                        <ul className="session-template-items" hidden={!expanded}>
                          {group.children.map((child) => {
                            const summary = sessionIntentSummary(child, titles, t)
                            return (
                              <li key={child.sessionId}>
                                <button
                                  type="button"
                                  data-testid="session-item"
                                  data-session-id={child.sessionId}
                                  data-running={child.running ? 'true' : 'false'}
                                  data-template-child="true"
                                  className={child.sessionId === active && activeRunId === null ? 'session session-template-sub active' : 'session session-template-sub'}
                                  title={`${summary} · ${child.sessionId}`}
                                  onClick={() => { onSelect(child.sessionId) }}
                                >
                                  <span className="label">{summary}</span>
                                  <span className="session-time session-time-sub">{formatRelativeSessionTime(child.updatedAt, nowMs, t)}</span>
                                </button>
                              </li>
                            )
                          })}
                        </ul>
                      </li>
                    )
                  }
                  const session = entry.session
                  const label = sessionLabel(session, titles)
                  return (
                    <li key={session.sessionId}>
                      <button
                        type="button"
                        data-testid="session-item"
                        data-session-id={session.sessionId}
                        data-running={session.running ? 'true' : 'false'}
                        className={session.sessionId === active && activeRunId === null ? 'session active' : 'session'}
                        title={`${label} · ${session.sessionId}`}
                        onClick={() => { onSelect(session.sessionId) }}
                      >
                        <span className="dot" aria-hidden="true" />
                        <span className="label">{label}</span>
                        <span className="session-time">{formatRelativeSessionTime(session.updatedAt, nowMs, t)}</span>
                        {session.running && <span className="running">{t('chat.running')}</span>}
                      </button>
                    </li>
                  )
                })}
              </ul>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
