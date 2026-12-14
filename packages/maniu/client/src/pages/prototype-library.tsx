/**
 * 资源库页：素材 / 模板 / 项目三栏。
 *
 * 素材栏只保留风格卡、统一组件展板与单页母版；设计契约与样式令牌收进一次弹窗。
 * 模板与项目复用各自的共享面板，三栏共用同一套皮肤与顶部操作。
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import type { JSX } from 'react'
import { Button, Chip, Modal, Tabs, useOverlayState } from '@heroui/react'
import {
  Copy, Download, Monitor, Pencil, PanelRightClose, PanelRightOpen, Plus, RefreshCw, Smartphone, Star, Trash2, Upload,
} from 'lucide-react'
import { translate, type MessageKey, type Translate } from '../locale.ts'
import { resolveAppearance, usePreferences } from '../prefs.ts'
import {
  buildDesignSystemFiles,
  buildMobileSpecimenPreviewHtml,
  buildSpecimenPreviewHtml,
  createCustomLibrary,
  DEFAULT_PROTOTYPE_LIBRARY_ID,
  deleteCustomLibrary,
  generateQuickTokensCss,
  parseLibraryPackJson,
  resolveLibraryCopy,
  resolvePrototypeLibrary,
  serializeLibraryPack,
  setDefaultPrototypeLibraryId,
  updateCustomLibrary,
  usePrototypeLibraryState,
  type PrototypeLibrary,
  type PrototypeLibraryDraft,
} from '../prototype/libraries.ts'
import {
  createUserTemplate, parseTemplatePackJson,
} from '../prototype/templates.ts'
import { PrototypeTemplatesPanel } from './prototype-templates-panel.tsx'
import type { ResourceDistillResult } from '../prototype/resource-distill.ts'
import { ResourceProjectsPanel } from './resource-projects-panel.tsx'
import { EnsureQueryClientProvider } from '../state/query-client.tsx'
import {
  defaultResourceDistillStore, useResourceDistillJob,
} from '../state/resource-distill-store.ts'
import type { TemplateCreatedProject, TemplateCreatedResult } from './project-template-picker.tsx'
import {
  CloudAdminActions,
  CloudSyncBanner,
  CloudSyncChip,
  type CloudBinding,
} from '../cloud/resource-actions.tsx'
import {
  createCloudResource,
  overrideFailureText,
  setCloudResourceStatus,
  useCloudPagePatterns,
  useCloudResources,
  validateDesignLibraryForCloud,
  type CloudLocalOverrideInput,
  type CloudSyncStatus,
} from '../cloud/resources.ts'

const zhText: Translate = (key, params) => translate('zh', key, params)

/** 模板右栏一键收起的本地存储键。 */
const RIGHT_RAIL_COLLAPSED_KEY = 'lcoder.ui.tplRightRailCollapsed'

/**
 * 读取模板右栏是否处于收起态；存储不可用或未写过时按展开处理。
 * @returns 收起态为 true。
 */
function storedRightRailCollapsed(): boolean {
  try {
    return localStorage.getItem(RIGHT_RAIL_COLLAPSED_KEY) === '1'
  } catch {
    return false
  }
}

/** 展板主题。 */
type PreviewTheme = 'light' | 'dark'

/** 展板终端：桌面全量矩阵与手机画框。 */
type SpecimenDevice = 'desktop' | 'mobile'

/** 弹窗打开模式：新建、复制既有库或编辑自定义库。 */
type ModalMode =
  | { readonly kind: 'closed' }
  | { readonly kind: 'create' }
  | { readonly kind: 'duplicate'; readonly source: PrototypeLibrary }
  | { readonly kind: 'edit'; readonly target: PrototypeLibrary }

/** 页面级提示：导入与复制的结果。 */
interface PageNotice {
  readonly kind: 'success' | 'error'
  readonly text: string
}

interface FormState {
  readonly name: string
  readonly accent: string
  readonly radius: string
  readonly controlHeight: string
  readonly tokensCss: string
  readonly designSpec: string
}

interface RadiusChoice {
  readonly value: string
  readonly key: MessageKey
}

interface DensityChoice {
  readonly value: string
  readonly key: MessageKey
  readonly density: MessageKey
}

const ACCENT_CHOICES: readonly string[] = ['#006FEE', '#7C3AED', '#E1251B', '#059669', '#D97706', '#18181B']

const RADIUS_CHOICES: readonly RadiusChoice[] = [
  { value: '0px', key: 'protoLib.radiusNone' },
  { value: '6px', key: 'protoLib.radiusSmall' },
  { value: '12px', key: 'protoLib.radiusMedium' },
  { value: '18px', key: 'protoLib.radiusLarge' },
]

const DENSITY_CHOICES: readonly DensityChoice[] = [
  { value: '30px', key: 'protoLib.densityCompact', density: 'library.density.compact' },
  { value: '36px', key: 'protoLib.densityBalanced', density: 'library.density.balanced' },
  { value: '42px', key: 'protoLib.densityRoomy', density: 'library.density.roomy' },
]

/** 资源库页一级分区。 */
export type LibrarySection = 'styles' | 'templates' | 'projects'

/** 当前项目的最小展示信息。 */
export interface ResourceProjectContext {
  readonly path: string
  readonly title: string
}

/** 资源库页属性。 */
export interface PrototypeLibraryPageProps {
  readonly t?: Translate | undefined
  /** 初次进入时展示的分区；缺省打开「素材」。 */
  readonly initialSection?: LibrarySection | undefined
  /** 当前打开的项目；项目栏有值时显示「将当前项目存为模板」。 */
  readonly project?: ResourceProjectContext | null | undefined
  /** 工作区作用域会话号；模板「在 Studio 中精调」只用它定位规格库。 */
  readonly scopeSessionId?: string | null | undefined
  /** Studio 窗口是否开着；打开时切模板要先确认，避免静默覆盖当前精调。 */
  readonly studioOpen?: boolean | undefined
  /** 项目栏创建成功后的打开流程；与项目页共用同一个 App 回调。 */
  readonly onProjectCreated?: ((created: TemplateCreatedProject) => Promise<TemplateCreatedResult>) | undefined
  /** 打开「将当前项目存为模板」弹窗。 */
  readonly onSaveCurrentProjectTemplate?: (() => void) | undefined
}

/**
 * 取 tokens.css 里某个变量的值。
 * @param css - 令牌文本。
 * @param variable - 变量名，含 `--`。
 * @param fallback - 未命中时的回退值。
 * @returns 变量原值。
 */
function tokenValue(css: string, variable: string, fallback: string): string {
  const match = new RegExp(`${variable}\\s*:\\s*([^;]+);`).exec(css)
  return match?.[1]?.trim() ?? fallback
}

/**
 * 把 DESIGN.md 正文按二级标题拆成可逐段展示的小节。
 * @param spec - DESIGN.md 正文。
 * @returns 小节标题与正文；没有二级标题时整体作为一节。
 */
function designSpecSections(spec: string): readonly { readonly title: string; readonly body: string }[] {
  const sections: { title: string; body: string[] }[] = []
  let current: { title: string; body: string[] } | undefined
  for (const line of spec.split('\n')) {
    if (line.startsWith('## ')) {
      if (current !== undefined) sections.push(current)
      current = { title: line.slice(3).trim(), body: [] }
      continue
    }
    if (current !== undefined) current.body.push(line)
  }
  if (current !== undefined) sections.push(current)
  if (sections.length === 0) {
    return spec.trim() === '' ? [] : [{ title: '', body: spec.trim() }]
  }
  return sections.map(section => ({ title: section.title, body: section.body.join('\n').trim() }))
}

/**
 * 判定云端写入失败是不是版本冲突。
 * @param code - 云端错误码。
 * @returns 需要用户确认覆盖时为 true。
 */
function isConflictCode(code: string): boolean {
  return code === 'conflict' || code === 'idempotency_conflict'
}

/**
 * 素材库页面：左侧列表选择设计系统，右侧以三段视图展示展板、契约与令牌。
 * 查询上下文由 {@link EnsureQueryClientProvider} 兜底，直接渲染本组件的单测无需自带 Provider。
 * @param props - 本地化取词函数。
 * @returns 素材库主视图与编辑弹窗。
 */
export function PrototypeLibraryPage(props: PrototypeLibraryPageProps): JSX.Element {
  return <EnsureQueryClientProvider><PrototypeLibraryPageBody {...props} /></EnsureQueryClientProvider>
}

/**
 * 素材库主体；运行时要求上层已有查询上下文。
 * @param props - 本地化取词函数。
 * @returns 素材库主视图与编辑弹窗。
 */
function PrototypeLibraryPageBody(props: PrototypeLibraryPageProps): JSX.Element {
  const t = props.t ?? zhText
  const state = usePrototypeLibraryState()
  const cloud = useCloudResources({ t })
  const prefs = usePreferences()
  const appTheme = resolveAppearance(prefs.skin)
  const libraries = useMemo(() => {
    const merged = new Map(cloud.builtin.map(library => [library.id, library] as const))
    for (const library of state.libraries) {
      if (!library.builtin && !merged.has(library.id)) merged.set(library.id, library)
    }
    return [...merged.values()]
  }, [cloud.builtin, state.libraries])
  const libraryStateView = useMemo(() => ({ ...state, libraries }), [libraries, state])
  const cloudById = useMemo(
    () => new Map(cloud.resources.map(resource => [resource.id, resource] as const)),
    [cloud.resources],
  )
  const [section, setSection] = useState<LibrarySection>(props.initialSection ?? 'styles')
  const pagePatterns = useCloudPagePatterns({ enabled: section === 'templates' })
  const [selectedId, setSelectedId] = useState<string>(state.defaultLibraryId)
  /** 展板亮暗临时覆写；未点过亮暗按钮时跟随程序主题。 */
  const [previewThemeOverride, setPreviewThemeOverride] = useState<PreviewTheme | null>(null)
  const previewTheme: PreviewTheme = previewThemeOverride ?? appTheme
  /** 预览主色临时覆写；只影响右侧展板，切换素材时清空。 */
  const [previewAccent, setPreviewAccent] = useState<string | null>(null)
  /** 展板终端：桌面全量组件矩阵 / 390px 手机画框，默认桌面。 */
  const [specimenDevice, setSpecimenDevice] = useState<SpecimenDevice>('desktop')
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [contractOpen, setContractOpen] = useState(false)
  const [projectRefresh, setProjectRefresh] = useState(0)
  const [templateGroup, setTemplateGroup] = useState<'industry' | 'patterns'>('industry')
  const [templateCreateOpen, setTemplateCreateOpen] = useState(false)
  /** 顶栏「新建」共用的沉淀任务；运行中或失败时按钮显示实时态。 */
  const distillJob = useResourceDistillJob()
  /** 模板右栏收起态由顶栏开关持有并持久化；面板只负责渲染。 */
  const [templateRailCollapsed, setTemplateRailCollapsed] = useState(storedRightRailCollapsed)
  /** 当前选中模板是否有未发布本地修改；收起右栏时用它决定顶栏提醒点。 */
  const [templateRailDirty, setTemplateRailDirty] = useState(false)
  useEffect(() => {
    try {
      localStorage.setItem(RIGHT_RAIL_COLLAPSED_KEY, templateRailCollapsed ? '1' : '0')
    } catch {
      // 存储不可用时只保留本次会话的收起态。
    }
  }, [templateRailCollapsed])
  const [modal, setModal] = useState<ModalMode>({ kind: 'closed' })
  const [form, setForm] = useState<FormState>({
    name: '',
    accent: ACCENT_CHOICES[0] ?? '#006FEE',
    radius: '12px',
    controlHeight: '36px',
    tokensCss: '',
    designSpec: '',
  })
  const [advanced, setAdvanced] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [cloudPublishing, setCloudPublishing] = useState(false)
  /** 正在获取或升级的云端资源 id；用于禁用对应按钮。 */
  const [syncingId, setSyncingId] = useState<string | null>(null)
  /** 上传覆盖被 409 拦下的资源 id；非空时详情栏与弹窗给出强制覆盖。 */
  const [uploadConflictId, setUploadConflictId] = useState<string | null>(null)
  const [notice, setNotice] = useState<PageNotice | null>(null)
  const importInputRef = useRef<HTMLInputElement>(null)
  const templateImportInputRef = useRef<HTMLInputElement>(null)

  const selected = resolvePrototypeLibrary(selectedId, libraryStateView)
  const selectedCopy = resolveLibraryCopy(selected, t)
  /** 当前素材库的主色回退值；取色器未临时改色时以它为初始值。 */
  const baseAccent = selected.palette[0] ?? ACCENT_CHOICES[0] ?? '#006FEE'
  const specimenHtml = specimenDevice === 'mobile'
    ? buildMobileSpecimenPreviewHtml(selected, previewTheme, previewAccent ?? undefined)
    : buildSpecimenPreviewHtml(selected, previewTheme, previewAccent ?? undefined)
  const sections = designSpecSections(selected.designSpec)
  /** 当前设计风格对应的云端资源 id；本机自建与内置为 undefined。 */
  const selectedCloudId = selected.cloudId
  /** 当前风格的同步状态；没有云端来源时不参与渲染。 */
  const selectedSync: CloudSyncStatus = selectedCloudId === undefined
    ? 'up_to_date'
    : cloud.syncStatusById[selectedCloudId] ?? 'up_to_date'
  const selectedCloudRevision = selectedCloudId === undefined
    ? 0
    : cloudById.get(selectedCloudId)?.revision ?? 0
  const selectedInstalledRevision = selectedCloudId === undefined
    ? null
    : cloudById.get(selectedCloudId)?.installedRevision ?? null
  /** 未获取的云端风格不能套用令牌：详情栏只显示获取状态。 */
  const selectedMissing = selectedSync === 'not_installed'
  // 没有打开项目时作用域会话号可能是上一次项目残留，这里按项目上下文再收口一次。
  const studioScopeSessionId = props.project == null ? null : (props.scopeSessionId ?? null)

  useEffect(() => {
    if (!libraries.some(lib => lib.id === selectedId)) {
      setSelectedId(state.defaultLibraryId || DEFAULT_PROTOTYPE_LIBRARY_ID)
    }
  }, [libraries, selectedId, state.defaultLibraryId])

  // 切换左侧素材时清空临时主色，避免把上一份配色带进新展板。
  useEffect(() => {
    setPreviewAccent(null)
  }, [selectedId])

  /** 沉淀完成：选中新资源、切到对应分区并给一条轻提示。 */
  const handleDistillSaved = (result: ResourceDistillResult): void => {
    if (result.libraryId !== null) {
      setSelectedId(result.libraryId)
      setSection('styles')
    } else if (result.templateId !== null) {
      setTemplateGroup('industry')
      setSection('templates')
    }
    const names = [
      ...(result.libraryId !== null ? [t('resourceDistill.targetStyle')] : []),
      ...(result.templateId !== null ? [t('resourceDistill.targetTemplate')] : []),
    ]
    setNotice({ kind: 'success', text: t('resourceDistill.success', { parts: names.join(t('resourceDistill.join')) }) })
    setProjectRefresh(value => value + 1)
  }

  /** 有后台任务时按钮显示实时进度，点击原路弹回任务卡；否则打开输入态。 */
  const openDistill = (): void => {
    if (distillJob.active && (distillJob.running || distillJob.failed)) {
      defaultResourceDistillStore.getState().openProgress()
      return
    }
    defaultResourceDistillStore.getState().openForm(handleDistillSaved)
  }
  const distillLabel = distillJob.active && distillJob.running
    ? t('resourceDistill.runningInLibrary', { done: distillJob.doneCount, total: distillJob.total })
    : distillJob.active && distillJob.failed
      ? t('resourceDistill.failedInLibrary', { done: distillJob.doneCount, total: distillJob.total })
      : t('resourceDistill.create')

  const overlayState = useOverlayState({
    isOpen: modal.kind !== 'closed',
    onOpenChange: (open) => {
      if (!open) {
        setModal({ kind: 'closed' })
        setFormError(null)
      }
    },
  })
  const contractOverlay = useOverlayState({
    isOpen: contractOpen,
    onOpenChange: setContractOpen,
  })

  const modalBase: PrototypeLibrary = modal.kind === 'duplicate'
    ? modal.source
    : modal.kind === 'edit'
      ? modal.target
      : selected

  const openCreate = (): void => {
    const base = selected
    setForm({
      name: '',
      accent: base.palette[0] ?? ACCENT_CHOICES[0] ?? '#006FEE',
      radius: tokenValue(base.tokensCss, '--radius-card', '12px'),
      controlHeight: tokenValue(base.tokensCss, '--control-h', '36px'),
      tokensCss: base.tokensCss,
      designSpec: base.designSpec,
    })
    setAdvanced(false)
    setFormError(null)
    setModal({ kind: 'create' })
  }

  const openDuplicate = (source: PrototypeLibrary, accentOverride?: string | null): void => {
    const radius = tokenValue(source.tokensCss, '--radius-card', '12px')
    const controlHeight = tokenValue(source.tokensCss, '--control-h', '36px')
    const accent = accentOverride ?? source.palette[0] ?? ACCENT_CHOICES[0] ?? '#006FEE'
    setForm({
      name: `${resolveLibraryCopy(source, t).name}${t('protoLib.copySuffix')}`,
      accent,
      radius,
      controlHeight,
      tokensCss: accentOverride == null
        ? source.tokensCss
        : generateQuickTokensCss(source, { accent, radius, controlHeight }),
      designSpec: source.designSpec,
    })
    setAdvanced(false)
    setFormError(null)
    setModal({ kind: 'duplicate', source })
  }

  const openEdit = (target: PrototypeLibrary): void => {
    setForm({
      name: target.name,
      accent: target.palette[0] ?? ACCENT_CHOICES[0] ?? '#006FEE',
      radius: tokenValue(target.tokensCss, '--radius-card', '12px'),
      controlHeight: tokenValue(target.tokensCss, '--control-h', '36px'),
      tokensCss: target.tokensCss,
      designSpec: target.designSpec,
    })
    setAdvanced(false)
    setFormError(null)
    setModal({ kind: 'edit', target })
  }

  const applyQuick = (patch: Partial<Pick<FormState, 'accent' | 'radius' | 'controlHeight'>>): void => {
    setForm((current) => {
      const next = { ...current, ...patch }
      return {
        ...next,
        tokensCss: generateQuickTokensCss(
          { tokensCss: current.tokensCss, baseCss: '' },
          {
            accent: next.accent,
            radius: next.radius,
            controlHeight: next.controlHeight,
          },
        ),
      }
    })
  }

  const handleSave = (): void => {
    const name = form.name.trim()
    if (name === '') {
      setFormError(t('protoLib.errorNameRequired'))
      return
    }
    if (form.tokensCss.trim() === '') {
      setFormError(t('protoLib.errorTokensRequired'))
      return
    }
    if (form.designSpec.trim() === '') {
      setFormError(t('protoLib.errorDesignRequired'))
      return
    }
    const density = DENSITY_CHOICES.find(choice => choice.value === form.controlHeight)
    const baseCopy = resolveLibraryCopy(modalBase, t)
    const palette = [form.accent, ...modalBase.palette.slice(1)].filter(
      (color, index, all) => all.indexOf(color) === index,
    )
    const draft: PrototypeLibraryDraft = {
      name,
      summary: modal.kind === 'create'
        ? t('protoLib.customSummary', { density: t(density?.key ?? 'protoLib.densityBalanced') })
        : baseCopy.summary,
      tags: [...baseCopy.tags],
      palette,
      tokensCss: form.tokensCss,
      baseCss: modalBase.baseCss,
      designSpec: form.designSpec,
      densityLabel: density?.density ?? modalBase.densityLabel,
      suitability: modalBase.suitability,
    }
    if (modal.kind === 'edit') {
      updateCustomLibrary(modal.target.id, draft)
      setSelectedId(modal.target.id)
    } else {
      const { created } = createCustomLibrary(draft)
      setSelectedId(created.id)
    }
    setFormError(null)
    setModal({ kind: 'closed' })
  }

  /**
   * 校验并折出设计风格编辑结果。
   *
   * 「仅保存本机」只要求名称；「上传覆盖云端」额外要求双主题令牌，
   * 因为云端正文会被所有账号直接使用。
   * @param requireQuality - 是否执行发布前质检。
   * @returns 覆盖载荷；校验不通过时为 null 并已写入错误提示。
   */
  const prepareDesignOverride = (requireQuality: boolean): CloudLocalOverrideInput | null => {
    const cloudId = modalBase.cloudId
    if (cloudId === undefined) return null
    const name = form.name.trim()
    if (name === '') {
      setFormError(t('protoLib.errorNameRequired'))
      return null
    }
    const density = DENSITY_CHOICES.find(choice => choice.value === form.controlHeight)
    const palette = [form.accent, ...modalBase.palette.slice(1)].filter(
      (color, index, all) => all.indexOf(color) === index,
    )
    const densityLabel = density?.density ?? modalBase.densityLabel
    if (requireQuality) {
      const invalid = validateDesignLibraryForCloud({
        ...modalBase,
        name,
        palette,
        tokensCss: form.tokensCss,
        designSpec: form.designSpec,
      })
      if (invalid !== undefined) {
        setFormError(t(invalid.key, invalid.params))
        return null
      }
    }
    return {
      id: cloudId,
      kind: 'design-system',
      revision: modalBase.cloudRevision ?? 1,
      name,
      summary: modalBase.summary,
      manifest: { palette: [...palette], densityLabel, tags: [...modalBase.tags] },
      payload: { tokensCss: form.tokensCss, baseCss: modalBase.baseCss, designSpec: form.designSpec },
    }
  }

  /** 官方设计风格的「仅保存本机」：改动落覆盖层，卡片标记待上传。 */
  const saveDesignLocal = (): void => {
    const input = prepareDesignOverride(true)
    if (input === null) return
    const saved = cloud.saveLocalOverride(input)
    if (!saved.ok) {
      setFormError(overrideFailureText(t, saved))
      return
    }
    setFormError(null)
    setModal({ kind: 'closed' })
    setNotice({ kind: 'success', text: t('cloudResources.savedLocal') })
  }

  /**
   * 官方设计风格的「上传覆盖云端」。
   * @param force - 409 冲突后用户确认强制覆盖。
   */
  const uploadDesignOverride = async (force: boolean): Promise<void> => {
    if (cloudPublishing) return
    const input = prepareDesignOverride(true)
    if (input === null) return
    const saved = cloud.saveLocalOverride(input)
    if (!saved.ok) {
      setFormError(overrideFailureText(t, saved))
      return
    }
    setCloudPublishing(true)
    setFormError(null)
    const result = await cloud.uploadLocalOverride(
      input.id,
      force ? { forceOverwrite: true } : {},
    )
    setCloudPublishing(false)
    if (!result.ok) {
      if (!force && isConflictCode(result.error.code)) {
        setUploadConflictId(input.id)
        setFormError(t('cloudResources.conflictRetained'))
        return
      }
      setFormError(t('cloudResources.uploadFailed', { detail: result.error.message }))
      return
    }
    setUploadConflictId(null)
    setModal({ kind: 'closed' })
    setNotice({
      kind: 'success',
      text: t('cloudResources.uploadDone', { version: result.value.revision }),
    })
  }

  /** 新建或复制出的设计风格直接发布为官方素材。 */
  const publishDesignLibrary = async (): Promise<void> => {
    if (cloudPublishing) return
    const name = form.name.trim()
    if (name === '') {
      setFormError(t('protoLib.errorNameRequired'))
      return
    }
    const density = DENSITY_CHOICES.find(choice => choice.value === form.controlHeight)
    const palette = [form.accent, ...modalBase.palette.slice(1)].filter(
      (color, index, all) => all.indexOf(color) === index,
    )
    const candidate: PrototypeLibrary = {
      ...modalBase,
      id: modalBase.id,
      name,
      summary: modalBase.summary,
      palette,
      tokensCss: form.tokensCss,
      designSpec: form.designSpec,
      designTokens: form.tokensCss,
      componentGuidelines: form.designSpec,
      densityLabel: density?.density ?? modalBase.densityLabel,
    }
    const invalid = validateDesignLibraryForCloud(candidate)
    if (invalid !== undefined) {
      setFormError(t(invalid.key, invalid.params))
      return
    }
    setCloudPublishing(true)
    setFormError(null)
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '')
      || `official-${Date.now().toString(36)}`
    const manifest = {
      palette: [...palette],
      densityLabel: candidate.densityLabel,
      tags: [...candidate.tags],
    }
    const payload = {
      tokensCss: form.tokensCss,
      baseCss: modalBase.baseCss,
      designSpec: form.designSpec,
    }
    const result = await createCloudResource({
      slug,
      kind: 'design-system',
      status: 'published',
      name,
      category: 'modern',
      summary: modalBase.summary,
      manifest,
      payload,
    })
    setCloudPublishing(false)
    if (!result.ok) {
      setFormError(t('cloudResources.publishFailed', { detail: result.error.message }))
      return
    }
    setModal({ kind: 'closed' })
    setNotice({ kind: 'success', text: t('cloudResources.publishDone', { name }) })
    await cloud.refresh(false)
  }

  const handleSetDefault = (id: string): void => {
    setDefaultPrototypeLibraryId(id)
    setSelectedId(id)
  }

  const handleConfirmDelete = (id: string): void => {
    const next = deleteCustomLibrary(id)
    setConfirmDelete(false)
    if (selectedId === id) setSelectedId(next.defaultLibraryId)
  }

  const handleCopy = async (text: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text)
      setNotice({ kind: 'success', text: t('protoLib.copied') })
    } catch (error: unknown) {
      // 剪贴板权限被拒或不可用时，提示手动选择文本复制。
      void error
      setNotice({ kind: 'error', text: t('protoLib.copyFailed') })
    }
  }

  const handleExport = (library: PrototypeLibrary): void => {
    try {
      const blob = new Blob([serializeLibraryPack(library)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `${library.id}.design-system.json`
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      URL.revokeObjectURL(url)
      setNotice({ kind: 'success', text: t('protoLib.exportSuccess') })
    } catch (error: unknown) {
      setNotice({
        kind: 'error',
        text: t('protoLib.exportFailed', { detail: error instanceof Error ? error.message : String(error) }),
      })
    }
  }

  const handleImportFile = async (file: File): Promise<void> => {
    try {
      const draft = parseLibraryPackJson(await file.text())
      const { created } = createCustomLibrary(draft)
      setSelectedId(created.id)
      setNotice({ kind: 'success', text: t('protoLib.importSuccess', { name: draft.name }) })
    } catch (error: unknown) {
      setNotice({
        kind: 'error',
        text: t('protoLib.importFailed', { detail: error instanceof Error ? error.message : String(error) }),
      })
    }
  }

  const handleTemplateImportFile = async (file: File): Promise<void> => {
    try {
      const draft = parseTemplatePackJson(await file.text())
      const { created } = createUserTemplate(draft)
      setSection('templates')
      setNotice({ kind: 'success', text: t('protoTpl.importSuccess', { name: created.name }) })
    } catch (error: unknown) {
      setNotice({
        kind: 'error',
        text: t('protoTpl.importFailed', { detail: error instanceof Error ? error.message : String(error) }),
      })
    }
  }

  const modalHeading = modal.kind === 'edit'
    ? t('protoLib.modalEditTitle', { name: modal.target.name })
    : modal.kind === 'duplicate'
      ? t('protoLib.modalDuplicateTitle', { name: resolveLibraryCopy(modal.source, t).name })
      : t('protoLib.modalCreateTitle')

  /** 编辑既有官方素材：底部换成「仅保存本机 / 上传覆盖云端」，不再有草稿发布。 */
  const editingOfficial = modal.kind === 'edit' && modalBase.cloudId !== undefined

  const designFiles = buildDesignSystemFiles(selected)

  /**
   * 上线或下架一条云端资源。
   * @param cloudId - 云端资源 id。
   * @param status - 目标状态。
   */
  const changeCloudStatus = async (cloudId: string, status: 'published' | 'archived'): Promise<void> => {
    const resource = cloudById.get(cloudId)
    if (resource === undefined) return
    setSyncingId(cloudId)
    const result = await setCloudResourceStatus(resource, status)
    setSyncingId(null)
    if (!result.ok) {
      setNotice({ kind: 'error', text: t('cloudResources.actionFailed', { detail: result.error.message }) })
      return
    }
    await cloud.refresh(false)
  }

  /**
   * 获取或升级单条资源；成功后同步状态立即从本机状态读出，无需整页刷新。
   * @param cloudId - 云端资源 id。
   */
  const upgradeResource = async (cloudId: string): Promise<void> => {
    const resource = cloudById.get(cloudId)
    if (resource === undefined) return
    setSyncingId(cloudId)
    const result = await cloud.upgradeOne(cloudId)
    setSyncingId(null)
    if (!result.ok) {
      setNotice({
        kind: 'error',
        text: t('cloudResources.upgradeOneFailed', { name: resource.name, detail: result.error.message }),
      })
      return
    }
    setNotice({
      kind: 'success',
      text: t('cloudResources.upgradeOneDone', { name: resource.name, version: result.value.revision }),
    })
  }

  /**
   * 上传本机编辑覆盖云端；409 先保留改动并给出强制覆盖入口。
   * @param cloudId - 云端资源 id。
   * @param force - 用户确认强制覆盖云端最新版本。
   */
  const uploadResource = async (cloudId: string, force: boolean): Promise<void> => {
    setSyncingId(cloudId)
    const result = await cloud.uploadLocalOverride(cloudId, force ? { forceOverwrite: true } : {})
    setSyncingId(null)
    if (!result.ok) {
      if (!force && isConflictCode(result.error.code)) {
        setUploadConflictId(cloudId)
        setNotice({ kind: 'error', text: t('cloudResources.conflictRetained') })
        return
      }
      setNotice({ kind: 'error', text: t('cloudResources.uploadFailed', { detail: result.error.message }) })
      return
    }
    setUploadConflictId(null)
    setNotice({
      kind: 'success',
      text: t('cloudResources.uploadDone', { version: result.value.revision }),
    })
  }

  /** 批量获取与升级所有待获取、可升级条目。 */
  const upgradeAll = async (): Promise<void> => {
    const report = await cloud.upgradeAll()
    const upgraded = Object.keys(report.upgraded).length
    if (report.failed.length > 0) {
      const first = report.failed[0]
      setNotice({
        kind: 'error',
        text: t('cloudResources.upgradeFailed', {
          count: report.failed.length,
          detail: first === undefined ? '' : `${first.name}: ${first.message}`,
        }),
      })
      return
    }
    if (upgraded === 0) {
      setNotice({ kind: 'success', text: t('cloudResources.upgradeAllNone') })
      return
    }
    setNotice({ kind: 'success', text: t('cloudResources.upgradeAllDone', { count: upgraded }) })
  }

  const cloudBinding: CloudBinding = {
    t,
    maintenance: cloud.maintenance,
    statusOf: (cloudId: string): CloudSyncStatus => cloud.syncStatusById[cloudId] ?? 'up_to_date',
    revisionOf: (cloudId: string): number => cloudById.get(cloudId)?.revision ?? 0,
    installedRevisionOf: (cloudId: string): number | null => cloudById.get(cloudId)?.installedRevision ?? null,
    isDirty: (cloudId: string): boolean => cloud.dirtyOf(cloudId) !== undefined,
    upgrade: (cloudId: string): void => { void upgradeResource(cloudId) },
    upload: (cloudId: string): void => { void uploadResource(cloudId, false) },
    archive: (cloudId: string): void => { void changeCloudStatus(cloudId, 'archived') },
    clearOverride: (cloudId: string): void => { cloud.clearLocalOverride(cloudId) },
  }

  const renderCard = (library: PrototypeLibrary): JSX.Element => {
    const copy = resolveLibraryCopy(library, t)
    const isSelected = selected.id === library.id
    const isDefault = state.defaultLibraryId === library.id
    const cloudId = library.cloudId
    return (
      <article
        key={library.id}
        className={isSelected ? 'proto-lib-card-shell selected' : 'proto-lib-card-shell'}
        data-testid="proto-lib-card"
        data-library-id={library.id}
        data-builtin={library.builtin ? 'true' : 'false'}
        data-selected={isSelected ? 'true' : 'false'}
      >
        <button
          type="button"
          className="proto-lib-card-select"
          data-testid="proto-lib-card-select"
          aria-pressed={isSelected}
          onClick={() => { setSelectedId(library.id) }}
        >
          <span className="proto-lib-card-head">
            <span className="proto-lib-card-name">{copy.name}</span>
            <span className="proto-lib-card-chips">
              {isDefault && (
                <Chip size="sm" variant="soft" color="success" data-testid="proto-lib-default-badge">
                  {t('protoLib.badgeDefault')}
                </Chip>
              )}
              <Chip size="sm" variant="soft" color="default" data-testid="proto-lib-density-chip">
                {t(library.densityLabel)}
              </Chip>
              {cloudId !== undefined && (
                <CloudSyncChip
                  t={t}
                  status={cloudBinding.statusOf(cloudId)}
                  dirty={cloudBinding.isDirty(cloudId)}
                  revision={cloudBinding.revisionOf(cloudId)}
                  testId={`proto-lib-sync-${library.id}`}
                />
              )}
            </span>
          </span>
          <span className="proto-lib-palette" aria-label={t('protoLib.paletteTitle')}>
            {library.palette.map((color, index) => (
              <span
                key={`${library.id}-swatch-${String(index)}`}
                className="proto-lib-swatch"
                style={{ backgroundColor: color }}
                title={color}
              />
            ))}
          </span>
        </button>
      </article>
    )
  }


  return (
    <section className="page proto-lib-page" data-testid="page-prototype-library">
      <header className="page-head page-toolbar proto-lib-head" data-testid="proto-lib-head">
        <div className="proto-lib-head-switches">
          <Tabs
            className="proto-lib-section-switch"
            selectedKey={section}
            onSelectionChange={(key) => {
              if (key === 'styles' || key === 'templates' || key === 'projects') {
                setSection(key)
                setNotice(null)
                if (key !== 'templates') setTemplateCreateOpen(false)
              }
            }}
            aria-label={t('protoLib.title')}
          >
            <Tabs.ListContainer>
              <Tabs.List aria-label={t('protoLib.title')}>
                {(['styles', 'templates', 'projects'] as const).map(key => (
                  <Tabs.Tab
                    key={key}
                    id={key}
                    data-testid={`proto-lib-section-${key}`}
                    className="relative z-10 whitespace-nowrap"
                  >
                    <Tabs.Indicator />
                    {t(key === 'styles' ? 'protoLib.tabStyles' : key === 'templates' ? 'protoLib.tabTemplates' : 'protoLib.tabProjects')}
                  </Tabs.Tab>
                ))}
              </Tabs.List>
            </Tabs.ListContainer>
          </Tabs>
          {section === 'templates' && (
            <>
              <span className="proto-lib-head-divider" data-testid="proto-lib-head-divider" aria-hidden="true" />
              <Tabs
                className="proto-tpl-group-tabs"
                selectedKey={templateGroup}
                onSelectionChange={(key) => {
                  if (key === 'industry' || key === 'patterns') setTemplateGroup(key)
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
            </>
          )}
        </div>
        <div className="page-actions proto-lib-actions">
          {cloud.pendingCount > 0 ? (
            <Button
              variant="primary"
              size="sm"
              data-testid="proto-lib-cloud-upgrade-all"
              isDisabled={cloud.loading}
              onPress={() => { void upgradeAll() }}
            >
              {t('cloudResources.upgradeAll', { count: cloud.pendingCount })}
            </Button>
          ) : (
            <Button
              isIconOnly
              variant="ghost"
              size="sm"
              className={cloud.loading ? 'proto-lib-icon-btn is-spinning' : 'proto-lib-icon-btn'}
              data-testid="proto-lib-cloud-refresh"
              aria-label={cloud.loading ? t('cloudResources.refreshing') : t('protoLib.checkUpdatesHint')}
              data-tip={cloud.loading ? t('cloudResources.refreshing') : t('protoLib.checkUpdatesHint')}
              isDisabled={cloud.loading}
              onPress={() => {
                void cloud.refresh(true)
                setProjectRefresh(current => current + 1)
              }}
            >
              <RefreshCw size={15} aria-hidden="true" />
            </Button>
          )}
          {section === 'styles' && (
            <>
              <Button
                variant="primary"
                size="sm"
                data-testid="proto-lib-distill-open"
                onPress={openDistill}
              >
                <Plus size={14} aria-hidden="true" />
                {distillLabel}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                data-testid="proto-lib-import"
                onPress={() => { importInputRef.current?.click() }}
              >
                <Upload size={14} aria-hidden="true" />
                {t('protoLib.import')}
              </Button>
              <Button
                variant="primary"
                size="sm"
                data-testid="proto-lib-create"
                onPress={openCreate}
              >
                <Plus size={14} aria-hidden="true" />
                {t('protoLib.create')}
              </Button>
            </>
          )}
          {section === 'templates' && (
            <>
              <Button
                variant="primary"
                size="sm"
                data-testid="proto-lib-distill-open"
                onPress={openDistill}
              >
                <Plus size={14} aria-hidden="true" />
                {distillLabel}
              </Button>
              <Button
                isIconOnly
                variant="ghost"
                size="sm"
                className="proto-lib-icon-btn"
                data-testid="proto-lib-template-import"
                aria-label={t('protoTpl.import')}
                data-tip={t('protoTpl.import')}
                onPress={() => { templateImportInputRef.current?.click() }}
              >
                <Upload size={15} aria-hidden="true" />
              </Button>
              {templateGroup === 'industry' && (
                <>
                  <Button
                    variant="primary"
                    size="sm"
                    className="proto-lib-new-btn"
                    data-testid="proto-tpl-new-template"
                    aria-label={t('protoTpl.newTemplateAria')}
                    data-tip={t('protoTpl.newTemplateAria')}
                    onPress={() => { setTemplateCreateOpen(true) }}
                  >
                    <Plus size={13} aria-hidden="true" />
                    {t('protoTpl.newTemplateCompact')}
                  </Button>
                  <span className="proto-lib-head-divider" aria-hidden="true" />
                  <Button
                    isIconOnly
                    variant="ghost"
                    size="sm"
                    className={templateRailCollapsed
                      ? 'proto-lib-icon-btn proto-tpl-rail-toggle'
                      : 'proto-lib-icon-btn proto-tpl-rail-toggle is-active'}
                    data-testid="proto-tpl-rail-toggle"
                    data-collapsed={templateRailCollapsed ? 'true' : 'false'}
                    aria-label={templateRailCollapsed ? t('protoTpl.railExpand') : t('protoTpl.railCollapse')}
                    data-tip={templateRailCollapsed ? t('protoTpl.railExpand') : t('protoTpl.railCollapse')}
                    onPress={() => { setTemplateRailCollapsed(current => !current) }}
                  >
                    {templateRailCollapsed
                      ? <PanelRightOpen size={15} aria-hidden="true" />
                      : <PanelRightClose size={15} aria-hidden="true" />}
                    {templateRailDirty && templateRailCollapsed ? (
                      <span
                        className="proto-tpl-rail-dirty-dot"
                        data-testid="proto-tpl-rail-dirty-dot"
                        aria-hidden="true"
                      />
                    ) : null}
                  </Button>
                </>
              )}
            </>
          )}
          {section === 'projects' && props.project != null && props.onSaveCurrentProjectTemplate !== undefined && (
            <Button
              variant="secondary"
              size="sm"
              data-testid="proto-lib-save-project-template"
              onPress={props.onSaveCurrentProjectTemplate}
            >
              {t('protoLib.saveCurrentTemplate')}
            </Button>
          )}
        </div>
      </header>

      {cloud.error !== null && (
        <p className="problem proto-lib-notice" role="status" data-testid="cloud-refresh-error">{cloud.error}</p>
      )}

      <input
        ref={importInputRef}
        type="file"
        accept=".json,application/json"
        className="proto-lib-file-input"
        data-testid="proto-lib-import-input"
        aria-label={t('protoLib.import')}
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file !== undefined) void handleImportFile(file)
        }}
      />
      <input
        ref={templateImportInputRef}
        type="file"
        accept=".json,application/json"
        className="proto-lib-file-input"
        data-testid="proto-lib-template-import-input"
        aria-label={t('protoTpl.import')}
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file !== undefined) void handleTemplateImportFile(file)
        }}
      />

      {notice !== null && (
        <p
          className={notice.kind === 'error' ? 'problem proto-lib-notice' : 'proto-lib-notice'}
          role="status"
          data-testid="proto-lib-notice"
        >
          {notice.text}
        </p>
      )}


      {section === 'templates' && (
        <PrototypeTemplatesPanel
          t={t}
          group={templateGroup}
          onGroupChange={setTemplateGroup}
          createOpen={templateCreateOpen}
          onCreateOpenChange={setTemplateCreateOpen}
          scopeSessionId={studioScopeSessionId}
          studioOpen={props.studioOpen === true}
          cloudTemplates={cloud.templates.filter(template => template.cloudId !== undefined)}
          cloud={cloudBinding}
          pagePatterns={pagePatterns.patterns}
          railPatterns={pagePatterns.libraryPatterns}
          rightRailCollapsed={templateRailCollapsed}
          onDirtyChange={setTemplateRailDirty}
        />
      )}

      {section === 'projects' && (
        props.onProjectCreated === undefined
          ? <p className="empty">{t('protoLib.projectsUnavailable')}</p>
          : (
            <ResourceProjectsPanel
              t={t}
              refreshKey={projectRefresh}
              cloudProjects={cloud.projects}
              cloud={cloudBinding}
              onCreated={props.onProjectCreated}
            />
          )
      )}

      {section === 'styles' && (
        <>
          <div className="proto-lib-workspace">
            <section className="proto-lib-stage" data-testid="proto-lib-stage">
              <div className="proto-canvas-float-bar proto-lib-canvas-bar" data-testid="proto-lib-canvas-bar">
                <strong>{selectedCopy.name}</strong>
                <span className="proto-canvas-float-sep" aria-hidden="true">·</span>
                <span className="proto-lib-canvas-note">{t('protoLib.specimenCanvasNote')}</span>
                <div className="proto-lib-device-switch" data-testid="proto-lib-device-switch">
                  <button
                    type="button"
                    className="proto-lib-device-btn"
                    data-testid="proto-lib-device-desktop"
                    aria-pressed={specimenDevice === 'desktop'}
                    aria-label={t('protoLib.previewDesktop')}
                    data-tip={t('protoLib.previewDesktop')}
                    onClick={() => { setSpecimenDevice('desktop') }}
                  >
                    <Monitor size={13} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="proto-lib-device-btn"
                    data-testid="proto-lib-device-mobile"
                    aria-pressed={specimenDevice === 'mobile'}
                    aria-label={t('protoLib.previewMobile')}
                    data-tip={t('protoLib.previewMobile')}
                    onClick={() => { setSpecimenDevice('mobile') }}
                  >
                    <Smartphone size={13} aria-hidden="true" />
                  </button>
                </div>
              </div>
              <div className="proto-lib-detail-body">
                {selectedMissing ? (
                  <p className="empty proto-lib-detail-pending" data-testid="proto-lib-detail-pending">
                    {t('cloudResources.needInstall')}
                  </p>
                ) : (
                  <div className="proto-lib-preview-pane" data-testid="proto-lib-panel-preview">
                    <iframe
                      title={t('protoLib.specimenLabel')}
                      className="proto-lib-iframe"
                      data-testid="proto-lib-preview-iframe"
                      data-theme={previewTheme}
                      sandbox=""
                      srcDoc={specimenHtml}
                    />
                  </div>
                )}
              </div>
            </section>

            <aside className="proto-lib-detail info-card" data-testid="proto-lib-detail" data-library-id={selected.id}>
              <header className="proto-lib-detail-head">
                <h3 data-testid="proto-lib-detail-name">
                  {selectedCopy.name}
                  {selectedCopy.nameEn === undefined || selectedCopy.nameEn === selectedCopy.name
                    ? ''
                    : ` · ${selectedCopy.nameEn}`}
                </h3>
              </header>
              <div className="proto-lib-detail-actions">
                {!selectedMissing && state.defaultLibraryId !== selected.id && (
                  <Button
                    size="sm"
                    variant="secondary"
                    data-testid="proto-lib-detail-set-default"
                    onPress={() => { handleSetDefault(selected.id) }}
                  >
                    <Star size={13} aria-hidden="true" />
                    {t('protoLib.setDefault')}
                  </Button>
                )}
                {!selectedMissing && (
                  <>
                    <Button
                      size="sm"
                      variant="secondary"
                      data-testid="proto-lib-detail-duplicate"
                      onPress={() => { openDuplicate(selected) }}
                    >
                      <Copy size={13} aria-hidden="true" />
                      {t('protoLib.duplicate')}
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      data-testid="proto-lib-detail-export"
                      onPress={() => { handleExport(selected) }}
                    >
                      <Download size={13} aria-hidden="true" />
                      {t('protoLib.export')}
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      data-testid="proto-lib-contract-open"
                      onPress={() => { setContractOpen(true) }}
                    >
                      {t('protoLib.contractAndTokens')}
                    </Button>
                  </>
                )}
                {!selected.builtin && (
                  confirmDelete
                    ? (
                      <>
                        <Button
                          size="sm"
                          variant="danger"
                          data-testid="proto-lib-delete-confirm"
                          onPress={() => { handleConfirmDelete(selected.id) }}
                        >
                          {t('protoLib.deleteConfirm')}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          data-testid="proto-lib-delete-cancel"
                          onPress={() => { setConfirmDelete(false) }}
                        >
                          {t('protoLib.deleteCancel')}
                        </Button>
                      </>
                    )
                    : (
                      <>
                        <Button
                          size="sm"
                          variant="secondary"
                          data-testid="proto-lib-detail-edit"
                          onPress={() => { openEdit(selected) }}
                        >
                          <Pencil size={13} aria-hidden="true" />
                          {t('protoLib.edit')}
                        </Button>
                        <Button
                          size="sm"
                          variant="danger-soft"
                          data-testid="proto-lib-detail-delete"
                          aria-label={t('protoLib.delete')}
                          onPress={() => { setConfirmDelete(true) }}
                        >
                          <Trash2 size={13} aria-hidden="true" />
                        </Button>
                      </>
                    )
                )}
              </div>

              {selectedCloudId !== undefined && (
                <div className="proto-lib-sync-row">
                  <CloudSyncBanner
                    t={t}
                    status={selectedSync}
                    revision={selectedCloudRevision}
                    installedRevision={selectedInstalledRevision}
                    dirty={cloud.dirtyOf(selectedCloudId) !== undefined}
                    busy={syncingId === selectedCloudId}
                    onUpgrade={() => { void upgradeResource(selectedCloudId) }}
                    onUpload={cloud.maintenance ? () => { void uploadResource(selectedCloudId, false) } : undefined}
                    testId="proto-lib-detail-sync"
                  />
                  {uploadConflictId === selectedCloudId && (
                    <Button
                      size="sm"
                      variant="danger"
                      data-testid="proto-lib-detail-force-overwrite"
                      onPress={() => { void uploadResource(selectedCloudId, true) }}
                    >
                      {t('cloudResources.forceOverwrite')}
                    </Button>
                  )}
                </div>
              )}

              {!selectedMissing && (
                <div className="proto-lib-subbar">
                  <div className="proto-lib-preview-actions">
                    <div className="proto-lib-seg" role="group" aria-label={t('protoLib.previewThemeLabel')}>
                      {(['light', 'dark'] as const).map(theme => (
                        <button
                          key={theme}
                          type="button"
                          className={previewTheme === theme ? 'proto-lib-seg-item proto-lib-seg-on' : 'proto-lib-seg-item'}
                          aria-pressed={previewTheme === theme}
                          data-testid={`proto-lib-theme-${theme}`}
                          onClick={() => { setPreviewThemeOverride(theme) }}
                        >
                          {theme === 'light' ? t('protoLib.previewLight') : t('protoLib.previewDark')}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div
                    className="proto-lib-accent-bar"
                    data-testid="proto-lib-accent-bar"
                    role="group"
                    aria-label={t('protoLib.accentBarLabel')}
                  >
                    {ACCENT_CHOICES.map((color) => {
                      const active = previewAccent !== null && previewAccent.toLowerCase() === color.toLowerCase()
                      return (
                        <button
                          key={color}
                          type="button"
                          className={active ? 'proto-lib-accent-swatch is-active' : 'proto-lib-accent-swatch'}
                          style={{ backgroundColor: color }}
                          aria-label={t('protoLib.accentOption', { color })}
                          aria-pressed={active}
                          title={color}
                          data-testid={`proto-lib-accent-swatch-${color.replace('#', '')}`}
                          onClick={() => { setPreviewAccent(color) }}
                        />
                      )
                    })}
                    <label className="proto-lib-accent-picker" title={t('protoLib.accentPicker')}>
                      <input
                        type="color"
                        className="proto-lib-accent-input"
                        data-testid="proto-lib-accent-picker"
                        aria-label={t('protoLib.accentPicker')}
                        value={(previewAccent ?? baseAccent).toLowerCase()}
                        onChange={(event) => { setPreviewAccent(event.target.value) }}
                      />
                    </label>
                    {previewAccent !== null && (
                      <>
                        <button
                          type="button"
                          className="proto-lib-accent-reset"
                          data-testid="proto-lib-accent-reset"
                          onClick={() => { setPreviewAccent(null) }}
                        >
                          {t('protoLib.accentReset')}
                        </button>
                        <button
                          type="button"
                          className="proto-lib-accent-duplicate"
                          data-testid="proto-lib-accent-duplicate"
                          onClick={() => { openDuplicate(selected, previewAccent) }}
                        >
                          {t('protoLib.accentDuplicate')}
                        </button>
                      </>
                    )}
                  </div>
                </div>
              )}

              {selectedCloudId !== undefined && cloud.maintenance && (
                <CloudAdminActions
                  t={t}
                  status={selected.cloudStatus ?? 'published'}
                  canEdit={!selectedMissing}
                  canUpload={cloud.dirtyOf(selectedCloudId) !== undefined}
                  busy={syncingId === selectedCloudId}
                  onEdit={() => { openEdit(selected) }}
                  onArchive={() => {
                    void changeCloudStatus(
                      selectedCloudId,
                      selected.cloudStatus === 'archived' ? 'published' : 'archived',
                    )
                  }}
                  onUpload={() => { void uploadResource(selectedCloudId, false) }}
                  testId="proto-lib-detail"
                />
              )}

              <div className="proto-lib-rail" role="group" aria-label={t('protoLib.listHeading', { count: libraries.length })}>
                <div className="proto-lib-rail-title">{t('protoLib.listHeading', { count: libraries.length })}</div>
                <div className="proto-lib-rail-list" data-testid="proto-lib-list">
                  {libraries.map(library => renderCard(library))}
                </div>
              </div>
            </aside>
          </div>

          <Modal.Root state={contractOverlay}>
            <Modal.Backdrop isDismissable variant="transparent" className="glass-modal-backdrop">
              <Modal.Container placement="center" size="lg" className="glass-modal">
                <Modal.Dialog className="glass-modal-panel" data-testid="proto-lib-contract-modal">
                  <Modal.Header>
                    <Modal.Heading>{t('protoLib.contractAndTokens')}</Modal.Heading>
                    <Modal.CloseTrigger data-testid="proto-lib-contract-close" aria-label={t('protoLib.modalClose')} />
                  </Modal.Header>
                  <Modal.Body>
                    <div className="proto-lib-doc-pane" data-testid="proto-lib-contract-panel">
                      {sections.length === 0 && (
                        <p className="empty" data-testid="proto-lib-contract-empty">{t('protoLib.contractEmpty')}</p>
                      )}
                      {sections.map(section => (
                        <section key={section.title} className="proto-lib-doc-card">
                          {section.title !== '' && <h4>{section.title}</h4>}
                          <pre className="proto-lib-doc-text">{section.body}</pre>
                        </section>
                      ))}
                      <section className="proto-lib-code-block">
                        <div className="proto-lib-code-head">
                          <h4>{t('protoLib.tokensCssTitle')}</h4>
                          <Button
                            size="sm"
                            variant="secondary"
                            data-testid="proto-lib-copy-tokens"
                            onPress={() => { void handleCopy(designFiles['tokens.css']) }}
                          >
                            <Copy size={12} aria-hidden="true" />
                            {t('protoLib.copy')}
                          </Button>
                        </div>
                        <pre className="proto-lib-code" data-testid="proto-lib-tokens-css">{designFiles['tokens.css']}</pre>
                      </section>
                      <section className="proto-lib-code-block">
                        <div className="proto-lib-code-head">
                          <h4>{t('protoLib.baseCssTitle')}</h4>
                          <Button
                            size="sm"
                            variant="secondary"
                            data-testid="proto-lib-copy-base"
                            onPress={() => { void handleCopy(designFiles['base.css']) }}
                          >
                            <Copy size={12} aria-hidden="true" />
                            {t('protoLib.copy')}
                          </Button>
                        </div>
                        <pre className="proto-lib-code" data-testid="proto-lib-base-css">{designFiles['base.css']}</pre>
                      </section>
                    </div>
                  </Modal.Body>
                </Modal.Dialog>
              </Modal.Container>
            </Modal.Backdrop>
          </Modal.Root>

          <Modal.Root state={overlayState}>
            <Modal.Backdrop isDismissable variant="transparent" className="glass-modal-backdrop">
              <Modal.Container placement="center" size="lg" className="glass-modal">
                <Modal.Dialog className="glass-modal-panel proto-lib-modal-panel" data-testid="proto-lib-modal">
                  <Modal.Header>
                    <Modal.Heading>{modalHeading}</Modal.Heading>
                    <Modal.CloseTrigger data-testid="proto-lib-modal-close" aria-label={t('protoLib.modalClose')} />
                  </Modal.Header>
                  <Modal.Body>
                    <div className="proto-lib-form">
                      <label className="proto-lib-field">
                        <span>{t('protoLib.fieldName')}</span>
                        <input
                          className="proto-lib-input"
                          data-testid="proto-lib-form-name"
                          value={form.name}
                          placeholder={t('protoLib.fieldNamePlaceholder')}
                          onChange={(event) => { setForm(current => ({ ...current, name: event.target.value })) }}
                        />
                      </label>

                      <div className="proto-lib-field">
                        <span>{t('protoLib.fieldAccent')}</span>
                        <div className="proto-lib-color-row" data-testid="proto-lib-form-colors">
                          {ACCENT_CHOICES.map(color => (
                            <button
                              key={color}
                              type="button"
                              className={form.accent === color ? 'proto-lib-color-dot proto-lib-color-dot-on' : 'proto-lib-color-dot'}
                              style={{ backgroundColor: color }}
                              aria-label={t('protoLib.accentOption', { color })}
                              aria-pressed={form.accent === color}
                              title={color}
                              data-testid={`proto-lib-form-color-${color.replace('#', '')}`}
                              onClick={() => { applyQuick({ accent: color }) }}
                            />
                          ))}
                        </div>
                      </div>

                      <div className="proto-lib-form-grid">
                        <div className="proto-lib-field">
                          <span>{t('protoLib.fieldRadius')}</span>
                          <div className="proto-lib-seg proto-lib-seg-wide" role="group" aria-label={t('protoLib.fieldRadius')}>
                            {RADIUS_CHOICES.map(choice => (
                              <button
                                key={choice.value}
                                type="button"
                                className={form.radius === choice.value ? 'proto-lib-seg-item proto-lib-seg-on' : 'proto-lib-seg-item'}
                                aria-pressed={form.radius === choice.value}
                                data-testid={`proto-lib-form-radius-${choice.value}`}
                                onClick={() => { applyQuick({ radius: choice.value }) }}
                              >
                                {t(choice.key)}
                              </button>
                            ))}
                          </div>
                        </div>
                        <div className="proto-lib-field">
                          <span>{t('protoLib.fieldDensity')}</span>
                          <div className="proto-lib-seg proto-lib-seg-wide" role="group" aria-label={t('protoLib.fieldDensity')}>
                            {DENSITY_CHOICES.map(choice => (
                              <button
                                key={choice.value}
                                type="button"
                                className={form.controlHeight === choice.value ? 'proto-lib-seg-item proto-lib-seg-on' : 'proto-lib-seg-item'}
                                aria-pressed={form.controlHeight === choice.value}
                                data-testid={`proto-lib-form-density-${choice.value}`}
                                onClick={() => { applyQuick({ controlHeight: choice.value }) }}
                              >
                                {t(choice.key)}
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>

                      <div className="proto-lib-live" data-testid="proto-lib-form-live">
                        <span className="proto-lib-live-label">{t('protoLib.livePreview')}</span>
                        <div className="proto-lib-live-items">
                          <span
                            className="proto-lib-live-chip"
                            style={{
                              background: `${form.accent}22`,
                              color: form.accent,
                              borderRadius: form.radius === '0px' ? '0px' : '999px',
                            }}
                          >
                            {t('protoLib.liveChip')}
                          </span>
                          <span
                            className="proto-lib-live-button"
                            style={{
                              background: form.accent,
                              borderRadius: form.radius,
                              height: form.controlHeight,
                            }}
                          >
                            {t('protoLib.liveButton')}
                          </span>
                        </div>
                      </div>

                      <button
                        type="button"
                        className="proto-lib-advanced-toggle"
                        aria-expanded={advanced}
                        data-testid="proto-lib-form-advanced"
                        onClick={() => { setAdvanced(current => !current) }}
                      >
                        <span>{t('protoLib.advancedToggle')}</span>
                        <span>{advanced ? t('protoLib.advancedCollapse') : t('protoLib.advancedExpand')}</span>
                      </button>

                      {advanced && (
                        <div className="proto-lib-advanced-area" data-testid="proto-lib-form-advanced-area">
                          <label className="proto-lib-field">
                            <span>{t('protoLib.fieldTokensCss')}</span>
                            <textarea
                              className="proto-lib-textarea mono"
                              data-testid="proto-lib-form-tokens"
                              rows={8}
                              value={form.tokensCss}
                              onChange={(event) => { setForm(current => ({ ...current, tokensCss: event.target.value })) }}
                            />
                          </label>
                          <label className="proto-lib-field">
                            <span>{t('protoLib.fieldDesignSpec')}</span>
                            <textarea
                              className="proto-lib-textarea mono"
                              data-testid="proto-lib-form-design"
                              rows={6}
                              value={form.designSpec}
                              onChange={(event) => { setForm(current => ({ ...current, designSpec: event.target.value })) }}
                            />
                          </label>
                        </div>
                      )}

                      {formError !== null && (
                        <p className="problem" data-testid="proto-lib-form-error">{formError}</p>
                      )}

                      <div className="proto-lib-modal-actions">
                        {editingOfficial && (
                          <>
                            {uploadConflictId === modalBase.cloudId && (
                              <Button
                                size="sm"
                                variant="danger"
                                data-testid="proto-lib-form-force-overwrite"
                                isDisabled={cloudPublishing}
                                onPress={() => { void uploadDesignOverride(true) }}
                              >
                                {t('cloudResources.forceOverwrite')}
                              </Button>
                            )}
                            <Button
                              size="sm"
                              variant="secondary"
                              data-testid="proto-lib-form-save-local"
                              isDisabled={cloudPublishing}
                              onPress={saveDesignLocal}
                            >
                              {t('cloudResources.saveLocalOnly')}
                            </Button>
                            <Button
                              size="sm"
                              variant="primary"
                              data-testid="proto-lib-cloud-upload"
                              isDisabled={cloudPublishing}
                              onPress={() => { void uploadDesignOverride(false) }}
                            >
                              {cloudPublishing
                                ? t('cloudResources.uploading')
                                : t('cloudResources.uploadOverwrite')}
                            </Button>
                          </>
                        )}
                        {!editingOfficial && cloud.maintenance && (
                          <Button
                            size="sm"
                            variant="secondary"
                            data-testid="proto-lib-cloud-publish"
                            isDisabled={cloudPublishing}
                            onPress={() => { void publishDesignLibrary() }}
                          >
                            {t('cloudResources.publishAsOfficial')}
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="secondary"
                          data-testid="proto-lib-form-cancel"
                          onPress={() => { setModal({ kind: 'closed' }); setFormError(null) }}
                        >
                          {t('protoLib.cancel')}
                        </Button>
                        {!editingOfficial && (
                          <Button
                            size="sm"
                            variant="primary"
                            data-testid="proto-lib-form-submit"
                            onPress={handleSave}
                          >
                            {t('protoLib.save')}
                          </Button>
                        )}
                      </div>
                    </div>
                  </Modal.Body>
                </Modal.Dialog>
              </Modal.Container>
            </Modal.Backdrop>
          </Modal.Root>
        </>
      )}
    </section>
  )
}
