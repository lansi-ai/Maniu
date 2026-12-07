/**
 * 行业模板编辑器：新建与编辑本机模板、复制官方模板、维护官方模板的云端发布。
 *
 * 左侧改基础信息、页面清单与设计规范，右侧用 `buildPatternPreviewHtml` 实时渲染选中页。
 * 提交前就地质检名称、页面、端与母版、设计规范；云端失败时保留全部表单并提供 JSON 备份。
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import type { JSX } from 'react'
import { Button, Chip, Dropdown, Modal, useOverlayState } from '@heroui/react'
import { ArrowUp, ChevronDown, Plus, Trash2, Wand2 } from 'lucide-react'

import type { Translate } from '../locale.ts'
import {
  CLOUD_RESOURCES_CHANGED_EVENT,
  cloudWriteFailure,
  createCloudResource,
  overrideFailureText,
  saveCloudOverride,
  uploadCloudOverride,
  validatePrototypeTemplateForCloud,
  type CloudLocalOverrideInput,
  type CloudResourcesCall,
} from '../cloud/resources.ts'
import { librarySwatches, resolveLibraryCopy, type PrototypeLibrary } from '../prototype/libraries.ts'
import { openPatternInStudio } from '../prototype/studio-entry.ts'
import {
  buildPatternPreviewHtml,
  pagePatternName,
  PROTOTYPE_PAGE_PATTERNS,
  type PrototypePagePattern,
} from '../prototype/patterns.ts'
import {
  buildDefaultTemplatePages,
  createUserTemplate,
  serializeTemplatePack,
  TEMPLATE_INDUSTRY_CATEGORIES,
  templateDesignGuide,
  templateName,
  templatePageName,
  templateSummary,
  updateUserTemplate,
  type PrototypeTemplate,
  type TemplateIndustryCategory,
  type TemplatePageMapping,
  type TemplatePortalKind,
  type TemplateTheme,
} from '../prototype/templates.ts'
import { PatternEditorModal } from './pattern-editor-modal.tsx'

/** 编辑器打开的语义。 */
export type TemplateEditorMode = 'create' | 'edit-local' | 'copy-official' | 'edit-official'

/** 编辑器里的一行页面；`key` 只用于 React 列表与就地报错。 */
interface EditorPage {
  readonly key: string
  readonly name: string
  readonly device: 'mobile' | 'desktop'
  readonly pattern: string
  readonly layoutNote: string
}

/** 编辑器表单状态。 */
interface EditorForm {
  readonly name: string
  readonly category: TemplateIndustryCategory
  readonly customCategoryLabel: string
  readonly libraryId: string
  /** 源模板已保存的预览主题；编辑器不改它，原样带回以免保存时丢失。 */
  readonly theme?: TemplateTheme
  /** 源模板已保存的主色覆盖；编辑器不改它，原样带回以免保存时丢失。 */
  readonly accentOverride?: string
  readonly summary: string
  readonly designGuide: string
  readonly pages: readonly EditorPage[]
}

/** 编辑器属性。 */
export interface TemplateEditorModalProps {
  readonly t: Translate
  readonly isOpen: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly mode: TemplateEditorMode
  /** 编辑、复制或维护时的源模板。 */
  readonly source?: PrototypeTemplate | undefined
  readonly libraries: readonly PrototypeLibrary[]
  /** 新建时的默认素材。 */
  readonly defaultLibraryId?: string | undefined
  /** 参与母版选择的清单；缺省为内置 10 套。 */
  readonly pagePatterns?: readonly PrototypePagePattern[] | undefined
  /** 云端调用注入点；缺省走宿主 preload。 */
  readonly call?: CloudResourcesCall | undefined
  /** 工作区作用域会话号；「在 Studio 中精调」只用它定位规格库，不借用需求编号。 */
  readonly scopeSessionId?: string | null | undefined
  /** 本机保存成功后的回调。 */
  readonly onSaved?: ((template: PrototypeTemplate) => void) | undefined
  /** 官方素材「仅保存本机」成功后的回调；参数是资源名称。 */
  readonly onSavedLocal?: ((name: string) => void) | undefined
  /** 云端发布成功后的回调。 */
  readonly onPublished?: ((name: string) => void) | undefined
}

/** 就地质检结果；全部为空表示可以提交。 */
interface EditorIssues {
  readonly name: string | null
  readonly guide: string | null
  readonly pages: Readonly<Record<string, string>>
}

const EMPTY_ISSUES: EditorIssues = { name: null, guide: null, pages: {} }

/** 云端提交失败后要展示的原因与本机备份提示。 */
interface SubmitFailure {
  readonly text: string
  readonly backup: boolean
}

/**
 * 取页面所属端：显式 pattern 前缀优先，`custom` 按模板端形态推断。
 * @param page - 模板里的页面映射。
 * @param portal - 模板端形态。
 * @returns 页面端。
 */
function deviceOfPage(page: TemplatePageMapping, portal: TemplatePortalKind): 'mobile' | 'desktop' {
  if (page.pattern.startsWith('desktop.')) return 'desktop'
  if (page.pattern.startsWith('mobile.')) return 'mobile'
  return portal === 'desktop' || page.portal === 'admin' ? 'desktop' : 'mobile'
}

/**
 * 由页面端集合反推模板端形态：两端都有即双端。
 * @param pages - 编辑器页面行。
 * @returns 模板端形态。
 */
function portalOfPages(pages: readonly EditorPage[]): TemplatePortalKind {
  const hasMobile = pages.some(page => page.device === 'mobile')
  const hasDesktop = pages.some(page => page.device === 'desktop')
  if (hasMobile && hasDesktop) return 'dual'
  return hasDesktop ? 'desktop' : 'mobile'
}

/**
 * 把编辑器行折成模板页面映射：双端模板按手机→用户端、桌面→管理端归位。
 * @param pages - 编辑器页面行。
 * @returns 模板页面映射。
 */
function mappingsOfPages(pages: readonly EditorPage[]): readonly TemplatePageMapping[] {
  const portal = portalOfPages(pages)
  return pages.map((page) => {
    const pagePortal = portal === 'dual' ? (page.device === 'mobile' ? 'user' : 'admin') : 'single'
    const note = page.layoutNote.trim()
    return {
      name: page.name.trim(),
      pattern: page.pattern,
      portal: pagePortal,
      ...(note === '' ? {} : { layoutNote: note }),
    }
  })
}

/**
 * 把提示词要用的名称、素材与页面合成为可序列化的模板对象。
 * @param form - 编辑器表单。
 * @returns 只用于校验与导出的模板；不会写进任何存储。
 */
function templateOfForm(form: EditorForm): PrototypeTemplate {
  return {
    id: 'editor-candidate',
    name: form.name.trim(),
    category: form.category,
    ...(form.category === 'custom' ? { customCategoryLabel: form.customCategoryLabel.trim() } : {}),
    builtin: false,
    portal: portalOfPages(form.pages),
    libraryId: form.libraryId,
    ...(form.theme === undefined ? {} : { theme: form.theme }),
    ...(form.accentOverride === undefined ? {} : { accentOverride: form.accentOverride }),
    summary: form.summary.trim(),
    pages: mappingsOfPages(form.pages),
    designGuide: form.designGuide.trim(),
  }
}

/**
 * 把模板备份下载成 `.json` 文件。
 * @param template - 待备份模板。
 * @param t - 取词函数。
 */
function downloadBackup(template: PrototypeTemplate, t: Translate): void {
  const blob = new Blob([serializeTemplatePack(template, t)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `${template.id}.template.json`
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  URL.revokeObjectURL(url)
}

/**
 * 行业模板编辑器。
 * @param props - 打开语义、源模板、素材与母版清单、云端调用注入点。
 * @returns 宽大编辑器弹窗。
 */
export function TemplateEditorModal(props: TemplateEditorModalProps): JSX.Element {
  const t = props.t
  const overlay = useOverlayState({ isOpen: props.isOpen, onOpenChange: props.onOpenChange })
  const patterns = props.pagePatterns ?? PROTOTYPE_PAGE_PATTERNS
  const library = props.libraries.find(item => item.id === props.source?.libraryId) ?? props.libraries[0]
  const [form, setForm] = useState<EditorForm>(() => editorFormOf(props, t, 0))
  const [activeKey, setActiveKey] = useState<string>('')
  const [issues, setIssues] = useState<EditorIssues>(EMPTY_ISSUES)
  const [failure, setFailure] = useState<SubmitFailure | null>(null)
  /** 409 冲突：表单保持原样，额外给出强制覆盖入口。 */
  const [conflict, setConflict] = useState(false)
  const [studioNotice, setStudioNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [patternEditorOpen, setPatternEditorOpen] = useState(false)
  const pageKeySeed = useRef(0)

  useEffect(() => {
    if (!props.isOpen) return
    pageKeySeed.current = 0
    const next = editorFormOf(props, t, pageKeySeed.current)
    setForm(next)
    setActiveKey(next.pages[0]?.key ?? '')
    setIssues(EMPTY_ISSUES)
    setFailure(null)
    setConflict(false)
    setStudioNotice(null)
    setBusy(false)
    setPatternEditorOpen(false)
  }, [props.isOpen, props.mode, props.source])

  const nextKey = (kind: 'mobile' | 'desktop'): string => {
    pageKeySeed.current += 1
    return `page-${kind}-${String(pageKeySeed.current)}`
  }

  const activeLibrary = props.libraries.find(item => item.id === form.libraryId) ?? library
  const activePage = form.pages.find(page => page.key === activeKey) ?? form.pages[0]
  const activePattern = activePage === undefined ? undefined : patterns.find(item => item.id === activePage.pattern)
  const previewHtml = useMemo(() => {
    if (activeLibrary === undefined || activePage === undefined) return ''
    if (activePage.pattern === 'custom') return ''
    return buildPatternPreviewHtml(activeLibrary, activePage.pattern, 'light', t, patterns)
  }, [activeLibrary, activePage, patterns, t])

  const modeTitle = props.mode === 'edit-official'
    ? t('cloudEditor.titleOfficial')
    : props.mode === 'copy-official'
      ? t('cloudEditor.titleCopy')
      : props.mode === 'edit-local'
        ? t('cloudEditor.titleEditMine')
        : t('cloudEditor.titleCreate')

  const openInStudio = async (): Promise<void> => {
    setStudioNotice(null)
    if (activeLibrary === undefined || activePage === undefined || activePage.pattern === 'custom') {
      setStudioNotice(t('protoTpl.studioNeedsPage'))
      return
    }
    const result = await openPatternInStudio({
      scopeSessionId: props.scopeSessionId,
      library: activeLibrary,
      pattern: activePage.pattern,
      theme: 'light',
      t,
      patterns,
    })
    if (!result.ok) setStudioNotice(result.reason)
  }

  const patch = (next: Partial<EditorForm>): void => {
    setForm(current => ({ ...current, ...next }))
    setIssues(EMPTY_ISSUES)
    setFailure(null)
  }

  const patchPage = (key: string, next: Partial<EditorPage>): void => {
    setForm(current => ({
      ...current,
      pages: current.pages.map(page => (page.key === key ? { ...page, ...next } : page)),
    }))
    setIssues(EMPTY_ISSUES)
    setFailure(null)
  }

  const addPage = (device: 'mobile' | 'desktop'): void => {
    const pattern = device === 'mobile' ? 'mobile.home' : 'desktop.dashboard'
    const key = nextKey(device)
    setForm(current => ({
      ...current,
      pages: [...current.pages, {
        key,
        name: t(device === 'mobile' ? 'protoTpl.page.home' : 'protoTpl.page.dashboard'),
        device,
        pattern,
        layoutNote: '',
      }],
    }))
    setActiveKey(key)
    setIssues(EMPTY_ISSUES)
    setFailure(null)
  }

  const movePage = (index: number): void => {
    if (index <= 0) return
    setForm((current) => {
      const pages = [...current.pages]
      const previous = pages[index - 1]
      const moving = pages[index]
      if (previous === undefined || moving === undefined) return current
      pages[index - 1] = moving
      pages[index] = previous
      return { ...current, pages }
    })
    setIssues(EMPTY_ISSUES)
  }

  const removePage = (key: string): void => {
    if (form.pages.length <= 1) {
      setIssues(current => ({ ...current, pages: { ...current.pages, [key]: t('cloudEditor.keepOnePage') } }))
      return
    }
    setForm((current) => {
      const pages = current.pages.filter(page => page.key !== key)
      return { ...current, pages }
    })
    setActiveKey(current => (current === key ? '' : current))
    setIssues(EMPTY_ISSUES)
  }

  const choosePattern = (key: string, patternId: string): void => {
    if (patternId === '__new-pattern__') {
      setPatternEditorOpen(true)
      return
    }
    const next = patterns.find(item => item.id === patternId)
    patchPage(key, {
      pattern: patternId,
      ...(next === undefined ? {} : { device: next.device }),
    })
  }

  const collectIssues = (): EditorIssues => {
    const pages: Record<string, string> = {}
    form.pages.forEach((page, index) => {
      if (page.name.trim() === '') {
        pages[page.key] = t('cloudEditor.errorPageName', { index: index + 1 })
        return
      }
      if (page.pattern === 'custom' && page.layoutNote.trim() === '') {
        pages[page.key] = t('cloudEditor.errorCustomPattern', { index: index + 1 })
      }
    })
    return {
      name: form.name.trim() === '' ? t('cloudEditor.errorName') : null,
      guide: form.designGuide.trim() === '' ? t('cloudEditor.errorGuide') : null,
      pages,
    }
  }

  const issuesEmpty = (value: EditorIssues): boolean => value.name === null
    && value.guide === null
    && Object.keys(value.pages).length === 0

  const confirmDraft = (): ReturnType<typeof draftOfForm> | null => {
    const found = collectIssues()
    setIssues(found)
    if (!issuesEmpty(found)) return null
    const invalid = validatePrototypeTemplateForCloud(templateOfForm(form))
    if (invalid !== undefined) {
      setFailure({ text: t(invalid.key, invalid.params), backup: true })
      return null
    }
    return draftOfForm(form)
  }

  const saveLocal = (): void => {
    if (busy) return
    const draft = confirmDraft()
    if (draft === null) return
    setBusy(true)
    try {
      const saved = props.mode === 'edit-local' && props.source !== undefined
        ? updateUserTemplate(props.source.id, draft).updated
        : createUserTemplate(draft).created
      setBusy(false)
      props.onSaved?.(saved)
      props.onOpenChange(false)
    } catch (error: unknown) {
      setBusy(false)
      setFailure({
        text: t('cloudEditor.errorGeneric', { detail: error instanceof Error ? error.message : String(error) }),
        backup: true,
      })
    }
  }

  /**
   * 把当前表单折成官方模板的本机覆盖。
   * @param candidate - 已通过质检的模板。
   * @returns 覆盖载荷；源模板没有 cloudId 时为 null。
   */
  const overrideOfCandidate = (candidate: PrototypeTemplate): CloudLocalOverrideInput | null => {
    const cloudId = props.source?.cloudId
    if (cloudId === undefined) return null
    return {
      id: cloudId,
      kind: 'prototype-template',
      revision: props.source?.cloudRevision ?? 1,
      name: candidate.name,
      summary: candidate.summary,
      manifest: {
        libraryId: candidate.libraryId,
        ...(candidate.theme === undefined ? {} : { theme: candidate.theme }),
        ...(candidate.accentOverride === undefined ? {} : { accentOverride: candidate.accentOverride }),
        pages: candidate.pages.map(page => ({
          name: page.name,
          pattern: page.pattern,
          portal: page.portal,
          ...(page.layoutNote === undefined ? {} : { layoutNote: page.layoutNote }),
        })),
        designGuide: candidate.designGuide,
      },
      payload: {},
    }
  }

  /** 官方模板的「仅保存本机」：改动落覆盖层，资源库卡片标记待上传。 */
  const saveOfficialLocal = (): void => {
    if (busy) return
    const draft = confirmDraft()
    if (draft === null) return
    const input = overrideOfCandidate(templateOfForm(form))
    if (input === null) return
    const saved = saveCloudOverride(input)
    if (!saved.ok) {
      setFailure({ text: overrideFailureText(t, saved), backup: true })
      return
    }
    setFailure(null)
    props.onSavedLocal?.(input.name)
    props.onOpenChange(false)
  }

  /**
   * 官方模板的「保存并上传覆盖云端」：先落本机覆盖，再上传并直接上线。
   * @param forceOverwrite - 409 冲突后用户确认覆盖云端最新版本。
   */
  const submitCloud = async (forceOverwrite = false): Promise<void> => {
    if (busy) return
    const draft = confirmDraft()
    if (draft === null) return
    setBusy(true)
    setFailure(null)
    setConflict(false)
    const candidate = templateOfForm(form)
    const editingCloud = props.mode === 'edit-official' && props.source?.cloudId !== undefined
    const cloudRevision = props.source?.cloudRevision ?? 1
    if (editingCloud) {
      const input = overrideOfCandidate(candidate)
      if (input === null) {
        setBusy(false)
        return
      }
      const saved = saveCloudOverride(input)
      if (!saved.ok) {
        setBusy(false)
        setFailure({ text: overrideFailureText(t, saved), backup: true })
        return
      }
      const result = await uploadCloudOverride(
        input.id,
        forceOverwrite ? { forceOverwrite: true } : {},
        props.call,
      )
      setBusy(false)
      if (!result.ok) {
        setFailure(cloudWriteFailure(t, result.error, cloudRevision))
        setConflict(!forceOverwrite
          && (result.error.code === 'conflict' || result.error.code === 'idempotency_conflict'))
        return
      }
      props.onPublished?.(candidate.name)
      props.onOpenChange(false)
      return
    }
    const manifest = {
      libraryId: candidate.libraryId,
      ...(candidate.theme === undefined ? {} : { theme: candidate.theme }),
      ...(candidate.accentOverride === undefined ? {} : { accentOverride: candidate.accentOverride }),
      pages: candidate.pages.map(page => ({
        name: page.name,
        pattern: page.pattern,
        portal: page.portal,
        ...(page.layoutNote === undefined ? {} : { layoutNote: page.layoutNote }),
      })),
      designGuide: candidate.designGuide,
    }
    const slug = candidate.name.toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '')
      || `template-${Date.now().toString(36)}`
    const result = await createCloudResource({
      slug,
      kind: 'prototype-template',
      status: 'published',
      name: candidate.name,
      category: candidate.category,
      summary: candidate.summary,
      portal: candidate.portal,
      manifest,
      payload: {},
    }, props.call)
    setBusy(false)
    if (!result.ok) {
      setFailure(cloudWriteFailure(t, result.error, cloudRevision))
      return
    }
    window.dispatchEvent(new Event(CLOUD_RESOURCES_CHANGED_EVENT))
    props.onPublished?.(candidate.name)
    props.onOpenChange(false)
  }

  const exportBackup = (): void => {
    try {
      downloadBackup(templateOfForm(form), t)
      setFailure(current => (current === null ? null : { ...current, backup: false }))
    } catch (error: unknown) {
      setFailure({
        text: t('cloudEditor.exportFailed', { detail: error instanceof Error ? error.message : String(error) }),
        backup: false,
      })
    }
  }

  const isOfficial = props.mode === 'edit-official'
  const revision = props.source?.cloudRevision ?? 0
  const pageRows = form.pages

  return (
    <>
      <Modal.Root state={overlay}>
        <Modal.Backdrop isDismissable={!busy} variant="transparent" className="glass-modal-backdrop">
          <Modal.Container placement="center" size="lg" className="glass-modal">
            <Modal.Dialog className="glass-modal-panel template-editor-panel" data-testid="template-editor-modal">
              <Modal.Header className="template-editor-head">
                <div className="template-editor-head-title">
                  <Modal.Heading>{modeTitle}</Modal.Heading>
                  {isOfficial && props.source?.cloudId !== undefined && (
                    <Chip size="sm" variant="soft" color={props.source.cloudStatus === 'archived' ? 'default' : 'success'}>
                      {t('cloudEditor.versionChip', {
                        status: t(props.source.cloudStatus === 'archived'
                          ? 'cloudResources.statusArchived'
                          : 'cloudResources.statusPublished'),
                        version: revision,
                      })}
                    </Chip>
                  )}
                </div>
                <Modal.CloseTrigger data-testid="template-editor-close" aria-label={t('protoTpl.cancel')} />
              </Modal.Header>
              <Modal.Body className="template-editor-body">
                <div className="template-editor-form">
                  <div className="template-editor-grid-3">
                    <label className="proto-lib-field">
                      <span>{t('cloudEditor.name')}</span>
                      <input
                        className="proto-lib-input"
                        data-testid="template-editor-name"
                        value={form.name}
                        placeholder={t('cloudEditor.namePlaceholder')}
                        data-invalid={issues.name === null ? 'false' : 'true'}
                        onChange={(event) => { patch({ name: event.target.value }) }}
                      />
                      {issues.name !== null && (
                        <span className="template-editor-error" data-testid="template-editor-name-error">{issues.name}</span>
                      )}
                    </label>

                    <div className="proto-lib-field">
                      <span>{t('cloudEditor.category')}</span>
                      <Dropdown>
                        <Dropdown.Trigger
                          className="template-editor-trigger"
                          data-testid="template-editor-category-trigger"
                        >
                          <span>{t(TEMPLATE_INDUSTRY_CATEGORIES.find(item => item.id === form.category)?.labelKey ?? 'protoTpl.category.custom')}</span>
                          <ChevronDown size={12} aria-hidden="true" />
                        </Dropdown.Trigger>
                        <Dropdown.Popover className="proto-tpl-material-popover" placement="bottom left">
                          <Dropdown.Menu
                            aria-label={t('cloudEditor.category')}
                            selectionMode="single"
                            selectedKeys={[form.category]}
                            onAction={(key) => {
                              const category = TEMPLATE_INDUSTRY_CATEGORIES.find(item => item.id === String(key))
                              if (category !== undefined) patch({ category: category.id })
                            }}
                          >
                            {TEMPLATE_INDUSTRY_CATEGORIES.map(item => (
                              <Dropdown.Item
                                key={item.id}
                                id={item.id}
                                textValue={t(item.labelKey)}
                                data-testid={`template-editor-category-${item.id}`}
                              >
                                <span>{t(item.labelKey)}</span>
                                <Dropdown.ItemIndicator />
                              </Dropdown.Item>
                            ))}
                          </Dropdown.Menu>
                        </Dropdown.Popover>
                      </Dropdown>
                    </div>

                    <div className="proto-lib-field">
                      <span>{t('cloudEditor.library')}</span>
                      <Dropdown>
                        <Dropdown.Trigger className="template-editor-trigger" data-testid="template-editor-library-trigger">
                          <span className="template-editor-library">
                            <span
                              className="template-editor-dot"
                              style={{ background: activeLibrary === undefined ? '#94A3B8' : librarySwatches(activeLibrary)[0] ?? '#94A3B8' }}
                              aria-hidden="true"
                            />
                            <span>{activeLibrary === undefined ? form.libraryId : resolveLibraryCopy(activeLibrary, t).name}</span>
                          </span>
                          <ChevronDown size={12} aria-hidden="true" />
                        </Dropdown.Trigger>
                        <Dropdown.Popover className="proto-tpl-material-popover" placement="bottom right">
                          <Dropdown.Menu
                            aria-label={t('cloudEditor.library')}
                            selectionMode="single"
                            selectedKeys={[form.libraryId]}
                            onAction={(key) => { patch({ libraryId: String(key) }) }}
                          >
                            {props.libraries.map(item => (
                              <Dropdown.Item
                                key={item.id}
                                id={item.id}
                                textValue={resolveLibraryCopy(item, t).name}
                                data-testid={`template-editor-library-${item.id}`}
                              >
                                <span
                                  className="template-editor-dot"
                                  style={{ background: librarySwatches(item)[0] ?? '#94A3B8' }}
                                  aria-hidden="true"
                                />
                                <span>{resolveLibraryCopy(item, t).name}</span>
                                <Dropdown.ItemIndicator />
                              </Dropdown.Item>
                            ))}
                          </Dropdown.Menu>
                        </Dropdown.Popover>
                      </Dropdown>
                    </div>
                  </div>

                  {form.category === 'custom' && (
                    <label className="proto-lib-field">
                      <span>{t('cloudEditor.customCategory')}</span>
                      <input
                        className="proto-lib-input"
                        data-testid="template-editor-custom-category"
                        value={form.customCategoryLabel}
                        placeholder={t('cloudEditor.customCategoryPlaceholder')}
                        onChange={(event) => { patch({ customCategoryLabel: event.target.value }) }}
                      />
                    </label>
                  )}

                  <div className="proto-lib-field">
                    <div className="template-editor-pages-head">
                      <span>{t('cloudEditor.pages', { count: pageRows.length })}</span>
                      <div className="template-editor-pages-actions">
                        <Button
                          size="sm"
                          variant="secondary"
                          data-testid="template-editor-add-mobile"
                          onPress={() => { addPage('mobile') }}
                        >
                          <Plus size={12} aria-hidden="true" />
                          {t('cloudEditor.addMobilePage')}
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          data-testid="template-editor-add-desktop"
                          onPress={() => { addPage('desktop') }}
                        >
                          <Plus size={12} aria-hidden="true" />
                          {t('cloudEditor.addDesktopPage')}
                        </Button>
                      </div>
                    </div>

                    <div className="template-editor-pages" data-testid="template-editor-pages">
                      {pageRows.map((page, index) => (
                        <div key={page.key} className="template-editor-page-block">
                          <div
                            className={activePage?.key === page.key ? 'template-editor-page active' : 'template-editor-page'}
                            data-testid={`template-editor-page-${index}`}
                            data-selected={activePage?.key === page.key ? 'true' : 'false'}
                          >
                            <button
                              type="button"
                              className="template-editor-page-pick"
                              aria-label={page.name}
                              onClick={() => { setActiveKey(page.key) }}
                            >
                              <Chip size="sm" variant="soft" color={page.device === 'mobile' ? 'accent' : 'default'}>
                                {t(page.device === 'mobile' ? 'protoTpl.pageDeviceMobile' : 'protoTpl.pageDeviceDesktop')}
                              </Chip>
                            </button>
                            <input
                              className="template-editor-page-name"
                              data-testid={`template-editor-page-name-${index}`}
                              aria-label={t('cloudEditor.pageNamePlaceholder')}
                              placeholder={t('cloudEditor.pageNamePlaceholder')}
                              value={page.name}
                              onFocus={() => { setActiveKey(page.key) }}
                              onChange={(event) => { patchPage(page.key, { name: event.target.value }) }}
                            />
                            <Dropdown>
                              <Dropdown.Trigger
                                className="template-editor-pattern-trigger"
                                data-testid={`template-editor-page-pattern-${index}`}
                              >
                                <span data-testid={`template-editor-page-pattern-label-${index}`}>
                                  {page.pattern === 'custom'
                                    ? t('protoTpl.customPattern')
                                    : pagePatternName(
                                      patterns.find(item => item.id === page.pattern) ?? FALLBACK_PATTERN,
                                      t,
                                    )}
                                </span>
                                <ChevronDown size={12} aria-hidden="true" />
                              </Dropdown.Trigger>
                              <Dropdown.Popover className="proto-tpl-material-popover" placement="bottom right">
                                <Dropdown.Menu
                                  aria-label={t('cloudEditor.pattern')}
                                  selectionMode="single"
                                  selectedKeys={[page.pattern]}
                                  onAction={(key) => { choosePattern(page.key, String(key)) }}
                                >
                                  {patterns.filter(item => item.device === page.device).map(item => (
                                    <Dropdown.Item
                                      key={item.id}
                                      id={item.id}
                                      textValue={pagePatternName(item, t)}
                                      data-testid={`template-editor-pattern-${index}-${item.id}`}
                                    >
                                      <span>{pagePatternName(item, t)}</span>
                                      <Dropdown.ItemIndicator />
                                    </Dropdown.Item>
                                  ))}
                                  <Dropdown.Item
                                    key="custom"
                                    id="custom"
                                    textValue={t('protoTpl.customPattern')}
                                    data-testid={`template-editor-pattern-${index}-custom`}
                                  >
                                    <span>{t('protoTpl.customPattern')}</span>
                                    <Dropdown.ItemIndicator />
                                  </Dropdown.Item>
                                  <Dropdown.Item
                                    key="__new-pattern__"
                                    id="__new-pattern__"
                                    textValue={t('cloudEditor.newPattern')}
                                    data-testid={`template-editor-pattern-${index}-new`}
                                  >
                                    <span>{t('cloudEditor.newPattern')}</span>
                                  </Dropdown.Item>
                                </Dropdown.Menu>
                              </Dropdown.Popover>
                            </Dropdown>
                            <div className="template-editor-page-actions">
                              <Button
                                isIconOnly
                                size="sm"
                                variant="ghost"
                                data-testid={`template-editor-page-up-${index}`}
                                aria-label={t('cloudEditor.moveUp')}
                                isDisabled={index === 0}
                                onPress={() => { movePage(index) }}
                              >
                                <ArrowUp size={13} aria-hidden="true" />
                              </Button>
                              <Button
                                isIconOnly
                                size="sm"
                                variant="ghost"
                                data-testid={`template-editor-page-remove-${index}`}
                                aria-label={t('cloudEditor.removePage')}
                                onPress={() => { removePage(page.key) }}
                              >
                                <Trash2 size={13} aria-hidden="true" />
                              </Button>
                            </div>
                          </div>
                          {page.pattern === 'custom' && (
                            <input
                              className="template-editor-layout-note"
                              data-testid={`template-editor-page-note-${index}`}
                              aria-label={t('cloudEditor.layoutNote')}
                              placeholder={t('cloudEditor.layoutNotePlaceholder')}
                              value={page.layoutNote}
                              onFocus={() => { setActiveKey(page.key) }}
                              onChange={(event) => { patchPage(page.key, { layoutNote: event.target.value }) }}
                            />
                          )}
                          {issues.pages[page.key] !== undefined && (
                            <span
                              className="template-editor-error"
                              data-testid={`template-editor-page-error-${index}`}
                            >
                              {issues.pages[page.key]}
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>

                  <label className="proto-lib-field">
                    <span>{t('cloudEditor.designGuide')}</span>
                    <textarea
                      className="proto-lib-textarea"
                      rows={4}
                      data-testid="template-editor-guide"
                      value={form.designGuide}
                      placeholder={t('cloudEditor.designGuidePlaceholder')}
                      data-invalid={issues.guide === null ? 'false' : 'true'}
                      onChange={(event) => { patch({ designGuide: event.target.value }) }}
                    />
                    {issues.guide !== null && (
                      <span className="template-editor-error" data-testid="template-editor-guide-error">{issues.guide}</span>
                    )}
                  </label>
                </div>

                <aside className="template-editor-preview" data-testid="template-editor-preview">
                  <div className="template-editor-preview-head">
                    <strong>{activePage === undefined ? t('cloudEditor.previewEmpty') : activePage.name}</strong>
                    {activePage !== undefined && (
                      <Chip size="sm" variant="soft" color="accent">
                        {activePage.pattern === 'custom'
                          ? t('protoTpl.customPattern')
                          : pagePatternName(activePattern ?? FALLBACK_PATTERN, t)}
                      </Chip>
                    )}
                    <Button
                      size="sm"
                      variant="secondary"
                      className="template-editor-studio"
                      data-testid="template-editor-open-studio"
                      onPress={() => { void openInStudio() }}
                    >
                      <Wand2 size={12} aria-hidden="true" />
                      {t('protoTpl.openInStudio')}
                    </Button>
                  </div>
                  {studioNotice !== null && (
                    <p
                      className="template-editor-studio-note"
                      role="status"
                      data-testid="template-editor-studio-notice"
                    >
                      {studioNotice}
                    </p>
                  )}
                  <div className="template-editor-stage">
                    {activePage === undefined ? (
                      <p className="empty">{t('cloudEditor.previewEmpty')}</p>
                    ) : activePage.pattern === 'custom' ? (
                      <div className="template-editor-custom-note" data-testid="template-editor-custom-note">
                        <strong>{t('cloudEditor.previewCustom')}</strong>
                        <span>{activePage.layoutNote.trim() === '' ? t('cloudEditor.previewCustomHint') : activePage.layoutNote}</span>
                      </div>
                    ) : activePage.device === 'mobile' ? (
                      <div className="proto-pattern-phone-frame">
                        <iframe
                          className="proto-pattern-phone-iframe"
                          data-testid="template-editor-preview-iframe"
                          title={activePage.name}
                          sandbox="allow-scripts"
                          srcDoc={previewHtml}
                        />
                      </div>
                    ) : (
                      <div className="proto-pattern-desktop-frame">
                        <iframe
                          className="proto-pattern-desktop-iframe"
                          data-testid="template-editor-preview-iframe"
                          title={activePage.name}
                          sandbox="allow-scripts"
                          srcDoc={previewHtml}
                        />
                      </div>
                    )}
                  </div>
                </aside>
              </Modal.Body>
              <Modal.Footer className="template-editor-foot">
                <span className="template-editor-foot-note" data-testid="template-editor-target-note">
                  {isOfficial ? t('cloudEditor.subtitleOfficial') : t('cloudEditor.subtitleMine')}
                </span>
                <div className="template-editor-foot-actions">
                  {isOfficial ? (
                    <>
                      <Button
                        size="sm"
                        variant="secondary"
                        data-testid="template-editor-save-local"
                        isDisabled={busy}
                        onPress={saveOfficialLocal}
                      >
                        {t('cloudResources.saveLocalOnly')}
                      </Button>
                      <Button
                        size="sm"
                        variant="primary"
                        data-testid="template-editor-publish"
                        isDisabled={busy}
                        onPress={() => { void submitCloud(false) }}
                      >
                        {busy ? t('cloudEditor.saving') : t('cloudResources.uploadOverwrite')}
                      </Button>
                    </>
                  ) : (
                    <Button
                      size="sm"
                      variant="primary"
                      data-testid="template-editor-save"
                      isDisabled={busy}
                      onPress={saveLocal}
                    >
                      {busy ? t('cloudEditor.saving') : t('cloudEditor.saveMine')}
                    </Button>
                  )}
                </div>
              </Modal.Footer>
              <div className="template-editor-failure" aria-live="polite">
                {failure !== null && (
                  <>
                    <p className="problem" data-testid="template-editor-error">{failure.text}</p>
                    {conflict && (
                      <Button
                        size="sm"
                        variant="danger"
                        data-testid="template-editor-force-overwrite"
                        isDisabled={busy}
                        onPress={() => { void submitCloud(true) }}
                      >
                        {t('cloudResources.forceOverwrite')}
                      </Button>
                    )}
                    {failure.backup && (
                      <Button
                        size="sm"
                        variant="secondary"
                        data-testid="template-editor-export-backup"
                        onPress={exportBackup}
                      >
                        {t('cloudEditor.exportBackup')}
                      </Button>
                    )}
                    {failure.backup && <span className="template-editor-foot-note">{t('cloudEditor.errorKept')}</span>}
                  </>
                )}
              </div>
            </Modal.Dialog>
          </Modal.Container>
        </Modal.Backdrop>
      </Modal.Root>
      <PatternEditorModal
        t={t}
        isOpen={patternEditorOpen}
        onOpenChange={setPatternEditorOpen}
        mode="create"
        libraryId={form.libraryId}
        libraries={props.libraries}
        pagePatterns={patterns}
        {...(props.call === undefined ? {} : { call: props.call })}
      />
    </>
  )
}

/** 母版清单为空时的兜底条目；只用于展示未登记标识。 */
const FALLBACK_PATTERN: PrototypePagePattern = {
  id: 'mobile.home',
  device: 'mobile',
  nameKey: 'protoPattern.mobile.home.name',
  descriptionKey: 'protoPattern.mobile.home.desc',
  group: 'home',
  keywords: [],
}

/**
 * 由属性构造编辑器的初始表单。
 * @param props - 编辑器属性。
 * @param t - 取词函数。
 * @param seed - 页面键起始序号；只在 React 列表里保证唯一。
 * @returns 初始表单。
 */
function editorFormOf(props: TemplateEditorModalProps, t: Translate, seed: number): EditorForm {
  const source = props.mode === 'create' ? undefined : props.source
  if (source === undefined) {
    const pages = buildDefaultTemplatePages('dual', t).map((page, index) => ({
      key: `page-seed-${String(seed + index + 1)}`,
      name: page.name,
      device: deviceOfPage(page, 'dual'),
      pattern: page.pattern,
      layoutNote: page.layoutNote ?? '',
    }))
    return {
      name: '',
      category: 'retail',
      customCategoryLabel: '',
      libraryId: props.defaultLibraryId ?? props.libraries[0]?.id ?? 'soft-card',
      summary: '',
      designGuide: '',
      pages,
    }
  }
  const copySuffix = props.mode === 'copy-official' ? t('protoLib.copySuffix') : ''
  return {
    name: `${templateName(source, t)}${copySuffix}`,
    category: source.category,
    customCategoryLabel: source.customCategoryLabel ?? '',
    libraryId: source.libraryId,
    ...(source.theme === undefined ? {} : { theme: source.theme }),
    ...(source.accentOverride === undefined ? {} : { accentOverride: source.accentOverride }),
    summary: templateSummary(source, t),
    designGuide: templateDesignGuide(source, t),
    pages: source.pages.map((page, index) => ({
      key: `page-seed-${String(seed + index + 1)}`,
      name: templatePageName(page, source, t),
      device: deviceOfPage(page, source.portal),
      pattern: page.pattern,
      layoutNote: page.layoutNote ?? '',
    })),
  }
}

/**
 * 把表单折成模板草稿。
 * @param form - 编辑器表单。
 * @returns 可直接交给 `createUserTemplate` / `updateUserTemplate` 的草稿。
 */
function draftOfForm(form: EditorForm) {
  return {
    name: form.name.trim(),
    category: form.category,
    ...(form.category === 'custom' ? { customCategoryLabel: form.customCategoryLabel.trim() } : {}),
    portal: portalOfPages(form.pages),
    libraryId: form.libraryId,
    ...(form.theme === undefined ? {} : { theme: form.theme }),
    ...(form.accentOverride === undefined ? {} : { accentOverride: form.accentOverride }),
    summary: form.summary.trim(),
    pages: mappingsOfPages(form.pages),
    designGuide: form.designGuide.trim(),
  }
}
