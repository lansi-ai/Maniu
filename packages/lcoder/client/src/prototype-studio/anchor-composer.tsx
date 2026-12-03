/**
 * 协作流输入区：点选锚点胶囊、逐锚点修改要求与修改指令发送。
 * 只经宿主桥接读写画布状态，不直接操作任何文件。
 */

import { useEffect, useRef, useState } from 'react'
import type { JSX, ReactNode } from 'react'
import { Button } from '@heroui/react'
import { ArrowUp, ImagePlus, Loader2 } from 'lucide-react'
import type { Translate } from '../locale.ts'
import {
  CHAT_FALLBACK_IMAGE_LIMITS,
  checkImageCandidate,
  formatBytes,
  type ChatImageLimits,
  type ChatImageMediaType,
  type ChatPendingImage,
} from '../chat/composer.ts'
import { readImageBase64 } from '../chat/attachments.ts'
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
  /** 发送一轮修改意见；返回 true 表示已被会话接受，此时清空全局意见、锚点、参考图与各自的要求。 */
  readonly onSend: (
    instruction: string,
    anchors: readonly StudioAnchorDraft[],
    images: readonly ChatPendingImage[],
  ) => Promise<boolean>
  /** 参考图上限；缺省用宿主安全默认值。 */
  readonly limits?: ChatImageLimits | undefined
  /** 多页模板当前页；新点选的锚点自动绑定到它。 */
  readonly page?: AnchorComposerPage | undefined
  /** 点批注卡片上的页面胶囊切回对应页。 */
  readonly onJumpToPage?: ((pageId: string) => void) | undefined
  /** 锚点列表变化时通知画布，用于页面胶囊的待发批注计数。 */
  readonly onAnchorsChange?: ((anchors: readonly StudioAnchorDraft[]) => void) | undefined
  /** 刚被删除的页面 id；该页批注随之清掉。 */
  readonly droppedPageId?: string | undefined
  /** 底行左侧的模型下拉；由工作室注入，输入区不关心模型目录。 */
  readonly modelControls?: ReactNode
  /** 底行左侧的思考等级下拉。 */
  readonly reasoningControls?: ReactNode
  /** 底行右侧的上下文用量与操作弹层。 */
  readonly contextControls?: ReactNode
  /** 输入卡内的轻提示（如模型切换提醒）。 */
  readonly notice?: ReactNode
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

/** 参考图类型白名单；浏览器给的 type 可能是空串。 */
const IMAGE_MEDIA_TYPES: readonly ChatImageMediaType[] = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']

/** 一份稳定的图片 id；同一轮内只用于列表键。 */
function imageIdOf(): string {
  return `studio-image-${String(crypto.getRandomValues(new Uint32Array(1))[0] ?? 0)}`
}

/** base64 的近似字节数；只用于参考图上限与大小展示。 */
export function base64Bytes(data: string): number {
  return Math.floor((data.length * 3) / 4)
}

/**
 * 把点选截图折成待发参考图；名称带锚点序号，便于模型把图和锚点对上。
 * @param snapshot - 主进程截下的 PNG 快照。
 * @param name - 列表与消息里显示的图片名。
 * @returns 可直接并入 `onSend` 图片列表的一项。
 */
export function pendingImageOfSnapshot(
  snapshot: StudioSelectionInfo['snapshot'],
  name: string,
): ChatPendingImage | undefined {
  if (snapshot === undefined) return undefined
  return {
    id: imageIdOf(),
    kind: 'image',
    name,
    bytes: base64Bytes(snapshot.dataBase64),
    mediaType: snapshot.mediaType,
    data: snapshot.dataBase64,
  }
}

/**
 * 合并手动参考图与点选截图，超上限时优先保留最新加入的几张。
 * @param images - 手动图片在前、截图在后。
 * @param maxImages - 单条消息的图片上限。
 * @returns 过滤后的图片列表。
 */
export function mergePendingImages(
  images: readonly ChatPendingImage[],
  maxImages: number,
): readonly ChatPendingImage[] {
  if (maxImages <= 0) return []
  return images.length <= maxImages ? images : images.slice(images.length - maxImages)
}

/**
 * 去掉锚点携带的截图，保留锚点本身与逐项要求。
 * @param anchor - 原点选锚点。
 * @returns 不带 snapshot 的新锚点。
 */
function withoutSnapshot(anchor: StudioAnchorDraft): StudioAnchorDraft {
  const { snapshot, ...rest } = anchor
  void snapshot
  return rest
}

/**
 * 画协作流输入区。
 * @param props - 词典、宿主桥与发送回调。
 * @returns 输入区。
 */
export function AnchorComposer(props: AnchorComposerProps): JSX.Element {
  const { t, bridge, running } = props
  const [anchors, setAnchors] = useState<readonly StudioAnchorDraft[]>([])
  const [images, setImages] = useState<readonly ChatPendingImage[]>([])
  const [instruction, setInstruction] = useState('')
  const [sending, setSending] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const imageInputRef = useRef<HTMLInputElement | null>(null)
  const pageRef = useRef(props.page)
  pageRef.current = props.page
  const notifyAnchors = props.onAnchorsChange
  const limits = props.limits ?? CHAT_FALLBACK_IMAGE_LIMITS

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
  const canSend = instruction.trim() !== '' || anchorNotes.length > 0 || images.length > 0

  /**
   * 把一批浏览器文件加入参考图列表；非图片与超限项给出可读问题。
   * @param files - 文件选择或粘贴带来的文件。
   */
  const addImages = async (files: readonly File[]): Promise<void> => {
    setProblem(null)
    let next = images
    for (const file of files) {
      const mediaType = IMAGE_MEDIA_TYPES.find(known => known === file.type)
      if (mediaType === undefined) {
        setProblem(t('chat.attachUnsupported'))
        continue
      }
      const rejection = checkImageCandidate(mediaType, file.size, next, limits)
      if (rejection !== null) {
        setProblem(rejection.kind === 'unsupported-type'
          ? t('chat.attachUnsupported')
          : rejection.kind === 'too-large'
            ? t('chat.attachTooLarge', { limit: formatBytes(rejection.limit) })
            : rejection.kind === 'too-many'
              ? t('chat.attachTooMany', { count: rejection.limit })
              : t('chat.attachTotalTooLarge', { limit: formatBytes(rejection.limit) }))
        continue
      }
      try {
        const data = await readImageBase64(file)
        const image: ChatPendingImage = {
          id: imageIdOf(),
          kind: 'image',
          name: file.name,
          bytes: file.size,
          mediaType,
          data,
        }
        next = [...next, image]
        setImages(next)
      } catch (cause: unknown) {
        setProblem(cause instanceof Error ? cause.message : String(cause))
      }
    }
  }

  const send = async (): Promise<void> => {
    if (!canSend || running || sending) return
    setSending(true)
    try {
      const snapshotImages = anchors.flatMap((anchor, index) => {
        const rawLabel = (anchor.label ?? '').trim()
        const label = rawLabel === '' ? anchor.domPath : rawLabel
        const image = pendingImageOfSnapshot(anchor.snapshot, `#${String(index + 1)} ${label}.png`)
        return image === undefined ? [] : [image]
      })
      const merged = mergePendingImages([...images, ...snapshotImages], limits.maxImagesPerMessage)
      const accepted = await props.onSend(instruction.trim(), anchors, merged)
      if (!accepted) return
      setInstruction('')
      setAnchors([])
      setImages([])
      setProblem(null)
    } finally {
      setSending(false)
    }
  }

  const busy = running || sending

  return (
    <section
      className="studio-composer"
      data-testid="studio-anchor-composer"
      onPaste={(event) => {
        const files = event.clipboardData.files
        if (files.length === 0) return
        const picked = [...files]
        if (!picked.some(file => file.type.startsWith('image/'))) return
        event.preventDefault()
        void addImages(picked)
      }}
    >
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
              <div className="studio-anchor-main">
                <span className="studio-anchor-chip" data-testid="studio-anchor-chip" data-dom-path={anchor.domPath} title={label}>
                  <span className="studio-anchor-index">{`#${String(index + 1)}`}</span>
                  <span className="studio-anchor-name">{label}</span>
                </span>
                {anchor.snapshot === undefined ? null : (
                  <button
                    type="button"
                    className="studio-anchor-snapshot"
                    data-testid="studio-anchor-snapshot"
                    data-dom-path={anchor.domPath}
                    title={t('studio.anchorSnapshotRemove')}
                    aria-label={t('studio.anchorSnapshotRemove')}
                    onClick={() => {
                      setAnchors(current => current.map(item => (
                        item.domPath === anchor.domPath ? withoutSnapshot(item) : item
                      )))
                    }}
                  >
                    <img
                      className="studio-anchor-snapshot-thumb"
                      src={`data:${anchor.snapshot.mediaType};base64,${anchor.snapshot.dataBase64}`}
                      alt=""
                      aria-hidden="true"
                    />
                    <span className="studio-anchor-snapshot-note">{t('studio.anchorSnapshotAttached')}</span>
                  </button>
                )}
              </div>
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

      {images.length === 0 ? null : (
        <div className="studio-attach-strip" data-testid="studio-attach-strip">
          {images.map(image => (
            <span className="studio-image-chip" data-testid="studio-image-chip" key={image.id}>
              <img
                className="studio-image-thumb"
                src={`data:${image.mediaType};base64,${image.data}`}
                alt={t('studio.attachImageName', { name: image.name })}
              />
              <span className="studio-image-name" title={image.name}>{image.name}</span>
              <button
                type="button"
                className="studio-image-remove"
                data-testid="studio-image-remove"
                aria-label={t('studio.removeImage')}
                onClick={() => { setImages(current => current.filter(item => item.id !== image.id)) }}
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}
      {problem === null ? null : <p className="studio-notice" data-testid="studio-attach-problem">{problem}</p>}
      {props.notice}
      <input
        className="studio-instruction-input"
        data-testid="studio-instruction-input"
        value={instruction}
        placeholder={anchors.length === 0 ? t('studio.instructionPlaceholder') : t('studio.instructionPlaceholderSupplement')}
        aria-label={anchors.length === 0 ? t('studio.instructionPlaceholder') : t('studio.instructionPlaceholderSupplement')}
        onChange={(event) => { setInstruction(event.target.value) }}
      />
      {/* 唯一一张输入卡：输入、参考图、模型、思考、上下文与发送都收在这张卡里。 */}
      <div className="studio-composer-divider" />
      <div className="studio-composer-footer">
        <div className="studio-composer-controls">
          <input
            ref={imageInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            multiple
            className="studio-attach-input"
            data-testid="studio-attach-image-input"
            onChange={(event) => {
              const files = event.target.files === null ? [] : [...event.target.files]
              event.target.value = ''
              void addImages(files)
            }}
          />
          <button
            type="button"
            className="studio-attach-image"
            data-testid="studio-attach-image"
            data-tip={t('studio.attachImage')}
            aria-label={t('studio.attachImage')}
            title={t('studio.attachImageHint')}
            disabled={busy}
            onClick={() => { imageInputRef.current?.click() }}
          >
            <ImagePlus size={14} aria-hidden="true" />
          </button>
          {props.modelControls}
          {props.reasoningControls}
        </div>
        <div className="studio-composer-actions">
          {props.contextControls}
          <button
            type="button"
            className="studio-send-button"
            data-testid="studio-send-instruction"
            aria-label={sending ? t('studio.sending') : t('studio.sendInstruction')}
            title={sending ? t('studio.sending') : t('studio.sendInstruction')}
            disabled={busy || !canSend}
            onClick={() => { void send() }}
          >
            {sending
              ? <Loader2 size={14} aria-hidden="true" className="studio-send-spinner" />
              : <ArrowUp size={14} aria-hidden="true" />}
          </button>
        </div>
      </div>
    </section>
  )
}
