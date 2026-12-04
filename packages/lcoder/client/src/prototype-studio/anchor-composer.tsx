/**
 * 协作流输入区：点选锚点胶囊、逐锚点修改要求与修改指令发送。
 * 只经宿主桥接读写画布状态，不直接操作任何文件。
 */

import { useEffect, useRef, useState } from 'react'
import type { JSX, KeyboardEvent, ReactNode } from 'react'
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

/** 模板页 section 的 DOM 路径前缀；用它从跨页点选里反查真实页面。 */
const PAGE_SECTION_PATTERN = /section\[data-tpl-page-id="([^"]+)"\]/

/**
 * 从上报的 DOM 路径里取模板页 id；普通原型没有该前缀时返回空串。
 * @param domPath - preload 上报的 DOM 路径。
 * @returns 模板页 id 或空串。
 */
export function pageIdOfDomPath(domPath: string): string {
  return PAGE_SECTION_PATTERN.exec(domPath)?.[1] ?? ''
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
  /** 多页模板的全部页面；跨页点选时按 DOM 路径里的页 id 反查真实页名。 */
  readonly pages?: readonly AnchorComposerPage[] | undefined
  /** 点批注卡片上的页面胶囊切回对应页。 */
  readonly onJumpToPage?: ((pageId: string) => void) | undefined
  /** 点胶囊或页名小标时在画布上居中定位并闪烁该锚点。 */
  readonly onFocusAnchor?: ((domPath: string, pageId?: string) => void) | undefined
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
  const instructionRef = useRef<HTMLTextAreaElement | null>(null)
  const pageRef = useRef(props.page)
  pageRef.current = props.page
  const pagesRef = useRef(props.pages)
  pagesRef.current = props.pages
  const notifyAnchors = props.onAnchorsChange
  const limits = props.limits ?? CHAT_FALLBACK_IMAGE_LIMITS

  useEffect(() => {
    const unsubscribe = bridge?.onPrototypeSelection?.((info) => {
      // 画布总览里跨页点选时，路径自带真实页 id：优先按它反查页名，
      // 只有普通原型（没有模板页前缀）才退回画布当前激活页。
      const pageId = pageIdOfDomPath(info.domPath)
      if (pageId !== '') {
        const known = pagesRef.current?.find(page => page.id === pageId)
        setAnchors(current => appendAnchor(current, {
          ...info,
          pageId,
          ...(known === undefined ? {} : { pageName: known.name }),
        }))
        return
      }
      const page = pageRef.current
      setAnchors(current => appendAnchor(current, page === undefined
        ? info
        : { ...info, pageId: page.id, pageName: page.name }))
    })
    return () => { unsubscribe?.() }
  }, [bridge])

  useEffect(() => {
    notifyAnchors?.(anchors)
    // 画布按同一顺序常驻绘制 #N 标号；增删清空与发送后都同步一次。
    void bridge?.syncSelectedAnchors?.(anchors.map((anchor, index) => ({
      domPath: anchor.domPath,
      index: index + 1,
    })))
  }, [anchors, notifyAnchors, bridge])

  // 页面被删掉后，它名下的批注没有归属页，随页面一起清掉。
  const droppedPageId = props.droppedPageId
  useEffect(() => {
    if (droppedPageId === undefined || droppedPageId === '') return
    setAnchors(current => current.filter(anchor => anchor.pageId !== droppedPageId))
  }, [droppedPageId])

  const canSend = instruction.trim() !== '' || images.length > 0

  /** 点胶囊把锚点编号插入唯一主输入框；已有内容且不以换行结尾时另起一行。 */
  const insertAnchorToken = (index: number): void => {
    const token = `#${String(index + 1)} `
    setInstruction(current => (current === ''
      ? token
      : `${current}${current.endsWith('\n') ? '' : '\n'}${token}`))
    instructionRef.current?.focus()
  }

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
  // 最新锚点带来同类数量；还没全部选上时给一颗一键「选中同类」。
  const latestAnchor = anchors[anchors.length - 1]
  const similarCount = latestAnchor?.similarCount ?? 0
  const canSelectSimilar = latestAnchor !== undefined && similarCount >= 2 && anchors.length < similarCount

  /**
   * 主输入框的 Enter 发送：与发送按钮共用同一套参考图、锚点、失败与草稿清理逻辑。
   * Shift+Enter 与输入法组字保留原生行为；忙碌或不可发送时吞掉回车，不换行也不清草稿。
   * @param event - 主输入框的按键事件。
   */
  const handleInstructionKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key !== 'Enter') return
    // 输入法组字中的回车是确认候选词，既不能拦也不能发。
    // oxlint-disable-next-line typescript/no-deprecated -- 部分输入法只给遗留的 keyCode 229，只能读它。
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    // 带修饰键的回车不是发送动作：Shift 换行，Alt/Ctrl/Meta 留给宿主快捷键。
    if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return
    event.preventDefault()
    // 按住回车连发只算一次；运行中、发送中与按钮同样不可发送，草稿原样保留。
    if (event.repeat || busy || !canSend) return
    void send()
  }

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
      {anchors.length === 0 ? null : (
        <div className="studio-anchor-list" data-testid="studio-anchor-list">
          {anchors.map((anchor, index) => {
            const label = anchor.label === undefined || anchor.label === '' ? anchor.domPath : anchor.label
            const pageName = anchor.pageName ?? ''
            const pageId = anchor.pageId ?? ''
            return (
              <span className="studio-anchor-group" key={anchor.domPath}>
                {pageName === '' ? null : (
                  <button
                    type="button"
                    className="studio-anchor-page"
                    data-testid="studio-anchor-page"
                    data-page-id={pageId}
                    title={t('studio.anchorPageChip', { name: pageName })}
                    onClick={() => {
                      if (props.onFocusAnchor !== undefined) props.onFocusAnchor(anchor.domPath, pageId === '' ? undefined : pageId)
                      else if (pageId !== '') props.onJumpToPage?.(pageId)
                    }}
                  >
                    {pageName}
                  </button>
                )}
                <span
                  className="studio-anchor-chip"
                  data-testid="studio-anchor-chip"
                  data-dom-path={anchor.domPath}
                  title={label}
                  role="button"
                  tabIndex={0}
                  onMouseEnter={() => { void bridge?.setHoveredAnchor?.(anchor.domPath) }}
                  onMouseLeave={() => { void bridge?.setHoveredAnchor?.(null) }}
                  onClick={() => {
                    insertAnchorToken(index)
                    props.onFocusAnchor?.(anchor.domPath, pageId === '' ? undefined : pageId)
                  }}
                  onKeyDown={(event) => {
                    if (event.key !== 'Enter' && event.key !== ' ') return
                    event.preventDefault()
                    insertAnchorToken(index)
                    props.onFocusAnchor?.(anchor.domPath, pageId === '' ? undefined : pageId)
                  }}
                >
                  <span className="studio-anchor-index">{`#${String(index + 1)}`}</span>
                  <span className="studio-anchor-name">{label}</span>
                  {anchor.snapshot === undefined ? null : (
                    <span className="studio-anchor-preview" data-testid="studio-anchor-preview" aria-hidden="true">
                      <img
                        className="studio-anchor-preview-img"
                        src={`data:${anchor.snapshot.mediaType};base64,${anchor.snapshot.dataBase64}`}
                        alt=""
                      />
                      <span className="studio-anchor-preview-caption">{`#${String(index + 1)} ${label}`}</span>
                    </span>
                  )}
                  <button
                    type="button"
                    className="studio-anchor-remove"
                    data-testid="studio-anchor-remove"
                    aria-label={t('studio.removeAnchor')}
                    onClick={(event) => {
                      event.stopPropagation()
                      setAnchors(current => current.filter(item => item.domPath !== anchor.domPath))
                    }}
                  >
                    ×
                  </button>
                </span>
              </span>
            )
          })}
          {canSelectSimilar && (
            <button
              type="button"
              className="studio-select-similar"
              data-testid="studio-select-similar"
              disabled={busy}
              onClick={() => {
                void bridge?.selectSimilarAnchors?.(latestAnchor.domPath)
              }}
            >
              {t('studio.selectSimilar', { count: similarCount })}
            </button>
          )}
          <button
            type="button"
            className="studio-anchors-clear"
            data-testid="studio-anchors-clear"
            disabled={busy}
            onClick={() => { setAnchors([]) }}
          >
            {t('studio.clearAnchors')}
          </button>
        </div>
      )}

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
      <textarea
        ref={instructionRef}
        className="studio-instruction-input"
        data-testid="studio-instruction-input"
        value={instruction}
        rows={2}
        placeholder={t('studio.instructionPlaceholder')}
        aria-label={t('studio.instructionPlaceholder')}
        aria-describedby="studio-instruction-keyboard-hint"
        onChange={(event) => { setInstruction(event.target.value) }}
        onKeyDown={handleInstructionKeyDown}
      />
      <p
        className="studio-instruction-hint"
        id="studio-instruction-keyboard-hint"
        data-testid="studio-instruction-keyboard-hint"
        style={{ color: 'var(--muted)' }}
      >
        {t('studio.instructionKeyboardHint')}
      </p>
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
