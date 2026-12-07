/** 资源库 AI 沉淀弹窗：输入态选中材料后原地切换为「活动会话」同款任务卡。 */

import { useState, type CSSProperties, type ClipboardEvent, type DragEvent, type JSX } from 'react'
import { useStore } from 'zustand'
import type { LcoderApi } from '@maniu/desktop/contract'
import { AlertTriangle, CheckCircle2, Circle, LayoutTemplate, Palette, X } from 'lucide-react'
import { translate, type MessageKey, type Translate } from '../locale.ts'
import {
  runResourceDistillSteps, type DistillStepRunArgs, type ResourceDistillCodeFile,
  type ResourceDistillImage, type ResourceDistillResult, type ResourceDistillStepId,
} from '../prototype/resource-distill.ts'
import {
  createResourceDistillStore, type DistillDetailEvent, type DistillStepRunner,
  type ResourceDistillStore, type ResourceDistillStoreState,
} from '../state/resource-distill-store.ts'

const zhText: Translate = (key, params) => translate('zh', key, params)

/** 主进程只读扫描回执在渲染端的最小结构。 */
interface ResourceCodeDir {
  readonly dirName: string
  readonly files: readonly ResourceDistillCodeFile[]
  readonly skippedCount: number
}

/** 默认目录扫描桥；新增 IPC 在宿主构建后由 preload 暴露。 */
function pickCodeDirFromHost(): Promise<ResourceCodeDir | null> {
  const host = window.lcoder as LcoderApi & {
    pickAndScanResourceCodeDir(): Promise<ResourceCodeDir | null>
  }
  return host.pickAndScanResourceCodeDir()
}

/** 弹窗属性；桥、store 与取词都可注入，便于组件单测。 */
export interface ResourceDistillModalProps {
  readonly t?: Translate | undefined
  /** 关闭弹窗；取消、收尾与完成时会调用。 */
  readonly onClose?: (() => void) | undefined
  /** 直接入库成功后的回执，由调用方负责刷新资源库。 */
  readonly onSaved?: ((result: ResourceDistillResult) => void) | undefined
  /** 任务 store；不传时用组件自己的一份，单测可直接渲染。 */
  readonly store?: ResourceDistillStore | undefined
  /** 目录扫描桥；缺省取主进程窄 IPC。 */
  readonly pickCodeDir?: (() => Promise<ResourceCodeDir | null>) | undefined
  /** 沉积引擎替身；缺省走真实会话与直存。 */
  readonly distill?: ((request: {
    readonly targets: { readonly style: boolean; readonly template: boolean }
    readonly codeFiles: readonly ResourceDistillCodeFile[]
    readonly images: readonly ResourceDistillImage[]
    readonly note?: string
  }) => Promise<ResourceDistillResult>) | undefined
  /** 点击「进入会话」后的跳转；主窗壳层接到会话聚焦动作。 */
  readonly onOpenSession?: ((sessionId: string) => void) | undefined
}

interface StepKeySet {
  readonly name: MessageKey
  readonly pending: MessageKey
  readonly running: MessageKey
  readonly done: MessageKey
  readonly stream?: MessageKey
}

/** 步骤文案键；模板字面量不参与 MessageKey 推导，这里逐项列出。 */
const STEP_KEYS: Readonly<Record<ResourceDistillStepId, StepKeySet>> = {
  scan: {
    name: 'resourceDistill.step.scan.name',
    pending: 'resourceDistill.step.scan.pending',
    running: 'resourceDistill.step.scan.running',
    done: 'resourceDistill.step.scan.done',
  },
  style: {
    name: 'resourceDistill.step.style.name',
    pending: 'resourceDistill.step.style.pending',
    running: 'resourceDistill.step.style.running',
    done: 'resourceDistill.step.style.done',
    stream: 'resourceDistill.step.style.stream',
  },
  template: {
    name: 'resourceDistill.step.template.name',
    pending: 'resourceDistill.step.template.pending',
    running: 'resourceDistill.step.template.running',
    done: 'resourceDistill.step.template.done',
    stream: 'resourceDistill.step.template.stream',
  },
  save: {
    name: 'resourceDistill.step.save.name',
    pending: 'resourceDistill.step.save.pending',
    running: 'resourceDistill.step.save.running',
    done: 'resourceDistill.step.save.done',
  },
}

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp'])
const CODE_EXTENSIONS = new Set(['.css', '.scss', '.less', '.html', '.htm', '.tsx', '.jsx', '.vue', '.svelte', '.ts', '.js'])
const MAX_IMAGES = 8

const backdropStyle: CSSProperties = {
  position: 'fixed', inset: 0, zIndex: 200,
  background: 'color-mix(in srgb, var(--muted) 32%, transparent)',
  display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20,
}
const modalStyle: CSSProperties = {
  width: 468, maxWidth: '100%', maxHeight: 'calc(100vh - 48px)', display: 'flex', flexDirection: 'column',
  overflow: 'hidden', borderRadius: 18, border: '1px solid var(--border)', background: 'var(--surface)',
  boxShadow: '0 24px 64px rgba(15, 23, 42, .2)',
}
const headStyle: CSSProperties = {
  padding: '16px 20px 14px', borderBottom: '1px solid var(--border)',
  display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10,
}
const headLeftStyle: CSSProperties = { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }
const titleStyle: CSSProperties = { fontSize: 15, fontWeight: 700, color: 'var(--default)' }
const headRightStyle: CSSProperties = { display: 'flex', alignItems: 'center', gap: 6 }
const countPillStyle: CSSProperties = {
  fontSize: 11, fontWeight: 700, fontVariantNumeric: 'tabular-nums', padding: '2px 8px',
  borderRadius: 999, background: 'color-mix(in srgb, var(--accent) 12%, var(--surface))', color: 'var(--accent)',
}
const countDoneStyle: CSSProperties = {
  background: 'color-mix(in srgb, var(--success) 15%, var(--surface))', color: 'var(--success)',
}
const countErrorStyle: CSSProperties = {
  background: 'color-mix(in srgb, var(--danger) 12%, var(--surface))', color: 'var(--danger)',
}
const linkStyle: CSSProperties = {
  border: 0, background: 'transparent', color: 'var(--accent)', cursor: 'pointer',
  fontSize: 12, fontWeight: 600, padding: '4px 6px', borderRadius: 7,
}
const elapsedStyle: CSSProperties = {
  fontSize: 12, color: 'var(--muted)', fontVariantNumeric: 'tabular-nums',
}
const iconBtnStyle: CSSProperties = {
  width: 26, height: 26, border: 0, borderRadius: 7, background: 'transparent',
  color: 'var(--muted)', cursor: 'pointer', display: 'inline-grid', placeItems: 'center', fontSize: 16,
}
const trackStyle: CSSProperties = { height: 2.5, width: '100%', background: 'var(--surface-secondary)' }
const fillStyle: CSSProperties = { height: '100%', background: 'var(--accent)', transition: 'width 260ms ease' }
const bodyStyle: CSSProperties = {
  padding: '16px 20px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 14,
}
const footStyle: CSSProperties = {
  padding: '13px 20px 16px', borderTop: '1px solid var(--border)', display: 'flex',
  alignItems: 'center', justifyContent: 'space-between', gap: 10,
}
const dropStyle: CSSProperties = {
  border: '1.5px dashed var(--border)', borderRadius: 12, padding: '20px 16px',
  background: 'var(--surface-secondary)', textAlign: 'center',
  display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10,
}
const dropTitleStyle: CSSProperties = { fontSize: 13, fontWeight: 600, color: 'var(--default)' }
const actionsStyle: CSSProperties = { display: 'flex', gap: 8 }
const ghostStyle: CSSProperties = {
  border: '1px solid var(--border)', borderRadius: 8, padding: '5px 11px', fontSize: 12,
  background: 'var(--surface)', color: 'var(--default)', cursor: 'pointer',
}
const chipListStyle: CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 6 }
const chipStyle: CSSProperties = {
  display: 'inline-flex', alignItems: 'center', gap: 6, maxWidth: '100%', padding: '6px 10px',
  borderRadius: 9, border: '1px solid var(--border)', background: 'var(--surface-secondary)',
  fontSize: 12.5, color: 'var(--default)',
}
const chipNameStyle: CSSProperties = { maxWidth: 190, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }
const chipMetaStyle: CSSProperties = { color: 'var(--muted)', fontSize: 11.5 }
const deleteStyle: CSSProperties = {
  border: 0, background: 'transparent', color: 'var(--muted)', cursor: 'pointer', fontSize: 14, lineHeight: 1,
}
const noteStyle: CSSProperties = {
  width: '100%', boxSizing: 'border-box', minHeight: 62, resize: 'none', padding: '10px 12px',
  borderRadius: 10, border: '1px solid var(--border)', background: 'var(--surface-secondary)',
  color: 'var(--default)', font: 'inherit', fontSize: 12.5,
}
const errorStyle: CSSProperties = {
  margin: 0, borderRadius: 8, padding: '8px 10px', fontSize: 12,
  background: 'color-mix(in srgb, var(--danger) 10%, var(--surface))', color: 'var(--danger)',
}
const targetListStyle: CSSProperties = { display: 'flex', gap: 8 }
const targetStyle: CSSProperties = {
  padding: '5px 11px', borderRadius: 8, border: '1px solid var(--border)',
  background: 'var(--surface)', color: 'var(--muted)', fontSize: 12, cursor: 'pointer',
  display: 'inline-flex', alignItems: 'center', gap: 6,
}
const targetActiveStyle: CSSProperties = {
  borderColor: 'var(--accent)',
  background: 'color-mix(in srgb, var(--accent) 12%, var(--surface))',
  color: 'var(--accent)', fontWeight: 600,
}
const footActionsStyle: CSSProperties = { display: 'flex', gap: 8 }
const primaryStyle: CSSProperties = {
  border: 0, borderRadius: 8, padding: '6px 13px', fontSize: 12, fontWeight: 600,
  background: 'var(--accent)', color: '#fff', cursor: 'pointer',
  display: 'inline-flex', alignItems: 'center', gap: 6,
}
const doneTextStyle: CSSProperties = {
  fontSize: 12, fontWeight: 600, color: 'var(--success)',
}
const stepListStyle: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 6 }
const stepRowStyle: CSSProperties = {
  display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '8px 6px', borderRadius: 12,
}
const stepLeftStyle: CSSProperties = { display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }
const squareStyle: CSSProperties = {
  width: 32, height: 32, borderRadius: 10, flexShrink: 0, display: 'inline-grid', placeItems: 'center',
}
const squareStyles: Readonly<Record<string, CSSProperties>> = {
  done: { background: 'color-mix(in srgb, var(--success) 15%, var(--surface))', color: 'var(--success)' },
  running: { background: 'color-mix(in srgb, var(--accent) 12%, var(--surface))', color: 'var(--accent)' },
  pending: { background: 'var(--surface-secondary)', color: 'var(--muted)' },
  error: { background: 'color-mix(in srgb, var(--danger) 12%, var(--surface))', color: 'var(--danger)' },
}
const stepTitleStyle: CSSProperties = { fontSize: 13.5, fontWeight: 700, color: 'var(--default)' }
const stepPendingTitleStyle: CSSProperties = { color: 'var(--muted)', fontWeight: 600 }
const stepDetailStyle: CSSProperties = { fontSize: 12, color: 'var(--muted)', marginTop: 2 }
const stepErrorDetailStyle: CSSProperties = { color: 'var(--danger)' }
const statusPillStyle: CSSProperties = {
  padding: '3px 9px', borderRadius: 999, fontSize: 11.5, fontWeight: 600, flexShrink: 0, whiteSpace: 'nowrap',
}
const spinnerStyle: CSSProperties = {
  width: 15, height: 15, borderRadius: 999,
  border: '2px solid color-mix(in srgb, var(--accent) 25%, transparent)', borderTopColor: 'var(--accent)',
  animation: 'proto-lib-spin 750ms linear infinite',
}

/** 只把受支持的图片类型交给沉淀引擎。 */
function imageMediaTypeOf(type: string): 'image/png' | 'image/jpeg' | 'image/webp' | undefined {
  if (type === 'image/png' || type === 'image/jpeg' || type === 'image/webp') return type
  return undefined
}

/** 把拖入或粘贴的图片转成可下发附件。 */
function readImage(file: File): Promise<ResourceDistillImage> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const dataUrl = String(reader.result ?? '')
      const comma = dataUrl.indexOf(',')
      const mediaType = imageMediaTypeOf(file.type)
      if (mediaType === undefined) {
        reject(new Error('unsupported image type'))
        return
      }
      resolve({ name: file.name, mediaType, data: comma >= 0 ? dataUrl.slice(comma + 1) : '' })
    }
    reader.onerror = () => { reject(new Error('image read failed')) }
    reader.readAsDataURL(file)
  })
}

/**
 * 弹窗入口：壳层传入共享 store 时按 store 的开关显示，单测直渲时始终可见。
 * @param props - 取词、回调与可选宿主桥替身。
 * @returns 弹窗节点或空片段。
 */
export function ResourceDistillModal(props: ResourceDistillModalProps): JSX.Element {
  const [localStore] = useState(() => createResourceDistillStore())
  const store = props.store ?? localStore
  const state = useStore(store, current => current)
  if (props.store !== undefined && !state.modalOpen) return <></>
  return <ResourceDistillModalBody {...props} store={store} state={state} />
}

interface BodyProps extends ResourceDistillModalProps {
  readonly store: ResourceDistillStore
  readonly state: ResourceDistillStoreState
}

/**
 * 弹窗主体：输入态收材料，进度态渲染 1:1 任务卡；所有状态流转交给 store。
 * @param props - 取词、store 与回调。
 * @returns 当前模式的弹窗内容。
 */
function ResourceDistillModalBody(props: BodyProps): JSX.Element {
  const { store, state, onClose } = props
  const t = props.t ?? zhText
  const [images, setImages] = useState<readonly ResourceDistillImage[]>([])
  const [directory, setDirectory] = useState<ResourceCodeDir | null>(null)
  const [looseCode, setLooseCode] = useState<readonly ResourceDistillCodeFile[]>([])
  const [note, setNote] = useState('')
  const [pickStyle, setPickStyle] = useState(true)
  const [pickTemplate, setPickTemplate] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [hovered, setHovered] = useState(false)

  const codeFiles = [...(directory?.files ?? []), ...looseCode]
  const chipsCount = images.length + codeFiles.length
  const done = state.steps.filter(step => step.status === 'done').length
  const total = state.steps.length
  const failed = state.steps.some(step => step.status === 'error')
  const allDone = total > 0 && done === total
  const running = state.steps.some(step => step.status === 'running')

  const describe = (event: DistillDetailEvent): string => {
    switch (event.type) {
      case 'pending': return t(STEP_KEYS[event.step].pending)
      case 'step': return t(event.status === 'done'
        ? STEP_KEYS[event.step].done
        : STEP_KEYS[event.step].running)
      case 'stream': {
        const key = STEP_KEYS[event.step].stream
        return key === undefined ? t(STEP_KEYS[event.step].running) : t(key, { chars: event.chars })
      }
      case 'session': return t('resourceDistill.step.scan.done')
      case 'saved': return t('resourceDistill.step.save.done')
      case 'failure': return t('resourceDistill.step.failure', { detail: event.message })
      case 'cancel': return t('resourceDistill.step.cancel')
      case 'retry': return t('resourceDistill.step.retry')
      case 'started': return t('resourceDistill.step.scan.running')
    }
  }

  const runnerFor = (): DistillStepRunner => {
    const legacy = props.distill
    if (legacy === undefined) {
      return async (args: DistillStepRunArgs) => runResourceDistillSteps({
        targets: args.request.targets,
        codeFiles: args.request.codeFiles,
        images: args.request.images,
        ...(args.request.note === undefined ? {} : { note: args.request.note }),
      }, {
        ...(args.bridge === undefined ? {} : { bridge: args.bridge }),
        sourceLabel: args.sourceLabel,
        ...(args.resume === undefined ? {} : { resume: args.resume }),
        signal: args.signal,
        onEvent: args.onEvent,
      })
    }
    return async (args: DistillStepRunArgs) => {
      if (args.signal.aborted) throw new Error('aborted')
      const result = await legacy({
        targets: args.request.targets,
        codeFiles: args.request.codeFiles,
        images: args.request.images,
        ...(args.request.note === undefined ? {} : { note: args.request.note }),
      })
      const sessionId = args.resume?.sessionId ?? 'session-distill-local'
      args.onEvent({ type: 'session', sessionId })
      if (args.request.targets.style) args.onEvent({ type: 'step', step: 'style', status: 'done' })
      if (args.request.targets.template) args.onEvent({ type: 'step', step: 'template', status: 'done' })
      args.onEvent({ type: 'step', step: 'save', status: 'done' })
      args.onEvent({ type: 'saved', libraryId: result.libraryId, templateId: result.templateId })
      return { ...result, sessionId }
    }
  }

  const addFiles = async (files: readonly File[]): Promise<void> => {
    const code: ResourceDistillCodeFile[] = []
    const nextImages: ResourceDistillImage[] = []
    let imageLimitHit = false
    for (const file of files) {
      if (IMAGE_TYPES.has(file.type)) {
        if (images.length + nextImages.length >= MAX_IMAGES) {
          imageLimitHit = true
          continue
        }
        nextImages.push(await readImage(file))
        continue
      }
      const extension = file.name.slice(file.name.lastIndexOf('.')).toLowerCase()
      if (!CODE_EXTENSIONS.has(extension)) continue
      code.push({ relativePath: file.name, content: await file.text() })
    }
    if (nextImages.length > 0) setImages(current => [...current, ...nextImages].slice(0, MAX_IMAGES))
    if (code.length > 0) setLooseCode(current => [...current, ...code])
    setError(imageLimitHit ? t('resourceDistill.imageLimit') : null)
  }

  const pickCode = async (): Promise<void> => {
    const picked = await (props.pickCodeDir ?? pickCodeDirFromHost)()
    if (picked === null) return
    setDirectory(picked)
    setError(null)
  }

  const save = (): void => {
    if (chipsCount === 0 || running) return
    setError(null)
    const request = {
      targets: { style: pickStyle, template: pickTemplate },
      codeFiles,
      images,
      ...(note.trim() === '' ? {} : { note }),
    }
    void store.getState().start({
      sourceLabel: directory?.dirName ?? t('resourceDistill.sourceFiles'),
      request,
      run: runnerFor(),
      describe,
      ...(props.onSaved === undefined ? {} : { onSaved: props.onSaved }),
    })
  }

  const openSession = (sessionId: string): void => {
    store.getState().closeModal()
    props.onOpenSession?.(sessionId)
  }
  const onPaste = (event: ClipboardEvent<HTMLDivElement>): void => {
    const files = Array.from(event.clipboardData.files)
    if (files.length > 0) {
      event.preventDefault()
      void addFiles(files)
    }
  }
  const onDrop = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault()
    setHovered(false)
    void addFiles(Array.from(event.dataTransfer.files))
  }

  const progressPct = allDone
    ? 100
    : Math.max(8, Math.round(((done + (running ? 0.45 : 0)) / Math.max(1, total)) * 100))
  const barStyle: CSSProperties = {
    ...fillStyle,
    width: `${String(progressPct)}%`,
    ...(allDone ? { background: 'var(--success)' } : failed ? { background: 'var(--danger)' } : {}),
  }

  return (
    <div
      style={backdropStyle}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          store.getState().closeModal()
          onClose?.()
        }
      }}
    >
      <div role="dialog" aria-modal="true" aria-label={t('resourceDistill.title')} data-testid="resource-distill-modal" style={modalStyle}>
        <header style={headStyle}>
          <div style={headLeftStyle}>
            <strong style={titleStyle}>
              {state.mode === 'progress'
                ? t('resourceDistill.progressTitle', { label: state.sourceLabel })
                : t('resourceDistill.title')}
            </strong>
            {state.mode === 'progress' && (
              <span
                data-testid="resource-distill-count"
                style={{ ...countPillStyle, ...(allDone ? countDoneStyle : failed ? countErrorStyle : {}) }}
              >
                {`${String(done)} / ${String(total)}`}
              </span>
            )}
          </div>
          <div style={headRightStyle}>
            {state.mode === 'progress' && state.sessionId !== null && state.sessionId !== '' && (
              <button
                type="button" className="button" data-testid="resource-distill-session" style={linkStyle}
                onClick={() => { openSession(state.sessionId ?? '') }}
              >
                {t('resourceDistill.openSession')}
              </button>
            )}
            {state.mode === 'progress' && (
              <span data-testid="resource-distill-elapsed" style={elapsedStyle}>{`${String(state.elapsedSeconds)}s`}</span>
            )}
            <button
              type="button" className="button" data-testid="resource-distill-close" style={iconBtnStyle}
              aria-label={t('resourceDistill.close')}
              onClick={() => {
                if (state.mode === 'progress') store.getState().closeModal()
                else {
                  store.getState().closeModal()
                  onClose?.()
                }
              }}
            >
              <X size={17} aria-hidden="true" />
            </button>
          </div>
        </header>
        {state.mode === 'progress' && (
          <div style={trackStyle}>
            <div style={barStyle} />
          </div>
        )}
        {state.mode === 'form' ? (
          <>
            <div style={bodyStyle}>
              <div
                data-testid="resource-distill-dropzone"
                style={{ ...dropStyle, borderColor: hovered ? 'var(--accent)' : 'var(--border)' }}
                onPaste={onPaste} onDrop={onDrop}
                onDragOver={(event) => { event.preventDefault(); setHovered(true) }}
                onDragLeave={() => { setHovered(false) }}
              >
                <strong style={dropTitleStyle}>{t('resourceDistill.dropTitle')}</strong>
                <div style={actionsStyle}>
                  <label className="button" data-testid="resource-distill-image-label" style={ghostStyle}>
                    {t('resourceDistill.uploadImage')}
                    <input
                      type="file" accept="image/png,image/jpeg,image/webp" multiple hidden
                      data-testid="resource-distill-image-input"
                      onChange={(event) => {
                        const files = Array.from(event.target.files ?? [])
                        event.target.value = ''
                        if (files.length > 0) void addFiles(files)
                      }}
                    />
                  </label>
                  <button
                    type="button" className="button" data-testid="resource-distill-pick-code" style={ghostStyle}
                    onClick={() => { void pickCode() }}
                  >
                    {t('resourceDistill.pickCode')}
                  </button>
                </div>
              </div>
              {(directory !== null || images.length > 0 || looseCode.length > 0) && (
                <div data-testid="resource-distill-chips" style={chipListStyle}>
                  {directory !== null && (
                    <span key="directory" style={chipStyle} data-testid="resource-distill-dir-chip">
                      <span>📁</span>
                      <span style={chipNameStyle}>{directory.dirName}</span>
                      <span style={chipMetaStyle}>
                        {`· ${t('resourceDistill.fileCount', { count: directory.files.length })}`}
                      </span>
                      <button
                        type="button" className="button" style={deleteStyle}
                        aria-label={t('resourceDistill.remove')}
                        data-testid="resource-distill-dir-remove"
                        onClick={() => { setDirectory(null) }}
                      >
                        ×
                      </button>
                    </span>
                  )}
                  {images.map(image => (
                    <span key={`image:${image.name}`} style={chipStyle} data-testid="resource-distill-chip">
                      <span>🖼</span>
                      <span style={chipNameStyle}>{image.name}</span>
                      <button
                        type="button" className="button" style={deleteStyle}
                        aria-label={t('resourceDistill.remove')}
                        data-testid="resource-distill-chip-remove"
                        onClick={() => { setImages(current => current.filter(item => item.name !== image.name)) }}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                  {looseCode.map(file => (
                    <span key={`code:${file.relativePath}`} style={chipStyle} data-testid="resource-distill-chip">
                      <span>📄</span>
                      <span style={chipNameStyle}>{file.relativePath}</span>
                      <button
                        type="button" className="button" style={deleteStyle}
                        aria-label={t('resourceDistill.remove')}
                        data-testid="resource-distill-chip-remove"
                        onClick={() => {
                          setLooseCode(current => current.filter(item => item.relativePath !== file.relativePath))
                        }}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}
              <textarea
                data-testid="resource-distill-note" rows={3} value={note} placeholder={t('resourceDistill.notePlaceholder')}
                style={noteStyle} onChange={(event) => { setNote(event.target.value) }}
              />
              {error !== null && (
                <p role="alert" data-testid="resource-distill-error" style={errorStyle}>{error}</p>
              )}
            </div>
            <footer style={footStyle}>
              <div role="group" aria-label={t('resourceDistill.targetAria')} style={targetListStyle}>
                <button
                  type="button" className="button" data-testid="resource-distill-target-style" aria-pressed={pickStyle}
                  style={{ ...targetStyle, ...(pickStyle ? targetActiveStyle : {}) }}
                  onClick={() => { if (pickStyle && !pickTemplate) return; setPickStyle(current => !current) }}
                >
                  <Palette size={14} aria-hidden="true" />
                  {t('resourceDistill.targetStyle')}
                </button>
                <button
                  type="button" className="button" data-testid="resource-distill-target-template" aria-pressed={pickTemplate}
                  style={{ ...targetStyle, ...(pickTemplate ? targetActiveStyle : {}) }}
                  onClick={() => { if (pickTemplate && !pickStyle) return; setPickTemplate(current => !current) }}
                >
                  <LayoutTemplate size={14} aria-hidden="true" />
                  {t('resourceDistill.targetTemplate')}
                </button>
              </div>
              <div style={footActionsStyle}>
                <button type="button" className="button" data-testid="resource-distill-cancel" style={ghostStyle}
                  onClick={() => { store.getState().closeModal(); onClose?.() }}
                >
                  {t('resourceDistill.cancel')}
                </button>
                <button
                  type="button" className="button" data-testid="resource-distill-save"
                  style={{ ...primaryStyle, opacity: chipsCount === 0 ? 0.45 : 1 }}
                  disabled={chipsCount === 0} onClick={save}
                >
                  {t('resourceDistill.save')}
                </button>
              </div>
            </footer>
          </>
        ) : (
          <>
            <div data-testid="resource-distill-progress" style={bodyStyle}>
              <div style={stepListStyle}>
                {state.steps.map((step) => {
                  const keys = STEP_KEYS[step.id]
                  return (
                    <div
                      key={step.id} data-testid="resource-distill-step" data-step={step.id} data-status={step.status}
                      style={stepRowStyle}
                    >
                      <div style={stepLeftStyle}>
                        <span style={{ ...squareStyle, ...squareStyles[step.status] }} aria-hidden="true">
                          {step.status === 'done'
                            ? <CheckCircle2 size={16} />
                            : step.status === 'running'
                              ? <span style={spinnerStyle} />
                              : step.status === 'error'
                                ? <AlertTriangle size={16} />
                                : <Circle size={15} />}
                        </span>
                        <div style={{ minWidth: 0 }}>
                          <div style={{
                            ...stepTitleStyle,
                            ...(step.status === 'pending' ? stepPendingTitleStyle : {}),
                          }}>{t(keys.name)}</div>
                          <div style={{
                            ...stepDetailStyle,
                            ...(step.status === 'error' ? stepErrorDetailStyle : {}),
                          }}>{step.detail}</div>
                        </div>
                      </div>
                      <span style={{
                        ...statusPillStyle,
                        ...squareStyles[step.status === 'error' ? 'error'
                          : step.status === 'done' ? 'done'
                            : step.status === 'running' ? 'running' : 'pending'],
                      }}>
                        {t(step.status === 'done' ? 'resourceDistill.statusDone'
                          : step.status === 'running' ? 'resourceDistill.statusRunning'
                            : step.status === 'error' ? 'resourceDistill.statusError'
                              : 'resourceDistill.statusPending')}
                      </span>
                    </div>
                  )
                })}
              </div>
            </div>
            <footer style={footStyle}>
              {failed ? (
                <>
                  <button
                    type="button" className="button" data-testid="resource-distill-background" style={ghostStyle}
                    onClick={() => { store.getState().closeModal() }}
                  >
                    {t('resourceDistill.background')}
                  </button>
                  <div style={footActionsStyle}>
                    <button
                      type="button" className="button" data-testid="resource-distill-done-close" style={ghostStyle}
                      onClick={() => { store.getState().finishAndReset(); onClose?.() }}
                    >
                      {t('resourceDistill.close')}
                    </button>
                    <button
                      type="button" className="button" data-testid="resource-distill-retry" style={primaryStyle}
                      onClick={() => { void store.getState().retryFailed() }}
                    >
                      {t('resourceDistill.retryFailed')}
                    </button>
                  </div>
                </>
              ) : allDone ? (
                <>
                  <span data-testid="resource-distill-all-done" style={doneTextStyle}>{t('resourceDistill.allDone')}</span>
                  <button
                    type="button" className="button" data-testid="resource-distill-finish" style={primaryStyle}
                    onClick={() => { store.getState().finishAndReset(); onClose?.() }}
                  >
                    {t('resourceDistill.finish')}
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button" className="button" data-testid="resource-distill-abort" style={ghostStyle}
                    onClick={() => { store.getState().abort(); onClose?.() }}
                  >
                    {t('resourceDistill.abortTask')}
                  </button>
                  <button
                    type="button" className="button" data-testid="resource-distill-background" style={primaryStyle}
                    onClick={() => { store.getState().closeModal() }}
                  >
                    {t('resourceDistill.background')}
                  </button>
                </>
              )}
            </footer>
          </>
        )}
      </div>
    </div>
  )
}
