/**
 * 把当前项目存为自建模板的极简弹窗。
 *
 * 骨架源码始终打包；需求框架、原型与设计系统、示例种子数据可逐项取消。
 * 脱敏规则（`.git`、依赖、环境文件、数据库与大文件）由 Kernel 统一执行。
 */

import { useEffect, useState } from 'react'
import type { JSX } from 'react'
import { Button, Dropdown, Modal, useOverlayState } from '@heroui/react'
import { ChevronDown } from 'lucide-react'

import type { Translate } from '../locale.ts'
import {
  saveProjectTemplateFromWorkspace,
  type ProjectTemplateCategory,
  type ProjectTemplatesCall,
} from '../project-templates/remote.ts'
import {
  CLOUD_RESOURCES_CHANGED_EVENT,
  publishCloudProjectStarter,
  useCloudResourceList,
} from '../cloud/resources.ts'
import { usePrototypeLibraryState } from '../prototype/libraries.ts'

/** 可保存的行业分类。 */
const CATEGORY_KEYS: readonly {
  readonly id: ProjectTemplateCategory
  readonly labelKey: Parameters<Translate>[0]
}[] = [
  { id: 'retail', labelKey: 'starter.category.retail' },
  { id: 'booking', labelKey: 'starter.category.booking' },
  { id: 'crm', labelKey: 'starter.category.crm' },
  { id: 'community', labelKey: 'starter.category.community' },
  { id: 'kanban', labelKey: 'starter.category.kanban' },
  { id: 'custom', labelKey: 'starter.category.custom' },
]

/** 存为模板弹窗属性。 */
export interface SaveProjectTemplateModalProps {
  readonly t: Translate
  readonly isOpen: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly workspacePath: string
  readonly defaultName: string
  /** 保存成功后通知 App 弹 toast。 */
  readonly onSaved: (name: string) => void
  /** 发布到慢牛云成功后的通知。 */
  readonly onCloudPublished?: ((name: string) => void) | undefined
  /** 管理员才显示云端发布目标。 */
  readonly maintenance?: boolean | undefined
  /** 可选一元调用；测试注入假传输。 */
  readonly call?: ProjectTemplatesCall | undefined
}

/**
 * 存为项目模板弹窗。
 * @param props - 当前工作区、默认名称与保存回调。
 * @returns 极简保存弹窗。
 */
export function SaveProjectTemplateModal(props: SaveProjectTemplateModalProps): JSX.Element {
  const t = props.t
  const overlay = useOverlayState({ isOpen: props.isOpen, onOpenChange: props.onOpenChange })
  const libraryState = usePrototypeLibraryState()
  const [name, setName] = useState(props.defaultName)
  const [category, setCategory] = useState<ProjectTemplateCategory>('custom')
  const [target, setTarget] = useState<'local' | 'published'>('local')
  const [publishMode, setPublishMode] = useState<'create' | 'update'>('create')
  const [updateTargetId, setUpdateTargetId] = useState('')
  const [updateNote, setUpdateNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [phase, setPhase] = useState<'idle' | 'packing'>('idle')
  const [error, setError] = useState<string | null>(null)
  /** 云端已有新版本：保留打包现场，等用户确认强制覆盖。 */
  const [conflict, setConflict] = useState(false)
  const [includeRequirements, setIncludeRequirements] = useState(true)
  const [includeDesignSystem, setIncludeDesignSystem] = useState(true)
  const [includeSeedData, setIncludeSeedData] = useState(true)
  const officialProjects = useCloudResourceList({
    kind: 'project-starter',
    enabled: props.isOpen && props.maintenance === true,
  })
  const updateTarget = officialProjects.items.find(item => item.id === updateTargetId)

  useEffect(() => {
    if (!props.isOpen) return
    setName(props.defaultName)
    setCategory('custom')
    setTarget('local')
    setPublishMode('create')
    setUpdateTargetId('')
    setUpdateNote('')
    setPhase('idle')
    setIncludeRequirements(true)
    setIncludeDesignSystem(true)
    setIncludeSeedData(true)
    setError(null)
    setConflict(false)
  }, [props.defaultName, props.isOpen])

  /**
   * 保存到本机，或打包发布到慢牛云并直接上线。
   * @param force - 409 冲突后用户确认强制覆盖云端最新版本。
   */
  const save = async (force = false): Promise<void> => {
    const trimmed = name.trim()
    if (trimmed === '' || busy) {
      setError(t('saveTemplate.nameRequired'))
      return
    }
    if (target !== 'local' && publishMode === 'update' && updateTarget === undefined) {
      setError(t('cloudEditor.projectTargetMissing'))
      return
    }
    setBusy(true)
    setError(null)
    if (target !== 'local') {
      setPhase('packing')
      const overwriting = publishMode === 'update' && updateTarget !== undefined
      const published = await publishCloudProjectStarter({
        workspacePath: props.workspacePath,
        name: trimmed,
        category,
        summary: updateNote.trim() === '' ? trimmed : updateNote.trim(),
        portal: 'dual',
        libraryId: libraryState.defaultLibraryId,
        modules: [],
        status: 'published',
        ...(overwriting
          ? { id: updateTarget.id, expectedRevision: updateTarget.revision }
          : {}),
        ...(force ? { forceOverwrite: true } : {}),
      })
      setBusy(false)
      setPhase('idle')
      if (!published.ok) {
        if (!force && (published.error.code === 'conflict' || published.error.code === 'idempotency_conflict')) {
          setConflict(true)
          setError(t('cloudResources.conflictRetained'))
          return
        }
        setError(t('cloudResources.publishFailed', { detail: published.error.message }))
        return
      }
      setConflict(false)
      props.onOpenChange(false)
      props.onCloudPublished?.(trimmed)
      window.dispatchEvent(new Event(CLOUD_RESOURCES_CHANGED_EVENT))
      return
    }
    const result = await saveProjectTemplateFromWorkspace({
      workspacePath: props.workspacePath,
      name: trimmed,
      category,
      includeRequirements,
      includeDesignSystem,
      includeSeedData,
    }, props.call)
    setBusy(false)
    setPhase('idle')
    if (!result.ok) {
      setError(t('saveTemplate.failed', { detail: `${result.error.code}: ${result.error.message}` }))
      return
    }
    props.onOpenChange(false)
    props.onSaved(result.value.template.name)
  }

  return (
    <Modal.Root state={overlay}>
      <Modal.Backdrop isDismissable={!busy} variant="transparent" className="glass-modal-backdrop">
        <Modal.Container placement="center" size="md" className="glass-modal">
          <Modal.Dialog className="glass-modal-panel" data-testid="save-project-template-modal">
            <Modal.Header>
              <Modal.Heading>{t('saveTemplate.title')}</Modal.Heading>
              <Modal.CloseTrigger data-testid="save-template-close" aria-label={t('saveTemplate.close')} />
            </Modal.Header>
            <Modal.Body>
              <div className="proto-lib-form">
                <label className="proto-lib-field">
                  <span>{t('saveTemplate.name')}</span>
                  <input
                    className="proto-lib-input"
                    data-testid="save-template-name"
                    value={name}
                    placeholder={t('saveTemplate.namePlaceholder')}
                    onChange={(event) => { setName(event.target.value) }}
                  />
                </label>
                <div className="proto-lib-field">
                  <span>{t('saveTemplate.category')}</span>
                  <Dropdown>
                    <Dropdown.Trigger className="template-editor-trigger" data-testid="save-template-category-trigger">
                      <span>
                        {t(CATEGORY_KEYS.find(item => item.id === category)?.labelKey ?? 'starter.category.custom')}
                      </span>
                      <ChevronDown size={12} aria-hidden="true" />
                    </Dropdown.Trigger>
                    <Dropdown.Popover className="proto-tpl-material-popover" placement="bottom left">
                      <Dropdown.Menu
                        aria-label={t('saveTemplate.category')}
                        selectionMode="single"
                        selectedKeys={[category]}
                        onAction={(key) => {
                          const next = CATEGORY_KEYS.find(item => item.id === String(key))
                          if (next !== undefined) setCategory(next.id)
                        }}
                      >
                        {CATEGORY_KEYS.map(item => (
                          <Dropdown.Item
                            key={item.id}
                            id={item.id}
                            textValue={t(item.labelKey)}
                            data-testid={`save-template-category-${item.id}`}
                          >
                            <span>{t(item.labelKey)}</span>
                            <Dropdown.ItemIndicator />
                          </Dropdown.Item>
                        ))}
                      </Dropdown.Menu>
                    </Dropdown.Popover>
                  </Dropdown>
                </div>

                {props.maintenance === true && (
                  <div className="proto-lib-field" data-testid="save-template-target">
                    <span>{t('cloudResources.saveTarget')}</span>
                    <div className="cloud-target-options">
                      {(['local', 'published'] as const).map(option => (
                        <button
                          key={option}
                          type="button"
                          className="cloud-target-option"
                          data-selected={target === option ? 'true' : 'false'}
                          data-testid={`save-template-target-${option}`}
                          onClick={() => { setTarget(option) }}
                        >
                          {t(option === 'local'
                            ? 'cloudResources.saveTargetLocal'
                            : 'cloudResources.saveTargetPublished')}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {props.maintenance === true && target !== 'local' && (
                  <div className="proto-lib-field" data-testid="save-template-publish-mode">
                    <span>{t('cloudEditor.projectMode')}</span>
                    <div className="cloud-target-options">
                      {(['create', 'update'] as const).map(mode => (
                        <button
                          key={mode}
                          type="button"
                          className="cloud-target-option"
                          data-selected={publishMode === mode ? 'true' : 'false'}
                          data-testid={`save-template-mode-${mode}`}
                          onClick={() => { setPublishMode(mode) }}
                        >
                          {t(mode === 'create'
                            ? 'cloudEditor.projectModeCreate'
                            : 'cloudEditor.projectModeUpdate')}
                        </button>
                      ))}
                    </div>
                    {publishMode === 'update' && (
                      <>
                        <Dropdown>
                          <Dropdown.Trigger
                            className="template-editor-trigger"
                            data-testid="save-template-update-trigger"
                          >
                            <span>
                              {updateTarget === undefined
                                ? t('cloudEditor.projectTargetMissing')
                                : t('cloudEditor.projectTargetLabel', {
                                  name: updateTarget.name,
                                  version: updateTarget.revision,
                                })}
                            </span>
                            <ChevronDown size={12} aria-hidden="true" />
                          </Dropdown.Trigger>
                          <Dropdown.Popover className="proto-tpl-material-popover" placement="bottom left">
                            <Dropdown.Menu
                              aria-label={t('cloudEditor.projectTarget')}
                              selectionMode="single"
                              selectedKeys={updateTargetId === '' ? [] : [updateTargetId]}
                              onAction={(key) => { setUpdateTargetId(String(key)) }}
                            >
                              {officialProjects.items.map(item => (
                                <Dropdown.Item
                                  key={item.id}
                                  id={item.id}
                                  textValue={item.name}
                                  data-testid={`save-template-update-${item.id}`}
                                >
                                  <span>
                                    {t('cloudEditor.projectTargetLabel', {
                                      name: item.name,
                                      version: item.revision,
                                    })}
                                  </span>
                                  <Dropdown.ItemIndicator />
                                </Dropdown.Item>
                              ))}
                            </Dropdown.Menu>
                          </Dropdown.Popover>
                        </Dropdown>
                        <label className="proto-lib-field">
                          <span>{t('cloudEditor.projectNote')}</span>
                          <input
                            className="proto-lib-input"
                            data-testid="save-template-update-note"
                            value={updateNote}
                            placeholder={t('cloudEditor.projectNotePlaceholder')}
                            onChange={(event) => { setUpdateNote(event.target.value) }}
                          />
                        </label>
                        {updateTarget !== undefined && (
                          <span className="detail-note" data-testid="save-template-update-version">
                            {t('cloudEditor.projectVersionNext', {
                              from: updateTarget.revision,
                              to: updateTarget.revision + 1,
                            })}
                          </span>
                        )}
                      </>
                    )}
                  </div>
                )}

                <div className="save-template-pack" data-testid="save-template-pack">
                  <span className="proto-tpl-pack-title">{t('saveTemplate.includeTitle')}</span>
                  <label className="proto-tpl-pack-row">
                    <span>{t('saveTemplate.includeSkeleton')}</span>
                    <input type="checkbox" checked readOnly disabled />
                  </label>
                  <label className="proto-tpl-pack-row">
                    <span>{t('saveTemplate.includeRequirements')}</span>
                    <input
                      type="checkbox"
                      data-testid="save-template-include-requirements"
                      checked={includeRequirements}
                      onChange={(event) => { setIncludeRequirements(event.target.checked) }}
                    />
                  </label>
                  <label className="proto-tpl-pack-row">
                    <span>{t('saveTemplate.includeDesign')}</span>
                    <input
                      type="checkbox"
                      data-testid="save-template-include-design"
                      checked={includeDesignSystem}
                      onChange={(event) => { setIncludeDesignSystem(event.target.checked) }}
                    />
                  </label>
                  <label className="proto-tpl-pack-row">
                    <span>{t('saveTemplate.includeSeed')}</span>
                    <input
                      type="checkbox"
                      data-testid="save-template-include-seed"
                      checked={includeSeedData}
                      onChange={(event) => { setIncludeSeedData(event.target.checked) }}
                    />
                  </label>
                </div>

                {error !== null && (
                  <p className="problem" data-testid="save-template-error">{error}</p>
                )}
                {conflict && (
                  <Button
                    size="sm"
                    variant="danger"
                    data-testid="save-template-force-overwrite"
                    isDisabled={busy}
                    onPress={() => { void save(true) }}
                  >
                    {t('cloudResources.forceOverwrite')}
                  </Button>
                )}
                {phase === 'packing' && (
                  <p className="detail-note" role="status" data-testid="save-template-cloud-progress">
                    {t('cloudResources.packing')}
                  </p>
                )}
                <div className="proto-lib-modal-actions">
                  <Button
                    size="sm"
                    variant="secondary"
                    data-testid="save-template-cancel"
                    onPress={() => { props.onOpenChange(false) }}
                  >
                    {t('saveTemplate.cancel')}
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    data-testid="save-template-submit"
                    isDisabled={busy}
                    onPress={() => { void save(false) }}
                  >
                    {busy ? t('saveTemplate.saving') : t('saveTemplate.save')}
                  </Button>
                </div>
              </div>
            </Modal.Body>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal.Root>
  )
}
