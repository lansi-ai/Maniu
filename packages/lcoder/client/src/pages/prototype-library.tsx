/**
 * 资源库页：素材 / 模板 / 项目三栏。
 *
 * 素材栏只保留风格卡、统一组件展板与单页母版；设计契约与样式令牌收进一次弹窗。
 * 模板与项目复用各自的共享面板，三栏共用同一套皮肤与顶部操作。
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import type { JSX } from 'react'
import { Button, Chip, Modal, Tabs, useOverlayState } from '@heroui/react'
import {
  CloudUpload, Copy, Download, Pencil, Plus, RefreshCw, Sparkles, Star, Trash2, Upload,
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
import {
  createUserTemplate, parseTemplatePackJson,
} from '../prototype/templates.ts'
import { PrototypeTemplatesPanel } from './prototype-templates-panel.tsx'
import { ResourceProjectsPanel } from './resource-projects-panel.tsx'
import type { TemplateCreatedProject, TemplateCreatedResult } from './project-template-picker.tsx'
import { CloudMaintenanceBar, CloudResourceActions } from '../cloud/resource-actions.tsx'
import {
  createCloudResource,
  deleteCloudResource,
  setCloudResourceStatus,
  updateCloudResource,
  useCloudResources,
  validateDesignLibraryForCloud,
  type CloudResourceSummary,
} from '../cloud/resources.ts'

const zhText: Translate = (key, params) => translate('zh', key, params)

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

/** 资源库页一级分区。 */
export type LibrarySection = 'styles' | 'templates' | 'projects'

/** 当前项目的最小展示信息。 */
export interface ResourceProjectContext {
  readonly path: string
  readonly title: string
}

/** 资源库页属性。 */
export interface PrototypeLibraryPageProps {
  readonly t?: Translate | undefined
  /** 初次进入时展示的分区；缺省打开「素材」。 */
  readonly initialSection?: LibrarySection | undefined
  /** 当前打开的项目；项目栏有值时显示「将当前项目存为模板」。 */
  readonly project?: ResourceProjectContext | null | undefined
  /** 项目栏创建成功后的打开流程；与项目页共用同一个 App 回调。 */
  readonly onProjectCreated?: ((created: TemplateCreatedProject) => Promise<TemplateCreatedResult>) | undefined
  /** 打开「将当前项目存为模板」弹窗。 */
  readonly onSaveCurrentProjectTemplate?: (() => void) | undefined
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
  const cloud = useCloudResources({ t })
  const libraries = useMemo(() => {
    const merged = new Map(cloud.builtin.map(library => [library.id, library] as const))
    for (const library of state.libraries) {
      if (!library.builtin && !merged.has(library.id)) merged.set(library.id, library)
    }
    return [...merged.values()]
  }, [cloud.builtin, state.libraries])
  const libraryStateView = useMemo(() => ({ ...state, libraries }), [libraries, state])
  const cloudById = useMemo(
    () => new Map(cloud.resources.map(resource => [resource.id, resource] as const)),
    [cloud.resources],
  )
  const [section, setSection] = useState<LibrarySection>(props.initialSection ?? 'styles')
  const [selectedId, setSelectedId] = useState<string>(state.defaultLibraryId)
  const [previewMode, setPreviewMode] = useState<PreviewMode>('specimen')
  const [patternId, setPatternId] = useState<string>(MOBILE_PAGE_PATTERNS[0]?.id ?? 'mobile.home')
  const [previewTheme, setPreviewTheme] = useState<PreviewTheme>('light')
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [contractOpen, setContractOpen] = useState(false)
  const [projectRefresh, setProjectRefresh] = useState(0)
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
  const [cloudPublishing, setCloudPublishing] = useState(false)
  const [notice, setNotice] = useState<PageNotice | null>(null)
  const importInputRef = useRef<HTMLInputElement>(null)
  const templateImportInputRef = useRef<HTMLInputElement>(null)
  const patternFrameRef = useRef<HTMLIFrameElement>(null)

  const selected = resolvePrototypeLibrary(selectedId, libraryStateView)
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
    if (!libraries.some(lib => lib.id === selectedId)) {
      setSelectedId(state.defaultLibraryId || DEFAULT_PROTOTYPE_LIBRARY_ID)
    }
  }, [libraries, selectedId, state.defaultLibraryId])

  const overlayState = useOverlayState({
    isOpen: modal.kind !== 'closed',
    onOpenChange: (open) => {
      if (!open) {
        setModal({ kind: 'closed' })
        setFormError(null)
      }
    },
  })
  const contractOverlay = useOverlayState({
    isOpen: contractOpen,
    onOpenChange: setContractOpen,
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

  const publishDesignLibrary = async (): Promise<void> => {
    if (cloudPublishing) return
    const name = form.name.trim()
    if (name === '') {
      setFormError(t('protoLib.errorNameRequired'))
      return
    }
    const density = DENSITY_CHOICES.find(choice => choice.value === form.controlHeight)
    const palette = [form.accent, ...modalBase.palette.slice(1)].filter(
      (color, index, all) => all.indexOf(color) === index,
    )
    const candidate: PrototypeLibrary = {
      ...modalBase,
      id: modalBase.id,
      name,
      summary: modalBase.summary,
      palette,
      tokensCss: form.tokensCss,
      designSpec: form.designSpec,
      designTokens: form.tokensCss,
      componentGuidelines: form.designSpec,
      densityLabel: density?.density ?? modalBase.densityLabel,
    }
    const invalid = validateDesignLibraryForCloud(candidate)
    if (invalid !== undefined) {
      setFormError(t(invalid.key, invalid.params))
      return
    }
    setCloudPublishing(true)
    setFormError(null)
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '')
      || `official-${Date.now().toString(36)}`
    const manifest = {
      palette: [...palette],
      densityLabel: candidate.densityLabel,
      tags: [...candidate.tags],
    }
    const payload = {
      tokensCss: form.tokensCss,
      baseCss: modalBase.baseCss,
      designSpec: form.designSpec,
    }
    const result = modal.kind === 'edit' && modalBase.cloudId !== undefined
      ? await updateCloudResource({
        id: modalBase.cloudId,
        expectedRevision: modalBase.cloudRevision ?? 1,
        name,
        summary: modalBase.summary,
        manifest,
        payload,
        status: 'published',
      })
      : await createCloudResource({
        slug,
        kind: 'design-system',
        status: 'published',
        name,
        category: 'modern',
        summary: modalBase.summary,
        manifest,
        payload,
      })
    setCloudPublishing(false)
    if (!result.ok) {
      setFormError(t('cloudResources.publishFailed', { detail: result.error.message }))
      return
    }
    setModal({ kind: 'closed' })
    setNotice({ kind: 'success', text: t('cloudResources.publishDone', { name }) })
    await cloud.refresh(false)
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
    setConfirmDelete(false)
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
      setNotice({ kind: 'success', text: t('protoLib.importSuccess', { name: draft.name }) })
    } catch (error: unknown) {
      setNotice({
        kind: 'error',
        text: t('protoLib.importFailed', { detail: error instanceof Error ? error.message : String(error) }),
      })
    }
  }

  const handleTemplateImportFile = async (file: File): Promise<void> => {
    try {
      const draft = parseTemplatePackJson(await file.text())
      const { created } = createUserTemplate(draft)
      setSection('templates')
      setNotice({ kind: 'success', text: t('protoTpl.importSuccess', { name: created.name }) })
    } catch (error: unknown) {
      setNotice({
        kind: 'error',
        text: t('protoTpl.importFailed', { detail: error instanceof Error ? error.message : String(error) }),
      })
    }
  }

  const openPatternOverlay = (): void => {
    patternFrameRef.current?.contentWindow?.postMessage({ type: 'lcoder-demo-overlay' }, '*')
  }

  const modalHeading = modal.kind === 'edit'
    ? t('protoLib.modalEditTitle', { name: modal.target.name })
    : modal.kind === 'duplicate'
      ? t('protoLib.modalDuplicateTitle', { name: resolveLibraryCopy(modal.source, t).name })
      : t('protoLib.modalCreateTitle')

  const designFiles = buildDesignSystemFiles(selected)

  const changeCloudStatus = async (
    resource: CloudResourceSummary,
    status: 'published' | 'archived',
  ): Promise<void> => {
    const result = await setCloudResourceStatus(resource, status)
    if (!result.ok) {
      setNotice({ kind: 'error', text: t('cloudResources.actionFailed', { detail: result.error.message }) })
      return
    }
    await cloud.refresh(false)
  }

  const removeCloudDraft = async (resource: CloudResourceSummary): Promise<void> => {
    const result = await deleteCloudResource(resource.id)
    if (!result.ok) {
      setNotice({ kind: 'error', text: t('cloudResources.actionFailed', { detail: result.error.message }) })
      return
    }
    await cloud.refresh(false)
  }

  const renderCard = (library: PrototypeLibrary): JSX.Element => {
    const copy = resolveLibraryCopy(library, t)
    const isSelected = selected.id === library.id
    const isDefault = state.defaultLibraryId === library.id
    const cloudResource = library.cloudId === undefined ? undefined : cloudById.get(library.cloudId)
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
          <span className="proto-lib-palette" aria-label={t('protoLib.paletteTitle')}>
            {library.palette.map((color, index) => (
              <span
                key={`${library.id}-swatch-${String(index)}`}
                className="proto-lib-swatch"
                style={{ backgroundColor: color }}
                title={color}
              />
            ))}
          </span>
        </button>
        {cloud.maintenance && cloudResource !== undefined && (
          <CloudResourceActions
            t={t}
            resource={cloudResource}
            onStatus={(status) => {
              if (status === 'published' || status === 'archived') void changeCloudStatus(cloudResource, status)
            }}
            onDelete={() => { void removeCloudDraft(cloudResource) }}
          />
        )}
      </article>
    )
  }


  return (
    <section className="page proto-lib-page" data-testid="page-prototype-library">
      <header className="page-head page-toolbar proto-lib-head">
        <Tabs
          className="proto-lib-section-switch"
          selectedKey={section}
          onSelectionChange={(key) => {
            if (key === 'styles' || key === 'templates' || key === 'projects') {
              setSection(key)
              setNotice(null)
            }
          }}
          aria-label={t('protoLib.title')}
        >
          <Tabs.ListContainer>
            <Tabs.List aria-label={t('protoLib.title')}>
              {(['styles', 'templates', 'projects'] as const).map(key => (
                <Tabs.Tab
                  key={key}
                  id={key}
                  data-testid={`proto-lib-section-${key}`}
                  className="relative z-10 whitespace-nowrap"
                >
                  <Tabs.Indicator />
                  {t(key === 'styles' ? 'protoLib.tabStyles' : key === 'templates' ? 'protoLib.tabTemplates' : 'protoLib.tabProjects')}
                </Tabs.Tab>
              ))}
            </Tabs.List>
          </Tabs.ListContainer>
        </Tabs>
        <div className="page-actions">
          {section !== 'projects' && (
            <Button
              variant="secondary"
              size="sm"
              data-testid="proto-lib-cloud-refresh"
              isDisabled={cloud.loading}
              onPress={() => { void cloud.refresh(true) }}
            >
              <RefreshCw size={14} aria-hidden="true" />
              {cloud.loading ? t('cloudResources.refreshing') : t('cloudResources.refresh')}
            </Button>
          )}
          {section === 'styles' && (
            <>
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
            </>
          )}
          {section === 'templates' && (
            <Button
              variant="secondary"
              size="sm"
              data-testid="proto-lib-template-import"
              onPress={() => { templateImportInputRef.current?.click() }}
            >
              <Upload size={14} aria-hidden="true" />
              {t('protoTpl.import')}
            </Button>
          )}
          {section === 'projects' && (
            <>
              {props.project != null && props.onSaveCurrentProjectTemplate !== undefined && (
                <Button
                  variant="secondary"
                  size="sm"
                  data-testid="proto-lib-save-project-template"
                  onPress={props.onSaveCurrentProjectTemplate}
                >
                  {t('protoLib.saveCurrentTemplate')}
                </Button>
              )}
              <Button
                variant="secondary"
                size="sm"
                data-testid="proto-lib-projects-refresh"
                isDisabled={cloud.loading}
                onPress={() => {
                  void cloud.refresh(true)
                  setProjectRefresh(current => current + 1)
                }}
              >
                <RefreshCw size={14} aria-hidden="true" />
                {cloud.loading ? t('cloudResources.refreshing') : t('protoLib.refreshProjects')}
              </Button>
            </>
          )}
        </div>
      </header>

      <CloudMaintenanceBar
        t={t}
        maintenance={cloud.maintenance}
        draftsVisible={cloud.draftsVisible}
        onDraftsChange={cloud.setDraftsVisible}
        error={cloud.error}
      />
      {!cloud.maintenance && cloud.error !== null && (
        <p className="proto-lib-notice" role="status" data-testid="cloud-refresh-error">{cloud.error}</p>
      )}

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
      <input
        ref={templateImportInputRef}
        type="file"
        accept=".json,application/json"
        className="proto-lib-file-input"
        data-testid="proto-lib-template-import-input"
        aria-label={t('protoTpl.import')}
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file !== undefined) void handleTemplateImportFile(file)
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


      {section === 'templates' && (
        <PrototypeTemplatesPanel
          t={t}
          cloudTemplates={cloud.templates.filter(template => template.cloudId !== undefined)}
          maintenance={cloud.maintenance}
          onCloudStatus={(template, status) => {
            const resource = template.cloudId === undefined ? undefined : cloudById.get(template.cloudId)
            if (resource !== undefined && (status === 'published' || status === 'archived')) {
              void changeCloudStatus(resource, status)
            }
          }}
          onCloudDelete={(template) => {
            const resource = template.cloudId === undefined ? undefined : cloudById.get(template.cloudId)
            if (resource !== undefined) void removeCloudDraft(resource)
          }}
        />
      )}

      {section === 'projects' && (
        props.onProjectCreated === undefined
          ? <p className="empty">{t('protoLib.projectsUnavailable')}</p>
          : (
            <ResourceProjectsPanel
              t={t}
              refreshKey={projectRefresh}
              cloudProjects={cloud.projects}
              maintenance={cloud.maintenance}
              onCloudStatus={(template, status) => {
                const resource = template.cloudId === undefined ? undefined : cloudById.get(template.cloudId)
                if (resource !== undefined && (status === 'published' || status === 'archived')) {
                  void changeCloudStatus(resource, status)
                }
              }}
              onCloudDelete={(template) => {
                const resource = template.cloudId === undefined ? undefined : cloudById.get(template.cloudId)
                if (resource !== undefined) void removeCloudDraft(resource)
              }}
              onCreated={props.onProjectCreated}
            />
          )
      )}

      {section === 'styles' && (
        <>
          <div className="proto-lib-workspace">
            <aside className="proto-lib-rail" aria-label={t('protoLib.listHeading', { count: libraries.length })}>
              <div className="proto-lib-rail-title">{t('protoLib.listHeading', { count: libraries.length })}</div>
              <div className="proto-lib-rail-list" data-testid="proto-lib-list">
                {libraries.map(library => renderCard(library))}
              </div>
            </aside>

            <section className="proto-lib-detail info-card" data-testid="proto-lib-detail" data-library-id={selected.id}>
              <header className="proto-lib-detail-head">
                <h3 data-testid="proto-lib-detail-name">
                  {selectedCopy.name}
                  {selectedCopy.nameEn === undefined || selectedCopy.nameEn === selectedCopy.name
                    ? ''
                    : ` · ${selectedCopy.nameEn}`}
                </h3>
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
                  <Button
                    size="sm"
                    variant="secondary"
                    data-testid="proto-lib-contract-open"
                    onPress={() => { setContractOpen(true) }}
                  >
                    {t('protoLib.contractAndTokens')}
                  </Button>
                  {!selected.builtin && (
                    confirmDelete
                      ? (
                        <>
                          <Button
                            size="sm"
                            variant="danger"
                            data-testid="proto-lib-delete-confirm"
                            onPress={() => { handleConfirmDelete(selected.id) }}
                          >
                            {t('protoLib.deleteConfirm')}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            data-testid="proto-lib-delete-cancel"
                            onPress={() => { setConfirmDelete(false) }}
                          >
                            {t('protoLib.deleteCancel')}
                          </Button>
                        </>
                      )
                      : (
                        <>
                          <Button
                            size="sm"
                            variant="secondary"
                            data-testid="proto-lib-detail-edit"
                            onPress={() => { openEdit(selected) }}
                          >
                            <Pencil size={13} aria-hidden="true" />
                            {t('protoLib.edit')}
                          </Button>
                          <Button
                            size="sm"
                            variant="danger-soft"
                            data-testid="proto-lib-detail-delete"
                            aria-label={t('protoLib.delete')}
                            onPress={() => { setConfirmDelete(true) }}
                          >
                            <Trash2 size={13} aria-hidden="true" />
                          </Button>
                        </>
                      )
                  )}
                </div>
              </header>

              <div className="proto-lib-subbar">
                <Tabs
                  className="proto-lib-preview-tabs"
                  selectedKey={previewMode}
                  onSelectionChange={(key) => {
                    if (key === 'specimen' || key === 'mobile' || key === 'desktop') switchPreviewMode(key)
                  }}
                  aria-label={t('protoPattern.stageLabel')}
                >
                  <Tabs.ListContainer>
                    <Tabs.List aria-label={t('protoPattern.stageLabel')}>
                      {(['specimen', 'mobile', 'desktop'] as const).map((mode) => {
                        const label = mode === 'specimen'
                          ? t('protoPattern.previewModeSpecimen')
                          : mode === 'mobile'
                            ? t('protoPattern.previewModeMobile', { count: MOBILE_PAGE_PATTERNS.length })
                            : t('protoPattern.previewModeDesktop', { count: DESKTOP_PAGE_PATTERNS.length })
                        return (
                          <Tabs.Tab
                            key={mode}
                            id={mode}
                            data-testid={`proto-lib-preview-mode-${mode}`}
                            className="relative z-10 whitespace-nowrap"
                          >
                            <Tabs.Indicator />
                            {label}
                          </Tabs.Tab>
                        )
                      })}
                    </Tabs.List>
                  </Tabs.ListContainer>
                </Tabs>

                <div className="proto-lib-preview-actions">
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
                  {previewMode !== 'specimen' && (
                    <Button
                      size="sm"
                      variant="secondary"
                      data-testid="proto-lib-pattern-overlay"
                      onPress={openPatternOverlay}
                    >
                      {t('protoPattern.demoOverlay')}
                    </Button>
                  )}
                </div>
              </div>

              <div className="proto-lib-detail-body">
                <div className="proto-lib-preview-pane" data-testid="proto-lib-panel-preview">
                  {previewMode === 'specimen'
                    ? (
                      <iframe
                        title={t('protoLib.specimenLabel')}
                        className="proto-lib-iframe"
                        data-testid="proto-lib-preview-iframe"
                        data-theme={previewTheme}
                        sandbox=""
                        srcDoc={specimenHtml}
                      />
                    )
                    : (
                      <div className="proto-lib-pattern-split" data-testid="proto-lib-pattern-split">
                        <nav
                          className="proto-lib-pattern-rail"
                          aria-label={t('protoPattern.stageLabel')}
                          data-testid="proto-lib-pattern-list"
                        >
                          {patternList.map(pattern => (
                            <button
                              key={pattern.id}
                              type="button"
                              className={pattern.id === activePattern?.id
                                ? 'proto-lib-pattern-rail-item active'
                                : 'proto-lib-pattern-rail-item'}
                              aria-pressed={pattern.id === activePattern?.id}
                              title={t(pattern.descriptionKey)}
                              data-testid={`proto-lib-pattern-${pattern.id}`}
                              onClick={() => { setPatternId(pattern.id) }}
                            >
                              {t(pattern.nameKey)}
                            </button>
                          ))}
                        </nav>
                        <div className="proto-lib-pattern-canvas">
                          <div className={previewMode === 'mobile' ? 'proto-lib-phone-frame' : 'proto-lib-desktop-frame'}>
                            <iframe
                              ref={patternFrameRef}
                              title={`${t('protoPattern.stageLabel')} · ${patternName}`}
                              className={previewMode === 'mobile' ? 'proto-lib-phone-iframe' : 'proto-lib-desktop-iframe'}
                              data-testid="proto-lib-pattern-iframe"
                              data-theme={previewTheme}
                              sandbox="allow-scripts"
                              srcDoc={patternHtml}
                            />
                          </div>
                        </div>
                      </div>
                    )}
                </div>
              </div>
            </section>
          </div>

          <Modal.Root state={contractOverlay}>
            <Modal.Backdrop isDismissable variant="transparent" className="glass-modal-backdrop">
              <Modal.Container placement="center" size="lg" className="glass-modal">
                <Modal.Dialog className="glass-modal-panel" data-testid="proto-lib-contract-modal">
                  <Modal.Header>
                    <Modal.Heading>{t('protoLib.contractAndTokens')}</Modal.Heading>
                    <Modal.CloseTrigger data-testid="proto-lib-contract-close" aria-label={t('protoLib.modalClose')} />
                  </Modal.Header>
                  <Modal.Body>
                    <div className="proto-lib-doc-pane" data-testid="proto-lib-contract-panel">
                      {sections.length === 0 && (
                        <p className="empty" data-testid="proto-lib-contract-empty">{t('protoLib.contractEmpty')}</p>
                      )}
                      {sections.map(section => (
                        <section key={section.title} className="proto-lib-doc-card">
                          {section.title !== '' && <h4>{section.title}</h4>}
                          <pre className="proto-lib-doc-text">{section.body}</pre>
                        </section>
                      ))}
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
                  </Modal.Body>
                </Modal.Dialog>
              </Modal.Container>
            </Modal.Backdrop>
          </Modal.Root>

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
                        {cloud.maintenance && (
                          <Button
                            size="sm"
                            variant="secondary"
                            data-testid="proto-lib-cloud-publish"
                            isDisabled={cloudPublishing}
                            onPress={() => { void publishDesignLibrary() }}
                          >
                            <CloudUpload size={13} aria-hidden="true" />
                            {modal.kind === 'edit' && modalBase.cloudId !== undefined
                              ? t('cloudResources.updateCloud')
                              : t('cloudResources.publishAsOfficial')}
                          </Button>
                        )}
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
