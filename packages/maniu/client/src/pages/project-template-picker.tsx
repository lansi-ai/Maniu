/**
 * 全栈项目模板选择器：资源库「项目」Tab 与项目页启动向导共用。
 *
 * 左侧按分类筛选模板卡片，右侧确认端形态、预置模块、皮肤、项目名与目标目录。
 * 皮肤选择由调用方在项目创建后落盘设计系统；删除只对自建模板开放，并就地二次确认。
 */

import { useEffect, useMemo, useState } from 'react'
import type { JSX } from 'react'
import { Button, Chip } from '@heroui/react'
import {
  BookOpen, Building2, CalendarDays, KanbanSquare, Pencil, ShoppingBag, Sparkles, Star,
  type LucideIcon,
} from 'lucide-react'

import type { Translate } from '../locale.ts'
import {
  CloudAdminActions,
  CloudSyncBanner,
  CloudSyncChip,
  type CloudBinding,
} from '../cloud/resource-actions.tsx'
import { releaseCloudProjectStarter } from '../cloud/resources.ts'
import { ProjectInfoEditorModal } from './project-info-editor-modal.tsx'
import {
  createProjectFromTemplate,
  deleteUserProjectTemplate,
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

/** 创建成功后交给调用方的信息。 */
export interface TemplateCreatedProject {
  readonly targetDir: string
  readonly templateId: string
  readonly libraryId: string
}

/** 创建结果。 */
export type TemplateCreatedResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly message: string }

/** 模板选择器属性。 */
export interface ProjectTemplatePickerProps {
  readonly t: Translate
  /** 创建成功后的打开流程；由调用方负责 openWorkspace 与切换模式。 */
  readonly onCreated: (created: TemplateCreatedProject) => Promise<TemplateCreatedResult>
  /** 可选一元调用；测试注入假传输。 */
  readonly call?: ProjectTemplatesCall | undefined
  /** 递增后重新拉取模板列表。 */
  readonly refreshKey?: number
  /** 测试标识前缀；默认 `starter`，资源库使用 `resource-project`。 */
  readonly testIdPrefix?: string
  readonly className?: string
  /** 云端全栈项目；同 id 覆盖本地同名卡片。 */
  readonly cloudProjects?: readonly ProjectTemplateMeta[] | undefined
  /** 云端同步状态与管理员动作；缺省按没有云端维护能力处理。 */
  readonly cloud?: CloudBinding | undefined
  /** `create` 保留完整创建表单；`manage` 只读预览与维护。 */
  readonly mode?: 'manage' | 'create' | undefined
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

function countOf(templates: readonly ProjectTemplateMeta[], filter: CategoryFilter): number {
  if (filter === 'all') return templates.length
  if (filter === 'mine') return templates.filter(template => !template.builtin).length
  return templates.filter(template => template.category === filter).length
}

/**
 * 全栈项目模板选择器。
 * @param props - 取词、创建回调、刷新信号与测试前缀。
 * @returns 模板筛选、配置与创建面板。
 */
export function ProjectTemplatePicker(props: ProjectTemplatePickerProps): JSX.Element {
  const t = props.t
  const prefix = props.testIdPrefix ?? 'starter'
  const mode = props.mode ?? 'create'
  /**
   * 云端同步上下文；没有注入时按「本机模板库」处理：没有维护能力，所有云端条目视为已同步。
   * 项目启动向导复用同一个选择器，但它的目标是创建新项目，不参与云端维护。
   */
  const cloud: CloudBinding = props.cloud ?? {
    t,
    maintenance: false,
    statusOf: () => 'up_to_date',
    revisionOf: () => 0,
    installedRevisionOf: () => null,
    isDirty: () => false,
    upgrade: () => undefined,
    upload: () => undefined,
    archive: () => undefined,
    clearOverride: () => undefined,
  }
  const libraryState = usePrototypeLibraryState()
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
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [infoEditing, setInfoEditing] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  useEffect(() => {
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
  }, [props.call, props.refreshKey, t])

  const allTemplates = useMemo(() => {
    const merged = new Map(templates.map(template => [template.id, template] as const))
    for (const template of props.cloudProjects ?? []) merged.set(template.id, template)
    return [...merged.values()]
  }, [props.cloudProjects, templates])
  const visible = useMemo(() => allTemplates.filter((template) => {
    if (category === 'mine') return !template.builtin && template.cloudId === undefined
    if (category !== 'all' && template.category !== category) return false
    return true
  }), [allTemplates, category])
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
    setConfirmDeleteId(null)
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
    if (selected.cloudId !== undefined && cloud.installedRevisionOf(selected.cloudId) === null) {
      setError(t('cloudResources.needInstall'))
      return
    }
    if (targetDir.trim() === '') {
      setError(t('starter.targetRequired'))
      return
    }
    setBusy(true)
    setError(null)
    try {
      const released = selected.cloudId === undefined
        ? null
        : await releaseCloudProjectStarter({
          id: selected.cloudId,
          projectName: name,
          targetDir: targetDir.trim(),
          ...(customNote.trim() === '' ? {} : { customNote: customNote.trim() }),
        })
      const result = released ?? await createProjectFromTemplate({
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
    } catch (cause: unknown) {
      setError(t('starter.createFailed', { detail: cause instanceof Error ? cause.message : String(cause) }))
    } finally {
      setBusy(false)
    }
  }

  const remove = async (id: string): Promise<void> => {
    setConfirmDeleteId(null)
    const result = await deleteUserProjectTemplate(id, props.call)
    if (!result.ok) {
      setError(t('starter.deleteFailed', { detail: `${result.error.code}: ${result.error.message}` }))
      return
    }
    setTemplates(current => current.filter(template => template.id !== id))
    if (selectedId === id) setSelectedId('')
  }

  const renderCard = (template: ProjectTemplateMeta): JSX.Element => {
    const Icon = CATEGORY_ICONS[template.category]
    const isSelected = selected?.id === template.id
    const confirming = confirmDeleteId === template.id
    return (
      <article
        key={template.id}
        className={isSelected ? 'starter-card selected' : 'starter-card'}
        data-testid={`${prefix}-card-${template.id}`}
        data-selected={isSelected ? 'true' : 'false'}
        onClick={() => { selectTemplate(template) }}
      >
        <button
          type="button"
          className="starter-card-main"
          aria-pressed={isSelected}
          onClick={() => { selectTemplate(template) }}
        >
          <span className="starter-card-top">
            <span className="starter-card-icon" aria-hidden="true"><Icon size={21} /></span>
            <span className="starter-card-badges">
              <Chip size="sm" variant="soft" color="default">{t(categoryKey(template.category))}</Chip>
              {template.cloudId !== undefined && (
                <CloudSyncChip
                  t={t}
                  status={cloud.statusOf(template.cloudId)}
                  dirty={cloud.isDirty(template.cloudId)}
                  revision={cloud.revisionOf(template.cloudId)}
                  testId={`${prefix}-sync-${template.id}`}
                />
              )}
            </span>
          </span>
          <span className="starter-card-title">{template.name}</span>
          <span className="starter-card-summary">{template.summary}</span>
          <span className="starter-card-chips">
            <Chip size="sm" variant="soft" color="default">{t(portalKey(template.portal))}</Chip>
            <Chip size="sm" variant="soft" color="success">{t('easy.badgeReady')}</Chip>
          </span>
        </button>
        {!template.builtin && (
          <div className="starter-card-foot" onClick={(event) => { event.stopPropagation() }}>
            {confirming ? (
              <>
                <Button
                  size="sm"
                  variant="danger"
                  data-testid={`${prefix}-delete-confirm-${template.id}`}
                  onPress={() => { void remove(template.id) }}
                >
                  {t('protoTpl.deleteConfirm')}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  data-testid={`${prefix}-delete-cancel-${template.id}`}
                  onPress={() => { setConfirmDeleteId(null) }}
                >
                  {t('protoTpl.deleteCancel')}
                </Button>
              </>
            ) : (
              <Button
                size="sm"
                variant="ghost"
                data-testid={`${prefix}-delete-${template.id}`}
                onPress={() => { setConfirmDeleteId(template.id) }}
              >
                {t('protoTpl.delete')}
              </Button>
            )}
          </div>
        )}
      </article>
    )
  }

  return (
    <div className={props.className === undefined ? 'starter-layout' : `starter-layout ${props.className}`}>
      <div className="starter-catalog">
        <div className="starter-cat-row" role="group" aria-label={t('starter.catAll')}>
          {CATEGORY_FILTERS.map((item) => {
            const label = item.id === 'mine'
              ? t('starter.catMine', { count: countOf(allTemplates, 'mine') })
              : t(item.labelKey)
            return (
              <button
                key={item.id}
                type="button"
                className={category === item.id ? 'starter-cat active' : 'starter-cat'}
                data-testid={`${prefix}-cat-${item.id}`}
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
          <p className="empty" data-testid={`${prefix}-empty`}>{t('starter.empty')}</p>
        )}
        <div className="starter-grid">
          {visible.map(renderCard)}
        </div>
      </div>

      <aside className="starter-inspector" data-testid={`${prefix}-spec`}>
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
              {mode === 'manage' && cloud.maintenance && selected.cloudId !== undefined && (
                <Button
                  size="sm"
                  variant="secondary"
                  className="starter-info-edit"
                  data-testid={`${prefix}-info-edit`}
                  onPress={() => { setInfoEditing(true) }}
                >
                  <Pencil size={12} aria-hidden="true" />
                  {t('cloudEditor.projectInfoEdit')}
                </Button>
              )}
            </div>

            {selected.cloudId !== undefined && (
              <CloudSyncBanner
                t={t}
                status={cloud.statusOf(selected.cloudId)}
                revision={cloud.revisionOf(selected.cloudId)}
                installedRevision={cloud.installedRevisionOf(selected.cloudId)}
                dirty={cloud.isDirty(selected.cloudId)}
                onUpgrade={() => { cloud.upgrade(selected.cloudId ?? '') }}
                onUpload={cloud.maintenance ? () => { cloud.upload(selected.cloudId ?? '') } : undefined}
                testId={`${prefix}-sync-banner`}
              />
            )}

            {notice !== null && (
              <p className="detail-note" role="status" data-testid={`${prefix}-notice`}>{notice}</p>
            )}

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
                {mode === 'manage' ? (() => {
                  const library = libraryState.libraries.find(item => item.id === activeSkinId)
                  const color = library === undefined ? '#94A3B8' : librarySwatches(library)[0] ?? '#94A3B8'
                  return (
                    <span className="starter-skin active" data-testid={`${prefix}-skin-preview`}>
                      <span className="starter-skin-dot" style={{ background: color }} />
                      {library === undefined ? activeSkinId : resolveLibraryCopy(library, t).name}
                    </span>
                  )
                })() : SKIN_IDS.map((id) => {
                  const library = libraryState.libraries.find(item => item.id === id)
                  const color = library === undefined ? '#94A3B8' : librarySwatches(library)[0] ?? '#94A3B8'
                  return (
                    <button
                      key={id}
                      type="button"
                      className={activeSkinId === id ? 'starter-skin active' : 'starter-skin'}
                      data-testid={`${prefix}-skin-${id}`}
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

            {mode === 'create' && (
              <>
                <label className="starter-field">
                  <span>{t('starter.name')}</span>
                  <input
                    className="starter-input"
                    data-testid={`${prefix}-project-name`}
                    value={projectName}
                    placeholder={t('starter.namePlaceholder')}
                    onChange={(event) => { setProjectName(event.target.value) }}
                  />
                </label>

                <label className="starter-field">
                  <span>{t('starter.note')}</span>
                  <textarea
                    className="starter-input starter-textarea"
                    data-testid={`${prefix}-custom-note`}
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
                      data-testid={`${prefix}-target-dir`}
                      value={targetDir}
                      readOnly
                      placeholder={t('starter.targetDirPlaceholder')}
                    />
                    <Button
                      size="sm"
                      variant="secondary"
                      data-testid={`${prefix}-pick-dir`}
                      onPress={() => { void pickTarget() }}
                    >
                      {t('starter.pickDir')}
                    </Button>
                  </div>
                </div>

                <Button
                  variant="primary"
                  data-testid={`${prefix}-create`}
                  isDisabled={busy}
                  onPress={() => { void create() }}
                >
                  <Sparkles size={14} aria-hidden="true" />
                  {busy ? t('starter.creating') : t('starter.create')}
                </Button>
              </>
            )}
          </>
        )}
        {mode === 'manage' && cloud.maintenance && selected?.cloudId !== undefined && (
          <CloudAdminActions
            t={t}
            status={selected.cloudStatus ?? 'published'}
            canEdit
            canUpload={cloud.isDirty(selected.cloudId)}
            onEdit={() => { setInfoEditing(true) }}
            onArchive={() => { cloud.archive(selected.cloudId ?? '') }}
            onUpload={() => { cloud.upload(selected.cloudId ?? '') }}
            testId={prefix}
          />
        )}
        {error !== null && (
          <p className="problem starter-error" data-testid={`${prefix}-error`}>{error}</p>
        )}
      </aside>
      {selected !== undefined && selected.cloudId !== undefined && (
        <ProjectInfoEditorModal
          t={t}
          isOpen={infoEditing}
          onOpenChange={setInfoEditing}
          project={selected}
          libraries={libraryState.libraries}
          onSaved={(name) => { setNotice(t('cloudEditor.projectInfoSaved', { name })) }}
        />
      )}
    </div>
  )
}
