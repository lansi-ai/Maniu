/**
 * 素材库「行业与我的模板」：左纯预览画布 + 右综合控制与目录栏。
 *
 * 模板是生成原型的布局起点：这里只负责浏览、导入导出、删除自建模板与维护官方草稿，
 * 不编辑页面母版本身。左栏只放真实逐页画布与一枚轻量悬浮标识；模板名、亮暗、动作、
 * 手机尺寸与「行业 / 页面」双 Tab 全部收进右栏，窄窗口也始终是左大画布 + 右窄栏。
 *
 * 画布用一份多页文档 + `postMessage` 切页：点画布内导航或右侧页面列表都只改激活页，
 * 不重载 `srcDoc`，避免闪烁与滚动位置丢失。
 *
 * 二级分组（行业模板 / 单页模板）由资源库顶栏与一级分区并排持有，面板只按 `group` 渲染内容。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, JSX, PointerEvent as ReactPointerEvent } from 'react'
import { Button, Chip, Dropdown, Modal, Popover, useOverlayState } from '@heroui/react'
import { ChevronDown, Ellipsis, Filter, Maximize2, Pencil, Trash2, X } from 'lucide-react'

import type { MessageKey, Translate } from '../locale.ts'
import { resolveAppearance, usePreferences } from '../prefs.ts'
import type { CloudBinding } from '../cloud/resource-actions.tsx'
import {
  CLOUD_RESOURCES_CHANGED_EVENT,
  createCloudResource,
  validatePrototypeTemplateForCloud,
} from '../cloud/resources.ts'
import { PatternPreviewPane } from './pattern-preview-pane.tsx'
import { PhoneSizeControls } from './phone-size-controls.tsx'
import { DEFAULT_MOBILE_FRAME_SIZE, ScaledPatternFrame, type PatternFrameSize } from './scaled-pattern-frame.tsx'
import { PatternEditorModal, type PatternEditorMode } from './pattern-editor-modal.tsx'
import { TemplateEditorModal, type TemplateEditorMode } from './template-editor-modal.tsx'
import { PROTOTYPE_PAGE_PATTERNS, type PrototypePagePattern } from '../prototype/patterns.ts'
import { DEFAULT_CANVAS_MOBILE_SIZE, type TemplatePreviewState } from '../prototype/infinite-canvas.ts'
import { buildTemplateStudioDocument, loadTemplateStudioContext, openTemplateInStudio } from '../prototype/studio-entry.ts'
import { studioDockApi } from '../prototype-studio/dock-api.ts'
import { chatSessionStorageKey } from '../prototype-studio/studio-app.tsx'
import { TEMPLATE_SCOPE_ID } from '../prototype/remote.ts'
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

/** 右栏目录 Tab：行业模板列表或当前模板的页面列表。 */
type RailTab = 'industry' | 'pages'

/** 模板库二级分组：行业模板或单页模板。 */
export type TemplatePanelGroup = 'industry' | 'patterns'

/** 等待用户确认的 Studio 换模板请求；确认前不写任何存储。 */
interface PendingStudioSwitch {
  readonly template: PrototypeTemplate
  readonly activePageIndex: number
  readonly library: PrototypeLibrary
}

/** 模板库面板属性。 */
export interface PrototypeTemplatesPanelProps {
  readonly t: Translate
  /** 二级分组；由资源库顶栏的紧凑胶囊持有。 */
  readonly group: TemplatePanelGroup
  readonly onGroupChange: (group: TemplatePanelGroup) => void
  /** 资源库顶栏「新建模板」按钮打开的编辑器；缺省由面板自己管理。 */
  readonly createOpen?: boolean | undefined
  readonly onCreateOpenChange?: ((open: boolean) => void) | undefined
  /** 工作区作用域会话号；「在 Studio 中精调」只用它定位规格库，不借用需求编号。 */
  readonly scopeSessionId?: string | null | undefined
  /** Studio 窗口当前是否开着；开着时切模板要先确认，避免静默覆盖正在精调的会话。 */
  readonly studioOpen?: boolean | undefined
  /** 云端官方模板；同 id 覆盖内置模板。 */
  readonly cloudTemplates?: readonly PrototypeTemplate[] | undefined
  /** 云端同步状态、管理员动作与取词；缺省按没有云端维护能力处理。 */
  readonly cloud: CloudBinding
  /** 可选用母版池：内置 10 套 + 已安装的云端单页模板。 */
  readonly pagePatterns?: readonly PrototypePagePattern[] | undefined
  /** 资源库列表用母版：内置 + 全部云端单页模板，含未获取的条目。 */
  readonly railPatterns?: readonly PrototypePagePattern[] | undefined
  /** 顶栏右栏开关持有的收起态；收起时隐藏右栏与手柄，画布占满。 */
  readonly rightRailCollapsed?: boolean | undefined
  /** 当前模板是否有未发布本地修改；用于顶栏收起态提醒点。 */
  readonly onDirtyChange?: ((dirty: boolean) => void) | undefined
}

/** 右栏宽度：默认、下限与上限；宽度持久化到本地存储。 */
const RAIL_WIDTH_KEY = 'lcoder.ui.tplRightRailWidth'
const RAIL_WIDTH_DEFAULT = 272
const RAIL_WIDTH_MIN = 240
const RAIL_WIDTH_MAX = 480

/**
 * 读取上次的右栏宽度，越界或损坏时回到默认值。
 * @returns 240 到 480 之间的整数像素。
 */
function storedRailWidth(): number {
  try {
    const raw = localStorage.getItem(RAIL_WIDTH_KEY)
    const parsed = raw === null ? Number.NaN : Number(raw)
    if (!Number.isFinite(parsed)) return RAIL_WIDTH_DEFAULT
    return Math.min(RAIL_WIDTH_MAX, Math.max(RAIL_WIDTH_MIN, Math.round(parsed)))
  } catch {
    return RAIL_WIDTH_DEFAULT
  }
}

/** 行业分类筛选项；顺序与原型右栏胶囊一致。 */
const CATEGORY_FILTERS = ['all', 'retail', 'booking', 'crm', 'community', 'productivity', 'healthcare'] as const

/** 筛选弹层里的端选项；全部排在最前。 */
const PORTAL_FILTER_ITEMS: readonly { readonly id: PortalFilter; readonly labelKey: MessageKey }[] = [
  { id: 'all', labelKey: 'protoTpl.portalAll' },
  { id: 'dual', labelKey: templatePortalLabelKey('dual') },
  { id: 'mobile', labelKey: templatePortalLabelKey('mobile') },
  { id: 'desktop', labelKey: templatePortalLabelKey('desktop') },
]

/** 筛选弹层里的行业选项；全部、我的在前，其余按固定顺序。 */
const CATEGORY_FILTER_ITEMS: readonly { readonly id: CategoryFilter; readonly labelKey: MessageKey }[] = [
  { id: 'all', labelKey: 'protoTpl.allTemplates' },
  { id: 'mine', labelKey: 'protoTpl.myTemplates' },
  ...CATEGORY_FILTERS
    .filter(id => id !== 'all')
    .map(id => ({ id, labelKey: templateCategoryLabelKey(id) })),
]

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
 * 判断模板页属于手机端还是桌面端：母版前缀优先，自由排版页跟随模板端形态。
 * @param template - 所属模板。
 * @param page - 模板页。
 * @returns 设备形态。
 */
function pageDeviceOf(
  template: PrototypeTemplate,
  page: PrototypeTemplate['pages'][number],
): 'mobile' | 'desktop' {
  if (page.pattern.startsWith('desktop.')) return 'desktop'
  if (page.pattern.startsWith('mobile.')) return 'mobile'
  return template.portal === 'desktop' ? 'desktop' : 'mobile'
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
  const prefs = usePreferences()
  const appTheme = resolveAppearance(prefs.skin)
  const [category, setCategory] = useState<CategoryFilter>('all')
  const [portalFilter, setPortalFilter] = useState<PortalFilter>('all')
  const [query, setQuery] = useState('')
  const [railTab, setRailTab] = useState<RailTab>('industry')
  const [selectedId, setSelectedId] = useState<string>(templateState.templates[0]?.id ?? '')
  const [activePageIndex, setActivePageIndex] = useState(0)
  const [previewLibraryId, setPreviewLibraryId] = useState<string | null>(null)
  const [previewTheme, setPreviewTheme] = useState<'light' | 'dark' | null>(null)
  const effectivePreviewTheme = previewTheme ?? appTheme
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [phoneSize, setPhoneSize] = useState<PatternFrameSize>(DEFAULT_MOBILE_FRAME_SIZE)
  const [zoomOpen, setZoomOpen] = useState(false)
  // 放大预览自持一份页面 / 素材 / 亮暗：弹窗内怎么调都不回写主画布。
  const [zoomPageIndex, setZoomPageIndex] = useState(0)
  const [zoomLibraryId, setZoomLibraryId] = useState<string | null>(null)
  const [zoomTheme, setZoomTheme] = useState<'light' | 'dark'>(appTheme)
  const [editor, setEditor] = useState<{
    readonly mode: TemplateEditorMode
    readonly source?: PrototypeTemplate
  } | null>(null)
  const [patternEditor, setPatternEditor] = useState<{
    readonly mode: PatternEditorMode
    readonly source?: PrototypePagePattern
  } | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  /** 右栏宽度与拖拽态；收起态由顶栏开关掌管，这里只读。 */
  const [railWidth, setRailWidth] = useState(storedRailWidth)
  const [railResizing, setRailResizing] = useState(false)
  const railResizeStart = useRef<{ readonly x: number; readonly width: number } | null>(null)
  /** 右上角 ⋯ 低频管理菜单；点外部或 Esc 关闭。 */
  const [moreOpen, setMoreOpen] = useState(false)
  /** 发布自建模板到云端期间禁用入口，避免重复创建资源。 */
  const [publishBusy, setPublishBusy] = useState(false)
  /** Studio 开着时换模板的待确认目标；null 表示没有弹窗。 */
  const [switchStudioTarget, setSwitchStudioTarget] = useState<PendingStudioSwitch | null>(null)
  const switchStudioOverlay = useOverlayState({
    isOpen: switchStudioTarget !== null,
    onOpenChange: (open) => { if (!open) setSwitchStudioTarget(null) },
  })
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const zoomIframeRef = useRef<HTMLIFrameElement>(null)
  const moreRef = useRef<HTMLSpanElement>(null)
  const patterns = props.pagePatterns ?? PROTOTYPE_PAGE_PATTERNS

  const allTemplates = useMemo(() => {
    const merged = new Map(templateState.templates.map(template => [template.id, template] as const))
    for (const template of props.cloudTemplates ?? []) merged.set(template.id, template)
    return [...merged.values()]
  }, [props.cloudTemplates, templateState.templates])

  const visible = allTemplates.filter((template) => {
    if (category === 'mine' && (template.builtin || template.cloudId !== undefined)) return false
    if (category !== 'all' && category !== 'mine' && template.category !== category) return false
    if (portalFilter !== 'all' && template.portal !== portalFilter) return false
    return matchesQuery(template, query, t)
  })
  const selected = visible.find(template => template.id === selectedId) ?? visible[0]

  const selectTemplate = (template: PrototypeTemplate): void => {
    setSelectedId(template.id)
    setPreviewLibraryId(null)
    setConfirmDeleteId(null)
    setZoomOpen(false)
    setMoreOpen(false)
  }

  const activeLibrary = resolvePrototypeLibrary(previewLibraryId ?? selected?.libraryId, libraryState)
  const pageCount = selected?.pages.length ?? 0
  const pageIndex = pageCount === 0 ? 0 : Math.min(activePageIndex, pageCount - 1)
  const activePage = selected?.pages[pageIndex]
  const activeDevice: 'mobile' | 'desktop' = selected === undefined || activePage === undefined
    ? 'mobile'
    : pageDeviceOf(selected, activePage)
  const activePageName = selected === undefined || activePage === undefined
    ? t('protoTpl.empty')
    : templatePageName(activePage, selected, t)

  // 云端版本只在副标题里表达：常态不再占一条状态条，只有待处理变更才浮出变更卡。
  const selectedCloudId = selected?.cloudId
  const selectedSyncStatus = selectedCloudId === undefined ? null : props.cloud.statusOf(selectedCloudId)
  const selectedCloudRevision = selectedCloudId === undefined ? 0 : props.cloud.revisionOf(selectedCloudId)
  const selectedInstalledRevision = selectedCloudId === undefined
    ? null
    : props.cloud.installedRevisionOf(selectedCloudId)
  const selectedDirty = selectedCloudId !== undefined && props.cloud.isDirty(selectedCloudId)
  /** dirty 时一定有云端 id；单独收一个窄类型给变更卡用。 */
  const dirtyCloudId = selectedDirty ? selectedCloudId : undefined
  const selectedOutdated = selectedCloudId !== undefined
    && (selectedSyncStatus === 'upgradable'
      || (selectedInstalledRevision !== null && selectedCloudRevision > selectedInstalledRevision))
  const selectedMissing = selectedSyncStatus === 'not_installed'
  const canPublishSelected = selected !== undefined && props.cloud.maintenance
    && !selected.builtin && selected.cloudId === undefined
  const canDiscardSelected = selectedDirty && props.cloud.maintenance
  const canArchiveSelected = selectedCloudId !== undefined && props.cloud.maintenance
  const canDeleteSelected = selected !== undefined && !selected.builtin
  const hasMoreActions = canDiscardSelected || canArchiveSelected || canDeleteSelected

  // 顶栏收起态的提醒点要知道当前模板是否有未发布修改。
  const reportDirty = props.onDirtyChange
  useEffect(() => {
    reportDirty?.(selectedDirty)
  }, [reportDirty, selectedDirty])

  // 宽度始终落到本地存储；拖拽中只改像素，松手即持久化。
  useEffect(() => {
    try {
      localStorage.setItem(RAIL_WIDTH_KEY, String(railWidth))
    } catch {
      // 存储不可用时只保留本次会话的宽度。
    }
  }, [railWidth])

  // 拖拽调宽：只改宽度，松手移除监听；拖拽中画布 iframe 由 CSS 停掉指针命中。
  useEffect(() => {
    if (!railResizing) return
    const onMove = (event: PointerEvent): void => {
      const start = railResizeStart.current
      if (start === null) return
      const next = Math.min(
        RAIL_WIDTH_MAX,
        Math.max(RAIL_WIDTH_MIN, Math.round(start.width - (event.clientX - start.x))),
      )
      setRailWidth(next)
    }
    const onUp = (): void => { setRailResizing(false) }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
    }
  }, [railResizing])

  const beginRailResize = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (props.rightRailCollapsed === true) return
    event.preventDefault()
    railResizeStart.current = { x: event.clientX, width: railWidth }
    setRailResizing(true)
  }

  const resetRailWidth = (): void => {
    setRailWidth(RAIL_WIDTH_DEFAULT)
  }

  const railStyle: CSSProperties = { '--proto-tpl-rail-w': `${String(railWidth)}px` } as CSSProperties
  const deviceLabel = t(activeDevice === 'mobile' ? 'protoTpl.pageDeviceMobile' : 'protoTpl.pageDeviceDesktop')
  const installedVersion = selectedInstalledRevision ?? selectedCloudRevision
  const inspectorSubtitle = (() => {
    if (selected === undefined) return { text: '', title: undefined }
    if (selected.cloudId !== undefined) {
      if (selectedMissing) {
        return {
          text: t('protoTpl.subtitleNotInstalled', {
            device: deviceLabel,
            count: pageCount,
            version: selectedCloudRevision,
          }),
          title: t('protoTpl.subtitleNotInstalledTitle', { version: selectedCloudRevision }),
        }
      }
      if (selectedDirty) {
        return {
          text: t('protoTpl.subtitleVersionDirty', {
            device: deviceLabel,
            count: pageCount,
            version: installedVersion,
          }),
          title: t('protoTpl.subtitleDirtyTitle', { version: installedVersion }),
        }
      }
      if (selectedOutdated) {
        return {
          text: t('protoTpl.subtitleVersionOutdated', {
            device: deviceLabel,
            count: pageCount,
            installed: selectedInstalledRevision ?? 0,
            revision: selectedCloudRevision,
          }),
          title: t('protoTpl.subtitleOutdatedTitle', {
            installed: selectedInstalledRevision ?? 0,
            revision: selectedCloudRevision,
          }),
        }
      }
      return {
        text: t('protoTpl.subtitleVersion', {
          device: deviceLabel,
          count: pageCount,
          version: installedVersion,
        }),
        title: t('protoTpl.subtitleSyncedTitle', { version: installedVersion }),
      }
    }
    if (!selected.builtin) {
      return {
        text: t('protoTpl.subtitleLocal', { device: deviceLabel, count: pageCount }),
        title: t('protoTpl.subtitleLocalTitle'),
      }
    }
    return {
      text: t('protoTpl.inspectorSubtitle', { device: deviceLabel, count: pageCount }),
      title: undefined,
    }
  })()

  /**
   * 多页画布文档：只在模板、素材、主题或母版池变化时重建。
   * 切页不重建，靠 `postMessage` 改激活页，画布零闪烁。
   */
  const canvas = useMemo(() => {
    if (selected === undefined || selected.pages.length === 0) return null
    return buildTemplateStudioDocument({
      template: selected,
      activePageIndex: 0,
      library: activeLibrary,
      theme: effectivePreviewTheme,
      stageTheme: appTheme,
      t,
      patterns,
      framed: false,
      layout: 'canvas',
      mobileSize: DEFAULT_CANVAS_MOBILE_SIZE,
    })
  }, [activeLibrary, appTheme, effectivePreviewTheme, patterns, selected, t])
  const pages = canvas?.pages ?? []
  const zoomOverlay = useOverlayState({ isOpen: zoomOpen, onOpenChange: setZoomOpen })

  /** 放大预览用独立文档：单页布局、无内层设备壳，弹窗内切页即重算。 */
  const zoomPageCount = selected?.pages.length ?? 0
  const zoomPageSafeIndex = zoomPageCount === 0 ? 0 : Math.min(zoomPageIndex, zoomPageCount - 1)
  const zoomPage = selected?.pages[zoomPageSafeIndex]
  const zoomLibrary = resolvePrototypeLibrary(zoomLibraryId ?? selected?.libraryId, libraryState)
  const zoomDevice: 'mobile' | 'desktop' = selected === undefined || zoomPage === undefined
    ? 'mobile'
    : pageDeviceOf(selected, zoomPage)
  const zoomPageCustomHtml = zoomPage?.customHtml?.trim() ?? ''
  const zoomPageEmpty = zoomPage !== undefined && zoomPage.pattern === 'custom' && zoomPageCustomHtml === ''
  const zoomPageName = selected === undefined || zoomPage === undefined
    ? t('protoTpl.empty')
    : templatePageName(zoomPage, selected, t)
  const zoomCanvas = useMemo(() => {
    if (!zoomOpen || selected === undefined || selected.pages.length === 0) return null
    return buildTemplateStudioDocument({
      template: selected,
      activePageIndex: zoomPageSafeIndex,
      library: zoomLibrary,
      theme: zoomTheme,
      stageTheme: appTheme,
      t,
      patterns,
      layout: 'single',
      framed: false,
    })
  }, [appTheme, patterns, selected, t, zoomLibrary, zoomOpen, zoomPageSafeIndex, zoomTheme])

  /** 打开放大预览：用主面板当前快照初始化，之后两边互不牵连。 */
  const openZoomModal = (): void => {
    setZoomPageIndex(pageIndex)
    setZoomLibraryId(previewLibraryId ?? selected?.libraryId ?? null)
    setZoomTheme(effectivePreviewTheme)
    setZoomOpen(true)
  }

  useEffect(() => {
    setActivePageIndex(0)
  }, [selected?.id])

  /** 把当前页推给画布：`srcDoc` 不变，只切激活页。 */
  const postActivePage = useCallback((pageId: string): void => {
    iframeRef.current?.contentWindow?.postMessage({ type: 'lcoder-switch-page', pageId }, '*')
  }, [])

  /** 手机画板尺寸热更新：只发消息，不重建 `srcDoc`。 */
  const postMobileSize = useCallback((size: PatternFrameSize): void => {
    iframeRef.current?.contentWindow?.postMessage(
      { type: 'lcoder-set-mobile-size', width: size.width, height: size.height },
      '*',
    )
  }, [])

  /** 在画布里演练一个状态卡动作；页面目标仍走切页消息。 */
  const postPreviewState = useCallback((state: TemplatePreviewState): void => {
    iframeRef.current?.contentWindow?.postMessage({ type: 'lcoder-preview-state', state }, '*')
  }, [])

  /** 主题按钮：未覆写时从程序主题起步，点一次后固定为相反值。 */
  const togglePreviewTheme = (): void => {
    setPreviewTheme(current => ((current ?? appTheme) === 'light' ? 'dark' : 'light'))
  }

  // 程序主题变化只热更新画布外壳：body 属性就地切换，不重建 srcDoc。
  useEffect(() => {
    iframeRef.current?.contentWindow?.postMessage({ type: 'lcoder-set-stage-theme', theme: appTheme }, '*')
  }, [appTheme])

  useEffect(() => {
    postMobileSize(phoneSize)
  }, [canvas?.html, phoneSize, postMobileSize])

  useEffect(() => {
    const page = pages[pageIndex]
    if (page !== undefined) postActivePage(page.pageId)
  }, [pages, pageIndex, postActivePage])

  // ⋯ 菜单是轻量绝对定位层：点外部与 Esc 都收起，避免遮挡右栏目录。
  useEffect(() => {
    if (!moreOpen) return
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target
      if (target instanceof Node && moreRef.current?.contains(target) === true) return
      setMoreOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setMoreOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [moreOpen])

  // 画布内导航切页后回传 pageId：按 `event.source` 分流，主画布与放大预览各写各的状态。
  useEffect(() => {
    const onMessage = (event: MessageEvent): void => {
      const data: unknown = event.data
      if (typeof data !== 'object' || data === null) return
      if (Reflect.get(data, 'type') !== 'lcoder-template-page-changed') return
      const zoomWindow = zoomIframeRef.current?.contentWindow
      const mainWindow = iframeRef.current?.contentWindow
      const fromZoom = event.source !== null && zoomWindow !== undefined && event.source === zoomWindow
      // `event.source` 缺失时按主画布处理，兼容非浏览器环境下的同窗消息。
      const fromMain = event.source === null
        || (mainWindow !== undefined && event.source === mainWindow)
      if (!fromZoom && !fromMain) return
      const pageId: unknown = Reflect.get(data, 'pageId')
      if (typeof pageId !== 'string') return
      const index = pages.findIndex(page => page.pageId === pageId)
      if (index < 0) return
      if (fromZoom) setZoomPageIndex(index)
      else setActivePageIndex(index)
    }
    window.addEventListener('message', onMessage)
    return () => { window.removeEventListener('message', onMessage) }
  }, [pages])

  const handleDelete = (id: string): void => {
    deleteUserTemplate(id)
    setConfirmDeleteId(null)
    if (selectedId === id) setSelectedId('')
  }

  const openPatternEditor = (mode: PatternEditorMode, source?: PrototypePagePattern): void => {
    setNotice(null)
    setPatternEditor(source === undefined ? { mode } : { mode, source })
  }

  const createEditorOpen = props.createOpen === true
  const activeEditor = createEditorOpen ? { mode: 'create' as const } : editor

  /** 放弃云端官方模板的本机覆盖：清掉覆盖后画布回到云端已安装正文。 */
  const discardOverride = (): void => {
    if (selected?.cloudId === undefined) return
    props.cloud.clearOverride(selected.cloudId)
    setNotice(t('cloudResources.discardOverrideDone'))
  }

  /** 把自建模板发布为云端官方模板：先质检，通过后按 published 新建资源。 */
  const publishOfficialTemplate = async (): Promise<void> => {
    if (selected === undefined || publishBusy) return
    const invalid = validatePrototypeTemplateForCloud(selected)
    if (invalid !== undefined) {
      setNotice(t(invalid.key, invalid.params))
      return
    }
    setPublishBusy(true)
    setNotice(null)
    try {
      const displayName = templateName(selected, t)
      const slug = displayName.toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '')
        || `template-${Date.now().toString(36)}`
      const result = await createCloudResource({
        slug,
        kind: 'prototype-template',
        status: 'published',
        name: displayName,
        category: selected.category,
        summary: selected.summary,
        portal: selected.portal,
        manifest: {
          libraryId: selected.libraryId,
          pages: selected.pages.map(page => ({
            name: templatePageName(page, selected, t),
            pattern: page.pattern,
            portal: page.portal,
            ...(page.layoutNote === undefined ? {} : { layoutNote: page.layoutNote }),
            ...(page.customHtml === undefined ? {} : { customHtml: page.customHtml }),
          })),
          designGuide: selected.designGuide,
        },
        payload: {},
      })
      if (!result.ok) {
        setNotice(t('cloudResources.publishFailed', {
          detail: `${result.error.code}: ${result.error.message}`,
        }))
        return
      }
      window.dispatchEvent(new Event(CLOUD_RESOURCES_CHANGED_EVENT))
      setNotice(t('cloudEditor.savedCloud', { name: displayName }))
    } finally {
      setPublishBusy(false)
    }
  }

  const openStudioForActivePage = async (): Promise<void> => {
    setNotice(null)
    if (selected === undefined || activePage === undefined) {
      setNotice(t('protoTpl.studioNeedsPage'))
      return
    }
    const currentContext = loadTemplateStudioContext(props.scopeSessionId)
    if (props.studioOpen === true && currentContext !== null) {
      // 同一模板：只把原窗口唤到眼前，不重种、不覆盖正在精调的会话。
      if (currentContext.templateId === selected.id) {
        void studioDockApi()?.controlPrototypeStudioDock?.('restore')
        return
      }
      // 不同模板：先确认，替换时才清掉旧模板会话并把新模板种进 Studio。
      setSwitchStudioTarget({ template: selected, activePageIndex: pageIndex, library: activeLibrary })
      return
    }
    const result = await openTemplateInStudio({
      scopeSessionId: props.scopeSessionId,
      template: selected,
      activePageIndex: pageIndex,
      library: activeLibrary,
      theme: effectivePreviewTheme,
      stageTheme: appTheme,
      t,
      patterns,
    })
    if (!result.ok) setNotice(result.reason)
  }

  /** 用户确认替换：先清掉旧模板的协作会话键，再种新模板并打开 Studio。 */
  const confirmSwitchStudio = async (): Promise<void> => {
    const target = switchStudioTarget
    if (target === null) return
    const scope = props.scopeSessionId?.trim() ?? ''
    if (scope !== '') {
      try {
        localStorage.removeItem(chatSessionStorageKey(TEMPLATE_SCOPE_ID, scope))
      } catch {
        // 存储不可用时只影响旧会话复用；新模板仍按作用域重新播种。
      }
    }
    setSwitchStudioTarget(null)
    const result = await openTemplateInStudio({
      scopeSessionId: props.scopeSessionId,
      template: target.template,
      activePageIndex: target.activePageIndex,
      library: target.library,
      theme: effectivePreviewTheme,
      stageTheme: appTheme,
      t,
      patterns,
    })
    if (!result.ok) setNotice(result.reason)
  }

  const renderCard = (template: PrototypeTemplate): JSX.Element => {
    const isSelected = selected?.id === template.id
    const isConfirming = confirmDeleteId === template.id
    const official = template.builtin || template.cloudId !== undefined
    const summary = templateSummary(template, t)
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
          <span className="proto-tpl-card-row">
            <span className="proto-tpl-card-title">{templateName(template, t)}</span>
            <span className={official ? 'proto-tpl-badge official' : 'proto-tpl-badge mine'}>
              {official ? categoryLabel(template.category, t) : t('protoTpl.badgeMine')}
            </span>
            <span className="proto-tpl-card-count">
              {t('protoTpl.pageGroupCount', { count: template.pages.length })}
            </span>
          </span>
          {isSelected && (
            <span className="proto-tpl-card-expand">
              {summary === '' ? null : <span className="proto-tpl-card-summary">{summary}</span>}
              <span className="proto-tpl-card-portal">{portalLabel(template.portal, t)}</span>
            </span>
          )}
        </button>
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
          !template.builtin && (
            <Button
              size="sm"
              variant="ghost"
              className="proto-tpl-card-delete"
              data-testid={`proto-tpl-delete-${template.id}`}
              aria-label={t('protoTpl.delete')}
              onPress={() => { setConfirmDeleteId(template.id) }}
            >
              <Trash2 size={13} aria-hidden="true" />
            </Button>
          )
        )}
      </article>
    )
  }

  /** 页面列表按手机端 / PC 管理端分组；索引沿用模板页顺序。 */
  const pageGroups = selected === undefined
    ? []
    : [
      {
        id: 'mobile' as const,
        title: t('protoTpl.pageGroupMobile'),
        rows: selected.pages.map((page, index) => ({ page, index }))
          .filter(row => pageDeviceOf(selected, row.page) === 'mobile'),
      },
      {
        id: 'desktop' as const,
        title: t('protoTpl.pageGroupDesktop'),
        rows: selected.pages.map((page, index) => ({ page, index }))
          .filter(row => pageDeviceOf(selected, row.page) === 'desktop'),
      },
    ].filter(group => group.rows.length > 0)

  const canvasResolution = activeDevice === 'desktop'
    ? t('protoTpl.canvasDesktopResolution')
    : t('protoTpl.phoneSizeReadout', { width: phoneSize.width, height: phoneSize.height })
  const currentPageId = pages[pageIndex]?.pageId ?? ''
  const currentLinks = currentPageId === ''
    ? []
    : (canvas?.links ?? []).filter(link => link.from === currentPageId)

  const activeFilters: readonly { readonly kind: 'portal' | 'category'; readonly label: string }[] = [
    ...(portalFilter === 'all' ? [] : [{ kind: 'portal' as const, label: portalLabel(portalFilter, t) }]),
    ...(category === 'all'
      ? []
      : [{
        kind: 'category' as const,
        label: category === 'mine' ? t('protoTpl.myTemplates') : categoryLabel(category, t),
      }]),
  ]

  const clearFilter = (kind: 'portal' | 'category'): void => {
    if (kind === 'portal') setPortalFilter('all')
    else setCategory('all')
  }

  return (
    <section className="proto-tpl-panel" data-testid="proto-tpl-panel">
      {notice !== null && (
        <p className="detail-note proto-tpl-notice" role="status" data-testid="proto-tpl-notice">{notice}</p>
      )}

      {props.group === 'patterns' ? (
        <PatternPreviewPane
          t={t}
          libraries={libraryState.libraries}
          patterns={props.railPatterns ?? patterns}
          initialLibraryId={selected?.libraryId}
          cloud={props.cloud}
          {...(props.cloud.maintenance
            ? {
              onCreatePattern: () => { openPatternEditor('create') },
              onEditPattern: (pattern: PrototypePagePattern) => { openPatternEditor('edit', pattern) },
            }
            : {})}
        />
      ) : (
        <div
          className={props.rightRailCollapsed === true
            ? 'proto-tpl-workspace rail-collapsed'
            : 'proto-tpl-workspace'}
          data-resizing={railResizing ? 'true' : 'false'}
          style={railStyle}
        >
          <section className="proto-tpl-stage" data-testid="proto-tpl-stage">
            <button
              type="button"
              className="proto-canvas-float-bar"
              data-testid="proto-tpl-canvas-bar"
              title={t('protoTpl.canvasBarHint')}
              onClick={() => { setRailTab('pages') }}
            >
              <strong>{activePageName}</strong>
              <span>{t('protoTpl.canvasPagePosition', { index: pageIndex + 1, count: pageCount })}</span>
              <span className="proto-canvas-float-sep" aria-hidden="true">·</span>
              <span>{canvasResolution}</span>
            </button>
            {canvas === null ? (
              <p className="empty">{t('protoTpl.empty')}</p>
            ) : (
              <iframe
                ref={iframeRef}
                title={activePageName}
                className="proto-tpl-canvas-iframe"
                data-testid="proto-tpl-preview-iframe"
                data-theme={effectivePreviewTheme}
                sandbox="allow-scripts"
                srcDoc={canvas.html}
                onLoad={() => {
                  const page = pages[pageIndex]
                  if (page !== undefined) postActivePage(page.pageId)
                  postMobileSize(phoneSize)
                }}
              />
            )}
          </section>

          <aside className="proto-tpl-console" data-testid="proto-tpl-detail" aria-label={t('protoTpl.consoleLabel')}>
            <div
              className={railResizing ? 'proto-tpl-rail-resizer is-dragging' : 'proto-tpl-rail-resizer'}
              data-testid="proto-tpl-rail-resizer"
              role="separator"
              aria-orientation="vertical"
              aria-label={t('protoTpl.railResizerAria')}
              data-tip={t('protoTpl.railResizerAria')}
              onPointerDown={beginRailResize}
              onDoubleClick={resetRailWidth}
            />
            {selected === undefined ? null : (
              <>
                <div className="proto-tpl-control">
                  <header className="proto-tpl-inspector-head">
                    <div className="proto-tpl-inspector-title">
                      <h3 data-testid="proto-tpl-detail-name" title={templateName(selected, t)}>
                        {templateName(selected, t)}
                      </h3>
                      <span
                        className="proto-tpl-inspector-sub"
                        data-testid="proto-tpl-active-device"
                        title={inspectorSubtitle.title}
                      >
                        {inspectorSubtitle.text}
                      </span>
                    </div>
                    <div className="proto-tpl-preview-actions">
                      {activeDevice === 'mobile' && (
                        <PhoneSizeControls
                          t={t}
                          size={phoneSize}
                          onSizeChange={setPhoneSize}
                          testIdPrefix="proto-tpl-phone"
                        />
                      )}
                      <button
                        type="button"
                        className="proto-tpl-icon-btn"
                        data-testid="proto-tpl-preview-theme"
                        aria-label={t('protoTpl.zoomTheme')}
                        data-tip={t('protoTpl.zoomTheme')}
                        onClick={() => { togglePreviewTheme() }}
                      >
                        <span aria-hidden="true">{effectivePreviewTheme === 'light' ? '☾' : '☀'}</span>
                      </button>
                      {hasMoreActions && (
                        <span className="proto-tpl-more" ref={moreRef}>
                          <button
                            type="button"
                            className={moreOpen ? 'proto-tpl-icon-btn menu-open' : 'proto-tpl-icon-btn'}
                            data-testid="proto-tpl-more-btn"
                            aria-label={t('protoTpl.moreBtnAria')}
                            aria-expanded={moreOpen}
                            aria-haspopup="menu"
                            data-tip={t('protoTpl.moreBtnAria')}
                            onClick={() => { setMoreOpen(open => !open) }}
                          >
                            <Ellipsis size={15} aria-hidden="true" />
                          </button>
                          {moreOpen && (
                            <div
                              className="proto-tpl-more-menu"
                              data-testid="proto-tpl-more-menu"
                              role="menu"
                              aria-label={t('protoTpl.moreMenuAria')}
                            >
                              {canDiscardSelected && (
                                <button
                                  type="button"
                                  role="menuitem"
                                  className="proto-tpl-more-item"
                                  data-testid="proto-tpl-more-discard"
                                  onClick={() => {
                                    setMoreOpen(false)
                                    discardOverride()
                                  }}
                                >
                                  {t('cloudResources.discardOverride')}
                                </button>
                              )}
                              {canArchiveSelected && (
                                <button
                                  type="button"
                                  role="menuitem"
                                  className="proto-tpl-more-item danger"
                                  data-testid="proto-tpl-detail-archive"
                                  onClick={() => {
                                    setMoreOpen(false)
                                    props.cloud.archive(selected.cloudId ?? '')
                                  }}
                                >
                                  {t('protoTpl.archiveOfficial')}
                                </button>
                              )}
                              {canDeleteSelected && (
                                <button
                                  type="button"
                                  role="menuitem"
                                  className="proto-tpl-more-item danger"
                                  data-testid="proto-tpl-more-delete"
                                  onClick={() => {
                                    setMoreOpen(false)
                                    setConfirmDeleteId(selected.id)
                                  }}
                                >
                                  {t('protoTpl.deleteTemplate')}
                                </button>
                              )}
                            </div>
                          )}
                        </span>
                      )}
                    </div>
                  </header>

                  <div className="proto-tpl-detail-actions" data-testid="proto-tpl-detail-actions">
                    <Button
                      size="sm"
                      variant="primary"
                      className="proto-tpl-open-studio"
                      data-testid="proto-tpl-open-studio"
                      isDisabled={activePage === undefined}
                      onPress={() => { void openStudioForActivePage() }}
                    >
                      <Pencil size={12} aria-hidden="true" />
                      {t('protoTpl.editInStudio')}
                    </Button>
                    <Button
                      isIconOnly
                      size="sm"
                      variant="secondary"
                      className="proto-tpl-zoom-btn"
                      data-testid="proto-tpl-zoom-open"
                      aria-label={t('protoTpl.zoomPreview')}
                      data-tip={t('protoTpl.zoomPreview')}
                      isDisabled={activePage === undefined}
                      onPress={() => { openZoomModal() }}
                    >
                      <Maximize2 size={14} aria-hidden="true" />
                    </Button>
                  </div>

                  {dirtyCloudId !== undefined && (
                    <div
                      className="proto-tpl-change-card dirty"
                      data-testid="proto-tpl-change-card"
                      data-kind="dirty"
                    >
                      <p>{t('protoTpl.changeDirtyText')}</p>
                      <div className="proto-tpl-change-actions">
                        {props.cloud.maintenance && (
                          <Button
                            size="sm"
                            variant="primary"
                            data-testid="proto-tpl-detail-upload"
                            onPress={() => { props.cloud.upload(dirtyCloudId) }}
                          >
                            {t('protoTpl.changeCardUpload')}
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="ghost"
                          data-testid="proto-tpl-detail-discard-override"
                          onPress={discardOverride}
                        >
                          {t('protoTpl.changeCardDiscard')}
                        </Button>
                      </div>
                    </div>
                  )}

                  {!selectedDirty && selectedCloudId !== undefined && (selectedOutdated || selectedMissing) && (
                    <div
                      className="proto-tpl-change-card upgrade"
                      data-testid="proto-tpl-change-card"
                      data-kind="upgrade"
                    >
                      <p>
                        {selectedMissing
                          ? t('protoTpl.changeNotInstalledText', { version: selectedCloudRevision })
                          : t('protoTpl.changeOutdatedText', { version: selectedCloudRevision })}
                      </p>
                      <div className="proto-tpl-change-actions">
                        <Button
                          size="sm"
                          variant="primary"
                          data-testid="proto-tpl-detail-upgrade"
                          onPress={() => { props.cloud.upgrade(selectedCloudId) }}
                        >
                          {selectedMissing
                            ? t('cloudResources.fetchLocal')
                            : t('cloudResources.upgradeTo', { version: selectedCloudRevision })}
                        </Button>
                      </div>
                    </div>
                  )}

                  {canPublishSelected && (
                    <div
                      className="proto-tpl-change-card publish"
                      data-testid="proto-tpl-change-card"
                      data-kind="publish"
                    >
                      <div className="proto-tpl-change-actions">
                        <Button
                          size="sm"
                          variant="secondary"
                          data-testid="proto-tpl-publish-official"
                          isDisabled={publishBusy || selected.pages.length === 0}
                          onPress={() => { void publishOfficialTemplate() }}
                        >
                          {t('protoTpl.publishOfficial')}
                        </Button>
                      </div>
                    </div>
                  )}

                  {activeDevice === 'desktop' && (
                    <p className="proto-tpl-desktop-note" data-testid="proto-tpl-desktop-note">
                      {t('protoTpl.desktopCanvasNote')}
                    </p>
                  )}
                </div>
              </>
            )}

            <div className="proto-tpl-rail-tabs" role="tablist" aria-label={t('protoTpl.railTabsLabel')}>
              <button
                type="button"
                role="tab"
                className={railTab === 'industry' ? 'proto-tpl-rail-tab active' : 'proto-tpl-rail-tab'}
                data-testid="proto-tpl-rail-tab-industry"
                aria-selected={railTab === 'industry'}
                onClick={() => { setRailTab('industry') }}
              >
                {t('protoTpl.railTabIndustry', { count: visible.length })}
              </button>
              <button
                type="button"
                role="tab"
                className={railTab === 'pages' ? 'proto-tpl-rail-tab active' : 'proto-tpl-rail-tab'}
                data-testid="proto-tpl-rail-tab-pages"
                aria-selected={railTab === 'pages'}
                onClick={() => { setRailTab('pages') }}
              >
                {t('protoTpl.railTabPages', { count: selected?.pages.length ?? 0 })}
              </button>
            </div>

            {railTab === 'industry' ? (
              <div className="proto-tpl-rail-scroll" data-testid="proto-tpl-industry-list">
                <div className="proto-tpl-search-row">
                  <input
                    className="proto-lib-input proto-tpl-search"
                    data-testid="proto-tpl-search"
                    value={query}
                    aria-label={t('protoTpl.searchPlaceholder')}
                    placeholder={t('protoTpl.searchPlaceholder')}
                    onChange={(event) => { setQuery(event.target.value) }}
                  />
                  <span className="proto-tpl-icon-wrap" title={t('protoTpl.filterTriggerAria')}>
                    <Popover>
                      <Button
                        isIconOnly
                        variant="ghost"
                        className="proto-tpl-icon-btn proto-tpl-filter-btn"
                        data-testid="proto-tpl-filter-trigger"
                        data-filtered={activeFilters.length > 0 ? 'true' : 'false'}
                        aria-label={t('protoTpl.filterTriggerAria')}
                      >
                        <Filter size={14} aria-hidden="true" />
                      </Button>
                      <Popover.Content placement="bottom right" offset={6} containerPadding={12}>
                        <Popover.Dialog className="proto-tpl-filter-pop" aria-label={t('protoTpl.filterTitle')}>
                          <section className="proto-tpl-filter-section">
                            <Popover.Heading className="proto-tpl-filter-title">
                              {t('protoTpl.filterPortal')}
                            </Popover.Heading>
                            <div className="proto-tpl-filter-row" role="group" aria-label={t('protoTpl.filterPortal')}>
                              {PORTAL_FILTER_ITEMS.map(item => (
                                <button
                                  key={item.id}
                                  type="button"
                                  className={portalFilter === item.id ? 'proto-tpl-pill active' : 'proto-tpl-pill'}
                                  data-testid={`proto-tpl-portal-${item.id}`}
                                  aria-pressed={portalFilter === item.id}
                                  onClick={() => { setPortalFilter(item.id) }}
                                >
                                  {t(item.labelKey)}
                                </button>
                              ))}
                            </div>
                          </section>
                          <section className="proto-tpl-filter-section">
                            <Popover.Heading className="proto-tpl-filter-title">
                              {t('protoTpl.filterIndustry')}
                            </Popover.Heading>
                            <div className="proto-tpl-filter-row" role="group" aria-label={t('protoTpl.filterIndustry')}>
                              {CATEGORY_FILTER_ITEMS.map(item => (
                                <button
                                  key={item.id}
                                  type="button"
                                  className={category === item.id ? 'proto-tpl-pill active' : 'proto-tpl-pill'}
                                  data-testid={`proto-tpl-cat-${item.id}`}
                                  aria-pressed={category === item.id}
                                  onClick={() => { setCategory(item.id) }}
                                >
                                  {t(item.labelKey)}
                                </button>
                              ))}
                            </div>
                          </section>
                        </Popover.Dialog>
                      </Popover.Content>
                    </Popover>
                  </span>
                </div>
                {activeFilters.length > 0 && (
                  <div className="proto-tpl-filter-chips" data-testid="proto-tpl-filter-chips">
                    {activeFilters.map(item => (
                      <button
                        key={item.kind}
                        type="button"
                        className="proto-tpl-pill active proto-tpl-filter-chip"
                        data-testid={`proto-tpl-filter-chip-${item.kind}`}
                        aria-label={t('protoTpl.filterClear', { name: item.label })}
                        onClick={() => { clearFilter(item.kind) }}
                      >
                        {item.label}
                        <X size={10} aria-hidden="true" />
                      </button>
                    ))}
                  </div>
                )}
                {visible.length === 0
                  ? <p className="empty" data-testid="proto-tpl-empty">{t('protoTpl.empty')}</p>
                  : <div className="proto-tpl-grid">{visible.map(renderCard)}</div>}
              </div>
            ) : selected === undefined ? (
              <p className="empty">{t('protoTpl.empty')}</p>
            ) : (
              <div className="proto-tpl-rail-scroll" data-testid="proto-tpl-page-list">
                <div className="proto-tpl-rail-group">
                  <h4>{t('protoTpl.detailPages', { count: selected.pages.length })}</h4>
                  {pageGroups.map(group => (
                    <div key={group.id} className="proto-tpl-page-group">
                      <div className="proto-tpl-rail-group-title">
                        <span>{group.title}</span>
                        <span>{t('protoTpl.pageGroupCount', { count: group.rows.length })}</span>
                      </div>
                      {group.rows.map(row => (
                        <button
                          key={`${row.page.pattern}-${String(row.index)}`}
                          type="button"
                          className={row.index === pageIndex ? 'proto-tpl-page-row active' : 'proto-tpl-page-row'}
                          data-testid={`proto-tpl-page-${row.index}`}
                          data-selected={row.index === pageIndex ? 'true' : 'false'}
                          aria-pressed={row.index === pageIndex}
                          onClick={() => { setActivePageIndex(row.index) }}
                        >
                          <span className="proto-tpl-page-name">
                            {templatePageName(row.page, selected, t)}
                          </span>
                          <span className="proto-tpl-page-code">
                            {row.page.pattern === 'custom' ? t('protoTpl.customPattern') : row.page.pattern}
                          </span>
                        </button>
                      ))}
                    </div>
                  ))}
                </div>
                <div className="proto-tpl-rail-group" data-testid="proto-tpl-page-links">
                  <div className="proto-tpl-rail-group-title">
                    <span>{t('protoTpl.canvas.pageLinks')}</span>
                    <span>{t('protoTpl.canvas.pageLinksCount', { count: currentLinks.length })}</span>
                  </div>
                  {currentLinks.length === 0 ? (
                    <p className="proto-tpl-page-links-empty">{t('protoTpl.canvas.pageLinksEmpty')}</p>
                  ) : (
                    <div className="proto-tpl-link-chips">
                      {currentLinks.map((link) => {
                        const targetIndex = link.targetPageId === null
                          ? -1
                          : pages.findIndex(page => page.pageId === link.targetPageId)
                        const targetName = targetIndex >= 0
                          ? pages[targetIndex]?.pageName ?? ''
                          : t('protoTpl.canvas.linkState')
                        return (
                          <button
                            key={link.id}
                            type="button"
                            className="proto-tpl-link-chip"
                            data-kind={link.kind}
                            data-testid={`proto-tpl-page-link-${link.id}`}
                            onClick={() => {
                              if (targetIndex >= 0) setActivePageIndex(targetIndex)
                              else if (link.targetState !== null) postPreviewState(link.targetState)
                            }}
                          >
                            <span className="proto-tpl-link-dot" aria-hidden="true" />
                            <span className="proto-tpl-link-label">{link.label}</span>
                            <span className="proto-tpl-link-target">{targetName}</span>
                          </button>
                        )
                      })}
                    </div>
                  )}
                </div>
                <div className="proto-tpl-rail-group">
                  <h4>{t('protoTpl.detailGuide')}</h4>
                  <ul className="proto-tpl-guide" data-testid="proto-tpl-detail-guide">
                    {templateDesignGuide(selected, t).split(/\r?\n/u).filter(Boolean).map((line, index) => (
                      <li key={index}>{line}</li>
                    ))}
                  </ul>
                </div>
              </div>
            )}
          </aside>
        </div>
      )}
      {selected !== undefined && (
        <Modal.Root state={zoomOverlay}>
          <Modal.Backdrop isDismissable variant="transparent" className="glass-modal-backdrop">
            <Modal.Container placement="center" size="lg" className="glass-modal">
              <Modal.Dialog className="glass-modal-panel proto-tpl-zoom-modal" data-testid="proto-tpl-zoom-modal">
                <Modal.Header className="proto-tpl-zoom-head">
                  <div className="proto-tpl-zoom-title">
                    <Modal.Heading>{templateName(selected, t)}</Modal.Heading>
                    {zoomPage !== undefined && (
                      <>
                        <Chip size="sm" variant="soft" color="default">
                          {zoomPageName}
                        </Chip>
                        <Chip size="sm" variant="soft" color="accent">{zoomPage.pattern}</Chip>
                      </>
                    )}
                  </div>
                  <div className="proto-tpl-zoom-actions">
                    <Dropdown>
                      <Dropdown.Trigger
                        className="proto-tpl-material-trigger"
                        data-testid="proto-tpl-material-trigger"
                      >
                        <span
                          className="proto-tpl-material-dot"
                          style={{ background: librarySwatches(zoomLibrary)[0] ?? '#94A3B8' }}
                          aria-hidden="true"
                        />
                        <span>
                          {t('protoTpl.previewStyle', { name: resolveLibraryCopy(zoomLibrary, t).name })}
                        </span>
                        <ChevronDown size={12} aria-hidden="true" />
                      </Dropdown.Trigger>
                      <Dropdown.Popover className="proto-tpl-material-popover" placement="bottom right">
                        <Dropdown.Menu
                          aria-label={t('protoTpl.previewStyleAria')}
                          selectionMode="single"
                          selectedKeys={[zoomLibrary.id]}
                          onAction={(key) => { setZoomLibraryId(String(key)) }}
                        >
                          {libraryState.libraries.map(library => (
                            <Dropdown.Item
                              key={library.id}
                              id={library.id}
                              textValue={resolveLibraryCopy(library, t).name}
                              data-testid={`proto-tpl-material-${library.id}`}
                            >
                              <span
                                className="proto-tpl-material-dot"
                                style={{ background: librarySwatches(library)[0] ?? '#94A3B8' }}
                                aria-hidden="true"
                              />
                              <span>{resolveLibraryCopy(library, t).name}</span>
                              <Dropdown.ItemIndicator />
                            </Dropdown.Item>
                          ))}
                        </Dropdown.Menu>
                      </Dropdown.Popover>
                    </Dropdown>
                    <button
                      type="button"
                      className="proto-tpl-theme"
                      data-testid="proto-tpl-zoom-theme"
                      aria-label={t('protoTpl.zoomTheme')}
                      onClick={() => { setZoomTheme(current => (current === 'light' ? 'dark' : 'light')) }}
                    >
                      {zoomTheme === 'light' ? '☾' : '☀'}
                    </button>
                    <Modal.CloseTrigger data-testid="proto-tpl-zoom-close" aria-label={t('protoLib.modalClose')} />
                  </div>
                </Modal.Header>
                <Modal.Body className="proto-tpl-zoom-body">
                  <nav className="proto-tpl-zoom-pages" aria-label={t('protoTpl.detailPages', { count: selected.pages.length })}>
                    {selected.pages.map((page, index) => (
                      <button
                        key={`${page.pattern}-${String(index)}`}
                        type="button"
                        className={index === zoomPageSafeIndex ? 'proto-tpl-zoom-page active' : 'proto-tpl-zoom-page'}
                        data-testid={`proto-tpl-zoom-page-${index}`}
                        aria-pressed={index === zoomPageSafeIndex}
                        onClick={() => { setZoomPageIndex(index) }}
                      >
                        <span>{templatePageName(page, selected, t)}</span>
                        <small>{page.pattern}</small>
                      </button>
                    ))}
                  </nav>
                  <div className="proto-tpl-zoom-canvas">
                    {zoomPageEmpty ? (
                      <div className="proto-tpl-custom-placeholder">
                        <strong>{t('protoTpl.customPattern')}</strong>
                        <span>{t('protoTpl.customPatternHint')}</span>
                      </div>
                    ) : zoomCanvas === null ? (
                      <p className="empty">{t('protoTpl.empty')}</p>
                    ) : (
                      <ScaledPatternFrame
                        iframeRef={zoomIframeRef}
                        device={zoomDevice}
                        title={zoomPageName}
                        html={zoomCanvas.html}
                        theme={zoomTheme}
                        testId="proto-tpl-zoom-iframe"
                        mobileSize={phoneSize}
                      />
                    )}
                  </div>
                </Modal.Body>
              </Modal.Dialog>
            </Modal.Container>
          </Modal.Backdrop>
        </Modal.Root>
      )}
      <Modal.Root state={switchStudioOverlay}>
        <Modal.Backdrop isDismissable variant="transparent" className="glass-modal-backdrop">
          <Modal.Container placement="center" size="sm" className="glass-modal">
            <Modal.Dialog
              className="glass-modal-panel proto-tpl-switch-studio"
              data-testid="proto-tpl-switch-studio-modal"
            >
              <Modal.Header>
                <Modal.Heading>{t('protoTpl.switchStudioTitle')}</Modal.Heading>
              </Modal.Header>
              <Modal.Body>
                <p className="proto-tpl-switch-studio-body" data-testid="proto-tpl-switch-studio-body">
                  {t('protoTpl.switchStudioBody', {
                    name: switchStudioTarget === null ? '' : templateName(switchStudioTarget.template, t),
                  })}
                </p>
              </Modal.Body>
              <Modal.Footer>
                <Button
                  size="sm"
                  variant="ghost"
                  data-testid="proto-tpl-switch-studio-back"
                  onPress={() => {
                    setSwitchStudioTarget(null)
                    void studioDockApi()?.controlPrototypeStudioDock?.('restore')
                  }}
                >
                  {t('protoTpl.switchStudioBack')}
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  data-testid="proto-tpl-switch-studio-confirm"
                  onPress={() => { void confirmSwitchStudio() }}
                >
                  {t('protoTpl.switchStudioConfirm')}
                </Button>
              </Modal.Footer>
            </Modal.Dialog>
          </Modal.Container>
        </Modal.Backdrop>
      </Modal.Root>
      <TemplateEditorModal
        t={t}
        isOpen={activeEditor !== null}
        onOpenChange={(open) => {
          if (open) return
          if (createEditorOpen) props.onCreateOpenChange?.(false)
          setEditor(null)
        }}
        mode={activeEditor?.mode ?? 'create'}
        {...(activeEditor?.source === undefined ? {} : { source: activeEditor.source })}
        libraries={libraryState.libraries}
        defaultLibraryId={libraryState.defaultLibraryId}
        pagePatterns={patterns}
        {...(props.scopeSessionId === undefined ? {} : { scopeSessionId: props.scopeSessionId })}
        onSaved={(saved) => {
          setSelectedId(saved.id)
          setNotice(t('cloudEditor.savedMine', { name: saved.name }))
        }}
        onSavedLocal={() => { setNotice(t('cloudResources.savedLocal')) }}
        onPublished={(name) => { setNotice(t('cloudEditor.savedCloud', { name })) }}
      />
      <PatternEditorModal
        t={t}
        isOpen={patternEditor !== null}
        onOpenChange={(open) => { if (!open) setPatternEditor(null) }}
        mode={patternEditor?.mode ?? 'create'}
        {...(patternEditor?.source === undefined ? {} : { source: patternEditor.source })}
        libraries={libraryState.libraries}
        libraryId={selected?.libraryId}
        pagePatterns={patterns}
        onSavedLocal={() => { setNotice(t('cloudResources.savedLocal')) }}
        onPublished={(pattern) => { setNotice(t('patEditor.saved', { name: pattern.name ?? pattern.id })) }}
      />
    </section>
  )
}
