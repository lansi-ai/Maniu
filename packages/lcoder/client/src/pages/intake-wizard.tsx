/** 启动项目向导与结果页：选择档位、想法或上传多份需求文档与图片附件导入草稿，并在结果里查看新需求。 */

import { useEffect, useRef, useState } from 'react'
import type { ChangeEvent, DragEvent, JSX } from 'react'
import { Button, Card, Chip, Input, Modal, Separator, Tabs, useOverlayState } from '@heroui/react'
import { Check, FileSearch, FileText, Image as ImageIcon, Plus, Rocket, Sparkles, Upload, X } from 'lucide-react'
import type { ProjectScope } from '../workspace/use-workspaces.ts'
import type { SpecProjection } from '../spec/load.ts'
import { buildIntakePrompt, type IntakeMode } from '../intake/prompts.ts'
import { hasIntakeWork } from '../intake/eligibility.ts'
import { readImageBase64 } from '../chat/attachments.ts'
import { BUILTIN_PERSON_INFO } from '../shell/session-groups.ts'
import { loadBuiltinPresets } from '../talents/api.ts'
import { translate, type Translate } from '../locale.ts'

/** 立项会话的角色；人设是访谈纪律的唯一来源。 */
const INTAKE_PRESET = 'maniu-intake'

/** 工作台页面尚未全面接入词典，未传取词函数时沿用中文；新客户端可传入自己的取词函数。 */
const zhText: Translate = (key, params) => translate('zh', key, params)

/** 全新项目下的创建方式：想法访谈或直接上传已有需求文档与参考图。 */
type FreshSource = 'idea' | 'document'

const TEXT_DOC_EXT = /\.(md|markdown|txt)$/i
const IMAGE_FILE_EXT = /\.(png|jpe?g|webp|gif|bmp|svg)$/i
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024

/**
 * 判断文件名是否为文本需求文档格式（`.md` / `.markdown` / `.txt`）。
 * @param fileName - 原始文件名。
 * @returns 为文本需求文档时为 true。
 */
export function isSupportedDocFile(fileName: string): boolean {
  return TEXT_DOC_EXT.test(fileName.trim())
}

/**
 * 从文档正文或文件名推导需求标题：优先 Markdown 标题，其次去后缀的文件名，最后首行截断。
 * @param content - 文档正文。
 * @param fileName - 可选文件名。
 * @returns 非空标题或空字符串。
 */
export function deriveDocumentTitle(content: string, fileName?: string): string {
  const heading = /^#{1,6}\s+(.+?)\s*$/m.exec(content)?.[1]?.trim()
  if (heading !== undefined && heading !== '') return heading
  if (fileName !== undefined) {
    const base = fileName.split(/[\\/]/).pop() ?? fileName
    const stripped = base.replace(/\.(md|markdown|txt|png|jpe?g|webp|gif|bmp|svg|pdf)$/i, '').trim()
    if (stripped !== '') return stripped
  }
  const firstLine = content.split(/\r?\n/).map(line => line.trim()).find(line => line !== '')
  if (firstLine === undefined) return ''
  return firstLine.length > 40 ? `${firstLine.slice(0, 40)}…` : firstLine
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`
  if (bytes < 1024 * 1024) return `${String(Math.max(1, Math.round(bytes / 1024)))} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** 一份文本需求文档条目。 */
export interface IntakeDocumentItem {
  readonly name: string
  readonly content: string
}

/** 一份非文本附件条目（图片或其他参考资料）。 */
export interface IntakeAttachmentItem {
  readonly name: string
  readonly mediaType: string
  readonly dataBase64: string
}

/** 上传需求文档与附件导入为草稿的载荷。 */
export interface IntakeDocumentPayload {
  readonly title: string
  readonly documents: readonly IntakeDocumentItem[]
  readonly attachments: readonly IntakeAttachmentItem[]
}

type UploadEntry =
  | {
    readonly id: string
    readonly kind: 'doc'
    readonly name: string
    readonly content: string
  }
  | {
    readonly id: string
    readonly kind: 'attachment'
    readonly name: string
    readonly mediaType: string
    readonly dataBase64: string
    readonly sizeBytes: number
    readonly isImage: boolean
  }

/** 一次立项发送的结果；提到 App 级，供向导卸载后回看。 */
export interface IntakeResult {
  readonly message: string
  readonly sessionId: string
}

/** 立项向导属性。 */
export interface IntakeWizardProps {
  /** 受控开关；关闭时父级只收起弹层，App 级立项结果保留供回看。 */
  readonly isOpen: boolean
  readonly project: ProjectScope
  readonly projection: SpecProjection
  readonly result: IntakeResult | null
  readonly onClearResult: () => void
  readonly onClose: () => void
  readonly onStart: (prompt: string) => Promise<{ readonly ok: boolean; readonly message: string }>
  readonly onImportDocument?: (
    payload: IntakeDocumentPayload,
  ) => Promise<{ readonly ok: boolean; readonly message: string; readonly requirementId?: string }>
  readonly onOpenRequirement: (id: string) => void
  readonly onReload: () => void
  /** 取词函数；缺省为中文词典。 */
  readonly t?: Translate
}

/**
 * 画启动项目弹窗。
 * @param props - 开关、项目、投影、提升到 App 的结果与发送回调。
 * @returns 受 isOpen 控制的居中 Modal。
 */
export function IntakeWizard(props: IntakeWizardProps): JSX.Element {
  const t = props.t ?? zhText
  const overlayState = useOverlayState({
    isOpen: props.isOpen,
    onOpenChange: (open) => { if (!open) props.onClose() },
  })
  const [mode, setMode] = useState<IntakeMode>('fresh')
  const [freshSource, setFreshSource] = useState<FreshSource>('idea')
  const [idea, setIdea] = useState('')
  const [docItems, setDocItems] = useState<readonly UploadEntry[]>([])
  const [docTitle, setDocTitle] = useState('')
  const [dragging, setDragging] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const [rosterName, setRosterName] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const nextEntrySeq = useRef(0)

  // 显示名以人才库名册为准；读不到时回退词典，不把角色名写死在界面里。
  useEffect(() => {
    let live = true
    void loadBuiltinPresets().then((answer) => {
      if (!live || !answer.ok) return
      const name = answer.value.find(row => row.id === INTAKE_PRESET)?.name?.trim()
      if (name !== undefined && name !== '') setRosterName(name)
    })
    return () => { live = false }
  }, [])

  const clearDocuments = (): void => {
    setDocItems([])
    setDocTitle('')
  }

  const removeItem = (id: string): void => {
    setDocItems((current) => {
      const next = current.filter(item => item.id !== id)
      if (next.length === 0) setDocTitle('')
      return next
    })
  }

  const readFiles = async (fileList: FileList | readonly File[]): Promise<void> => {
    const incoming = Array.from(fileList)
    if (incoming.length === 0) return
    setFailure(null)

    const added: UploadEntry[] = []
    for (const file of incoming) {
      try {
        if (isSupportedDocFile(file.name)) {
          const content = await file.text()
          if (content.trim() === '') {
            setFailure(t('intake.docEmptyError'))
            continue
          }
          nextEntrySeq.current += 1
          added.push({
            id: `doc-${String(nextEntrySeq.current)}`,
            kind: 'doc',
            name: file.name,
            content,
          })
        } else {
          if (file.size > MAX_ATTACHMENT_BYTES) {
            setFailure(t('intake.docTooLargeError', { name: file.name }))
            continue
          }
          const dataBase64 = await readImageBase64(file)
          nextEntrySeq.current += 1
          const isImage = file.type.startsWith('image/') || IMAGE_FILE_EXT.test(file.name)
          added.push({
            id: `att-${String(nextEntrySeq.current)}`,
            kind: 'attachment',
            name: file.name,
            mediaType: file.type === '' ? 'application/octet-stream' : file.type,
            dataBase64,
            sizeBytes: file.size,
            isImage,
          })
        }
      } catch (error: unknown) {
        setFailure(t('intake.docReadError', { detail: error instanceof Error ? error.message : String(error) }))
      }
    }

    if (added.length === 0) return
    setDocItems(current => [...current, ...added])
    setDocTitle((current) => {
      if (current.trim() !== '') return current
      const firstDoc = added.find((item): item is Extract<UploadEntry, { kind: 'doc' }> => item.kind === 'doc')
      if (firstDoc !== undefined) return deriveDocumentTitle(firstDoc.content, firstDoc.name)
      const first = added[0]
      return first === undefined ? '' : deriveDocumentTitle('', first.name)
    })
  }

  const onFileInputChange = (event: ChangeEvent<HTMLInputElement>): void => {
    const files = event.target.files
    if (files !== null && files.length > 0) {
      const snapshot = Array.from(files)
      event.target.value = ''
      void readFiles(snapshot)
      return
    }
    event.target.value = ''
  }

  const onDropFiles = (event: DragEvent<HTMLElement>): void => {
    event.preventDefault()
    setDragging(false)
    if (event.dataTransfer.files.length > 0) {
      void readFiles(event.dataTransfer.files)
    }
  }

  const start = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setFailure(null)
    try {
      const answer = await props.onStart(buildIntakePrompt({
        name: props.project.title,
        path: props.project.path,
        branch: props.projection.project?.branch ?? '—',
        docs: {
          product: props.projection.project?.docs.product ?? '',
          architecture: props.projection.project?.docs.architecture ?? '',
          tests: props.projection.project?.docs.tests ?? '',
        },
      }, mode, idea))
      if (!answer.ok) setFailure(answer.message)
    } finally {
      setBusy(false)
    }
  }

  const importDoc = async (): Promise<void> => {
    if (busy || props.onImportDocument === undefined || docItems.length === 0) return
    setBusy(true)
    setFailure(null)
    try {
      const documents: IntakeDocumentItem[] = []
      const attachments: IntakeAttachmentItem[] = []
      for (const item of docItems) {
        if (item.kind === 'doc') {
          documents.push({ name: item.name, content: item.content })
        } else {
          attachments.push({ name: item.name, mediaType: item.mediaType, dataBase64: item.dataBase64 })
        }
      }
      const firstDoc = documents[0]
      const fallbackName = firstDoc?.name ?? attachments[0]?.name
      const resolvedTitle = docTitle.trim() !== ''
        ? docTitle.trim()
        : deriveDocumentTitle(firstDoc?.content ?? '', fallbackName)
      const answer = await props.onImportDocument({
        title: resolvedTitle,
        documents,
        attachments,
      })
      if (!answer.ok) setFailure(answer.message)
    } finally {
      setBusy(false)
    }
  }

  const selectMode = (key: IntakeMode): void => {
    setMode(key)
    setFailure(null)
  }

  const person = BUILTIN_PERSON_INFO[INTAKE_PRESET]?.person
  const roleLabel = rosterName ?? t('intake.roleName')
  const roleDisplay = person !== undefined && !roleLabel.includes(person)
    ? `${person} · ${roleLabel}`
    : roleLabel

  const isDocMode = mode === 'fresh' && freshSource === 'document'
  const started = props.result
  const blocked = hasIntakeWork(props.projection)
  const latest = props.projection.requirements[props.projection.requirements.length - 1]

  return (
    <Modal.Root state={overlayState}>
      <Modal.Backdrop isDismissable variant="transparent" className="glass-modal-backdrop">
        <Modal.Container placement="center" size="md" className="glass-modal">
          <Modal.Dialog className="glass-modal-panel intake-modal-panel" data-testid="intake-wizard">
            <Modal.Header>
              <div className="intake-head-row">
                <Modal.Heading>{t('intake.title')}</Modal.Heading>
                <Chip size="sm" variant="soft" className="intake-role-chip" data-testid="intake-role">
                  {roleDisplay}
                </Chip>
              </div>
              <Modal.CloseTrigger data-testid="intake-close" aria-label={t('intake.close')} />
            </Modal.Header>
            <Modal.Body>
              <div className="intake-container">
                {started === null && blocked && (
                  <Card className="intake-section" data-testid="intake-blocked">
                    <Card.Header><Card.Title>{t('intake.blockedTitle')}</Card.Title></Card.Header>
                    <Separator />
                    <Card.Content>
                      <p className="detail-line">{t('intake.blocked')}</p>
                      <div className="detail-drawer-head">
                        <Button variant="secondary" data-testid="intake-blocked-open" onPress={props.onClose}>
                          {t('intake.blockedOpen')}
                        </Button>
                      </div>
                    </Card.Content>
                  </Card>
                )}

                {started === null && !blocked && (
                  <>
                    <div className="intake-mode-grid" role="radiogroup" aria-label={t('intake.levelGroupLabel')}>
                      <button
                        type="button"
                        role="radio"
                        aria-checked={mode === 'fresh'}
                        data-testid="intake-mode-fresh"
                        className={mode === 'fresh' ? 'intake-mode-card selected' : 'intake-mode-card'}
                        onClick={() => { selectMode('fresh') }}
                      >
                        <span className="intake-mode-icon" aria-hidden="true"><Rocket size={16} /></span>
                        <span className="intake-mode-text">
                          <span className="intake-mode-title">{t('intake.modeFreshTitle')}</span>
                          <span className="intake-mode-desc">{t('intake.modeFreshDesc')}</span>
                        </span>
                        <Check className="intake-mode-check" size={15} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        role="radio"
                        aria-checked={mode === 'onboarding'}
                        data-testid="intake-mode-onboarding"
                        className={mode === 'onboarding' ? 'intake-mode-card selected' : 'intake-mode-card'}
                        onClick={() => { selectMode('onboarding') }}
                      >
                        <span className="intake-mode-icon" aria-hidden="true"><FileSearch size={16} /></span>
                        <span className="intake-mode-text">
                          <span className="intake-mode-title">{t('intake.modeOnboardingTitle')}</span>
                          <span className="intake-mode-desc">{t('intake.modeOnboardingDesc')}</span>
                        </span>
                        <Check className="intake-mode-check" size={15} aria-hidden="true" />
                      </button>
                    </div>

                    {mode === 'fresh' && (
                      <div className="intake-fresh-panel">
                        <Tabs
                          className="intake-source-tabs"
                          selectedKey={freshSource}
                          onSelectionChange={(key) => {
                            if (key === 'idea' || key === 'document') {
                              setFreshSource(key)
                              setFailure(null)
                            }
                          }}
                          aria-label={t('intake.modeFreshTitle')}
                        >
                          <Tabs.ListContainer>
                            <Tabs.List aria-label={t('intake.modeFreshTitle')}>
                              <Tabs.Tab id="idea" data-testid="intake-source-idea" className="relative z-10 whitespace-nowrap shrink-0">
                                <Tabs.Indicator />
                                {t('intake.sourceIdea')}
                              </Tabs.Tab>
                              <Tabs.Tab id="document" data-testid="intake-source-document" className="relative z-10 whitespace-nowrap shrink-0">
                                <Tabs.Indicator />
                                {t('intake.sourceDocument')}
                              </Tabs.Tab>
                            </Tabs.List>
                          </Tabs.ListContainer>
                        </Tabs>

                        {freshSource === 'idea' && (
                          <div className="intake-flat-block" data-testid="intake-idea-section">
                            <textarea
                              id="intake-idea-input"
                              className="intake-idea-input"
                              data-testid="intake-idea-input"
                              aria-label={t('intake.ideaLabel')}
                              rows={3}
                              value={idea}
                              placeholder={t('intake.ideaPlaceholder')}
                              onChange={(event) => { setIdea(event.target.value) }}
                            />
                          </div>
                        )}

                        {freshSource === 'document' && (
                          <div
                            className="intake-flat-block"
                            data-testid="intake-doc-section"
                            onDragOver={(event) => { event.preventDefault(); setDragging(true) }}
                            onDragLeave={() => { setDragging(false) }}
                            onDrop={onDropFiles}
                          >
                            <input
                              ref={fileInputRef}
                              type="file"
                              multiple
                              accept=".md,.markdown,.txt,.png,.jpg,.jpeg,.webp,.gif,.pdf,image/*,text/markdown,text/plain"
                              className="intake-doc-hidden-input"
                              data-testid="intake-doc-file-input"
                              onChange={onFileInputChange}
                            />
                            {docItems.length === 0 ? (
                              <button
                                type="button"
                                data-testid="intake-doc-dropzone"
                                className={dragging ? 'intake-doc-dropzone dragging' : 'intake-doc-dropzone'}
                                onClick={() => { fileInputRef.current?.click() }}
                              >
                                <Upload size={18} aria-hidden="true" />
                                <span className="intake-doc-drop-title">{t('intake.docDropTitle')}</span>
                                <span className="intake-doc-drop-hint">{t('intake.docDropHint')}</span>
                              </button>
                            ) : (
                              <div className="intake-doc-loaded" data-testid="intake-doc-file">
                                <div className="intake-doc-file-bar">
                                  <span className="intake-doc-file-chars">
                                    {t('intake.docSelectedCount', { count: docItems.length })}
                                  </span>
                                  <div className="intake-doc-file-actions">
                                    <Button
                                      size="sm"
                                      variant="ghost"
                                      data-testid="intake-doc-add"
                                      onPress={() => { fileInputRef.current?.click() }}
                                    >
                                      <Plus size={13} aria-hidden="true" />
                                      {t('intake.docAddMore')}
                                    </Button>
                                    <Button
                                      size="sm"
                                      variant="ghost"
                                      data-testid="intake-doc-remove"
                                      onPress={() => { clearDocuments(); setFailure(null) }}
                                    >
                                      {t('intake.docClearAll')}
                                    </Button>
                                  </div>
                                </div>
                                <ul className="intake-doc-list" data-testid="intake-doc-list">
                                  {docItems.map(item => (
                                    <li key={item.id} className="intake-doc-item" data-testid="intake-doc-item">
                                      <div className="intake-doc-file-meta">
                                        {item.kind === 'attachment' && item.isImage
                                          ? <ImageIcon size={14} aria-hidden="true" />
                                          : <FileText size={14} aria-hidden="true" />}
                                        <span className="intake-doc-file-name mono">{item.name}</span>
                                        <span className="intake-doc-file-chars">
                                          {item.kind === 'doc'
                                            ? t('intake.docChars', { count: item.content.trim().length })
                                            : formatFileSize(item.sizeBytes)}
                                        </span>
                                      </div>
                                      <button
                                        type="button"
                                        className="intake-doc-item-remove"
                                        data-testid="intake-doc-item-remove"
                                        aria-label={t('intake.docRemove')}
                                        onClick={() => { removeItem(item.id) }}
                                      >
                                        <X size={13} aria-hidden="true" />
                                      </button>
                                    </li>
                                  ))}
                                </ul>
                                <Input
                                  className="intake-doc-title-input"
                                  data-testid="intake-doc-title"
                                  aria-label={t('intake.docTitleLabel')}
                                  value={docTitle}
                                  placeholder={t('intake.docTitlePlaceholder')}
                                  onChange={(event) => { setDocTitle(event.target.value) }}
                                />
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    )}

                    {failure !== null && <p className="problem" data-testid="intake-error">{failure}</p>}

                    <div className="intake-footer">
                      <Button
                        variant="primary"
                        data-testid="intake-start"
                        isDisabled={isDocMode
                          ? (busy || docItems.length === 0 || props.onImportDocument === undefined)
                          : (busy || (mode === 'fresh' && idea.trim() === ''))}
                        onPress={() => { void (isDocMode ? importDoc() : start()) }}
                      >
                        <Sparkles size={15} aria-hidden="true" />
                        {busy
                          ? (isDocMode ? t('intake.importing') : t('intake.sending'))
                          : t('intake.start')}
                      </Button>
                    </div>
                  </>
                )}

                {started !== null && (
                  <Card className="intake-section" data-testid="intake-result">
                    <Card.Header><Card.Title>{t('intake.resultTitle')}</Card.Title></Card.Header>
                    <Separator />
                    <Card.Content>
                      <p className="detail-line" data-testid="intake-result-message">{started.message}</p>
                      <div className="detail-drawer-head">
                        <Button variant="secondary" data-testid="intake-result-refresh" onPress={props.onReload}>{t('intake.refresh')}</Button>
                        {blocked ? null : (
                          <Button variant="secondary" data-testid="intake-restart" onPress={props.onClearResult}>{t('intake.restart')}</Button>
                        )}
                      </div>
                      {latest === undefined
                        ? <p className="empty" data-testid="intake-result-empty">{t('intake.resultEmpty')}</p>
                        : (
                          <ul className="plain-list compact" data-testid="intake-result-requirements">
                            {props.projection.requirements.slice(-3).reverse().map(row => (
                              <li key={row.id}>
                                <button type="button" className="link-button" data-testid="intake-result-requirement" data-requirement-id={row.id} onClick={() => { props.onOpenRequirement(row.id) }}>
                                  <span className="mono">{row.id}</span> {row.title ?? row.id}
                                </button>
                              </li>
                            ))}
                          </ul>
                        )}
                      <p className="detail-note">{t('intake.resultBackground')}</p>
                    </Card.Content>
                  </Card>
                )}
              </div>
            </Modal.Body>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal.Root>
  )
}
