/** 新客户端根：登录门禁、会话聊天与工作台五页。 */

import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import type { JSX } from 'react'
import { Button } from '@heroui/react'
import {
  Building2, FileText, FolderGit2, Frame, History, LayoutDashboard, LayoutTemplate,
  PanelLeftClose, PanelLeftOpen, Settings, SquareKanban, Users,
  type LucideIcon,
} from 'lucide-react'
import type {
  CloseRequest, EventOutcome, HostEvent, HostState, HostWaterfall, PendingInteractionSnapshot,
  PrototypeStudioDockState,
} from '@maniu/desktop/contract'
import { actionOfFrame, chatReducer, emptyChat, summaryOf, type ChatAction, type SessionSummary } from './store.ts'
import { translate, type MessageKey, type Translate } from './locale.ts'
import { browserStorage, markWelcomeSeen, usePreferences, welcomeSeen } from './prefs.ts'
import { useCloudSession } from './account/use-cloud.ts'
import { useCloudModels } from './account/use-cloud-models.ts'
import { PersonalCenter } from './account/personal-center.tsx'
import type { IntakeResult } from './pages/intake-wizard.tsx'
import { DashboardPage } from './pages/dashboard.tsx'
import { ProjectsPage } from './pages/projects.tsx'
import { RequirementsPage, type RequirementsIntent, type RequirementStateFilter } from './pages/requirements.tsx'
import { SettingsPage } from './pages/settings.tsx'
import { TasksPage } from './pages/tasks.tsx'
import { OfficePage } from './pages/office.tsx'
import { TalentsPage } from './pages/talents.tsx'
import { PrototypeLibraryPage } from './pages/prototype-library.tsx'
import { artifactSettledThisRun, PrototypePage } from './pages/prototype-page.tsx'
import { EasyWorkbench, useExperienceMode } from './pages/easy-workbench.tsx'
import { SaveProjectTemplateModal } from './pages/save-project-template-modal.tsx'
import type { StarterCreatedProject, StarterCreatedResult } from './pages/project-starter-modal.tsx'
import { RESUME_RUN_PROMPT, TaskHistoryPage } from './pages/task-history-page.tsx'
import type { TaskStage } from './spec/board.ts'
import { ChatView } from './shell/chat-view.tsx'
import { ChatSidebar } from './shell/chat-sidebar.tsx'
import { visibleSessionsOf } from './shell/session-groups.ts'
import {
  estimateRunCostCny, findRunBySessionId, prototypeStepArtifactPath, reconcileRunStatus, summarizeTaskRun,
  updateRunStep, useTaskRuns,
  type TaskRunRecord, type TaskRunSessionSignal, type TaskRunStep, type TaskRunUsage,
} from './shell/task-runs.ts'
import { PendingLayer, type AnswerResult } from './shell/pending-notification.tsx'
import { GateChrome } from './shell/gate-chrome.tsx'
import { GateView } from './shell/gate-view.tsx'
import { QuitConfirm } from './shell/quit-confirm.tsx'
import { Titlebar } from './shell/titlebar.tsx'
import { ActiveSessionsPopover } from './shell/active-sessions-popover.tsx'
import { useWindowState } from './shell/use-window-state.ts'
import { ensureScopeSession, openWorkspace, useWorkspaceList, type ProjectScope, type WorkspaceRow } from './workspace/use-workspaces.ts'
import { useProjection } from './workspace/use-projection.ts'
import { buildDesignSystemFiles, resolvePrototypeLibrary } from './prototype/libraries.ts'
import { syncDesignSystem } from './prototype/remote.ts'
import {
  buildPromptContent, cloudModelOptions, contextUsageOf, currentChatModel, imageLimitsOf, modelAvailabilityOf,
  modelCatalogOf, reconcileChatModel, recordedModelOf, type ChatModelAvailability, type ChatModelCatalog,
  type ChatModelOption, type ChatModelSelectionView, type ChatPendingAttachment,
} from './chat/composer.ts'
import { interactionOf, pendingForSession, type PendingInteraction } from './chat/pending.ts'
import { reassemblePrototype, type PrototypeReassembleValue } from './prototype/remote.ts'
import { useSessionControl } from './chat/use-session-control.ts'
import { useOpLiveFeeds, type OpLiveFeed } from './shell/op-live-feed.ts'
import { createFrameBatcher, type FrameBatcher } from './chat/stream-batch.ts'
import { useTalents } from './talents/use-talents.ts'
import { recommendedReasoningEffort, resolveRoleModel } from './talents/role-models.ts'
import { studioDockApi } from './prototype-studio/dock-api.ts'
import { INTAKE_PRESET_ID, isIntakePreset } from './talents/model.ts'
import { hasIntakeWork } from './intake/eligibility.ts'
import { INTAKE_CONFIRM_PROMPT } from './intake/prompts.ts'
import { titleIntakeSession } from './intake/session-title.ts'
import { runCommand } from './commands/run.ts'

/** 工作台页面。 */
type PageId = 'dashboard' | 'chat' | 'requirements' | 'prototype' | 'tasks' | 'history' | 'office' | 'projects' | 'talents' | 'prototype-library' | 'settings' | 'account'

/** 新会话默认使用的角色；工作台作用域会话靠它拿到人机命令面。 */
const WORKBENCH_PRESET = 'maniu-workbench'

/** 台账被动过程流最多跟随的会话数：只覆盖最近未完成的轮次，不替整本台账开流。 */
const LEDGER_FOLLOW_LIMIT = 8

/** 双端原型的两端键；装配覆盖面按它逐端核对。 */
const PORTAL_KEYS = ['user', 'admin'] as const

/**
 * 本地装配是否覆盖了这一轮的全部步骤：外壳与整端按已装配端核对，分片按磁盘分片数核对。
 * @param run - 台账里的一轮执行。
 * @param result - `prototype/reassemble` 的回执。
 * @returns 每一步都能在装配产物里找到时返回 true。
 */
function runCoveredByAssembly(run: TaskRunRecord, result: PrototypeReassembleValue): boolean {
  return PORTAL_KEYS.every((portal) => {
    const shellExpected = run.steps.some(step => step.stepId === `shell-${portal}`
      || step.stepId === `portal-${portal}`)
    const chunksExpected = run.steps.filter(step => step.stepId.startsWith(`chunk-${portal}-`)).length
    if (shellExpected && !result.assembledPortals.includes(portal)) return false
    return result.chunkCounts[portal] >= chunksExpected
  })
}

interface NavItem {
  readonly id: PageId
  readonly key: MessageKey
  readonly icon: LucideIcon
}

/** 人工续跑的台账会话：目标步骤、所在项目、发送时的用量基线与续跑起点。 */
interface LedgerResumeTurn {
  readonly projectPath: string
  readonly runId: string
  readonly stepId: string
  readonly usage: TaskRunUsage
  readonly resumedAt: number
}

/** 导航上组：围绕当前项目的主工作区（对话页由办公室成员/任务/浮卡进入，不再占顶栏菜单）。 */
const NAV_TOP: readonly NavItem[] = [
  { id: 'dashboard', key: 'nav.dashboard', icon: LayoutDashboard },
  { id: 'requirements', key: 'nav.requirements', icon: FileText },
  { id: 'prototype', key: 'nav.prototype', icon: Frame },
  { id: 'tasks', key: 'nav.tasks', icon: SquareKanban },
  { id: 'history', key: 'nav.history', icon: History },
  { id: 'office', key: 'nav.office', icon: Building2 },
]

/** 导航下组：全局资源与切换，贴底显示。 */
const NAV_BOTTOM: readonly NavItem[] = [
  { id: 'talents', key: 'nav.talents', icon: Users },
  { id: 'prototype-library', key: 'nav.prototypeLibrary', icon: LayoutTemplate },
  { id: 'projects', key: 'nav.projects', icon: FolderGit2 },
  { id: 'settings', key: 'nav.settings', icon: Settings },
]

const PROJECT_KEY = 'lcoder.m2.project'
const SESSION_KEY = 'lcoder.s1.session'
/** 会话结束到重读看板的防抖间隔：等任务文件写完再读，避免读到收口中。 */
const SESSION_END_RELOAD_DELAY_MS = 300
/** 会话目录变化合并窗口：多窗口连续写操作只拉一次权威列表。 */
const SESSIONS_CHANGED_DEBOUNCE_MS = 200
/** 停止滚动多久后收起滚动条；显隐只改颜色，不影响布局宽度。 */
const SCROLL_IDLE_MS = 900
/** 左侧导航一键收起的本地存储键。 */
const LEFT_NAV_COLLAPSED_KEY = 'lcoder.ui.leftNavCollapsed'
/** 会话侧栏宽度的本地存储键与可拖拽范围。 */
const CHAT_SIDEBAR_WIDTH_KEY = 'lcoder.chat.sidebarWidth'
const CHAT_SIDEBAR_DEFAULT_WIDTH = 248
const CHAT_SIDEBAR_MIN_WIDTH = 200
const CHAT_SIDEBAR_MAX_WIDTH = 420

/**
 * 读取左侧导航是否处于收起态；存储不可用或未写过时按展开处理。
 * @returns 收起态为 true。
 */
function storedLeftNavCollapsed(): boolean {
  try {
    return browserStorage()?.getItem(LEFT_NAV_COLLAPSED_KEY) === '1'
  } catch {
    return false
  }
}

/**
 * 读取上次的会话侧栏宽度，越界或损坏时回到默认值。
 * @returns 200 到 420 之间的整数像素。
 */
function storedChatSidebarWidth(): number {
  try {
    const storage = browserStorage()
    if (storage === undefined) return CHAT_SIDEBAR_DEFAULT_WIDTH
    const raw = storage.getItem(CHAT_SIDEBAR_WIDTH_KEY)
    const parsed = raw === null ? Number.NaN : Number(raw)
    if (!Number.isFinite(parsed)) return CHAT_SIDEBAR_DEFAULT_WIDTH
    return Math.min(CHAT_SIDEBAR_MAX_WIDTH, Math.max(CHAT_SIDEBAR_MIN_WIDTH, Math.round(parsed)))
  } catch {
    return CHAT_SIDEBAR_DEFAULT_WIDTH
  }
}

function savedProject(): ProjectScope | null {
  try {
    const raw = localStorage.getItem(PROJECT_KEY)
    if (raw === null) return null
    const value: unknown = JSON.parse(raw)
    if (typeof value !== 'object' || value === null) return null
    const fields = value as Record<string, unknown>
    if (typeof fields.workspaceId !== 'string' || typeof fields.path !== 'string'
      || typeof fields.title !== 'string' || typeof fields.scopeSessionId !== 'string') return null
    return {
      workspaceId: fields.workspaceId,
      path: fields.path,
      title: fields.title,
      scopeSessionId: fields.scopeSessionId,
    }
  } catch {
    return null
  }
}

/** 宿主状态的稳定优先级：晚到的初始读取不得把 ready/fatal 降回 starting。 */
const HOST_RANK: Readonly<Record<HostState['kind'], number>> = {
  starting: 0,
  ready: 1,
  fatal: 2,
  stopped: 3,
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 跟随流的一帧是否是回合结束事件；用于清掉该会话残留 pending。 */
function isTurnEndFrame(value: unknown): boolean {
  return isRecord(value) && value.type === 'event' && isRecord(value.event) && value.event.type === 'turn/end'
}

function newRequestId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

function sortSessions(sessions: readonly SessionSummary[]): SessionSummary[] {
  return [...sessions].sort((left, right) => right.updatedAt - left.updatedAt)
}

/** 发起会话时对齐云端模型所需的只读快照；列表未就绪时按未知处理。 */
interface LaunchCloudModels {
  readonly kind: 'unknown' | 'empty' | 'ready'
  readonly options: readonly ChatModelOption[]
  readonly selection: ChatModelSelectionView | undefined
}

/** 应用根。 */
export function App(): JSX.Element {
  const prefs = usePreferences()
  const t = useCallback<Translate>((key, params) => translate(prefs.locale, key, params), [prefs.locale])
  const [host, setHost] = useState<HostState>({ kind: 'starting' })
  const cloud = useCloudSession(host.kind === 'ready')
  const cloudModels = useCloudModels(host.kind === 'ready' && cloud.state?.signedIn === true)
  const windowState = useWindowState()
  const [showWelcome, setShowWelcome] = useState(() => !welcomeSeen(browserStorage()))
  const [sessions, setSessions] = useState<readonly SessionSummary[]>([])
  /** 最新会话列表：Studio 跳转回调在异步刷新后仍要判断目标会话是否已在列表里。 */
  const sessionsRef = useRef(sessions)
  sessionsRef.current = sessions
  // 多步原型生成里的中间子会话：它们结束时不算「刚完成的工作」，不触发全局去验收提示。
  const [quietSessions, setQuietSessions] = useState<ReadonlySet<string>>(() => new Set())
  const [active, setActive] = useState<string | null>(null)
  /** 正在查看编排总览的轮次；点父任务设置，点具体会话或新建对话清空。 */
  const [activeRunId, setActiveRunId] = useState<string | null>(null)
  const [chat, dispatch] = useReducer(chatReducer, emptyChat)
  const [notice, setNotice] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  /** 429 退避截止时刻；期间禁用发送，不立即连续重试。 */
  const [rateLimitUntil, setRateLimitUntil] = useState<number | null>(null)
  const [clock, setClock] = useState(() => Date.now())
  const [page, setPage] = useState<PageId>('dashboard')
  const prevPageRef = useRef<PageId>('dashboard')
  if (page !== 'chat') prevPageRef.current = page
  const [returnPage, setReturnPage] = useState<PageId>('dashboard')
  /** 原型页从需求详情带来的上下文；进导航的「原型」时清空，回到项目级视图。 */
  const [prototypeContext, setPrototypeContext] = useState<string | null>(null)
  /** 模板库点「使用此模板」后带给原型页的一次性模板选择。 */
  const [pendingTemplateId, setPendingTemplateId] = useState<string | null>(null)
  /** 进入素材库时的初始分区；从原型页保存模板后直达「行业与我的模板」。 */
  const [librarySection, setLibrarySection] = useState<'styles' | 'templates' | undefined>(undefined)
  /** 省心/专业体验模式；由工作台切换并持久化。 */
  const experience = useExperienceMode()
  const [saveTemplateOpen, setSaveTemplateOpen] = useState(false)
  const [templateToast, setTemplateToast] = useState<string | null>(null)
  /** 需求页的状态筛选；总览漏斗设置，导航直达时清空。 */
  const [requirementStateFilter, setRequirementStateFilter] = useState<RequirementStateFilter>({ seq: 0, value: '' })
  /** 任务页的漏斗阶段筛选；总览漏斗设置，导航直达时清空。 */
  const [taskStageFilter, setTaskStageFilter] = useState<TaskStage | null>(null)
  const [taskFocusId, setTaskFocusId] = useState<string | null>(null)
  /** 执行历史页从浮卡带入的选中记录；导航直达时保留上次选择。 */
  const [taskHistoryFocus, setTaskHistoryFocus] = useState<string | null>(null)
  /** 需求页的一次性入口意图；seq 区分重复点击。 */
  const [requirementIntent, setRequirementIntent] = useState<RequirementsIntent | undefined>(undefined)
  const requirementIntentSeq = useRef(0)
  const [project, setProject] = useState<ProjectScope | null>(savedProject)
  const [intakeResult, setIntakeResult] = useState<IntakeResult | null>(null)
  // 立项结果属于发起它的项目；切项目即清除，避免新仓向导显示别仓旧结果。
  const intakeWorkspaceRef = useRef<string | null>(null)
  if (intakeWorkspaceRef.current !== (project?.workspaceId ?? null)) {
    intakeWorkspaceRef.current = project?.workspaceId ?? null
    if (intakeResult !== null) setIntakeResult(null)
  }
  const [taskRequirement, setTaskRequirement] = useState<string | null>(null)
  const [projectNotice, setProjectNotice] = useState<string | null>(null)
  const [pendingSnapshots, setPendingSnapshots] = useState<readonly PendingInteractionSnapshot[]>([])
  /** 主进程权威 pending 快照折成界面交互；归属只认 agentId 与会话号字符串相等。 */
  const pending = useMemo(
    () => pendingSnapshots.flatMap(item =>
      interactionOf(item.name, item.clientId, item.eventId, item.request, item.agentId) ?? []),
    [pendingSnapshots],
  )
  // 作答弹窗的打开状态提升到 App：任务卡入口与中性兜底入口都经这里打开同一个弹窗。
  const [answerIds, setAnswerIds] = useState<readonly string[] | null>(null)
  const [closeRequest, setCloseRequest] = useState<CloseRequest | null>(null)
  /** 已打开的工作室窗口；只要窗口开着就纳入 Titlebar 活动会话中心。 */
  const [studioDock, setStudioDock] = useState<PrototypeStudioDockState | null>(null)
  /** 刚从运行中结束的会话号（新的在前）；给「最近动态」补普通会话。 */
  const [finishedSessionIds, setFinishedSessionIds] = useState<readonly string[]>([])
  const [titles, setTitles] = useState<Readonly<Record<string, string>>>({})
  const [sessionLabels, setSessionLabels] = useState<Readonly<Record<string, string>>>({})
  const [catalog, setCatalog] = useState<{ readonly value: unknown; readonly error: string | null }>({
    value: null,
    error: null,
  })

  const workspaces = useWorkspaceList(host.kind === 'ready')
  const projection = useProjection(project?.scopeSessionId ?? null, host.kind === 'ready')
  const control = useSessionControl(host.kind === 'ready')
  const talents = useTalents({
    signedIn: cloud.state?.signedIn === true,
    projectPath: project?.path ?? null,
    hostReady: host.kind === 'ready',
  })
  // 多窗口任务编排按项目落盘；切项目即换一组记录，总览随之清空。
  const taskRuns = useTaskRuns(project?.path ?? null)

  const streamRef = useRef<string | null>(null)
  const activeRef = useRef<string | null>(null)
  const rebaselineRef = useRef(0)
  const composerRef = useRef<HTMLTextAreaElement>(null)
  const sendingRef = useRef(false)
  const hostEventSeen = useRef(false)
  /** 最近一次后台发起且仍在运行的会话；切到对话页时优先把它带到眼前。 */
  const backgroundSessionRef = useRef<string | null>(null)
  /** 上一帧运行中的会话 id；用于发现会话结束并重读看板。null 表示还没拿到首帧列表。 */
  const runningSessionsRef = useRef<ReadonlySet<string> | null>(null)
  /** 人工续跑中的台账会话；回合结束按这里的目标步骤与用量基线回写。 */
  const ledgerTurnsRef = useRef<Map<string, LedgerResumeTurn>>(new Map())
  /** 原型页注册的「按台账重建剩余计划」入口；历史页续跑原型轮次时优先用它。 */
  const prototypeResumeRef = useRef<((run: TaskRunRecord) => Promise<{ readonly ok: boolean; readonly message: string }>) | null>(null)
  const sessionEndTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** 会话目录变化的防抖计时器；多窗口连续写合并成一次列表拉取。 */
  const sessionsChangedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** 云端模型的可选集合与当前选择；发给新会话前按它对齐，避免首条消息落到本地默认模型。 */
  const launchCloudRef = useRef<LaunchCloudModels>({ kind: 'unknown', options: [], selection: undefined })
  // 流式帧先排队、按 80ms 合并提交；逐帧 dispatch 会让整段消息与背景层反复重绘。
  const batcherRef = useRef<FrameBatcher<ChatAction> | null>(null)
  batcherRef.current ??= createFrameBatcher<ChatAction>((actions) => {
    for (const action of actions) dispatch(action)
  })
  const batcher = batcherRef.current

  activeRef.current = active

  useEffect(() => () => { batcher.dispose() }, [batcher])

  const applyHost = useCallback((next: HostState) => {
    setHost(current => HOST_RANK[next.kind] >= HOST_RANK[current.kind] ? next : current)
  }, [])

  /** 原型页挂载时注册续跑入口，卸载时注销；引用稳定，避免页面每次渲染都重新注册。 */
  const registerPrototypeResume = useCallback((
    handler: ((run: TaskRunRecord) => Promise<{ readonly ok: boolean; readonly message: string }>) | null,
  ): void => {
    prototypeResumeRef.current = handler
  }, [])

  const closeStream = useCallback(() => {
    const stream = streamRef.current
    streamRef.current = null
    if (stream !== null) void window.lcoder.cancelStream(stream)
  }, [])

  /**
   * 打开跟随流。切会话才清空主链；重连保留已画出的历史与草稿，
   * 由随后的快照原子替换，避免「空历史/满历史」逐帧交替。
   */
  const openFollow = useCallback(async (sessionId: string, mode: 'switch' | 'reconnect') => {
    batcher.dispose()
    closeStream()
    if (mode === 'switch') dispatch({ type: 'reset' })
    try {
      const stream = await window.lcoder.openStream('session', 'follow', {
        request: {
          address: { kind: 'session', sessionId },
          activate: true,
          assistantStream: true,
          maxMessages: 60,
        },
      })
      streamRef.current = stream
    } catch (error: unknown) {
      dispatch({ type: 'stream-error', message: error instanceof Error ? error.message : String(error) })
    }
  }, [batcher, closeStream])

  const selectSession = useCallback((sessionId: string) => {
    // 用户或宿主主动选中会话后，不再让切页自动跳到更早的后台生成会话。
    backgroundSessionRef.current = null
    setActiveRunId(null)
    setActive(sessionId)
    activeRef.current = sessionId
    localStorage.setItem(SESSION_KEY, sessionId)
    void openFollow(sessionId, 'switch')
  }, [openFollow])

  const loadSessions = useCallback(async () => {
    try {
      const answer = await window.lcoder.call('session', 'list', { _request: {} })
      if (!answer.ok) {
        setNotice(`${answer.error.code}: ${answer.error.message}`)
        return
      }
      const value = answer.value
      if (!isRecord(value) || !Array.isArray(value.items)) return
      const items = value.items.flatMap(item => summaryOf(item) ?? [])
      setSessions(sortSessions(items))
    } catch (error: unknown) {
      setNotice(error instanceof Error ? error.message : String(error))
    }
  }, [])

  const loadCatalog = useCallback(async () => {
    try {
      const answer = await window.lcoder.call('session', 'modelCatalog', {})
      setCatalog(answer.ok
        ? { value: answer.value, error: null }
        : { value: null, error: `${answer.error.code}: ${answer.error.message}` })
    } catch (error: unknown) {
      setCatalog({ value: null, error: error instanceof Error ? error.message : String(error) })
    }
  }, [])

  useEffect(() => {
    // 工作台最小化后由主进程推状态；主窗重载时主进程会补发一次当前值。
    const off = studioDockApi()?.onPrototypeStudioDockState?.((state) => {
      setStudioDock(state.open ? state : null)
    })
    return () => { off?.() }
  }, [])

  useEffect(() => {
    const off = window.lcoder.hostState((state) => {
      hostEventSeen.current = true
      applyHost(state)
    })
    // 挂载时补读一次；事件已到达时以事件为准，避免晚到的旧快照把 ready 降级。
    void window.lcoder.hostStateNow()
      .then((state) => { if (!hostEventSeen.current) applyHost(state) })
      .catch(() => undefined)
    return off
  }, [applyHost])

  useEffect(() => {
    if (host.kind === 'ready') {
      void loadSessions()
      void loadCatalog()
    }
  }, [host.kind, loadCatalog, loadSessions])

  /**
   * 人工续跑开始：把台账里的失败步骤切回运行中，并记下本次用量基线。
   * @param sessionId - 收到新消息的会话。
   */
  const beginRunTurn = useCallback((sessionId: string): void => {
    const path = project?.path ?? null
    if (path === null) return
    const match = findRunBySessionId(path, sessionId)
    if (match === null || match.step.status !== 'failed') return
    const reported = ledgerFeedsRef.current[sessionId]?.usage
    ledgerTurnsRef.current.set(sessionId, {
      projectPath: path,
      runId: match.run.runId,
      stepId: match.step.stepId,
      usage: {
        inputTokens: reported?.inputTokens ?? 0,
        cacheReadTokens: reported?.cacheReadTokens ?? 0,
        outputTokens: reported?.outputTokens ?? 0,
      },
      resumedAt: Date.now(),
    })
    updateRunStep(path, match.run.runId, match.step.stepId, { status: 'running', errorSummary: null })
    reconcileRunStatus(path, match.run.runId)
  }, [project?.path])

  /**
   * 人工续跑结束：按结束原因回写步骤状态、本次新增用量与耗时，并重算整轮。
   * @param sessionId - 刚结束的会话。
   */
  const settleRunTurn = useCallback((sessionId: string): void => {
    const turn = ledgerTurnsRef.current.get(sessionId)
    if (turn === undefined) return
    ledgerTurnsRef.current.delete(sessionId)
    const path = turn.projectPath
    const feed: OpLiveFeed | undefined = ledgerFeedsRef.current[sessionId]
    // 只有本次续跑之后的活动帧才算数，避免把上一轮的结束原因误当成本轮结果。
    const turnEnd = feed !== undefined && feed.lastActivityAt >= turn.resumedAt ? feed.turnEnd : undefined
    if (turnEnd?.kind === 'error' || turnEnd?.kind === 'max-tokens') {
      updateRunStep(path, turn.runId, turn.stepId, {
        status: 'failed',
        errorSummary: turnEnd.kind === 'error'
          ? (turnEnd.message.trim() === '' ? t('taskRun.turnError') : turnEnd.message)
          : t('taskRun.turnTruncated'),
      })
    } else {
      const match = findRunBySessionId(path, sessionId)
      const step = match !== null && match.run.runId === turn.runId ? match.step : undefined
      const reported = feed?.usage
      const addedInput = reported === undefined ? 0 : Math.max(0, reported.inputTokens - turn.usage.inputTokens)
      const addedCache = reported === undefined ? 0 : Math.max(0, reported.cacheReadTokens - turn.usage.cacheReadTokens)
      const addedOutput = reported === undefined ? 0 : Math.max(0, reported.outputTokens - turn.usage.outputTokens)
      const base = step?.usage
      const usage: TaskRunUsage | undefined = addedInput + addedCache + addedOutput === 0
        ? base
        : {
          inputTokens: (base?.inputTokens ?? 0) + addedInput,
          cacheReadTokens: (base?.cacheReadTokens ?? 0) + addedCache,
          outputTokens: (base?.outputTokens ?? 0) + addedOutput,
        }
      const cost = usage === undefined ? undefined : estimateRunCostCny(match?.run.model, usage)
      updateRunStep(path, turn.runId, turn.stepId, {
        status: 'done',
        durationMs: (step?.durationMs ?? 0) + Math.max(0, Date.now() - turn.resumedAt),
        ...(usage === undefined ? {} : { usage: cost === undefined ? usage : { ...usage, costCny: cost } }),
        errorSummary: null,
      })
    }
    reconcileRunStatus(path, turn.runId)
  }, [t])

  // 会话结束意味着后台任务可能改完了任务文件：防抖后重读一次看板。
  // 首帧列表只作为基线，不从空集合触发；连续结束共用同一个定时器。
  useEffect(() => {
    const current = new Set(sessions.filter(item => item.running).map(item => item.sessionId))
    const previous = runningSessionsRef.current
    runningSessionsRef.current = current
    const ended = previous === null ? [] : [...previous].filter(sessionId => !current.has(sessionId))
    // 刚结束的会话进入「最近动态」；重新跑起来的会话立刻从这份清单里退出。
    if (ended.length > 0) {
      setFinishedSessionIds(list => [...ended, ...list.filter(id => !ended.includes(id))].slice(0, 8))
    }
    if (current.size > 0) {
      setFinishedSessionIds(list => (list.some(id => current.has(id)) ? list.filter(id => !current.has(id)) : list))
    }
    if (previous === null) return
    if (![...previous].some(sessionId => !current.has(sessionId))) return
    for (const sessionId of previous) {
      if (!current.has(sessionId)) settleRunTurn(sessionId)
    }
    if (sessionEndTimerRef.current !== null) clearTimeout(sessionEndTimerRef.current)
    sessionEndTimerRef.current = setTimeout(() => {
      sessionEndTimerRef.current = null
      projection.reload()
    }, SESSION_END_RELOAD_DELAY_MS)
  }, [projection.reload, sessions, settleRunTurn])

  useEffect(() => () => {
    if (sessionEndTimerRef.current !== null) clearTimeout(sessionEndTimerRef.current)
  }, [])

  useEffect(() => {
    const off = window.lcoder.onEvent((event: HostEvent) => {
      const first = event.args[0]
      if (event.name === 'llm/models-updated' || event.name === 'llm/adapters-updated'
        || event.name === 'credentials/reference-updated' || event.name === 'settings/document-updated') {
        void loadCatalog()
      }
      if (event.name === 'api-session/added') {
        const summary = summaryOf(first)
        if (summary === undefined) return
        setSessions(current => sortSessions([...current.filter(item => item.sessionId !== summary.sessionId), summary]))
        return
      }
      if (event.name === 'api-session/removed' && typeof first === 'string') {
        setSessions(current => current.filter(item => item.sessionId !== first))
        return
      }
      if (event.name === 'api-session/status' && typeof first === 'string') {
        const running = event.args[1]
        if (typeof running !== 'boolean') return
        // 一旦报运行中，空白壳就变成真实会话，切走也不能再从侧栏消失。
        setSessions(current => current.map(item => item.sessionId === first
          ? { ...item, running, ...(running ? { blank: false } : {}) }
          : item))
        return
      }
      if (event.name === 'api-session/activity' && typeof first === 'string') {
        const updatedAt = event.args[1]
        if (typeof updatedAt !== 'number') return
        setSessions(current => sortSessions(current.map(item => item.sessionId === first
          ? { ...item, updatedAt, blank: false }
          : item)))
        return
      }
      if (event.name === 'api-session/renamed' && typeof first === 'string') {
        // 标题/时间以宿主权威列表为准：整表刷新一次，避免只改内存里的旧摘要。
        void loadSessions()
      }
    })
    return off
  }, [loadCatalog, loadSessions])

  useEffect(() => {
    // 任一窗口的会话写操作成功后主进程广播；合并 200ms 后拉一次权威列表。
    const off = window.lcoder.onSessionsChanged(() => {
      if (sessionsChangedTimerRef.current !== null) clearTimeout(sessionsChangedTimerRef.current)
      sessionsChangedTimerRef.current = setTimeout(() => {
        sessionsChangedTimerRef.current = null
        void loadSessions()
      }, SESSIONS_CHANGED_DEBOUNCE_MS)
    })
    return () => {
      off()
      if (sessionsChangedTimerRef.current !== null) {
        clearTimeout(sessionsChangedTimerRef.current)
        sessionsChangedTimerRef.current = null
      }
    }
  }, [loadSessions])

  useEffect(() => {
    // waterfall 只用来把排队中的流式帧先落下去，卡片与工具卡不会差一帧先后；
    // pending 本身以主进程权威快照为准，这里不再本地增删。
    const off = window.lcoder.onWaterfall((_event: HostWaterfall) => { batcher.flush() })
    return off
  }, [batcher])

  useEffect(() => {
    const off = window.lcoder.onPendingInteractions((items) => { setPendingSnapshots(items) })
    let active = true
    void window.lcoder.getPendingInteractions()
      .then((items) => { if (active) setPendingSnapshots(items) })
      .catch(() => undefined)
    return () => {
      active = false
      off()
    }
  }, [])

  useEffect(() => window.lcoder.onCloseRequest(setCloseRequest), [])

  // 全应用统一滚动条显隐：捕获阶段监听所有可滚动元素，停止滚动 900ms 后收起。
  // 每个元素独立计时，连续滚动只重置自己的那一份；WeakMap 不可遍历，另用 Set 记下触达元素供卸载清理。
  useEffect(() => {
    const timers = new WeakMap<Element, ReturnType<typeof setTimeout>>()
    const touched = new Set<Element>()
    const onScroll = (event: Event): void => {
      const target = event.target instanceof Element
        ? event.target
        : event.target === document ? document.documentElement : null
      if (target === null) return
      target.classList.add('is-scrolling')
      touched.add(target)
      const pending = timers.get(target)
      if (pending !== undefined) clearTimeout(pending)
      timers.set(target, setTimeout(() => {
        timers.delete(target)
        target.classList.remove('is-scrolling')
      }, SCROLL_IDLE_MS))
    }
    document.addEventListener('scroll', onScroll, { capture: true, passive: true })
    return () => {
      document.removeEventListener('scroll', onScroll, { capture: true })
      for (const element of touched) {
        const pending = timers.get(element)
        if (pending !== undefined) clearTimeout(pending)
        element.classList.remove('is-scrolling')
      }
      touched.clear()
    }
  }, [])

  useEffect(() => {
    const off = window.lcoder.onStreamFrame((streamId, frame) => {
      if (streamId !== streamRef.current) return
      if (frame.kind === 'item') {
        const action = actionOfFrame(frame.value)
        if (action !== undefined) batcher.push(action)
        if (isTurnEndFrame(frame.value)) {
          const session = activeRef.current
          if (session !== null) void window.lcoder.clearSessionPending(session)
        }
        return
      }
      if (frame.kind === 'error') {
        // 先落已到的帧，再把错误与重开排上；排队中的旧帧不能越过错误被提交。
        batcher.flush()
        dispatch({ type: 'stream-error', message: `${frame.error.code}: ${frame.error.message}` })
        const session = activeRef.current
        if (session !== null) void openFollow(session, 'reconnect')
      }
    })
    return off
  }, [batcher, openFollow])

  useEffect(() => {
    if (chat.rebaseline === rebaselineRef.current) return
    rebaselineRef.current = chat.rebaseline
    const session = activeRef.current
    if (session !== null) void openFollow(session, 'reconnect')
  }, [chat.rebaseline, openFollow])

  useEffect(() => {
    const title = chat.title
    if (active === null || title === null) return
    setTitles(current => current[active] === title ? current : { ...current, [active]: title })
  }, [active, chat.title])

  /** 已按岗位绑定切过模型的新会话：后续云端对齐不再覆盖这次选择。 */
  const roleBoundRef = useRef<Set<string>>(new Set())

  /**
   * 新建会话按岗位专属模型切换。
   *
   * 命中绑定就静默尝试一次；失败不提示也不阻断发消息，会话回退全局默认。
   * @param sessionId - 刚创建的会话。
   * @param agentPreset - 会话使用的角色 preset。
   * @returns 是否命中并尝试过绑定。
   */
  const applyRoleModel = useCallback(async (sessionId: string, agentPreset?: string): Promise<boolean> => {
    const binding = resolveRoleModel(agentPreset)
    if (binding === null) return false
    const effort = binding.reasoningEffort ?? recommendedReasoningEffort(agentPreset)
    try {
      // 只配置了思考等级、模型仍跟随全局时，用目录默认模型承载这一等级。
      let provider = binding.provider
      let model = binding.model
      if (provider === '' || model === '') {
        if (effort === undefined) return false
        const answer = await window.lcoder.call('session', 'modelCatalog', {}).catch(() => null)
        const view = modelCatalogOf(answer?.ok === true ? answer.value : undefined)
        const target = view.defaultChoice ?? view.options[0]
        if (target === undefined) return false
        provider = target.provider
        model = target.model
      }
      await window.lcoder.call('session', 'selectModel', {
        request: {
          sessionId,
          provider,
          model,
          ...(effort === undefined ? {} : { reasoningEffort: effort }),
        },
      })
    } catch (error: unknown) {
      // 绑定失效或宿主拒收：不影响后续提示词。
      void error
    }
    return true
  }, [])

  /**
   * 续跑旧会话前对齐模型。
   *
   * 岗位绑定优先；没绑定或宿主拒收时按目录校正：目录默认已不在可选集合
   * （例如残留的 `lcoder-cloud/deepseek-flash`）就切到第一条可用模型。
   * 读取失败保持原样，不阻断续跑。
   * @param sessionId - 要续跑的会话。
   * @param agentPreset - 会话记录的角色 preset。
   */
  const alignRestoredSessionModel = useCallback(async (sessionId: string, agentPreset?: string): Promise<void> => {
    const binding = resolveRoleModel(agentPreset)
    const effort = binding?.reasoningEffort ?? recommendedReasoningEffort(agentPreset)
    if (binding !== null && binding.provider !== '' && binding.model !== '') {
      const accepted = await window.lcoder.call('session', 'selectModel', {
        request: {
          sessionId,
          provider: binding.provider,
          model: binding.model,
          ...(effort === undefined ? {} : { reasoningEffort: effort }),
        },
      }).catch(() => null)
      if (accepted?.ok === true) return
    }
    const answer = await window.lcoder.call('session', 'modelCatalog', {}).catch(() => null)
    const view = modelCatalogOf(answer?.ok === true ? answer.value : catalog.value)
    const target = reconcileChatModel(view.defaultChoice ?? null, view.options).select
    if (target === null) return
    await window.lcoder.call('session', 'selectModel', {
      request: {
        sessionId,
        provider: target.provider,
        model: target.model,
        ...(effort === undefined ? {} : { reasoningEffort: effort }),
      },
    }).catch(() => undefined)
  }, [catalog.value])

  const createAndSelect = useCallback(async (): Promise<string | null> => {
    setNotice(null)
    const answer = await window.lcoder.call('session', 'create', {
      request: project === null ? {} : { workspaceId: project.workspaceId },
    })
    if (!answer.ok) {
      setNotice(`${answer.error.code}: ${answer.error.message}`)
      return null
    }
    const value = answer.value
    if (!isRecord(value) || typeof value.sessionId !== 'string') {
      setNotice('session.create 返回了无法识别的会话')
      return null
    }
    const sessionId = value.sessionId
    const presetId = typeof value.agentPreset === 'string' ? value.agentPreset : undefined
    if (await applyRoleModel(sessionId, presetId)) roleBoundRef.current.add(sessionId)
    setSessions(current => sortSessions([
      ...current.filter(item => item.sessionId !== sessionId),
      {
        sessionId,
        updatedAt: Date.now(),
        running: false,
        blank: true,
        ...(project === null ? {} : { cwd: project.path }),
        ...(typeof value.agentPreset === 'string' ? { agentPreset: value.agentPreset } : {}),
      },
    ]))
    selectSession(sessionId)
    await loadSessions()
    return sessionId
  }, [applyRoleModel, loadSessions, project, selectSession])

  const createSession = useCallback((): void => {
    if (sendingRef.current) return
    void createAndSelect()
  }, [createAndSelect])

  const ensureSession = useCallback(async (): Promise<string | null> => {
    const current = activeRef.current
    return current !== null ? current : createAndSelect()
  }, [createAndSelect])

  /**
   * 新建会话在发首条提示词前对齐云端可用模型。
   * @param sessionId - 刚创建的会话。
   * @returns 失败文案；成功或云端列表未就绪时为 undefined。
   */
  const alignSessionModel = useCallback(async (sessionId: string): Promise<string | undefined> => {
    const cloud = launchCloudRef.current
    if (cloud.kind === 'empty') return t('chat.cloudModelsEmpty')
    if (cloud.kind !== 'ready') return undefined
    const preferred = cloud.selection
    const target = (preferred === undefined
      ? undefined
      : cloud.options.find(option => option.provider === preferred.provider && option.model === preferred.model))
      ?? cloud.options[0]
    if (target === undefined) return undefined
    const answer = await window.lcoder.call('session', 'selectModel', {
      request: { sessionId, provider: target.provider, model: target.model },
    })
    if (!answer.ok) return `${t('chat.modelSwitchFailed')} ${answer.error.code}: ${answer.error.message}`
    const value = answer.value
    // 宿主回执必须指回刚选的模型，否则这条会话会按别的模型跑完整个回合。
    if (!isRecord(value) || !isRecord(value.selected)
      || value.selected.provider !== target.provider || value.selected.model !== target.model) {
      return t('chat.modelSwitchFailed')
    }
    return undefined
  }, [t])

  const send = useCallback(async (
    text: string,
    attachments: readonly ChatPendingAttachment[],
  ): Promise<boolean> => {
    if (sendingRef.current) return false
    if (rateLimitUntil !== null && rateLimitUntil > Date.now()) {
      setNotice(t('chat.rateLimited', { seconds: Math.max(1, Math.ceil((rateLimitUntil - Date.now()) / 1_000)) }))
      return false
    }
    sendingRef.current = true
    setSending(true)
    setNotice(null)
    try {
      const existing = activeRef.current
      const sessionId = existing ?? await createAndSelect()
      if (sessionId === null) return false
      if (existing === null) {
        // 前台新建会话同样先对齐模型，首条消息才与输入区显示的模型一致；
        // 岗位绑定已切过模型时不再被全局默认覆盖。
        const roleBound = roleBoundRef.current.delete(sessionId)
        const alignment = roleBound ? undefined : await alignSessionModel(sessionId)
        if (alignment !== undefined) {
          setNotice(alignment)
          return false
        }
      }
      let content: ReturnType<typeof buildPromptContent>
      try {
        content = buildPromptContent(text, attachments)
      } catch (error: unknown) {
        setNotice(error instanceof Error ? error.message : String(error))
        return false
      }
      const answer = await window.lcoder.call('session', 'prompt', {
        request: {
          requestId: newRequestId(),
          sessionId,
          mode: 'queue',
          content,
        },
      })
      if (!answer.ok) {
        setNotice(`${answer.error.code}: ${answer.error.message}`)
        return false
      }
      // 会话属于台账的失败步骤时，人工续跑立刻把该步切回运行中并记下用量基线。
      beginRunTurn(sessionId)
      return true
    } finally {
      sendingRef.current = false
      setSending(false)
    }
  }, [alignSessionModel, beginRunTurn, createAndSelect, rateLimitUntil, t])

  const stop = useCallback(async (): Promise<void> => {
    const sessionId = activeRef.current
    if (sessionId === null) return
    const answer = await window.lcoder.call('session', 'cancel', { request: { sessionId } })
    if (!answer.ok) setNotice(`${answer.error.code}: ${answer.error.message}`)
  }, [])

  /** 手动压缩当前会话上下文：宿主以 `/compact` 命令提供等价接口。 */
  const compactContext = useCallback(async (): Promise<boolean> => {
    const sessionId = activeRef.current
    if (sessionId === null) return false
    const outcome = await runCommand(sessionId, '/compact')
    if (!outcome.ok) {
      setNotice(`${t('chat.contextCompactFailed')} ${outcome.text}`)
      return false
    }
    setNotice(t('chat.contextCompactDone'))
    return true
  }, [t])

  /** 清空上下文：新开一条干净会话；画布与历史都由宿主保留。 */
  const restartSession = useCallback(async (): Promise<boolean> => {
    if (sendingRef.current) return false
    const created = await createAndSelect()
    if (created === null) return false
    setNotice(t('chat.contextRestartDone'))
    return true
  }, [createAndSelect, t])

  const rename = useCallback(async (title: string): Promise<boolean> => {
    const sessionId = activeRef.current
    if (sessionId === null) return false
    const answer = await window.lcoder.call('session', 'rename', { request: { sessionId, title } })
    if (!answer.ok) {
      setNotice(`${answer.error.code}: ${answer.error.message}`)
      return false
    }
    setTitles(current => ({ ...current, [sessionId]: title }))
    return true
  }, [])

  const answer = useCallback(async (
    interaction: PendingInteraction,
    outcome: EventOutcome,
  ): Promise<AnswerResult> => {
    try {
      await window.lcoder.eventResult(interaction.clientId, interaction.eventId, outcome)
      // 主进程回执成功后 resolve 权威快照并广播；渲染端不再本地删，避免双源。
      return { ok: true }
    } catch (error: unknown) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
  }, [])

  /** 任务卡或中性兜底入口请求作答：接收要展示的交互 id 集合，弹窗留在 App 层打开。 */
  const openAnswers = useCallback((ids: readonly string[]): void => {
    if (ids.length > 0) setAnswerIds(ids)
  }, [])

  const selectModel = useCallback(async (
    provider: string,
    model: string,
    reasoningEffort?: string,
  ): Promise<boolean> => {
    const sessionId = activeRef.current ?? await createAndSelect()
    if (sessionId === null) return false
    const request = {
      sessionId,
      provider,
      model,
      ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
    }
    let answer = await window.lcoder.call('session', 'selectModel', { request })
    // 云路由的模型目录由 `/v1/models` 同步进宿主；目录还没热时先刷一次再重试一次。
    if (!answer.ok && provider.startsWith('lcoder-cloud') && answer.error.code === 'session/model-unavailable') {
      await window.lcoder.call('lcoderCloud', 'models', {}).catch(() => null)
      answer = await window.lcoder.call('session', 'selectModel', { request })
    }
    if (!answer.ok) {
      setNotice(`${answer.error.code}: ${answer.error.message}`)
      return false
    }
    return true
  }, [createAndSelect])

  useEffect(() => {
    if (templateToast === null) return
    const timer = window.setTimeout(() => { setTemplateToast(null) }, 2600)
    return () => { window.clearTimeout(timer) }
  }, [templateToast])

  const chooseWorkspace = useCallback(async (workspace: WorkspaceRow): Promise<ProjectScope | null> => {
    setProjectNotice(null)
    let scope = await ensureScopeSession(workspace, sessions, WORKBENCH_PRESET)
    if (!scope.ok) scope = await ensureScopeSession(workspace, sessions)
    if (!scope.ok) {
      setProjectNotice(scope.message)
      return null
    }
    const next: ProjectScope = {
      workspaceId: workspace.workspaceId,
      path: workspace.path,
      title: workspace.title,
      scopeSessionId: scope.sessionId,
    }
    setProject(next)
    localStorage.setItem(PROJECT_KEY, JSON.stringify(next))
    setRequirementStateFilter(current => ({ seq: current.seq + 1, value: '' }))
    setTaskStageFilter(null)
    setTaskRequirement(null)
    setPage('dashboard')
    await loadSessions()
    return next
  }, [loadSessions, sessions])

  /**
   * 模板释放成功后打开新工作区，并把用户在向导里选的皮肤写入设计系统。
   * @param created - 创建的目录、模板与皮肤。
   * @returns 打开结果；失败原因交回向导展示。
   */
  const openCreatedProject = useCallback(async (created: StarterCreatedProject): Promise<StarterCreatedResult> => {
    try {
      const answer = await openWorkspace(created.targetDir)
      if (!answer.ok) return { ok: false, message: t('projects.openFailed', { detail: answer.message }) }
      const scope = await chooseWorkspace(answer.workspace)
      if (scope === null) return { ok: false, message: t('projects.openFailed', { detail: answer.workspace.path }) }
      try {
        const files = buildDesignSystemFiles(resolvePrototypeLibrary(created.libraryId))
        await syncDesignSystem({
          sessionId: scope.scopeSessionId,
          portal: 'default',
          tokensCss: files['tokens.css'],
          baseCss: files['base.css'],
          designSpec: files['DESIGN.md'],
          manifestJson: files['manifest.json'],
        })
      } catch (cause: unknown) {
        setTemplateToast(t('easy.skinFailed', { detail: cause instanceof Error ? cause.message : String(cause) }))
      }
      experience.setMode('easy')
      return { ok: true }
    } catch (cause: unknown) {
      return {
        ok: false,
        message: t('projects.openFailed', { detail: cause instanceof Error ? cause.message : String(cause) }),
      }
    }
  }, [chooseWorkspace, experience, t])

  /** 后台发起成功后把会话从空白壳改成运行中：否则对话页会把空白会话当作未使用而隐藏。 */
  const markSessionRunning = useCallback((sessionId: string, agentPreset: string, cwd: string): void => {
    const stamp = Date.now()
    setSessions((current) => {
      const existing = current.find(item => item.sessionId === sessionId)
      const next: SessionSummary = {
        ...(existing ?? { sessionId, cwd, agentPreset }),
        sessionId,
        updatedAt: stamp,
        running: true,
        blank: false,
      }
      return sortSessions([...current.filter(item => item.sessionId !== sessionId), next])
    })
  }, [])

  /**
   * 新建会话并发出一条提示词。
   * @param prompt - 首条指令正文。
   * @param agentPreset - 会话使用的角色 preset。
   * @param route - true 时切到该会话的对话页；false 只登记进列表。
   * @param taskId - 这条会话针对的任务；给了就先 `/task_bind` 认领，认领失败不发提示词。
   * @returns 成功与回执文案；失败带可展示的原因。
   */
  const launchSession = useCallback(async (
    prompt: string,
    agentPreset = WORKBENCH_PRESET,
    route = true,
    taskId?: string,
    label?: string,
  ): Promise<{
    readonly ok: boolean
    readonly message: string
    readonly sessionId?: string
  }> => {
    if (project === null) return { ok: false, message: t('flow.projectMissing') }
    const created = await window.lcoder.call('session', 'create', {
      request: { workspaceId: project.workspaceId, agentPreset },
    })
    if (!created.ok) return { ok: false, message: `${created.error.code}: ${created.error.message}` }
    const value = created.value
    if (!isRecord(value) || typeof value.sessionId !== 'string') {
      return { ok: false, message: 'session.create 返回了无法识别的会话' }
    }
    const sessionId = value.sessionId
    if (label !== undefined && label.trim() !== '') {
      const cleanLabel = label.trim()
      setSessionLabels(current => ({ ...current, [sessionId]: cleanLabel }))
      setTitles(current => ({ ...current, [sessionId]: cleanLabel }))
      void window.lcoder.call('session', 'rename', { request: { sessionId, title: cleanLabel } }).catch(() => {
        // 重命名失败不影响会话主流程。
      })
    }
    // 先登记进列表：首帧可能早于 session/list 回来，没有 preset 就会把立项指令摊开。
    setSessions(current => sortSessions([
      ...current.filter(item => item.sessionId !== sessionId),
      {
        sessionId,
        updatedAt: Date.now(),
        running: false,
        blank: true,
        cwd: project.path,
        agentPreset,
      },
    ]))
    if (taskId !== undefined) {
      // 认领先于首条消息：工具面在第一次求值时就按这条任务装配，模型不会先拿到未归属面。
      const bound = await runCommand(sessionId, `/task_bind ${taskId}`)
      if (!bound.ok) {
        // 认领失败就不发提示词：否则模型按未归属面开工，写出的东西不归这条任务。
        return { ok: false, message: t('flow.taskBindFailed', { taskId, detail: bound.text }) }
      }
      // 认领改写了任务的会话归属，看板与详情要立刻读到，不能等下一次手动刷新。
      projection.reload()
    }
    // 岗位绑定了专属模型就优先它；没有绑定时按云端可选集合对齐。
    const roleBound = await applyRoleModel(sessionId, agentPreset)
    if (!roleBound) {
      const alignment = await alignSessionModel(sessionId)
      if (alignment !== undefined) return { ok: false, message: alignment }
    }
    if (isIntakePreset(agentPreset)) {
      // 宿主按首条消息起的标题对访谈没有意义；改成本地化的固定标题。
      const title = t('intake.sessionTitle')
      const failure = await titleIntakeSession(
        (namespace, method, args) => window.lcoder.call(namespace, method, args),
        sessionId,
        title,
      )
      if (failure === null) setTitles(current => ({ ...current, [sessionId]: title }))
      else setNotice(t('intake.titleFailed', { detail: failure }))
    }
    const sent = await window.lcoder.call('session', 'prompt', {
      request: {
        requestId: newRequestId(),
        sessionId,
        mode: 'queue',
        content: [{ type: 'text', text: prompt }],
      },
    })
    if (!sent.ok) return { ok: false, message: `${sent.error.code}: ${sent.error.message}` }
    // 指令已入队：立即转成运行中，首帧与 session/list 回来前也不会被当作空白壳隐藏。
    markSessionRunning(sessionId, agentPreset, project.path)
    if (!route) backgroundSessionRef.current = sessionId
    const message = t('flow.startSent', { id: sessionId.slice(0, 8) })
    // route=false 时后台发起：会话只登记进列表，不抢占当前页面。
    if (route) {
      selectSession(sessionId)
      setPage('chat')
    }
    await loadSessions()
    // session/list 可能晚于首帧返回旧的 running=false；后台会话在对话页入口处再确认一次运行态。
    if (!route && backgroundSessionRef.current === sessionId) {
      markSessionRunning(sessionId, agentPreset, project.path)
    }
    return { ok: true, message, sessionId }
  }, [alignSessionModel, applyRoleModel, loadSessions, markSessionRunning, project, projection.reload, selectSession, t])

  const startSession = useCallback(async (prompt: string, agentPreset?: string, taskId?: string, label?: string) => {
    return launchSession(prompt, agentPreset, false, taskId, label)
  }, [launchSession])

  const continueSession = useCallback(async (
    sessionId: string,
    prompt: string,
    openChat = true,
    label?: string,
  ): Promise<{ readonly ok: boolean; readonly message: string; readonly sessionId?: string }> => {
    if (label !== undefined && label.trim() !== '') {
      const cleanLabel = label.trim()
      setSessionLabels(current => ({ ...current, [sessionId]: cleanLabel }))
      setTitles(current => ({ ...current, [sessionId]: cleanLabel }))
      void window.lcoder.call('session', 'rename', { request: { sessionId, title: cleanLabel } }).catch(() => {
        // 重命名失败不影响会话主流程。
      })
    }
    const existing = sessions.find(item => item.sessionId === sessionId)
    // 恢复旧会话前先对齐模型：旧记录可能还指向已下线模型，岗位绑定也可能刚改过。
    await alignRestoredSessionModel(sessionId, existing?.agentPreset)
    const sent = await window.lcoder.call('session', 'prompt', {
      request: {
        requestId: newRequestId(),
        sessionId,
        mode: 'queue',
        content: [{ type: 'text', text: prompt }],
      },
    })
    if (!sent.ok) return { ok: false, message: `${sent.error.code}: ${sent.error.message}` }
    beginRunTurn(sessionId)
    markSessionRunning(sessionId, existing?.agentPreset ?? WORKBENCH_PRESET, existing?.cwd ?? project?.path ?? '')
    if (openChat) {
      selectSession(sessionId)
      setPage('chat')
    }
    await loadSessions()
    return { ok: true, message: t('flow.startSent', { id: sessionId.slice(0, 8) }), sessionId }
  }, [alignRestoredSessionModel, beginRunTurn, loadSessions, markSessionRunning, project?.path, selectSession, sessions, t])

  const openSession = useCallback((sessionId: string): void => {
    selectSession(sessionId)
    setPage('chat')
  }, [selectSession])

  /**
   * 工作室请求在主窗打开协作会话：列表里没有时先刷新，再切到对话页选中它。
   * @param sessionId - 工作室当前的协作会话号。
   */
  const focusSessionInMainWindow = useCallback(async (sessionId: string): Promise<void> => {
    if (!sessionsRef.current.some(item => item.sessionId === sessionId)) await loadSessions()
    openSession(sessionId)
  }, [loadSessions, openSession])

  useEffect(() => {
    const off = window.lcoder.onFocusSession((sessionId) => { void focusSessionInMainWindow(sessionId) })
    return off
  }, [focusSessionInMainWindow])

  // 切到对话页时把最近一次后台运行的会话带到眼前：active 为空或已结束时直接打开它，
  // 用户不必在「流程执行记录」里自己找正在跑的生成会话。
  useEffect(() => {
    if (page !== 'chat') return
    const pending = backgroundSessionRef.current
    if (pending === null) return
    const target = sessions.find(item => item.sessionId === pending)
    if (target === undefined || !target.running) {
      backgroundSessionRef.current = null
      return
    }
    if (active !== null) {
      const current = sessions.find(item => item.sessionId === active)
      if (current?.running === true) return
    }
    backgroundSessionRef.current = null
    selectSession(pending)
  }, [active, page, selectSession, sessions])

  /**
   * 打开需求页；带入口意图时交给页内执行一次（立项向导或指定需求详情）。
   * @param intent - 可选入口意图，不带时按导航直达处理。
   */
  const openRequirements = useCallback((intent?: { readonly kind: 'intake' } | { readonly kind: 'focus'; readonly id: string }): void => {
    setRequirementStateFilter(current => ({ seq: current.seq + 1, value: '' }))
    if (intent !== undefined) {
      requirementIntentSeq.current += 1
      setRequirementIntent({ seq: requirementIntentSeq.current, ...intent })
    }
    setPage('requirements')
  }, [])

  /**
   * 打开需求页并带上状态筛选。
   * @param value - 需求状态；'' 表示全部。
   */
  const openRequirementsFiltered = useCallback((value: string): void => {
    setRequirementStateFilter(current => ({ seq: current.seq + 1, value }))
    setPage('requirements')
  }, [])

  /**
   * 打开任务页；可带漏斗阶段筛选。
   * @param stage - 可选阶段筛选，不带时按导航直达处理。
   */
  const openTasks = useCallback((stage?: TaskStage): void => {
    setTaskStageFilter(stage ?? null)
    setTaskRequirement(null)
    setPage('tasks')
  }, [])

  // 立项浮卡的确认入口：向既有立项会话发「确认需求」，不新建会话、不跳转对话。
  const confirmIntake = useCallback(async (sessionId: string): Promise<{ readonly ok: boolean; readonly message: string }> => {
    const answer = await window.lcoder.call('session', 'prompt', {
      request: {
        requestId: newRequestId(),
        sessionId,
        mode: 'queue',
        content: [{ type: 'text', text: INTAKE_CONFIRM_PROMPT }],
      },
    })
    if (!answer.ok) return { ok: false, message: `${answer.error.code}: ${answer.error.message}` }
    return { ok: true, message: t('flow.startSent', { id: sessionId.slice(0, 8) }) }
  }, [t])

  const startIntake = useCallback(async (prompt: string) => {
    // 即便向导已经打开，非空项目也不再允许开新立项。
    if (hasIntakeWork(projection.projection)) return { ok: false, message: t('intake.blocked') }
    setIntakeResult(null)
    // 立项后台发起：留在需求页，进度由操作浮卡接管，提问卡走非对话页浮层。
    const answer = await launchSession(prompt, INTAKE_PRESET_ID, false)
    if (answer.ok && answer.sessionId !== undefined) {
      setIntakeResult({ message: answer.message, sessionId: answer.sessionId })
    }
    return { ok: answer.ok, message: answer.message, ...(answer.sessionId === undefined ? {} : { sessionId: answer.sessionId }) }
  }, [launchSession, projection.projection, t])

  const dismissWelcome = useCallback(() => {
    markWelcomeSeen(browserStorage())
    setShowWelcome(false)
  }, [])

  const openAccount = useCallback(() => {
    setReturnPage(page)
    setPage('account')
  }, [page])

  const catalogView: ChatModelCatalog = useMemo(() => modelCatalogOf(catalog.value), [catalog.value])
  // 流程岗位显示名：内置 preset 名册在前，云端人才名覆盖同名 id。
  const flowRoleNames = useMemo(() => {
    const names: Record<string, string> = {}
    for (const row of talents.builtins) {
      if (row.name !== undefined) names[row.id] = row.name
    }
    return { ...names, ...talents.presetNames }
  }, [talents.builtins, talents.presetNames])
  const mergedProjection = useMemo(() => {
    const values: Record<string, unknown> = { ...chat.projections }
    const live = active === null ? undefined : control.bySession[active]
    if (live !== undefined) {
      for (const [key, entry] of Object.entries(live)) {
        if (entry.seq > chat.projectionSeq || !(key in values)) values[key] = entry.value
      }
    }
    return values
  }, [active, chat.projectionSeq, chat.projections, control.bySession])
  const recorded = useMemo(() => recordedModelOf(mergedProjection.modelSelection), [mergedProjection.modelSelection])
  // 云端列表就绪时它就是唯一可选集合；展示名只用于界面。
  const cloudRoute = catalogView.options.find(option => option.provider.startsWith('lcoder-cloud'))
  const cloudProviderId = cloudRoute?.provider ?? 'lcoder-cloud'
  const cloudProviderName = cloudRoute?.providerName ?? cloudProviderId
  const cloudOptions = useMemo(() => {
    const base = cloudModels.list.kind === 'ready'
      ? cloudModelOptions(cloudModels.list.models, cloudProviderId, cloudProviderName)
      : []
    // 云端模型列表只给展示名；思考等级仍以宿主目录声明的档位为准。
    return base.map((option) => {
      const host = catalogView.options.find(item => item.provider === option.provider && item.model === option.model)
      return host?.reasoning === undefined ? option : { ...option, reasoning: host.reasoning }
    })
  }, [catalogView.options, cloudModels.list, cloudProviderId, cloudProviderName])
  const cloudReconcile = useMemo(
    () => cloudModels.list.kind === 'ready'
      ? reconcileChatModel(recorded, cloudOptions)
      : { selection: undefined, dropped: null, select: null },
    [cloudModels.list.kind, cloudOptions, recorded],
  )
  const modelOptions: readonly ChatModelOption[] = cloudModels.list.kind === 'ready'
    ? cloudOptions
    : cloudModels.list.kind === 'empty' ? [] : catalogView.options
  const rateLimitSeconds = rateLimitUntil === null ? 0 : Math.max(1, Math.ceil((rateLimitUntil - clock) / 1000))
  const availability = useMemo<ChatModelAvailability>(() => {
    if (rateLimitSeconds > 0) return { kind: 'rate-limited', seconds: rateLimitSeconds }
    if (cloudModels.list.kind === 'ready') return { kind: 'ready' }
    if (cloudModels.list.kind === 'empty') return { kind: 'cloud-empty' }
    if (cloudModels.list.kind === 'unknown') return { kind: 'unknown', detail: cloudModels.list.detail }
    if (catalog.error !== null) return { kind: 'unknown', detail: catalog.error }
    return modelAvailabilityOf(catalog.value)
  }, [catalog.error, catalog.value, cloudModels.list, rateLimitSeconds])
  const selection = cloudModels.list.kind === 'ready'
    ? cloudReconcile.selection
    : cloudModels.list.kind === 'empty' ? undefined : currentChatModel(recorded, catalogView.defaultChoice)
  const limits = imageLimitsOf(mergedProjection.imageLimits)

  // 发起会话是命令式回调，读不到同一次渲染里的局部变量；把最近一次列表快照交给 ref。
  useEffect(() => {
    launchCloudRef.current = {
      kind: cloudModels.list.kind === 'ready' || cloudModels.list.kind === 'empty'
        ? cloudModels.list.kind
        : 'unknown',
      options: cloudOptions,
      selection,
    }
  }, [cloudModels.list.kind, cloudOptions, selection])

  // 429 的等待时间要连续走秒，到期后自动解除禁用；期间发送按钮保持禁用。
  useEffect(() => {
    if (rateLimitUntil === null) return
    const timer = setInterval(() => { setClock(Date.now()) }, 1_000)
    return () => { clearInterval(timer) }
  }, [rateLimitUntil])

  useEffect(() => {
    if (rateLimitUntil !== null && clock >= rateLimitUntil) setRateLimitUntil(null)
  }, [clock, rateLimitUntil])

  const fallbackTried = useRef(new Set<string>())
  /** 本地记录已下线时把会话切到列表第一条；同一条会话与目标只尝试一次。 */
  useEffect(() => {
    if (active === null || cloudModels.list.kind !== 'ready' || cloudReconcile.select === null) return
    const target = cloudReconcile.select
    const droppedKey = cloudReconcile.dropped?.model ?? 'default'
    const key = `auto\u0000${active}\u0000${target.provider}\u0000${target.model}\u0000${droppedKey}`
    if (fallbackTried.current.has(key)) return
    fallbackTried.current.add(key)
    const dropped = cloudReconcile.dropped
    void selectModel(target.provider, target.model).then((accepted) => {
      if (!accepted) {
        setNotice(t('chat.modelSwitchFailed'))
        return
      }
      if (dropped !== null) setNotice(t('chat.modelFallback', { model: target.modelName }))
    })
  }, [active, cloudModels.list.kind, cloudReconcile, selectModel, t])

  /** 同一个失败对象只处理一次；回合重开清空，避免回退在模型列表里来回跳。 */
  const handledFailure = useRef<typeof chat.failure>(null)

  /** 云端错误按 code 分支：429 退避，403 提示模型下线并回退到列表第一条。 */
  useEffect(() => {
    const failure = chat.failure
    if (failure === null) {
      handledFailure.current = null
      return
    }
    if (handledFailure.current === failure) return
    handledFailure.current = failure
    if (failure.code === 'rate_limited') {
      setRateLimitUntil(Date.now() + (failure.retryAfterSeconds ?? 30) * 1_000)
      setClock(Date.now())
      return
    }
    if (failure.code !== 'model_not_allowed' || active === null) return
    const target = cloudOptions.find(option => option.model !== recorded?.model) ?? cloudOptions[0]
    if (target === undefined) {
      setNotice(t('chat.cloudModelsEmpty'))
      return
    }
    const key = `not-allowed\u0000${active}\u0000${target.model}`
    if (fallbackTried.current.has(key)) return
    fallbackTried.current.add(key)
    void selectModel(target.provider, target.model).then((accepted) => {
      setNotice(accepted ? t('chat.modelNotAllowed', { model: target.modelName }) : t('chat.modelSwitchFailed'))
    })
  }, [active, chat.failure, cloudOptions, recorded, selectModel, t])
  const usage = contextUsageOf(mergedProjection.contextPressure)
  /** 台账里仍有未完成步骤的会话：跟随实时过程流，人工续跑时也拿得到发送前的用量基线。 */
  const ledgerSessionIds = useMemo(() => {
    const ids: string[] = []
    const unfinished = [...taskRuns]
      .filter(run => summarizeTaskRun(run).status !== 'done')
      .sort((left, right) => right.runSeq - left.runSeq)
    for (const run of unfinished) {
      for (const step of run.steps) {
        if (step.sessionId === undefined || ids.includes(step.sessionId)) continue
        ids.push(step.sessionId)
        if (ids.length >= LEDGER_FOLLOW_LIMIT) return ids
      }
    }
    return ids
  }, [taskRuns])
  const ledgerFeeds = useOpLiveFeeds(ledgerSessionIds)
  const ledgerFeedsRef = useRef(ledgerFeeds)
  ledgerFeedsRef.current = ledgerFeeds
  /** 执行台账的会话信号：结束一轮时把模型与 Token 记进记录。 */
  const taskRunSignals = useCallback((sessionId: string): TaskRunSessionSignal => {
    const table = control.bySession[sessionId]
    const recorded = recordedModelOf(table?.modelSelection?.value)
    const model = recorded?.model
    const reported = ledgerFeedsRef.current[sessionId]?.usage
    if (reported !== undefined) {
      const reportedCost = estimateRunCostCny(model, reported)
      return {
        ...(model === undefined ? {} : { model }),
        usage: { ...reported, ...(reportedCost === undefined ? {} : { costCny: reportedCost }) },
      }
    }
    const used = contextUsageOf(table?.contextPressure?.value).used
    const inputTokens = used === undefined ? 0 : Math.max(0, Math.round(used))
    const base = { inputTokens, cacheReadTokens: 0, outputTokens: 0 }
    const cost = estimateRunCostCny(model, base)
    return {
      ...(model === undefined ? {} : { model }),
      ...(used === undefined
        ? {}
        : { usage: { ...base, ...(cost === undefined ? {} : { costCny: cost }) } }),
    }
  }, [control.bySession])
  /** 台账里是否还有运行中或需处理的执行；左侧导航用一个小圆点提示。 */
  const historyAttention = useMemo(
    () => taskRuns.some((run) => {
      const status = summarizeTaskRun(run).status
      return status === 'running' || status === 'failed'
    }),
    [taskRuns],
  )

  /** 打开执行历史页；带 runId 时选中浮卡对应的那一轮。 */
  const openHistory = useCallback((runId: string | null): void => {
    if (runId !== null) setTaskHistoryFocus(runId)
    setPage('history')
  }, [])

  /** 历史页失败项的「重新装配并预览」：只重装磁盘上的外壳与分片，不调用模型。 */
  const reassembleHistoryRun = useCallback(async (
    run: TaskRunRecord,
  ): Promise<{ readonly ok: boolean; readonly message: string }> => {
    const sessionId = run.steps.find(step => step.sessionId !== undefined)?.sessionId
    if (sessionId === undefined) {
      return { ok: false, message: t('taskHistory.action.sessionUnavailable') }
    }
    try {
      const result = await reassemblePrototype({ sessionId, allowPartial: true })
      if (!result.staged) {
        return {
          ok: false,
          message: result.reason ?? t('taskHistory.action.reassembleFailed'),
        }
      }
      // 装配成功不等于每一步都落了盘：按已装配端与分片数量核对，只把真正覆盖的步骤收口。
      if (project !== null && runCoveredByAssembly(run, result)) {
        for (const step of run.steps) {
          updateRunStep(project.path, run.runId, step.stepId, { status: 'done', errorSummary: null })
        }
        reconcileRunStatus(project.path, run.runId)
      }
      projection.reload()
      return {
        ok: true,
        message: t('taskHistory.action.reassembleDone', {
          count: result.chunkCounts.user + result.chunkCounts.admin,
        }),
      }
    } catch (cause: unknown) {
      return {
        ok: false,
        message: t('taskHistory.action.reassembleFailedDetail', {
          detail: cause instanceof Error ? cause.message : String(cause),
        }),
      }
    }
  }, [project, projection.reload, t])

  /** 读一次工作区文件：文件存在且修改时刻不早于本轮开始时，才算本轮真的落了盘。 */
  const artifactSettled = useCallback(async (path: string, startedAt: number): Promise<boolean> => {
    const scope = project?.scopeSessionId
    if (scope === undefined) return false
    return artifactSettledThisRun(
      (namespace, method, args) => window.lcoder.call(namespace, method, args),
      scope,
      path,
      startedAt,
    )
  }, [project?.scopeSessionId])

  /**
   * 历史页「继续执行剩余步骤」：原型轮次交给原型页按台账重建计划并自动串行续跑；
   * 其余任务先核对磁盘产物，已落盘的步骤直接收口，再从第一个缺失步的会话续跑。
   * @param run - 历史页选中的一轮执行。
   * @returns 续跑或装配的回执文案。
   */
  const resumeHistoryRun = useCallback(async (
    run: TaskRunRecord,
  ): Promise<{ readonly ok: boolean; readonly message: string }> => {
    if (run.kind === 'prototype') {
      // 原型轮次没有可复用的单步会话：交给原型页重建剩余计划，避免把续跑发回蓝图会话。
      const handler = prototypeResumeRef.current
      return handler === null
        ? { ok: false, message: t('taskHistory.action.resumeUnavailable') }
        : handler(run)
    }
    if (project === null) return { ok: false, message: t('flow.projectMissing') }
    const path = project.path
    let target: TaskRunStep | undefined
    for (const step of run.steps) {
      if (step.status === 'done') continue
      const artifact = prototypeStepArtifactPath(step.stepId)
      if (artifact !== null && await artifactSettled(artifact, run.startedAt)) {
        updateRunStep(path, run.runId, step.stepId, { status: 'done', errorSummary: null })
        continue
      }
      target ??= step
    }
    reconcileRunStatus(path, run.runId)
    if (target === undefined) return reassembleHistoryRun(run)
    const sessionId = target.sessionId
    if (sessionId === undefined) {
      return { ok: false, message: t('taskHistory.action.sessionUnavailable') }
    }
    const reported = ledgerFeedsRef.current[sessionId]?.usage
    updateRunStep(path, run.runId, target.stepId, { status: 'running', errorSummary: null })
    ledgerTurnsRef.current.set(sessionId, {
      projectPath: path,
      runId: run.runId,
      stepId: target.stepId,
      usage: {
        inputTokens: reported?.inputTokens ?? 0,
        cacheReadTokens: reported?.cacheReadTokens ?? 0,
        outputTokens: reported?.outputTokens ?? 0,
      },
      resumedAt: Date.now(),
    })
    const sent = await continueSession(sessionId, RESUME_RUN_PROMPT, false)
    if (!sent.ok) {
      ledgerTurnsRef.current.delete(sessionId)
      updateRunStep(path, run.runId, target.stepId, { status: 'failed', errorSummary: sent.message })
      reconcileRunStatus(path, run.runId)
      return { ok: false, message: sent.message }
    }
    return { ok: true, message: t('taskHistory.action.continueSent') }
  }, [artifactSettled, continueSession, project, reassembleHistoryRun, t])
  const running = active !== null && sessions.find(item => item.sessionId === active)?.running === true
  // 回合在跑或正文还在流时冻结背景漂移；两者都不是时恢复。
  const busy = running || chat.attempt !== null
  // 对话页与办公室只显示当前项目的会话；需求页等后台观察仍读完整 sessions。
  const visibleSessions = useMemo(
    () => visibleSessionsOf(sessions, project, workspaces.items, active),
    [active, project, sessions, workspaces.items],
  )

  useEffect(() => {
    if (project === null || active === null || sessions.length === 0) return
    if (visibleSessions.some(item => item.sessionId === active)) return
    const fallback = visibleSessions[0]?.sessionId ?? null
    if (fallback !== null) {
      selectSession(fallback)
      return
    }
    closeStream()
    setActive(null)
    activeRef.current = null
  }, [active, closeStream, project, selectSession, sessions.length, visibleSessions])
  // 原型页的工作室需要一个需求上下文；投影按编号升序，这里翻成新到旧。
  const requirementIds = useMemo(
    () => projection.projection.requirements.map(row => row.id).reverse(),
    [projection.projection.requirements],
  )

  const gateKind: 'booting' | 'cloud-error' | 'signed-out' | 'ready' =
    host.kind !== 'ready'
      ? 'booting'
      : cloud.state !== null && cloud.state.signedIn
        ? 'ready'
        : cloud.error !== null && cloud.state === null
          ? 'cloud-error'
          : cloud.state === null ? 'booting' : 'signed-out'

  const [chatSidebarOpen, setChatSidebarOpen] = useState(true)
  const [chatSidebarWidth, setChatSidebarWidth] = useState(storedChatSidebarWidth)
  /** 左侧导航一键收起：只影响非对话页，收起后留 54px 纯图标轨道。 */
  const [leftNavCollapsed, setLeftNavCollapsed] = useState(storedLeftNavCollapsed)
  useEffect(() => {
    try {
      browserStorage()?.setItem(LEFT_NAV_COLLAPSED_KEY, leftNavCollapsed ? '1' : '0')
    } catch {
      // 存储不可用时只保留本次会话的收起态，不影响导航。
    }
  }, [leftNavCollapsed])
  useEffect(() => {
    if (page !== 'chat') setChatSidebarOpen(true)
  }, [page])
  useEffect(() => {
    setActiveRunId(null)
  }, [project?.path])
  useEffect(() => {
    try {
      browserStorage()?.setItem(CHAT_SIDEBAR_WIDTH_KEY, String(chatSidebarWidth))
    } catch {
      // 存储不可用时保持本次会话的宽度，不影响拖拽。
    }
  }, [chatSidebarWidth])

  const nav = useMemo(() => ({
    top: NAV_TOP.map(item => ({ ...item, label: t(item.key) })),
    bottom: NAV_BOTTOM.map(item => ({ ...item, label: t(item.key) })),
  }), [t])

  const pageTitle = useMemo(() => {
    if (page === 'account') return t('account.pageTitle')
    if (page === 'chat') return t('nav.chat')
    const item = [...NAV_TOP, ...NAV_BOTTOM].find(entry => entry.id === page)
    return t(item?.key ?? 'nav.dashboard')
  }, [page, t])

  const navButton = (item: { readonly id: PageId; readonly label: string; readonly icon: LucideIcon }): JSX.Element => {
    const Icon = item.icon
    const selected = page === item.id
    return (
      <button
        key={item.id}
        type="button"
        data-testid={`nav-${item.id}`}
        className={selected ? 'nav-item active' : 'nav-item'}
        data-tip={leftNavCollapsed ? item.label : undefined}
        aria-current={selected ? 'page' : undefined}
        onClick={() => {
          if (item.id === 'prototype') setPrototypeContext(null)
          if (item.id === 'prototype-library') setLibrarySection(undefined)
          if (item.id === 'requirements') setRequirementStateFilter(current => ({ seq: current.seq + 1, value: '' }))
          if (item.id === 'tasks') {
            setTaskStageFilter(null)
            setTaskRequirement(null)
          }
          setPage(item.id)
        }}
      >
        <Icon className="nav-icon" aria-hidden="true" />
        <span className="nav-label">{item.label}</span>
        {item.id === 'history' && historyAttention ? (
          <span className="nav-attention-dot" data-testid="nav-history-attention" aria-hidden="true" />
        ) : null}
      </button>
    )
  }

  return (
    <div
      className="app"
      {...(gateKind === 'booting' ? {} : { 'data-lcoder-state': gateKind })}
      data-running={busy ? 'true' : 'false'}
    >
      {gateKind !== 'ready' && <GateChrome />}

      {gateKind !== 'ready' && (
        <GateView
          kind={gateKind}
          t={t}
          host={host}
          failure={cloud.error}
          showWelcome={showWelcome}
          onRetry={() => { void cloud.refresh() }}
          onSignIn={dismissWelcome}
          onSkipWelcome={dismissWelcome}
          onAuthenticated={async () => {
            dismissWelcome()
            await cloud.refresh()
          }}
        />
      )}

      {gateKind === 'ready' && (
        <main className="shell" data-testid="workspace">
          <nav
            className={page === 'chat'
              ? `nav nav-chat${chatSidebarOpen ? '' : ' nav-collapsed'}`
              : `nav${leftNavCollapsed ? ' nav-rail-collapsed' : ''}`}
            data-testid="nav"
            style={page === 'chat' && chatSidebarOpen
              ? { width: chatSidebarWidth, flexBasis: chatSidebarWidth }
              : undefined}
          >
            {page === 'chat'
              ? (
                <ChatSidebar
                  t={t}
                  sessions={visibleSessions}
                  titles={titles}
                  active={active}
                  talentNames={talents.presetNames}
                  tasks={projection.projection.tasks}
                  runs={taskRuns}
                  activeRunId={activeRunId}
                  width={chatSidebarWidth}
                  onResize={setChatSidebarWidth}
                  onSelect={selectSession}
                  onSelectRun={setActiveRunId}
                  onCreate={createSession}
                  onBack={() => { setPage(prevPageRef.current === 'chat' ? 'dashboard' : prevPageRef.current) }}
                  onCollapse={() => { setChatSidebarOpen(false) }}
                />
              )
              : (
                <>
                  <div className="nav-header">
                    <span className="nav-avatar" aria-hidden="true" />
                    <span className="nav-head-text">
                      <span className="nav-brand">{project === null ? t('app.name') : project.title}</span>
                    </span>
                    <button
                      type="button"
                      className="nav-rail-toggle"
                      data-testid="app-sidebar-toggle"
                      data-collapsed={leftNavCollapsed ? 'true' : 'false'}
                      aria-label={leftNavCollapsed ? t('nav.expandSidebar') : t('nav.collapseSidebar')}
                      data-tip={leftNavCollapsed ? t('nav.expandSidebar') : t('nav.collapseSidebar')}
                      onClick={() => { setLeftNavCollapsed(current => !current) }}
                    >
                      {leftNavCollapsed
                        ? <PanelLeftOpen size={15} aria-hidden="true" />
                        : <PanelLeftClose size={15} aria-hidden="true" />}
                    </button>
                  </div>
                  <div className="nav-list window-no-drag">
                    <div className="nav-group-top" data-testid="navgroup-top">
                      {nav.top.map(navButton)}
                    </div>
                    <div className="nav-bottom" data-testid="navgroup-bottom">
                      {nav.bottom.map(navButton)}
                    </div>
                  </div>
                </>
              )}
          </nav>

          <div className="shell-main">
            <Titlebar
              windowState={windowState}
              pageTitle={pageTitle}
              leading={page === 'chat' && !chatSidebarOpen ? (
                <Button
                  variant="ghost"
                  size="sm"
                  isIconOnly
                  data-testid="chat-sidebar-expand"
                  aria-label={t('chat.expandSidebar')}
                  onPress={() => { setChatSidebarOpen(true) }}
                >
                  <PanelLeftOpen size={14} aria-hidden="true" />
                </Button>
              ) : undefined}
              trailing={(
                <ActiveSessionsPopover
                  t={t}
                  studio={studioDock}
                  sessions={sessions}
                  titles={titles}
                  runs={taskRuns}
                  finishedSessionIds={finishedSessionIds}
                  onSelectSession={(sessionId) => {
                    setPage('chat')
                    selectSession(sessionId)
                  }}
                  onOpenHistory={openHistory}
                  onRestoreStudio={() => { void studioDockApi()?.controlPrototypeStudioDock?.('restore') }}
                  onCloseStudio={() => {
                    setStudioDock(null)
                    void studioDockApi()?.controlPrototypeStudioDock?.('close')
                  }}
                />
              )}
            />

            <div className="shell-body">
              {page === 'dashboard' && project !== null && experience.mode === 'easy' && (
                <EasyWorkbench
                  t={t}
                  project={project}
                  requirements={projection.projection.requirements}
                  mode={experience.mode}
                  onModeChange={experience.setMode}
                  onOpenChat={(guide) => {
                    setPage('chat')
                    window.setTimeout(() => {
                      const node = composerRef.current
                      if (node !== null) {
                        node.value = guide
                        node.focus()
                      }
                    }, 50)
                  }}
                  onOpenPrototype={() => {
                    setPrototypeContext(null)
                    setPage('prototype')
                  }}
                  onSaveTemplate={() => { setSaveTemplateOpen(true) }}
                />
              )}

              {page === 'dashboard' && (project === null || experience.mode !== 'easy') && (
                <DashboardPage
                  t={t}
                  project={project}
                  projection={projection.projection}
                  loading={projection.loading}
                  error={projection.error}
                  onReload={projection.reload}
                  requirementIds={requirementIds}
                  presetNames={flowRoleNames}
                  sessions={sessions}
                  onSwitchProject={() => { setPage('projects') }}
                  onExperienceModeChange={experience.setMode}
                  onOpenRequirements={(state) => {
                    if (state === undefined) openRequirements()
                    else openRequirementsFiltered(state)
                  }}
                  onOpenTasks={(stage) => { openTasks(stage) }}
                  onOpenPrototype={(requirementId) => {
                    setPrototypeContext(requirementId ?? null)
                    setPage('prototype')
                  }}
                  onOpenChat={() => { setPage('chat') }}
                  onStartIntake={() => { openRequirements({ kind: 'intake' }) }}
                  onOpenRequirement={(requirementId) => { openRequirements({ kind: 'focus', id: requirementId }) }}
                  onStartSession={startSession}
                  onContinueSession={continueSession}
                  onOpenSession={openSession}
                  onOpenTask={(taskId) => {
                    setTaskRequirement(null)
                    setTaskStageFilter(null)
                    setTaskFocusId(taskId)
                    setPage('tasks')
                  }}
                />
              )}

              {page === 'chat' && (
                <ChatView
                  t={t}
                  sessions={visibleSessions}
                  titles={titles}
                  active={active}
                  chat={chat}
                  notice={notice}
                  sending={sending}
                  running={running}
                  limits={limits}
                  models={modelOptions}
                  selection={selection}
                  availability={availability}
                  usage={usage}
                  composerRef={composerRef}
                  talentNames={talents.presetNames}
                  runs={taskRuns}
                  activeRunId={activeRunId}
                  onSelectRun={setActiveRunId}
                  onSelectSession={selectSession}
                  pending={active === null ? [] : pendingForSession(pending, active)}
                  onAnswer={answer}
                  onSend={send}
                  onStop={() => { void stop() }}
                  onRename={rename}
                  ensureSession={ensureSession}
                  onSelectModel={selectModel}
                  onCompactContext={compactContext}
                  onRestartSession={restartSession}
                />
              )}

              {/* 需求页跨页保持挂载：后台操作的浮卡与轮询状态住在页内，卸载即丢；隐藏而非条件渲染。 */}
              {/* display:contents 让 .page 仍是壳层的有效 flex 子项（flex:1 撑满），隐藏时才 none。 */}
              <div style={page === 'requirements' ? { display: 'contents' } : { display: 'none' }} data-testid="requirements-host">
                <RequirementsPage
                  project={project}
                  projection={projection.projection}
                  sessions={sessions}
                  loading={projection.loading}
                  error={projection.error}
                  intakeResult={intakeResult}
                  onClearIntakeResult={() => { setIntakeResult(null) }}
                  onReload={projection.reload}
                  onStartIntake={startIntake}
                  onStartSession={startSession}
                  runSignals={taskRunSignals}
                  onOpenHistory={openHistory}
                  onConfirmIntake={confirmIntake}
                  presetNames={flowRoleNames}
                  sessionLabels={sessionLabels}
                  awaitingAnswer={pending.length > 0}
                  pending={pending}
                  onAnswerPending={openAnswers}
                  onOpenSession={openSession}
                  onOpenTasks={(requirementId) => {
                    setTaskRequirement(requirementId)
                    setTaskStageFilter(null)
                    setPage('tasks')
                  }}
                  onOpenPrototypeLibrary={() => { setPage('prototype-library') }}
                  onOpenPrototype={(requirementId) => {
                    setPrototypeContext(requirementId)
                    setPage('prototype')
                  }}
                  stateFilter={requirementStateFilter}
                  intent={requirementIntent}
                  t={t}
                />
              </div>

              <div style={page === 'prototype' ? { display: 'contents' } : { display: 'none' }} data-testid="prototype-host">
                <PrototypePage
                  t={t}
                  scopeSessionId={project?.scopeSessionId ?? null}
                  projectPath={project?.path}
                  requirementIds={requirementIds}
                  requirements={projection.projection.requirements}
                  sessions={sessions}
                  onStartSession={startSession}
                  onOpenSession={openSession}
                  runSignals={taskRunSignals}
                  onOpenHistory={openHistory}
                  initialRequirementId={prototypeContext ?? undefined}
                  visible={page === 'prototype'}
                  onOpenRequirements={() => { setPage('requirements') }}
                  onIntermediateSessionsChange={(ids) => { setQuietSessions(new Set(ids)) }}
                  onResumeHandle={registerPrototypeResume}
                  pendingTemplateId={pendingTemplateId}
                  onConsumePendingTemplate={() => { setPendingTemplateId(null) }}
                  onOpenTemplateLibrary={() => {
                    setLibrarySection('templates')
                    setPage('prototype-library')
                  }}
                  canManageOfficialResources={cloud.state?.user?.canManageOfficialResources === true}
                />
              </div>

              {page === 'tasks' && (
                <TasksPage
                  project={project}
                  projection={projection.projection}
                  sessions={sessions}
                  loading={projection.loading}
                  error={projection.error}
                  onReload={projection.reload}
                  onStartSession={startSession}
                  onContinueSession={continueSession}
                  onOpenSession={openSession}
                  runSignals={taskRunSignals}
                  requirementFilter={taskRequirement}
                  onClearRequirementFilter={() => { setTaskRequirement(null) }}
                  stageFilter={taskStageFilter ?? undefined}
                  onClearStageFilter={() => { setTaskStageFilter(null) }}
                  initialTaskId={taskFocusId}
                  onClearInitialTask={() => { setTaskFocusId(null) }}
                  t={t}
                />
              )}

              {page === 'history' && (
                <TaskHistoryPage
                  t={t}
                  project={project}
                  runs={taskRuns}
                  talentNames={talents.presetNames}
                  selectedRunId={taskHistoryFocus}
                  onSelectRun={setTaskHistoryFocus}
                  onOpenSession={openSession}
                  onOpenRequirement={(id) => { openRequirements({ kind: 'focus', id }) }}
                  onOpenTask={(id) => {
                    setTaskRequirement(null)
                    setTaskStageFilter(null)
                    setTaskFocusId(id)
                    setPage('tasks')
                  }}
                  onOpenPrototype={(requirementId) => {
                    setPrototypeContext(requirementId)
                    setPage('prototype')
                  }}
                  onReassemble={reassembleHistoryRun}
                  onResume={resumeHistoryRun}
                  onContinue={(sessionId, prompt) => continueSession(sessionId, prompt, false)}
                />
              )}

              {page === 'projects' && (
                <ProjectsPage
                  items={workspaces.items}
                  current={project}
                  error={projectNotice ?? workspaces.error}
                  t={t}
                  onSelect={(workspace) => { void chooseWorkspace(workspace) }}
                  onOpened={(workspace) => { void chooseWorkspace(workspace) }}
                  onProjectCreated={openCreatedProject}
                />
              )}

              {page === 'settings' && (
                <SettingsPage
                  t={t}
                  prefs={prefs}
                  cloud={cloud.state}
                  onPersonalCenter={openAccount}
                  onCloudChanged={cloud.refresh}
                />
              )}

              {page === 'account' && (
                <PersonalCenter
                  state={cloud.state}
                  t={t}
                  onBack={() => { setPage(returnPage) }}
                />
              )}

              {page === 'office' && (
                <OfficePage
                  t={t}
                  project={project}
                  projection={projection.projection}
                  sessions={visibleSessions}
                  talents={talents}
                  onReload={projection.reload}
                  onOpenSession={openSession}
                  onStartSession={startSession}
                  silentSessionIds={quietSessions}
                />
              )}

              {page === 'talents' && (
                <TalentsPage
                  t={t}
                  signedIn={cloud.state?.signedIn === true}
                  userId={cloud.state?.user?.id ?? null}
                  project={project}
                  talents={talents}
                />
              )}

              {page === 'prototype-library' && (
                <PrototypeLibraryPage
                  t={t}
                  initialSection={librarySection}
                  project={project === null ? null : { path: project.path, title: project.title }}
                  scopeSessionId={project?.scopeSessionId ?? null}
                  studioOpen={studioDock !== null}
                  onProjectCreated={openCreatedProject}
                  onSaveCurrentProjectTemplate={() => { setSaveTemplateOpen(true) }}
                />
              )}
            </div>

            {project !== null && (
              <SaveProjectTemplateModal
                t={t}
                isOpen={saveTemplateOpen}
                onOpenChange={setSaveTemplateOpen}
                workspacePath={project.path}
                defaultName={project.title}
                maintenance={cloud.state?.user?.canManageOfficialResources === true}
                onSaved={(name) => { setTemplateToast(t('saveTemplate.saved', { name })) }}
                onCloudPublished={(name) => { setTemplateToast(t('cloudResources.published', { name })) }}
              />
            )}
            {templateToast !== null && (
              <div className="easy-toast" role="status" data-testid="app-toast">{templateToast}</div>
            )}

            <PendingLayer
              visible={page !== 'chat'}
              t={t}
              items={pending}
              answerIds={answerIds}
              sessions={sessions}
              titles={titles}
              onAnswer={answer}
              onClose={() => { setAnswerIds(null) }}
            />
          </div>
        </main>
      )}

      {closeRequest === null ? null : (
        <QuitConfirm
          t={t}
          running={closeRequest.running}
          onCancel={() => { setCloseRequest(null) }}
          onConfirm={() => { void window.lcoder.confirmClose() }}
        />
      )}
    </div>
  )
}
