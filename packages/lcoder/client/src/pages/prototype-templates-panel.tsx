/**
 * 素材库「行业与我的模板」：左分类栏 + 顶部筛选 + 卡片网格 + 右侧真实逐页预览。
 *
 * 模板是生成原型的布局起点：这里只负责浏览、导入导出、删除自建模板与维护官方草稿，
 * 不编辑页面母版本身。页面与母版映射是可点击的高亮行，右栏按当前页实时渲染母版；
 * 放大弹窗内可切换素材与亮暗，右栏宽度可拖拽调整。
 *
 * 二级分组（行业模板 / 单页模板）由资源库顶栏与一级分区并排持有，面板只按 `group` 渲染内容。
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import type { JSX } from 'react'
import { Button, Chip, Dropdown, Modal, useOverlayState } from '@heroui/react'
import { ChevronDown, Maximize2, Pencil, Trash2, Wand2 } from 'lucide-react'

import type { MessageKey, Translate } from '../locale.ts'
import {
  CloudAdminActions,
  CloudSyncBanner,
  CloudSyncChip,
  type CloudBinding,
} from '../cloud/resource-actions.tsx'
import { PatternPreviewPane } from './pattern-preview-pane.tsx'
import { ScaledPatternFrame } from './scaled-pattern-frame.tsx'
import { PatternEditorModal, type PatternEditorMode } from './pattern-editor-modal.tsx'
import { TemplateEditorModal, type TemplateEditorMode } from './template-editor-modal.tsx'
import { buildCustomPagePreviewHtml, buildPatternPreviewHtml, PROTOTYPE_PAGE_PATTERNS, type PrototypePagePattern } from '../prototype/patterns.ts'
import { openTemplateInStudio } from '../prototype/studio-entry.ts'
import {
  librarySwatches,
  resolveLibraryCopy,
  resolvePrototypeLibrary,
  usePrototypeLibraryState,
} from '../prototype/libraries.ts'
import {
  deleteUserTemplate,
  templateCategoryLabelKey,
  templateDesignGuide,
  templateName,
  templatePageName,
  templatePortalLabelKey,
  templateSummary,
  usePrototypeTemplateState,
  type PrototypeTemplate,
  type TemplateIndustryCategory,
  type TemplatePortalKind,
} from '../prototype/templates.ts'

/** 模板库分类筛选：全部、我的模板或某个行业。 */
type CategoryFilter = 'all' | 'mine' | TemplateIndustryCategory

/** 端形态筛选。 */
type PortalFilter = 'all' | TemplatePortalKind

/** 模板库二级分组：行业模板或单页模板。 */
export type TemplatePanelGroup = 'industry' | 'patterns'

/** 模板库面板属性。 */
export interface PrototypeTemplatesPanelProps {
  readonly t: Translate
  /** 二级分组；由资源库顶栏的紧凑胶囊持有。 */
  readonly group: TemplatePanelGroup
  readonly onGroupChange: (group: TemplatePanelGroup) => void
  /** 资源库顶栏「新建模板」按钮打开的编辑器；缺省由面板自己管理。 */
  readonly createOpen?: boolean | undefined
  readonly onCreateOpenChange?: ((open: boolean) => void) | undefined
  /** 工作区作用域会话号；「在 Studio 中精调」只用它定位规格库，不借用需求编号。 */
  readonly scopeSessionId?: string | null | undefined
  /** 云端官方模板；同 id 覆盖内置模板。 */
  readonly cloudTemplates?: readonly PrototypeTemplate[] | undefined
  /** 云端同步状态、管理员动作与取词；缺省按没有云端维护能力处理。 */
  readonly cloud: CloudBinding
  /** 可选用母版池：内置 10 套 + 已安装的云端单页模板。 */
  readonly pagePatterns?: readonly PrototypePagePattern[] | undefined
  /** 资源库列表用母版：内置 + 全部云端单页模板，含未获取的条目。 */
  readonly railPatterns?: readonly PrototypePagePattern[] | undefined
}

function categoryLabel(category: TemplateIndustryCategory, t: Translate): string {
  return t(templateCategoryLabelKey(category))
}

function portalLabel(portal: TemplatePortalKind, t: Translate): string {
  return t(templatePortalLabelKey(portal))
}

function matchesQuery(template: PrototypeTemplate, query: string, t: Translate): boolean {
  const needle = query.trim().toLowerCase()
  if (needle === '') return true
  const haystack = [
    templateName(template, t),
    templateSummary(template, t),
    categoryLabel(template.category, t),
    template.customCategoryLabel ?? '',
    templateDesignGuide(template, t),
    ...template.pages.map(page => `${templatePageName(page, template, t)} ${page.pattern}`),
  ].join(' ').toLowerCase()
  return haystack.includes(needle)
}

/**
 * 行业与我的模板面板。
 * @param props - 取词函数与使用回调。
 * @returns 模板库工作区。
 */
export function PrototypeTemplatesPanel(props: PrototypeTemplatesPanelProps): JSX.Element {
  const t = props.t
  const templateState = usePrototypeTemplateState()
  const libraryState = usePrototypeLibraryState()
  const [category, setCategory] = useState<CategoryFilter>('all')
  const [portalFilter, setPortalFilter] = useState<PortalFilter>('all')
  const [query, setQuery] = useState('')
  const [selectedId, setSelectedId] = useState<string>(templateState.templates[0]?.id ?? '')
  const [activePageIndex, setActivePageIndex] = useState(0)
  const [previewLibraryId, setPreviewLibraryId] = useState<string | null>(null)
  const [previewTheme, setPreviewTheme] = useState<'light' | 'dark'>('light')
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [inspectorWidth, setInspectorWidth] = useState(420)
  const [dragging, setDragging] = useState(false)
  const [zoomOpen, setZoomOpen] = useState(false)
  const [editor, setEditor] = useState<{
    readonly mode: TemplateEditorMode
    readonly source?: PrototypeTemplate
  } | null>(null)
  const [patternEditor, setPatternEditor] = useState<{
    readonly mode: PatternEditorMode
    readonly source?: PrototypePagePattern
  } | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const dragRef = useRef<{ readonly startX: number; readonly startWidth: number } | null>(null)
  const patterns = props.pagePatterns ?? PROTOTYPE_PAGE_PATTERNS

  const allTemplates = useMemo(() => {
    const merged = new Map(templateState.templates.map(template => [template.id, template] as const))
    for (const template of props.cloudTemplates ?? []) merged.set(template.id, template)
    return [...merged.values()]
  }, [props.cloudTemplates, templateState.templates])

  const counts = (filter: CategoryFilter): number => {
    if (filter === 'all') return allTemplates.length
    if (filter === 'mine') return allTemplates.filter(template => !template.builtin && template.cloudId === undefined).length
    return allTemplates.filter(template => template.category === filter).length
  }

  const visible = allTemplates.filter((template) => {
    if (category === 'mine' && (template.builtin || template.cloudId !== undefined)) return false
    if (category !== 'all' && category !== 'mine' && template.category !== category) return false
    if (portalFilter !== 'all' && template.portal !== portalFilter) return false
    return matchesQuery(template, query, t)
  })
  const selected = visible.find(template => template.id === selectedId) ?? visible[0]

  const selectTemplate = (template: PrototypeTemplate): void => {
    setSelectedId(template.id)
    setPreviewLibraryId(null)
    setConfirmDeleteId(null)
    setZoomOpen(false)
  }

  const activeLibrary = resolvePrototypeLibrary(previewLibraryId ?? selected?.libraryId, libraryState)
  const pageCount = selected?.pages.length ?? 0
  const pageIndex = pageCount === 0 ? 0 : Math.min(activePageIndex, pageCount - 1)
  const activePage = selected?.pages[pageIndex]
  const activeDevice: 'mobile' | 'desktop' = activePage === undefined
    ? 'mobile'
    : activePage.pattern.startsWith('desktop.') || (activePage.pattern === 'custom' && selected?.portal === 'desktop')
      ? 'desktop'
      : 'mobile'
  const activePageCustomHtml = activePage?.customHtml?.trim() ?? ''
  const activePageHtml = activePage === undefined
    ? ''
    : activePageCustomHtml !== ''
      ? buildCustomPagePreviewHtml(activeLibrary, activePageCustomHtml, previewTheme)
      : activePage.pattern === 'custom'
        ? ''
        : buildPatternPreviewHtml(activeLibrary, activePage.pattern, previewTheme, t, patterns)
  const zoomOverlay = useOverlayState({ isOpen: zoomOpen, onOpenChange: setZoomOpen })

  useEffect(() => {
    setActivePageIndex(0)
  }, [selected?.id])

  useEffect(() => {
    if (!dragging) return
    const move = (event: PointerEvent): void => {
      const drag = dragRef.current
      if (drag === null) return
      const next = Math.min(760, Math.max(340, drag.startWidth + drag.startX - event.clientX))
      setInspectorWidth(next)
    }
    const end = (): void => {
      dragRef.current = null
      setDragging(false)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
    }
  }, [dragging])

  const handleDelete = (id: string): void => {
    deleteUserTemplate(id)
    setConfirmDeleteId(null)
    if (selectedId === id) setSelectedId('')
  }

  const openEditor = (mode: TemplateEditorMode, source?: PrototypeTemplate): void => {
    setNotice(null)
    setEditor(source === undefined ? { mode } : { mode, source })
  }

  const openPatternEditor = (mode: PatternEditorMode, source?: PrototypePagePattern): void => {
    setNotice(null)
    setPatternEditor(source === undefined ? { mode } : { mode, source })
  }

  const isOfficial = selected !== undefined && (selected.builtin || selected.cloudId !== undefined)
  const createEditorOpen = props.createOpen === true
  const activeEditor = createEditorOpen ? { mode: 'create' as const } : editor

  const openStudioForActivePage = async (): Promise<void> => {
    setNotice(null)
    if (selected === undefined || activePage === undefined) {
      setNotice(t('protoTpl.studioNeedsPage'))
      return
    }
    const result = await openTemplateInStudio({
      scopeSessionId: props.scopeSessionId,
      template: selected,
      activePageIndex: pageIndex,
      library: activeLibrary,
      theme: previewTheme,
      t,
      patterns,
    })
    if (!result.ok) setNotice(result.reason)
  }

  const renderCard = (template: PrototypeTemplate): JSX.Element => {
    const isSelected = selected?.id === template.id
    const isConfirming = confirmDeleteId === template.id
    const library = resolvePrototypeLibrary(template.libraryId, libraryState)
    return (
      <article
        key={template.id}
        className={isSelected ? 'proto-tpl-card selected' : 'proto-tpl-card'}
        data-testid="proto-tpl-card"
        data-template-id={template.id}
        data-selected={isSelected ? 'true' : 'false'}
      >
        <button
          type="button"
          className="proto-tpl-card-main"
          data-testid={`proto-tpl-card-${template.id}`}
          aria-pressed={isSelected}
          onClick={() => { selectTemplate(template) }}
        >
          <span className="proto-tpl-card-top">
            <span className={template.builtin ? 'proto-tpl-badge official' : 'proto-tpl-badge mine'}>
              {template.builtin ? categoryLabel(template.category, t) : t('protoTpl.badgeMine')}
            </span>
            <span className="proto-tpl-badge">{portalLabel(template.portal, t)}</span>
            {template.cloudId !== undefined && (
              <CloudSyncChip
                t={t}
                status={props.cloud.statusOf(template.cloudId)}
                dirty={props.cloud.isDirty(template.cloudId)}
                revision={props.cloud.revisionOf(template.cloudId)}
                testId={`proto-tpl-sync-${template.id}`}
              />
            )}
          </span>
          <span className="proto-tpl-card-title">{templateName(template, t)}</span>
          <span className="proto-tpl-card-summary">{templateSummary(template, t)}</span>
        </button>
        <div className="proto-tpl-card-foot">
          <span className="proto-tpl-card-meta">
            {t('protoTpl.stylePages', {
              library: resolveLibraryCopy(library, t).name,
              count: template.pages.length,
            })}
          </span>
          {isConfirming ? (
            <div className="proto-lib-delete-confirm-bar" data-testid={`proto-tpl-delete-confirm-bar-${template.id}`}>
              <span className="proto-lib-delete-hint">{t('protoTpl.deleteHint')}</span>
              <div className="proto-lib-action-group">
                <Button
                  size="sm"
                  variant="danger"
                  data-testid={`proto-tpl-delete-confirm-${template.id}`}
                  onPress={() => { handleDelete(template.id) }}
                >
                  {t('protoTpl.deleteConfirm')}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  data-testid={`proto-tpl-delete-cancel-${template.id}`}
                  onPress={() => { setConfirmDeleteId(null) }}
                >
                  {t('protoTpl.deleteCancel')}
                </Button>
              </div>
            </div>
          ) : (
            <>
              {!template.builtin && (
                <Button
                  size="sm"
                  variant="ghost"
                  data-testid={`proto-tpl-delete-${template.id}`}
                  aria-label={t('protoTpl.delete')}
                  onPress={() => { setConfirmDeleteId(template.id) }}
                >
                  <Trash2 size={13} aria-hidden="true" />
                </Button>
              )}
            </>
          )}
        </div>
      </article>
    )
  }

  return (
    <section className="proto-tpl-panel" data-testid="proto-tpl-panel">
      {notice !== null && (
        <p className="detail-note proto-tpl-notice" role="status" data-testid="proto-tpl-notice">{notice}</p>
      )}

      {props.group === 'patterns' ? (
        <PatternPreviewPane
          t={t}
          libraries={libraryState.libraries}
          patterns={props.railPatterns ?? patterns}
          initialLibraryId={selected?.libraryId}
          cloud={props.cloud}
          {...(props.cloud.maintenance
            ? {
              onCreatePattern: () => { openPatternEditor('create') },
              onEditPattern: (pattern: PrototypePagePattern) => { openPatternEditor('edit', pattern) },
            }
            : {})}
        />
      ) : (
        <div className="proto-tpl-workspace">
          <aside className="proto-tpl-rail" aria-label={t('protoTpl.allTemplates')}>
            {([
              { id: 'all' as const, key: 'protoTpl.allTemplates' },
              { id: 'mine' as const, key: 'protoTpl.myTemplates' },
            ] as const).map(item => (
              <button
                key={item.id}
                type="button"
                className={category === item.id ? 'proto-tpl-cat active' : 'proto-tpl-cat'}
                data-testid={`proto-tpl-cat-${item.id}`}
                aria-pressed={category === item.id}
                onClick={() => { setCategory(item.id) }}
              >
                <span>{t(item.key)}</span>
                <span className="proto-tpl-cat-count">{counts(item.id)}</span>
              </button>
            ))}
            <div className="proto-tpl-rail-divider" />
            {(['retail', 'booking', 'crm', 'community', 'productivity', 'healthcare'] as const).map((id) => {
              const labelKey: MessageKey = templateCategoryLabelKey(id)
              return (
                <button
                  key={id}
                  type="button"
                  className={category === id ? 'proto-tpl-cat active' : 'proto-tpl-cat'}
                  data-testid={`proto-tpl-cat-${id}`}
                  aria-pressed={category === id}
                  onClick={() => { setCategory(id) }}
                >
                  <span>{t(labelKey)}</span>
                  <span className="proto-tpl-cat-count">{counts(id)}</span>
                </button>
              )
            })}
          </aside>

          <div className="proto-tpl-main">
            <div className="proto-tpl-toolbar">
              <div className="proto-tpl-toolbar-left">
                <input
                  className="proto-lib-input proto-tpl-search"
                  data-testid="proto-tpl-search"
                  value={query}
                  aria-label={t('protoTpl.searchPlaceholder')}
                  placeholder={t('protoTpl.searchPlaceholder')}
                  onChange={(event) => { setQuery(event.target.value) }}
                />
                <div className="proto-lib-seg" role="group" aria-label={t('protoTpl.portalAll')}>
                  {([{ id: 'all' as const, label: t('protoTpl.portalAll') },
                    ...(['dual', 'mobile', 'desktop'] as const).map(id => ({
                      id,
                      label: portalLabel(id, t),
                    }))]).map(item => (
                    <button
                      key={item.id}
                      type="button"
                      className={portalFilter === item.id ? 'proto-lib-seg-item proto-lib-seg-on' : 'proto-lib-seg-item'}
                      data-testid={`proto-tpl-portal-${item.id}`}
                      aria-pressed={portalFilter === item.id}
                      onClick={() => { setPortalFilter(item.id) }}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div
              className="proto-tpl-body"
              style={{ gridTemplateColumns: `minmax(0, 1fr) 6px ${String(inspectorWidth)}px` }}
            >
              <div className="proto-tpl-grid-wrap">
                {visible.length === 0
                  ? <p className="empty" data-testid="proto-tpl-empty">{t('protoTpl.empty')}</p>
                  : <div className="proto-tpl-grid">{visible.map(renderCard)}</div>}
              </div>

              <div
                className={dragging ? 'proto-tpl-resize active' : 'proto-tpl-resize'}
                data-testid="proto-tpl-resize"
                role="separator"
                aria-orientation="vertical"
                aria-label={t('protoTpl.resizeInspector')}
                onPointerDown={(event) => {
                  event.preventDefault()
                  dragRef.current = { startX: event.clientX, startWidth: inspectorWidth }
                  setDragging(true)
                }}
                onDoubleClick={() => { setInspectorWidth(420) }}
              />

              <aside className="proto-tpl-inspector" data-testid="proto-tpl-detail">
                {selected === undefined
                  ? <p className="empty">{t('protoTpl.empty')}</p>
                  : (
                    <>
                      <div className="proto-tpl-inspector-body">
                        <header className="proto-tpl-inspector-head">
                          <h3 data-testid="proto-tpl-detail-name">{templateName(selected, t)}</h3>
                          <div className="proto-tpl-detail-actions" data-testid="proto-tpl-detail-actions">
                            {!isOfficial && (
                              <Button
                                size="sm"
                                variant="secondary"
                                data-testid="proto-tpl-edit-mine"
                                onPress={() => { openEditor('edit-local', selected) }}
                              >
                                <Pencil size={12} aria-hidden="true" />
                                {t('protoTpl.editMine')}
                              </Button>
                            )}
                            {isOfficial && props.cloud.maintenance && (
                              <Button
                                size="sm"
                                variant="secondary"
                                data-testid="proto-tpl-open-studio"
                                onPress={() => { void openStudioForActivePage() }}
                              >
                                <Wand2 size={12} aria-hidden="true" />
                                {t('protoTpl.openInStudio')}
                              </Button>
                            )}
                            {isOfficial && (
                              <Button
                                size="sm"
                                variant="ghost"
                                data-testid="proto-tpl-copy-official"
                                onPress={() => { openEditor('copy-official', selected) }}
                              >
                                {t('protoTpl.copyOfficial')}
                              </Button>
                            )}
                          </div>
                        </header>

                        {selected.cloudId !== undefined && (
                          <CloudSyncBanner
                            t={t}
                            status={props.cloud.statusOf(selected.cloudId)}
                            revision={props.cloud.revisionOf(selected.cloudId)}
                            installedRevision={props.cloud.installedRevisionOf(selected.cloudId)}
                            dirty={props.cloud.isDirty(selected.cloudId)}
                            onUpgrade={() => { props.cloud.upgrade(selected.cloudId ?? '') }}
                            onUpload={props.cloud.maintenance
                              ? () => { props.cloud.upload(selected.cloudId ?? '') }
                              : undefined}
                            testId="proto-tpl-detail-sync"
                          />
                        )}

                        <section className="proto-tpl-preview-box">
                          <div className="proto-tpl-preview-head">
                            <div className="proto-tpl-preview-title">
                              <span data-testid="proto-tpl-active-page">
                                {activePage === undefined
                                  ? t('protoTpl.empty')
                                  : templatePageName(activePage, selected, t)}
                              </span>
                              <Chip size="sm" variant="soft" color="default" data-testid="proto-tpl-active-device">
                                {t(activeDevice === 'mobile' ? 'protoTpl.pageDeviceMobile' : 'protoTpl.pageDeviceDesktop')}
                              </Chip>
                            </div>
                            <div className="proto-tpl-preview-actions">
                              <button
                                type="button"
                                className="proto-tpl-theme"
                                data-testid="proto-tpl-preview-theme"
                                onClick={() => { setPreviewTheme(current => current === 'light' ? 'dark' : 'light') }}
                              >
                                {previewTheme === 'light' ? '☾' : '☀'}
                              </button>
                              <Button
                                size="sm"
                                variant="secondary"
                                data-testid="proto-tpl-zoom-open"
                                isDisabled={activePage === undefined}
                                onPress={() => { setZoomOpen(true) }}
                              >
                                <Maximize2 size={13} aria-hidden="true" />
                                {t('protoTpl.zoomPreview')}
                              </Button>
                            </div>
                          </div>
                          <div className="proto-tpl-preview-stage" data-theme={previewTheme}>
                            {activePage === undefined ? (
                              <p className="empty">{t('protoTpl.empty')}</p>
                            ) : activePageHtml === '' ? (
                              <div className="proto-tpl-custom-placeholder" data-testid="proto-tpl-custom-placeholder">
                                <strong>{t('protoTpl.customPattern')}</strong>
                                <span>{t('protoTpl.customPatternHint')}</span>
                              </div>
                            ) : (
                              <ScaledPatternFrame
                                device={activeDevice}
                                title={templatePageName(activePage, selected, t)}
                                html={activePageHtml}
                                theme={previewTheme}
                                testId="proto-tpl-preview-iframe"
                                iframeStyle={dragging ? { pointerEvents: 'none' } : undefined}
                              />
                            )}
                          </div>
                        </section>

                        <section className="proto-tpl-section">
                          <h4>{t('protoTpl.detailPages', { count: selected.pages.length })}</h4>
                          <div className="proto-tpl-page-list">
                            {selected.pages.map((page, index) => (
                              <button
                                key={`${page.pattern}-${String(index)}`}
                                type="button"
                                className={index === pageIndex ? 'proto-tpl-page-row active' : 'proto-tpl-page-row'}
                                data-testid={`proto-tpl-page-${index}`}
                                data-selected={index === pageIndex ? 'true' : 'false'}
                                aria-pressed={index === pageIndex}
                                onClick={() => { setActivePageIndex(index) }}
                              >
                                <span className="proto-tpl-page-name">{templatePageName(page, selected, t)}</span>
                                <span className="proto-tpl-page-code">{page.pattern}</span>
                              </button>
                            ))}
                          </div>
                        </section>

                        <section className="proto-tpl-section">
                          <h4>{t('protoTpl.detailGuide')}</h4>
                          <ul className="proto-tpl-guide" data-testid="proto-tpl-detail-guide">
                            {templateDesignGuide(selected, t).split(/\r?\n/u).filter(Boolean).map((line, index) => (
                              <li key={index}>{line}</li>
                            ))}
                          </ul>
                        </section>
                      </div>
                      {selected.cloudId !== undefined && props.cloud.maintenance && (
                        <CloudAdminActions
                          t={t}
                          status={selected.cloudStatus ?? 'published'}
                          canEdit
                          canUpload={props.cloud.isDirty(selected.cloudId)}
                          onEdit={() => { openEditor('edit-official', selected) }}
                          onArchive={() => { props.cloud.archive(selected.cloudId ?? '') }}
                          onUpload={() => { props.cloud.upload(selected.cloudId ?? '') }}
                          testId="proto-tpl-detail"
                        />
                      )}
                    </>
                  )}
              </aside>
            </div>
          </div>
        </div>
      )}
      {selected !== undefined && (
        <Modal.Root state={zoomOverlay}>
          <Modal.Backdrop isDismissable variant="transparent" className="glass-modal-backdrop">
            <Modal.Container placement="center" size="lg" className="glass-modal">
              <Modal.Dialog className="glass-modal-panel proto-tpl-zoom-modal" data-testid="proto-tpl-zoom-modal">
                <Modal.Header className="proto-tpl-zoom-head">
                  <div className="proto-tpl-zoom-title">
                    <Modal.Heading>{templateName(selected, t)}</Modal.Heading>
                    {activePage !== undefined && (
                      <>
                        <Chip size="sm" variant="soft" color="default">
                          {templatePageName(activePage, selected, t)}
                        </Chip>
                        <Chip size="sm" variant="soft" color="accent">{activePage.pattern}</Chip>
                      </>
                    )}
                  </div>
                  <div className="proto-tpl-zoom-actions">
                    <Dropdown>
                      <Dropdown.Trigger
                        className="proto-tpl-material-trigger"
                        data-testid="proto-tpl-material-trigger"
                      >
                        <span
                          className="proto-tpl-material-dot"
                          style={{ background: librarySwatches(activeLibrary)[0] ?? '#94A3B8' }}
                          aria-hidden="true"
                        />
                        <span>
                          {t('protoTpl.previewStyle', { name: resolveLibraryCopy(activeLibrary, t).name })}
                        </span>
                        <ChevronDown size={12} aria-hidden="true" />
                      </Dropdown.Trigger>
                      <Dropdown.Popover className="proto-tpl-material-popover" placement="bottom left">
                        <Dropdown.Menu
                          aria-label={t('protoTpl.previewStyleAria')}
                          selectionMode="single"
                          selectedKeys={[activeLibrary.id]}
                          onAction={(key) => { setPreviewLibraryId(String(key)) }}
                        >
                          {libraryState.libraries.map(library => (
                            <Dropdown.Item
                              key={library.id}
                              id={library.id}
                              textValue={resolveLibraryCopy(library, t).name}
                              data-testid={`proto-tpl-material-${library.id}`}
                            >
                              <span
                                className="proto-tpl-material-dot"
                                style={{ background: librarySwatches(library)[0] ?? '#94A3B8' }}
                                aria-hidden="true"
                              />
                              <span>{resolveLibraryCopy(library, t).name}</span>
                              <Dropdown.ItemIndicator />
                            </Dropdown.Item>
                          ))}
                        </Dropdown.Menu>
                      </Dropdown.Popover>
                    </Dropdown>
                    <button
                      type="button"
                      className="proto-tpl-theme"
                      data-testid="proto-tpl-zoom-theme"
                      aria-label={t('protoTpl.zoomTheme')}
                      onClick={() => { setPreviewTheme(current => current === 'light' ? 'dark' : 'light') }}
                    >
                      {previewTheme === 'light' ? '☾' : '☀'}
                    </button>
                    <Modal.CloseTrigger data-testid="proto-tpl-zoom-close" aria-label={t('protoLib.modalClose')} />
                  </div>
                </Modal.Header>
                <Modal.Body className="proto-tpl-zoom-body">
                  <nav className="proto-tpl-zoom-pages" aria-label={t('protoTpl.detailPages', { count: selected.pages.length })}>
                    {selected.pages.map((page, index) => (
                      <button
                        key={`${page.pattern}-${String(index)}`}
                        type="button"
                        className={index === pageIndex ? 'proto-tpl-zoom-page active' : 'proto-tpl-zoom-page'}
                        data-testid={`proto-tpl-zoom-page-${index}`}
                        aria-pressed={index === pageIndex}
                        onClick={() => { setActivePageIndex(index) }}
                      >
                        <span>{templatePageName(page, selected, t)}</span>
                        <small>{page.pattern}</small>
                      </button>
                    ))}
                  </nav>
                  <div className="proto-tpl-zoom-canvas">
                    {activePage === undefined ? (
                      <p className="empty">{t('protoTpl.empty')}</p>
                    ) : activePageHtml === '' ? (
                      <div className="proto-tpl-custom-placeholder">
                        <strong>{t('protoTpl.customPattern')}</strong>
                        <span>{t('protoTpl.customPatternHint')}</span>
                      </div>
                    ) : (
                      <ScaledPatternFrame
                        device={activeDevice}
                        title={templatePageName(activePage, selected, t)}
                        html={activePageHtml}
                        theme={previewTheme}
                        testId="proto-tpl-zoom-iframe"
                        fixed
                      />
                    )}
                  </div>
                </Modal.Body>
              </Modal.Dialog>
            </Modal.Container>
          </Modal.Backdrop>
        </Modal.Root>
      )}
      <TemplateEditorModal
        t={t}
        isOpen={activeEditor !== null}
        onOpenChange={(open) => {
          if (open) return
          if (createEditorOpen) props.onCreateOpenChange?.(false)
          setEditor(null)
        }}
        mode={activeEditor?.mode ?? 'create'}
        {...(activeEditor?.source === undefined ? {} : { source: activeEditor.source })}
        libraries={libraryState.libraries}
        defaultLibraryId={libraryState.defaultLibraryId}
        pagePatterns={patterns}
        {...(props.scopeSessionId === undefined ? {} : { scopeSessionId: props.scopeSessionId })}
        onSaved={(saved) => {
          setSelectedId(saved.id)
          setNotice(t('cloudEditor.savedMine', { name: saved.name }))
        }}
        onSavedLocal={() => { setNotice(t('cloudResources.savedLocal')) }}
        onPublished={(name) => { setNotice(t('cloudEditor.savedCloud', { name })) }}
      />
      <PatternEditorModal
        t={t}
        isOpen={patternEditor !== null}
        onOpenChange={(open) => { if (!open) setPatternEditor(null) }}
        mode={patternEditor?.mode ?? 'create'}
        {...(patternEditor?.source === undefined ? {} : { source: patternEditor.source })}
        libraries={libraryState.libraries}
        libraryId={selected?.libraryId}
        pagePatterns={patterns}
        onSavedLocal={() => { setNotice(t('cloudResources.savedLocal')) }}
        onPublished={(pattern) => { setNotice(t('patEditor.saved', { name: pattern.name ?? pattern.id })) }}
      />
    </section>
  )
}
