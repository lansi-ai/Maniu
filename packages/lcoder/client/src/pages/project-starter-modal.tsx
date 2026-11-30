/**
 * 从项目模板新建项目的向导。
 *
 * 左侧按行业筛选模板卡片，右侧确认端形态、预置模块、初始皮肤、项目名与保存目录。
 * 模板只决定骨架与推荐皮肤；业务字段仍由项目里的 MVP 需求正文承接。创建成功后
 * 交回调用方打开新工作区，并在 App 里按所选皮肤落盘设计系统。
 */

import { useEffect, useState } from 'react'
import type { JSX } from 'react'
import { Button, Chip, Modal, Tabs, useOverlayState } from '@heroui/react'
import {
  BookOpen, Building2, CalendarDays, KanbanSquare, ShoppingBag, Sparkles, Star,
  type LucideIcon,
} from 'lucide-react'

import type { Translate } from '../locale.ts'
import {
  createProjectFromTemplate,
  listProjectTemplates,
  type ProjectTemplateCategory,
  type ProjectTemplateMeta,
  type ProjectTemplatePortal,
  type ProjectTemplatesCall,
} from '../project-templates/remote.ts'
import {
  librarySwatches,
  resolveLibraryCopy,
  usePrototypeLibraryState,
} from '../prototype/libraries.ts'
import { pickDirectory } from '../workspace/use-workspaces.ts'

/** 创建成功后交给 App 的信息；`libraryId` 用于落盘用户选择的皮肤。 */
export interface StarterCreatedProject {
  readonly targetDir: string
  readonly templateId: string
  readonly libraryId: string
}

/** 创建结果；失败时由弹窗就地展示原因。 */
export type StarterCreatedResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly message: string }

/** 模板向导属性。 */
export interface ProjectStarterModalProps {
  readonly t: Translate
  readonly isOpen: boolean
  readonly onOpenChange: (open: boolean) => void
  /** 打开一个已有目录，作为空白项目。 */
  readonly onOpenExisting: () => void
  /** 模板释放成功后打开新项目；失败原因回显在弹窗里。 */
  readonly onCreated: (created: StarterCreatedProject) => Promise<StarterCreatedResult>
  /** 可选一元调用；测试注入假传输。 */
  readonly call?: ProjectTemplatesCall | undefined
}

type CategoryFilter = 'all' | 'mine' | ProjectTemplateCategory

const CATEGORY_FILTERS: readonly { readonly id: CategoryFilter; readonly labelKey: Parameters<Translate>[0] }[] = [
  { id: 'all', labelKey: 'starter.catAll' },
  { id: 'mine', labelKey: 'starter.catMine' },
  { id: 'retail', labelKey: 'starter.category.retail' },
  { id: 'booking', labelKey: 'starter.category.booking' },
  { id: 'crm', labelKey: 'starter.category.crm' },
  { id: 'community', labelKey: 'starter.category.community' },
  { id: 'kanban', labelKey: 'starter.category.kanban' },
]

/** 固定 4 套初始皮肤；与素材库真实 id 对齐。 */
const SKIN_IDS = ['soft-card', 'modern-glass', 'crisp-compact', 'minimal-linear'] as const

const CATEGORY_ICONS: Readonly<Record<ProjectTemplateCategory, LucideIcon>> = {
  retail: ShoppingBag,
  booking: CalendarDays,
  crm: Building2,
  community: BookOpen,
  kanban: KanbanSquare,
  custom: Star,
}

function portalKey(portal: ProjectTemplatePortal): 'starter.portalDual' | 'starter.portalMobile' | 'starter.portalDesktop' {
  if (portal === 'mobile') return 'starter.portalMobile'
  if (portal === 'desktop') return 'starter.portalDesktop'
  return 'starter.portalDual'
}

function categoryKey(category: ProjectTemplateCategory): Parameters<Translate>[0] {
  const keys: Readonly<Record<ProjectTemplateCategory, Parameters<Translate>[0]>> = {
    retail: 'starter.category.retail',
    booking: 'starter.category.booking',
    crm: 'starter.category.crm',
    community: 'starter.category.community',
    kanban: 'starter.category.kanban',
    custom: 'starter.category.custom',
  }
  return keys[category]
}

function templateCount(templates: readonly ProjectTemplateMeta[], filter: CategoryFilter): number {
  if (filter === 'all') return templates.length
  if (filter === 'mine') return templates.filter(template => !template.builtin).length
  return templates.filter(template => template.category === filter).length
}

/**
 * 项目模板向导。
 * @param props - 取词、开关状态、创建回调与可选调用注入。
 * @returns 向导弹窗。
 */
export function ProjectStarterModal(props: ProjectStarterModalProps): JSX.Element {
  const t = props.t
  const overlay = useOverlayState({ isOpen: props.isOpen, onOpenChange: props.onOpenChange })
  const libraryState = usePrototypeLibraryState()
  const [tab, setTab] = useState<'template' | 'blank'>('template')
  const [templates, setTemplates] = useState<readonly ProjectTemplateMeta[]>([])
  const [loading, setLoading] = useState(false)
  const [category, setCategory] = useState<CategoryFilter>('all')
  const [selectedId, setSelectedId] = useState('')
  const [skinId, setSkinId] = useState<string | null>(null)
  const [projectName, setProjectName] = useState('')
  const [customNote, setCustomNote] = useState('')
  const [targetDir, setTargetDir] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!props.isOpen) return
    let active = true
    setLoading(true)
    setError(null)
    void listProjectTemplates(props.call).then((result) => {
      if (!active) return
      setLoading(false)
      if (!result.ok) {
        setError(t('starter.loadFailed', { detail: `${result.error.code}: ${result.error.message}` }))
        return
      }
      const all = [...result.value.builtin, ...result.value.user]
      setTemplates(all)
      setSelectedId(current => all.some(template => template.id === current) ? current : all[0]?.id ?? '')
    })
    return () => { active = false }
  }, [props.call, props.isOpen, t])

  const visible = templates.filter((template) => {
    if (category === 'mine') return !template.builtin
    if (category !== 'all' && template.category !== category) return false
    return true
  })
  const selected = visible.find(template => template.id === selectedId) ?? visible[0]
  const activeSkinId = skinId ?? selected?.libraryId ?? 'soft-card'

  useEffect(() => {
    if (selected !== undefined) setProjectName(selected.name)
  }, [selected?.id])

  const selectTemplate = (template: ProjectTemplateMeta): void => {
    setSelectedId(template.id)
    setSkinId(null)
    setProjectName(template.name)
    setError(null)
  }

  const pickTarget = async (): Promise<void> => {
    try {
      const picked = await pickDirectory(targetDir === '' ? undefined : targetDir)
      if (picked !== null) setTargetDir(picked)
    } catch (cause: unknown) {
      setError(t('starter.pickDirFailed', { detail: cause instanceof Error ? cause.message : String(cause) }))
    }
  }

  const create = async (): Promise<void> => {
    if (selected === undefined || busy) return
    const name = projectName.trim()
    if (name === '') {
      setError(t('starter.nameRequired'))
      return
    }
    if (targetDir.trim() === '') {
      setError(t('starter.targetRequired'))
      return
    }
    setBusy(true)
    setError(null)
    try {
      const result = await createProjectFromTemplate({
        templateId: selected.id,
        projectName: name,
        targetDir: targetDir.trim(),
        ...(customNote.trim() === '' ? {} : { customNote: customNote.trim() }),
      }, props.call)
      if (!result.ok) {
        setError(t('starter.createFailed', { detail: `${result.error.code}: ${result.error.message}` }))
        return
      }
      const opened = await props.onCreated({
        targetDir: result.value.targetDir,
        templateId: selected.id,
        libraryId: activeSkinId,
      })
      if (!opened.ok) {
        setError(opened.message)
        return
      }
      props.onOpenChange(false)
    } catch (cause: unknown) {
      setError(t('starter.createFailed', { detail: cause instanceof Error ? cause.message : String(cause) }))
    } finally {
      setBusy(false)
    }
  }

  const renderTemplateCard = (template: ProjectTemplateMeta): JSX.Element => {
    const Icon = CATEGORY_ICONS[template.category]
    const isSelected = selected?.id === template.id
    const library = libraryState.libraries.find(item => item.id === template.libraryId)
    return (
      <button
        key={template.id}
        type="button"
        className={isSelected ? 'starter-card selected' : 'starter-card'}
        data-testid={`starter-card-${template.id}`}
        data-selected={isSelected ? 'true' : 'false'}
        aria-pressed={isSelected}
        onClick={() => { selectTemplate(template) }}
      >
        <span className="starter-card-top">
          <span className="starter-card-icon" aria-hidden="true"><Icon size={21} /></span>
          <span className="starter-card-badges">
            <Chip size="sm" variant="soft" color={template.builtin ? 'accent' : 'default'}>
              {template.builtin ? t('starter.badgeOfficial') : t('starter.badgeMine')}
            </Chip>
            <Chip size="sm" variant="soft" color="default">{t(categoryKey(template.category))}</Chip>
          </span>
        </span>
        <span className="starter-card-title">{template.name}</span>
        <span className="starter-card-summary">{template.summary}</span>
        <span className="starter-card-chips">
          <Chip size="sm" variant="soft" color="default">{t(portalKey(template.portal))}</Chip>
          <Chip size="sm" variant="soft" color="default">
            {library === undefined ? template.libraryId : resolveLibraryCopy(library, t).name}
          </Chip>
        </span>
      </button>
    )
  }

  return (
    <Modal.Root state={overlay}>
      <Modal.Backdrop isDismissable={!busy} variant="transparent" className="glass-modal-backdrop">
        <Modal.Container placement="center" size="lg" className="glass-modal">
          <Modal.Dialog className="glass-modal-panel starter-modal-panel" data-testid="project-starter-modal">
            <Modal.Header>
              <Modal.Heading>{t('starter.title')}</Modal.Heading>
              <Modal.CloseTrigger data-testid="starter-close" aria-label={t('starter.close')} />
            </Modal.Header>
            <Modal.Body>
              <Tabs
                selectedKey={tab}
                onSelectionChange={(key) => {
                  if (key === 'template' || key === 'blank') {
                    setTab(key)
                    setError(null)
                  }
                }}
                aria-label={t('starter.tabsLabel')}
              >
                <Tabs.ListContainer>
                  <Tabs.List aria-label={t('starter.tabsLabel')}>
                    <Tabs.Tab id="template" data-testid="starter-tab-template" className="relative z-10 whitespace-nowrap">
                      <Tabs.Indicator />
                      {t('starter.tabTemplate')}
                    </Tabs.Tab>
                    <Tabs.Tab id="blank" data-testid="starter-tab-blank" className="relative z-10 whitespace-nowrap">
                      <Tabs.Indicator />
                      {t('starter.tabBlank')}
                    </Tabs.Tab>
                  </Tabs.List>
                </Tabs.ListContainer>
              </Tabs>

              {tab === 'blank' ? (
                <div className="starter-blank" data-testid="starter-blank">
                  <p>{t('starter.blankDesc')}</p>
                  <Button
                    variant="secondary"
                    data-testid="starter-open-existing"
                    onPress={() => {
                      props.onOpenChange(false)
                      props.onOpenExisting()
                    }}
                  >
                    {t('starter.blankAction')}
                  </Button>
                </div>
              ) : (
                <div className="starter-layout">
                  <div className="starter-catalog">
                    <div className="starter-cat-row" role="group" aria-label={t('starter.catAll')}>
                      {CATEGORY_FILTERS.map((item) => {
                        const label = item.id === 'mine'
                          ? t('starter.catMine', { count: templateCount(templates, 'mine') })
                          : t(item.labelKey)
                        return (
                          <button
                            key={item.id}
                            type="button"
                            className={category === item.id ? 'starter-cat active' : 'starter-cat'}
                            data-testid={`starter-cat-${item.id}`}
                            aria-pressed={category === item.id}
                            onClick={() => { setCategory(item.id) }}
                          >
                            {label}
                          </button>
                        )
                      })}
                    </div>

                    {loading && <p className="starter-hint">{t('starter.loading')}</p>}
                    {!loading && visible.length === 0 && (
                      <p className="empty" data-testid="starter-empty">{t('starter.empty')}</p>
                    )}
                    <div className="starter-grid">
                      {visible.map(renderTemplateCard)}
                    </div>
                  </div>

                  <aside className="starter-inspector" data-testid="starter-spec">
                    {selected === undefined ? (
                      <p className="empty">{t('starter.empty')}</p>
                    ) : (
                      <>
                        <div className="starter-spec-head">
                          <span className="starter-card-icon" aria-hidden="true">
                            {(() => {
                              const Icon = CATEGORY_ICONS[selected.category]
                              return <Icon size={22} />
                            })()}
                          </span>
                          <div>
                            <strong>{selected.name}</strong>
                            <span>{selected.summary}</span>
                          </div>
                        </div>

                        <dl className="starter-specs">
                          <div><dt>{t('starter.specPortal')}</dt><dd>{t(portalKey(selected.portal))}</dd></div>
                          <div><dt>{t('starter.specStack')}</dt><dd>{t('starter.specStackValue')}</dd></div>
                          <div><dt>{t('starter.specDatabase')}</dt><dd className="starter-ok">{t('starter.specDatabaseValue')}</dd></div>
                        </dl>

                        <section className="starter-section">
                          <h3>{t('starter.modules')}</h3>
                          <div className="starter-modules">
                            {selected.modules.map(module => <Chip key={module} size="sm" variant="soft">{module}</Chip>)}
                          </div>
                        </section>

                        <section className="starter-section">
                          <h3>{t('starter.skin')}</h3>
                          <div className="starter-skins">
                            {SKIN_IDS.map((id) => {
                              const library = libraryState.libraries.find(item => item.id === id)
                              const color = library === undefined ? '#94A3B8' : librarySwatches(library)[0] ?? '#94A3B8'
                              return (
                                <button
                                  key={id}
                                  type="button"
                                  className={activeSkinId === id ? 'starter-skin active' : 'starter-skin'}
                                  data-testid={`starter-skin-${id}`}
                                  aria-pressed={activeSkinId === id}
                                  onClick={() => { setSkinId(id) }}
                                >
                                  <span className="starter-skin-dot" style={{ background: color }} />
                                  {library === undefined ? id : resolveLibraryCopy(library, t).name}
                                </button>
                              )
                            })}
                          </div>
                        </section>

                        <label className="starter-field">
                          <span>{t('starter.name')}</span>
                          <input
                            className="starter-input"
                            data-testid="starter-project-name"
                            value={projectName}
                            placeholder={t('starter.namePlaceholder')}
                            onChange={(event) => { setProjectName(event.target.value) }}
                          />
                        </label>

                        <label className="starter-field">
                          <span>{t('starter.note')}</span>
                          <textarea
                            className="starter-input starter-textarea"
                            data-testid="starter-custom-note"
                            rows={2}
                            value={customNote}
                            placeholder={t('starter.notePlaceholder')}
                            onChange={(event) => { setCustomNote(event.target.value) }}
                          />
                        </label>

                        <div className="starter-field">
                          <span>{t('starter.targetDir')}</span>
                          <div className="starter-dir-row">
                            <input
                              className="starter-input"
                              data-testid="starter-target-dir"
                              value={targetDir}
                              readOnly
                              placeholder={t('starter.targetDirPlaceholder')}
                            />
                            <Button
                              size="sm"
                              variant="secondary"
                              data-testid="starter-pick-dir"
                              onPress={() => { void pickTarget() }}
                            >
                              {t('starter.pickDir')}
                            </Button>
                          </div>
                        </div>

                        <Button
                          variant="primary"
                          data-testid="starter-create"
                          isDisabled={busy}
                          onPress={() => { void create() }}
                        >
                          <Sparkles size={14} aria-hidden="true" />
                          {busy ? t('starter.creating') : t('starter.create')}
                        </Button>
                      </>
                    )}
                  </aside>
                </div>
              )}
              {error !== null && (
                <p className="problem starter-error" data-testid="starter-error">{error}</p>
              )}
            </Modal.Body>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal.Root>
  )
}
