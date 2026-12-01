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
  updateCloudResource,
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
}

/** 本机工程档键；与主窗保存的工作区作用域一致。 */
const PROJECT_KEY = 'lcoder.m2.project'

/** 工作室会话键前缀；有它就说明这个需求在 Studio 里用过。 */
const STUDIO_SESSION_PREFIX = 'lcoder.studio.session.'

/**
 * 读取当前工作区里可用于启动 Studio 的需求上下文。
 *
 * Studio 需要真实需求号：没有打开工作区，或工作区里还没有用过 Studio 时返回 null，
 * 由调用方给出「先打开工作区」的提示，而不是拿错的需求号去开一个只会报错的窗口。
 * @returns 需求号与会话号；缺少上下文时为 null。
 */
export function readStudioRequirementContext(): { readonly requirementId: string; readonly sessionId?: string } | null {
  try {
    const raw = localStorage.getItem(PROJECT_KEY)
    if (raw === null) return null
    const project: unknown = JSON.parse(raw)
    if (typeof project !== 'object' || project === null) return null
    const path = (project as Record<string, unknown>)['path']
    if (typeof path !== 'string' || path === '') return null
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index)
      if (key === null || !key.startsWith(STUDIO_SESSION_PREFIX)) continue
      const requirementId = key.slice(STUDIO_SESSION_PREFIX.length)
      const sessionId = localStorage.getItem(key)
      if (requirementId === '' || sessionId === null || sessionId === '') continue
      return { requirementId, sessionId }
    }
    return null
  } catch {
    return null
  }
}

/**
 * 默认的 Studio 协同入口：把当前骨架画进工作室，供继续对话与再抽取。
 * @param html - 当前骨架预览 HTML。
 * @returns 是否成功打开。
 */
async function openStudioWithSkeleton(html: string): Promise<boolean> {
  const context = readStudioRequirementContext()
  if (context === null || html.trim() === '') return false
  try {
    await openStudio({
      requirementId: context.requirementId,
      ...(context.sessionId === undefined ? {} : { sessionId: context.sessionId }),
      html,
      beforeHtml: html,
    })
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

  const publish = async (status: 'draft' | 'published'): Promise<void> => {
    if (busy) return
    if (props.canPublish === false) {
      setError(t('patEditor.errorOfficial'))
      return
    }
    const trimmedName = name.trim()
    const trimmedId = patternId.trim()
    if (trimmedName === '') {
      setError(t('patEditor.errorName'))
      return
    }
    const reusedByCloud = patterns.some(item => item.cloudId !== undefined
      && item.id === trimmedId
      && item.cloudId !== props.source?.cloudId)
    if (trimmedId === '' || (isPagePatternId(trimmedId) && trimmedId !== props.source?.id) || reusedByCloud) {
      setError(t('patEditor.errorId'))
      return
    }
    if (html.trim() === '') {
      setError(t('patEditor.errorSkeleton'))
      return
    }
    setBusy(true)
    setError(null)
    const manifest = {
      device,
      group,
      keywords: [trimmedName, trimmedId],
    }
    const payload = { html }
    const result = props.mode === 'edit' && props.source?.cloudId !== undefined
      ? await updateCloudResource({
        id: props.source.cloudId,
        expectedRevision: props.source.cloudRevision ?? 1,
        name: trimmedName,
        summary: t('patEditor.titleEdit'),
        manifest,
        payload,
        status,
      }, props.call)
      : await createCloudResource({
        slug: trimmedId,
        kind: 'page-pattern',
        status,
        name: trimmedName,
        category: group,
        summary: '',
        portal: device,
        manifest,
        payload,
      }, props.call)
    setBusy(false)
    if (!result.ok) {
      setError(t('cloudEditor.errorGeneric', { detail: result.error.message }))
      return
    }
    window.dispatchEvent(new Event(CLOUD_RESOURCES_CHANGED_EVENT))
    props.onPublished?.({ ...draftPattern, id: trimmedId })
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
                {props.source?.cloudStatus === 'draft' && (
                  <Chip size="sm" variant="soft" color="warning">{t('cloudResources.statusDraft')}</Chip>
                )}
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
                  data-testid="pattern-editor-save-draft"
                  isDisabled={busy}
                  onPress={() => { void publish('draft') }}
                >
                  {t('patEditor.saveDraft')}
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  data-testid="pattern-editor-publish"
                  isDisabled={busy}
                  onPress={() => { void publish('published') }}
                >
                  {busy
                    ? t('patEditor.saving')
                    : props.mode === 'edit' && props.source?.cloudRevision !== undefined
                      ? t('patEditor.update', { version: props.source.cloudRevision + 1 })
                      : t('patEditor.publish')}
                </Button>
              </div>
            </Modal.Footer>
            {error !== null && (
              <p className="problem template-editor-inline-error" data-testid="pattern-editor-error">{error}</p>
            )}
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal.Root>
  )
}
