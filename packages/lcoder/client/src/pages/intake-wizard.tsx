/** 立项向导与结果页：选择档位、想法或上传需求文档导入草稿，并在结果里查看新需求。 */

import { useEffect, useRef, useState } from 'react'
import type { ChangeEvent, DragEvent, JSX } from 'react'
import { Button, Card, Modal, Separator, useOverlayState } from '@heroui/react'
import { Check, FileSearch, FileText, FolderGit2, Rocket, Sparkles, Upload, UserCheck } from 'lucide-react'
import type { ProjectScope } from '../workspace/use-workspaces.ts'
import type { SpecProjection } from '../spec/load.ts'
import { buildIntakePrompt, type IntakeMode } from '../intake/prompts.ts'
import { hasIntakeWork } from '../intake/eligibility.ts'
import { loadBuiltinPresets } from '../talents/api.ts'
import { translate, type Translate } from '../locale.ts'

/** 立项会话的角色；人设是访谈纪律的唯一来源。 */
const INTAKE_PRESET = 'maniu-intake'

/** 工作台页面尚未全面接入词典，未传取词函数时沿用中文；新客户端可传入自己的取词函数。 */
const zhText: Translate = (key, params) => translate('zh', key, params)

/** 全新项目下的创建方式：想法访谈或直接上传已有需求文档。 */
type FreshSource = 'idea' | 'document'

const SUPPORTED_DOC_EXT = /\.(md|markdown|txt)$/i

/**
 * 判断文件名是否为支持的需求文档文本格式（`.md` / `.markdown` / `.txt`）。
 * @param fileName - 原始文件名。
 * @returns 支持时为 true。
 */
export function isSupportedDocFile(fileName: string): boolean {
  return SUPPORTED_DOC_EXT.test(fileName.trim())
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
    const stripped = base.replace(/\.(md|markdown|txt)$/i, '').trim()
    if (stripped !== '') return stripped
  }
  const firstLine = content.split(/\r?\n/).map(line => line.trim()).find(line => line !== '')
  if (firstLine === undefined) return ''
  return firstLine.length > 40 ? `${firstLine.slice(0, 40)}…` : firstLine
}

/** 上传需求文档导入为草稿的载荷。 */
export interface IntakeDocumentPayload {
  readonly title: string
  readonly content: string
  readonly sourceFile?: string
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
 * 画立项向导。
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
  const [docFileName, setDocFileName] = useState('')
  const [docTitle, setDocTitle] = useState('')
  const [docContent, setDocContent] = useState('')
  const [dragging, setDragging] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const [rosterName, setRosterName] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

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

  const clearDocument = (): void => {
    setDocFileName('')
    setDocTitle('')
    setDocContent('')
  }

  const readFile = async (file: File): Promise<void> => {
    setFailure(null)
    if (!isSupportedDocFile(file.name)) {
      clearDocument()
      setFailure(t('intake.docUnsupportedError'))
      return
    }
    try {
      const content = await file.text()
      if (content.trim() === '') {
        clearDocument()
        setFailure(t('intake.docEmptyError'))
        return
      }
      setDocFileName(file.name)
      setDocContent(content)
      setDocTitle(deriveDocumentTitle(content, file.name))
    } catch (error: unknown) {
      clearDocument()
      setFailure(t('intake.docReadError', { detail: error instanceof Error ? error.message : String(error) }))
    }
  }

  const onFileInputChange = (event: ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (file !== undefined) void readFile(file)
  }

  const onDropFile = (event: DragEvent<HTMLElement>): void => {
    event.preventDefault()
    setDragging(false)
    const file = event.dataTransfer.files[0]
    if (file !== undefined) void readFile(file)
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
    if (busy || props.onImportDocument === undefined || docContent.trim() === '') return
    setBusy(true)
    setFailure(null)
    try {
      const resolvedTitle = docTitle.trim() !== ''
        ? docTitle.trim()
        : deriveDocumentTitle(docContent, docFileName)
      const answer = await props.onImportDocument({
        title: resolvedTitle,
        content: docContent,
        ...(docFileName === '' ? {} : { sourceFile: docFileName }),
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

  const isDocMode = mode === 'fresh' && freshSource === 'document'
  const started = props.result
  const blocked = hasIntakeWork(props.projection)
  const latest = props.projection.requirements[props.projection.requirements.length - 1]
  const previewText = docContent.trim()

  return (
    <Modal.Root state={overlayState}>
      <Modal.Backdrop isDismissable variant="transparent" className="glass-modal-backdrop">
        <Modal.Container placement="center" size="lg" className="glass-modal">
          <Modal.Dialog className="glass-modal-panel" data-testid="intake-wizard">
            <Modal.Header>
              <Modal.Heading>{t('intake.title')}</Modal.Heading>
              <Modal.CloseTrigger data-testid="intake-close" aria-label={t('intake.close')} />
            </Modal.Header>
            <Modal.Body>
              <div className="intake-container">
                <div className="intake-meta-bar">
                  <div className="intake-meta-project">
                    <span className="intake-project-icon" aria-hidden="true"><FolderGit2 size={16} /></span>
                    <div className="intake-project-meta">
                      <span className="intake-project-name">{props.project.title}</span>
                      <span className="intake-project-path mono" title={props.project.path}>{props.project.path}</span>
                    </div>
                  </div>
                  <div className="intake-role-pill" data-testid="intake-role">
                    <UserCheck size={14} aria-hidden="true" />
                    <span className="intake-role-name">{rosterName ?? t('intake.roleName')}</span>
                    <span className="intake-role-creator">{t('intake.creatorLabel', { creator: t('intake.creatorBuiltin') })}</span>
                  </div>
                </div>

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
                        <div className="intake-source-tabs" role="tablist" aria-label={t('intake.modeFreshTitle')}>
                          <button
                            type="button"
                            role="tab"
                            aria-selected={freshSource === 'idea'}
                            data-testid="intake-source-idea"
                            className={freshSource === 'idea' ? 'intake-source-tab selected' : 'intake-source-tab'}
                            onClick={() => { setFreshSource('idea'); setFailure(null) }}
                          >
                            {t('intake.sourceIdea')}
                          </button>
                          <button
                            type="button"
                            role="tab"
                            aria-selected={freshSource === 'document'}
                            data-testid="intake-source-document"
                            className={freshSource === 'document' ? 'intake-source-tab selected' : 'intake-source-tab'}
                            onClick={() => { setFreshSource('document'); setFailure(null) }}
                          >
                            {t('intake.sourceDocument')}
                          </button>
                        </div>

                        {freshSource === 'idea' && (
                          <div className="intake-flat-block" data-testid="intake-idea-section">
                            <label className="intake-field-label" htmlFor="intake-idea-input">
                              {t('intake.ideaLabel')}
                            </label>
                            <textarea
                              id="intake-idea-input"
                              className="intake-idea-input"
                              data-testid="intake-idea-input"
                              rows={3}
                              value={idea}
                              placeholder={t('intake.ideaPlaceholder')}
                              onChange={(event) => { setIdea(event.target.value) }}
                            />
                          </div>
                        )}

                        {freshSource === 'document' && (
                          <div className="intake-flat-block" data-testid="intake-doc-section">
                            <input
                              ref={fileInputRef}
                              type="file"
                              accept=".md,.markdown,.txt,text/markdown,text/plain"
                              className="intake-doc-hidden-input"
                              data-testid="intake-doc-file-input"
                              onChange={onFileInputChange}
                            />
                            {docContent === '' ? (
                              <button
                                type="button"
                                data-testid="intake-doc-dropzone"
                                className={dragging ? 'intake-doc-dropzone dragging' : 'intake-doc-dropzone'}
                                onClick={() => { fileInputRef.current?.click() }}
                                onDragOver={(event) => { event.preventDefault(); setDragging(true) }}
                                onDragLeave={() => { setDragging(false) }}
                                onDrop={onDropFile}
                              >
                                <Upload size={18} aria-hidden="true" />
                                <span className="intake-doc-drop-title">{t('intake.docDropTitle')}</span>
                                <span className="intake-doc-drop-hint">{t('intake.docDropHint')}</span>
                              </button>
                            ) : (
                              <div className="intake-doc-loaded" data-testid="intake-doc-file">
                                <div className="intake-doc-file-bar">
                                  <div className="intake-doc-file-meta">
                                    <FileText size={15} aria-hidden="true" />
                                    <span className="intake-doc-file-name mono">{docFileName}</span>
                                    <span className="intake-doc-file-chars">
                                      {t('intake.docChars', { count: previewText.length })}
                                    </span>
                                  </div>
                                  <div className="intake-doc-file-actions">
                                    <Button
                                      size="sm"
                                      variant="ghost"
                                      data-testid="intake-doc-replace"
                                      onPress={() => { fileInputRef.current?.click() }}
                                    >
                                      {t('intake.docReplace')}
                                    </Button>
                                    <Button
                                      size="sm"
                                      variant="ghost"
                                      data-testid="intake-doc-remove"
                                      onPress={() => { clearDocument(); setFailure(null) }}
                                    >
                                      {t('intake.docRemove')}
                                    </Button>
                                  </div>
                                </div>
                                <div className="intake-doc-title-row">
                                  <label className="intake-field-label" htmlFor="intake-doc-title">
                                    {t('intake.docTitleLabel')}
                                  </label>
                                  <input
                                    id="intake-doc-title"
                                    type="text"
                                    className="intake-doc-title-input"
                                    data-testid="intake-doc-title"
                                    value={docTitle}
                                    placeholder={t('intake.docTitlePlaceholder')}
                                    onChange={(event) => { setDocTitle(event.target.value) }}
                                  />
                                </div>
                                <p className="intake-doc-preview">{previewText}</p>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    )}

                    {failure !== null && <p className="problem" data-testid="intake-error">{failure}</p>}

                    <div className="intake-footer">
                      <p className="intake-mode-hint">
                        {isDocMode ? t('intake.docFlowHint') : t('intake.modeFlowHint')}
                      </p>
                      <Button
                        variant="primary"
                        data-testid="intake-start"
                        isDisabled={isDocMode
                          ? (busy || docContent.trim() === '' || props.onImportDocument === undefined)
                          : (busy || (mode === 'fresh' && idea.trim() === ''))}
                        onPress={() => { void (isDocMode ? importDoc() : start()) }}
                      >
                        <Sparkles size={15} aria-hidden="true" />
                        {isDocMode
                          ? (busy ? t('intake.importing') : t('intake.importStart'))
                          : (busy ? t('intake.sending') : t('intake.start'))}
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
