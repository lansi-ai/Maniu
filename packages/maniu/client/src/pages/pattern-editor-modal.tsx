/**
 * 官方单页模板编辑器：左侧名称、母版标识、端与分组、可折叠 HTML 骨架，右侧实时套素材预览。
 *
 * 保存走云端 `kind: 'page-pattern'`：骨架放在 `payload.html`，端与分组放在 `manifest`。
 * 发布成功后派发 `CLOUD_RESOURCES_CHANGED_EVENT`，资源库与规划工作台的母版清单自动合并新条目。
 */

import { useEffect, useMemo, useState } from 'react'
import type { JSX } from 'react'
import { Button, Chip, Modal, Tabs, useOverlayState } from '@heroui/react'
import { ChevronDown, ChevronUp } from 'lucide-react'

import type { MessageKey, Translate } from '../locale.ts'
import {
  CLOUD_RESOURCES_CHANGED_EVENT,
  createCloudResource,
  overrideFailureText,
  saveCloudOverride,
  uploadCloudOverride,
  type CloudJson,
  type CloudLocalOverrideInput,
  type CloudResourcesCall,
} from '../cloud/resources.ts'
import { resolveLibraryCopy, type PrototypeLibrary } from '../prototype/libraries.ts'
import {
  buildPatternPreviewHtml,
  isPagePatternId,
  pagePatternName,
  PATTERN_GROUP_IDS,
  PROTOTYPE_PAGE_PATTERNS,
  type PatternDevice,
  type PatternGroupId,
  type PrototypePagePattern,
} from '../prototype/patterns.ts'
import { openStudio } from '../prototype/open.ts'
import { seedTemplateStage, TEMPLATE_SCOPE_ID } from '../prototype/remote.ts'
import { resolveTemplateScopeSessionId } from '../prototype/studio-entry.ts'

/** 编辑器打开语义：新建官方单页，或维护已有的云端单页。 */
export type PatternEditorMode = 'create' | 'edit'

/** 功能分组里可供官方单页使用的项；`free` 表示自由排版，不作为单页模板分组。 */
const SELECTABLE_GROUPS: readonly PatternGroupId[] = PATTERN_GROUP_IDS.filter(id => id !== 'free')

/** 分组展示键。 */
const GROUP_KEYS: Readonly<Record<PatternGroupId, MessageKey>> = {
  home: 'planner.groupHome',
  browse: 'planner.groupBrowse',
  detail: 'planner.groupDetail',
  account: 'planner.groupAccount',
  free: 'planner.groupFree',
}

/** 打开 Studio 协同设计的入口；缺省用本机工程档解析需求上下文。 */
export type OpenStudioHandler = (html: string) => Promise<boolean>

/** 编辑器属性。 */
export interface PatternEditorModalProps {
  readonly t: Translate
  readonly isOpen: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly mode: PatternEditorMode
  /** 编辑时的云端单页模板。 */
  readonly source?: PrototypePagePattern | undefined
  readonly libraries: readonly PrototypeLibrary[]
  /** 预览使用的素材；缺省第一个可用素材。 */
  readonly libraryId?: string | undefined
  /** 参与母版标识查重的清单；缺省为内置 10 套。 */
  readonly pagePatterns?: readonly PrototypePagePattern[] | undefined
  /** 新页面的默认端；缺省手机。 */
  readonly defaultDevice?: PatternDevice | undefined
  /** 是否允许发布；官方维护者入口才会打开编辑器，缺省允许。 */
  readonly canPublish?: boolean | undefined
  /** 云端调用注入点。 */
  readonly call?: CloudResourcesCall | undefined
  /** 覆盖默认的 Studio 协同入口；测试可注入。 */
  readonly onOpenStudio?: OpenStudioHandler | undefined
  /** 发布成功回调。 */
  readonly onPublished?: ((pattern: PrototypePagePattern) => void) | undefined
  /** 「仅保存本机」成功回调；参数是单页模板名称。 */
  readonly onSavedLocal?: ((name: string) => void) | undefined
}

/**
 * 默认的 Studio 协同入口：把当前骨架种进模板精调作用域，再打开工作室继续对话与再抽取。
 *
 * 只要打开过任意项目工作区就能拉起：不再要求这个项目在 Studio 里用过某些需求，
 * 也不借用需求编号，因此不会覆盖任何项目需求或项目级正式原型。
 * @param html - 当前骨架预览 HTML。
 * @returns 是否成功打开。
 */
async function openStudioWithSkeleton(html: string): Promise<boolean> {
  const sessionId = resolveTemplateScopeSessionId()
  if (sessionId === null || html.trim() === '') return false
  try {
    await seedTemplateStage(sessionId, html)
    await openStudio({ requirementId: TEMPLATE_SCOPE_ID, sessionId, html, beforeHtml: html })
    return true
  } catch {
    return false
  }
}

/**
 * 官方单页模板编辑器。
 * @param props - 打开语义、源单页、素材与云端调用注入点。
 * @returns 单页模板编辑弹窗。
 */
export function PatternEditorModal(props: PatternEditorModalProps): JSX.Element {
  const t = props.t
  const overlay = useOverlayState({ isOpen: props.isOpen, onOpenChange: props.onOpenChange })
  const patterns = props.pagePatterns ?? PROTOTYPE_PAGE_PATTERNS
  const [name, setName] = useState('')
  const [patternId, setPatternId] = useState('')
  const [device, setDevice] = useState<PatternDevice>('mobile')
  const [group, setGroup] = useState<PatternGroupId>('browse')
  const [html, setHtml] = useState('')
  const [skeletonOpen, setSkeletonOpen] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** 409 冲突：表单与骨架都保留，额外给出强制覆盖入口。 */
  const [conflict, setConflict] = useState(false)
  const [hint, setHint] = useState<string | null>(null)
  const library = props.libraries.find(item => item.id === props.libraryId) ?? props.libraries[0]

  useEffect(() => {
    if (!props.isOpen) return
    setName(props.source?.name ?? '')
    setPatternId(props.source?.id ?? '')
    setDevice(props.source?.device ?? props.defaultDevice ?? 'mobile')
    setGroup(props.source?.group ?? 'browse')
    setHtml(props.source?.html ?? '')
    setSkeletonOpen(true)
    setBusy(false)
    setError(null)
    setConflict(false)
    setHint(null)
  }, [props.isOpen, props.mode, props.source, props.defaultDevice])

  const draftPattern = useMemo<PrototypePagePattern>(() => ({
    id: patternId.trim() === '' ? 'draft' : patternId.trim(),
    device,
    name: name.trim() === '' ? t('patEditor.titleCreate') : name.trim(),
    description: '',
    group,
    keywords: [],
    html,
  }), [device, group, html, name, patternId, t])

  const previewHtml = useMemo(
    () => (library === undefined || html.trim() === '' ? '' : buildPatternPreviewHtml(library, draftPattern.id, 'light', t, [draftPattern])),
    [draftPattern, html, library, t],
  )

  /**
   * 校验表单并折出可提交的字段。
   * @returns 名称、标识、清单与正文；校验不通过时为 null 并已写入错误提示。
   */
  const validateForm = (): {
    readonly name: string
    readonly id: string
    readonly manifest: Readonly<Record<string, CloudJson>>
    readonly payload: Readonly<Record<string, CloudJson>>
  } | null => {
    if (props.canPublish === false) {
      setError(t('patEditor.errorOfficial'))
      return null
    }
    const trimmedName = name.trim()
    const trimmedId = patternId.trim()
    if (trimmedName === '') {
      setError(t('patEditor.errorName'))
      return null
    }
    const reusedByCloud = patterns.some(item => item.cloudId !== undefined
      && item.id === trimmedId
      && item.cloudId !== props.source?.cloudId)
    if (trimmedId === '' || (isPagePatternId(trimmedId) && trimmedId !== props.source?.id) || reusedByCloud) {
      setError(t('patEditor.errorId'))
      return null
    }
    if (html.trim() === '') {
      setError(t('patEditor.errorSkeleton'))
      return null
    }
    return {
      name: trimmedName,
      id: trimmedId,
      manifest: { device, group, keywords: [trimmedName, trimmedId] },
      payload: { html },
    }
  }

  /** 官方单页模板的「仅保存本机」：骨架与元数据落覆盖层，卡片标记待上传。 */
  const saveLocalOverride = (): void => {
    if (busy) return
    const input = overrideOfForm(validateForm())
    if (input === null) return
    const saved = saveCloudOverride(input)
    if (!saved.ok) {
      setError(overrideFailureText(t, saved))
      return
    }
    setError(null)
    props.onSavedLocal?.(input.name)
    props.onOpenChange(false)
  }

  /**
   * 把校验结果折成官方单页模板的本机覆盖。
   * @param form - 已通过校验的字段。
   * @returns 覆盖载荷；不是编辑既有云端单页模板时为 null。
   */
  const overrideOfForm = (
    form: ReturnType<typeof validateForm>,
  ): CloudLocalOverrideInput | null => {
    const cloudId = props.source?.cloudId
    if (form === null) return null
    if (cloudId === undefined) {
      setError(t('patEditor.errorOfficial'))
      return null
    }
    return {
      id: cloudId,
      kind: 'page-pattern',
      revision: props.source?.cloudRevision ?? 1,
      name: form.name,
      summary: props.source?.description ?? t('patEditor.titleEdit'),
      manifest: {
        device,
        group,
        keywords: [form.name, form.id],
      },
      payload: { html },
    }
  }

  /**
   * 保存并上传覆盖云端；不是编辑既有单页模板时改为新建官方单页模板。
   * @param forceOverwrite - 409 冲突后用户确认覆盖云端最新版本。
   */
  const publish = async (forceOverwrite = false): Promise<void> => {
    if (busy) return
    const form = validateForm()
    if (form === null) return
    setBusy(true)
    setError(null)
    setConflict(false)
    const editingCloud = props.mode === 'edit' && props.source?.cloudId !== undefined
    if (editingCloud) {
      const input = overrideOfForm(form)
      if (input === null) {
        setBusy(false)
        return
      }
      const saved = saveCloudOverride(input)
      if (!saved.ok) {
        setBusy(false)
        setError(overrideFailureText(t, saved))
        return
      }
      const result = await uploadCloudOverride(
        input.id,
        forceOverwrite ? { forceOverwrite: true } : {},
        props.call,
      )
      setBusy(false)
      if (!result.ok) {
        setError(t('cloudEditor.errorGeneric', { detail: result.error.message }))
        setConflict(!forceOverwrite
          && (result.error.code === 'conflict' || result.error.code === 'idempotency_conflict'))
        return
      }
      props.onPublished?.({ ...draftPattern, id: form.id })
      props.onOpenChange(false)
      return
    }
    const result = await createCloudResource({
      slug: form.id,
      kind: 'page-pattern',
      status: 'published',
      name: form.name,
      category: group,
      summary: '',
      portal: device,
      manifest: form.manifest,
      payload: form.payload,
    }, props.call)
    setBusy(false)
    if (!result.ok) {
      setError(t('cloudEditor.errorGeneric', { detail: result.error.message }))
      return
    }
    window.dispatchEvent(new Event(CLOUD_RESOURCES_CHANGED_EVENT))
    props.onPublished?.({ ...draftPattern, id: form.id })
    props.onOpenChange(false)
  }

  const launchStudio = async (): Promise<void> => {
    const open = props.onOpenStudio ?? openStudioWithSkeleton
    const opened = await open(previewHtml)
    if (opened) {
      setHint(t('patEditor.studioOpened'))
      return
    }
    setHint(previewHtml === '' ? t('patEditor.studioEmpty') : t('patEditor.studioHint'))
  }

  return (
    <Modal.Root state={overlay}>
      <Modal.Backdrop isDismissable={!busy} variant="transparent" className="glass-modal-backdrop">
        <Modal.Container placement="center" size="lg" className="glass-modal">
          <Modal.Dialog className="glass-modal-panel template-editor-panel" data-testid="pattern-editor-modal">
            <Modal.Header className="template-editor-head">
              <div className="template-editor-head-title">
                <Modal.Heading>
                  {props.mode === 'edit' ? t('patEditor.titleEdit') : t('patEditor.titleCreate')}
                </Modal.Heading>
              </div>
              <Modal.CloseTrigger data-testid="pattern-editor-close" aria-label={t('protoTpl.cancel')} />
            </Modal.Header>
            <Modal.Body className="template-editor-body">
              <div className="template-editor-form">
                <div className="proto-lib-form-grid">
                  <label className="proto-lib-field">
                    <span>{t('patEditor.name')}</span>
                    <input
                      className="proto-lib-input"
                      data-testid="pattern-editor-name"
                      value={name}
                      placeholder={t('patEditor.namePlaceholder')}
                      onChange={(event) => { setName(event.target.value); setError(null) }}
                    />
                  </label>
                  <label className="proto-lib-field">
                    <span>{t('patEditor.id')}</span>
                    <input
                      className="proto-lib-input proto-lib-textarea-mono"
                      data-testid="pattern-editor-id"
                      value={patternId}
                      placeholder={t('patEditor.idPlaceholder')}
                      onChange={(event) => { setPatternId(event.target.value); setError(null) }}
                    />
                  </label>
                </div>

                <div className="template-editor-tabs-row">
                  <div className="proto-lib-field">
                    <span>{t('patEditor.device')}</span>
                    <Tabs
                      className="proto-pattern-tabs"
                      selectedKey={device}
                      onSelectionChange={(key) => {
                        if (key === 'mobile' || key === 'desktop') setDevice(key)
                      }}
                      aria-label={t('patEditor.device')}
                    >
                      <Tabs.ListContainer>
                        <Tabs.List aria-label={t('patEditor.device')}>
                          {(['mobile', 'desktop'] as const).map(item => (
                            <Tabs.Tab
                              key={item}
                              id={item}
                              data-testid={`pattern-editor-device-${item}`}
                              className="relative z-10 whitespace-nowrap"
                            >
                              <Tabs.Indicator />
                              {t(item === 'mobile' ? 'patEditor.deviceMobile' : 'patEditor.deviceDesktop')}
                            </Tabs.Tab>
                          ))}
                        </Tabs.List>
                      </Tabs.ListContainer>
                    </Tabs>
                  </div>

                  <div className="proto-lib-field">
                    <span>{t('patEditor.group')}</span>
                    <Tabs
                      className="proto-pattern-tabs"
                      selectedKey={group}
                      onSelectionChange={(key) => {
                        const found = SELECTABLE_GROUPS.find(item => item === key)
                        if (found !== undefined) setGroup(found)
                      }}
                      aria-label={t('patEditor.group')}
                    >
                      <Tabs.ListContainer>
                        <Tabs.List aria-label={t('patEditor.group')}>
                          {SELECTABLE_GROUPS.map(item => (
                            <Tabs.Tab
                              key={item}
                              id={item}
                              data-testid={`pattern-editor-group-${item}`}
                              className="relative z-10 whitespace-nowrap"
                            >
                              <Tabs.Indicator />
                              {t(GROUP_KEYS[item])}
                            </Tabs.Tab>
                          ))}
                        </Tabs.List>
                      </Tabs.ListContainer>
                    </Tabs>
                  </div>
                </div>

                <div className="proto-lib-field">
                  <div className="template-editor-pages-head">
                    <span>{t('patEditor.skeleton')}</span>
                    <Button
                      size="sm"
                      variant="ghost"
                      data-testid="pattern-editor-toggle-skeleton"
                      aria-label={t('patEditor.toggleSkeleton')}
                      aria-expanded={skeletonOpen}
                      onPress={() => { setSkeletonOpen(current => !current) }}
                    >
                      {skeletonOpen ? <ChevronUp size={13} aria-hidden="true" /> : <ChevronDown size={13} aria-hidden="true" />}
                      {t('patEditor.toggleSkeleton')}
                    </Button>
                  </div>
                  {skeletonOpen && (
                    <textarea
                      className="proto-lib-textarea proto-lib-textarea-mono pattern-editor-skeleton"
                      rows={10}
                      data-testid="pattern-editor-skeleton"
                      value={html}
                      placeholder={t('patEditor.skeletonPlaceholder')}
                      onChange={(event) => { setHtml(event.target.value); setError(null); setHint(null) }}
                    />
                  )}
                </div>

                <div className="template-editor-foot-actions">
                  <Button
                    size="sm"
                    variant="secondary"
                    data-testid="pattern-editor-studio"
                    onPress={() => { void launchStudio() }}
                  >
                    {t('patEditor.studio')}
                  </Button>
                </div>
                {hint !== null && (
                  <p className="detail-note" role="status" data-testid="pattern-editor-hint">{hint}</p>
                )}
              </div>

              <aside className="template-editor-preview" data-testid="pattern-editor-preview">
                <div className="template-editor-preview-head">
                  <strong>{t('patEditor.preview')}</strong>
                  {library !== undefined && (
                    <Chip size="sm" variant="soft" color="accent">{resolveLibraryCopy(library, t).name}</Chip>
                  )}
                </div>
                <div className="template-editor-stage">
                  {previewHtml === '' ? (
                    <p className="empty" data-testid="pattern-editor-preview-empty">{t('patEditor.previewEmpty')}</p>
                  ) : device === 'mobile' ? (
                    <div className="proto-pattern-phone-frame">
                      <iframe
                        className="proto-pattern-phone-iframe"
                        data-testid="pattern-editor-iframe"
                        title={t('patEditor.preview')}
                        sandbox="allow-scripts"
                        srcDoc={previewHtml}
                      />
                    </div>
                  ) : (
                    <div className="proto-pattern-desktop-frame">
                      <iframe
                        className="proto-pattern-desktop-iframe"
                        data-testid="pattern-editor-iframe"
                        title={t('patEditor.preview')}
                        sandbox="allow-scripts"
                        srcDoc={previewHtml}
                      />
                    </div>
                  )}
                </div>
                <p className="template-editor-foot-note">{pagePatternName(draftPattern, t)}</p>
              </aside>
            </Modal.Body>
            <Modal.Footer className="template-editor-foot">
              <span className="template-editor-foot-note" data-testid="pattern-editor-target-note">
                {t('cloudEditor.subtitleOfficial')}
              </span>
              <div className="template-editor-foot-actions">
                <Button
                  size="sm"
                  variant="secondary"
                  data-testid="pattern-editor-save-local"
                  isDisabled={busy || props.mode !== 'edit'}
                  onPress={saveLocalOverride}
                >
                  {t('cloudResources.saveLocalOnly')}
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  data-testid="pattern-editor-publish"
                  isDisabled={busy}
                  onPress={() => { void publish(false) }}
                >
                  {busy ? t('patEditor.saving') : t('cloudResources.uploadOverwrite')}
                </Button>
              </div>
            </Modal.Footer>
            {error !== null && (
              <p className="problem template-editor-inline-error" data-testid="pattern-editor-error">{error}</p>
            )}
            {conflict && (
              <div className="template-editor-foot-actions">
                <Button
                  size="sm"
                  variant="danger"
                  data-testid="pattern-editor-force-overwrite"
                  isDisabled={busy}
                  onPress={() => { void publish(true) }}
                >
                  {t('cloudResources.forceOverwrite')}
                </Button>
              </div>
            )}
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal.Root>
  )
}
