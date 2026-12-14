/**
 * 官方项目模板的元信息编辑器：名称、行业分类、简介与推荐素材。
 *
 * 只改云端资源的展示字段与推荐素材，不动已上传的项目快照；提交带 `expectedRevision`，
 * 版本冲突、无权限或断网时保留表单并提供 JSON 备份。
 */

import { useEffect, useState } from 'react'
import type { JSX } from 'react'
import { Button, Dropdown, Modal, useOverlayState } from '@heroui/react'
import { ChevronDown } from 'lucide-react'

import type { Translate } from '../locale.ts'
import {
  CLOUD_RESOURCES_CHANGED_EVENT,
  updateCloudResource,
  type CloudResourcesCall,
} from '../cloud/resources.ts'
import {
  librarySwatches,
  resolveLibraryCopy,
  type PrototypeLibrary,
} from '../prototype/libraries.ts'
import type { ProjectTemplateCategory, ProjectTemplateMeta } from '../project-templates/remote.ts'

/** 可选的行业分类。 */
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

/** 编辑器属性。 */
export interface ProjectInfoEditorModalProps {
  readonly t: Translate
  readonly isOpen: boolean
  readonly onOpenChange: (open: boolean) => void
  /** 要维护的官方项目；必须带 `cloudId`。 */
  readonly project: ProjectTemplateMeta
  readonly libraries: readonly PrototypeLibrary[]
  readonly call?: CloudResourcesCall | undefined
  readonly onSaved?: ((name: string) => void) | undefined
}

/** 提交失败提示。 */
interface InfoFailure {
  readonly text: string
  readonly backup: boolean
}

/**
 * 官方项目信息编辑器。
 * @param props - 目标项目、素材清单与云端调用注入点。
 * @returns 元信息编辑弹窗。
 */
export function ProjectInfoEditorModal(props: ProjectInfoEditorModalProps): JSX.Element {
  const t = props.t
  const overlay = useOverlayState({ isOpen: props.isOpen, onOpenChange: props.onOpenChange })
  const [name, setName] = useState(props.project.name)
  const [category, setCategory] = useState<ProjectTemplateCategory>(props.project.category)
  const [summary, setSummary] = useState(props.project.summary)
  const [libraryId, setLibraryId] = useState(props.project.libraryId)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<InfoFailure | null>(null)
  const library = props.libraries.find(item => item.id === libraryId) ?? props.libraries[0]

  useEffect(() => {
    if (!props.isOpen) return
    setName(props.project.name)
    setCategory(props.project.category)
    setSummary(props.project.summary)
    setLibraryId(props.project.libraryId)
    setBusy(false)
    setFailure(null)
  }, [props.isOpen, props.project])

  const save = async (): Promise<void> => {
    if (busy) return
    const trimmed = name.trim()
    if (trimmed === '') {
      setFailure({ text: t('cloudEditor.errorName'), backup: false })
      return
    }
    if (props.project.cloudId === undefined) {
      setFailure({ text: t('cloudEditor.errorForbidden'), backup: false })
      return
    }
    setBusy(true)
    setFailure(null)
    const result = await updateCloudResource({
      id: props.project.cloudId,
      expectedRevision: props.project.cloudRevision ?? 1,
      name: trimmed,
      category,
      summary: summary.trim(),
      portal: props.project.portal,
      manifest: {
        libraryId,
        modules: [...props.project.modules],
      },
    }, props.call)
    setBusy(false)
    if (!result.ok) {
      const code = result.error.code
      const text = code === 'conflict' || code === 'idempotency_conflict'
        ? t('cloudEditor.errorConflict', { version: props.project.cloudRevision ?? 1 })
        : code === 'forbidden' || code === 'unauthorized'
          ? t('cloudEditor.errorForbidden')
          : code === 'cloud_unavailable' || code === 'offline' || code === 'network_error'
            ? t('cloudEditor.errorNetwork')
            : t('cloudEditor.errorGeneric', { detail: result.error.message })
      setFailure({ text, backup: true })
      return
    }
    window.dispatchEvent(new Event(CLOUD_RESOURCES_CHANGED_EVENT))
    props.onSaved?.(trimmed)
    props.onOpenChange(false)
  }

  const exportBackup = (): void => {
    try {
      const blob = new Blob([JSON.stringify({
        name: name.trim(),
        category,
        summary: summary.trim(),
        libraryId,
        modules: [...props.project.modules],
      }, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `${props.project.cloudId ?? props.project.id}.project-info.json`
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      URL.revokeObjectURL(url)
      setFailure(current => (current === null ? null : { ...current, backup: false }))
    } catch (error: unknown) {
      setFailure({
        text: t('cloudEditor.exportFailed', { detail: error instanceof Error ? error.message : String(error) }),
        backup: false,
      })
    }
  }

  return (
    <Modal.Root state={overlay}>
      <Modal.Backdrop isDismissable={!busy} variant="transparent" className="glass-modal-backdrop">
        <Modal.Container placement="center" size="md" className="glass-modal">
          <Modal.Dialog className="glass-modal-panel" data-testid="project-info-modal">
            <Modal.Header>
              <Modal.Heading>{t('cloudEditor.projectInfoTitle')}</Modal.Heading>
              <Modal.CloseTrigger data-testid="project-info-close" aria-label={t('saveTemplate.close')} />
            </Modal.Header>
            <Modal.Body>
              <div className="proto-lib-form">
                <label className="proto-lib-field">
                  <span>{t('cloudEditor.projectInfoName')}</span>
                  <input
                    className="proto-lib-input"
                    data-testid="project-info-name"
                    value={name}
                    onChange={(event) => { setName(event.target.value) }}
                  />
                </label>
                <div className="proto-lib-field">
                  <span>{t('cloudEditor.projectInfoCategory')}</span>
                  <Dropdown>
                    <Dropdown.Trigger className="template-editor-trigger" data-testid="project-info-category-trigger">
                      <span>{t(CATEGORY_KEYS.find(item => item.id === category)?.labelKey ?? 'starter.category.custom')}</span>
                      <ChevronDown size={12} aria-hidden="true" />
                    </Dropdown.Trigger>
                    <Dropdown.Popover className="proto-tpl-material-popover" placement="bottom left">
                      <Dropdown.Menu
                        aria-label={t('cloudEditor.projectInfoCategory')}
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
                            data-testid={`project-info-category-${item.id}`}
                          >
                            <span>{t(item.labelKey)}</span>
                            <Dropdown.ItemIndicator />
                          </Dropdown.Item>
                        ))}
                      </Dropdown.Menu>
                    </Dropdown.Popover>
                  </Dropdown>
                </div>
                <label className="proto-lib-field">
                  <span>{t('cloudEditor.projectInfoSummary')}</span>
                  <textarea
                    className="proto-lib-textarea"
                    rows={3}
                    data-testid="project-info-summary"
                    value={summary}
                    onChange={(event) => { setSummary(event.target.value) }}
                  />
                </label>
                <div className="proto-lib-field">
                  <span>{t('cloudEditor.projectInfoLibrary')}</span>
                  <Dropdown>
                    <Dropdown.Trigger className="template-editor-trigger" data-testid="project-info-library-trigger">
                      <span className="template-editor-library">
                        <span
                          className="template-editor-dot"
                          style={{ background: library === undefined ? '#94A3B8' : librarySwatches(library)[0] ?? '#94A3B8' }}
                          aria-hidden="true"
                        />
                        <span>{library === undefined ? libraryId : resolveLibraryCopy(library, t).name}</span>
                      </span>
                      <ChevronDown size={12} aria-hidden="true" />
                    </Dropdown.Trigger>
                    <Dropdown.Popover className="proto-tpl-material-popover" placement="bottom left">
                      <Dropdown.Menu
                        aria-label={t('cloudEditor.projectInfoLibrary')}
                        selectionMode="single"
                        selectedKeys={[libraryId]}
                        onAction={(key) => { setLibraryId(String(key)) }}
                      >
                        {props.libraries.map(item => (
                          <Dropdown.Item
                            key={item.id}
                            id={item.id}
                            textValue={resolveLibraryCopy(item, t).name}
                            data-testid={`project-info-library-${item.id}`}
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
                {failure !== null && (
                  <>
                    <p className="problem" data-testid="project-info-error">{failure.text}</p>
                    {failure.backup && (
                      <>
                        <p className="detail-note">{t('cloudEditor.errorKept')}</p>
                        <Button
                          size="sm"
                          variant="secondary"
                          data-testid="project-info-export-backup"
                          onPress={exportBackup}
                        >
                          {t('cloudEditor.exportBackup')}
                        </Button>
                      </>
                    )}
                  </>
                )}
                <div className="proto-lib-modal-actions">
                  <Button
                    size="sm"
                    variant="secondary"
                    data-testid="project-info-cancel"
                    onPress={() => { props.onOpenChange(false) }}
                  >
                    {t('protoTpl.cancel')}
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    data-testid="project-info-save"
                    isDisabled={busy}
                    onPress={() => { void save() }}
                  >
                    {busy ? t('cloudEditor.saving') : t('cloudEditor.projectInfoSave')}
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
