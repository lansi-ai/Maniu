/** 对话页：Antigravity 极简居中阅读流 + 默认收起的滑出式三分类会话抽屉。 */

import { useState } from 'react'
import type { JSX, RefObject } from 'react'
import { Button, Input } from '@heroui/react'
import { ArrowLeft, PanelLeft, Pencil, Search, X } from 'lucide-react'
import type { EventOutcome } from '../contract.ts'
import type { Translate } from '../locale.ts'
import type {
  ChatImageLimits, ChatModelAvailability, ChatModelOption, ChatModelSelectionView, ChatContextUsage,
  ChatPendingAttachment,
} from '../chat/composer.ts'
import type { PendingInteraction } from '../chat/pending.ts'
import type { TaskRow } from '../spec/rows.ts'
import type { ChatState, SessionSummary } from '../store.ts'
import {
  formatChatHeadTitle,
  groupSessionsBy,
  seedHiddenOf,
  sessionWorkerInfo,
  type SessionGroupMode,
} from './session-groups.ts'
import { useChatDisplayPrefs } from '../chat/display-prefs.ts'
import { Composer } from './composer.tsx'
import { ChatTranscript } from './chat-transcript.tsx'
import { PendingCards, type AnswerResult } from './pending-cards.tsx'

/** 对话页属性。 */
export interface ChatViewProps {
  readonly t: Translate
  readonly sessions: readonly SessionSummary[]
  /** 会话标题；来自 follow 的 `session/title` 与本次改名。 */
  readonly titles: Readonly<Record<string, string>>
  readonly active: string | null
  readonly chat: ChatState
  readonly notice: string | null
  readonly sending: boolean
  readonly running: boolean
  readonly limits: ChatImageLimits
  readonly models: readonly ChatModelOption[]
  readonly selection: ChatModelSelectionView | undefined
  readonly availability: ChatModelAvailability
  readonly usage: ChatContextUsage
  readonly composerRef: RefObject<HTMLTextAreaElement | null>
  /** 人才 preset id → 显示名；会话列表据此标注归属。 */
  readonly talentNames: Readonly<Record<string, string>>
  /** 项目任务列表；用于会话列表「按任务」分类聚合。 */
  readonly tasks?: readonly TaskRow[] | undefined
  /** 等待人处理的审批与提问；在对话列内渲染，不再走右下浮层。 */
  readonly pending: readonly PendingInteraction[]
  readonly onAnswer: (interaction: PendingInteraction, outcome: EventOutcome) => Promise<AnswerResult>
  readonly onSelect: (sessionId: string) => void
  readonly onCreate: () => void
  readonly onSend: (text: string, attachments: readonly ChatPendingAttachment[]) => Promise<boolean>
  readonly onStop: () => void
  readonly onRename: (title: string) => Promise<boolean>
  readonly ensureSession: () => Promise<string | null>
  readonly onSelectModel: (provider: string, model: string) => Promise<boolean>
  /** 返回进入对话前的页面（如办公室或任务页）。 */
  readonly onBack?: (() => void) | undefined
  /** 受控会话抽屉开关；未传时组件内部自管。 */
  readonly drawerOpen?: boolean | undefined
  readonly onDrawerOpenChange?: ((open: boolean) => void) | undefined
  /** 由顶栏承载返回与会话列表按钮时，隐藏对话页内部左侧重复控件。 */
  readonly hideHeadControls?: boolean | undefined
}

/**
 * 会话短名：已改名或事件缓存标题优先，其次列表投影自带标题，其次 cwd 尾段，最后是会话标识前缀。
 * @param session - 会话摘要。
 * @param titles - 已读到的标题。
 * @returns 展示名。
 */
export function sessionLabel(session: SessionSummary, titles: Readonly<Record<string, string>>): string {
  const title = titles[session.sessionId]
  if (title !== undefined && title !== '') return title
  if (session.title !== undefined && session.title !== '') return session.title
  if (session.cwd !== undefined) {
    const parts = session.cwd.split(/[\\/]/).filter(part => part !== '')
    const tail = parts[parts.length - 1]
    if (tail !== undefined) return tail
  }
  return session.sessionId.slice(0, 8)
}

/**
 * 对话页。
 * @param props - 会话、聊天状态、交互与动作。
 * @returns 极简对话列与按需滑出的会话抽屉。
 */
export function ChatView({
  t, sessions, titles, active, chat, notice, sending, running, limits, models, selection,
  availability, usage, composerRef, talentNames, tasks = [], pending, onAnswer, onSelect, onCreate, onSend, onStop,
  onRename, ensureSession, onSelectModel, onBack, drawerOpen: controlledDrawerOpen, onDrawerOpenChange,
  hideHeadControls = false,
}: ChatViewProps): JSX.Element {
  const activeSession = sessions.find(item => item.sessionId === active) ?? null
  const firstRow = chat.rows.find(row => row.kind === 'user')
  const firstUserText = firstRow?.text ?? ''
  const seedHidden = seedHiddenOf(activeSession, firstUserText)
  const headTitle = active === null
    ? t('chat.noSession')
    : activeSession === null
      ? active.slice(0, 8)
      : formatChatHeadTitle(activeSession, titles, talentNames, t('chat.noSession'))

  const [internalDrawerOpen, setInternalDrawerOpen] = useState(false)
  const drawerOpen = controlledDrawerOpen ?? internalDrawerOpen
  const setDrawerOpen = (next: boolean | ((prev: boolean) => boolean)): void => {
    const resolved = typeof next === 'function' ? next(drawerOpen) : next
    if (onDrawerOpenChange !== undefined) onDrawerOpenChange(resolved)
    else setInternalDrawerOpen(resolved)
  }
  const [groupMode, setGroupMode] = useState<SessionGroupMode>('role')
  const [search, setSearch] = useState('')
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [renameProblem, setRenameProblem] = useState<string | null>(null)
  const display = useChatDisplayPrefs()

  const groupedBuckets = groupSessionsBy(sessions, groupMode, titles, talentNames, tasks, search, {
    role: t('chat.groupFallbackRole'),
    person: t('chat.groupFallbackPerson'),
    task: t('chat.groupFallbackTask'),
  })

  const beginRename = (): void => {
    if (active === null) return
    setDraft(headTitle)
    setRenameProblem(null)
    setEditing(true)
  }

  const commitRename = async (): Promise<void> => {
    const title = draft.trim()
    if (title === '') {
      setRenameProblem(t('chat.renameEmpty'))
      return
    }
    const accepted = await onRename(title)
    if (accepted) {
      setEditing(false)
      setRenameProblem(null)
    }
  }

  return (
    <div className="chat-workspace" data-testid="chat-workspace">
      {drawerOpen && (
        <>
          <div
            className="chat-drawer-backdrop"
            onClick={() => { setDrawerOpen(false) }}
            aria-hidden="true"
          />
          <aside className="chat-drawer" data-testid="chat-drawer">
            <div className="sidebar-head">
              <span>{t('chat.sessions')}</span>
              <div className="chat-drawer-head-actions">
                <Button
                  className="new-session-btn"
                  data-testid="new-session"
                  variant="secondary"
                  size="sm"
                  onPress={() => {
                    onCreate()
                    setDrawerOpen(false)
                  }}
                >
                  {t('chat.newSession')}
                </Button>
                <Button
                  isIconOnly
                  variant="ghost"
                  size="sm"
                  aria-label={t('chat.drawerClose')}
                  onPress={() => { setDrawerOpen(false) }}
                >
                  <X size={14} aria-hidden="true" />
                </Button>
              </div>
            </div>

            <div className="chat-drawer-filters">
              <label className="chat-drawer-search">
                <Search size={13} aria-hidden="true" />
                <input
                  type="text"
                  data-testid="session-search"
                  value={search}
                  placeholder={t('chat.searchPlaceholder')}
                  onChange={(event) => { setSearch(event.target.value) }}
                />
              </label>
              <div className="chat-drawer-modes" role="tablist" aria-label={t('chat.sessions')}>
                {([
                  ['role', 'chat.groupByRole'],
                  ['person', 'chat.groupByPerson'],
                  ['task', 'chat.groupByTask'],
                ] as const).map(([mode, labelKey]) => (
                  <button
                    key={mode}
                    type="button"
                    role="tab"
                    aria-selected={groupMode === mode}
                    data-testid={`session-group-mode-${mode}`}
                    className={groupMode === mode ? 'chat-mode-pill active' : 'chat-mode-pill'}
                    onClick={() => { setGroupMode(mode) }}
                  >
                    {t(labelKey)}
                  </button>
                ))}
              </div>
            </div>

            <ul className="session-list" data-testid="session-list">
              {groupedBuckets.length === 0 ? (
                <li className="session-group-empty">{t('chat.drawerEmpty')}</li>
              ) : groupedBuckets.map(bucket => (
                <li className="session-group" key={bucket.key} data-testid="session-group-bucket">
                  <div className="chat-bucket-head">
                    <span className="session-group-label">{bucket.label}</span>
                    <span className="session-group-count">{bucket.items.length}</span>
                  </div>
                  <ul className="session-group-items">
                    {bucket.items.map((session) => {
                      const label = sessionLabel(session, titles)
                      const worker = sessionWorkerInfo(session, talentNames)
                      const badge = worker.person ?? worker.role
                      return (
                        <li key={session.sessionId}>
                          <button
                            type="button"
                            data-testid="session-item"
                            data-session-id={session.sessionId}
                            data-running={session.running ? 'true' : 'false'}
                            className={session.sessionId === active ? 'session active' : 'session'}
                            title={badge === undefined ? label : `${label} · ${badge}`}
                            onClick={() => {
                              onSelect(session.sessionId)
                              setDrawerOpen(false)
                            }}
                          >
                            <span className="dot" />
                            <span className="label">{label}</span>
                            {badge !== undefined && (
                              <span className="session-talent" data-testid="session-talent">{badge}</span>
                            )}
                            {session.running && <span className="running">{t('chat.running')}</span>}
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                </li>
              ))}
            </ul>
          </aside>
        </>
      )}

      <section
        className="chat chat-focused"
        data-chat-width={display.width}
        data-chat-size={display.fontSize}
        data-chat-weight={display.fontWeight}
        data-chat-spacing={display.spacing}
      >
        <div className="chat-head">
          {!hideHeadControls && (
            <div className="chat-head-left">
              {onBack !== undefined && (
                <Button
                  variant="ghost"
                  size="sm"
                  data-testid="chat-back"
                  onPress={onBack}
                >
                  <ArrowLeft size={14} aria-hidden="true" />
                  <span>{t('chat.back')}</span>
                </Button>
              )}
              <Button
                variant="ghost"
                size="sm"
                data-testid="chat-drawer-toggle"
                aria-expanded={drawerOpen}
                onPress={() => { setDrawerOpen(current => !current) }}
              >
                <PanelLeft size={14} aria-hidden="true" />
                <span>{t('chat.drawerOpen')}</span>
              </Button>
            </div>
          )}

          <div className="chat-head-center">
            {editing ? (
              <div className="rename-row">
                <Input
                  className="rename-input"
                  data-testid="session-rename-input"
                  value={draft}
                  aria-label={t('chat.rename')}
                  autoFocus
                  variant="secondary"
                  onChange={(event) => { setDraft(event.target.value); setRenameProblem(null) }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') { event.preventDefault(); void commitRename() }
                    if (event.key === 'Escape') { setEditing(false) }
                  }}
                />
                <Button
                  className="rename-action"
                  variant="primary"
                  size="sm"
                  data-testid="session-rename-save"
                  onPress={() => { void commitRename() }}
                >
                  {t('chat.renameSave')}
                </Button>
                <Button
                  className="rename-action"
                  variant="secondary"
                  size="sm"
                  data-testid="session-rename-cancel"
                  onPress={() => { setEditing(false) }}
                >
                  {t('chat.renameCancel')}
                </Button>
                {renameProblem === null ? null : <span className="rename-problem">{renameProblem}</span>}
              </div>
            ) : (
              <>
                <span data-testid="active-session">{headTitle}</span>
                {active === null ? null : (
                  <Button
                    isIconOnly
                    className="rename-action"
                    variant="ghost"
                    size="sm"
                    data-testid="session-rename"
                    aria-label={t('chat.rename')}
                    onPress={beginRename}
                  >
                    <Pencil size={13} aria-hidden="true" />
                  </Button>
                )}
                {running ? <span className="running" data-testid="session-running">{t('chat.running')}</span> : null}
              </>
            )}
          </div>
        </div>

        <div className={`chat-column width-${display.width}`}>
          {notice !== null && <p className="notice" data-testid="notice">{notice}</p>}
          <ChatTranscript
            t={t}
            sessionId={active}
            chat={chat}
            seedHidden={seedHidden}
            pendingCount={pending.length}
            pending={pending.length === 0 ? null : (
              <div className="chat-pending" data-testid="chat-pending">
                <PendingCards t={t} items={pending} onAnswer={onAnswer} />
              </div>
            )}
          />

          <div className="chat-composer-dock">
            <div className="chat-composer-inner">
              <Composer
                t={t}
                sessionId={active}
                running={running}
                sending={sending}
                limits={limits}
                models={models}
                selection={selection}
                availability={availability}
                usage={usage}
                composerRef={composerRef}
                ensureSession={ensureSession}
                onSend={onSend}
                onStop={onStop}
                onSelectModel={onSelectModel}
              />
            </div>
          </div>
        </div>
      </section>
    </div>
  )
}
