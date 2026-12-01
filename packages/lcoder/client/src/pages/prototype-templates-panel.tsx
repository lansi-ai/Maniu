/**
 * 素材库「行业与我的模板」：左分类栏 + 顶部筛选 + 卡片网格 + 右侧实时换肤详情。
 *
 * 模板是生成原型的布局起点：这里只负责浏览、导入导出、删除自建模板与维护官方草稿，
 * 不编辑页面母版本身。预览用设计系统色点切换素材库，跨项目保存在本机。
 */

import { useState, useMemo } from 'react'
import type { JSX } from 'react'
import { Button, Tabs } from '@heroui/react'
import { Trash2 } from 'lucide-react'

import type { MessageKey, Translate } from '../locale.ts'
import { CloudResourceActions } from '../cloud/resource-actions.tsx'
import type { CloudResourceStatus } from '../cloud/resources.ts'
import { PatternPreviewPane } from './pattern-preview-pane.tsx'
import {
  librarySwatches,
  resolveLibraryCopy,
  resolvePrototypeLibrary,
  usePrototypeLibraryState,
  type PrototypeLibrary,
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

/** 模板库面板属性。 */
export interface PrototypeTemplatesPanelProps {
  readonly t: Translate
  /** 云端官方模板；同 id 覆盖内置模板。 */
  readonly cloudTemplates?: readonly PrototypeTemplate[] | undefined
  readonly maintenance?: boolean | undefined
  readonly onCloudStatus?: ((template: PrototypeTemplate, status: CloudResourceStatus) => void) | undefined
  readonly onCloudDelete?: ((template: PrototypeTemplate) => void) | undefined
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
 * 模板缩略示意：手机或桌面骨架，只用设计系统色点表达换肤。
 * @param props - 目标端与素材库。
 * @returns 无文案的缩略画框。
 */
function TemplateMiniDevice(props: {
  readonly portal: 'mobile' | 'desktop'
  readonly library: PrototypeLibrary
}): JSX.Element {
  const [accent = '#2563EB', secondary = '#94A3B8', canvas = '#F4F5F7'] = librarySwatches(props.library)
  if (props.portal === 'mobile') {
    return (
      <span className="proto-tpl-mini-phone" aria-hidden="true">
        <span className="proto-tpl-mini-screen" style={{ background: canvas }}>
          <span className="proto-tpl-mini-hero" style={{ background: accent }} />
          <span className="proto-tpl-mini-icon-row">
            {[0, 1, 2, 3].map(index => (
              <span key={index} className="proto-tpl-mini-icon" style={{ background: secondary }} />
            ))}
          </span>
          <span className="proto-tpl-mini-card-row">
            <span className="proto-tpl-mini-block" style={{ background: '#FFFFFF' }} />
            <span className="proto-tpl-mini-block" style={{ background: '#FFFFFF' }} />
          </span>
        </span>
      </span>
    )
  }
  return (
    <span className="proto-tpl-mini-desk" aria-hidden="true">
      <span className="proto-tpl-mini-side" style={{ borderColor: secondary }}>
        <span className="proto-tpl-mini-side-bar" style={{ background: accent }} />
        <span className="proto-tpl-mini-side-bar" style={{ background: secondary }} />
        <span className="proto-tpl-mini-side-bar" style={{ background: secondary }} />
      </span>
      <span className="proto-tpl-mini-main" style={{ background: canvas }}>
        <span className="proto-tpl-mini-kpis">
          {[0, 1, 2].map(index => (
            <span key={index} className="proto-tpl-mini-kpi" style={{ background: '#FFFFFF' }} />
          ))}
        </span>
        <span className="proto-tpl-mini-table" style={{ background: '#FFFFFF', borderColor: secondary }} />
      </span>
    </span>
  )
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
  const [previewPortal, setPreviewPortal] = useState<'mobile' | 'desktop'>('mobile')
  const [previewLibraryId, setPreviewLibraryId] = useState<string | null>(null)
  const [previewTheme, setPreviewTheme] = useState<'light' | 'dark'>('light')
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [group, setGroup] = useState<'industry' | 'patterns'>('industry')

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
    setPreviewPortal(template.portal === 'desktop' ? 'desktop' : 'mobile')
    setPreviewLibraryId(null)
    setConfirmDeleteId(null)
  }

  const previewLibrary = resolvePrototypeLibrary(previewLibraryId ?? selected?.libraryId, libraryState)
  const previewPortalKind = selected === undefined
    ? 'mobile'
    : selected.portal === 'desktop' ? 'desktop' : selected.portal === 'mobile' ? 'mobile' : previewPortal

  const handleDelete = (id: string): void => {
    deleteUserTemplate(id)
    setConfirmDeleteId(null)
    if (selectedId === id) setSelectedId('')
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
            {template.cloudStatus === 'draft' && (
              <span className="proto-tpl-badge" data-testid={`proto-tpl-draft-${template.id}`}>
                {t('cloudResources.statusDraft')}
              </span>
            )}
            <span className="proto-tpl-badge">{portalLabel(template.portal, t)}</span>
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
          {template.cloudId !== undefined && props.maintenance === true && (
            <CloudResourceActions
              t={t}
              resource={{ id: template.cloudId, status: template.cloudStatus ?? 'published' }}
              onStatus={(status) => { props.onCloudStatus?.(template, status) }}
              onDelete={() => { props.onCloudDelete?.(template) }}
            />
          )}
        </div>
      </article>
    )
  }

  return (
    <section className="proto-tpl-panel" data-testid="proto-tpl-panel">
      <Tabs
        className="proto-tpl-group-tabs"
        selectedKey={group}
        onSelectionChange={(key) => {
          if (key === 'industry' || key === 'patterns') setGroup(key)
        }}
        aria-label={t('protoTpl.groupAria')}
      >
        <Tabs.ListContainer>
          <Tabs.List aria-label={t('protoTpl.groupAria')}>
            {(['industry', 'patterns'] as const).map(item => (
              <Tabs.Tab
                key={item}
                id={item}
                data-testid={`proto-tpl-group-${item}`}
                className="relative z-10 whitespace-nowrap"
              >
                <Tabs.Indicator />
                {t(item === 'industry' ? 'protoTpl.groupIndustry' : 'protoTpl.groupPatterns')}
              </Tabs.Tab>
            ))}
          </Tabs.List>
        </Tabs.ListContainer>
      </Tabs>

      {group === 'patterns' ? (
        <PatternPreviewPane
          t={t}
          libraries={libraryState.libraries}
          initialLibraryId={selected?.libraryId}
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

            <div className="proto-tpl-body">
              <div className="proto-tpl-grid-wrap">
                {visible.length === 0
                  ? <p className="empty" data-testid="proto-tpl-empty">{t('protoTpl.empty')}</p>
                  : <div className="proto-tpl-grid">{visible.map(renderCard)}</div>}
              </div>

              <aside className="proto-tpl-inspector" data-testid="proto-tpl-detail">
                {selected === undefined
                  ? <p className="empty">{t('protoTpl.empty')}</p>
                  : (
                    <>
                      <div className="proto-tpl-inspector-body">
                        <header className="proto-tpl-inspector-head">
                          <h3 data-testid="proto-tpl-detail-name">{templateName(selected, t)}</h3>
                        </header>

                        <section className="proto-tpl-preview-box">
                          <div className="proto-tpl-preview-head">
                            <span>{t('protoTpl.detailPreview')}</span>
                            <div className="proto-tpl-preview-actions">
                              {selected.portal === 'dual' && (
                                <div className="proto-lib-seg" role="group" aria-label={t('protoTpl.detailPreview')}>
                                  {(['mobile', 'desktop'] as const).map(kind => (
                                    <button
                                      key={kind}
                                      type="button"
                                      className={previewPortal === kind ? 'proto-lib-seg-item proto-lib-seg-on' : 'proto-lib-seg-item'}
                                      data-testid={`proto-tpl-preview-${kind}`}
                                      aria-pressed={previewPortal === kind}
                                      onClick={() => { setPreviewPortal(kind) }}
                                    >
                                      {kind === 'mobile' ? t('protoTpl.previewMobile') : t('protoTpl.previewDesktop')}
                                    </button>
                                  ))}
                                </div>
                              )}
                              <button
                                type="button"
                                className="proto-tpl-theme"
                                data-testid="proto-tpl-preview-theme"
                                onClick={() => { setPreviewTheme(current => current === 'light' ? 'dark' : 'light') }}
                              >
                                {previewTheme === 'light' ? '☾' : '☀'}
                              </button>
                            </div>
                          </div>
                          <div className="proto-tpl-preview-stage" data-theme={previewTheme}>
                            <TemplateMiniDevice portal={previewPortalKind} library={previewLibrary} />
                          </div>
                          <div className="proto-tpl-skin-dots" role="group" aria-label={t('protoTpl.previewSkin')}>
                            {libraryState.libraries.map((library) => {
                              const swatches = librarySwatches(library)
                              return (
                                <button
                                  key={library.id}
                                  type="button"
                                  className={previewLibrary.id === library.id ? 'proto-tpl-skin-dot active' : 'proto-tpl-skin-dot'}
                                  style={{ background: swatches[0] ?? '#94A3B8' }}
                                  title={resolveLibraryCopy(library, t).name}
                                  aria-label={resolveLibraryCopy(library, t).name}
                                  data-testid={`proto-tpl-skin-${library.id}`}
                                  onClick={() => { setPreviewLibraryId(library.id) }}
                                />
                              )
                            })}
                          </div>
                        </section>

                        <section className="proto-tpl-section">
                          <h4>{t('protoTpl.detailPages', { count: selected.pages.length })}</h4>
                          <div className="proto-tpl-page-list">
                            {selected.pages.map((page, index) => (
                              <div key={`${page.pattern}-${String(index)}`} className="proto-tpl-page-row">
                                <span className="proto-tpl-page-name">{templatePageName(page, selected, t)}</span>
                                <span className="proto-tpl-page-code">{page.pattern}</span>
                              </div>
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
                    </>
                  )}
              </aside>
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
