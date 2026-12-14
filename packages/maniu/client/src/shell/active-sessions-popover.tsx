/**
 * Titlebar 活动会话中心：类站内信入口，一处收拢运行中会话、已开的原型工作室与最近执行动态。
 *
 * 点击普通会话切回对话页，点击工作室条目唤起独立窗口，失败动态带未读红点；
 * 底栏可一次清掉已读提醒，或直达完整执行历史。
 */

import { useMemo, useState } from 'react'
import type { JSX } from 'react'
import { Button, Popover } from '@heroui/react'
import { AlertTriangle, Bell, CheckCircle2, Frame, MessageSquare, Sparkles } from 'lucide-react'
import type { PrototypeStudioDockState } from '@maniu/desktop/contract'
import type { Translate } from '../locale.ts'
import type { SessionSummary } from '../store.ts'
import type { ResourceDistillJobView } from '../state/resource-distill-store.ts'
import { summarizeTaskRun, type TaskRunRecord } from './task-runs.ts'
import { TEMPLATE_SCOPE_ID } from '../prototype/remote.ts'

/** 活动会话中心属性。 */
export interface ActiveSessionsPopoverProps {
  readonly t: Translate
  /** 已打开的工作室窗口；null 表示当前没有开。 */
  readonly studio: PrototypeStudioDockState | null
  /** 全部会话（不只当前项目），运行中的会进入「正在进行」。 */
  readonly sessions: readonly SessionSummary[]
  /** 会话标题覆盖表；与对话侧栏共用。 */
  readonly titles?: Readonly<Record<string, string>> | undefined
  /** 本轮项目执行台账；最近完成/失败的一轮进入「最近动态」。 */
  readonly runs: readonly TaskRunRecord[]
  /** 刚结束的会话号（新的在前）；用于补足「最近动态」里的普通会话。 */
  readonly finishedSessionIds?: readonly string[] | undefined
  /** 资源库沉淀任务；有值时接管同会话的普通会话行。 */
  readonly distillJob?: ResourceDistillJobView | undefined
  readonly onSelectSession: (sessionId: string) => void
  readonly onOpenHistory: (runId: string | null) => void
  readonly onRestoreStudio: () => void
  readonly onCloseStudio: () => void
  /** 点沉淀任务行时弹回任务卡。 */
  readonly onOpenDistillTask?: (() => void) | undefined
  /** 点失败行或清除提醒时标记沉淀失败已读。 */
  readonly onMarkDistillRead?: (() => void) | undefined
}

/** 动态行。 */
interface ActivityRow {
  readonly key: string
  readonly kind: 'studio' | 'chat' | 'run' | 'distill'
  readonly title: string
  readonly detail: string
  readonly status: 'running' | 'done' | 'failed'
  readonly unread: boolean
  readonly sessionId?: string | undefined
  readonly runId?: string | undefined
}

/** 「最近动态」最多展示的条数。 */
const RECENT_LIMIT = 5

/**
 * 画活动会话中心。
 * @param props - 词典、会话/台账快照与跳转动词。
 * @returns 标题栏入口按钮与活动会话弹层。
 */
export function ActiveSessionsPopover(props: ActiveSessionsPopoverProps): JSX.Element {
  const { t, studio, sessions, titles, runs, finishedSessionIds, distillJob } = props
  const distillActive = distillJob !== undefined && distillJob.active
  const distillSessionId = distillActive ? distillJob.sessionId : null
  /** 用户已经清掉的失败提醒；新失败键不在集合里，红点会自己回来。 */
  const [readKeys, setReadKeys] = useState<ReadonlySet<string>>(() => new Set())

  const runningRows = useMemo<readonly ActivityRow[]>(() => {
    const rows: ActivityRow[] = []
    if (studio !== null) {
      const id = studio.requirementId ?? ''
      rows.push({
        key: 'studio',
        kind: 'studio',
        title: id === ''
          ? t('titlebar.sessionsStudioPlain')
          : id === TEMPLATE_SCOPE_ID
            ? t('titlebar.sessionsStudioTemplate')
            : t('titlebar.sessionsStudio', { id }),
        detail: t('titlebar.sessionsStudioStatus'),
        status: 'running',
        unread: false,
      })
    }
    if (distillJob !== undefined && distillActive && distillJob.running && distillSessionId !== null) {
      rows.push({
        key: 'distill',
        kind: 'distill',
        title: t('resourceDistill.activityTitle', {
          label: distillJob.sourceLabel,
          done: distillJob.doneCount,
          total: distillJob.total,
        }),
        detail: distillJob.detail,
        status: 'running',
        unread: false,
        sessionId: distillSessionId,
      })
    }
    for (const session of sessions) {
      if (!session.running || (distillSessionId !== null && session.sessionId === distillSessionId)) continue
      rows.push({
        key: `session:${session.sessionId}`,
        kind: 'chat',
        title: titles?.[session.sessionId] ?? session.title ?? t('titlebar.sessionsUntitled'),
        detail: t('titlebar.sessionsRunningStatus'),
        status: 'running',
        unread: false,
        sessionId: session.sessionId,
      })
    }
    return rows
  }, [distillActive, distillJob, distillSessionId, sessions, studio, t, titles])

  const recentRows = useMemo<readonly ActivityRow[]>(() => {
    const terminal = runs
      .flatMap((run): ActivityRow[] => {
        const summary = summarizeTaskRun(run)
        if (summary.status !== 'failed' && summary.status !== 'done') return []
        return [{
          key: `run:${run.runId}`,
          kind: 'run',
          title: run.title,
          detail: summary.status === 'failed'
            ? (run.diagnostic ?? t('titlebar.sessionsFailedStatus'))
            : run.displayId,
          status: summary.status,
          unread: summary.status === 'failed' && !summary.dismissed && !readKeys.has(`run:${run.runId}`),
          runId: run.runId,
        }]
      })
      .sort((left, right) => {
        const leftRun = runs.find(run => `run:${run.runId}` === left.key)
        const rightRun = runs.find(run => `run:${run.runId}` === right.key)
        return (rightRun?.endedAt ?? rightRun?.startedAt ?? 0) - (leftRun?.endedAt ?? leftRun?.startedAt ?? 0)
      })
    const finished = (finishedSessionIds ?? []).flatMap((sessionId): ActivityRow[] => {
      const session = sessions.find(item => item.sessionId === sessionId)
      if (session === undefined || session.running
        || (distillSessionId !== null && sessionId === distillSessionId)) return []
      return [{
        key: `session:${sessionId}`,
        kind: 'chat',
        title: titles?.[sessionId] ?? session.title ?? t('titlebar.sessionsUntitled'),
        detail: t('titlebar.sessionsDoneStatus'),
        status: 'done',
        unread: false,
        sessionId,
      }]
    })
    const distillRows: ActivityRow[] = distillJob !== undefined && distillActive && !distillJob.running
      ? [{
        key: 'distill',
        kind: 'distill',
        title: t('resourceDistill.activityTitle', {
          label: distillJob.sourceLabel,
          done: distillJob.doneCount,
          total: distillJob.total,
        }),
        detail: distillJob.failed
          ? (distillJob.detail === '' ? t('resourceDistill.recentFailed') : distillJob.detail)
          : t('resourceDistill.recentDone'),
        status: distillJob.failed ? 'failed' : 'done',
        unread: distillJob.failed && distillJob.unreadFailure,
        ...(distillSessionId === null ? {} : { sessionId: distillSessionId }),
      }]
      : []
    const seen = new Set<string>()
    return [...distillRows, ...terminal, ...finished]
      .filter((row) => {
        if (seen.has(row.key)) return false
        seen.add(row.key)
        return true
      })
      .slice(0, RECENT_LIMIT)
  }, [distillActive, distillJob, distillSessionId, finishedSessionIds, readKeys, runs, sessions, t, titles])

  const runningCount = runningRows.length
  const unreadCount = recentRows.filter(row => row.status === 'failed' && row.unread).length
  const state = runningCount > 0 ? 'running' : unreadCount > 0 ? 'error' : 'idle'
  const summary = runningCount > 0
    ? t('titlebar.sessionsSummary', { count: runningCount })
    : unreadCount > 0
      ? t('titlebar.sessionsUnreadSummary', { count: unreadCount })
      : t('titlebar.sessionsIdleSummary')

  /**
   * 记住一条失败提醒已读。
   * @param key - 动态行键。
   */
  const markRead = (key: string): void => {
    setReadKeys((current) => {
      if (current.has(key)) return current
      const next = new Set(current)
      next.add(key)
      return next
    })
  }

  const markAllRead = (): void => {
    setReadKeys((current) => {
      const next = new Set(current)
      for (const row of recentRows) if (row.status === 'failed') next.add(row.key)
      return next.size === current.size ? current : next
    })
    if (distillJob !== undefined && distillActive && distillJob.failed && distillJob.unreadFailure) {
      props.onMarkDistillRead?.()
    }
  }

  /**
   * 打开一条动态。
   * @param row - 被点击的动态行。
   */
  const openRow = (row: ActivityRow): void => {
    if (row.status === 'failed') markRead(row.key)
    if (row.kind === 'distill') {
      if (row.status === 'failed') props.onMarkDistillRead?.()
      props.onOpenDistillTask?.()
      return
    }
    if (row.runId !== undefined) {
      props.onOpenHistory(row.runId)
      return
    }
    if (row.sessionId !== undefined) props.onSelectSession(row.sessionId)
  }

  return (
    <Popover>
      <Button
        size="sm"
        variant="ghost"
        className="titlebar-sessions-trigger"
        data-testid="titlebar-active-sessions"
        data-state={state}
        aria-label={t('titlebar.sessionsAria')}
      >
        {state === 'running' && <span className="titlebar-sessions-pulse" aria-hidden="true" />}
        {state === 'error' && <span className="titlebar-sessions-error-dot" aria-hidden="true" />}
        {state === 'idle' && <Bell size={13} aria-hidden="true" />}
        {state !== 'idle' && (
          <span className="titlebar-sessions-label">
            {t(state === 'running' ? 'titlebar.sessionsRunning' : 'titlebar.sessionsPending')}
          </span>
        )}
        {state !== 'idle' && (
          <span className="titlebar-sessions-count">{state === 'running' ? runningCount : unreadCount}</span>
        )}
      </Button>
      <Popover.Content placement="bottom right" offset={6} containerPadding={12}>
        <Popover.Dialog
          className="titlebar-sessions-popover"
          data-testid="titlebar-active-sessions-popover"
          aria-label={t('titlebar.sessionsTitle')}
        >
          <header className="titlebar-sessions-head">
            <span className="titlebar-sessions-heading">{t('titlebar.sessionsTitle')}</span>
            <span className="titlebar-sessions-summary">{summary}</span>
          </header>
          <div className="titlebar-sessions-body">
            <section className="titlebar-sessions-section">
              <div className="titlebar-sessions-section-label">
                <span>{t('titlebar.sessionsRunningGroup')}</span>
                <span>{runningCount}</span>
              </div>
              {runningRows.length === 0
                ? <p className="titlebar-sessions-empty">{t('titlebar.sessionsEmpty')}</p>
                : (
                  <div className="titlebar-sessions-list">
                    {runningRows.map(row => (
                      <div
                        key={row.key}
                        className="titlebar-sessions-item"
                        data-kind={row.kind}
                        data-session-id={row.sessionId ?? ''}
                      >
                        <button
                          type="button"
                          className="titlebar-sessions-item-main"
                          data-testid={row.kind === 'studio' ? 'titlebar-active-studio'
                            : row.kind === 'distill' ? 'titlebar-active-distill' : 'titlebar-active-session'}
                          onClick={() => {
                            if (row.kind === 'studio') props.onRestoreStudio()
                            else openRow(row)
                          }}
                        >
                          <span className={`titlebar-sessions-icon titlebar-sessions-icon-${row.kind}`} aria-hidden="true">
                            {row.kind === 'studio'
                              ? <Frame size={13} />
                              : row.kind === 'distill'
                                ? <Sparkles size={13} />
                                : <MessageSquare size={13} />}
                          </span>
                          <span className="titlebar-sessions-main">
                            <span className="titlebar-sessions-row">
                              <span className="titlebar-sessions-item-title">{row.title}</span>
                              <span className="titlebar-sessions-status titlebar-sessions-status-running">
                                {row.detail}
                              </span>
                            </span>
                            {row.kind === 'studio' && (
                              <span className="titlebar-sessions-sub">{t('titlebar.sessionsStudioRestore')}</span>
                            )}
                          </span>
                        </button>
                        {row.kind === 'studio' && (
                          <button
                            type="button"
                            className="titlebar-sessions-item-close"
                            data-testid="titlebar-active-studio-close"
                            aria-label={t('titlebar.sessionsStudioClose')}
                            onClick={(event) => {
                              event.stopPropagation()
                              props.onCloseStudio()
                            }}
                          >
                            ×
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
            </section>
            <section className="titlebar-sessions-section">
              <div className="titlebar-sessions-section-label">
                <span>{t('titlebar.sessionsRecentGroup')}</span>
                <span>{recentRows.length}</span>
              </div>
              {recentRows.length === 0
                ? <p className="titlebar-sessions-empty">{t('titlebar.sessionsEmptyRecent')}</p>
                : (
                  <div className="titlebar-sessions-list">
                    {recentRows.map(row => (
                      <button
                        key={row.key}
                        type="button"
                        className="titlebar-sessions-item titlebar-sessions-item-button"
                        data-testid="titlebar-recent-activity"
                        data-kind={row.kind}
                        data-status={row.status}
                        data-session-id={row.sessionId ?? ''}
                        data-run-id={row.runId ?? ''}
                        onClick={() => { openRow(row) }}
                      >
                        {row.unread && <span className="titlebar-sessions-unread" aria-hidden="true" />}
                        <span className={`titlebar-sessions-icon titlebar-sessions-icon-${row.status}`} aria-hidden="true">
                          {row.status === 'failed'
                            ? <AlertTriangle size={13} />
                            : <CheckCircle2 size={13} />}
                        </span>
                        <span className="titlebar-sessions-main">
                          <span className="titlebar-sessions-row">
                            <span className="titlebar-sessions-item-title">{row.title}</span>
                            <span className={`titlebar-sessions-status titlebar-sessions-status-${row.status}`}>
                              {row.status === 'failed' ? t('titlebar.sessionsFailedStatus') : t('titlebar.sessionsDoneStatus')}
                            </span>
                          </span>
                          <span className="titlebar-sessions-sub">{row.detail}</span>
                        </span>
                      </button>
                    ))}
                  </div>
                )}
            </section>
          </div>
          <footer className="titlebar-sessions-foot">
            <button type="button" data-testid="titlebar-sessions-mark-read" onClick={markAllRead}>
              {t('titlebar.sessionsMarkRead')}
            </button>
            <button
              type="button"
              className="titlebar-sessions-foot-primary"
              data-testid="titlebar-sessions-go-history"
              onClick={() => { props.onOpenHistory(null) }}
            >
              {t('titlebar.sessionsGoHistory')}
            </button>
          </footer>
        </Popover.Dialog>
      </Popover.Content>
    </Popover>
  )
}
