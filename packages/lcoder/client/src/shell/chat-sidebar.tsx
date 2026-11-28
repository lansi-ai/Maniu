/** 对话页的会话侧栏：顶行返回/新建/收起，过滤区与按岗位、人员、任务分组的会话列表。 */

import { useMemo, useState } from 'react'
import type { JSX, PointerEvent as ReactPointerEvent } from 'react'
import { ArrowLeft, PanelLeftClose, Plus, Search } from 'lucide-react'

import type { Translate } from '../locale.ts'
import type { SessionSummary } from '../store.ts'
import type { TaskRow } from '../spec/rows.ts'
import {
  groupSessionsBy, sessionWorkerInfo, type SessionGroupBucket, type SessionGroupMode,
} from './session-groups.ts'
import { sessionLabel } from './chat-view.tsx'

/** 会话侧栏属性。 */
export interface ChatSidebarProps {
  readonly t: Translate
  readonly sessions: readonly SessionSummary[]
  readonly titles: Readonly<Record<string, string>>
  readonly active: string | null
  readonly talentNames: Readonly<Record<string, string>>
  readonly tasks?: readonly TaskRow[] | undefined
  /** 当前侧栏宽度（像素）；由页面持有并持久化。 */
  readonly width?: number | undefined
  /** 拖拽右边缘时回报新宽度。 */
  readonly onResize?: ((width: number) => void) | undefined
  readonly onSelect: (sessionId: string) => void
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
 * @param bucket - 会话分组。
 * @param mode - 当前分组维度。
 * @param talentNames - 人才预设显示名。
 * @returns 分组标题。
 */
function groupTitle(
  bucket: SessionGroupBucket,
  mode: SessionGroupMode,
  talentNames: Readonly<Record<string, string>>,
): string {
  if (mode !== 'role') return bucket.label
  const persons = new Set(
    bucket.items
      .map(session => sessionWorkerInfo(session, talentNames).person)
      .filter((person): person is string => person !== undefined && person !== ''),
  )
  const person = persons.size === 1 ? [...persons][0] : undefined
  return person === undefined ? bucket.label : `${bucket.label} · ${person}`
}

/**
 * 对话页的会话侧栏；与主导航共用左侧唯一一栏，原地切换。
 * @param props - 会话、标题、当前选中、分组维度与动作回调。
 * @returns 会话侧栏。
 */
export function ChatSidebar({
  t, sessions, titles, active, talentNames, tasks = [], width, onResize, onSelect, onCreate, onBack, onCollapse,
}: ChatSidebarProps): JSX.Element {
  const [groupMode, setGroupMode] = useState<SessionGroupMode>('role')
  const [search, setSearch] = useState('')
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  const grouped = useMemo(() => groupSessionsBy(sessions, groupMode, titles, talentNames, tasks, search, {
    role: t('chat.groupFallbackRole'),
    person: t('chat.groupFallbackPerson'),
    task: t('chat.groupFallbackTask'),
  }), [groupMode, search, sessions, talentNames, tasks, t, titles])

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
                <span className="session-group-count">{bucket.items.length}</span>
              </button>
              <ul className="session-group-items" hidden={!open}>
                {bucket.items.map((session) => {
                  const label = sessionLabel(session, titles)
                  return (
                    <li key={session.sessionId}>
                      <button
                        type="button"
                        data-testid="session-item"
                        data-session-id={session.sessionId}
                        data-running={session.running ? 'true' : 'false'}
                        className={session.sessionId === active ? 'session active' : 'session'}
                        title={label}
                        onClick={() => { onSelect(session.sessionId) }}
                      >
                        <span className="dot" aria-hidden="true" />
                        <span className="label">{label}</span>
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
