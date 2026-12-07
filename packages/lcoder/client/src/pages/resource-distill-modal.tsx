/** 资源库 AI 沉淀弹窗：448px 单栏，材料拖放与双目标开关，沉淀完成直接入库。 */

import { useState, type CSSProperties, type ClipboardEvent, type DragEvent, type JSX } from 'react'
import type { LcoderApi } from '@maniu/desktop/contract'
import { LayoutTemplate, Palette, X } from 'lucide-react'
import type { Translate } from '../locale.ts'
import { translate } from '../locale.ts'
import {
  runResourceDistill, type ResourceDistillCodeFile, type ResourceDistillImage, type ResourceDistillResult,
} from '../prototype/resource-distill.ts'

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

/** 弹窗属性；桥与取词都可注入，便于组件单测。 */
export interface ResourceDistillModalProps {
  readonly t?: Translate | undefined
  /** 关闭弹窗；取消、关闭与保存成功后都会调用。 */
  readonly onClose: () => void
  /** 直接入库成功后的回执，由资源库页负责选中新资源并轻提示。 */
  readonly onSaved: (result: ResourceDistillResult) => void
  /** 目录扫描桥；缺省取主进程窄 IPC。 */
  readonly pickCodeDir?: (() => Promise<ResourceCodeDir | null>) | undefined
  /** 沉淀引擎；缺省走真实会话与直存。 */
  readonly distill?: ((request: {
    readonly targets: { readonly style: boolean; readonly template: boolean }
    readonly codeFiles: readonly ResourceDistillCodeFile[]
    readonly images: readonly ResourceDistillImage[]
    readonly note?: string
  }) => Promise<ResourceDistillResult>) | undefined
}

interface Chip {
  readonly id: string
  readonly name: string
  readonly kind: 'image' | 'code'
}

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp'])

/** 只把受支持的图片类型交给沉淀引擎。 */
function imageMediaTypeOf(type: string): 'image/png' | 'image/jpeg' | 'image/webp' | undefined {
  if (type === 'image/png' || type === 'image/jpeg' || type === 'image/webp') return type
  return undefined
}
const CODE_EXTENSIONS = new Set(['.css', '.scss', '.less', '.html', '.htm', '.tsx', '.jsx', '.vue', '.svelte', '.ts', '.js'])
const MAX_IMAGES = 8

const backdropStyle: CSSProperties = {
  position: 'fixed', inset: 0, zIndex: 200, background: 'rgba(15, 23, 42, .42)',
  display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20,
}
const modalStyle: CSSProperties = {
  width: 448, maxWidth: '100%', maxHeight: 'calc(100vh - 48px)', display: 'flex', flexDirection: 'column',
  overflow: 'hidden', borderRadius: 16, border: '1px solid var(--border)', background: 'var(--surface, #ffffff)',
  boxShadow: '0 24px 64px rgba(15, 23, 42, .2)',
}
const headStyle: CSSProperties = {
  padding: '16px 20px 14px', borderBottom: '1px solid var(--border)',
  display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12,
}
const titleStyle: CSSProperties = { fontSize: 15, fontWeight: 700 }
const bodyStyle: CSSProperties = {
  padding: '18px 20px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 14,
}
const dropStyle: CSSProperties = {
  border: '1.5px dashed var(--border)', borderRadius: 12, padding: '22px 16px',
  background: 'var(--surface-secondary, var(--default))', textAlign: 'center', display: 'flex', flexDirection: 'column',
  alignItems: 'center', gap: 12,
}
const dropTitleStyle: CSSProperties = { fontSize: 13, fontWeight: 600 }
const actionsStyle: CSSProperties = { display: 'flex', gap: 8 }
const ghostStyle: CSSProperties = {
  border: '1px solid var(--border)', borderRadius: 8, padding: '6px 12px', fontSize: 12.5,
  background: 'var(--surface, #ffffff)', color: 'inherit', cursor: 'pointer',
}
const chipListStyle: CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 6 }
const chipStyle: CSSProperties = {
  display: 'inline-flex', alignItems: 'center', gap: 6, maxWidth: '100%', padding: '4px 8px',
  borderRadius: 7, border: '1px solid var(--border)', background: 'var(--surface-secondary, var(--default))',
  fontSize: 12, color: 'var(--fg-secondary)',
}
const chipNameStyle: CSSProperties = { maxWidth: 160, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }
const deleteStyle: CSSProperties = {
  border: 0, background: 'transparent', color: 'var(--muted)', cursor: 'pointer', fontSize: 14, lineHeight: 1,
}
const noteStyle: CSSProperties = {
  width: '100%', boxSizing: 'border-box', borderRadius: 10, border: '1px solid var(--border)',
  background: 'var(--surface-secondary, var(--default))', color: 'inherit', fontSize: 13, padding: '10px 12px',
  fontFamily: 'inherit', resize: 'none',
}
const errorStyle: CSSProperties = {
  margin: 0, borderRadius: 8, padding: '8px 10px', fontSize: 12,
  background: 'var(--surface-secondary, var(--default))', color: 'var(--danger, #dc2626)',
}
const footStyle: CSSProperties = {
  padding: '12px 20px 16px', borderTop: '1px solid var(--border)', display: 'flex',
  alignItems: 'center', justifyContent: 'space-between', gap: 12,
}
const targetListStyle: CSSProperties = { display: 'flex', alignItems: 'center', gap: 6 }
const targetStyle: CSSProperties = {
  height: 32, padding: '0 10px', borderRadius: 8, border: '1px solid var(--border)',
  background: 'var(--surface-secondary, var(--default))', display: 'inline-flex', alignItems: 'center', gap: 6,
  fontSize: 12, cursor: 'pointer',
}
const activeTargetStyle: CSSProperties = {
  background: 'var(--accent-soft)', borderColor: 'var(--accent)', color: 'var(--accent)', fontWeight: 600,
}
const footActionsStyle: CSSProperties = { display: 'flex', alignItems: 'center', gap: 8 }
const primaryStyle: CSSProperties = {
  border: 0, borderRadius: 8, padding: '7px 16px', fontSize: 12.5, fontWeight: 600,
  background: 'var(--accent)', color: '#fff', cursor: 'pointer',
  display: 'inline-flex', alignItems: 'center', gap: 6,
}
const spinnerStyle: CSSProperties = {
  width: 13, height: 13, borderRadius: 999, border: '2px solid rgba(255, 255, 255, .35)',
  borderTopColor: '#fff', animation: 'proto-lib-spin 900ms linear infinite',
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
 * 极简单栏沉淀弹窗。
 * @param props - 取词、关闭与成功回执，以及可选的宿主桥替身。
 * @returns 弹窗节点；只在父组件决定打开时渲染。
 */
export function ResourceDistillModal(props: ResourceDistillModalProps): JSX.Element {
  const t = props.t ?? zhText
  const [images, setImages] = useState<readonly ResourceDistillImage[]>([])
  const [codeFiles, setCodeFiles] = useState<readonly ResourceDistillCodeFile[]>([])
  const [note, setNote] = useState('')
  const [pickStyle, setPickStyle] = useState(true)
  const [pickTemplate, setPickTemplate] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [hovered, setHovered] = useState(false)

  const chips: readonly Chip[] = [
    ...images.map(image => ({ id: `image:${image.name}`, name: image.name, kind: 'image' as const })),
    ...codeFiles.map(file => ({ id: `code:${file.relativePath}`, name: file.relativePath, kind: 'code' as const })),
  ]

  /** 从文件列表里挑图片与白名单源码，图片最多 8 张。 */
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
    if (code.length > 0) setCodeFiles(current => [...current, ...code])
    setError(imageLimitHit ? t('resourceDistill.imageLimit') : null)
  }

  const pickCode = async (): Promise<void> => {
    const picked = await (props.pickCodeDir ?? pickCodeDirFromHost)()
    if (picked === null) return
    setCodeFiles(current => [...current, ...picked.files])
    setError(null)
  }

  const save = async (): Promise<void> => {
    if (saving || chips.length === 0) return
    setSaving(true)
    setError(null)
    try {
      const request = {
        targets: { style: pickStyle, template: pickTemplate },
        codeFiles,
        images,
        ...(note.trim() === '' ? {} : { note }),
      }
      const result = await (props.distill ?? runResourceDistill)(request)
      props.onSaved(result)
      props.onClose()
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setSaving(false)
    }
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

  return (
    <div style={backdropStyle} onMouseDown={(event) => { if (event.target === event.currentTarget) props.onClose() }}>
      <div role="dialog" aria-modal="true" aria-label={t('resourceDistill.title')} data-testid="resource-distill-modal" style={modalStyle}>
        <header style={headStyle}>
          <strong style={titleStyle}>{t('resourceDistill.title')}</strong>
          <button
            type="button" className="button" data-testid="resource-distill-close" style={deleteStyle}
            aria-label={t('resourceDistill.close')} onClick={props.onClose}
          >
            <X size={17} aria-hidden="true" />
          </button>
        </header>
        <div style={bodyStyle}>
          <div
            data-testid="resource-distill-dropzone" style={{ ...dropStyle, borderColor: hovered ? 'var(--accent)' : 'var(--border)' }}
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
              <button type="button" className="button" data-testid="resource-distill-pick-code" style={ghostStyle} onClick={() => { void pickCode() }}>
                {t('resourceDistill.pickCode')}
              </button>
            </div>
          </div>
          {chips.length > 0 && (
            <div data-testid="resource-distill-chips" style={chipListStyle}>
              {chips.map(chip => (
                <span key={chip.id} style={chipStyle} data-testid="resource-distill-chip">
                  <span>{chip.kind === 'code' ? '📄' : '🖼'}</span>
                  <span style={chipNameStyle}>{chip.name}</span>
                  <button
                    type="button" className="button" style={deleteStyle} aria-label={t('resourceDistill.remove')}
                    data-testid="resource-distill-chip-remove"
                    onClick={() => {
                      if (chip.kind === 'code') setCodeFiles(current => current.filter(file => `code:${file.relativePath}` !== chip.id))
                      else setImages(current => current.filter(image => `image:${image.name}` !== chip.id))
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
            <p role="alert" data-testid="resource-distill-error" style={errorStyle}>
              {t('resourceDistill.error', { detail: error })}
            </p>
          )}
        </div>
        <footer style={footStyle}>
          <div role="group" aria-label={t('resourceDistill.targetAria')} style={targetListStyle}>
            <button
              type="button" className="button" data-testid="resource-distill-target-style" aria-pressed={pickStyle}
              style={{ ...targetStyle, ...(pickStyle ? activeTargetStyle : {}) }}
              onClick={() => { if (pickStyle && !pickTemplate) return; setPickStyle(current => !current) }}
            >
              <Palette size={14} aria-hidden="true" />
              {t('resourceDistill.targetStyle')}
            </button>
            <button
              type="button" className="button" data-testid="resource-distill-target-template" aria-pressed={pickTemplate}
              style={{ ...targetStyle, ...(pickTemplate ? activeTargetStyle : {}) }}
              onClick={() => { if (pickTemplate && !pickStyle) return; setPickTemplate(current => !current) }}
            >
              <LayoutTemplate size={14} aria-hidden="true" />
              {t('resourceDistill.targetTemplate')}
            </button>
          </div>
          <div style={footActionsStyle}>
            <button type="button" className="button" data-testid="resource-distill-cancel" style={ghostStyle} onClick={props.onClose}>
              {t('resourceDistill.cancel')}
            </button>
            <button
              type="button" className="button" data-testid="resource-distill-save" style={{ ...primaryStyle, opacity: saving || chips.length === 0 ? 0.45 : 1 }}
              disabled={saving || chips.length === 0} onClick={() => { void save() }}
            >
              {saving && <span style={spinnerStyle} aria-hidden="true" />}
              {t(saving ? 'resourceDistill.saving' : 'resourceDistill.save')}
            </button>
          </div>
        </footer>
      </div>
    </div>
  )
}
