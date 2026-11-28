/** 对话页：极简无框阅读流；会话列表在左侧唯一侧栏原地展示。 */

import { useState } from 'react'
import type { JSX, RefObject } from 'react'
import { Button, Input } from '@heroui/react'
import { Pencil } from 'lucide-react'
import type { EventOutcome } from '../contract.ts'
import type { Translate } from '../locale.ts'
import type {
  ChatImageLimits, ChatModelAvailability, ChatModelOption, ChatModelSelectionView, ChatContextUsage,
  ChatPendingAttachment,
} from '../chat/composer.ts'
import type { PendingInteraction } from '../chat/pending.ts'
import type { ChatState, SessionSummary } from '../store.ts'
import { formatChatHeadTitle, seedHiddenOf } from './session-groups.ts'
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
  /** 等待人处理的审批与提问；在对话列内渲染，不再走右下浮层。 */
  readonly pending: readonly PendingInteraction[]
  readonly onAnswer: (interaction: PendingInteraction, outcome: EventOutcome) => Promise<AnswerResult>
  readonly onSend: (text: string, attachments: readonly ChatPendingAttachment[]) => Promise<boolean>
  readonly onStop: () => void
  readonly onRename: (title: string) => Promise<boolean>
  readonly ensureSession: () => Promise<string | null>
  readonly onSelectModel: (provider: string, model: string) => Promise<boolean>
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
 * @returns 极简对话列；会话列表由左侧唯一侧栏承载。
 */
export function ChatView({
  t, sessions, active, chat, notice, sending, running, limits, models, selection,
  availability, usage, composerRef, talentNames, titles, pending, onAnswer, onSend, onStop,
  onRename, ensureSession, onSelectModel,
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

  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [renameProblem, setRenameProblem] = useState<string | null>(null)
  const display = useChatDisplayPrefs()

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
      <section
        className="chat chat-focused"
        data-chat-width={display.width}
        data-chat-size={display.fontSize}
        data-chat-weight={display.fontWeight}
        data-chat-spacing={display.spacing}
      >
        <div className="chat-head">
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
