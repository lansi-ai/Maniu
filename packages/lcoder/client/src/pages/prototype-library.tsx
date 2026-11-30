/**
 * 素材库页：左侧 7 套内置设计系统加自定义卡片，右侧三段详情（统一组件展板、设计契约、
 * 样式令牌），并按渐进披露编辑主色、圆角、密度与高级 CSS。
 * 组件预览内再分「基础组件 / 手机母版 / 桌面母版」，母版随左侧库与亮暗实时换肤。
 */

import { useEffect, useRef, useState } from 'react'
import type { JSX } from 'react'
import { Button, Chip, Modal, useOverlayState } from '@heroui/react'
import {
  Check, Copy, Download, Pencil, Plus, Sparkles, Star, Trash2, Upload,
} from 'lucide-react'
import { translate, type MessageKey, type Translate } from '../locale.ts'
import {
  buildDesignSystemFiles,
  buildSpecimenPreviewHtml,
  createCustomLibrary,
  DEFAULT_PROTOTYPE_LIBRARY_ID,
  deleteCustomLibrary,
  generateQuickTokensCss,
  parseLibraryPackJson,
  resolveLibraryCopy,
  resolvePrototypeLibrary,
  serializeLibraryPack,
  setDefaultPrototypeLibraryId,
  updateCustomLibrary,
  usePrototypeLibraryState,
  type PrototypeLibrary,
  type PrototypeLibraryDraft,
} from '../prototype/libraries.ts'
import {
  buildPatternPreviewHtml,
  DESKTOP_PAGE_PATTERNS,
  MOBILE_PAGE_PATTERNS,
} from '../prototype/patterns.ts'
import { PrototypeTemplatesPanel } from './prototype-templates-panel.tsx'

const zhText: Translate = (key, params) => translate('zh', key, params)

/** 详情二级分区。 */
type DetailTab = 'preview' | 'contract' | 'tokens'

/** 展板主题。 */
type PreviewTheme = 'light' | 'dark'

/** 预览二级模式：基础组件、手机母版或桌面母版。 */
type PreviewMode = 'specimen' | 'mobile' | 'desktop'

/** 弹窗打开模式：新建、复制既有库或编辑自定义库。 */
type ModalMode =
  | { readonly kind: 'closed' }
  | { readonly kind: 'create' }
  | { readonly kind: 'duplicate'; readonly source: PrototypeLibrary }
  | { readonly kind: 'edit'; readonly target: PrototypeLibrary }

/** 页面级提示：导入与复制的结果。 */
interface PageNotice {
  readonly kind: 'success' | 'error'
  readonly text: string
}

interface FormState {
  readonly name: string
  readonly accent: string
  readonly radius: string
  readonly controlHeight: string
  readonly tokensCss: string
  readonly designSpec: string
}

interface RadiusChoice {
  readonly value: string
  readonly key: MessageKey
}

interface DensityChoice {
  readonly value: string
  readonly key: MessageKey
  readonly density: MessageKey
}

const ACCENT_CHOICES: readonly string[] = ['#006FEE', '#7C3AED', '#E1251B', '#059669', '#D97706', '#18181B']

const RADIUS_CHOICES: readonly RadiusChoice[] = [
  { value: '0px', key: 'protoLib.radiusNone' },
  { value: '6px', key: 'protoLib.radiusSmall' },
  { value: '12px', key: 'protoLib.radiusMedium' },
  { value: '18px', key: 'protoLib.radiusLarge' },
]

const DENSITY_CHOICES: readonly DensityChoice[] = [
  { value: '30px', key: 'protoLib.densityCompact', density: 'library.density.compact' },
  { value: '36px', key: 'protoLib.densityBalanced', density: 'library.density.balanced' },
  { value: '42px', key: 'protoLib.densityRoomy', density: 'library.density.roomy' },
]

/** 素材库页一级分区。 */
type LibrarySection = 'styles' | 'templates'

/** 素材库页属性。 */
export interface PrototypeLibraryPageProps {
  readonly t?: Translate | undefined
  /** 初次进入时展示的分区；缺省打开「设计风格与单页母版」。 */
  readonly initialSection?: LibrarySection | undefined
  /** 模板库点「使用此模板生成原型」时交给原型页。 */
  readonly onUseTemplate?: ((templateId: string) => void) | undefined
}

/**
 * 取 tokens.css 里某个变量的值。
 * @param css - 令牌文本。
 * @param variable - 变量名，含 `--`。
 * @param fallback - 未命中时的回退值。
 * @returns 变量原值。
 */
function tokenValue(css: string, variable: string, fallback: string): string {
  const match = new RegExp(`${variable}\\s*:\\s*([^;]+);`).exec(css)
  return match?.[1]?.trim() ?? fallback
}

/**
 * 把 DESIGN.md 正文按二级标题拆成可逐段展示的小节。
 * @param spec - DESIGN.md 正文。
 * @returns 小节标题与正文；没有二级标题时整体作为一节。
 */
function designSpecSections(spec: string): readonly { readonly title: string; readonly body: string }[] {
  const sections: { title: string; body: string[] }[] = []
  let current: { title: string; body: string[] } | undefined
  for (const line of spec.split('\n')) {
    if (line.startsWith('## ')) {
      if (current !== undefined) sections.push(current)
      current = { title: line.slice(3).trim(), body: [] }
      continue
    }
    if (current !== undefined) current.body.push(line)
  }
  if (current !== undefined) sections.push(current)
  if (sections.length === 0) {
    return spec.trim() === '' ? [] : [{ title: '', body: spec.trim() }]
  }
  return sections.map(section => ({ title: section.title, body: section.body.join('\n').trim() }))
}

/**
 * 素材库页面：左侧列表选择设计系统，右侧以三段视图展示展板、契约与令牌。
 * @param props - 本地化取词函数。
 * @returns 素材库主视图与编辑弹窗。
 */
export function PrototypeLibraryPage(props: PrototypeLibraryPageProps): JSX.Element {
  const t = props.t ?? zhText
  const state = usePrototypeLibraryState()
  const [section, setSection] = useState<LibrarySection>(props.initialSection ?? 'styles')
  const [selectedId, setSelectedId] = useState<string>(state.defaultLibraryId)
  const [tab, setTab] = useState<DetailTab>('preview')
  const [previewMode, setPreviewMode] = useState<PreviewMode>('specimen')
  const [patternId, setPatternId] = useState<string>(MOBILE_PAGE_PATTERNS[0]?.id ?? 'mobile.home')
  const [previewTheme, setPreviewTheme] = useState<PreviewTheme>('light')
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [modal, setModal] = useState<ModalMode>({ kind: 'closed' })
  const [form, setForm] = useState<FormState>({
    name: '',
    accent: ACCENT_CHOICES[0] ?? '#006FEE',
    radius: '12px',
    controlHeight: '36px',
    tokensCss: '',
    designSpec: '',
  })
  const [advanced, setAdvanced] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [notice, setNotice] = useState<PageNotice | null>(null)
  const importInputRef = useRef<HTMLInputElement>(null)

  const selected = resolvePrototypeLibrary(selectedId, state)
  const selectedCopy = resolveLibraryCopy(selected, t)
  const specimenHtml = buildSpecimenPreviewHtml(selected, previewTheme)
  const sections = designSpecSections(selected.designSpec)
  const patternList = previewMode === 'desktop' ? DESKTOP_PAGE_PATTERNS : MOBILE_PAGE_PATTERNS
  const activePattern = patternList.find(pattern => pattern.id === patternId) ?? patternList[0]
  const patternName = activePattern === undefined ? '' : t(activePattern.nameKey)
  const patternHtml = activePattern === undefined
    ? ''
    : buildPatternPreviewHtml(selected, activePattern.id, previewTheme, t)

  useEffect(() => {
    if (!state.libraries.some(lib => lib.id === selectedId)) {
      setSelectedId(state.defaultLibraryId || DEFAULT_PROTOTYPE_LIBRARY_ID)
    }
  }, [selectedId, state.defaultLibraryId, state.libraries])

  const overlayState = useOverlayState({
    isOpen: modal.kind !== 'closed',
    onOpenChange: (open) => {
      if (!open) {
        setModal({ kind: 'closed' })
        setFormError(null)
      }
    },
  })

  const modalBase: PrototypeLibrary = modal.kind === 'duplicate'
    ? modal.source
    : modal.kind === 'edit'
      ? modal.target
      : selected

  const openCreate = (): void => {
    const base = selected
    setForm({
      name: '',
      accent: base.palette[0] ?? ACCENT_CHOICES[0] ?? '#006FEE',
      radius: tokenValue(base.tokensCss, '--radius-card', '12px'),
      controlHeight: tokenValue(base.tokensCss, '--control-h', '36px'),
      tokensCss: base.tokensCss,
      designSpec: base.designSpec,
    })
    setAdvanced(false)
    setFormError(null)
    setModal({ kind: 'create' })
  }

  const openDuplicate = (source: PrototypeLibrary): void => {
    setForm({
      name: `${resolveLibraryCopy(source, t).name}${t('protoLib.copySuffix')}`,
      accent: source.palette[0] ?? ACCENT_CHOICES[0] ?? '#006FEE',
      radius: tokenValue(source.tokensCss, '--radius-card', '12px'),
      controlHeight: tokenValue(source.tokensCss, '--control-h', '36px'),
      tokensCss: source.tokensCss,
      designSpec: source.designSpec,
    })
    setAdvanced(false)
    setFormError(null)
    setModal({ kind: 'duplicate', source })
  }

  const openEdit = (target: PrototypeLibrary): void => {
    setForm({
      name: target.name,
      accent: target.palette[0] ?? ACCENT_CHOICES[0] ?? '#006FEE',
      radius: tokenValue(target.tokensCss, '--radius-card', '12px'),
      controlHeight: tokenValue(target.tokensCss, '--control-h', '36px'),
      tokensCss: target.tokensCss,
      designSpec: target.designSpec,
    })
    setAdvanced(false)
    setFormError(null)
    setModal({ kind: 'edit', target })
  }

  const applyQuick = (patch: Partial<Pick<FormState, 'accent' | 'radius' | 'controlHeight'>>): void => {
    setForm((current) => {
      const next = { ...current, ...patch }
      return {
        ...next,
        tokensCss: generateQuickTokensCss(
          { tokensCss: current.tokensCss, baseCss: '' },
          {
            accent: next.accent,
            radius: next.radius,
            controlHeight: next.controlHeight,
          },
        ),
      }
    })
  }

  const handleSave = (): void => {
    const name = form.name.trim()
    if (name === '') {
      setFormError(t('protoLib.errorNameRequired'))
      return
    }
    if (form.tokensCss.trim() === '') {
      setFormError(t('protoLib.errorTokensRequired'))
      return
    }
    if (form.designSpec.trim() === '') {
      setFormError(t('protoLib.errorDesignRequired'))
      return
    }
    const density = DENSITY_CHOICES.find(choice => choice.value === form.controlHeight)
    const baseCopy = resolveLibraryCopy(modalBase, t)
    const palette = [form.accent, ...modalBase.palette.slice(1)].filter(
      (color, index, all) => all.indexOf(color) === index,
    )
    const draft: PrototypeLibraryDraft = {
      name,
      summary: modal.kind === 'create'
        ? t('protoLib.customSummary', { density: t(density?.key ?? 'protoLib.densityBalanced') })
        : baseCopy.summary,
      tags: [...baseCopy.tags],
      palette,
      tokensCss: form.tokensCss,
      baseCss: modalBase.baseCss,
      designSpec: form.designSpec,
      densityLabel: density?.density ?? modalBase.densityLabel,
      suitability: modalBase.suitability,
    }
    if (modal.kind === 'edit') {
      updateCustomLibrary(modal.target.id, draft)
      setSelectedId(modal.target.id)
    } else {
      const { created } = createCustomLibrary(draft)
      setSelectedId(created.id)
    }
    setFormError(null)
    setModal({ kind: 'closed' })
  }

  const switchPreviewMode = (mode: PreviewMode): void => {
    setPreviewMode(mode)
    const list = mode === 'desktop' ? DESKTOP_PAGE_PATTERNS : MOBILE_PAGE_PATTERNS
    if (mode !== 'specimen' && !list.some(pattern => pattern.id === patternId)) {
      setPatternId(list[0]?.id ?? '')
    }
  }

  const handleSetDefault = (id: string): void => {
    setDefaultPrototypeLibraryId(id)
    setSelectedId(id)
  }

  const handleConfirmDelete = (id: string): void => {
    const next = deleteCustomLibrary(id)
    setConfirmDeleteId(null)
    if (selectedId === id) setSelectedId(next.defaultLibraryId)
  }

  const handleCopy = async (text: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text)
      setNotice({ kind: 'success', text: t('protoLib.copied') })
    } catch (error: unknown) {
      // 剪贴板权限被拒或不可用时，提示手动选择文本复制。
      void error
      setNotice({ kind: 'error', text: t('protoLib.copyFailed') })
    }
  }

  const handleExport = (library: PrototypeLibrary): void => {
    try {
      const blob = new Blob([serializeLibraryPack(library)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `${library.id}.design-system.json`
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      URL.revokeObjectURL(url)
      setNotice({ kind: 'success', text: t('protoLib.exportSuccess') })
    } catch (error: unknown) {
      setNotice({
        kind: 'error',
        text: t('protoLib.exportFailed', { detail: error instanceof Error ? error.message : String(error) }),
      })
    }
  }

  const handleImportFile = async (file: File): Promise<void> => {
    try {
      const draft = parseLibraryPackJson(await file.text())
      const { created } = createCustomLibrary(draft)
      setSelectedId(created.id)
      setTab('preview')
      setNotice({ kind: 'success', text: t('protoLib.importSuccess', { name: draft.name }) })
    } catch (error: unknown) {
      setNotice({
        kind: 'error',
        text: t('protoLib.importFailed', { detail: error instanceof Error ? error.message : String(error) }),
      })
    }
  }

  const modalHeading = modal.kind === 'edit'
    ? t('protoLib.modalEditTitle', { name: modal.target.name })
    : modal.kind === 'duplicate'
      ? t('protoLib.modalDuplicateTitle', { name: resolveLibraryCopy(modal.source, t).name })
      : t('protoLib.modalCreateTitle')

  const designFiles = buildDesignSystemFiles(selected)

  const renderCard = (library: PrototypeLibrary): JSX.Element => {
    const copy = resolveLibraryCopy(library, t)
    const isSelected = selected.id === library.id
    const isDefault = state.defaultLibraryId === library.id
    const isConfirmingDelete = confirmDeleteId === library.id
    return (
      <article
        key={library.id}
        className={isSelected ? 'proto-lib-card-shell selected' : 'proto-lib-card-shell'}
        data-testid="proto-lib-card"
        data-library-id={library.id}
        data-builtin={library.builtin ? 'true' : 'false'}
        data-selected={isSelected ? 'true' : 'false'}
      >
        <button
          type="button"
          className="proto-lib-card-select"
          data-testid="proto-lib-card-select"
          aria-pressed={isSelected}
          onClick={() => { setSelectedId(library.id) }}
        >
          <span className="proto-lib-card-head">
            <span className="proto-lib-card-name">{copy.name}</span>
            <span className="proto-lib-card-chips">
              {isDefault && (
                <Chip size="sm" variant="soft" color="success" data-testid="proto-lib-default-badge">
                  {t('protoLib.badgeDefault')}
                </Chip>
              )}
              <Chip size="sm" variant="soft" color="default" data-testid="proto-lib-density-chip">
                {t(library.densityLabel)}
              </Chip>
            </span>
          </span>
          <span className="proto-lib-card-feature">{copy.summary}</span>
        </button>
        <div className="proto-lib-card-foot">
          <div className="proto-lib-palette" aria-label={t('protoLib.paletteTitle')}>
            {library.palette.map((color, index) => (
              <span
                key={`${library.id}-swatch-${String(index)}`}
                className="proto-lib-swatch"
                style={{ backgroundColor: color }}
                title={color}
              />
            ))}
          </div>
          <div className="proto-lib-card-actions" onClick={(event) => { event.stopPropagation() }}>
            {isConfirmingDelete ? (
              <div className="proto-lib-delete-confirm-bar" data-testid="proto-lib-delete-confirm-bar">
                <span className="proto-lib-delete-hint">{t('protoLib.deleteHint')}</span>
                <div className="proto-lib-action-group">
                  <Button
                    size="sm"
                    variant="danger"
                    data-testid="proto-lib-delete-confirm"
                    onPress={() => { handleConfirmDelete(library.id) }}
                  >
                    {t('protoLib.deleteConfirm')}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    data-testid="proto-lib-delete-cancel"
                    onPress={() => { setConfirmDeleteId(null) }}
                  >
                    {t('protoLib.deleteCancel')}
                  </Button>
                </div>
              </div>
            ) : (
              <>
                <Button
                  size="sm"
                  variant={isDefault ? 'ghost' : 'secondary'}
                  data-testid="proto-lib-set-default"
                  isDisabled={isDefault}
                  aria-label={isDefault ? t('protoLib.isDefault') : t('protoLib.setDefault')}
                  onPress={() => { handleSetDefault(library.id) }}
                >
                  {isDefault ? <Check size={13} aria-hidden="true" /> : <Star size={13} aria-hidden="true" />}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  data-testid="proto-lib-duplicate"
                  aria-label={t('protoLib.duplicate')}
                  onPress={() => { openDuplicate(library) }}
                >
                  <Copy size={13} aria-hidden="true" />
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  data-testid="proto-lib-export"
                  aria-label={t('protoLib.export')}
                  onPress={() => { handleExport(library) }}
                >
                  <Download size={13} aria-hidden="true" />
                </Button>
                {!library.builtin && (
                  <>
                    <Button
                      size="sm"
                      variant="ghost"
                      data-testid="proto-lib-edit"
                      aria-label={t('protoLib.edit')}
                      onPress={() => { openEdit(library) }}
                    >
                      <Pencil size={13} aria-hidden="true" />
                    </Button>
                    <Button
                      size="sm"
                      variant="danger-soft"
                      data-testid="proto-lib-delete"
                      aria-label={t('protoLib.delete')}
                      onPress={() => { setConfirmDeleteId(library.id) }}
                    >
                      <Trash2 size={13} aria-hidden="true" />
                    </Button>
                  </>
                )}
              </>
            )}
          </div>
        </div>
      </article>
    )
  }

  return (
    <section className="page proto-lib-page" data-testid="page-prototype-library">
      <header className="page-head">
        <div>
          <h2>{t('protoLib.title')}</h2>
          <p className="page-sub">{t('protoLib.subtitle')}</p>
        </div>
        {section === 'styles' && (
          <div className="page-actions">
            <Button
              variant="secondary"
              size="sm"
              data-testid="proto-lib-import"
              onPress={() => { importInputRef.current?.click() }}
            >
              <Upload size={14} aria-hidden="true" />
              {t('protoLib.import')}
            </Button>
            <Button
              variant="primary"
              size="sm"
              data-testid="proto-lib-create"
              onPress={openCreate}
            >
              <Plus size={14} aria-hidden="true" />
              {t('protoLib.create')}
            </Button>
          </div>
        )}
      </header>

      <div className="proto-lib-section-switch">
        <div className="proto-lib-seg" role="tablist" aria-label={t('protoLib.title')}>
          {(['styles', 'templates'] as const).map((key) => {
            const labelKey: MessageKey = key === 'styles' ? 'protoTpl.sectionStyles' : 'protoTpl.sectionTemplates'
            return (
              <button
                key={key}
                type="button"
                role="tab"
                className={section === key ? 'proto-lib-seg-item proto-lib-seg-on' : 'proto-lib-seg-item'}
                aria-selected={section === key}
                data-testid={`proto-lib-section-${key}`}
                onClick={() => { setSection(key) }}
              >
                {t(labelKey)}
              </button>
            )
          })}
        </div>
      </div>

      {section === 'templates' && (
        <PrototypeTemplatesPanel t={t} onUseTemplate={props.onUseTemplate} />
      )}

      {section === 'styles' && (
        <>
          <input
            ref={importInputRef}
            type="file"
            accept=".json,application/json"
            className="proto-lib-file-input"
            data-testid="proto-lib-import-input"
            aria-label={t('protoLib.import')}
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file !== undefined) void handleImportFile(file)
            }}
          />

          {notice !== null && (
            <p
              className={notice.kind === 'error' ? 'problem proto-lib-notice' : 'proto-lib-notice'}
              role="status"
              data-testid="proto-lib-notice"
            >
              {notice.text}
            </p>
          )}

          <div className="proto-lib-workspace">
            <aside className="proto-lib-rail" aria-label={t('protoLib.listHeading', { count: state.libraries.length })}>
              <div className="proto-lib-rail-title">{t('protoLib.listHeading', { count: state.libraries.length })}</div>
              <div className="proto-lib-rail-list" data-testid="proto-lib-list">
                {state.libraries.map(library => renderCard(library))}
              </div>
            </aside>

            <section className="proto-lib-detail info-card" data-testid="proto-lib-detail" data-library-id={selected.id}>
              <header className="proto-lib-detail-head">
                <div className="proto-lib-detail-title-wrap">
                  <div className="proto-lib-detail-title-row">
                    <h3 data-testid="proto-lib-detail-name">
                      {selectedCopy.name}
                      {selectedCopy.nameEn === undefined || selectedCopy.nameEn === selectedCopy.name
                        ? ''
                        : ` · ${selectedCopy.nameEn}`}
                    </h3>
                    {state.defaultLibraryId === selected.id && (
                      <Chip size="sm" variant="soft" color="success">
                        {t('protoLib.badgeDefault')}
                      </Chip>
                    )}
                    <Chip size="sm" variant="soft" color="default" data-testid="proto-lib-detail-density">
                      {t(selected.densityLabel)}
                    </Chip>
                    {!selected.builtin && (
                      <Chip size="sm" variant="soft" color="default">
                        {t('protoLib.badgeCustom')}
                      </Chip>
                    )}
                  </div>
                  <div className="proto-lib-suitability" data-testid="proto-lib-suitability">
                    {selected.suitability.bestFor.length > 0 && (
                      <>
                        <span className="proto-lib-suitability-label">{t('protoLib.bestForLabel')}</span>
                        {selected.suitability.bestFor.map(key => (
                          <Chip key={key} size="sm" variant="soft" color="success">
                            {t(key)}
                          </Chip>
                        ))}
                      </>
                    )}
                    {selected.suitability.avoidFor.length > 0 && (
                      <>
                        <span className="proto-lib-suitability-label">{t('protoLib.avoidForLabel')}</span>
                        {selected.suitability.avoidFor.map(key => (
                          <Chip key={key} size="sm" variant="soft" color="warning">
                            {t(key)}
                          </Chip>
                        ))}
                      </>
                    )}
                  </div>
                </div>
                <div className="proto-lib-detail-actions">
                  {state.defaultLibraryId !== selected.id && (
                    <Button
                      size="sm"
                      variant="secondary"
                      data-testid="proto-lib-detail-set-default"
                      onPress={() => { handleSetDefault(selected.id) }}
                    >
                      <Star size={13} aria-hidden="true" />
                      {t('protoLib.setDefault')}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="secondary"
                    data-testid="proto-lib-detail-duplicate"
                    onPress={() => { openDuplicate(selected) }}
                  >
                    <Copy size={13} aria-hidden="true" />
                    {t('protoLib.duplicate')}
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    data-testid="proto-lib-detail-export"
                    onPress={() => { handleExport(selected) }}
                  >
                    <Download size={13} aria-hidden="true" />
                    {t('protoLib.export')}
                  </Button>
                  {!selected.builtin && (
                    <Button
                      size="sm"
                      variant="secondary"
                      data-testid="proto-lib-detail-edit"
                      onPress={() => { openEdit(selected) }}
                    >
                      <Pencil size={13} aria-hidden="true" />
                      {t('protoLib.edit')}
                    </Button>
                  )}
                </div>
              </header>

              <div className="proto-lib-subbar">
                <div className="proto-lib-seg" role="tablist" aria-label={t('protoLib.tabsLabel')} data-testid="proto-lib-tabs">
                  {(['preview', 'contract', 'tokens'] as const).map((key) => {
                    const labelKey: MessageKey = key === 'preview'
                      ? 'protoLib.tabPreview'
                      : key === 'contract'
                        ? 'protoLib.tabContract'
                        : 'protoLib.tabTokens'
                    return (
                      <button
                        key={key}
                        type="button"
                        role="tab"
                        className={tab === key ? 'proto-lib-seg-item proto-lib-seg-on' : 'proto-lib-seg-item'}
                        aria-selected={tab === key}
                        data-testid={`proto-lib-tab-${key}`}
                        onClick={() => { setTab(key) }}
                      >
                        {t(labelKey)}
                      </button>
                    )
                  })}
                </div>

                {tab === 'preview' && (
                  <div className="proto-lib-seg" role="group" aria-label={t('protoLib.previewThemeLabel')}>
                    {(['light', 'dark'] as const).map(theme => (
                      <button
                        key={theme}
                        type="button"
                        className={previewTheme === theme ? 'proto-lib-seg-item proto-lib-seg-on' : 'proto-lib-seg-item'}
                        aria-pressed={previewTheme === theme}
                        data-testid={`proto-lib-theme-${theme}`}
                        onClick={() => { setPreviewTheme(theme) }}
                      >
                        {theme === 'light' ? t('protoLib.previewLight') : t('protoLib.previewDark')}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="proto-lib-detail-body">
                {tab === 'preview' && (
                  <div className="proto-lib-preview-pane" data-testid="proto-lib-panel-preview">
                    <div className="proto-lib-seg proto-lib-preview-modes" role="group" aria-label={t('protoPattern.stageLabel')}>
                      {(['specimen', 'mobile', 'desktop'] as const).map((mode) => {
                        const label = mode === 'specimen'
                          ? t('protoPattern.previewModeSpecimen')
                          : mode === 'mobile'
                            ? t('protoPattern.previewModeMobile', { count: MOBILE_PAGE_PATTERNS.length })
                            : t('protoPattern.previewModeDesktop', { count: DESKTOP_PAGE_PATTERNS.length })
                        return (
                          <button
                            key={mode}
                            type="button"
                            className={previewMode === mode ? 'proto-lib-seg-item proto-lib-seg-on' : 'proto-lib-seg-item'}
                            aria-pressed={previewMode === mode}
                            data-testid={`proto-lib-preview-mode-${mode}`}
                            onClick={() => { switchPreviewMode(mode) }}
                          >
                            {label}
                          </button>
                        )
                      })}
                    </div>

                    {previewMode !== 'specimen' && (
                      <div
                        className="proto-lib-seg proto-lib-pattern-list"
                        role="group"
                        aria-label={t('protoPattern.stageLabel')}
                        data-testid="proto-lib-pattern-list"
                      >
                        {patternList.map(pattern => (
                          <button
                            key={pattern.id}
                            type="button"
                            className={pattern.id === activePattern?.id
                              ? 'proto-lib-seg-item proto-lib-seg-on'
                              : 'proto-lib-seg-item'}
                            aria-pressed={pattern.id === activePattern?.id}
                            title={t(pattern.descriptionKey)}
                            data-testid={`proto-lib-pattern-${pattern.id}`}
                            onClick={() => { setPatternId(pattern.id) }}
                          >
                            {t(pattern.nameKey)}
                          </button>
                        ))}
                      </div>
                    )}

                    {previewMode === 'specimen'
                      ? (
                        <>
                          <iframe
                            title={t('protoLib.specimenLabel')}
                            className="proto-lib-iframe"
                            data-testid="proto-lib-preview-iframe"
                            data-theme={previewTheme}
                            sandbox=""
                            srcDoc={specimenHtml}
                          />
                          <p className="proto-lib-preview-note">{t('protoLib.previewNote')}</p>
                        </>
                      )
                      : (
                        <div
                          className={previewMode === 'mobile'
                            ? 'proto-lib-pattern-stage'
                            : 'proto-lib-pattern-stage proto-lib-pattern-stage-desktop'}
                          data-testid="proto-lib-pattern-stage"
                          data-pattern-id={activePattern?.id ?? ''}
                        >
                          <div className={previewMode === 'mobile' ? 'proto-lib-phone-frame' : 'proto-lib-desktop-frame'}>
                            <iframe
                              title={`${t('protoPattern.stageLabel')} · ${patternName}`}
                              className={previewMode === 'mobile' ? 'proto-lib-phone-iframe' : 'proto-lib-desktop-iframe'}
                              data-testid="proto-lib-pattern-iframe"
                              data-theme={previewTheme}
                              sandbox="allow-scripts"
                              srcDoc={patternHtml}
                            />
                          </div>
                          <p className="proto-lib-pattern-note">{t('protoPattern.note')}</p>
                        </div>
                      )}
                  </div>
                )}

                {tab === 'contract' && (
                  <div className="proto-lib-doc-pane" data-testid="proto-lib-panel-contract">
                    {sections.length === 0 && (
                      <p className="empty" data-testid="proto-lib-contract-empty">{t('protoLib.contractEmpty')}</p>
                    )}
                    {sections.map(section => (
                      <section key={section.title} className="proto-lib-doc-card">
                        {section.title !== '' && <h4>{section.title}</h4>}
                        <pre className="proto-lib-doc-text">{section.body}</pre>
                      </section>
                    ))}
                  </div>
                )}

                {tab === 'tokens' && (
                  <div className="proto-lib-doc-pane" data-testid="proto-lib-panel-tokens">
                    <section className="proto-lib-code-block">
                      <div className="proto-lib-code-head">
                        <h4>{t('protoLib.tokensCssTitle')}</h4>
                        <Button
                          size="sm"
                          variant="secondary"
                          data-testid="proto-lib-copy-tokens"
                          onPress={() => { void handleCopy(designFiles['tokens.css']) }}
                        >
                          <Copy size={12} aria-hidden="true" />
                          {t('protoLib.copy')}
                        </Button>
                      </div>
                      <pre className="proto-lib-code" data-testid="proto-lib-tokens-css">{designFiles['tokens.css']}</pre>
                    </section>
                    <section className="proto-lib-code-block">
                      <div className="proto-lib-code-head">
                        <h4>{t('protoLib.baseCssTitle')}</h4>
                        <Button
                          size="sm"
                          variant="secondary"
                          data-testid="proto-lib-copy-base"
                          onPress={() => { void handleCopy(designFiles['base.css']) }}
                        >
                          <Copy size={12} aria-hidden="true" />
                          {t('protoLib.copy')}
                        </Button>
                      </div>
                      <pre className="proto-lib-code" data-testid="proto-lib-base-css">{designFiles['base.css']}</pre>
                    </section>
                  </div>
                )}
              </div>
            </section>
          </div>

          <Modal.Root state={overlayState}>
            <Modal.Backdrop isDismissable variant="transparent" className="glass-modal-backdrop">
              <Modal.Container placement="center" size="lg" className="glass-modal">
                <Modal.Dialog className="glass-modal-panel proto-lib-modal-panel" data-testid="proto-lib-modal">
                  <Modal.Header>
                    <Modal.Heading>{modalHeading}</Modal.Heading>
                    <Modal.CloseTrigger data-testid="proto-lib-modal-close" aria-label={t('protoLib.modalClose')} />
                  </Modal.Header>
                  <Modal.Body>
                    <div className="proto-lib-form">
                      <label className="proto-lib-field">
                        <span>{t('protoLib.fieldName')}</span>
                        <input
                          className="proto-lib-input"
                          data-testid="proto-lib-form-name"
                          value={form.name}
                          placeholder={t('protoLib.fieldNamePlaceholder')}
                          onChange={(event) => { setForm(current => ({ ...current, name: event.target.value })) }}
                        />
                      </label>

                      <div className="proto-lib-field">
                        <span>{t('protoLib.fieldAccent')}</span>
                        <div className="proto-lib-color-row" data-testid="proto-lib-form-colors">
                          {ACCENT_CHOICES.map(color => (
                            <button
                              key={color}
                              type="button"
                              className={form.accent === color ? 'proto-lib-color-dot proto-lib-color-dot-on' : 'proto-lib-color-dot'}
                              style={{ backgroundColor: color }}
                              aria-label={t('protoLib.accentOption', { color })}
                              aria-pressed={form.accent === color}
                              title={color}
                              data-testid={`proto-lib-form-color-${color.replace('#', '')}`}
                              onClick={() => { applyQuick({ accent: color }) }}
                            />
                          ))}
                        </div>
                      </div>

                      <div className="proto-lib-form-grid">
                        <div className="proto-lib-field">
                          <span>{t('protoLib.fieldRadius')}</span>
                          <div className="proto-lib-seg proto-lib-seg-wide" role="group" aria-label={t('protoLib.fieldRadius')}>
                            {RADIUS_CHOICES.map(choice => (
                              <button
                                key={choice.value}
                                type="button"
                                className={form.radius === choice.value ? 'proto-lib-seg-item proto-lib-seg-on' : 'proto-lib-seg-item'}
                                aria-pressed={form.radius === choice.value}
                                data-testid={`proto-lib-form-radius-${choice.value}`}
                                onClick={() => { applyQuick({ radius: choice.value }) }}
                              >
                                {t(choice.key)}
                              </button>
                            ))}
                          </div>
                        </div>
                        <div className="proto-lib-field">
                          <span>{t('protoLib.fieldDensity')}</span>
                          <div className="proto-lib-seg proto-lib-seg-wide" role="group" aria-label={t('protoLib.fieldDensity')}>
                            {DENSITY_CHOICES.map(choice => (
                              <button
                                key={choice.value}
                                type="button"
                                className={form.controlHeight === choice.value ? 'proto-lib-seg-item proto-lib-seg-on' : 'proto-lib-seg-item'}
                                aria-pressed={form.controlHeight === choice.value}
                                data-testid={`proto-lib-form-density-${choice.value}`}
                                onClick={() => { applyQuick({ controlHeight: choice.value }) }}
                              >
                                {t(choice.key)}
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>

                      <div className="proto-lib-live" data-testid="proto-lib-form-live">
                        <span className="proto-lib-live-label">{t('protoLib.livePreview')}</span>
                        <div className="proto-lib-live-items">
                          <span
                            className="proto-lib-live-chip"
                            style={{
                              background: `${form.accent}22`,
                              color: form.accent,
                              borderRadius: form.radius === '0px' ? '0px' : '999px',
                            }}
                          >
                            {t('protoLib.liveChip')}
                          </span>
                          <span
                            className="proto-lib-live-button"
                            style={{
                              background: form.accent,
                              borderRadius: form.radius,
                              height: form.controlHeight,
                            }}
                          >
                            {t('protoLib.liveButton')}
                          </span>
                        </div>
                      </div>

                      <button
                        type="button"
                        className="proto-lib-advanced-toggle"
                        aria-expanded={advanced}
                        data-testid="proto-lib-form-advanced"
                        onClick={() => { setAdvanced(current => !current) }}
                      >
                        <span>{t('protoLib.advancedToggle')}</span>
                        <span>{advanced ? t('protoLib.advancedCollapse') : t('protoLib.advancedExpand')}</span>
                      </button>

                      {advanced && (
                        <div className="proto-lib-advanced-area" data-testid="proto-lib-form-advanced-area">
                          <label className="proto-lib-field">
                            <span>{t('protoLib.fieldTokensCss')}</span>
                            <textarea
                              className="proto-lib-textarea mono"
                              data-testid="proto-lib-form-tokens"
                              rows={8}
                              value={form.tokensCss}
                              onChange={(event) => { setForm(current => ({ ...current, tokensCss: event.target.value })) }}
                            />
                          </label>
                          <label className="proto-lib-field">
                            <span>{t('protoLib.fieldDesignSpec')}</span>
                            <textarea
                              className="proto-lib-textarea mono"
                              data-testid="proto-lib-form-design"
                              rows={6}
                              value={form.designSpec}
                              onChange={(event) => { setForm(current => ({ ...current, designSpec: event.target.value })) }}
                            />
                          </label>
                        </div>
                      )}

                      {formError !== null && (
                        <p className="problem" data-testid="proto-lib-form-error">{formError}</p>
                      )}

                      <div className="proto-lib-modal-actions">
                        <Button
                          size="sm"
                          variant="secondary"
                          data-testid="proto-lib-form-cancel"
                          onPress={() => { setModal({ kind: 'closed' }); setFormError(null) }}
                        >
                          {t('protoLib.cancel')}
                        </Button>
                        <Button
                          size="sm"
                          variant="primary"
                          data-testid="proto-lib-form-submit"
                          onPress={handleSave}
                        >
                          <Sparkles size={13} aria-hidden="true" />
                          {t('protoLib.save')}
                        </Button>
                      </div>
                    </div>
                  </Modal.Body>
                </Modal.Dialog>
              </Modal.Container>
            </Modal.Backdrop>
          </Modal.Root>
        </>
      )}
    </section>
  )
}
