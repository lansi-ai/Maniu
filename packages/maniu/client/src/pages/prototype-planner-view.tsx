/**
 * 全屏原型规划工作台：确认页面清单、模板覆盖度、皮肤与主题色后再启动生成。
 *
 * 左卡片墙负责增删页面与看缺页，右侧 420px 面板按语义推荐替换母版；
 * 模板与皮肤各用一个单层弹窗，所有选择实时回写到卡片墙。
 */

import { useMemo, useRef, useState } from 'react'
import type { CSSProperties, JSX } from 'react'
import { Button, Chip, Input, Modal, Tabs, TextArea, useOverlayState } from '@heroui/react'
import {
  ArrowLeft, ChevronRight, Moon, Plus, Search, Sparkles, Sun, X,
} from 'lucide-react'

import type { MessageKey, Translate } from '../locale.ts'
import type { PrototypeBlueprint } from '../prototype/blueprint.ts'
import {
  computeTemplateCoverage,
  inferPagePattern,
  planPagesFromBlueprintOrRequirements,
  recommendPagePatterns,
  type PlannedPage,
  type PlannedPagePortal,
  type PlannerRequirementInput,
  type PrototypePlannerResult,
} from '../prototype/planner.ts'
import {
  PATTERN_GROUP_IDS,
  pagePatternName,
  patternMatchesQuery,
  PROTOTYPE_PAGE_PATTERNS,
  type PatternGroupId,
  type PrototypePagePattern,
} from '../prototype/patterns.ts'
import type { PrototypeLibrary } from '../prototype/libraries.ts'
import { resolveLibraryCopy } from '../prototype/libraries.ts'
import {
  TEMPLATE_INDUSTRY_CATEGORIES,
  templateName,
  templateSummary,
  type PrototypeTemplate,
  type TemplateIndustryCategory,
} from '../prototype/templates.ts'

/** 启动生成时附带的蓝图来源。 */
export interface PlannerStartOptions {
  /** AI 深度算页后未手动新增页面，生成时跳过蓝图梳理。 */
  readonly blueprintBacked: boolean
}

/** 规划工作台属性。 */
export interface PrototypePlannerViewProps {
  readonly t: Translate
  readonly requirements: readonly PlannerRequirementInput[]
  readonly blueprint?: PrototypeBlueprint | null | undefined
  readonly templates: readonly PrototypeTemplate[]
  readonly libraries: readonly PrototypeLibrary[]
  /** 从资源库模板带入的初始模板。 */
  readonly initialTemplateId?: string | null | undefined
  readonly initialLibraryId?: string | undefined
  readonly initialNote?: string | undefined
  readonly initialLayout?: 'template' | 'auto' | undefined
  /** 补齐缺失端时为该端；工作台根节点带 data 属性供宿主区分。 */
  readonly supplementPortal?: PlannedPagePortal | null | undefined
  /** 顶层返回画布。 */
  readonly onBack: () => void
  /** 用户点击「开始生成原型」。 */
  readonly onStart: (result: PrototypePlannerResult, options: PlannerStartOptions) => void
  /** AI 深度算页：只跑蓝图梳理并返回新蓝图；缺省时按钮禁用。 */
  readonly onDeepPlan?: ((templateId?: string) => Promise<PrototypeBlueprint | null>) | undefined
  /** 内置 10 套 + 云端官方单页模板；缺省只用内置。 */
  readonly pagePatterns?: readonly PrototypePagePattern[] | undefined
}

type PageFilter = 'all' | 'user' | 'admin' | 'missing'
type PatternFilter = 'all' | PatternGroupId

const ACCENT_PRESETS: readonly string[] = [
  '#006FEE', '#7828C8', '#E1251B', '#059669', '#D97706', '#0EA5E9', '#DB2777', '#18181B',
]

const GROUP_KEYS: Readonly<Record<PatternGroupId, MessageKey>> = {
  home: 'planner.groupHome',
  browse: 'planner.groupBrowse',
  detail: 'planner.groupDetail',
  account: 'planner.groupAccount',
  free: 'planner.groupFree',
}

/** 取出令牌值；模板缩略图只读 radius / control-height。 */
function tokenValue(css: string, name: string, fallback: string): string {
  const match = new RegExp(`${name}\\s*:\\s*([^;]+);`).exec(css)
  return match?.[1]?.trim() ?? fallback
}

/** 主色；优先用户自定义，其次皮肤第一个色板。 */
function accentOf(library: PrototypeLibrary | undefined, custom: string): string {
  if (custom.trim() !== '') return custom.trim()
  return library?.palette[0] ?? '#006FEE'
}

/** 判断母版属于哪一类视觉骨架。 */
function patternSkeleton(patternId: string, patterns: readonly PrototypePagePattern[]): PatternGroupId {
  if (patternId === 'custom') return 'free'
  return patterns.find(pattern => pattern.id === patternId)?.group ?? 'home'
}

/** 设备形态：自定义页按端给骨架。 */
function patternDevice(
  patternId: string,
  portal: PlannedPagePortal,
  patterns: readonly PrototypePagePattern[],
): 'mobile' | 'desktop' {
  if (patternId === 'custom') return portal === 'admin' ? 'desktop' : 'mobile'
  return patterns.find(pattern => pattern.id === patternId)?.device ?? (portal === 'admin' ? 'desktop' : 'mobile')
}

/** 携带主题色的行内变量。 */
type AccentStyle = CSSProperties & { readonly '--planner-accent': string }

function accentStyle(accent: string): AccentStyle {
  return { '--planner-accent': accent }
}

/** 未登记母版标识的展示兜底；只用于渲染卡片标题。 */
const PATTERN_FALLBACK: PrototypePagePattern = {
  id: 'custom',
  device: 'mobile',
  nameKey: 'planner.customPatternName',
  group: 'free',
  keywords: [],
}

/**
 * 母版缩略图：用轻量 DOM 表达页型骨架，不加载 iframe。
 * @param props - 母版、端、主色与参与查找的清单。
 * @returns 缩略骨架。
 */
function PatternThumbnail(props: {
  readonly pattern: string
  readonly portal: PlannedPagePortal
  readonly accent: string
  readonly patterns: readonly PrototypePagePattern[]
  readonly compact?: boolean
}): JSX.Element {
  const device = patternDevice(props.pattern, props.portal, props.patterns)
  const group = patternSkeleton(props.pattern, props.patterns)
  const className = `planner-thumb planner-thumb-${device} planner-thumb-${group}${props.compact === true ? ' is-compact' : ''}`
  return (
    <span className={className} style={accentStyle(props.accent)} aria-hidden="true">
      {device === 'desktop' && <span className="planner-thumb-side" />}
      <span className="planner-thumb-main">
        <span className="planner-thumb-bar" />
        {group === 'home' && (
          <>
            <span className="planner-thumb-hero" />
            <span className="planner-thumb-kpis"><i /><i /><i /></span>
            <span className="planner-thumb-grid"><i /><i /><i /><i /></span>
          </>
        )}
        {group === 'browse' && (
          <>
            <span className="planner-thumb-tabs"><i /><i /><i /></span>
            <span className="planner-thumb-grid"><i /><i /><i /><i /></span>
          </>
        )}
        {group === 'detail' && (
          <>
            <span className="planner-thumb-cover" />
            <span className="planner-thumb-rows"><i /><i /><i /></span>
            <span className="planner-thumb-button" />
          </>
        )}
        {group === 'account' && (
          <>
            <span className="planner-thumb-avatar" />
            <span className="planner-thumb-rows"><i /><i /><i /><i /></span>
          </>
        )}
        {group === 'free' && (
          <>
            <span className="planner-thumb-free"><i /><i /></span>
            <span className="planner-thumb-grid"><i /><i /></span>
          </>
        )}
      </span>
    </span>
  )
}

/** 一页在模板里的状态。 */
interface PageStatus {
  readonly labelKey: MessageKey
  readonly color: 'success' | 'warning' | 'accent' | 'default'
}

/**
 * 计算页面状态：模板覆盖优先，其次 AI 推荐。
 * @param page - 规划页。
 * @param covered - 是否被模板覆盖。
 * @param hasTemplate - 是否套用了模板。
 * @returns 最需要展示的两枚状态。
 */
function statusOf(page: PlannedPage, covered: boolean, hasTemplate: boolean): readonly PageStatus[] {
  const statuses: PageStatus[] = []
  if (hasTemplate) {
    statuses.push(covered
      ? { labelKey: 'planner.statusTemplate', color: 'success' }
      : { labelKey: 'planner.statusMissing', color: 'warning' })
  }
  if (page.recommendedPatterns.includes(page.pattern)) {
    statuses.push({ labelKey: 'planner.statusAi', color: 'accent' })
  }
  if (page.pattern === 'custom') {
    statuses.push({ labelKey: 'planner.statusCustom', color: 'default' })
  }
  return statuses.slice(0, 2)
}

/**
 * 全屏规划工作台。
 * @param props - 需求、蓝图、模板与皮肤数据，以及返回和开始生成回调。
 * @returns 工作台页面。
 */
export function PrototypePlannerView(props: PrototypePlannerViewProps): JSX.Element {
  const t = props.t
  const patterns = props.pagePatterns ?? PROTOTYPE_PAGE_PATTERNS
  const initialTemplate = props.initialTemplateId === null || props.initialTemplateId === undefined
    ? undefined
    : props.templates.find(template => template.id === props.initialTemplateId)
  const [layout, setLayout] = useState<'template' | 'auto'>(
    props.initialLayout ?? (initialTemplate === undefined ? 'auto' : 'template'),
  )
  const [templateId, setTemplateId] = useState(initialTemplate?.id ?? '')
  const [libraryId, setLibraryId] = useState(
    props.initialLibraryId ?? initialTemplate?.libraryId ?? props.libraries[0]?.id ?? '',
  )
  const [accent, setAccent] = useState('')
  const [pages, setPages] = useState<readonly PlannedPage[]>(() => (
    planPagesFromBlueprintOrRequirements({
      blueprint: props.blueprint ?? null,
      requirements: props.requirements,
      t,
    })
  ))
  const [selectedPageId, setSelectedPageId] = useState<string | null>(() => pages[0]?.id ?? null)
  const [filter, setFilter] = useState<PageFilter>('all')
  const [searchPages, setSearchPages] = useState('')
  const [patternSearch, setPatternSearch] = useState('')
  const [patternGroup, setPatternGroup] = useState<PatternFilter>('all')
  const [templateSearch, setTemplateSearch] = useState('')
  const [templateCategory, setTemplateCategory] = useState<'all' | TemplateIndustryCategory>('all')
  const [skinSearch, setSkinSearch] = useState('')
  const [skinGroup, setSkinGroup] = useState<string>('all')
  const [note, setNote] = useState(props.initialNote ?? '')
  const [theme, setTheme] = useState<'light' | 'dark'>('light')
  const [notice, setNotice] = useState<string | undefined>(undefined)
  const [deepPlanning, setDeepPlanning] = useState(false)
  const [deepPlanned, setDeepPlanned] = useState(false)
  const [manualAdded, setManualAdded] = useState(false)
  const [addName, setAddName] = useState('')
  const [addPortal, setAddPortal] = useState<PlannedPagePortal>('user')
  const [addError, setAddError] = useState<string | undefined>(undefined)
  const manualCounter = useRef(0)

  const templateOverlay = useOverlayState({
    onOpenChange: (open) => { if (!open) setTemplateSearch('') },
  })
  const skinOverlay = useOverlayState({
    onOpenChange: (open) => { if (!open) setSkinSearch('') },
  })
  const addOverlay = useOverlayState({
    onOpenChange: (open) => {
      if (open) {
        setAddName('')
        setAddError(undefined)
        setAddPortal('user')
      }
    },
  })

  const selectedTemplate = layout === 'template'
    ? props.templates.find(template => template.id === templateId)
    : undefined
  const selectedLibrary = props.libraries.find(library => library.id === libraryId) ?? props.libraries[0]
  const skinAccent = accentOf(selectedLibrary, accent)
  const coverage = useMemo(
    () => computeTemplateCoverage(pages, selectedTemplate),
    [pages, selectedTemplate],
  )
  const coveredIds = useMemo(() => new Set(coverage.coveredIds), [coverage.coveredIds])
  const selectedPage = pages.find(page => page.id === selectedPageId) ?? pages[0]
  const blueprintBacked = deepPlanned && !manualAdded

  const rankedTemplates = useMemo(() => (
    props.templates
      .map(template => ({ template, coverage: computeTemplateCoverage(pages, template) }))
      .sort((left, right) => (
        right.coverage.matchPercent - left.coverage.matchPercent
        || left.template.id.localeCompare(right.template.id)
      ))
  ), [pages, props.templates])
  const visibleTemplates = rankedTemplates.filter(({ template }) => {
    if (templateCategory !== 'all' && template.category !== templateCategory) return false
    const needle = templateSearch.trim().toLowerCase()
    if (needle === '') return true
    const text = [
      templateName(template, t),
      templateSummary(template, t),
      ...(template.requirementOutline ?? []),
    ].join(' ').toLowerCase()
    return text.includes(needle)
  })

  const densityGroups = useMemo(() => (
    [...new Set(props.libraries.map(library => library.densityLabel))]
  ), [props.libraries])
  const visibleLibraries = props.libraries.filter((library) => {
    if (skinGroup !== 'all' && library.densityLabel !== skinGroup) return false
    const needle = skinSearch.trim().toLowerCase()
    if (needle === '') return true
    const copy = resolveLibraryCopy(library, t)
    const text = [
      copy.name,
      copy.summary,
      ...library.tags,
    ].join(' ').toLowerCase()
    return text.includes(needle)
  })

  const missingCount = coverage.missingIds.length
  const visiblePages = pages.filter((page) => {
    if (filter === 'user' && page.portal !== 'user') return false
    if (filter === 'admin' && page.portal !== 'admin') return false
    if (filter === 'missing' && !coverage.missingIds.includes(page.id)) return false
    const needle = searchPages.trim().toLowerCase()
    return needle === '' || page.name.toLowerCase().includes(needle)
  })

  const orderedPatterns = useMemo(() => {
    if (selectedPage === undefined) return []
    const recommended = new Set(selectedPage.recommendedPatterns)
    return [...patterns]
      .map((pattern, index) => ({ pattern, index }))
      .sort((left, right) => {
        const leftRecommended = recommended.has(left.pattern.id) ? 0 : 1
        const rightRecommended = recommended.has(right.pattern.id) ? 0 : 1
        return leftRecommended - rightRecommended || left.index - right.index
      })
      .map(entry => entry.pattern)
  }, [patterns, selectedPage])
  const visiblePatterns = orderedPatterns.filter((pattern) => {
    if (patternGroup === 'free') return false
    if (patternGroup !== 'all' && pattern.group !== patternGroup) return false
    return patternMatchesQuery(pattern, t, patternSearch)
  })
  const showCustomPattern = (patternGroup === 'all' || patternGroup === 'free')
    && (patternSearch.trim() === ''
      || t('planner.customPatternName').toLowerCase().includes(patternSearch.trim().toLowerCase()))

  const selectPage = (page: PlannedPage): void => {
    setSelectedPageId(page.id)
  }

  const updatePagePattern = (pattern: string): void => {
    if (selectedPage === undefined) return
    setPages(current => current.map(page => (
      page.id === selectedPage.id ? { ...page, pattern } : page
    )))
  }

  const removePage = (page: PlannedPage): void => {
    if (pages.length <= 1) return
    const next = pages.filter(item => item.id !== page.id)
    setPages(next)
    if (selectedPageId === page.id) setSelectedPageId(next[0]?.id ?? null)
  }

  const submitAddPage = (): void => {
    const name = addName.trim()
    if (name === '') {
      setAddError(t('planner.pageNameRequired'))
      return
    }
    if (pages.some(page => page.portal === addPortal && page.name.trim().toLowerCase() === name.toLowerCase())) {
      setAddError(t('planner.pageNameDuplicate'))
      return
    }
    manualCounter.current += 1
    const pattern = inferPagePattern(addPortal, name)
    const page: PlannedPage = {
      id: `planner-${addPortal}-${String(manualCounter.current)}`,
      portal: addPortal,
      name,
      pattern,
      recommendedPatterns: recommendPagePatterns(addPortal, name),
    }
    setPages(current => [...current, page])
    setSelectedPageId(page.id)
    setManualAdded(true)
    addOverlay.close()
  }

  const chooseTemplate = (template: PrototypeTemplate): void => {
    setTemplateId(template.id)
    setLayout('template')
    setLibraryId(template.libraryId)
    setAccent('')
    templateOverlay.close()
  }

  const chooseLibrary = (library: PrototypeLibrary): void => {
    setLibraryId(library.id)
    setAccent('')
  }

  const runDeepPlan = async (): Promise<void> => {
    if (props.onDeepPlan === undefined || deepPlanning) return
    setDeepPlanning(true)
    setNotice(undefined)
    try {
      const blueprint = await props.onDeepPlan(layout === 'template' && templateId !== '' ? templateId : undefined)
      if (blueprint === null) {
        setNotice(t('planner.deepPlanFailed'))
        return
      }
      const nextPages = planPagesFromBlueprintOrRequirements({
        blueprint,
        requirements: props.requirements,
        t,
      })
      setPages(nextPages)
      setSelectedPageId(nextPages[0]?.id ?? null)
      setDeepPlanned(true)
      setManualAdded(false)
      setNotice(t('planner.deepPlanDone', { count: nextPages.length }))
    } catch {
      setNotice(t('planner.deepPlanFailed'))
    } finally {
      setDeepPlanning(false)
    }
  }

  const start = (): void => {
    const result: PrototypePlannerResult = {
      mode: layout,
      ...(selectedTemplate === undefined ? {} : { templateId: selectedTemplate.id }),
      libraryId: selectedLibrary?.id ?? libraryId,
      ...(accent.trim() === '' ? {} : { customAccent: accent.trim() }),
      pages,
      ...(note.trim() === '' ? {} : { extraNote: note.trim() }),
    }
    props.onStart(result, { blueprintBacked })
  }

  return (
    <section
      className="prototype-planner"
      data-testid="prototype-planner"
      data-theme={theme}
      data-blueprint-backed={blueprintBacked ? 'true' : 'false'}
      {...(props.supplementPortal === null || props.supplementPortal === undefined
        ? {}
        : { 'data-supplement-portal': props.supplementPortal })}
    >
      <header className="planner-top">
        <button type="button" className="planner-back" data-testid="planner-back" onClick={props.onBack}>
          <ArrowLeft size={16} aria-hidden="true" />
          {t('planner.back')}
        </button>
        <h2 className="planner-title">{t('planner.title')}</h2>
        <Chip size="sm" variant="soft" color="default" data-testid="planner-page-count">
          {t('planner.pageCount', { count: pages.length })}
        </Chip>
        <span className="planner-top-spacer" />
        <Button
          size="sm"
          variant="secondary"
          data-testid="planner-deep-plan"
          isDisabled={props.onDeepPlan === undefined || deepPlanning}
          onPress={() => { void runDeepPlan() }}
        >
          <Sparkles size={15} aria-hidden="true" />
          {deepPlanning ? t('planner.deepPlanning') : t('planner.deepPlan')}
        </Button>
        <Button
          isIconOnly
          size="sm"
          variant="ghost"
          data-testid="planner-theme"
          aria-label={t('planner.themeAria')}
          onPress={() => { setTheme(current => current === 'light' ? 'dark' : 'light') }}
        >
          {theme === 'light' ? <Moon size={16} aria-hidden="true" /> : <Sun size={16} aria-hidden="true" />}
        </Button>
        <Button size="sm" variant="primary" data-testid="planner-start" isDisabled={deepPlanning} onPress={start}>
          {t('planner.start')}
        </Button>
      </header>

      {deepPlanning && (
        <div className="planner-progress" data-testid="planner-deep-progress" role="progressbar" aria-label={t('planner.deepPlanning')}>
          <i />
        </div>
      )}
      {notice !== undefined && (
        <div className="planner-notice" role="status" data-testid="planner-notice">{notice}</div>
      )}

      <div className="planner-config">
        <div className="planner-config-side">
          <Tabs
            className="planner-layout-tabs"
            selectedKey={layout}
            onSelectionChange={(key) => {
              if (key === 'template') {
                setLayout('template')
                if (templateId === '') templateOverlay.open()
              } else {
                setLayout('auto')
              }
            }}
            aria-label={t('planner.layoutAria')}
          >
            <Tabs.ListContainer>
              <Tabs.List aria-label={t('planner.layoutAria')}>
                <Tabs.Tab id="template" data-testid="planner-layout-template" className="relative z-10 whitespace-nowrap">
                  <Tabs.Indicator />
                  {t('planner.layoutTemplate')}
                </Tabs.Tab>
                <Tabs.Tab id="auto" data-testid="planner-layout-auto" className="relative z-10 whitespace-nowrap">
                  <Tabs.Indicator />
                  {t('planner.layoutAuto')}
                </Tabs.Tab>
              </Tabs.List>
            </Tabs.ListContainer>
          </Tabs>
          {layout === 'template' ? (
            <button
              type="button"
              className="planner-trigger"
              data-testid="planner-template-trigger"
              onClick={() => { templateOverlay.open() }}
            >
              <span className="planner-trigger-main">
                <strong>{selectedTemplate === undefined ? t('planner.templateNone') : templateName(selectedTemplate, t)}</strong>
                {selectedTemplate !== undefined && (
                  <span className="planner-trigger-chips">
                    <Chip size="sm" variant="soft" color="accent">{t('planner.coverage', { percent: coverage.matchPercent })}</Chip>
                    {missingCount > 0 && (
                      <Chip size="sm" variant="soft" color="warning">{t('planner.missing', { count: missingCount })}</Chip>
                    )}
                  </span>
                )}
              </span>
              <span className="planner-trigger-action">{t('planner.changeTemplate')}</span>
            </button>
          ) : (
            <span className="planner-auto-hint" data-testid="planner-auto-hint">{t('planner.autoHint')}</span>
          )}
        </div>
        <div className="planner-config-side is-end">
          <button
            type="button"
            className="planner-trigger planner-skin-trigger"
            data-testid="planner-skin-trigger"
            onClick={() => { skinOverlay.open() }}
          >
            <span className="planner-trigger-main">
              <span className="planner-color-dot" style={{ background: skinAccent }} aria-hidden="true" />
              <strong>{selectedLibrary === undefined ? t('planner.templateNone') : resolveLibraryCopy(selectedLibrary, t).name}</strong>
              <span className="planner-hex">{skinAccent.toUpperCase()}</span>
            </span>
            <span className="planner-trigger-action">{t('planner.changeSkin')}</span>
          </button>
        </div>
      </div>

      <div className="planner-body">
        <div className="planner-wall">
          <div className="planner-wall-tools">
            <div className="planner-filter-row" role="group">
              {(['all', 'user', 'admin', 'missing'] as const).map(key => (
                <button
                  key={key}
                  type="button"
                  className="planner-chip"
                  data-selected={filter === key ? 'true' : 'false'}
                  data-testid={`planner-filter-${key}`}
                  onClick={() => { setFilter(key) }}
                >
                  {key === 'all'
                    ? t('planner.filterAll')
                    : key === 'user'
                      ? t('planner.filterUser')
                      : key === 'admin'
                        ? t('planner.filterAdmin')
                        : t('planner.filterMissing', { count: missingCount })}
                </button>
              ))}
            </div>
            <div className="planner-wall-search">
              <Search size={14} aria-hidden="true" />
              <Input
                variant="secondary"
                data-testid="planner-search-pages"
                aria-label={t('planner.searchPages')}
                placeholder={t('planner.searchPages')}
                value={searchPages}
                onChange={(event) => { setSearchPages(event.target.value) }}
              />
            </div>
            <Button
              size="sm"
              variant="secondary"
              data-testid="planner-add-page"
              onPress={() => { addOverlay.open() }}
            >
              <Plus size={14} aria-hidden="true" />
              {t('planner.addPage')}
            </Button>
          </div>

          {visiblePages.length === 0
            ? <p className="planner-empty" data-testid="planner-pages-empty">{t('planner.pagesEmpty')}</p>
            : (
              <div className="planner-card-grid">
                {visiblePages.map((page) => {
                  const statuses = statusOf(page, coveredIds.has(page.id), selectedTemplate !== undefined)
                  return (
                    <article
                      key={page.id}
                      className="planner-page-card"
                      data-testid={`planner-page-card-${page.id}`}
                      data-selected={selectedPage?.id === page.id ? 'true' : 'false'}
                      data-portal={page.portal}
                      onClick={() => { selectPage(page) }}
                    >
                      <button
                        type="button"
                        className="planner-page-remove"
                        data-testid={`planner-remove-${page.id}`}
                        aria-label={t('planner.removePage')}
                        title={pages.length <= 1 ? t('planner.lastPageHint') : t('planner.removePage')}
                        disabled={pages.length <= 1}
                        onClick={(event) => {
                          event.stopPropagation()
                          removePage(page)
                        }}
                      >
                        <X size={13} aria-hidden="true" />
                      </button>
                      <PatternThumbnail pattern={page.pattern} portal={page.portal} accent={skinAccent} patterns={patterns} />
                      <div className="planner-page-meta">
                        <span className="planner-page-name">{page.name}</span>
                        <span className="planner-page-portal">
                          {t(page.portal === 'admin' ? 'prototypePage.portalAdmin' : 'prototypePage.portalUser')}
                        </span>
                      </div>
                      <div className="planner-page-chips">
                        {statuses.map(status => (
                          <Chip key={status.labelKey} size="sm" variant="soft" color={status.color}>
                            {t(status.labelKey)}
                          </Chip>
                        ))}
                      </div>
                      <span className="planner-page-pattern">
                        {page.pattern === 'custom'
                          ? t('planner.customPatternName')
                          : pagePatternName(
                            patterns.find(pattern => pattern.id === page.pattern) ?? PATTERN_FALLBACK,
                            t,
                          )}
                      </span>
                    </article>
                  )
                })}
              </div>
            )}

          <TextArea
            className="planner-note"
            data-testid="planner-note"
            value={note}
            aria-label={t('planner.noteLabel')}
            placeholder={t('planner.notePlaceholder')}
            onChange={(event) => { setNote(event.target.value) }}
          />
        </div>

        <aside className="planner-pattern-panel" data-testid="planner-pattern-panel">
          <div className="planner-panel-head">
            <strong data-testid="planner-panel-title">
              {selectedPage === undefined
                ? t('planner.panelEmpty')
                : t('planner.panelTitle', { name: selectedPage.name })}
            </strong>
            {selectedPage !== undefined && (
              <span className="planner-panel-status">
                {statusOf(selectedPage, coveredIds.has(selectedPage.id), selectedTemplate !== undefined).map(status => (
                  <Chip key={status.labelKey} size="sm" variant="soft" color={status.color}>{t(status.labelKey)}</Chip>
                ))}
              </span>
            )}
          </div>
          <div className="planner-panel-search">
            <Search size={14} aria-hidden="true" />
            <Input
              variant="secondary"
              data-testid="planner-pattern-search"
              aria-label={t('planner.panelSearch')}
              placeholder={t('planner.panelSearch')}
              value={patternSearch}
              onChange={(event) => { setPatternSearch(event.target.value) }}
            />
          </div>
          <div className="planner-group-row" role="group" aria-label={t('planner.patternGroupAria')}>
            {(['all', ...PATTERN_GROUP_IDS] as const).map(key => (
              <button
                key={key}
                type="button"
                className="planner-chip"
                data-selected={patternGroup === key ? 'true' : 'false'}
                data-testid={`planner-pattern-group-${key}`}
                onClick={() => { setPatternGroup(key) }}
              >
                {key === 'all' ? t('planner.filterAll') : t(GROUP_KEYS[key])}
              </button>
            ))}
          </div>
          <div className="planner-pattern-grid">
            {visiblePatterns.map((pattern) => {
              const recommended = selectedPage?.recommendedPatterns.includes(pattern.id) === true
              return (
                <button
                  key={pattern.id}
                  type="button"
                  className="planner-pattern-card"
                  data-selected={selectedPage?.pattern === pattern.id ? 'true' : 'false'}
                  data-recommended={recommended ? 'true' : 'false'}
                  data-testid={`planner-pattern-card-${pattern.id}`}
                  onClick={() => { updatePagePattern(pattern.id) }}
                >
                  <PatternThumbnail
                    pattern={pattern.id}
                    portal={selectedPage?.portal ?? 'user'}
                    accent={skinAccent}
                    patterns={patterns}
                    compact
                  />
                  <span className="planner-pattern-name">{pagePatternName(pattern, t)}</span>
                  <span className="planner-pattern-foot">
                    <span>{t(pattern.device === 'mobile' ? 'prototypePage.deviceMobile' : 'prototypePage.deviceDesktop')}</span>
                    {recommended && <Chip size="sm" variant="soft" color="accent">{t('planner.recommended')}</Chip>}
                  </span>
                </button>
              )
            })}
            {showCustomPattern && (
              <button
                type="button"
                className="planner-pattern-card"
                data-selected={selectedPage?.pattern === 'custom' ? 'true' : 'false'}
                data-testid="planner-pattern-card-custom"
                onClick={() => { updatePagePattern('custom') }}
              >
                <PatternThumbnail
                  pattern="custom"
                  portal={selectedPage?.portal ?? 'user'}
                  accent={skinAccent}
                  patterns={patterns}
                  compact
                />
                <span className="planner-pattern-name">{t('planner.customPatternName')}</span>
                <span className="planner-pattern-foot">
                  <span>{t('planner.customPatternDesc')}</span>
                </span>
              </button>
            )}
          </div>
        </aside>
      </div>

      <Modal.Root state={templateOverlay}>
        <Modal.Backdrop isDismissable variant="transparent" className="glass-modal-backdrop">
          <Modal.Container placement="center" size="lg" className="glass-modal">
            <Modal.Dialog className="glass-modal-panel planner-modal" data-testid="planner-template-modal">
              <Modal.Header>
                <Modal.Heading>{t('planner.templateModalTitle')}</Modal.Heading>
                <Modal.CloseTrigger data-testid="planner-template-close" aria-label={t('planner.close')} />
              </Modal.Header>
              <Modal.Body>
                <div className="planner-modal-search">
                  <Search size={14} aria-hidden="true" />
                  <Input
                    variant="secondary"
                    data-testid="planner-template-search"
                    aria-label={t('planner.templateSearch')}
                    placeholder={t('planner.templateSearch')}
                    value={templateSearch}
                    onChange={(event) => { setTemplateSearch(event.target.value) }}
                  />
                </div>
                <div className="planner-group-row" role="group" aria-label={t('planner.templateCategoryAria')}>
                  {(['all', ...TEMPLATE_INDUSTRY_CATEGORIES.map(category => category.id)] as const).map(key => (
                    <button
                      key={key}
                      type="button"
                      className="planner-chip"
                      data-selected={templateCategory === key ? 'true' : 'false'}
                      data-testid={`planner-template-category-${key}`}
                      onClick={() => { setTemplateCategory(key) }}
                    >
                      {key === 'all'
                        ? t('planner.categoryAll')
                        : t(TEMPLATE_INDUSTRY_CATEGORIES.find(category => category.id === key)?.labelKey ?? 'planner.categoryAll')}
                    </button>
                  ))}
                </div>
                {visibleTemplates.length === 0
                  ? <p className="planner-empty">{t('planner.templateEmpty')}</p>
                  : (
                    <div className="planner-template-list">
                      {visibleTemplates.map(({ template, coverage: itemCoverage }) => (
                        <button
                          key={template.id}
                          type="button"
                          className="planner-template-card"
                          data-selected={template.id === templateId ? 'true' : 'false'}
                          data-testid={`planner-template-card-${template.id}`}
                          onClick={() => { chooseTemplate(template) }}
                        >
                          <span className="planner-template-main">
                            <strong>{templateName(template, t)}</strong>
                            <span>{templateSummary(template, t)}</span>
                          </span>
                          <Chip size="sm" variant="soft" color="accent">
                            {t('planner.coverage', { percent: itemCoverage.matchPercent })}
                          </Chip>
                          <span className="planner-coverage-bar" aria-hidden="true">
                            <i style={{ width: `${String(itemCoverage.matchPercent)}%` }} />
                          </span>
                          <span className="planner-template-counts">
                            <span>{t('planner.covered', { count: itemCoverage.coveredIds.length })}</span>
                            <span>{t('planner.missing', { count: itemCoverage.missingIds.length })}</span>
                          </span>
                          <ChevronRight size={14} aria-hidden="true" />
                        </button>
                      ))}
                    </div>
                  )}
              </Modal.Body>
            </Modal.Dialog>
          </Modal.Container>
        </Modal.Backdrop>
      </Modal.Root>

      <Modal.Root state={skinOverlay}>
        <Modal.Backdrop isDismissable variant="transparent" className="glass-modal-backdrop">
          <Modal.Container placement="center" size="lg" className="glass-modal">
            <Modal.Dialog className="glass-modal-panel planner-modal" data-testid="planner-skin-modal">
              <Modal.Header>
                <Modal.Heading>{t('planner.skinModalTitle')}</Modal.Heading>
                <Modal.CloseTrigger data-testid="planner-skin-close" aria-label={t('planner.close')} />
              </Modal.Header>
              <Modal.Body>
                <div className="planner-accent-row">
                  <span className="planner-accent-label">{t('planner.accentCustom')}</span>
                  <div className="planner-accent-presets">
                    {ACCENT_PRESETS.map(color => (
                      <button
                        key={color}
                        type="button"
                        className="planner-color-swatch"
                        data-selected={skinAccent.toUpperCase() === color.toUpperCase() ? 'true' : 'false'}
                        data-testid={`planner-accent-${color.replace('#', '')}`}
                        aria-label={t('planner.accentHex', { hex: color.toUpperCase() })}
                        style={{ background: color }}
                        onClick={() => { setAccent(color) }}
                      />
                    ))}
                  </div>
                  <input
                    className="planner-color-input"
                    type="color"
                    data-testid="planner-accent-input"
                    aria-label={t('planner.accentCustomAria')}
                    value={/^#[0-9a-fA-F]{6}$/.test(skinAccent) ? skinAccent : '#006FEE'}
                    onChange={(event) => { setAccent(event.target.value) }}
                  />
                  <Button size="sm" variant="ghost" data-testid="planner-accent-reset" onPress={() => { setAccent('') }}>
                    {t('planner.accentReset')}
                  </Button>
                </div>
                <div className="planner-modal-search">
                  <Search size={14} aria-hidden="true" />
                  <Input
                    variant="secondary"
                    data-testid="planner-skin-search"
                    aria-label={t('planner.skinSearch')}
                    placeholder={t('planner.skinSearch')}
                    value={skinSearch}
                    onChange={(event) => { setSkinSearch(event.target.value) }}
                  />
                </div>
                <div className="planner-group-row" role="group" aria-label={t('planner.patternGroupAria')}>
                  {(['all', ...densityGroups] as const).map(key => (
                    <button
                      key={key}
                      type="button"
                      className="planner-chip"
                      data-selected={skinGroup === key ? 'true' : 'false'}
                      data-testid={`planner-skin-group-${key}`}
                      onClick={() => { setSkinGroup(key) }}
                    >
                      {key === 'all' ? t('planner.filterAll') : t(key)}
                    </button>
                  ))}
                </div>
                {visibleLibraries.length === 0
                  ? <p className="planner-empty">{t('planner.skinEmpty')}</p>
                  : (
                    <div className="planner-skin-grid">
                      {visibleLibraries.map((library) => {
                        const libraryAccent = accentOf(library, '')
                        const radius = tokenValue(library.tokensCss, '--radius-card', '12px')
                        const control = tokenValue(library.tokensCss, '--control-h', '34px')
                        const skinStyle = {
                          '--planner-accent': libraryAccent,
                          '--planner-skin-radius': radius,
                          '--planner-skin-control': control,
                        } as CSSProperties & Record<string, string>
                        return (
                          <button
                            key={library.id}
                            type="button"
                            className="planner-skin-card"
                            data-selected={library.id === selectedLibrary?.id ? 'true' : 'false'}
                            data-testid={`planner-skin-card-${library.id}`}
                            onClick={() => { chooseLibrary(library) }}
                          >
                            <span className="planner-skin-preview" style={skinStyle} aria-hidden="true">
                              <i className="planner-skin-surface" />
                              <i className="planner-skin-chip" />
                              <i className="planner-skin-button" />
                            </span>
                            <span className="planner-skin-name">{resolveLibraryCopy(library, t).name}</span>
                            <span className="planner-skin-meta">
                              <Chip size="sm" variant="soft" color="default">{t(library.densityLabel)}</Chip>
                              <span className="planner-color-dot" style={{ background: libraryAccent }} />
                            </span>
                          </button>
                        )
                      })}
                    </div>
                  )}
              </Modal.Body>
            </Modal.Dialog>
          </Modal.Container>
        </Modal.Backdrop>
      </Modal.Root>

      <Modal.Root state={addOverlay}>
        <Modal.Backdrop isDismissable variant="transparent" className="glass-modal-backdrop">
          <Modal.Container placement="center" size="sm" className="glass-modal">
            <Modal.Dialog className="glass-modal-panel planner-add-modal" data-testid="planner-add-modal">
              <Modal.Header>
                <Modal.Heading>{t('planner.addPageTitle')}</Modal.Heading>
                <Modal.CloseTrigger data-testid="planner-add-close" aria-label={t('planner.close')} />
              </Modal.Header>
              <Modal.Body>
                <label className="planner-field">
                  <span>{t('planner.addPageName')}</span>
                  <Input
                    variant="secondary"
                    data-testid="planner-add-name"
                    aria-label={t('planner.addPageName')}
                    placeholder={t('planner.addPagePlaceholder')}
                    value={addName}
                    onChange={(event) => {
                      setAddName(event.target.value)
                      setAddError(undefined)
                    }}
                  />
                </label>
                <div className="planner-field">
                  <span>{t('planner.addPagePortal')}</span>
                  <div className="planner-group-row">
                    {(['user', 'admin'] as const).map(portal => (
                      <button
                        key={portal}
                        type="button"
                        className="planner-chip"
                        data-selected={addPortal === portal ? 'true' : 'false'}
                        data-testid={`planner-add-portal-${portal}`}
                        onClick={() => { setAddPortal(portal) }}
                      >
                        {t(portal === 'admin' ? 'prototypePage.portalAdmin' : 'prototypePage.portalUser')}
                      </button>
                    ))}
                  </div>
                </div>
                {addError !== undefined && <p className="planner-error" data-testid="planner-add-error">{addError}</p>}
              </Modal.Body>
              <Modal.Footer>
                <Button size="sm" variant="ghost" onPress={() => { addOverlay.close() }}>{t('planner.addPageCancel')}</Button>
                <Button size="sm" variant="primary" data-testid="planner-add-confirm" onPress={submitAddPage}>
                  {t('planner.addPageConfirm')}
                </Button>
              </Modal.Footer>
            </Modal.Dialog>
          </Modal.Container>
        </Modal.Backdrop>
      </Modal.Root>
    </section>
  )
}
