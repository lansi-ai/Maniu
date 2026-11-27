/**
 * 原型页：左窄版本列表（待确认修改 / 当前正式版 / 历史版本）+ 右宽实时画布。
 *
 * 预览 iframe 使用 `sandbox="allow-scripts allow-forms"`（无 `allow-same-origin`）叠加离线 CSP，
 * 实现窗口内直接交互的同时隔离主窗权限与外网请求；页面只读 `prototype/*` Remote，
 * 不直连磁盘或网络，也不展示开发机理黑话。画布通过 `postMessage` 同步业务端与主题，
 * 生成前先把设计系统包落盘成 `.spec/design-system/` 的单一真相源。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { JSX } from 'react'
import {
  Button, Chip, Input, ListBox, Modal, Select, Switch, TextArea, useOverlayState,
} from '@heroui/react'
import { Loader2, Monitor, PencilLine, SlidersHorizontal, Smartphone } from 'lucide-react'

import type { SessionSummary } from '../store.ts'
import { useOpLiveFeeds, type OpLiveFeed } from '../shell/op-live-feed.ts'
import { OperationCardsPortal } from '../shell/operation-cards-portal.tsx'
import { prototypeRegenCardKey, prototypeRegenCardView } from '../prototype/regen-card.ts'
import type { MessageKey, Translate } from '../locale.ts'
import type { PrototypeSnapshotMeta, PrototypeStagedView, UnaryCall } from '../prototype/remote.ts'
import {
  commitStagedPrototype,
  discardStagedPrototype,
  getPrototypeSnapshot,
  getStagedPrototype,
  listPrototypeSnapshots,
  prefetchStyle,
  restorePrototypeSnapshot,
  syncDesignSystem,
} from '../prototype/remote.ts'
import {
  buildProjectPrototypeRegeneratePrompt,
  styleSummaryText,
  type PrototypePortalPromptConfig,
} from '../prototype/prompt.ts'
import {
  buildDesignSystemFiles,
  resolveLibraryCopy,
  resolvePrototypeLibrary,
  usePrototypeLibraryState,
  type PrototypeLibrary,
} from '../prototype/libraries.ts'
import {
  portalMismatch,
  portalPlanForScene,
  PROTOTYPE_SCENE_RULES,
  recommendPrototype,
  sceneLabelKey,
  type PrototypeDevice,
  type PrototypePortal,
  type PrototypePortalPlan,
  type PrototypePortalScope,
  type PrototypeRecommendation,
  type PrototypeSceneId,
} from '../prototype/recommend.ts'
import { causeText, openStudio as openStudioWindow } from '../prototype/open.ts'
import { PROTOTYPE_INTERACTIVE_SANDBOX, withOfflineInteractiveCsp } from '../prototype/sandbox-html.ts'
import type { RequirementDocRow } from '../spec/rows.ts'
import { PROTOTYPE_PRESET_ID } from '../talents/model.ts'
import { formatTimestamp } from './requirement-report.ts'

/** 原型页属性。 */
export interface PrototypePageProps {
  readonly t: Translate
  /** 作用域会话号；没有项目时为 null，页面只画空态。 */
  readonly scopeSessionId: string | null
  /** 现有需求编号，按新到旧排列；打开协作修改时需要一个需求作为上下文。 */
  readonly requirementIds: readonly string[]
  /** 投影里的需求列表，用于多需求汇总重新生成与增量补充。 */
  readonly requirements?: readonly RequirementDocRow[] | undefined
  /** 会话列表，用于感知后台生成会话完成并自动刷新画布。 */
  readonly sessions?: readonly SessionSummary[] | undefined
  /** 后台发起一条 maniu-prototype 会话。 */
  readonly onStartSession?: ((
    prompt: string,
    agentPreset?: string,
  ) => Promise<{ readonly ok: boolean; readonly message: string; readonly sessionId?: string }>) | undefined
  /** 跳转到指定会话查看生成过程。 */
  readonly onOpenSession?: ((sessionId: string) => void) | undefined
  /** 从需求详情带来的上下文；缺省用最新一条需求。 */
  readonly initialRequirementId?: string | undefined
  /** 当前页面是否处于可见态；从其它页面切回时刷新一次。 */
  readonly visible?: boolean | undefined
  /** 跳到需求页新建或查看需求。 */
  readonly onOpenRequirements: () => void
  /** 一元调用注入点；缺省走宿主 preload。 */
  readonly call?: UnaryCall | undefined
}

type RegenMode = 'all' | 'single' | 'incremental'

/** 重新生成弹窗里可展开的配置行。 */
type RegenRow = 'mode' | 'user' | 'admin' | 'fit'

/** 一端的可编辑配置；场景与素材库互相独立，参考网址只在提交时抓摘要。 */
interface PortalDraft {
  readonly libraryId: string
  readonly sceneId: PrototypeSceneId
  readonly referenceUrl: string
}

/** 手机预览的四种常见比例。 */
const PHONE_RATIOS = [
  { id: 'small', width: 375, height: 667, labelKey: 'prototypePage.ratioSmall' },
  { id: 'standard', width: 390, height: 844, labelKey: 'prototypePage.ratioStandard' },
  { id: 'large', width: 430, height: 932, labelKey: 'prototypePage.ratioLarge' },
  { id: 'tall', width: 360, height: 800, labelKey: 'prototypePage.ratioTall' },
] as const satisfies readonly { readonly id: string; readonly width: number; readonly height: number; readonly labelKey: MessageKey }[]

type PhoneRatioId = (typeof PHONE_RATIOS)[number]['id']

function requirementStateLabel(state: RequirementDocRow['state'], t: Translate): string {
  if (state === 'confirmed') return t('prototypePage.regenStateConfirmed')
  if (state === 'released') return t('prototypePage.regenStateReleased')
  return t('prototypePage.regenStateDraft')
}

function livePhaseText(feed: OpLiveFeed | undefined, t: Translate): string {
  if (feed === undefined || feed.phase === 'connecting') return t('prototypePage.regenPhaseConnecting')
  if (feed.phase === 'thinking') return t('prototypePage.regenPhaseThinking')
  if (feed.phase === 'streaming') return t('prototypePage.regenPhaseStreaming')
  if (feed.phase === 'retrying') return t('prototypePage.regenPhaseRetrying', { attempt: feed.retryAttempt ?? 1 })
  if (feed.phase === 'tool-streaming' || feed.phase === 'tool-running') {
    const tool = feed.toolName ?? 'prototype_stage'
    if (feed.toolChars !== undefined && feed.toolChars > 0) {
      return t('prototypePage.regenPhaseToolChars', { tool, chars: feed.toolChars })
    }
    return t('prototypePage.regenPhaseTool', { tool })
  }
  return t('prototypePage.regenBanner')
}

type VersionSelection =
  | { readonly kind: 'staged' }
  | { readonly kind: 'committed' }
  | { readonly kind: 'snapshot'; readonly snapshotId: string }

/** 页面持有的原型生成浮卡；状态随生成会话结束与暂存落盘推进。 */
interface PrototypeRegenCard {
  readonly sessionId: string
  readonly status: 'running' | 'done' | 'failed'
  readonly minimized: boolean
}

function formatLocalTimestamp(iso: string): string {
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) return formatTimestamp(iso)
  const d = new Date(ms)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function defaultSelectionOf(
  view: PrototypeStagedView | null,
  snapshots: readonly PrototypeSnapshotMeta[],
): VersionSelection | null {
  if (view?.staged !== null && view?.staged !== undefined) return { kind: 'staged' }
  if (view?.committedHtml !== null && view?.committedHtml !== undefined) return { kind: 'committed' }
  const first = snapshots[0]
  return first === undefined ? null : { kind: 'snapshot', snapshotId: first.snapshotId }
}

function isSelectionValid(
  selection: VersionSelection | null,
  view: PrototypeStagedView | null,
  snapshots: readonly PrototypeSnapshotMeta[],
): boolean {
  if (selection === null) return false
  if (selection.kind === 'staged') return view?.staged !== null && view?.staged !== undefined
  if (selection.kind === 'committed') return view?.committedHtml !== null && view?.committedHtml !== undefined
  return snapshots.some(item => item.snapshotId === selection.snapshotId)
}

/**
 * 跟随根元素类的明暗切换；用户改外观后画布里的原型同步换主题。
 * @returns 当前生效主题。
 */
function useDocumentTheme(): 'light' | 'dark' {
  const read = (): 'light' | 'dark' => (document.documentElement.classList.contains('dark') ? 'dark' : 'light')
  const [theme, setTheme] = useState<'light' | 'dark'>(read)
  useEffect(() => {
    const root = document.documentElement
    const observer = new MutationObserver(() => { setTheme(read()) })
    observer.observe(root, { attributes: true, attributeFilter: ['class', 'data-theme'] })
    return () => { observer.disconnect() }
  }, [])
  return theme
}

function planFor(
  recommendation: PrototypeRecommendation,
  portal: PrototypePortal,
  libraries: readonly PrototypeLibrary[],
): PrototypePortalPlan {
  return recommendation.portals.find(plan => plan.portal === portal)
    ?? portalPlanForScene(recommendation.sceneId, portal, libraries)
}

/**
 * 画出项目级统一活原型页。
 * @param props - 作用域会话、需求上下文与宿主调用。
 * @returns 原型页。
 */
export function PrototypePage(props: PrototypePageProps): JSX.Element {
  const t = props.t
  const scopeSessionId = props.scopeSessionId
  // 默认调用闭包按 props.call 记忆：否则每次渲染都换新函数，load 跟着换身份，effect 会反复重读。
  const invoke = useMemo<UnaryCall>(
    () => props.call ?? ((namespace, method, args) => window.lcoder.call(namespace, method, args)),
    [props.call],
  )
  const [view, setView] = useState<PrototypeStagedView | null>(null)
  const [snapshots, setSnapshots] = useState<readonly PrototypeSnapshotMeta[]>([])
  const [selection, setSelection] = useState<VersionSelection | null>(null)
  const [snapshotCache, setSnapshotCache] = useState<Readonly<Record<string, string>>>({})
  const [snapshotLoading, setSnapshotLoading] = useState(false)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | undefined>(undefined)
  const [warningNotice, setWarningNotice] = useState<string | undefined>(undefined)
  const [regenOpen, setRegenOpen] = useState(false)
  const [regenMode, setRegenMode] = useState<RegenMode>('all')
  const [includeDraft, setIncludeDraft] = useState(true)
  const [targetRequirementId, setTargetRequirementId] = useState('')
  const [extraInstruction, setExtraInstruction] = useState('')
  const [submittingRegen, setSubmittingRegen] = useState(false)
  const [generatingSessionId, setGeneratingSessionId] = useState<string | null>(null)
  const [lastSessionId, setLastSessionId] = useState<string | null>(null)
  const [noticeHasSessionLink, setNoticeHasSessionLink] = useState(false)
  const [opCard, setOpCard] = useState<PrototypeRegenCard | null>(null)
  const sawGeneratingRunningRef = useRef(false)
  const baselineStagedAtRef = useRef<string | null>(null)

  // 画布交互：业务端、预览设备、手机比例与锁定端。
  const [activePortal, setActivePortal] = useState<PrototypePortal>('user')
  const [previewDevice, setPreviewDevice] = useState<'desktop' | 'mobile'>('desktop')
  const [phoneRatioId, setPhoneRatioId] = useState<PhoneRatioId>('standard')
  const [lockedPortal, setLockedPortal] = useState<PrototypePortal | null>(null)
  const theme = useDocumentTheme()
  const frameRef = useRef<HTMLIFrameElement | null>(null)

  // 重新生成弹窗的渐进披露配置。
  const [expandedRow, setExpandedRow] = useState<RegenRow | null>(null)
  const [expandAll, setExpandAll] = useState(false)
  const [portalScope, setPortalScope] = useState<PrototypePortalScope>('both')
  const [genDevice, setGenDevice] = useState<PrototypeDevice>('desktop')
  const [darkTheme, setDarkTheme] = useState(true)
  const [userDraft, setUserDraft] = useState<PortalDraft>({ libraryId: '', sceneId: 'tool', referenceUrl: '' })
  const [adminDraft, setAdminDraft] = useState<PortalDraft>({ libraryId: '', sceneId: 'admin', referenceUrl: '' })

  const liveSessionIds = useMemo(() => {
    const ids: string[] = []
    if (generatingSessionId !== null) ids.push(generatingSessionId)
    if (opCard !== null && opCard.status === 'running' && opCard.sessionId !== generatingSessionId) {
      ids.push(opCard.sessionId)
    }
    return ids
  }, [generatingSessionId, opCard])
  const liveFeeds = useOpLiveFeeds(liveSessionIds)
  const activeFeed = generatingSessionId === null ? undefined : liveFeeds[generatingSessionId]
  const libraryState = usePrototypeLibraryState()
  const libraryName = useCallback((libraryId: string): string => {
    const library = resolvePrototypeLibrary(libraryId, libraryState)
    return resolveLibraryCopy(library, t).name
  }, [libraryState, t])
  const regenOverlay = useOverlayState({
    isOpen: regenOpen,
    onOpenChange: (open) => {
      if (submittingRegen) return
      setRegenOpen(open)
    },
  })

  /**
   * 读项目级暂存视图与历史快照；快照读取失败不挡预览。
   * @param preferStaged - 为 true 且存在待确认修改时强制切换到待确认修改视图。
   * @returns 最新暂存视图。
   */
  const load = useCallback(async (preferStaged = false): Promise<PrototypeStagedView | null> => {
    if (scopeSessionId === null) {
      setView(null)
      setSnapshots([])
      setSelection(null)
      return null
    }
    setLoading(true)
    setError(null)
    let nextView: PrototypeStagedView | null = null
    try {
      nextView = await getStagedPrototype(scopeSessionId, undefined, invoke)
      setView(nextView)
    } catch (cause: unknown) {
      setError(causeText(cause))
    } finally {
      setLoading(false)
    }
    let nextSnapshots: readonly PrototypeSnapshotMeta[] = []
    try {
      nextSnapshots = await listPrototypeSnapshots(scopeSessionId, undefined, invoke)
      setSnapshots(nextSnapshots)
    } catch {
      setSnapshots([])
    }
    if (nextView !== null) {
      if (preferStaged && nextView.staged !== null) {
        setSelection({ kind: 'staged' })
      } else {
        setSelection(current => (
          isSelectionValid(current, nextView, nextSnapshots)
            ? current
            : defaultSelectionOf(nextView, nextSnapshots)
        ))
      }
    }
    return nextView
  }, [invoke, scopeSessionId])

  useEffect(() => {
    setSnapshotCache({})
    void load()
  }, [load])

  useEffect(() => {
    if (props.visible === true) void load()
  }, [load, props.visible])

  // 独立协作窗提交/放弃后切回主窗时自动刷新。
  useEffect(() => {
    const refresh = (): void => { void load() }
    window.addEventListener('focus', refresh)
    return () => { window.removeEventListener('focus', refresh) }
  }, [load])

  const staged = view?.staged ?? null
  const committedHtml = view?.committedHtml ?? null
  const hasPrototype = staged !== null || committedHtml !== null
  const studioRequirementId = props.initialRequirementId ?? props.requirementIds[0]
  const activeSelection = selection ?? defaultSelectionOf(view, snapshots)

  const openStudio = async (): Promise<void> => {
    const html = staged?.html ?? committedHtml
    if (html === null || studioRequirementId === undefined) return
    setNotice(undefined)
    try {
      await openStudioWindow({
        requirementId: studioRequirementId,
        ...(scopeSessionId === null ? {} : { sessionId: scopeSessionId }),
        html,
        beforeHtml: committedHtml ?? html,
      })
    } catch (cause: unknown) {
      setNotice(t('prototypePage.openFailed', { detail: causeText(cause) }))
    }
  }

  const selectVersion = async (next: VersionSelection): Promise<void> => {
    setSelection(next)
    setNotice(undefined)
    if (next.kind !== 'snapshot' || scopeSessionId === null) return
    if (snapshotCache[next.snapshotId] !== undefined) return
    setSnapshotLoading(true)
    setError(null)
    try {
      const value = await getPrototypeSnapshot(scopeSessionId, undefined, next.snapshotId, invoke)
      setSnapshotCache(current => ({ ...current, [next.snapshotId]: value.html }))
    } catch (cause: unknown) {
      setError(causeText(cause))
    } finally {
      setSnapshotLoading(false)
    }
  }

  const commitStaged = async (): Promise<void> => {
    if (scopeSessionId === null || busy) return
    setBusy(true)
    setError(null)
    setNotice(undefined)
    try {
      await commitStagedPrototype({ sessionId: scopeSessionId }, invoke)
      setSelection({ kind: 'committed' })
      setNotice(t('prototypePage.committed'))
      await load()
    } catch (cause: unknown) {
      setError(causeText(cause))
    } finally {
      setBusy(false)
    }
  }

  const discardStaged = async (): Promise<void> => {
    if (scopeSessionId === null || busy) return
    setBusy(true)
    setError(null)
    setNotice(undefined)
    try {
      await discardStagedPrototype(scopeSessionId, undefined, invoke)
      setSelection({ kind: 'committed' })
      setNotice(t('prototypePage.discarded'))
      await load()
    } catch (cause: unknown) {
      setError(causeText(cause))
    } finally {
      setBusy(false)
    }
  }

  const restore = async (snapshotId: string): Promise<void> => {
    if (scopeSessionId === null || busy) return
    setBusy(true)
    setError(null)
    setNotice(undefined)
    try {
      const restored = await restorePrototypeSnapshot(scopeSessionId, undefined, snapshotId, invoke)
      setView(current => current === null ? current : { ...current, committedHtml: restored.html })
      setSelection({ kind: 'committed' })
      setNotice(t('prototypePage.restored', { at: formatLocalTimestamp(restored.restoredAt) }))
      await load()
    } catch (cause: unknown) {
      setError(causeText(cause))
    } finally {
      setBusy(false)
    }
  }

  const activeRequirements = useMemo(
    () => (props.requirements ?? []).filter(row => row.state !== 'closed'),
    [props.requirements],
  )
  const allModeRequirements = useMemo(
    () => (includeDraft
      ? activeRequirements
      : activeRequirements.filter(row => row.state === 'confirmed' || row.state === 'released')),
    [activeRequirements, includeDraft],
  )
  const selectedTargetRequirement = useMemo(
    () => activeRequirements.find(row => row.id === targetRequirementId) ?? activeRequirements[0],
    [activeRequirements, targetRequirementId],
  )
  const canStartGenerate = props.onStartSession !== undefined && activeRequirements.length > 0
  const isGenerating = generatingSessionId !== null
  const recommendation = useMemo<PrototypeRecommendation>(
    () => recommendPrototype({
      requirements: activeRequirements.map(row => ({ title: row.title ?? row.id, text: row.text })),
      libraries: libraryState.libraries,
    }),
    [activeRequirements, libraryState.libraries],
  )

  const finishGenerating = useCallback(async (turnEnd?: OpLiveFeed['turnEnd']): Promise<void> => {
    sawGeneratingRunningRef.current = false
    setGeneratingSessionId(null)
    const nextView = await load(true)
    const hasNewStaged = nextView?.staged !== null && nextView?.staged !== undefined
      && nextView.staged.createdAt !== baselineStagedAtRef.current
    setOpCard(current => current === null ? current : { ...current, status: hasNewStaged ? 'done' : 'failed' })
    if (hasNewStaged) {
      setNoticeHasSessionLink(false)
      setNotice(t('prototypePage.regenFinished'))
      return
    }
    setNoticeHasSessionLink(true)
    if (turnEnd?.kind === 'error') {
      setNotice(t('prototypePage.regenStartFailed', { detail: turnEnd.message }))
      return
    }
    if (turnEnd?.kind === 'max-tokens') {
      setNotice(t('prototypePage.regenTruncated'))
      return
    }
    setNotice(t('prototypePage.regenNoResult'))
  }, [load, t])

  useEffect(() => {
    if (generatingSessionId === null || activeFeed?.turnEnd === undefined) return
    void finishGenerating(activeFeed.turnEnd)
  }, [activeFeed?.turnEnd, finishGenerating, generatingSessionId])

  useEffect(() => {
    if (generatingSessionId === null || props.sessions === undefined) return
    const session = props.sessions.find(item => item.sessionId === generatingSessionId)
    if (session?.running === true) {
      sawGeneratingRunningRef.current = true
      return
    }
    if (sawGeneratingRunningRef.current) {
      void finishGenerating(activeFeed?.turnEnd)
    }
  }, [activeFeed?.turnEnd, finishGenerating, generatingSessionId, props.sessions])

  // 兜底轮询：即使会话状态推送延迟或漏帧，一旦暂存原型落盘就立即切换预览。
  useEffect(() => {
    if (generatingSessionId === null || scopeSessionId === null) return
    const timer = window.setInterval(() => {
      void getStagedPrototype(scopeSessionId, undefined, invoke).then((nextView) => {
        if (nextView.staged !== null && nextView.staged.createdAt !== baselineStagedAtRef.current) {
          void finishGenerating()
        }
      }).catch(() => {
        // 轮询期间偶发读取失败忽略，等待下一轮或会话结束事件。
      })
    }, 2500)
    return () => { window.clearInterval(timer) }
  }, [finishGenerating, generatingSessionId, invoke, scopeSessionId])

  // 业务端与主题一起推给画布：iframe 重新加载后也会走同一条同步。
  const syncFrame = useCallback((): void => {
    const target = frameRef.current?.contentWindow
    if (target === null || target === undefined) return
    target.postMessage({ type: 'switch-portal', portal: activePortal }, '*')
    target.postMessage({ type: 'set-theme', theme }, '*')
  }, [activePortal, theme])

  useEffect(() => { syncFrame() }, [syncFrame])

  const applyRecommendation = useCallback((next: PrototypeRecommendation): void => {
    const user = planFor(next, 'user', libraryState.libraries)
    const admin = planFor(next, 'admin', libraryState.libraries)
    setUserDraft({ libraryId: user.libraryId, sceneId: user.sceneId, referenceUrl: '' })
    setAdminDraft({ libraryId: admin.libraryId, sceneId: admin.sceneId, referenceUrl: '' })
    setGenDevice(next.portals[0]?.device ?? 'desktop')
    setDarkTheme(true)
    setPortalScope(next.scope)
  }, [libraryState.libraries])

  const toggleRow = (row: RegenRow): void => {
    setExpandAll(false)
    setExpandedRow(current => (current === row ? null : row))
  }

  /** 行是否展开；顶部「自定义配置」一键展开全部行。 */
  const rowOpen = (row: RegenRow): boolean => expandAll || expandedRow === row

  const openRegenModal = (lockCurrent: boolean): void => {
    if (isGenerating || busy || activeRequirements.length === 0) return
    const defaultTarget = (studioRequirementId !== undefined && activeRequirements.some(row => row.id === studioRequirementId))
      ? studioRequirementId
      : activeRequirements[0]?.id ?? ''
    setRegenMode('all')
    setIncludeDraft(true)
    setTargetRequirementId(defaultTarget)
    setExtraInstruction('')
    setWarningNotice(undefined)
    applyRecommendation(recommendation)
    if (lockCurrent) {
      setLockedPortal(activePortal)
      setPortalScope(activePortal)
      setExpandedRow(activePortal)
      setExpandAll(false)
    } else {
      setLockedPortal(null)
      setExpandedRow(null)
      setExpandAll(false)
    }
    setRegenOpen(true)
  }

  /** 弹窗当前生效的单端或双端配置；`single` 表示只生成一端。 */
  const portalConfigs = useCallback((references: Partial<Record<PrototypePortal, string>>): readonly PrototypePortalPromptConfig[] => {
    const configs: PrototypePortalPromptConfig[] = []
    if (portalScope !== 'admin') {
      const reference = references.user
      configs.push({
        portal: portalScope === 'user' ? 'single' : 'user',
        library: resolvePrototypeLibrary(userDraft.libraryId, libraryState),
        scene: t(sceneLabelKey(userDraft.sceneId)),
        ...(reference === undefined ? {} : { referenceText: reference }),
        device: genDevice,
        darkTheme,
      })
    }
    if (portalScope !== 'user') {
      const reference = references.admin
      configs.push({
        portal: 'admin',
        library: resolvePrototypeLibrary(adminDraft.libraryId, libraryState),
        scene: t(sceneLabelKey(adminDraft.sceneId)),
        ...(reference === undefined ? {} : { referenceText: reference }),
        device: genDevice,
        darkTheme,
      })
    }
    return configs
  }, [adminDraft, darkTheme, genDevice, libraryState, portalScope, t, userDraft])

  /** 按当前弹窗选项拼出重新生成提示词；条件不满足时返回 null，不发起任何会话。 */
  const regenPrompt = (references: Partial<Record<PrototypePortal, string>>): string | null => {
    const portals = portalConfigs(references)
    if (regenMode === 'all') {
      if (allModeRequirements.length === 0) return null
      return buildProjectPrototypeRegeneratePrompt({
        mode: 'all',
        requirements: allModeRequirements.map(row => ({
          id: row.id,
          title: row.title ?? row.id,
          state: requirementStateLabel(row.state, t),
          text: row.text,
        })),
        portals,
        extraInstruction,
      })
    }
    if (regenMode === 'single') {
      if (selectedTargetRequirement === undefined) return null
      return buildProjectPrototypeRegeneratePrompt({
        mode: 'single',
        requirement: {
          id: selectedTargetRequirement.id,
          title: selectedTargetRequirement.title ?? selectedTargetRequirement.id,
          state: requirementStateLabel(selectedTargetRequirement.state, t),
          text: selectedTargetRequirement.text,
        },
        portals,
        extraInstruction,
      })
    }
    if (selectedTargetRequirement === undefined || committedHtml === null) return null
    return buildProjectPrototypeRegeneratePrompt({
      mode: 'incremental',
      requirement: {
        id: selectedTargetRequirement.id,
        title: selectedTargetRequirement.title ?? selectedTargetRequirement.id,
        state: requirementStateLabel(selectedTargetRequirement.state, t),
        text: selectedTargetRequirement.text,
      },
      currentHtml: committedHtml,
      portals,
      extraInstruction,
    })
  }

  /** 把各端设计系统包落盘成研发阶段的单一真相源；双端按用户端、管理端顺序写。 */
  const syncDesignSystems = async (): Promise<void> => {
    if (scopeSessionId === null) return
    const targets: readonly { readonly portal: 'default' | PrototypePortal; readonly libraryId: string }[] =
      portalScope === 'both'
        ? [{ portal: 'user', libraryId: userDraft.libraryId }, { portal: 'admin', libraryId: adminDraft.libraryId }]
        : [{
          portal: 'default',
          libraryId: portalScope === 'admin' ? adminDraft.libraryId : userDraft.libraryId,
        }]
    for (const target of targets) {
      const files = buildDesignSystemFiles(resolvePrototypeLibrary(target.libraryId, libraryState))
      await syncDesignSystem({
        sessionId: scopeSessionId,
        portal: target.portal,
        tokensCss: files['tokens.css'],
        baseCss: files['base.css'],
        designSpec: files['DESIGN.md'],
        manifestJson: files['manifest.json'],
      }, invoke)
    }
  }

  /** 抓参考网址的样式摘要；失败只记温和提示，不阻塞生成。 */
  const collectReferences = async (): Promise<{
    readonly references: Partial<Record<PrototypePortal, string>>
    readonly warning: string | undefined
  }> => {
    const references: Partial<Record<PrototypePortal, string>> = {}
    const warnings: string[] = []
    const drafts: readonly { readonly portal: PrototypePortal; readonly url: string }[] = [
      ...(portalScope !== 'admin' ? [{ portal: 'user' as const, url: userDraft.referenceUrl }] : []),
      ...(portalScope !== 'user' ? [{ portal: 'admin' as const, url: adminDraft.referenceUrl }] : []),
    ]
    for (const draft of drafts) {
      const url = draft.url.trim()
      if (url === '') continue
      try {
        references[draft.portal] = styleSummaryText(await prefetchStyle(url, invoke))
      } catch (cause: unknown) {
        warnings.push(causeText(cause))
      }
    }
    return {
      references,
      warning: warnings.length === 0 ? undefined : warnings.join('；'),
    }
  }

  /** 最终提交：抓样式 → 落盘设计系统 → 发起生成会话。 */
  const confirmRegenerate = async (): Promise<void> => {
    if (props.onStartSession === undefined || submittingRegen || isGenerating) return
    setSubmittingRegen(true)
    setError(null)
    setNotice(undefined)
    setWarningNotice(undefined)
    setNoticeHasSessionLink(false)
    try {
      const { references, warning } = await collectReferences()
      const prompt = regenPrompt(references)
      if (prompt === null) return
      try {
        await syncDesignSystems()
      } catch (cause: unknown) {
        setNotice(t('prototypePage.regenSyncFailed', { detail: causeText(cause) }))
        return
      }
      baselineStagedAtRef.current = staged?.createdAt ?? null
      const result = await props.onStartSession(prompt, PROTOTYPE_PRESET_ID)
      if (!result.ok) {
        setNotice(t('prototypePage.regenStartFailed', { detail: result.message }))
        return
      }
      setRegenOpen(false)
      setNotice(t('prototypePage.regenStarted'))
      if (warning !== undefined) {
        setWarningNotice(t('prototypePage.regenPrefetchFailed', { detail: warning }))
      }
      if (result.sessionId !== undefined) {
        sawGeneratingRunningRef.current = false
        setLastSessionId(result.sessionId)
        setGeneratingSessionId(result.sessionId)
        setOpCard({ sessionId: result.sessionId, status: 'running', minimized: false })
      }
    } catch (cause: unknown) {
      setNotice(t('prototypePage.regenStartFailed', { detail: causeText(cause) }))
    } finally {
      setSubmittingRegen(false)
    }
  }

  const activeSnapshot = activeSelection?.kind === 'snapshot'
    ? snapshots.find(item => item.snapshotId === activeSelection.snapshotId)
    : undefined
  const activeHtml = activeSelection?.kind === 'staged'
    ? staged?.html ?? null
    : activeSelection?.kind === 'committed'
      ? committedHtml
      : activeSelection?.kind === 'snapshot'
        ? snapshotCache[activeSelection.snapshotId] ?? null
        : null
  const interactiveHtml = useMemo(
    () => (activeHtml === null ? null : withOfflineInteractiveCsp(activeHtml)),
    [activeHtml],
  )
  const activeBarTitle = activeSelection?.kind === 'staged'
    ? t('prototypePage.versionStaged')
    : activeSelection?.kind === 'committed'
      ? t('prototypePage.versionCommitted')
      : activeSnapshot !== undefined
        ? formatLocalTimestamp(activeSnapshot.createdAt)
        : t('prototypePage.title')
  const phoneRatio = PHONE_RATIOS.find(ratio => ratio.id === phoneRatioId) ?? PHONE_RATIOS[1]
  const stageRef = useRef<HTMLDivElement | null>(null)
  const [phoneScale, setPhoneScale] = useState(1)
  // 手机预览保持所选比例的宽高，按画布可用空间等比缩放，避免在固定高度画布里被裁切。
  useEffect(() => {
    if (previewDevice !== 'mobile') {
      setPhoneScale(1)
      return
    }
    const node = stageRef.current
    if (node === null) return
    const fit = (): void => {
      const availableWidth = node.clientWidth - 48
      const availableHeight = node.clientHeight - 64
      const scale = Math.min(1, availableWidth / phoneRatio.width, availableHeight / phoneRatio.height)
      setPhoneScale(Number.isFinite(scale) && scale > 0 ? scale : 1)
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(node)
    return () => { observer.disconnect() }
  }, [previewDevice, phoneRatio.width, phoneRatio.height])
  const canRegenerate = props.onStartSession !== undefined
  const userMismatch = portalScope === 'user' || portalScope === 'both'
    ? portalMismatch({
      portal: 'user',
      sceneId: userDraft.sceneId,
      libraryId: userDraft.libraryId,
      libraries: libraryState.libraries,
      recommendation,
    })
    : null
  const adminMismatch = portalScope === 'admin' || portalScope === 'both'
    ? portalMismatch({
      portal: 'admin',
      sceneId: adminDraft.sceneId,
      libraryId: adminDraft.libraryId,
      libraries: libraryState.libraries,
      recommendation,
    })
    : null
  const scopeSummaryKey: MessageKey = portalScope === 'both'
    ? 'prototypePage.regenScopeBoth'
    : portalScope === 'user' ? 'prototypePage.regenScopeUser' : 'prototypePage.regenScopeAdmin'
  const modeSummary = regenMode === 'all'
    ? t('prototypePage.regenModeAllTitle')
    : regenMode === 'single'
      ? `${t('prototypePage.regenModeSingleTitle')}${selectedTargetRequirement === undefined ? '' : ` · ${selectedTargetRequirement.id}`}`
      : `${t('prototypePage.regenModeIncrementalTitle')}${selectedTargetRequirement === undefined ? '' : ` · ${selectedTargetRequirement.id}`}`

  /** 一端的推荐摘要行；隐藏范围外的一端。 */
  const portalRow = (
    portal: PrototypePortal,
    draft: PortalDraft,
    mismatch: ReturnType<typeof portalMismatch>,
  ): JSX.Element => {
    const plan = planFor(recommendation, portal, libraryState.libraries)
    const recommended = draft.libraryId === plan.libraryId && draft.sceneId === plan.sceneId
    const fix = mismatch?.fix
    const mismatchText = mismatch === null || fix === undefined
      ? undefined
      : t(mismatch.messageKey, {
        portal: portal === 'user' ? t('prototypePage.portalUser') : t('prototypePage.portalAdmin'),
        scene: t(sceneLabelKey(mismatch.params.scene)),
        library: libraryName(mismatch.params.libraryId),
        suggested: libraryName(mismatch.params.recommendedLibraryId),
      })

    return (
      <>
        <div className="prototype-regen-row" data-testid={`prototype-regen-row-${portal}`}>
          <div className="prototype-regen-row-main">
            <span className="prototype-regen-row-key">
              <span className={`prototype-regen-dot prototype-regen-dot-${portal}`} aria-hidden="true" />
              {portal === 'user' ? t('prototypePage.regenRowUser') : t('prototypePage.regenRowAdmin')}
              {recommended && <span className="prototype-regen-rec">{t('prototypePage.regenRecommended')}</span>}
            </span>
            <span className="prototype-regen-row-value" data-testid={`prototype-regen-value-${portal}`}>
              {t('prototypePage.regenLibraryRowValue', {
                scene: t(sceneLabelKey(draft.sceneId)),
                library: libraryName(draft.libraryId),
              })}
            </span>
          </div>
          <Button
            isIconOnly
            size="sm"
            variant={rowOpen(portal) ? 'secondary' : 'ghost'}
            data-testid={`prototype-regen-edit-${portal}`}
            aria-label={t('prototypePage.regenEditRow', {
              row: portal === 'user' ? t('prototypePage.regenRowUser') : t('prototypePage.regenRowAdmin'),
            })}
            aria-expanded={rowOpen(portal)}
            onPress={() => { toggleRow(portal) }}
          >
            <PencilLine size={15} aria-hidden="true" />
          </Button>
        </div>
        {rowOpen(portal) && (
          <div className="prototype-regen-editor" data-testid={`prototype-regen-editor-${portal}`}>
            <div className="prototype-regen-field">
              <span className="prototype-regen-label">{t('prototypePage.regenLibraryLabel')}</span>
              <Select
                className="prototype-regen-select"
                data-testid={`prototype-regen-library-${portal}`}
                value={draft.libraryId}
                aria-label={t('prototypePage.regenLibraryLabel')}
                onChange={(key) => {
                  if (typeof key !== 'string') return
                  const patch = { ...draft, libraryId: key }
                  if (portal === 'user') setUserDraft(patch)
                  else setAdminDraft(patch)
                }}
              >
                <Select.Trigger><Select.Value /><Select.Indicator /></Select.Trigger>
                <Select.Popover>
                  <ListBox>
                    {libraryState.libraries.map(library => (
                      <ListBox.Item key={library.id} id={library.id} textValue={resolveLibraryCopy(library, t).name}>
                        {resolveLibraryCopy(library, t).name}
                      </ListBox.Item>
                    ))}
                  </ListBox>
                </Select.Popover>
              </Select>
            </div>
            <div className="prototype-regen-field">
              <span className="prototype-regen-label">{t('prototypePage.regenSceneLabel')}</span>
              <div className="prototype-regen-chips" role="group" aria-label={t('prototypePage.regenSceneLabel')}>
                {PROTOTYPE_SCENE_RULES.map((rule) => {
                  const active = draft.sceneId === rule.id
                  return (
                    <button
                      key={rule.id}
                      type="button"
                      className="prototype-regen-chip"
                      data-testid={`prototype-regen-scene-${portal}-${rule.id}`}
                      data-selected={active ? 'true' : 'false'}
                      aria-pressed={active}
                      onClick={() => {
                        const patch = { ...draft, sceneId: rule.id }
                        if (portal === 'user') setUserDraft(patch)
                        else setAdminDraft(patch)
                      }}
                    >
                      <Chip size="sm" variant="soft" {...(active ? { color: 'accent' as const } : {})}>
                        {t(rule.labelKey)}
                      </Chip>
                    </button>
                  )
                })}
              </div>
            </div>
            <Input
              variant="secondary"
              data-testid={`prototype-regen-reference-${portal}`}
              value={draft.referenceUrl}
              aria-label={t('prototypePage.regenReferenceLabel')}
              placeholder={t('prototypePage.regenReferencePlaceholder')}
              onChange={(event) => {
                const patch = { ...draft, referenceUrl: event.target.value }
                if (portal === 'user') setUserDraft(patch)
                else setAdminDraft(patch)
              }}
            />
            {mismatchText !== undefined && fix !== undefined && (
              <div className="prototype-regen-mismatch" data-testid={`prototype-regen-mismatch-${portal}`}>
                <span>{mismatchText}</span>
                <Button
                  size="sm"
                  variant="ghost"
                  data-testid={`prototype-regen-adopt-${portal}`}
                  onPress={() => {
                    const patch = { ...draft, libraryId: fix.libraryId, sceneId: fix.sceneId }
                    if (portal === 'user') setUserDraft(patch)
                    else setAdminDraft(patch)
                  }}
                >
                  {t('prototypePage.regenAdoptRecommendation')}
                </Button>
              </div>
            )}
          </div>
        )}
      </>
    )
  }

  return (
    <section className="page prototype-page" data-testid="page-prototype">
      <header className="page-head prototype-page-head">
        <h2>{t('prototypePage.title')}</h2>
      </header>

      {error !== null && (
        <p className="problem" data-testid="prototype-page-error">{t('prototypePage.error', { detail: error })}</p>
      )}
      {generatingSessionId !== null && (
        <div className="prototype-generating-bar" data-testid="prototype-generating-bar" role="status">
          <span className="prototype-generating-bar-main">
            <Loader2 className="prototype-spin" size={15} aria-hidden="true" />
            <span className="prototype-generating-text">
              <span>{livePhaseText(activeFeed, t)}</span>
              {activeFeed !== undefined && activeFeed.snippet.trim() !== '' && (
                <span className="prototype-generating-snippet" data-testid="prototype-generating-snippet">
                  {activeFeed.snippet}
                </span>
              )}
            </span>
          </span>
          {props.onOpenSession !== undefined && (
            <Button
              size="sm"
              variant="ghost"
              data-testid="prototype-generating-view-session"
              onPress={() => { props.onOpenSession?.(generatingSessionId) }}
            >
              {t('prototypePage.regenViewSession')}
            </Button>
          )}
        </div>
      )}
      {!isGenerating && notice !== undefined && (
        <div className="prototype-generating-bar" data-testid="prototype-page-notice-row">
          <p className="detail-note" data-testid="prototype-page-notice">{notice}</p>
          {noticeHasSessionLink && props.onOpenSession !== undefined && lastSessionId !== null && (
            <Button
              size="sm"
              variant="ghost"
              data-testid="prototype-no-result-view-session"
              onPress={() => { props.onOpenSession?.(lastSessionId) }}
            >
              {t('prototypePage.regenViewSession')}
            </Button>
          )}
        </div>
      )}
      {warningNotice !== undefined && (
        <div className="prototype-generating-bar" data-testid="prototype-page-warning" role="status">
          <p className="detail-note">{warningNotice}</p>
          <Button
            size="sm"
            variant="ghost"
            data-testid="prototype-warning-dismiss"
            onPress={() => { setWarningNotice(undefined) }}
          >
            {t('prototypePage.regenWarningDismiss')}
          </Button>
        </div>
      )}

      {!hasPrototype
        ? (
          <div className="prototype-page-empty-wrap">
            {loading
              ? <p className="empty" data-testid="prototype-page-loading">{t('prototypePage.loading')}</p>
              : (
                <div className="info-card prototype-page-empty" data-testid="prototype-page-empty">
                  <p>{t('prototypePage.empty')}</p>
                  <div className="prototype-page-empty-actions">
                    {canStartGenerate && (
                      <Button
                        size="sm"
                        variant="primary"
                        {...(isGenerating ? { className: 'prototype-regen-btn-loading' } : {})}
                        data-testid="prototype-page-empty-generate"
                        isDisabled={isGenerating || busy}
                        onPress={() => { openRegenModal(false) }}
                      >
                        {isGenerating && <Loader2 className="prototype-spin" size={14} aria-hidden="true" />}
                        <span>{isGenerating ? t('prototypePage.actionRegenerateRunning') : t('prototypePage.emptyGenerate')}</span>
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant={canStartGenerate ? 'secondary' : 'primary'}
                      data-testid="prototype-page-empty-action"
                      onPress={props.onOpenRequirements}
                    >
                      {t('prototypePage.emptyAction')}
                    </Button>
                  </div>
                </div>
              )}
          </div>
        )
        : (
          <div className="prototype-page-workspace" data-testid="prototype-page-workspace">
            <aside className="info-card prototype-version-list" data-testid="prototype-version-list" aria-label={t('prototypePage.versionsAria')}>
              <div className="prototype-version-primary">
                {staged !== null && (
                  <button
                    type="button"
                    className={`prototype-version-item${activeSelection?.kind === 'staged' ? ' prototype-version-item-active' : ''}`}
                    data-testid="prototype-version-staged"
                    aria-current={activeSelection?.kind === 'staged' ? 'true' : undefined}
                    onClick={() => { void selectVersion({ kind: 'staged' }) }}
                  >
                    <span className="prototype-version-dot" aria-hidden="true" />
                    <span className="prototype-version-label">{t('prototypePage.versionStaged')}</span>
                  </button>
                )}
                {committedHtml !== null && (
                  <button
                    type="button"
                    className={`prototype-version-item${activeSelection?.kind === 'committed' ? ' prototype-version-item-active' : ''}`}
                    data-testid="prototype-version-committed"
                    aria-current={activeSelection?.kind === 'committed' ? 'true' : undefined}
                    onClick={() => { void selectVersion({ kind: 'committed' }) }}
                  >
                    <span className="prototype-version-label">{t('prototypePage.versionCommitted')}</span>
                  </button>
                )}
              </div>

              <div className="prototype-version-history">
                <h4 className="prototype-version-heading">{t('prototypePage.historyHeading')}</h4>
                {snapshots.length === 0
                  ? <p className="prototype-version-empty" data-testid="prototype-version-history-empty">{t('prototypePage.historyEmptyHint')}</p>
                  : (
                    <ul className="prototype-version-snapshots">
                      {snapshots.map((snapshot) => {
                        const isActive = activeSelection?.kind === 'snapshot' && activeSelection.snapshotId === snapshot.snapshotId
                        return (
                          <li key={snapshot.snapshotId}>
                            <button
                              type="button"
                              className={`prototype-version-item${isActive ? ' prototype-version-item-active' : ''}`}
                              data-testid="prototype-version-snapshot"
                              data-snapshot-id={snapshot.snapshotId}
                              aria-current={isActive ? 'true' : undefined}
                              onClick={() => { void selectVersion({ kind: 'snapshot', snapshotId: snapshot.snapshotId }) }}
                            >
                              <span className="mono prototype-version-time">{formatLocalTimestamp(snapshot.createdAt)}</span>
                            </button>
                          </li>
                        )
                      })}
                    </ul>
                  )}
              </div>
            </aside>

            <div className="info-card prototype-canvas" data-testid="prototype-page-preview">
              <div className="prototype-canvas-bar" data-testid="prototype-canvas-bar">
                <strong className="prototype-canvas-title" data-testid="prototype-canvas-title">{activeBarTitle}</strong>
                <div className="prototype-canvas-center">
                  <div className="prototype-seg" role="group" aria-label={t('prototypePage.portalSwitchAria')}>
                    <Button
                      size="sm"
                      variant={activePortal === 'user' ? 'primary' : 'ghost'}
                      data-testid="prototype-portal-user"
                      aria-pressed={activePortal === 'user'}
                      onPress={() => { setActivePortal('user') }}
                    >
                      {t('prototypePage.portalUser')}
                    </Button>
                    <Button
                      size="sm"
                      variant={activePortal === 'admin' ? 'primary' : 'ghost'}
                      data-testid="prototype-portal-admin"
                      aria-pressed={activePortal === 'admin'}
                      onPress={() => { setActivePortal('admin') }}
                    >
                      {t('prototypePage.portalAdmin')}
                    </Button>
                  </div>
                  <div className="prototype-seg" role="group" aria-label={t('prototypePage.deviceSwitchAria')}>
                    <Button
                      size="sm"
                      variant={previewDevice === 'desktop' ? 'secondary' : 'ghost'}
                      data-testid="prototype-device-desktop"
                      aria-pressed={previewDevice === 'desktop'}
                      onPress={() => { setPreviewDevice('desktop') }}
                    >
                      <Monitor size={14} aria-hidden="true" />
                      {t('prototypePage.deviceDesktop')}
                    </Button>
                    <Button
                      size="sm"
                      variant={previewDevice === 'mobile' ? 'secondary' : 'ghost'}
                      data-testid="prototype-device-mobile"
                      aria-pressed={previewDevice === 'mobile'}
                      onPress={() => { setPreviewDevice('mobile') }}
                    >
                      <Smartphone size={14} aria-hidden="true" />
                      {t('prototypePage.deviceMobile')}
                    </Button>
                  </div>
                  {previewDevice === 'mobile' && (
                    <Select
                      className="prototype-ratio-select"
                      data-testid="prototype-phone-ratio"
                      value={phoneRatioId}
                      aria-label={t('prototypePage.ratioLabel')}
                      onChange={(key) => {
                        if (typeof key !== 'string') return
                        const next = PHONE_RATIOS.find(ratio => ratio.id === key)
                        if (next !== undefined) setPhoneRatioId(next.id)
                      }}
                    >
                      <Select.Trigger><Select.Value /><Select.Indicator /></Select.Trigger>
                      <Select.Popover>
                        <ListBox>
                          {PHONE_RATIOS.map(ratio => (
                            <ListBox.Item key={ratio.id} id={ratio.id} textValue={t(ratio.labelKey)}>
                              {t(ratio.labelKey)}
                            </ListBox.Item>
                          ))}
                        </ListBox>
                      </Select.Popover>
                    </Select>
                  )}
                </div>
                <div className="prototype-canvas-actions">
                  {activeSelection?.kind === 'staged' && (
                    <>
                      <Button
                        size="sm"
                        variant="secondary"
                        data-testid="prototype-action-continue"
                        isDisabled={busy || studioRequirementId === undefined}
                        onPress={() => { void openStudio() }}
                      >
                        {t('prototypePage.actionContinue')}
                      </Button>
                      <Button
                        size="sm"
                        variant="primary"
                        data-testid="prototype-action-commit"
                        isDisabled={busy || scopeSessionId === null}
                        onPress={() => { void commitStaged() }}
                      >
                        {t('prototypePage.actionCommit')}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        data-testid="prototype-action-discard"
                        isDisabled={busy || scopeSessionId === null}
                        onPress={() => { void discardStaged() }}
                      >
                        {t('prototypePage.actionDiscard')}
                      </Button>
                    </>
                  )}
                  {staged !== null && (activeSelection?.kind === 'committed' || (activeSelection?.kind === 'snapshot' && activeSnapshot !== undefined)) && (
                    <>
                      <span className="prototype-canvas-hint" data-testid="prototype-pending-hint">
                        {t('prototypePage.pendingHint')}
                      </span>
                      <Button
                        size="sm"
                        variant="secondary"
                        data-testid="prototype-action-go-pending"
                        isDisabled={busy}
                        onPress={() => { void selectVersion({ kind: 'staged' }) }}
                      >
                        {t('prototypePage.actionGoPending')}
                      </Button>
                    </>
                  )}
                  {staged === null && activeSelection?.kind === 'committed' && (
                    <>
                      {canRegenerate && (
                        <>
                          <Button
                            size="sm"
                            variant="ghost"
                            data-testid="prototype-action-regenerate-current"
                            isDisabled={busy || isGenerating || activeRequirements.length === 0}
                            onPress={() => { openRegenModal(true) }}
                          >
                            {t('prototypePage.actionRegenerateCurrent')}
                          </Button>
                          <Button
                            size="sm"
                            variant="secondary"
                            {...(isGenerating ? { className: 'prototype-regen-btn-loading' } : {})}
                            data-testid="prototype-action-regenerate"
                            isDisabled={busy || isGenerating || activeRequirements.length === 0}
                            onPress={() => { openRegenModal(false) }}
                          >
                            {isGenerating && <Loader2 className="prototype-spin" size={14} aria-hidden="true" />}
                            <span>{isGenerating ? t('prototypePage.actionRegenerateRunning') : t('prototypePage.actionRegenerate')}</span>
                          </Button>
                        </>
                      )}
                      <Button
                        size="sm"
                        variant="primary"
                        data-testid="prototype-action-edit"
                        isDisabled={busy || isGenerating || studioRequirementId === undefined}
                        onPress={() => { void openStudio() }}
                      >
                        {t('prototypePage.actionEdit')}
                      </Button>
                    </>
                  )}
                  {staged === null && activeSelection?.kind === 'snapshot' && activeSnapshot !== undefined && (
                    <Button
                      size="sm"
                      variant="primary"
                      data-testid="prototype-action-restore"
                      isDisabled={busy || scopeSessionId === null}
                      onPress={() => { void restore(activeSnapshot.snapshotId) }}
                    >
                      {t('prototypePage.actionRestore')}
                    </Button>
                  )}
                </div>
              </div>

              <div ref={stageRef} className={`prototype-canvas-stage${previewDevice === 'mobile' ? ' prototype-canvas-stage-mobile' : ''}`}>
                {snapshotLoading && activeHtml === null
                  ? <p className="empty prototype-canvas-loading" data-testid="prototype-snapshot-loading">{t('prototypePage.snapshotLoading')}</p>
                  : interactiveHtml !== null
                    ? (
                      <div
                        className="prototype-phone-scale"
                        style={previewDevice === 'mobile'
                          ? {
                            flex: '0 0 auto',
                            width: `${String(phoneRatio.width * phoneScale)}px`,
                            height: `${String(phoneRatio.height * phoneScale)}px`,
                          }
                          : undefined}
                      >
                        <div
                          className={`prototype-phone-frame${previewDevice === 'mobile' ? ' prototype-phone-frame-mobile' : ''}`}
                          data-testid="prototype-phone-frame"
                          style={previewDevice === 'mobile'
                            ? {
                              flex: '0 0 auto',
                              width: `${String(phoneRatio.width)}px`,
                              height: `${String(phoneRatio.height)}px`,
                              transform: `scale(${String(phoneScale)})`,
                              transformOrigin: 'top left',
                            }
                            : undefined}
                        >
                          {previewDevice === 'mobile' && (
                            <div className="prototype-phone-chrome" aria-hidden="true">
                              <span>9:41</span>
                              <span className="prototype-phone-notch" />
                              <span>{t('prototypePage.phoneStatus')}</span>
                            </div>
                          )}
                          <iframe
                            ref={frameRef}
                            title={t('prototypePage.title')}
                            className="prototype-frame prototype-page-frame"
                            data-testid="prototype-page-iframe"
                            sandbox={PROTOTYPE_INTERACTIVE_SANDBOX}
                            srcDoc={interactiveHtml}
                            onLoad={syncFrame}
                          />
                          {previewDevice === 'mobile' && (
                            <div className="prototype-phone-home" aria-hidden="true">
                              <span />
                            </div>
                          )}
                        </div>
                      </div>
                    )
                    : null}
                {previewDevice === 'mobile' && (
                  <span className="prototype-phone-caption" data-testid="prototype-phone-caption">
                    {t(phoneRatio.labelKey)}
                  </span>
                )}
              </div>
            </div>
          </div>
        )}

      <Modal.Root state={regenOverlay}>
        <Modal.Backdrop isDismissable={!submittingRegen} variant="transparent" className="glass-modal-backdrop">
          <Modal.Container placement="center" size="md" className="glass-modal">
            <Modal.Dialog className="glass-modal-panel prototype-regen-modal-panel" data-testid="prototype-regen-modal">
              <Modal.Header>
                <Modal.Heading>
                  {lockedPortal !== null
                    ? t('prototypePage.regenModalTitleCurrent', {
                      portal: lockedPortal === 'user' ? t('prototypePage.portalUser') : t('prototypePage.portalAdmin'),
                    })
                    : committedHtml === null
                      ? t('prototypePage.regenModalTitleCreate')
                      : t('prototypePage.regenModalTitle')}
                </Modal.Heading>
                <div className="prototype-regen-head-actions">
                  <Button
                    isIconOnly
                    size="sm"
                    variant={expandAll || expandedRow !== null ? 'secondary' : 'ghost'}
                    data-testid="prototype-regen-expand"
                    aria-label={t('prototypePage.regenExpandAll')}
                    aria-expanded={expandAll}
                    onPress={() => {
                      setExpandAll(current => !current)
                      setExpandedRow(null)
                    }}
                  >
                    <SlidersHorizontal size={15} aria-hidden="true" />
                  </Button>
                  <Modal.CloseTrigger data-testid="prototype-regen-close" aria-label={t('prototypePage.regenCloseAria')} />
                </div>
              </Modal.Header>
              <Modal.Body>
                <div className="prototype-regen-form">
                  <div className="prototype-regen-summary" data-testid="prototype-regen-summary">
                    <div className="prototype-regen-row" data-testid="prototype-regen-row-mode">
                      <div className="prototype-regen-row-main">
                        <span className="prototype-regen-row-key">{t('prototypePage.regenModeLabel')}</span>
                        <span className="prototype-regen-row-value" data-testid="prototype-regen-value-mode">{modeSummary}</span>
                      </div>
                      <Button
                        isIconOnly
                        size="sm"
                        variant={rowOpen('mode') ? 'secondary' : 'ghost'}
                        data-testid="prototype-regen-edit-mode"
                        aria-label={t('prototypePage.regenEditRow', { row: t('prototypePage.regenModeLabel') })}
                        aria-expanded={rowOpen('mode')}
                        onPress={() => { toggleRow('mode') }}
                      >
                        <PencilLine size={15} aria-hidden="true" />
                      </Button>
                    </div>
                    {rowOpen('mode') && (
                      <div className="prototype-regen-editor" data-testid="prototype-regen-editor-mode">
                        <div className="prototype-regen-modes" role="radiogroup" aria-label={t('prototypePage.regenModeLabel')}>
                          <button
                            type="button"
                            role="radio"
                            aria-checked={regenMode === 'all'}
                            data-selected={regenMode === 'all' ? 'true' : 'false'}
                            data-testid="prototype-regen-mode-all"
                            className="prototype-regen-mode"
                            onClick={() => { setRegenMode('all') }}
                          >
                            <span className="prototype-regen-mode-title">{t('prototypePage.regenModeAllTitle')}</span>
                            <span className="prototype-regen-mode-desc">{t('prototypePage.regenModeAllDesc')}</span>
                          </button>
                          <button
                            type="button"
                            role="radio"
                            aria-checked={regenMode === 'single'}
                            data-selected={regenMode === 'single' ? 'true' : 'false'}
                            data-testid="prototype-regen-mode-single"
                            className="prototype-regen-mode"
                            onClick={() => { setRegenMode('single') }}
                          >
                            <span className="prototype-regen-mode-title">{t('prototypePage.regenModeSingleTitle')}</span>
                            <span className="prototype-regen-mode-desc">{t('prototypePage.regenModeSingleDesc')}</span>
                          </button>
                          {committedHtml !== null && (
                            <button
                              type="button"
                              role="radio"
                              aria-checked={regenMode === 'incremental'}
                              data-selected={regenMode === 'incremental' ? 'true' : 'false'}
                              data-testid="prototype-regen-mode-incremental"
                              className="prototype-regen-mode"
                              onClick={() => { setRegenMode('incremental') }}
                            >
                              <span className="prototype-regen-mode-title">{t('prototypePage.regenModeIncrementalTitle')}</span>
                              <span className="prototype-regen-mode-desc">{t('prototypePage.regenModeIncrementalDesc')}</span>
                            </button>
                          )}
                        </div>
                        {regenMode === 'all' && (
                          <div className="prototype-regen-field" data-testid="prototype-regen-all-options">
                            <label className="prototype-regen-check">
                              <input
                                type="checkbox"
                                data-testid="prototype-regen-include-draft"
                                checked={includeDraft}
                                onChange={(event) => { setIncludeDraft(event.target.checked) }}
                              />
                              <span>{t('prototypePage.regenIncludeDraft')}</span>
                            </label>
                            {allModeRequirements.length > 0
                              ? (
                                <p className="detail-note" data-testid="prototype-regen-matched">
                                  {t('prototypePage.regenAllMatched', {
                                    count: allModeRequirements.length,
                                    ids: allModeRequirements.map(row => row.id).join(', '),
                                  })}
                                </p>
                              )
                              : (
                                <p className="problem" data-testid="prototype-regen-all-empty">
                                  {t('prototypePage.regenAllEmpty')}
                                </p>
                              )}
                          </div>
                        )}
                        {(regenMode === 'single' || regenMode === 'incremental') && (
                          <div className="prototype-regen-field">
                            <span className="prototype-regen-label">{t('prototypePage.regenTargetLabel')}</span>
                            <Select
                              className="prototype-regen-select"
                              data-testid="prototype-regen-target-select"
                              value={selectedTargetRequirement?.id ?? ''}
                              aria-label={t('prototypePage.regenTargetLabel')}
                              onChange={(key) => { if (typeof key === 'string') setTargetRequirementId(key) }}
                            >
                              <Select.Trigger><Select.Value /><Select.Indicator /></Select.Trigger>
                              <Select.Popover>
                                <ListBox>
                                  {activeRequirements.map(row => (
                                    <ListBox.Item key={row.id} id={row.id} textValue={`${row.id} ${row.title ?? ''}`}>
                                      {row.id}{row.title !== undefined && row.title !== '' ? ` · ${row.title}` : ''} ({requirementStateLabel(row.state, t)})
                                    </ListBox.Item>
                                  ))}
                                </ListBox>
                              </Select.Popover>
                            </Select>
                          </div>
                        )}
                      </div>
                    )}

                    {portalScope !== 'admin' && portalRow('user', userDraft, userMismatch)}
                    {portalScope !== 'user' && portalRow('admin', adminDraft, adminMismatch)}

                    <div className="prototype-regen-row" data-testid="prototype-regen-row-fit">
                      <div className="prototype-regen-row-main">
                        <span className="prototype-regen-row-key">{t('prototypePage.regenRowFit')}</span>
                        <span className="prototype-regen-row-value" data-testid="prototype-regen-value-fit">
                          {t('prototypePage.regenFitSummary', {
                            scope: t(scopeSummaryKey),
                            device: genDevice === 'mobile' ? t('prototypePage.deviceMobile') : t('prototypePage.deviceDesktop'),
                            theme: darkTheme ? t('prototypePage.regenDarkThemeOn') : t('prototypePage.regenDarkThemeOff'),
                          })}
                        </span>
                      </div>
                      <Button
                        isIconOnly
                        size="sm"
                        variant={rowOpen('fit') ? 'secondary' : 'ghost'}
                        data-testid="prototype-regen-edit-fit"
                        aria-label={t('prototypePage.regenEditRow', { row: t('prototypePage.regenRowFit') })}
                        aria-expanded={rowOpen('fit')}
                        onPress={() => { toggleRow('fit') }}
                      >
                        <PencilLine size={15} aria-hidden="true" />
                      </Button>
                    </div>
                    {rowOpen('fit') && (
                      <div className="prototype-regen-editor" data-testid="prototype-regen-editor-fit">
                        <div className="prototype-regen-field">
                          <span className="prototype-regen-label">{t('prototypePage.regenScopeLabel')}</span>
                          <Select
                            className="prototype-regen-select"
                            data-testid="prototype-regen-scope-select"
                            value={portalScope}
                            isDisabled={lockedPortal !== null}
                            aria-label={t('prototypePage.regenScopeLabel')}
                            onChange={(key) => {
                              if (key === 'both' || key === 'user' || key === 'admin') setPortalScope(key)
                            }}
                          >
                            <Select.Trigger><Select.Value /><Select.Indicator /></Select.Trigger>
                            <Select.Popover>
                              <ListBox>
                                <ListBox.Item id="both" textValue={t('prototypePage.regenScopeBoth')}>{t('prototypePage.regenScopeBoth')}</ListBox.Item>
                                <ListBox.Item id="user" textValue={t('prototypePage.regenScopeUser')}>{t('prototypePage.regenScopeUser')}</ListBox.Item>
                                <ListBox.Item id="admin" textValue={t('prototypePage.regenScopeAdmin')}>{t('prototypePage.regenScopeAdmin')}</ListBox.Item>
                              </ListBox>
                            </Select.Popover>
                          </Select>
                        </div>
                        <div className="prototype-regen-field">
                          <span className="prototype-regen-label">{t('prototypePage.regenDeviceLabel')}</span>
                          <div className="prototype-regen-chips" role="group" aria-label={t('prototypePage.regenDeviceLabel')}>
                            <button
                              type="button"
                              className="prototype-regen-chip"
                              data-testid="prototype-regen-device-desktop"
                              data-selected={genDevice === 'desktop' ? 'true' : 'false'}
                              aria-pressed={genDevice === 'desktop'}
                              onClick={() => { setGenDevice('desktop') }}
                            >
                              <Chip size="sm" variant="soft" {...(genDevice === 'desktop' ? { color: 'accent' as const } : {})}>
                                {t('prototypePage.deviceDesktop')}
                              </Chip>
                            </button>
                            <button
                              type="button"
                              className="prototype-regen-chip"
                              data-testid="prototype-regen-device-mobile"
                              data-selected={genDevice === 'mobile' ? 'true' : 'false'}
                              aria-pressed={genDevice === 'mobile'}
                              onClick={() => { setGenDevice('mobile') }}
                            >
                              <Chip size="sm" variant="soft" {...(genDevice === 'mobile' ? { color: 'accent' as const } : {})}>
                                {t('prototypePage.deviceMobile')}
                              </Chip>
                            </button>
                          </div>
                        </div>
                        <Switch
                          data-testid="prototype-regen-dark-theme"
                          isSelected={darkTheme}
                          onChange={setDarkTheme}
                        >
                          <Switch.Control><Switch.Thumb /></Switch.Control>
                          <Switch.Content>{t('prototypePage.regenDarkTheme')}</Switch.Content>
                        </Switch>
                      </div>
                    )}
                  </div>

                  <TextArea
                    rows={2}
                    className="prototype-regen-textarea"
                    data-testid="prototype-regen-extra"
                    value={extraInstruction}
                    aria-label={t('prototypePage.regenExtraLabel')}
                    placeholder={t('prototypePage.regenExtraPlaceholder')}
                    onChange={(event) => { setExtraInstruction(event.target.value) }}
                  />

                  {activeRequirements.length === 0 && (
                    <p className="problem" data-testid="prototype-regen-no-requirements">{t('prototypePage.regenNoRequirements')}</p>
                  )}

                  <div className="prototype-regen-actions">
                    <Button
                      size="sm"
                      variant="ghost"
                      data-testid="prototype-regen-cancel"
                      isDisabled={submittingRegen}
                      onPress={() => { setRegenOpen(false) }}
                    >
                      {t('prototypePage.regenCancel')}
                    </Button>
                    <Button
                      size="sm"
                      variant="primary"
                      data-testid="prototype-regen-submit"
                      isDisabled={
                        submittingRegen
                        || isGenerating
                        || (regenMode === 'all' ? allModeRequirements.length === 0 : selectedTargetRequirement === undefined)
                      }
                      onPress={() => { void confirmRegenerate() }}
                    >
                      {submittingRegen ? t('prototypePage.regenSubmitting') : t('prototypePage.regenSubmit')}
                    </Button>
                  </div>
                </div>
              </Modal.Body>
            </Modal.Dialog>
          </Modal.Container>
        </Modal.Backdrop>
      </Modal.Root>

      <OperationCardsPortal
        cards={opCard === null
          ? []
          : [prototypeRegenCardView({
            sessionId: opCard.sessionId,
            status: opCard.status,
            minimized: opCard.minimized,
            t,
            ...(liveFeeds[opCard.sessionId] === undefined ? {} : { liveFeed: liveFeeds[opCard.sessionId] }),
          })]}
        onToggleMinimize={(key) => {
          setOpCard(current => current !== null && prototypeRegenCardKey(current.sessionId) === key
            ? { ...current, minimized: !current.minimized }
            : current)
        }}
        onOpenSession={(sessionId) => { props.onOpenSession?.(sessionId) }}
        onClose={(key) => {
          setOpCard(current => current !== null && prototypeRegenCardKey(current.sessionId) === key ? null : current)
        }}
        t={t}
      />
    </section>
  )
}
