/**
 * 协作流输入区：点选锚点胶囊、逐锚点修改要求与修改指令发送。
 * 只经宿主桥接读写画布状态，不直接操作任何文件。
 */

import { useEffect, useRef, useState } from 'react'
import type { JSX } from 'react'
import { Button } from '@heroui/react'
import type { Translate } from '../locale.ts'
import type { StudioBridge, StudioSelectionInfo } from './bridge.ts'

/** 点选锚点与该元素的专属修改要求；note 为空表示没为这一项单独指定。 */
export interface StudioAnchorDraft extends StudioSelectionInfo {
  readonly note?: string
  /** 元素所属模板页；多页模板联合精调时绑定画布当前页。 */
  readonly pageId?: string
  /** 元素所属模板页名称；批注卡片上显示并可点回该页。 */
  readonly pageName?: string
}

/** 画布当前激活页；单页模板缺省。 */
export interface AnchorComposerPage {
  readonly id: string
  readonly name: string
}

/** 输入区属性。 */
export interface AnchorComposerProps {
  readonly t: Translate
  readonly bridge?: StudioBridge | undefined
  /** 正在跑模型回合时锁住发送，避免同一轮重复提交。 */
  readonly running: boolean
  /** 发送一轮修改意见；返回 true 表示已被会话接受，此时清空全局意见、锚点与各自的要求。 */
  readonly onSend: (instruction: string, anchors: readonly StudioAnchorDraft[]) => Promise<boolean>
  /** 多页模板当前页；新点选的锚点自动绑定到它。 */
  readonly page?: AnchorComposerPage | undefined
  /** 点批注卡片上的页面胶囊切回对应页。 */
  readonly onJumpToPage?: ((pageId: string) => void) | undefined
  /** 锚点列表变化时通知画布，用于页面胶囊的待发批注计数。 */
  readonly onAnchorsChange?: ((anchors: readonly StudioAnchorDraft[]) => void) | undefined
  /** 刚被删除的页面 id；该页批注随之清掉。 */
  readonly droppedPageId?: string | undefined
}

/**
 * 按 DOM 路径去重追加点选锚点；同一元素重复点选保留首次的快照。
 * @param current - 现有锚点。
 * @param incoming - 新上报的元素。
 * @returns 追加后的锚点列表。
 */
export function appendAnchor(
  current: readonly StudioAnchorDraft[],
  incoming: StudioAnchorDraft,
): readonly StudioAnchorDraft[] {
  if (current.some(anchor => anchor.domPath === incoming.domPath)) return current
  return [...current, incoming]
}

/**
 * 画协作流输入区。
 * @param props - 词典、宿主桥与发送回调。
 * @returns 输入区。
 */
export function AnchorComposer(props: AnchorComposerProps): JSX.Element {
  const { t, bridge, running } = props
  const [anchors, setAnchors] = useState<readonly StudioAnchorDraft[]>([])
  const [instruction, setInstruction] = useState('')
  const [sending, setSending] = useState(false)
  const pageRef = useRef(props.page)
  pageRef.current = props.page
  const notifyAnchors = props.onAnchorsChange

  useEffect(() => {
    const unsubscribe = bridge?.onPrototypeSelection?.((info) => {
      const page = pageRef.current
      setAnchors(current => appendAnchor(current, page === undefined
        ? info
        : { ...info, pageId: page.id, pageName: page.name }))
    })
    return () => { unsubscribe?.() }
  }, [bridge])

  useEffect(() => {
    notifyAnchors?.(anchors)
  }, [anchors, notifyAnchors])

  // 页面被删掉后，它名下的批注没有归属页，随页面一起清掉。
  const droppedPageId = props.droppedPageId
  useEffect(() => {
    if (droppedPageId === undefined || droppedPageId === '') return
    setAnchors(current => current.filter(anchor => anchor.pageId !== droppedPageId))
  }, [droppedPageId])

  /** 只改一个锚点的专属要求；其它锚点的输入保持原样。 */
  const setAnchorNote = (domPath: string, note: string): void => {
    setAnchors(current => current.map(anchor => (anchor.domPath === domPath ? { ...anchor, note } : anchor)))
  }

  const anchorNotes = anchors.filter(anchor => (anchor.note ?? '').trim() !== '')
  const canSend = instruction.trim() !== '' || anchorNotes.length > 0

  const send = async (): Promise<void> => {
    if (!canSend || running || sending) return
    setSending(true)
    try {
      const accepted = await props.onSend(instruction.trim(), anchors)
      if (!accepted) return
      setInstruction('')
      setAnchors([])
    } finally {
      setSending(false)
    }
  }

  const busy = running || sending

  return (
    <section className="studio-composer" data-testid="studio-anchor-composer">
      {anchors.length === 0
        ? <p className="studio-anchor-hint" data-testid="studio-anchor-empty">{t('studio.anchorEmpty')}</p>
        : (
          <div className="studio-anchor-head" data-testid="studio-anchor-head">
            <span className="studio-anchor-count" data-testid="studio-anchors-count">
              {t('studio.anchorsSelected', { count: anchors.length })}
            </span>
            <Button size="sm" variant="ghost" data-testid="studio-anchors-clear" isDisabled={busy} onPress={() => { setAnchors([]) }}>
              {t('studio.clearAnchors')}
            </Button>
          </div>
        )}

      <div className="studio-anchor-list" data-testid="studio-anchor-list">
        {anchors.map((anchor, index) => {
          const label = anchor.label === undefined || anchor.label === '' ? anchor.domPath : anchor.label
          const pageName = anchor.pageName ?? ''
          const pageId = anchor.pageId ?? ''
          return (
            <div
              key={anchor.domPath}
              className={pageName === '' ? 'studio-anchor-item' : 'studio-anchor-item has-page'}
              data-dom-path={anchor.domPath}
            >
              {pageName === '' ? null : (
                <button
                  type="button"
                  className="studio-anchor-page"
                  data-testid="studio-anchor-page"
                  data-page-id={pageId}
                  title={t('studio.anchorPageChip', { name: pageName })}
                  onClick={() => { if (pageId !== '') props.onJumpToPage?.(pageId) }}
                >
                  {pageName}
                </button>
              )}
              <span className="studio-anchor-chip" data-testid="studio-anchor-chip" data-dom-path={anchor.domPath} title={label}>
                <span className="studio-anchor-index">{`#${String(index + 1)}`}</span>
                <span className="studio-anchor-name">{label}</span>
              </span>
              <input
                className="studio-anchor-note"
                data-testid="studio-anchor-note"
                data-dom-path={anchor.domPath}
                value={anchor.note ?? ''}
                placeholder={t('studio.anchorNotePlaceholder')}
                aria-label={t('studio.anchorNotePlaceholder')}
                onChange={(event) => { setAnchorNote(anchor.domPath, event.target.value) }}
              />
              <button
                type="button"
                className="studio-anchor-remove"
                data-testid="studio-anchor-remove"
                aria-label={t('studio.removeAnchor')}
                onClick={() => { setAnchors(current => current.filter(item => item.domPath !== anchor.domPath)) }}
              >
                ×
              </button>
            </div>
          )
        })}
      </div>

      <div className="studio-instruction-row">
        <input
          className="studio-instruction-input"
          data-testid="studio-instruction-input"
          value={instruction}
          placeholder={anchors.length === 0 ? t('studio.instructionPlaceholder') : t('studio.instructionPlaceholderSupplement')}
          aria-label={anchors.length === 0 ? t('studio.instructionPlaceholder') : t('studio.instructionPlaceholderSupplement')}
          onChange={(event) => { setInstruction(event.target.value) }}
        />
        <Button
          size="sm"
          variant="primary"
          data-testid="studio-send-instruction"
          isDisabled={busy || !canSend}
          onPress={() => { void send() }}
        >
          {sending ? t('studio.sending') : t('studio.sendInstruction')}
        </Button>
      </div>
    </section>
  )
}
