/** 待处理交互的作答弹窗：题目正文与吸底提交栏，打开状态由 App 提升到任务卡入口统一控制。 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { JSX } from 'react'
import { createPortal } from 'react-dom'
import { Button } from '@heroui/react'
import { X } from 'lucide-react'
import type { EventOutcome } from '../contract.ts'
import type { Translate } from '../locale.ts'
import type { SessionSummary } from '../store.ts'
import {
  emptyDrafts, questionOutcome, questionsOf, sessionOfInteraction, type PendingInteraction, type QuestionDrafts,
} from '../chat/pending.ts'
import { sessionLabel } from './chat-view.tsx'
import { PendingCards, type AnswerResult } from './pending-cards.tsx'

export type { AnswerResult } from './pending-cards.tsx'

/** 作答弹窗属性。 */
export interface PendingLayerProps {
  /** 对话页把卡片放进聊天列；弹窗只在其他页出现。 */
  readonly visible: boolean
  readonly t: Translate
  readonly items: readonly PendingInteraction[]
  /** 要在弹窗里展示的交互 id；null 表示关闭。由 App 从任务卡或中性兜底入口写入。 */
  readonly answerIds: readonly string[] | null
  readonly onAnswer: (interaction: PendingInteraction, outcome: EventOutcome) => Promise<AnswerResult>
  /** 会话列表；用来把确定关联的会话标识翻成标题。 */
  readonly sessions: readonly SessionSummary[]
  /** 会话标题映射；优先于会话列表里的路径推断。 */
  readonly titles: Readonly<Record<string, string>>
  /** 关闭弹窗；由 App 清空打开状态。 */
  readonly onClose: () => void
}

/**
 * 把确定关联的会话标识翻成展示标题；没有这个名字时返回 null，由调用方用中性文案兜底。
 * @param sessionId - 会话标识。
 * @param sessions - 会话列表。
 * @param titles - 标题映射。
 * @returns 会话标题或 null。
 */
function titleOf(
  sessionId: string,
  sessions: readonly SessionSummary[],
  titles: Readonly<Record<string, string>>,
): string | null {
  const title = titles[sessionId]
  if (title !== undefined && title !== '') return title
  const session = sessions.find(item => item.sessionId === sessionId)
  return session === undefined ? null : sessionLabel(session, titles)
}

/** 一道题是否已有作答：选了选项或自定义输入非空。 */
function isAnswered(draft: QuestionDrafts[string] | undefined): boolean {
  if (draft === undefined) return false
  return draft.selected.length > 0 || draft.custom.trim() !== ''
}

/**
 * 受控的作答弹窗；不再画右下角通知浮层，提问入口只出现在对应任务卡或中性兜底入口。
 *
 * 弹窗经 portal 铺满整个视口、盖住标题栏与左右拖拽条；只加查看态，不切页面、不换会话、
 * 不改运行状态。草稿按交互 id 存在组件内，关闭重开不丢；题目提交由底部操作栏统一发起。
 * @param props - 显示条件、交互、会话事实与回执回调。
 * @returns 挂载到 document.body 的弹窗；未打开时为空。
 */
export function PendingLayer({
  visible, t, items, answerIds, onAnswer, sessions, titles, onClose,
}: PendingLayerProps): JSX.Element | null {
  const [draftStore, setDraftStore] = useState<Readonly<Record<string, QuestionDrafts>>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const dialogRef = useRef<HTMLDivElement | null>(null)

  const answerSet = useMemo(() => new Set(answerIds ?? []), [answerIds])
  const answerItems = useMemo(
    () => items.filter(item => answerSet.has(item.id)),
    [items, answerSet],
  )
  // 同一批交互都来自一个会话才显示该会话标题；中性兜底可能混着多个来源，此时只画题目。
  const sessionIds = useMemo(
    () => [...new Set(answerItems.map(sessionOfInteraction).filter((id): id is string => id !== null))],
    [answerItems],
  )
  const contextSessionId = sessionIds.length === 1 ? sessionIds[0] ?? null : null
  const open = visible && answerIds !== null && answerItems.length > 0

  // 每道题的草稿快照：外层没有写入时按空草稿计，草稿持有者仍是 draftStore。
  const questionPlans = useMemo(
    () => answerItems.flatMap((interaction) => {
      if (interaction.kind !== 'question') return []
      const questions = questionsOf(interaction.request)
      const drafts = draftStore[interaction.id] ?? emptyDrafts(questions)
      return [{ interaction, questions, drafts, outcome: questionOutcome(questions, drafts) }]
    }),
    [answerItems, draftStore],
  )
  const answered = questionPlans.reduce(
    (total, plan) => total + plan.questions.filter(question => isAnswered(plan.drafts[question.id])).length,
    0,
  )
  const total = questionPlans.reduce((sum, plan) => sum + plan.questions.length, 0)
  const ready = questionPlans.every(plan => plan.outcome !== null)

  const closeView = useCallback((): void => { onClose() }, [onClose])

  const submit = useCallback((): void => {
    if (busy || !ready) return
    setBusy(true)
    setError(null)
    void (async () => {
      for (const plan of questionPlans) {
        if (plan.outcome === null) continue
        const result = await onAnswer(plan.interaction, plan.outcome)
        if (!result.ok) {
          setError(result.message)
          break
        }
      }
    })().finally(() => { setBusy(false) })
  }, [busy, ready, questionPlans, onAnswer])

  useEffect(() => {
    if (!visible && answerIds !== null) onClose()
  }, [visible, answerIds, onClose])

  useEffect(() => {
    if (answerIds !== null && answerItems.length === 0) onClose()
  }, [answerIds, answerItems, onClose])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') closeView()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [open, closeView])

  useEffect(() => {
    if (!open) return
    setError(null)
    dialogRef.current?.focus()
  }, [open])

  if (!open) return null

  const contextTitle = contextSessionId === null
    ? null
    : titleOf(contextSessionId, sessions, titles)

  return createPortal(
    <div
      className="pending-dialog-backdrop"
      data-testid="pending-dialog-backdrop"
      onClick={(event) => { if (event.target === event.currentTarget) closeView() }}
    >
      <div
        className="pending-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t('pending.dialogTitleConfirm')}
        data-testid="pending-dialog"
        ref={dialogRef}
        tabIndex={-1}
      >
        <header className="pending-dialog-head">
          <div className="head-title-wrap">
            <h2>{t('pending.dialogTitleConfirm')}</h2>
            {contextTitle === null
              ? null
              : (
                <span className="pending-dialog-context" data-testid="pending-dialog-context" title={contextTitle}>
                  {contextTitle}
                </span>
              )}
          </div>
          <button
            type="button"
            className="pending-dialog-close"
            data-testid="pending-dialog-close"
            aria-label={t('pending.close')}
            onClick={closeView}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </header>
        <div className="pending-dialog-answers" data-testid="pending-dialog-answers">
          <PendingCards
            t={t}
            items={answerItems}
            onAnswer={onAnswer}
            drafts={draftStore}
            submitPlacement="external"
            onDraftsChange={(id, next) => {
              setDraftStore(current => ({ ...current, [id]: next }))
            }}
          />
        </div>
        {total === 0
          ? null
          : (
            <footer className="pending-dialog-foot" data-testid="pending-dialog-foot">
              <span className="foot-progress" data-testid="pending-answered">
                {t('pending.answeredProgress', { answered, total })}
              </span>
              <div className="foot-actions">
                {error === null
                  ? null
                  : (
                    <p className="pending-error" data-testid="pending-dialog-submit-error">
                      {t('chat.questionFailed', { detail: error })}
                    </p>
                  )}
                <Button
                  size="sm"
                  variant="primary"
                  data-testid="question-submit"
                  isDisabled={!ready || busy}
                  onPress={submit}
                >
                  {busy ? t('chat.answering') : t('chat.questionSubmit')}
                </Button>
              </div>
            </footer>
          )}
      </div>
    </div>,
    document.body,
  )
}
