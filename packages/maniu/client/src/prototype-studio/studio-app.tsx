/**
 * Prototype Studio 协作端：左侧画布由宿主维护，这里只做只读投影与 Remote 操作。
 * 暂存落盘、丢弃、快照恢复全部走 prototype/* Remote，渲染端不直写任何文件。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { JSX, PointerEvent as ReactPointerEvent } from 'react'
import { Button } from '@heroui/react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useActorRef, useSelector } from '@xstate/react'
import {
  ChevronDown, ExternalLink, GitCompareArrows, Maximize2, MessageSquarePlus, Minimize2, Palette, PanelRightClose, Pencil, Save,
} from 'lucide-react'
import type { StreamFrame, PrototypeVisualAuditIssue } from '@maniu/desktop/contract'
import type { Translate } from '../locale.ts'
import { translate, type MessageKey } from '../locale.ts'
import { resolveAppearance, usePreferences } from '../prefs.ts'
import { cloudFace } from '../account/cloud.ts'
import {
  buildPromptContent,
  CHAT_FALLBACK_IMAGE_LIMITS,
  contextUsageOf,
  formatCompactTokens,
  modelCatalogOf,
  type ChatContextUsage,
  type ChatModelCatalog,
  type ChatModelOption,
  type ChatPendingImage,
} from '../chat/composer.ts'
import type { ChatImageLimits } from '../chat/composer.ts'
import { buildStudioCoDesignPrompt, extractCssCustomProperties } from '../prototype/prompt.ts'
import { extractNeutralPatternHtml } from '../prototype/pattern-extract.ts'
import { DEFAULT_CANVAS_MOBILE_SIZE } from '../prototype/infinite-canvas.ts'
import { resolvePrototypeLibrary, usePrototypeLibraryState } from '../prototype/libraries.ts'
import {
  pagePatternName,
  type PrototypePagePattern,
} from '../prototype/patterns.ts'
import {
  createTemplateStudioPage,
  extractTemplateStudioPages,
  loadTemplateStudioContext,
  rebuildTemplateStudioHtml,
  renderTemplateStudioHtml,
  setTemplateStudioLayout,
  switchTemplateStudioActivePage,
  writeTemplateStudioContext,
  type TemplateCanvasLayout,
  type TemplateStudioContext,
  type TemplateStudioPage,
} from '../prototype/studio-entry.ts'
import {
  createUserTemplate,
  TEMPLATE_INDUSTRY_CATEGORIES,
  updateUserTemplate,
  type PrototypeTemplateDraft,
  type TemplateIndustryCategory,
} from '../prototype/templates.ts'
import {
  recommendedReasoningEffort,
  ROLE_MODELS_STORAGE_KEY,
  useRoleModels,
  type RoleModelBinding,
  type RoleReasoningEffort,
} from '../talents/role-models.ts'
import { currentPresetId } from '../talents/model.ts'
import {
  overrideFailureText,
  saveCloudOverride,
  useCloudPagePatterns,
} from '../cloud/resources.ts'
import { PatternEditorModal } from '../pages/pattern-editor-modal.tsx'
import type {
  PrototypeCommitResult,
  PrototypeStagedView,
  RequirementSyncStatus,
  StagedPrototype,
  UnaryCall,
} from '../prototype/remote.ts'
import {
  commitStagedPrototype, discardStagedPrototype, getStagedPrototype, seedTemplateStage, TEMPLATE_SCOPE_ID,
} from '../prototype/remote.ts'
import { AnchorComposer, pageIdOfDomPath, pendingImageOfSnapshot, type StudioAnchorDraft } from './anchor-composer.tsx'
import { MobilePreviewButton } from '../prototype/mobile-preview-popover.tsx'
import { ChangeCard } from './change-card.tsx'
import { CoDesignThread, type StudioTurnEcho } from './co-design-thread.tsx'
import { studioBridge, type StudioBridge, type StudioViewMode } from './bridge.ts'
import { formatShortSessionId, sessionIntentSnippet } from '../shell/session-groups.ts'
import { EnsureQueryClientProvider } from '../state/query-client.tsx'
import { queryKeys } from '../state/query-keys.ts'
import { visualAuditMachine } from './visual-audit-machine.ts'

/** 工作室根组件属性。 */
export interface PrototypeStudioAppProps {
  readonly requirementId: string
  /** URL 里带来的会话号；缺省时解析当前工作区作用域会话。 */
  readonly initialSessionId?: string | undefined
  readonly t?: Translate | undefined
  readonly bridge?: StudioBridge | undefined
  /** 一元调用注入点；缺省走宿主 preload。 */
  readonly call?: UnaryCall | undefined
  /** 显式注入官方维护者状态；缺省读 `cloudFace.state()`。 */
  readonly canManageOfficialResources?: boolean | undefined
}

const PROJECT_KEY = 'lcoder.m2.project'

/** 折叠胶囊与展开浮窗的默认尺寸，与桌面端浮窗几何一致。 */
const FLOATING_EXPANDED = { width: 380, height: 520 } as const
const FLOATING_COLLAPSED = { width: 260, height: 48 } as const
/** 贴边默认间距，与桌面端 STUDIO_FLOATING_MARGIN 一致。 */
const FLOATING_MARGIN = 24

/** 分屏右栏宽度的偏好存储键：松手写入，下次打开按差值恢复。 */
export const STUDIO_PANEL_WIDTH_KEY = 'lcoder.studio.panelWidth'
/** 右栏可拖范围，与桌面端 window.ts 的 STUDIO_UI_MIN/MAX_WIDTH 保持一致。 */
const STUDIO_PANEL_MIN_WIDTH = 340
const STUDIO_PANEL_MAX_WIDTH = 640

/** 主题工具条可选主色：与素材库编辑器保持同一组色板。 */
const STUDIO_ACCENT_CHOICES: readonly string[] = ['#006FEE', '#7C3AED', '#E1251B', '#059669', '#D97706', '#18181B']

/**
 * 模板外观三元组：素材库、亮暗主题与显式主色。
 *
 * `accent` 为 null 表示没有覆盖，沿用所选素材库在当前主题下的默认主色。
 */
interface TemplateAppearance {
  readonly libraryId: string
  readonly theme: 'light' | 'dark'
  readonly accent: string | null
}

/**
 * 取上下文当前的外观三元组。
 * @param context - 模板精调上下文；非模板模式为 null。
 * @returns 外观三元组；没有上下文时为 null。
 */
function appearanceOfContext(context: TemplateStudioContext | null): TemplateAppearance | null {
  if (context === null) return null
  return {
    libraryId: context.libraryId,
    theme: context.theme,
    accent: context.accentOverride ?? null,
  }
}

/**
 * 两份外观是否一致；任一维度不同即视为待保存。
 * @param draft - 当前草稿外观。
 * @param saved - 已保存的外观基线。
 * @returns 是否存在差异。
 */
function appearanceDiffers(draft: TemplateAppearance | null, saved: TemplateAppearance | null): boolean {
  if (draft === null || saved === null) return false
  return draft.libraryId !== saved.libraryId
    || draft.theme !== saved.theme
    || draft.accent !== saved.accent
}

/** 目录还没返回时的空目录；保持子组件拿到的形状与旧本地状态一致。 */
const EMPTY_MODEL_CATALOG: ChatModelCatalog = { options: [], failures: [] }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function finiteNumberOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** 覆盖路径的去重键：带上页面归属，不同页的同名组件各占一份，不互相吞掉。 */
function editingPathKey(path: string, pageId?: string): string {
  const page = (pageId ?? '').trim() || pageIdOfDomPath(path)
  return `${page}\u0000${path}`
}

/** 本轮锚点去重后的非空 DOM 路径；画布用它绘制修改中的呼吸覆盖层。 */
function editingPathsOfAnchors(anchors: readonly StudioAnchorDraft[] | undefined): string[] {
  if (anchors === undefined) return []
  const seen = new Set<string>()
  const paths: string[] = []
  for (const anchor of anchors) {
    const path = anchor.domPath.trim()
    if (path === '') continue
    const key = editingPathKey(path, anchor.pageId)
    if (seen.has(key)) continue
    seen.add(key)
    paths.push(path)
  }
  return paths
}

/**
 * 合并两批覆盖路径：同一页的同一路径只留一份，已有顺序不变。
 * 页面归属从锚点或路径前缀取，跨页同名组件因此不会被合并。
 * @param current - 本轮已知路径。
 * @param incoming - 本轮新增路径。
 * @returns 去重后的路径；没有新增时不新建数组。
 */
function mergeEditingPaths(current: readonly string[], incoming: readonly string[]): readonly string[] {
  const seen = new Set(current.map(path => editingPathKey(path)))
  const merged: string[] = [...current]
  for (const raw of incoming) {
    const path = raw.trim()
    if (path === '') continue
    const key = editingPathKey(path)
    if (seen.has(key)) continue
    seen.add(key)
    merged.push(path)
  }
  return merged.length === current.length ? current : merged
}

/** 合并上下文用量：新帧只覆盖它确实报了的字段，另一半沿用上一帧。 */
function mergeContextUsage(current: ChatContextUsage, next: ChatContextUsage): ChatContextUsage {
  const used = next.used ?? current.used
  const window = next.window ?? current.window
  return {
    ...(used === undefined ? {} : { used }),
    ...(window === undefined ? {} : { window }),
  }
}

/**
 * 读 follow 帧里的投影值：开场快照与后续 projection 帧都把值放在 `projections.values`。
 * @param value - 流帧的 `frame.value`。
 * @returns 投影值；不是投影帧时为 undefined。
 */
function projectionValuesOf(value: Record<string, unknown>): Readonly<Record<string, unknown>> | undefined {
  if (isRecord(value.projections) && isRecord(value.projections.values)) return value.projections.values
  if (value.type === 'projection' && isRecord(value.values)) return value.values
  return undefined
}

/**
 * 工作区作用域会话号：优先 URL 带来的会话号，其次本机项目档里的 scopeSessionId。
 * 它只服务 prototype/* Remote 的会话作用域，与协作对话用的会话号是两件事。
 * @param initialSessionId - URL 显式带来的会话号。
 * @returns 作用域会话号或 null。
 */
export function resolveScopeSessionId(initialSessionId?: string): string | null {
  if (initialSessionId !== undefined && initialSessionId !== '') return initialSessionId
  try {
    const raw = localStorage.getItem(PROJECT_KEY)
    if (raw !== null) {
      const value: unknown = JSON.parse(raw)
      if (isRecord(value) && typeof value.scopeSessionId === 'string' && value.scopeSessionId !== '') {
        return value.scopeSessionId
      }
    }
    return null
  } catch {
    // 偏好存储损坏时不猜作用域会话：Remote 缺会话号会显式报错，比拿错会话号安全。
    return null
  }
}

/**
 * 协作对话会话号：只认本需求上次用过的工作室会话，绝不回落到工作区作用域会话。
 * 首次发送时没有会话号就新建，避免把 scopeSessionId 当聊天会话号。
 * @param requirementId - 需求编号。
 * @param initialSessionId - 显式带来的会话号；测试与注入用。
 * @param scopeSessionId - 工作区作用域会话号；模板精调按它隔离会话。
 * @param templateId - 当前模板 id；模板精调再按模板隔离会话。
 * @returns 会话号或 null。
 */
export function resolveStudioSessionId(
  requirementId: string,
  initialSessionId?: string,
  scopeSessionId?: string | null,
  templateId?: string | null,
): string | null {
  if (initialSessionId !== undefined && initialSessionId !== '') return initialSessionId
  try {
    const stored = localStorage.getItem(chatSessionStorageKey(requirementId, scopeSessionId, templateId))
    if (stored !== null && stored !== '') return stored
  } catch {
    // 偏好存储损坏时不猜会话：后续发消息会显式新建。
  }
  return null
}

/** 工作室协作会话在偏好存储里的键前缀。 */
export const STUDIO_SESSION_PREFIX = 'lcoder.studio.session.'

/** 模板精调会话的独立前缀：绝不复用普通聊天或旧模板会话。 */
export const TEMPLATE_STUDIO_SESSION_PREFIX = 'lcoder.studio.template-session.'

/**
 * 协作会话在偏好存储里的完整键。
 *
 * 模板精调作用域被所有项目共用，必须按工作区作用域会话与模板 id 双重隔离：
 * 同一模板多轮复用同一会话，换项目或换模板都开新会话，也不会读到旧聊天会话。
 * @param requirementId - 需求编号或模板精调作用域。
 * @param scopeSessionId - 工作区作用域会话号。
 * @param templateId - 当前模板 id；缺省时退化为该作用域的通用槽位。
 * @returns 完整存储键。
 */
export function chatSessionStorageKey(
  requirementId: string,
  scopeSessionId?: string | null,
  templateId?: string | null,
): string {
  if (requirementId !== TEMPLATE_SCOPE_ID) return `${STUDIO_SESSION_PREFIX}${requirementId}`
  const scope = scopeSessionId?.trim() ?? ''
  const template = templateId?.trim() || 'single-page'
  return `${TEMPLATE_STUDIO_SESSION_PREFIX}${scope}.${template}`
}

/** 会话没有工作区时的 Remote 错误码：只有这种失败允许换会话号重试。 */
const NO_WORKSPACE = 'PROTOTYPE/NO_WORKSPACE'

/**
 * prototype/* Remote 的会话号尝试顺序：先协作会话（暂存在它名下），再工作区作用域会话。
 * 重启后旧协作会话尚未激活时解析不出工作区，靠后一个兜底。
 * @param chatSessionId - 协作对话会话号。
 * @param scopeSessionId - 工作区作用域会话号。
 * @returns 去重后的候选会话号；两者都没有时为空数组。
 */
export function resolveRemoteSessionIds(
  chatSessionId: string | null,
  scopeSessionId: string | null,
): readonly string[] {
  const ids = [chatSessionId, scopeSessionId]
    .filter((id): id is string => id !== null && id !== '')
  return [...new Set(ids)]
}

/**
 * 判断一次 Remote 失败是不是「会话不存在或没有工作区」。
 * @param cause - 失败原因；unwrap 会把错误码放在 name 上。
 * @returns 是否为可回退的失败。
 */
function isNoWorkspace(cause: unknown): boolean {
  return cause instanceof Error && cause.name === NO_WORKSPACE
}

/**
 * 把同步回执映射成词典键；未知值按 none 处理。
 * @param status - 宿主回执状态。
 * @returns 消息键。
 */
function syncKey(status: RequirementSyncStatus): MessageKey {
  switch (status) {
    case 'patched': return 'studio.sync.patched'
    case 'amended': return 'studio.sync.amended'
    case 'skipped_pending': return 'studio.sync.skippedPending'
    case 'skipped_locked': return 'studio.sync.skippedLocked'
    case 'none': return 'studio.sync.none'
  }
}

function requestId(): string {
  return `studio-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

/** 把一条会话切到指定模型；宿主回执没指回同一个选择就算失败。 */
async function selectStudioSessionModel(
  invoke: UnaryCall,
  sid: string,
  provider: string,
  model: string,
  reasoningEffort?: string,
): Promise<boolean> {
  try {
    const answer = await invoke('session', 'selectModel', {
      request: {
        sessionId: sid,
        provider,
        model,
        ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
      },
    })
    if (!answer.ok) return false
    const value: unknown = answer.value
    const selected = isRecord(value) && isRecord(value.selected) ? value.selected : undefined
    return selected !== undefined && selected.provider === provider && selected.model === model
  } catch (error: unknown) {
    void error
    return false
  }
}

/**
 * 读一次模型目录；目录这次没读出来时先请云端刷新目录，再读一次。
 * @param invoke - 一元调用。
 * @returns `session/modelCatalog` 的原始返回值；两次都读不到时 undefined。
 */
async function readStudioModelCatalog(invoke: UnaryCall): Promise<unknown> {
  try {
    const answer = await invoke('session', 'modelCatalog', {})
    if (answer.ok) return answer.value
  } catch (error: unknown) {
    void error
  }
  try {
    await cloudFace.models()
  } catch (error: unknown) {
    void error
  }
  try {
    const retried = await invoke('session', 'modelCatalog', {})
    return retried.ok ? retried.value : undefined
  } catch (error: unknown) {
    void error
    return undefined
  }
}

/** Studio 岗位固定使用的 preset id。 */
const STUDIO_ROLE_PRESET = 'maniu-prototype'

/** 思考等级菜单固定四档：关闭、低、中、高。 */
const STUDIO_REASONING_CHOICES: readonly {
  readonly id: RoleReasoningEffort
  readonly labelKey: MessageKey
  readonly descKey: MessageKey
  readonly chipKey: MessageKey
}[] = [
  { id: 'off', labelKey: 'studio.reasoningOff', descKey: 'studio.reasoningOffDesc', chipKey: 'studio.reasoningOffChip' },
  { id: 'low', labelKey: 'studio.reasoningLow', descKey: 'studio.reasoningLowDesc', chipKey: 'studio.reasoningLowChip' },
  { id: 'medium', labelKey: 'studio.reasoningMedium', descKey: 'studio.reasoningMediumDesc', chipKey: 'studio.reasoningMediumChip' },
  { id: 'high', labelKey: 'studio.reasoningHigh', descKey: 'studio.reasoningHighDesc', chipKey: 'studio.reasoningHighChip' },
]

/**
 * 思考等级芯片文案；未知等级回退成原始 id。
 * @param t - 词典。
 * @param effort - 当前等级。
 * @returns 可直接显示的短标签。
 */
function reasoningText(t: Translate, effort: string): string {
  const choice = STUDIO_REASONING_CHOICES.find(item => item.id === effort)
  return choice === undefined ? effort : t(choice.chipKey)
}

/**
 * 上下文占用百分比；没有容量信息时按 0 显示，不冒充已满。
 * @param usage - 已用与容量。
 * @returns 0 到 100 的整数。
 */
function contextPercentOf(usage: ChatContextUsage): number {
  if (usage.used === undefined || usage.window === undefined || usage.window <= 0) return 0
  return Math.min(100, Math.max(0, Math.round((usage.used / usage.window) * 100)))
}

/** 有效模型的来源：手动切换、岗位绑定或目录默认。 */
export type StudioModelSource = 'manual' | 'role' | 'default'

/** Studio 当前有效模型。 */
export interface StudioModelResolution {
  readonly provider: string
  readonly model: string
  readonly providerName: string
  readonly modelName: string
  readonly source: StudioModelSource
  /** 目录给这个模型声明的上下文窗口；缺省表示目录没下发。 */
  readonly contextWindow?: number
  /** 当前模型声明的思考等级；缺省表示不支持切换。 */
  readonly reasoning?: ChatModelOption['reasoning']
}

/**
 * 解析 Studio 的有效模型。
 *
 * 用户手动切换过的模型永远优先；其次是人才库给「原型」岗位的绑定；最后按目录
 * 默认项校正，默认项已下线时退到第一条可用模型。目录为空时返回 null，发送保持原样。
 * @param manual - 本次 Studio 会话内手动选过的模型。
 * @param role - 岗位绑定；没有绑定时 null。
 * @param catalog - 当前模型目录。
 * @returns 有效模型；没有任何可用目标时 null。
 */
export function resolveStudioModel(
  manual: ChatModelOption | null,
  role: RoleModelBinding | null,
  catalog: ChatModelCatalog,
): StudioModelResolution | null {
  if (manual !== null) {
    return {
      provider: manual.provider,
      model: manual.model,
      providerName: manual.providerName,
      modelName: manual.modelName,
      source: 'manual',
      ...(manual.contextWindow === undefined ? {} : { contextWindow: manual.contextWindow }),
      ...(manual.reasoning === undefined ? {} : { reasoning: manual.reasoning }),
    }
  }
  if (role !== null && role.provider !== '' && role.model !== '') {
    const option = catalog.options.find(item => item.provider === role.provider && item.model === role.model)
    return {
      provider: role.provider,
      model: role.model,
      providerName: option?.providerName ?? role.provider,
      modelName: option?.modelName ?? role.label ?? role.model,
      source: 'role',
      ...(option?.contextWindow === undefined ? {} : { contextWindow: option.contextWindow }),
      ...(option?.reasoning === undefined ? {} : { reasoning: option.reasoning }),
    }
  }
  const defaultChoice = catalog.defaultChoice
  const preferred = defaultChoice === undefined
    ? undefined
    : catalog.options.find(item => item.provider === defaultChoice.provider && item.model === defaultChoice.model)
  const option = preferred ?? catalog.options[0]
  if (option === undefined) return null
  return {
    provider: option.provider,
    model: option.model,
    providerName: option.providerName,
    modelName: option.modelName,
    source: 'default',
    ...(option.contextWindow === undefined ? {} : { contextWindow: option.contextWindow }),
    ...(option.reasoning === undefined ? {} : { reasoning: option.reasoning }),
  }
}

/**
 * 发送前把协作会话对齐到当前有效模型。
 *
 * 每次发送都显式切换，避免旧会话死锁在已经下线的默认模型上；切换失败不阻断本轮发送。
 * @param invoke - 一元调用。
 * @param sid - 协作会话号。
 * @param target - 当前有效模型；null 时不切换。
 * @returns 是否成功切到目标模型。
 */
async function ensureSessionModel(
  invoke: UnaryCall,
  sid: string,
  target: StudioModelResolution | null,
  reasoningEffort?: string,
): Promise<boolean> {
  if (target === null) return false
  return selectStudioSessionModel(invoke, sid, target.provider, target.model, reasoningEffort)
}

/** 把模型来源映射成词典键。 */
function modelSourceKey(source: StudioModelSource): MessageKey {
  if (source === 'manual') return 'studio.modelSourceManual'
  if (source === 'role') return 'studio.modelSourceRole'
  return 'studio.modelSourceDefault'
}

/**
 * 画 Prototype Studio 协作端。
 * 查询上下文由 {@link EnsureQueryClientProvider} 兜底，直接渲染本组件的单测无需自带 Provider。
 * @param props - 需求编号、可选会话号与注入的宿主/调用替身。
 * @returns 工作室界面。
 */
export function PrototypeStudioApp(props: PrototypeStudioAppProps): JSX.Element {
  return (
    <EnsureQueryClientProvider>
      <PrototypeStudioAppBody {...props} />
    </EnsureQueryClientProvider>
  )
}

/**
 * 工作室主体：查询上下文已就绪，模型目录与暂存共用同一份缓存。
 * @param props - 需求编号、可选会话号与注入的宿主/调用替身。
 * @returns 工作室界面。
 */
function PrototypeStudioAppBody(props: PrototypeStudioAppProps): JSX.Element {
  const prefs = usePreferences()
  const appTheme = resolveAppearance(prefs.skin)
  const t: Translate = props.t ?? ((key, params) => translate(prefs.locale, key, params))
  const bridge = useMemo<StudioBridge | undefined>(() => props.bridge ?? studioBridge(), [props.bridge])
  const invoke = useMemo<UnaryCall>(() => props.call ?? ((namespace, method, args) => {
    if (bridge?.call === undefined) return Promise.reject(new Error('宿主桥不可用'))
    return bridge.call(namespace, method, args)
  }), [bridge, props.call])

  const requirementId = props.requirementId
  /** 模板精调模式：只打磨官方单页模板，没有正式版提交与需求正文同步。 */
  const isTemplateMode = requirementId === TEMPLATE_SCOPE_ID
  // 作用域会话号只给 prototype/* Remote；协作对话有独立会话号，首次发送时才创建。
  const scopeSessionId = useMemo(
    () => resolveScopeSessionId(props.initialSessionId),
    [props.initialSessionId],
  )
  /** 多页模板上下文：由模板库打开 Studio 前按作用域会话号写入，单选一页模板没有。 */
  const loadedTemplateContext = useMemo<TemplateStudioContext | null>(
    () => (isTemplateMode ? loadTemplateStudioContext(scopeSessionId) : null),
    [isTemplateMode, scopeSessionId],
  )
  /** 会话绑定用的模板 id：进入时的模板决定会话，保存为本地副本后不切会话。 */
  const templateIdForSession = loadedTemplateContext?.templateId ?? ''
  // 模板精调每次打开都从干净会话开始：不读旧存储续接历史，首轮发送时才新建。
  const [chatSessionId, setChatSessionId] = useState<string | null>(
    () => (isTemplateMode
      ? null
      : resolveStudioSessionId(requirementId, undefined, scopeSessionId, templateIdForSession)),
  )
  const chatSessionIdRef = useRef(chatSessionId)
  chatSessionIdRef.current = chatSessionId
  /**
   * 已经发过首轮上下文的协作会话号；null 表示尚未引导。
   * 首次拿到某个会话号时按首轮注入完整上下文，同一会话的后续轮次走精简续轮。
   */
  const bootstrappedSessionIdRef = useRef<string | null>(null)
  /** 复制短会话号后的轻反馈：短暂显示「已复制」，随后自动收起。 */
  const [sessionIdCopied, setSessionIdCopied] = useState(false)
  const sessionIdCopiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const copyChatSessionId = (sessionId: string): void => {
    // jsdom 与 file:// 沙箱里 clipboard 可能整个缺失，这里按运行时放宽。
    const clipboard: Clipboard | undefined = 'clipboard' in navigator ? navigator.clipboard : undefined
    if (clipboard === undefined) return
    void clipboard.writeText(sessionId).then(() => {
      setSessionIdCopied(true)
      if (sessionIdCopiedTimerRef.current !== null) clearTimeout(sessionIdCopiedTimerRef.current)
      sessionIdCopiedTimerRef.current = setTimeout(() => {
        sessionIdCopiedTimerRef.current = null
        setSessionIdCopied(false)
      }, 1400)
    }).catch(() => {})
  }

  const roleModels = useRoleModels()
  const roleBinding = roleModels.map[currentPresetId(STUDIO_ROLE_PRESET)] ?? null
  const queryClient = useQueryClient()
  /** 暂存视图的查询身份：按作用域会话隔离，写操作后失效一次即可重取。 */
  const stagedQueryKey = useMemo(() => queryKeys.prototypeStaged(scopeSessionId ?? ''), [scopeSessionId])
  /** 模型目录：读取走查询缓存，设置/目录事件与 storage 变化时失效重取。 */
  const modelCatalogQuery = useQuery({
    queryKey: queryKeys.modelCatalog(),
    queryFn: async () => modelCatalogOf(await readStudioModelCatalog(invoke)),
  })
  const modelCatalog: ChatModelCatalog = modelCatalogQuery.data ?? EMPTY_MODEL_CATALOG
  /** 本 Studio 会话内手动选过的模型：永远优先，不被目录刷新或岗位绑定静默覆盖。 */
  const [manualModel, setManualModel] = useState<ChatModelOption | null>(null)
  const [modelPickerOpen, setModelPickerOpen] = useState(false)
  const [modelNotice, setModelNotice] = useState<string | null>(null)
  /** 本 Studio 会话内手动选过的思考等级：优先于岗位绑定与模型默认。 */
  const [manualReasoningEffort, setManualReasoningEffort] = useState<RoleReasoningEffort | null>(null)
  const [reasoningPickerOpen, setReasoningPickerOpen] = useState(false)
  /** 上下文用量：来自 `contextPressure` 投影，读不到时保持空。 */
  const [contextUsage, setContextUsage] = useState<ChatContextUsage>({})
  const [contextPanelOpen, setContextPanelOpen] = useState(false)
  const effectiveModel = useMemo(
    () => resolveStudioModel(manualModel, roleBinding, modelCatalog),
    [manualModel, modelCatalog, roleBinding],
  )
  const effectiveModelRef = useRef<StudioModelResolution | null>(effectiveModel)
  effectiveModelRef.current = effectiveModel
  /**
   * 胶囊容量：优先信投影；会话未建或还没发过首轮时用目录里当前模型的窗口，
   * 这样新会话也显示 `0 / 1M` 而不是 `0 / —`。投影与目录都没有容量时，
   * 首轮对话前整颗胶囊先不渲染，等流里给出容量再出现。
   */
  const contextWindow = contextUsage.window ?? effectiveModel?.contextWindow
  const contextPercent = contextPercentOf({
    ...(contextUsage.used === undefined ? {} : { used: contextUsage.used }),
    ...(contextWindow === undefined ? {} : { window: contextWindow }),
  })
  /** 当前生效的思考等级：手动、岗位绑定、原型岗位推荐、模型默认依次回退。 */
  const currentReasoningEffort = useMemo<RoleReasoningEffort | undefined>(() => {
    const reasoning = effectiveModel?.reasoning
    if (reasoning === undefined || reasoning.efforts.length === 0) return undefined
    const declared = reasoning.efforts.map(effort => effort.id)
    const candidates: readonly (RoleReasoningEffort | undefined)[] = [
      manualReasoningEffort ?? undefined,
      roleBinding?.reasoningEffort,
      recommendedReasoningEffort(STUDIO_ROLE_PRESET),
      reasoning.defaultEffort === 'off' || reasoning.defaultEffort === 'low'
        || reasoning.defaultEffort === 'medium' || reasoning.defaultEffort === 'high'
        ? reasoning.defaultEffort
        : undefined,
    ]
    for (const candidate of candidates) {
      if (candidate !== undefined && declared.includes(candidate)) return candidate
    }
    const first = reasoning.efforts.find(effort => effort.id === 'off' || effort.id === 'low'
      || effort.id === 'medium' || effort.id === 'high')
    return first === undefined ? undefined : first.id as RoleReasoningEffort
  }, [effectiveModel, manualReasoningEffort, roleBinding?.reasoningEffort])
  const currentReasoningEffortRef = useRef<RoleReasoningEffort | undefined>(currentReasoningEffort)
  currentReasoningEffortRef.current = currentReasoningEffort
  const imageLimits: ChatImageLimits = CHAT_FALLBACK_IMAGE_LIMITS
  /** 上一次用于提示比较的有效模型键；首帧只记基线，不弹「已切换」。 */
  const previousModelKeyRef = useRef<string | null>(null)

  /** 重读模型目录：设置、目录事件与 storage 变化都让查询缓存失效。 */
  const invalidateModelCatalog = useCallback((): void => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.modelCatalog() })
  }, [queryClient])

  // 岗位绑定由 useRoleModels 覆盖同窗口事件与 storage；这里再补设置/目录事件的重读。
  useEffect(() => {
    const subscribe = bridge?.onEvent
    if (subscribe === undefined) return
    return subscribe((event) => {
      if (event.name === 'settings/document-updated' || event.name === 'llm/models-updated') {
        invalidateModelCatalog()
      }
    })
  }, [bridge, invalidateModelCatalog])

  useEffect(() => {
    const onStorage = (event: StorageEvent): void => {
      if (event.key === null || event.key === ROLE_MODELS_STORAGE_KEY) invalidateModelCatalog()
    }
    window.addEventListener('storage', onStorage)
    return () => { window.removeEventListener('storage', onStorage) }
  }, [invalidateModelCatalog])

  // 有效模型变化时给一次可关闭提示；用户刚手动切换的那次不再重复提醒。
  useEffect(() => {
    if (effectiveModel === null) return
    const key = `${effectiveModel.provider}/${effectiveModel.model}`
    const previous = previousModelKeyRef.current
    previousModelKeyRef.current = key
    if (previous === null || previous === key || effectiveModel.source === 'manual') return
    setModelNotice(t('studio.modelChangedNotice', {
      model: `${effectiveModel.providerName} · ${effectiveModel.modelName}`,
    }))
  }, [effectiveModel, t])

  /**
   * 用实际可用的会话号执行一次 prototype/* 调用。
   * 首选协作会话；它报告没有工作区时就回退工作区作用域会话重试一次，其余失败直接上抛。
   * @param run - 按会话号发起的调用。
   * @returns 调用结果。
   */
  const withRemoteSession = useCallback(async <T,>(run: (sessionId: string) => Promise<T>): Promise<T> => {
    const candidates = resolveRemoteSessionIds(chatSessionIdRef.current, scopeSessionId)
    if (candidates.length === 0) return run('')
    let failure: unknown
    for (const sessionId of candidates) {
      try {
        return await run(sessionId)
      } catch (cause: unknown) {
        if (!isNoWorkspace(cause)) throw cause
        failure = cause
      }
    }
    throw failure
  }, [scopeSessionId])

  /** 协作会话的跟随流；由本组件打开并交给协作流消费，保证发言前流已在。 */
  const [followStreamId, setFollowStreamId] = useState<string | null>(null)
  /** 协作流代次：换会话时重挂协作流组件，清空上一段线程的展示记录。 */
  const [threadEpoch, setThreadEpoch] = useState(0)
  const streamRef = useRef<{ readonly sessionId: string; readonly id: string } | null>(null)
  const openingRef = useRef<{ readonly sessionId: string; readonly promise: Promise<string | null> } | null>(null)
  /** 开流代次：点「新会话」后旧开流回执迟到时直接丢弃，不能把旧流再挂回来。 */
  const streamEpochRef = useRef(0)
  /** 跟随流的上下文帧订阅：只挂一次，换会话或卸载时撤掉。 */
  const contextStreamOffRef = useRef<(() => void) | null>(null)
  const tRef = useRef(t)
  tRef.current = t
  const [turn, setTurn] = useState<StudioTurnEcho | undefined>(undefined)
  const [staged, setStaged] = useState<StagedPrototype | null>(null)
  const [committedHtml, setCommittedHtml] = useState<string | null>(null)
  const [viewMode, setViewMode] = useState<StudioViewMode>('split')
  const isFullscreen = viewMode === 'fullscreen-pinned' || viewMode === 'compare-fullscreen-pinned'
  const isComparing = viewMode === 'compare-side-by-side' || viewMode === 'compare-fullscreen-pinned'
  const [floatingCollapsed, setFloatingCollapsed] = useState(false)
  const [showingBefore, setShowingBefore] = useState(false)
  const [busy, setBusy] = useState(false)
  /** 整页视觉复核截图与发送进行中：卡底栏按钮据此禁用，避免重复发起。 */
  const [visualReviewBusy, setVisualReviewBusy] = useState(false)
  /** 半静默视觉自愈状态：idle 不渲染、fixing 追修中、fixed 已修好、residual 仍有残留。 */
  const visualAuditActorRef = useActorRef(visualAuditMachine)
  const visualAuditSnapshot = useSelector(visualAuditActorRef, current => current)
  const visualAuditState = visualAuditSnapshot.matches('fixing')
    ? 'fixing'
    : visualAuditSnapshot.matches('fixed')
      ? 'fixed'
      : visualAuditSnapshot.matches('residual') ? 'residual' : 'idle'
  /** 本次体检发现的问题；fixed 时用来展开「查看根因」。 */
  const visualAuditIssues = useSelector(visualAuditActorRef, current => current.context.issues)
  const visualAuditDetailOpen = useSelector(visualAuditActorRef, current => current.context.detailOpen)
  const autoHealRequestSeq = useSelector(visualAuditActorRef, current => current.context.autoHealRequestSeq)
  /** 已消费的追修计数：seq 单调，只在变化时发一次自动追修。 */
  const seenAutoHealSeqRef = useRef(autoHealRequestSeq)
  /** 追修所需的一次性载荷：问题与截图由体检回合带到 seq 触发的副作用里。 */
  const pendingAutoHealRef = useRef<{
    readonly issues: readonly PrototypeVisualAuditIssue[]
    readonly images: readonly ChatPendingImage[]
  } | null>(null)
  /** 追修发送器：跟随最新闭包，效果本身只由 seq 驱动。 */
  const autoHealSendRef = useRef<(
    issues: readonly PrototypeVisualAuditIssue[],
    images: readonly ChatPendingImage[],
  ) => Promise<boolean>>(() => Promise.resolve(false))
  const visualAuditTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [syncStatus, setSyncStatus] = useState<RequirementSyncStatus | undefined>(undefined)
  const [notice, setNotice] = useState<string | undefined>(undefined)
  const [turnRunning, setTurnRunning] = useState(false)
  /** 回合运行态的同步镜像：静默刷新回来时按它判定路径是否属于本轮。 */
  const turnRunningRef = useRef(false)
  /** 本轮已知的覆盖路径（锚点 + 本轮暂存成功后可归属的改动区域）；回合结束清空。 */
  const editingTurnPathsRef = useRef<readonly string[]>([])
  /** 官方维护者才显示「存为官方单页」；缺省按云端账号状态探测。 */
  const [maintenance, setMaintenance] = useState(props.canManageOfficialResources === true)
  /** 预填好骨架的单页模板编辑器；null 表示未打开。 */
  const [officialPatternHtml, setOfficialPatternHtml] = useState<string | null>(null)
  const libraryState = usePrototypeLibraryState()
  /** 增删页后的上下文；null 表示还没有结构改动，沿用打开时读取的上下文。 */
  const [editedTemplateContext, setEditedTemplateContext] = useState<TemplateStudioContext | null>(null)
  const templateContext = editedTemplateContext ?? loadedTemplateContext
  /** 官方或云端模板：保存时先另存为本地副本，自建模板才原地更新。 */
  const officialTemplate = templateContext !== null
    && (templateContext.builtin || templateContext.cloudId !== undefined)
  /** 管理员编辑云端官方模板：保存只落本机覆盖，等资源库发布；不另存副本。 */
  const cloudManagedTemplate = maintenance
    && templateContext !== null
    && templateContext.cloudId !== undefined
  const [activePageId, setActivePageId] = useState<string | null>(() => loadedTemplateContext?.activePageId ?? null)
  const activePageIdRef = useRef(activePageId)
  activePageIdRef.current = activePageId
  /** 画布布局：默认单页精调；对比模式强制单页，画布总览只作查看。 */
  const [canvasLayout, setCanvasLayout] = useState<TemplateCanvasLayout>('single')
  const canvasLayoutRef = useRef<TemplateCanvasLayout>(canvasLayout)
  canvasLayoutRef.current = canvasLayout
  /** 顶栏页面下拉与外观弹层：同一时间只开一层，点外部或 Esc 关闭。 */
  const [pagePickerOpen, setPagePickerOpen] = useState(false)
  const [stylePanelOpen, setStylePanelOpen] = useState(false)
  const compactBarRef = useRef<HTMLDivElement | null>(null)
  const activePage = templateContext?.pages.find(page => page.pageId === activePageId) ?? templateContext?.pages[0]
  const [pagePortalTab, setPagePortalTab] = useState<'mobile' | 'desktop'>(activePage?.portal ?? 'mobile')
  /** 新增页面面板；打开时原地展开在页面条下方。 */
  const [addingPage, setAddingPage] = useState(false)
  const [newPageName, setNewPageName] = useState('')
  const [newPagePattern, setNewPagePattern] = useState('')
  /** 已删除的页面 id：输入区据此清掉该页批注。 */
  const [droppedPageId, setDroppedPageId] = useState<string | undefined>(undefined)
  /** 页面条当前分段可选的母版；云端已装母版并入内置清单。 */
  const cloudPatterns = useCloudPagePatterns({ enabled: isTemplateMode && addingPage, call: invoke })
  const templateLibrary = useMemo(
    () => resolvePrototypeLibrary(templateContext?.libraryId, libraryState),
    [libraryState, templateContext?.libraryId],
  )
  const patternChoices = useMemo(() => {
    const installed = cloudPatterns.patterns
      .filter(pattern => pattern.device === pagePortalTab)
      .map(pattern => ({ id: pattern.id, label: pagePatternName(pattern, t) }))
    return [...installed, { id: 'custom', label: t('studio.pagePatternCustom') }]
  }, [cloudPatterns.patterns, pagePortalTab, t])
  /** 选中母版；切到另一端后旧选择不在清单里时回退首个母版。 */
  const patternChoiceId = patternChoices.some(choice => choice.id === newPagePattern)
    ? newPagePattern
    : patternChoices[0]?.id ?? 'custom'
  /** 当前待发锚点；由输入区回传，页面胶囊用它显示待发批注数。 */
  const [anchors, setAnchors] = useState<readonly StudioAnchorDraft[]>([])
  const [saveBusy, setSaveBusy] = useState(false)
  /** 模板元信息弹层：名称、分类、简介与设计规范。 */
  const [templateMetaOpen, setTemplateMetaOpen] = useState(false)
  const [templateMetaName, setTemplateMetaName] = useState('')
  const [templateMetaCategory, setTemplateMetaCategory] = useState<TemplateIndustryCategory>('custom')
  const [templateMetaCustomCategory, setTemplateMetaCustomCategory] = useState('')
  const [templateMetaSummary, setTemplateMetaSummary] = useState('')
  const [templateMetaGuide, setTemplateMetaGuide] = useState('')
  const [templateMetaError, setTemplateMetaError] = useState<string | undefined>(undefined)
  /** 元信息单独标脏：保存栏据此提示，保存成功后复位。 */
  const [templateMetaDirty, setTemplateMetaDirty] = useState(false)
  /** 增删页会置脏；外观改动不写这里，改由已保存基线与当前草稿的差异算出。 */
  const [templateDirty, setTemplateDirty] = useState(false)
  /**
   * 已保存的外观基线：打开时取模板上下文，保存成功后刷新。
   *
   * 外观待保存状态永远由「当前草稿 vs 基线」比较得出，改回已保存值即自动取消。
   */
  const [savedAppearance, setSavedAppearance] = useState<TemplateAppearance | null>(
    () => appearanceOfContext(loadedTemplateContext),
  )
  /** 最近一次写给宿主的浮窗矩形；拖拽与折叠都以它为起点。 */
  const floatingRef = useRef<{ x: number; y: number; width: number; height: number } | null>(null)
  /** 一次指针拖拽的起点与目标；rAF 合并同一帧内的多次移动。 */
  const dragRef = useRef<{
    readonly pointerId: number
    readonly width: number
    readonly height: number
    readonly collapsed: boolean
    startX: number
    startY: number
    originX: number
    originY: number
    lastX: number
    lastY: number
    /** 起点坐标是否已确定；自动贴位的浮窗要先向宿主核对一次真实矩形。 */
    resolved: boolean
    pendingX: number
    pendingY: number
    moved: boolean
    frame: number | null
  } | null>(null)
  /** 拖完松手会紧跟一次 click；这一次点击不该触发折叠或展开。 */
  const suppressClickRef = useRef(false)
  /** 分屏右栏拖拽：指针增量按 rAF 合并，松手时再写一次偏好存储。 */
  const splitResizeRef = useRef<{
    readonly pointerId: number
    readonly startScreenX: number
    lastScreenX: number
    pending: number
    frame: number | null
    readonly startWidth: number
  } | null>(null)
  const [splitDragging, setSplitDragging] = useState(false)
  /** 点「新会话」把会话号清空时不重读暂存，避免画布从修改前跳回修改后。 */
  const skipStagedReadRef = useRef(false)

  /**
   * 清空视觉自愈状态与画布红框；手动改稿、切页或新会话时调用，让下一轮重新体检。
   */
  const resetVisualAudit = useCallback((): void => {
    if (visualAuditTimerRef.current !== null) {
      clearTimeout(visualAuditTimerRef.current)
      visualAuditTimerRef.current = null
    }
    pendingAutoHealRef.current = null
    visualAuditActorRef.send({ type: 'RESET' })
    void bridge?.markAuditPaths?.([])
    // 手动改稿、切页或新会话都会中断当前修改：立刻撤掉画布上的覆盖层。
    editingTurnPathsRef.current = []
    void bridge?.setEditingPaths?.([])
  }, [bridge, visualAuditActorRef])

  /** 回合运行态：本轮有锚点才点亮覆盖层，回合结束立即撤掉。 */
  const handleRunningChange = (running: boolean): void => {
    setTurnRunning(running)
    turnRunningRef.current = running
    if (!running) {
      editingTurnPathsRef.current = []
      void bridge?.setEditingPaths?.([])
      return
    }
    // 每轮从本轮锚点重新起算：上一轮暂存与历史回合的路径不会混进来。
    const paths = editingPathsOfAnchors(turn?.anchors)
    editingTurnPathsRef.current = paths
    void bridge?.setEditingPaths?.(paths)
  }

  useEffect(() => () => {
    if (visualAuditTimerRef.current !== null) clearTimeout(visualAuditTimerRef.current)
  }, [])


  /** 画布切页订阅里读最新的多页上下文；订阅本身不随上下文重建。 */
  const templateContextRef = useRef<TemplateStudioContext | null>(templateContext)
  templateContextRef.current = templateContext

  /** 画布现场套壳要读最新素材库注册表、主题与词典；用 ref 保持载入回调稳定。 */
  const libraryStateRef = useRef(libraryState)
  libraryStateRef.current = libraryState
  const appThemeRef = useRef(appTheme)
  appThemeRef.current = appTheme

  const loadHtml = useCallback((html: string | null, beforeHtml: string | null): void => {
    if (html === null) return
    // 多页模板：无论载入暂存还是正式版，都保持当前激活页，不因重载跳回第一页。
    const pageId = templateContextRef.current !== null ? activePageIdRef.current : null
    const applyShape = (source: string): string => {
      const context = templateContextRef.current
      // 模板基线现在是纯模板源码；进画布前抽出各页正文合并进上下文，再现场套画布壳。
      const framed = context !== null
        ? (() => {
          const extracted = extractTemplateStudioPages(source)
          const pages = extracted.length === 0
            ? context.pages
            : extracted.map((page) => {
              const known = context.pages.find(item => item.pageId === page.pageId)
              return known === undefined
                ? page
                : { ...page, portalKind: known.portalKind, pattern: known.pattern }
            })
          const wanted = pageId ?? context.activePageId
          const activePageId = pages.some(page => page.pageId === wanted)
            ? wanted
            : pages[0]?.pageId ?? context.activePageId
          return renderTemplateStudioHtml(
            { ...context, pages, activePageId },
            resolvePrototypeLibrary(context.libraryId, libraryStateRef.current),
            tRef.current,
            true,
            canvasLayoutRef.current,
            DEFAULT_CANVAS_MOBILE_SIZE,
            appThemeRef.current,
          )
        })()
        : source
      const activated = pageId === null ? framed : switchTemplateStudioActivePage(framed, pageId)
      // 普通原型文档没有画布壳：布局只写进模板文档，避免改动非模板载荷。
      return context !== null ? setTemplateStudioLayout(activated, canvasLayoutRef.current) : activated
    }
    const next = applyShape(html)
    const previous = beforeHtml === null ? null : applyShape(beforeHtml)
    void bridge?.loadPrototypeStudioHtml?.({
      html: next,
      ...(previous === null ? {} : { beforeHtml: previous }),
    })
  }, [bridge])

  /** 切换布局：对比模式只允许单页；切换后按当前激活页重载画布。 */
  const selectCanvasLayout = useCallback((next: TemplateCanvasLayout): void => {
    if (isComparing && next !== 'single') return
    if (canvasLayoutRef.current === next) return
    canvasLayoutRef.current = next
    setCanvasLayout(next)
    loadHtml(showingBefore ? committedHtml : staged?.html ?? committedHtml, committedHtml)
  }, [committedHtml, isComparing, loadHtml, showingBefore, staged?.html])

  // 对比模式必须单页：进入并排/全屏对比时自动收回画布总览。
  useEffect(() => {
    if (!isComparing || canvasLayoutRef.current === 'single') return
    canvasLayoutRef.current = 'single'
    setCanvasLayout('single')
    loadHtml(showingBefore ? committedHtml : staged?.html ?? committedHtml, committedHtml)
  }, [committedHtml, isComparing, loadHtml, showingBefore, staged?.html])

  useEffect(() => {
    if (!pagePickerOpen && !stylePanelOpen) return
    const closeOnOutside = (event: MouseEvent): void => {
      const node = event.target
      if (node instanceof Node && compactBarRef.current?.contains(node) === true) return
      setPagePickerOpen(false)
      setStylePanelOpen(false)
    }
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      setPagePickerOpen(false)
      setStylePanelOpen(false)
    }
    document.addEventListener('mousedown', closeOnOutside)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('mousedown', closeOnOutside)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [pagePickerOpen, stylePanelOpen])

  const refreshStaged = useCallback(async (): Promise<PrototypeStagedView> => {
    // 每次都要看宿主的最新暂存：先失效再取，写操作与回合完成都走这个出口。
    await queryClient.invalidateQueries({ queryKey: stagedQueryKey })
    const view = await queryClient.query({
      queryKey: stagedQueryKey,
      queryFn: () => withRemoteSession(sessionId => getStagedPrototype(sessionId, requirementId, invoke)),
    })
    setStaged(view.staged)
    setCommittedHtml(view.committedHtml)
    return view
  }, [invoke, queryClient, requirementId, stagedQueryKey, withRemoteSession])

  /**
   * 把 follow 帧里的上下文信号折进胶囊：投影给容量与预估占用，`request/context`
   * 兜底容量，`assistant/message` 的 `usage.totalTokens` 兜底已用，保证流式实时跳动。
   */
  const foldContextFrame = useCallback((frame: StreamFrame): void => {
    if (frame.kind !== 'item' || !isRecord(frame.value)) return
    const value = frame.value
    const projections = projectionValuesOf(value)
    if (projections !== undefined && projections.contextPressure !== undefined) {
      const parsed = contextUsageOf(projections.contextPressure)
      setContextUsage(current => mergeContextUsage(current, parsed))
    }
    const event = value.type === 'event' && isRecord(value.event) ? value.event : undefined
    if (event === undefined || !isRecord(event.data)) return
    const data = event.data
    if (event.type === 'request/context') {
      const context = isRecord(data.context) ? data.context : undefined
      const window = finiteNumberOf(data.contextWindow)
        ?? finiteNumberOf(context?.window)
        ?? finiteNumberOf(data.window)
      if (window !== undefined) setContextUsage(current => mergeContextUsage(current, { window }))
      return
    }
    if (event.type === 'assistant/message') {
      const message = isRecord(data.message) ? data.message : undefined
      const usage = isRecord(data.usage)
        ? data.usage
        : message !== undefined && isRecord(message.usage) ? message.usage : undefined
      const used = usage === undefined ? undefined : finiteNumberOf(usage.totalTokens)
      if (used !== undefined) setContextUsage(current => mergeContextUsage(current, { used }))
    }
  }, [])

  /**
   * 挂上跟随流的上下文帧监听：同一时刻只留一个订阅，宿主没有开流能力时静默跳过。
   * 流标识比首帧晚到时 `streamRef` 还是 null，这几帧同样收下，避免丢掉开场投影。
   */
  const listenContextFrames = useCallback((): void => {
    if (contextStreamOffRef.current !== null) return
    const subscribe = bridge?.onStreamFrame
    if (subscribe === undefined) return
    contextStreamOffRef.current = subscribe((frameStreamId, frame) => {
      const current = streamRef.current
      if (current !== null && current.id !== frameStreamId) return
      if (current === null && chatSessionIdRef.current === null) return
      foldContextFrame(frame)
    })
  }, [bridge, foldContextFrame])

  /** 把一份暂存视图画到左侧画布：有暂存就默认展示修改后版本并高亮改动区域。 */
  const showStagedView = useCallback((view: PrototypeStagedView): void => {
    const next = view.staged
    setStaged(next)
    setCommittedHtml(view.committedHtml)
    setShowingBefore(false)
    void bridge?.highlightPrototypeStudioPaths?.(next === null ? [] : next.changedDomPaths)
    loadHtml(next === null ? view.committedHtml : next.html, view.committedHtml)
  }, [bridge, loadHtml])

  const templatePages = templateContext?.pages ?? []
  const hasMobilePages = templatePages.some(page => page.portal === 'mobile')
  const hasDesktopPages = templatePages.some(page => page.portal === 'desktop')
  const bothPortals = hasMobilePages && hasDesktopPages
  const visiblePagePills = bothPortals ? templatePages.filter(page => page.portal === pagePortalTab) : templatePages
  const activePageIndex = templatePages.findIndex(page => page.pageId === activePage?.pageId)

  /** 暂存 HTML 里的每页正文；用它和打开时的上下文比对哪些页面已被精调。 */
  const stagedTemplatePages = useMemo(
    () => (staged?.html === undefined ? [] : extractTemplateStudioPages(staged.html)),
    [staged?.html],
  )
  /** 增删页后重建的页正文；播种清掉暂存后仍能拿回完整页集合。 */
  const [capturedTemplatePages, setCapturedTemplatePages] = useState<readonly TemplateStudioPage[]>([])
  const currentTemplatePages = stagedTemplatePages.length > 0 ? stagedTemplatePages : capturedTemplatePages
  const originalPageHtml = useMemo(
    () => new Map((loadedTemplateContext?.pages ?? []).map(page => [page.pageId, page.html] as const)),
    [loadedTemplateContext],
  )
  const refinedPageIds = useMemo(() => new Set(
    currentTemplatePages
      .filter((page) => {
        const original = originalPageHtml.get(page.pageId)
        // 新增页没有打开时的基线正文，同样算作待保存的改动。
        return original === undefined || original !== page.html
      })
      .map(page => page.pageId),
  ), [currentTemplatePages, originalPageHtml])
  /** 被删掉的页面数：只剩删页时也算一次待保存的结构改动。 */
  const removedPageCount = loadedTemplateContext === null
    ? 0
    : loadedTemplateContext.pages.filter(page => !templatePages.some(item => item.pageId === page.pageId)).length
  const refinedCount = templateContext === null
    ? (staged === null ? 0 : 1)
    : Math.max(refinedPageIds.size, removedPageCount > 0 ? 1 : 0)
  const pendingByPage = useMemo(() => {
    const counts = new Map<string, number>()
    for (const anchor of anchors) {
      if (anchor.pageId === undefined || anchor.pageId === '') continue
      counts.set(anchor.pageId, (counts.get(anchor.pageId) ?? 0) + 1)
    }
    return counts
  }, [anchors])

  /**
   * 切到目标页：更新胶囊状态并把当前画布 HTML 的激活页改掉。
   * 对比态下修改前/后两份都会同步切页，避免左右两侧停在不同的页面。
   * @param targetPageId - 目标页 id。
   */
  const switchPage = (targetPageId: string): void => {
    const page = templatePages.find(item => item.pageId === targetPageId)
    if (page === undefined) return
    resetVisualAudit()
    activePageIdRef.current = targetPageId
    setActivePageId(targetPageId)
    setPagePortalTab(page.portal)
    loadHtml(showingBefore ? committedHtml : staged?.html ?? committedHtml, committedHtml)
  }

  /**
   * 点锚点时让画布居中定位并闪烁：单页模式先切到目标页，再交给画布定位。
   * 画布总览由无限画布自己选中 pageId，不在这里抢切换。
   * @param domPath - 锚点 DOM 路径。
   * @param pageId - 锚点所属模板页 id；普通原型缺省。
   */
  const focusAnchorOnCanvas = (domPath: string, pageId?: string): void => {
    const targetPageId = pageId?.trim() ?? ''
    const currentPageId = activePageIdRef.current ?? ''
    if (canvasLayoutRef.current === 'single' && targetPageId !== '' && targetPageId !== currentPageId) {
      switchPage(targetPageId)
    }
    void bridge?.focusAnchor?.(domPath)
  }

  /** 选中某一端的第一个页面；只在双端模板里出现。 */
  const selectPortal = (portal: 'mobile' | 'desktop'): void => {
    const first = templatePages.find(page => page.portal === portal)
    setPagePortalTab(portal)
    if (first !== undefined) switchPage(first.pageId)
  }

  /** 画布双击回单页的回调；订阅只注册一次，用 ref 读取最新上下文。 */
  const openSingleHandlerRef = useRef<(pageId: string) => void>(() => {})
  openSingleHandlerRef.current = (pageId: string): void => {
    const page = templatePages.find(item => item.pageId === pageId)
    if (page === undefined) return
    canvasLayoutRef.current = 'single'
    setCanvasLayout('single')
    activePageIdRef.current = page.pageId
    setActivePageId(page.pageId)
    setPagePortalTab(page.portal)
    loadHtml(showingBefore ? committedHtml : staged?.html ?? committedHtml, committedHtml)
  }

  useEffect(() => {
    const onMessage = (event: MessageEvent): void => {
      const data: unknown = event.data
      if (!isRecord(data) || data['type'] !== 'lcoder-canvas-open-single') return
      const pageId = data['pageId']
      if (typeof pageId !== 'string') return
      openSingleHandlerRef.current(pageId)
    }
    window.addEventListener('message', onMessage)
    return () => { window.removeEventListener('message', onMessage) }
  }, [])

  /** 把当前各页正文与外观合并回一套可保存的模板草稿。 */
  const templateDraftOfContext = (): PrototypeTemplateDraft | null => {
    if (templateContext === null) return null
    const currentById = new Map(currentTemplatePages.map(page => [page.pageId, page] as const))
    return {
      name: templateContext.templateName,
      category: templateContext.category,
      ...(templateContext.customCategoryLabel === undefined
        ? {}
        : { customCategoryLabel: templateContext.customCategoryLabel }),
      portal: templateContext.portal,
      libraryId: templateContext.libraryId,
      theme: templateContext.theme,
      ...(templateContext.accentOverride === undefined
        ? {}
        : { accentOverride: templateContext.accentOverride }),
      summary: templateContext.summary,
      pages: templateContext.pages.map((page) => {
        const current = currentById.get(page.pageId)
        const html = current?.html ?? page.html
        return {
          name: page.pageName,
          pattern: page.pattern,
          portal: page.portalKind,
          ...(html === '' ? {} : { customHtml: html }),
        }
      }),
      ...(templateContext.requirementOutline.length === 0
        ? {}
        : { requirementOutline: templateContext.requirementOutline }),
      designGuide: templateContext.designGuide,
    }
  }

  /**
   * 重组后的各页正文：逐页优先取当前画布（staged 抽取或上一次重建）的正文，
   * 增删页时不会把已精调内容回退成打开时的原始正文。
   * @param context - 增删页后的上下文。
   * @returns 与上下文页顺序一致的正文列表。
   */
  const rebuiltPagesOfContext = (context: TemplateStudioContext): readonly TemplateStudioPage[] => {
    const currentById = new Map(currentTemplatePages.map(page => [page.pageId, page] as const))
    return context.pages.map((page) => {
      const current = currentById.get(page.pageId)
      return current === undefined || current.html.trim() === '' ? page : { ...page, html: current.html }
    })
  }

  /**
   * 把增删页后的完整多页 HTML 写回模板基线。
   *
   * 先播种再刷新暂存：下一轮 AI 以新页集合为基准，不会读到缺页的旧基线；
   * 已精调正文已折叠进这份 HTML，播种丢弃旧暂存也不会丢改动。
   * @param html - 重组后的多页单文件 HTML。
   */
  const seedTemplateBaseline = async (html: string): Promise<void> => {
    const scope = templateContext?.scopeSessionId.trim() ?? ''
    try {
      if (scope !== '') {
        await seedTemplateStage(scope, html, invoke)
      } else {
        await withRemoteSession(sessionId => seedTemplateStage(sessionId, html, invoke))
      }
      await refreshStaged()
    } catch (cause: unknown) {
      setNotice(cause instanceof Error ? cause.message : String(cause))
    }
  }

  /**
   * 应用一次页面结构变化：同步上下文与本地存储、重建画布、播种新基线并切到目标页。
   * @param nextContext - 增删页后的上下文。
   * @param targetPageId - 变化后要激活的页面。
   * @param html - 重组后的多页单文件 HTML。
   */
  const applyTemplatePages = (
    nextContext: TemplateStudioContext,
    targetPageId: string,
    html: string,
  ): void => {
    setEditedTemplateContext(nextContext)
    // 现场套壳要读刚变更的页集合与元信息，不能等下一帧才更新 ref。
    templateContextRef.current = nextContext
    writeTemplateStudioContext(nextContext)
    setCapturedTemplatePages(rebuiltPagesOfContext(nextContext))
    setTemplateDirty(true)
    // 播种会清掉旧暂存；界面立刻按「基线已含新页集合」显示，保存按钮不会短暂失效。
    setStaged(null)
    setCommittedHtml(html)
    const target = nextContext.pages.find(page => page.pageId === targetPageId)
    if (target !== undefined) {
      activePageIdRef.current = target.pageId
      setActivePageId(target.pageId)
      setPagePortalTab(target.portal)
    }
    loadHtml(html, html)
    void seedTemplateBaseline(html)
  }

  /** 打开或收起新增页面面板；展开时按当前分段预选初始母版。 */
  const toggleAddPagePanel = (): void => {
    const next = !addingPage
    setAddingPage(next)
    if (!next) return
    setNewPageName('')
    setNewPagePattern(patternChoices[0]?.id ?? 'custom')
  }

  /** 追加一页并切过去；名称留空时回退默认名。 */
  const confirmAddPage = (): void => {
    const context = templateContext
    if (context === null) return
    const page = createTemplateStudioPage({
      pageName: newPageName,
      portal: pagePortalTab,
      pattern: patternChoiceId,
      library: templateLibrary,
      theme: context.theme,
      t,
      patterns: cloudPatterns.patterns,
      existingIds: context.pages.map(item => item.pageId),
    })
    const nextContext: TemplateStudioContext = {
      ...context,
      pages: [...context.pages, page],
      activePageId: page.pageId,
      updatedAt: new Date().toISOString(),
    }
    const html = rebuildTemplateStudioHtml({
      context: nextContext,
      library: templateLibrary,
      t,
      activePageId: page.pageId,
      currentPages: currentTemplatePages,
      stageTheme: appTheme,
    })
    applyTemplatePages(nextContext, page.pageId, html)
    setAddingPage(false)
    setNotice(t('studio.pageAddDone', { name: page.pageName }))
  }

  /** 删除一页并切到同端相邻页；同端没有页面时落到另一端首页。 */
  const deletePage = (pageId: string): void => {
    const context = templateContext
    if (context === null || context.pages.length <= 1) return
    const target = context.pages.find(page => page.pageId === pageId)
    if (target === undefined) return
    const remaining = context.pages.filter(page => page.pageId !== pageId)
    const adjacent = remaining.find(page => page.portal === target.portal) ?? remaining[0]
    if (adjacent === undefined) return
    const nextContext: TemplateStudioContext = {
      ...context,
      pages: remaining,
      activePageId: adjacent.pageId,
      updatedAt: new Date().toISOString(),
    }
    const html = rebuildTemplateStudioHtml({
      context: nextContext,
      library: templateLibrary,
      t,
      activePageId: adjacent.pageId,
      currentPages: currentTemplatePages.filter(page => page.pageId !== pageId),
      stageTheme: appTheme,
    })
    // 该页的批注随页面一起消失；输入区据 droppedPageId 同步清掉自己的副本。
    setAnchors(current => current.filter(anchor => anchor.pageId !== pageId))
    setDroppedPageId(pageId)
    applyTemplatePages(nextContext, adjacent.pageId, html)
    setNotice(t('studio.pageDeleteDone', { name: target.pageName }))
  }

  /**
   * 应用外观弹层的一次调整：同步上下文、写回存储并重建画布。
   *
   * 只改主题、素材库或主色；页集合与已精调正文沿用当前画布，
   * 因此切换时不会丢失激活页、暂存与跨页批注。
   *
   * 显式设置的主色跨素材库与主题保留：切素材或切亮暗只换默认主色，
   * 用户选过的主色继续生效；只有「重置」（`accentOverride: null`）才清空覆盖。
   * @param patch - 主题、素材库 id 或主色（null 表示重置）。
   */
  const applyTemplateAppearance = (patch: {
    readonly theme?: 'light' | 'dark'
    readonly libraryId?: string
    readonly accentOverride?: string | null
  }): void => {
    const context = templateContext
    if (context === null) return
    const rest = { ...context }
    delete rest.accentOverride
    // 重置（null）才清空覆盖；切素材或切主题时沿用用户显式设置的主色。
    const accent = patch.accentOverride === undefined
      ? context.accentOverride
      : patch.accentOverride ?? undefined
    const nextContext: TemplateStudioContext = {
      ...rest,
      ...(patch.theme === undefined ? {} : { theme: patch.theme }),
      ...(patch.libraryId === undefined ? {} : { libraryId: patch.libraryId }),
      ...(accent === undefined ? {} : { accentOverride: accent }),
      updatedAt: new Date().toISOString(),
    }
    const library = resolvePrototypeLibrary(nextContext.libraryId, libraryState)
    const html = rebuildTemplateStudioHtml({
      context: nextContext,
      library,
      t,
      activePageId: activePageIdRef.current ?? nextContext.activePageId,
      currentPages: currentTemplatePages,
      stageTheme: appTheme,
    })
    setEditedTemplateContext(nextContext)
    // 主题、素材库与主色已经写进纯模板源码；套壳也必须用同一份新上下文。
    templateContextRef.current = nextContext
    writeTemplateStudioContext(nextContext)
    loadHtml(html, html)
  }

  /** 打开或收起模板信息弹层；每次展开都按当前上下文重置草稿。 */
  const toggleTemplateMeta = (): void => {
    const context = templateContext
    if (context === null) return
    if (templateMetaOpen) {
      setTemplateMetaOpen(false)
      setTemplateMetaError(undefined)
      return
    }
    setPagePickerOpen(false)
    setStylePanelOpen(false)
    setTemplateMetaName(context.templateName)
    setTemplateMetaCategory(context.category)
    setTemplateMetaCustomCategory(context.customCategoryLabel ?? '')
    setTemplateMetaSummary(context.summary)
    setTemplateMetaGuide(context.designGuide)
    setTemplateMetaError(undefined)
    setTemplateMetaOpen(true)
  }

  /** 应用模板信息弹层：名称必填，通过后写回上下文与本机存储并标脏。 */
  const applyTemplateMeta = (): void => {
    const context = templateContext
    if (context === null) return
    const name = templateMetaName.trim()
    if (name === '') {
      setTemplateMetaError(t('studio.metaNameRequired'))
      return
    }
    const rest = { ...context }
    delete rest.customCategoryLabel
    const customCategoryLabel = templateMetaCustomCategory.trim()
    const nextContext: TemplateStudioContext = {
      ...rest,
      templateName: name,
      category: templateMetaCategory,
      ...(templateMetaCategory === 'custom' && customCategoryLabel !== '' ? { customCategoryLabel } : {}),
      summary: templateMetaSummary.trim(),
      designGuide: templateMetaGuide.trim(),
      updatedAt: new Date().toISOString(),
    }
    setEditedTemplateContext(nextContext)
    writeTemplateStudioContext(nextContext)
    setTemplateMetaOpen(false)
    setTemplateMetaError(undefined)
    setTemplateMetaDirty(true)
    setTemplateDirty(true)
  }

  /** 仅保存本机：自建模板原地更新，内置或云端模板另存一次本地副本后转为更新。 */
  const saveTemplateLocally = (): void => {
    const context = templateContext
    const draft = templateDraftOfContext()
    if (context === null || draft === null || saveBusy) return
    setSaveBusy(true)
    try {
      const saved = officialTemplate
        ? createUserTemplate(draft).created
        : updateUserTemplate(context.templateId, draft).updated
      if (officialTemplate) {
        // 另存成功后把上下文切到本地副本：同一会话再保存走更新，不重复建副本。
        const rest = { ...context }
        delete rest.cloudId
        delete rest.cloudRevision
        const nextContext: TemplateStudioContext = {
          ...rest,
          templateId: saved.id,
          templateName: saved.name,
          builtin: false,
          updatedAt: new Date().toISOString(),
        }
        setEditedTemplateContext(nextContext)
        writeTemplateStudioContext(nextContext)
      }
      // 保存成功才刷新外观基线；失败保留草稿，保存图标继续点亮。
      setSavedAppearance(appearanceOfContext(context))
      setTemplateDirty(false)
      setTemplateMetaDirty(false)
      setNotice(t('studio.templateSavedLocal', { name: saved.name }))
    } catch (cause: unknown) {
      setNotice(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setSaveBusy(false)
    }
  }

  /**
   * 管理员编辑云端官方模板：只写本机覆盖，保留 cloudId，等资源库确认后再发布。
   *
   * Studio 不直接改云端，也不建孤立副本；覆盖落盘后资源库卡片即变为「已编辑 · 待上传」。
   */
  const saveTemplateOverride = (): void => {
    const context = templateContext
    const draft = templateDraftOfContext()
    if (context === null || context.cloudId === undefined || draft === null || saveBusy) return
    setSaveBusy(true)
    try {
      const saved = saveCloudOverride({
        id: context.cloudId,
        kind: 'prototype-template',
        revision: context.cloudRevision ?? 1,
        name: draft.name,
        summary: draft.summary,
        manifest: {
          libraryId: draft.libraryId,
          ...(draft.theme === undefined ? {} : { theme: draft.theme }),
          ...(draft.accentOverride === undefined ? {} : { accentOverride: draft.accentOverride }),
          pages: draft.pages.map(page => ({
            name: page.name,
            pattern: page.pattern,
            portal: page.portal,
            ...(page.customHtml === undefined ? {} : { customHtml: page.customHtml }),
          })),
          designGuide: draft.designGuide,
        },
        payload: {},
      })
      if (!saved.ok) {
        setNotice(overrideFailureText(t, saved))
        return
      }
      // 覆盖落盘成功才刷新外观基线；失败保留草稿，保存图标继续点亮。
      setSavedAppearance(appearanceOfContext(context))
      setTemplateDirty(false)
      setTemplateMetaDirty(false)
      setNotice(t('studio.templateSavedCloudOverride', { name: draft.name }))
    } catch (cause: unknown) {
      setNotice(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setSaveBusy(false)
    }
  }

  /**
   * 保存入口按来源分流：管理员编辑云端官方模板只落本机覆盖；
   * 其余官方/内置模板另存为我的模板；自建模板原地更新。
   */
  const saveTemplateChanges = (): void => {
    if (templateContext === null || saveBusy) return
    if (cloudManagedTemplate) {
      saveTemplateOverride()
      return
    }
    saveTemplateLocally()
  }

  // 首帧读取放在 openFollowStream 定义之后：冷会话要先激活，否则会被当成「没有工作区」。

  const changeMode = (next: StudioViewMode): void => {
    setViewMode(next)
    void bridge?.setPrototypeStudioMode?.(next)
  }

  /**
   * 把浮窗矩形写给宿主；折叠、拖拽都走这一条，避免两条路径各记一份坐标。
   * @param next - 完整矩形与折叠标记。
   */
  const applyFloating = (next: {
    readonly x: number
    readonly y: number
    readonly width: number
    readonly height: number
    readonly collapsed: boolean
  }): void => {
    floatingRef.current = { x: next.x, y: next.y, width: next.width, height: next.height }
    const applied = bridge?.setPrototypeStudioFloatingBounds?.(next)
    if (applied === undefined) return
    void applied.then((rect) => {
      // 自动贴位的矩形由宿主解析；记下真实坐标，下一次拖拽才有准确起点。
      if (rect !== undefined && (next.x < 0 || next.y < 0)) {
        floatingRef.current = { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
      }
    }).catch(() => undefined)
  }

  const toggleFloating = (): void => {
    // 刚拖过的那一次 click 是拖拽的尾巴，不当作折叠/展开。
    if (suppressClickRef.current) {
      suppressClickRef.current = false
      return
    }
    const known = floatingRef.current
    const x = known === null ? -1 : known.x
    const y = known === null ? -1 : known.y
    if (floatingCollapsed) {
      setFloatingCollapsed(false)
      applyFloating({ x, y, ...FLOATING_EXPANDED, collapsed: false })
      return
    }
    setFloatingCollapsed(true)
    applyFloating({ x, y, ...FLOATING_COLLAPSED, collapsed: true })
  }

  /**
   * 按下浮窗顶栏或折叠胶囊，开始一次指针拖拽。
   * 用指针坐标换算窗口位置并交给宿主 setFloatingBounds：不设 app-region，画布拖拽命中层不受影响。
   * @param event - 指针按下事件。
   * @param collapsed - 起点是折叠胶囊还是展开浮窗。
   */
  const beginFloatingDrag = (event: ReactPointerEvent<HTMLElement>, collapsed: boolean): void => {
    if (!isFullscreen || event.button !== 0) return
    const target = event.target
    if (target instanceof Element) {
      const button = target.closest('button')
      // 顶栏里的按钮自己响应点击；胶囊本身就是按钮，按在它上面照样算拖拽。
      if (button !== null && button !== event.currentTarget) return
      // 模板信息弹层的输入控件要能选中文本，不触发整窗拖拽。
      if (target.closest('input, select, textarea') !== null) return
    }
    suppressClickRef.current = false
    const known = floatingRef.current
    const size = collapsed ? FLOATING_COLLAPSED : (known ?? FLOATING_EXPANDED)
    const resolved = known !== null && known.x >= 0 && known.y >= 0
    // 视图自己不知道在工作室窗口里的位置：自动贴位时先按可视宽度估一个，再向宿主核对真实矩形。
    const originX = resolved ? known.x : Math.max(0, window.innerWidth - size.width - FLOATING_MARGIN)
    const originY = resolved ? known.y : FLOATING_MARGIN
    const drag = {
      pointerId: event.pointerId,
      width: size.width,
      height: size.height,
      collapsed,
      startX: event.screenX,
      startY: event.screenY,
      originX,
      originY,
      lastX: event.screenX,
      lastY: event.screenY,
      resolved,
      pendingX: originX,
      pendingY: originY,
      moved: false,
      frame: null,
    }
    dragRef.current = drag
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // 合成指针或没有指针捕获的环境：仍按元素上收到的移动量继续拖。
    }
    if (drag.resolved) return
    const applied = bridge?.setPrototypeStudioFloatingBounds?.({ x: -1, y: -1, ...size, collapsed })
    if (applied === undefined) {
      drag.resolved = true
      return
    }
    void applied.then((rect) => {
      if (dragRef.current !== drag) return
      if (rect !== undefined) {
        drag.originX = rect.x
        drag.originY = rect.y
        // 用最近一次指针位置当新起点：核对期间发生的位移不会被重复计入。
        drag.startX = drag.lastX
        drag.startY = drag.lastY
        drag.pendingX = rect.x
        drag.pendingY = rect.y
        floatingRef.current = { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
      }
      drag.resolved = true
    }).catch(() => { drag.resolved = true })
  }

  const moveFloatingDrag = (event: ReactPointerEvent<HTMLElement>): void => {
    const drag = dragRef.current
    if (drag === null || drag.pointerId !== event.pointerId) return
    drag.lastX = event.screenX
    drag.lastY = event.screenY
    if (!drag.moved && Math.abs(event.screenX - drag.startX) + Math.abs(event.screenY - drag.startY) > 3) {
      drag.moved = true
    }
    if (!drag.resolved) return
    drag.pendingX = drag.originX + (event.screenX - drag.startX)
    drag.pendingY = drag.originY + (event.screenY - drag.startY)
    if (drag.frame !== null) return
    drag.frame = window.requestAnimationFrame(() => {
      drag.frame = null
      if (dragRef.current !== drag) return
      applyFloating({
        x: Math.round(drag.pendingX),
        y: Math.round(drag.pendingY),
        width: drag.width,
        height: drag.height,
        collapsed: drag.collapsed,
      })
    })
  }

  const endFloatingDrag = (event: ReactPointerEvent<HTMLElement>): void => {
    const drag = dragRef.current
    if (drag === null || drag.pointerId !== event.pointerId) return
    dragRef.current = null
    if (drag.frame !== null) window.cancelAnimationFrame(drag.frame)
    if (drag.moved) {
      suppressClickRef.current = true
      applyFloating({
        x: Math.round(drag.pendingX),
        y: Math.round(drag.pendingY),
        width: drag.width,
        height: drag.height,
        collapsed: drag.collapsed,
      })
    }
    try {
      event.currentTarget.releasePointerCapture(event.pointerId)
    } catch {
      // 没有指针捕获时无需释放。
    }
  }

  const switchView = (before: boolean): void => {
    if (isComparing) {
      changeMode(isFullscreen ? 'fullscreen-pinned' : 'split')
    }
    setShowingBefore(before)
    loadHtml(before ? committedHtml : staged?.html ?? null, committedHtml)
  }

  const toggleCompare = (): void => {
    if (staged === null) return
    if (isComparing) {
      changeMode(isFullscreen ? 'fullscreen-pinned' : 'split')
      loadHtml(showingBefore ? committedHtml : staged.html, committedHtml)
      return
    }
    changeMode(isFullscreen ? 'compare-fullscreen-pinned' : 'compare-side-by-side')
    loadHtml(staged.html, committedHtml)
  }

  const toggleFullscreen = (): void => {
    changeMode(isFullscreen
      ? (isComparing ? 'compare-side-by-side' : 'split')
      : (isComparing ? 'compare-fullscreen-pinned' : 'fullscreen-pinned'))
  }

  const commit = async (applyRequirementDiff: boolean, amend: boolean): Promise<void> => {
    if (busy) return
    resetVisualAudit()
    setBusy(true)
    setNotice(undefined)
    try {
      const result: PrototypeCommitResult = await withRemoteSession(sessionId => commitStagedPrototype({
        sessionId,
        requirementId,
        ...(applyRequirementDiff ? { applyRequirementDiff: true } : {}),
        ...(amend ? { requirementAmendMode: 'amend' as const } : {}),
      }, invoke))
      setSyncStatus(result.requirementSync)
      const view = await refreshStaged()
      setShowingBefore(false)
      void bridge?.highlightPrototypeStudioPaths?.([])
      loadHtml(view.committedHtml, view.committedHtml)
      setNotice(result.requirementSync === 'skipped_pending'
        ? t('studio.syncSkippedPending')
        : t('studio.commitDone', { sync: t(syncKey(result.requirementSync)) }))
    } catch (cause: unknown) {
      setNotice(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const discard = async (): Promise<void> => {
    if (busy) return
    resetVisualAudit()
    setBusy(true)
    setNotice(undefined)
    try {
      await withRemoteSession(sessionId => discardStagedPrototype(sessionId, requirementId, invoke))
      const view = await refreshStaged()
      setShowingBefore(false)
      void bridge?.highlightPrototypeStudioPaths?.([])
      loadHtml(view.committedHtml, view.committedHtml)
      setNotice(t(isTemplateMode ? 'studio.templateDiscardDone' : 'studio.discardDone'))
    } catch (cause: unknown) {
      setNotice(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  /**
   * 取协作会话号：本需求上次用过就沿用，没有就新建一个 maniu-prototype 会话。
   * @returns 会话号；建会话失败时返回 null 并已在界面上报错。
   */
  const ensureChatSession = useCallback(async (): Promise<string | null> => {
    const existing = chatSessionIdRef.current
    if (existing !== null) return existing
    const workspaceId = (() => {
      try {
        const raw = localStorage.getItem(PROJECT_KEY)
        const value: unknown = raw === null ? undefined : JSON.parse(raw)
        return isRecord(value) && typeof value.workspaceId === 'string' ? value.workspaceId : undefined
      } catch {
        return undefined
      }
    })()
    const created = await invoke('session', 'create', {
      request: {
        ...(workspaceId === undefined ? {} : { workspaceId }),
        agentPreset: 'maniu-prototype',
      },
    })
    if (!created.ok) {
      setNotice(`${created.error.code}: ${created.error.message}`)
      return null
    }
    const value: unknown = created.value
    if (!isRecord(value) || typeof value.sessionId !== 'string') {
      setNotice(tRef.current('studio.sessionCreateFailed'))
      return null
    }
    const sid = value.sessionId
    chatSessionIdRef.current = sid
    setChatSessionId(sid)
    // 模板精调首次建会话时给一个语义标题；标题失败不影响本轮发送。
    const templateName = templateContextRef.current?.templateName ?? ''
    if (isTemplateMode && templateName !== '') {
      const title = tRef.current('studio.templateSessionTitle', { name: templateName })
      try {
        await invoke('session', 'rename', { request: { sessionId: sid, title } })
      } catch {
        // 宿主不支持改标题时继续用默认标题。
      }
    }
    try {
      localStorage.setItem(chatSessionStorageKey(requirementId, scopeSessionId, templateIdForSession), sid)
    } catch {
      // 会话已在内存里生效；存储失败不影响本轮发送。
    }
    return sid
  }, [invoke, isTemplateMode, requirementId, scopeSessionId, templateIdForSession])

  /**
   * 为协作会话打开跟随流；同一会话复用同一条流，换会话时先撤旧的。
   * @param sid - 协作会话号。
   * @returns 流标识；宿主没有开流能力时返回 null。
   */
  const openFollowStream = useCallback(async (sid: string): Promise<string | null> => {
    // 上下文帧跟同一股流走：先挂监听，开场快照不会因开流回执晚到而漏掉。
    listenContextFrames()
    const opened = streamRef.current
    if (opened !== null && opened.sessionId === sid) return opened.id
    const opening = openingRef.current
    if (opening !== null && opening.sessionId === sid) return opening.promise
    const openStream = bridge?.openStream
    if (openStream === undefined) return null
    if (opened !== null) {
      streamRef.current = null
      setFollowStreamId(null)
      void bridge?.cancelStream?.(opened.id)
    }
    const epoch = streamEpochRef.current
    const promise = openStream('session', 'follow', {
      request: {
        address: { kind: 'session', sessionId: sid },
        // 本轮由用户主动发起：请求后台激活，宿主不会因为窗口没人看就缓起这一轮。
        activate: true,
        assistantStream: true,
        maxMessages: 20,
      },
    }).then((id) => {
      // 期间用户已经点了「新会话」：这份旧流不能再挂回来。
      if (streamEpochRef.current !== epoch) {
        void bridge?.cancelStream?.(id)
        return null
      }
      streamRef.current = { sessionId: sid, id }
      setFollowStreamId(id)
      return id
    }).catch(() => null)
    openingRef.current = { sessionId: sid, promise }
    void promise.finally(() => {
      if (openingRef.current?.promise === promise) openingRef.current = null
    })
    return promise
  }, [bridge, listenContextFrames])

  /**
   * 开启一段全新的模板精调会话：断开旧跟随流，清空会话引用与线程展示记录。
   *
   * 画布与暂存保持原样，下一条消息才会按新上下文新建 maniu-prototype 会话。
   */
  const startNewChat = useCallback((): void => {
    if (turnRunning || busy || chatSessionIdRef.current === null) return
    resetVisualAudit()
    streamEpochRef.current += 1
    const opened = streamRef.current
    streamRef.current = null
    openingRef.current = null
    if (opened !== null) void bridge?.cancelStream?.(opened.id)
    contextStreamOffRef.current?.()
    contextStreamOffRef.current = null
    setFollowStreamId(null)
    skipStagedReadRef.current = true
    chatSessionIdRef.current = null
    bootstrappedSessionIdRef.current = null
    setChatSessionId(null)
    setTurn(undefined)
    setThreadEpoch(epoch => epoch + 1)
    setContextUsage({})
    setContextPanelOpen(false)
  }, [bridge, busy, resetVisualAudit, turnRunning])

  // 进入即跟随已有会话：历史回合能回显，上下文用量也随同一股流的帧更新。
  useEffect(() => {
    if (chatSessionId === null) return
    void openFollowStream(chatSessionId)
  }, [chatSessionId, openFollowStream])

  // 切模板或换需求等于换协作上下文：下一个会话重新按首轮注入完整说明。
  useEffect(() => {
    bootstrappedSessionIdRef.current = null
  }, [requirementId, templateIdForSession])

  // 首帧读暂存：先激活协作会话，再读暂存并画到画布。
  useEffect(() => {
    // 新会话把会话号清空的那一帧只清线程，不动画布与暂存。
    if (skipStagedReadRef.current) {
      skipStagedReadRef.current = false
      return
    }
    void (async () => {
      if (chatSessionId !== null) await openFollowStream(chatSessionId)
      const view = await refreshStaged()
      showStagedView(view)
    })().catch((cause: unknown) => {
      setNotice(cause instanceof Error ? cause.message : String(cause))
    })
  }, [chatSessionId, openFollowStream, refreshStaged, showStagedView])

  useEffect(() => () => {
    if (sessionIdCopiedTimerRef.current !== null) clearTimeout(sessionIdCopiedTimerRef.current)
    const opened = streamRef.current
    streamRef.current = null
    if (opened !== null) void bridge?.cancelStream?.(opened.id)
    contextStreamOffRef.current?.()
    contextStreamOffRef.current = null
  }, [bridge])

  // 画布内点击跳页：只同步右侧激活页、端分段与存储，不重载画布（重载会闪一下并丢滚动位置）。
  useEffect(() => {
    const subscribe = bridge?.onPrototypeStudioPageChanged
    if (subscribe === undefined) return
    return subscribe((info) => {
      const context = templateContextRef.current
      const pageId = info.pageId.trim()
      if (context === null || pageId === '' || pageId === activePageIdRef.current) return
      const page = context.pages.find(item => item.pageId === pageId)
      if (page === undefined) return
      activePageIdRef.current = page.pageId
      setActivePageId(page.pageId)
      setPagePortalTab(page.portal)
      writeTemplateStudioContext({ ...context, activePageId: page.pageId, updatedAt: new Date().toISOString() })
    })
  }, [bridge])

  // 官方维护者状态：显式注入优先，否则读云端账号面；失败时按普通用户处理。
  useEffect(() => {
    if (props.canManageOfficialResources !== undefined) {
      setMaintenance(props.canManageOfficialResources)
      return
    }
    let active = true
    void cloudFace.state().then((result) => {
      if (!active) return
      setMaintenance(result.ok && result.value.user?.canManageOfficialResources === true)
    }).catch(() => {
      if (active) setMaintenance(false)
    })
    return () => { active = false }
  }, [props.canManageOfficialResources])

  /**
   * 运行期静默刷新预览：本回合 `prototype_stage` 成功后重读暂存并重画画布。
   * 只刷新画面，不收束回合、不放开发送入口，也不弹提示。
   *
   * 暂存里能明确归属到本轮时，把改动区域并进本轮覆盖路径：没有点选锚点也有范围可看。
   * 只在本轮运行中生效，上一轮暂存、历史回合与其它会话的路径因此进不来。
   */
  const previewStagedChange = useCallback((): void => {
    void refreshStaged().then((view) => {
      showStagedView(view)
      if (!turnRunningRef.current) return
      const changed = view.staged?.changedDomPaths ?? []
      if (changed.length === 0) return
      const merged = mergeEditingPaths(editingTurnPathsRef.current, changed)
      if (merged === editingTurnPathsRef.current) return
      editingTurnPathsRef.current = merged
      void bridge?.setEditingPaths?.([...merged])
    }).catch(() => undefined)
  }, [bridge, refreshStaged, showStagedView])

  const sendCoDesign = async (
    instruction: string,
    anchors: readonly StudioAnchorDraft[],
    images: readonly ChatPendingImage[] = [],
    options: {
      readonly visualReviewMode?: boolean
      readonly visualAuditIssues?: readonly PrototypeVisualAuditIssue[]
      /** 线程里回显的短指令；缺省回显完整指令。视觉复核只回显「视觉复核」。 */
      readonly echoInstruction?: string
    } = {},
  ): Promise<boolean> => {
    // 顺序固定：先拿到会话号，再判断首轮并拼提示词，再对齐模型、确保跟随流已打开，再发消息；
    // 回显等宿主接受后才记录。反过来的话宿主会在流打开前就报 running=true，界面收不到那次回执，永远等不到结束。
    const sid = await ensureChatSession()
    if (sid === null) return false
    const cssVariables = extractCssCustomProperties(staged?.html ?? committedHtml ?? '')
    const isFirstTurn = bootstrappedSessionIdRef.current !== sid
    const prompt = buildStudioCoDesignPrompt({
      requirementId,
      requirementTitle: requirementId,
      baselineNote: staged === null ? t('studio.baselineCommitted') : t('studio.baselineStaged'),
      instruction,
      anchors,
      hasVisualSnapshots: options.visualReviewMode === true || images.length > 0,
      hasStaged: staged !== null,
      isFirstTurn,
      ...(cssVariables.length === 0 ? {} : { cssVariables }),
      ...(options.visualReviewMode === true ? { visualReviewMode: true } : {}),
      ...(options.visualAuditIssues === undefined ? {} : { visualAuditIssues: options.visualAuditIssues }),
      ...(templateContext === null
        ? {}
        : {
          templatePages: templateContext.pages.map(page => ({
            pageId: page.pageId,
            pageName: page.pageName,
            portal: page.portal,
          })),
          activePageId: activePageId ?? undefined,
        }),
    })
    // 复用旧会话时也要再对齐一次：上一轮之后岗位绑定或目录默认可能刚改过，
    // 旧会话也可能还记着已下线模型；每次发送都显式切到当前有效模型与思考等级。
    await ensureSessionModel(invoke, sid, effectiveModelRef.current, currentReasoningEffortRef.current)
    await openFollowStream(sid)
    setNotice(undefined)
    // 发出时刻取在发消息之前：此后的运行态回执与实时帧才属于本轮。
    const sentAt = Date.now()
    // 回显先于发消息：宿主可能在本机拿到接受回执之前就开跑，线程必须已经在等待态。
    setTurn({ instruction: options.echoInstruction ?? instruction, anchors, sentAt })
    const content = buildPromptContent(prompt, images)
    let accepted: Awaited<ReturnType<UnaryCall>>
    try {
      accepted = await invoke('session', 'prompt', {
        request: { requestId: requestId(), sessionId: sid, mode: 'queue', content },
      })
    } catch (cause: unknown) {
      // 抛错同样要撤回回显，否则发送入口会一直锁着。
      setTurn(undefined)
      throw cause
    }
    if (!accepted.ok) {
      setNotice(`${accepted.error.code}: ${accepted.error.message}`)
      // 没被接受就不该留在等待态；清掉本轮回显让发送入口立即恢复。
      setTurn(undefined)
      return false
    }
    // 宿主接受后才记下这个会话已完成首轮引导，后续同会话自动走精简续轮。
    bootstrappedSessionIdRef.current = sid
    // 模板精调首轮把第一句意图补进会话标题：同模板多次精调在侧栏能一眼区分；失败不影响发送。
    if (isFirstTurn && isTemplateMode) {
      const snippet = sessionIntentSnippet(instruction)
      const templateName = templateContextRef.current?.templateName ?? ''
      if (snippet !== '' && templateName !== '') {
        const baseTitle = tRef.current('studio.templateSessionTitle', { name: templateName })
        void invoke('session', 'rename', {
          request: { sessionId: sid, title: `${baseTitle} · ${snippet}` },
        }).catch(() => {})
      }
    }
    return true
  }

  autoHealSendRef.current = (issues, images) => sendCoDesign(
    t('studio.visualAuditAutoHealRequest'),
    [],
    images,
    { visualAuditIssues: issues },
  )

  // 单调追修计数变化（跳过初值）时才发出那一轮半静默自动追修。
  useEffect(() => {
    if (autoHealRequestSeq === 0 || seenAutoHealSeqRef.current === autoHealRequestSeq) return
    seenAutoHealSeqRef.current = autoHealRequestSeq
    const heal = pendingAutoHealRef.current
    pendingAutoHealRef.current = null
    const issues = heal?.issues ?? visualAuditActorRef.getSnapshot().context.issues
    const images = heal?.images ?? []
    void autoHealSendRef.current(issues, images).then((accepted) => {
      if (!accepted) visualAuditActorRef.send({ type: 'HEAL_SEND_FAILED' })
    }).catch(() => {
      visualAuditActorRef.send({ type: 'HEAL_SEND_FAILED' })
    })
  }, [autoHealRequestSeq, visualAuditActorRef])

  /**
   * 一键视觉复核：截当前页整图，带图发起一轮评审；截图不可用时只提示，不发空请求。
   */
  const runVisualReview = async (): Promise<void> => {
    if (visualReviewBusy || turnRunning || busy) return
    const capture = bridge?.capturePreview
    if (capture === undefined) {
      setNotice(t('studio.visualReviewUnavailable'))
      return
    }
    setVisualReviewBusy(true)
    try {
      const snapshot = await capture()
      if (snapshot === null) {
        setNotice(t('studio.visualReviewUnavailable'))
        return
      }
      const image = pendingImageOfSnapshot(snapshot, t('studio.visualReviewImageName'))
      if (image === undefined) {
        setNotice(t('studio.visualReviewUnavailable'))
        return
      }
      setNotice(undefined)
      resetVisualAudit()
      await sendCoDesign(t('studio.visualReviewPrompt'), [], [image], {
        visualReviewMode: true,
        // 线程里只回显一行「视觉复核」：完整提示词是给模型的，不铺进对话流。
        echoInstruction: t('studio.visualReview'),
      })
    } catch (cause: unknown) {
      setNotice(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setVisualReviewBusy(false)
    }
  }

  /**
   * 回合结束后跑一次体检：0 异常时普通回合保持静默、自愈回合转绿条；
   * 有异常时先标红，再决定是否自动追修一轮或停在残留态。
   * @param changedPaths - 本轮改动的 DOM 路径，作为体检范围。
   * @param wasAutoHeal - 刚结束的是否为自动追修回合。
   */
  const runVisualAuditTurn = async (changedPaths: readonly string[], wasAutoHeal: boolean): Promise<void> => {
    const audit = bridge?.runVisualAudit
    if (audit === undefined) return
    const result = await audit(changedPaths)
    if (result === null) {
      // 体检本身拿不到结果：自愈回合按原样静默收尾，普通回合什么都不做。
      if (wasAutoHeal) visualAuditActorRef.send({ type: 'AUDIT_CLEAN' })
      return
    }
    if (result.issues.length === 0) {
      // 状态机据 healTurnPending 决定「静默」还是「保留修前问题的绿条」。
      visualAuditActorRef.send({ type: 'AUDIT_CLEAN' })
      return
    }
    void bridge?.markAuditPaths?.(result.issues.map(issue => issue.domPath))
    const image = result.snapshot === undefined
      ? undefined
      : pendingImageOfSnapshot(result.snapshot, t('studio.visualAuditImageName'))
    // 额度与是否再追修由状态机裁决；首次异常才会递增 seq 并申请一次追修。
    pendingAutoHealRef.current = {
      issues: result.issues,
      images: image === undefined ? [] : [image],
    }
    visualAuditActorRef.send({ type: 'AUDIT_FOUND', issues: result.issues })
  }

  /**
   * 手动发送一轮修改前先清掉上一轮的自愈状态与红框，让新回合重新体检。
   * @param instruction - 整体修改意见。
   * @param anchors - 点选锚点。
   * @param images - 手动参考图，与点选截图已在输入区合并。
   * @returns 是否被会话接受。
   */
  const handleComposerSend = async (
    instruction: string,
    anchors: readonly StudioAnchorDraft[],
    images: readonly ChatPendingImage[],
  ): Promise<boolean> => {
    resetVisualAudit()
    return sendCoDesign(instruction, anchors, images)
  }

  /**
   * 残留态重试：重置自愈额度后按当前改动区域再体检一轮，允许再自动修一次。
   */
  const retryVisualAudit = (): void => {
    if (turnRunning || busy) return
    const paths = staged?.changedDomPaths ?? []
    resetVisualAudit()
    visualAuditTimerRef.current = setTimeout(() => {
      visualAuditTimerRef.current = null
      void runVisualAuditTurn(paths, false)
    }, 0)
  }

  /** 回合结束后重读暂存：有暂存就立刻切到修改后、高亮本轮改动；没有就回到正式版。 */
  const refreshAfterTurn = useCallback((): void => {
    const wasAutoHeal = visualAuditActorRef.getSnapshot().context.healTurnPending
    void refreshStaged().then((view) => {
      showStagedView(view)
      const changed = view.staged?.changedDomPaths ?? []
      if (visualAuditTimerRef.current !== null) clearTimeout(visualAuditTimerRef.current)
      // 延迟一点等画布完成重载，避免体检读到上一版 DOM。
      visualAuditTimerRef.current = setTimeout(() => {
        visualAuditTimerRef.current = null
        void runVisualAuditTurn(changed, wasAutoHeal)
      }, 180)
    }).catch((cause: unknown) => {
      setNotice(cause instanceof Error ? cause.message : String(cause))
    })
  }, [refreshStaged, showStagedView, runVisualAuditTurn, visualAuditActorRef])

  /**
   * 手动切换模型：记为本 Studio 会话的选择，并立刻同步到当前协作会话。
   * @param option - 目录里的模型项。
   */
  const chooseModel = (option: ChatModelOption): void => {
    setManualModel(option)
    setModelPickerOpen(false)
    setReasoningPickerOpen(false)
    setModelNotice(null)
    const sid = chatSessionIdRef.current
    const effort = currentReasoningEffortRef.current
    const declared = option.reasoning?.efforts.some(item => item.id === effort) === true
    if (sid !== null && sid !== '') {
      void selectStudioSessionModel(invoke, sid, option.provider, option.model, declared ? effort : undefined)
    }
  }

  /** 手动切换思考等级：记住本轮选择，并立即同步到当前协作会话。 */
  const chooseReasoningEffort = (effort: RoleReasoningEffort): void => {
    setManualReasoningEffort(effort)
    setReasoningPickerOpen(false)
    const model = effectiveModelRef.current
    const sid = chatSessionIdRef.current
    if (sid !== null && sid !== '' && model !== null) {
      void selectStudioSessionModel(invoke, sid, model.provider, model.model, effort)
      setNotice(t('studio.reasoningApplied', { level: reasoningText(t, effort) }))
    }
  }

  /** 手动压缩协作会话上下文：走宿主 `/compact` 命令，用量随跟随流的新投影回落。 */
  const compactContext = async (): Promise<void> => {
    const sid = chatSessionIdRef.current
    if (sid === null) return
    setContextPanelOpen(false)
    try {
      const answer = await invoke('commands', 'execute', {
        agentId: sid,
        line: '/compact',
        submittedAttachments: [],
      })
      if (!answer.ok) {
        setNotice(t('studio.contextCompactFailed', { detail: `${answer.error.code}: ${answer.error.message}` }))
        return
      }
      setNotice(t('studio.contextCompactDone'))
    } catch (cause: unknown) {
      setNotice(t('studio.contextCompactFailed', {
        detail: cause instanceof Error ? cause.message : String(cause),
      }))
    }
  }

  /** 清空上下文并重开：复用新会话逻辑，画布与暂存保持原样。 */
  const restartContext = (): void => {
    if (turnRunning || busy || chatSessionIdRef.current === null) return
    startNewChat()
    setNotice(t('studio.contextRestartDone'))
  }

  /**
   * 恢复上次拖出的右栏宽度：协作界面本身铺满右栏，视口宽度就是右栏宽度，
   * 因此把「当前视口 − 记忆宽度」作为增量交给宿主重排，不额外定义绝对值通道。
   */
  useEffect(() => {
    const resize = bridge?.resizeStudioPanel
    if (resize === undefined) return
    let stored: number | undefined
    try {
      const raw = localStorage.getItem(STUDIO_PANEL_WIDTH_KEY)
      const parsed = raw === null ? Number.NaN : Number(raw)
      if (Number.isFinite(parsed)) stored = parsed
    } catch {
      stored = undefined
    }
    if (stored === undefined) return
    const width = Math.min(STUDIO_PANEL_MAX_WIDTH, Math.max(STUDIO_PANEL_MIN_WIDTH, Math.round(stored)))
    const current = Math.round(window.innerWidth)
    if (Math.abs(current - width) < 1) return
    resize(current - width)
  }, [bridge])

  /** 中缝按下：捕获指针并记下屏幕坐标起点；浮窗态没有这个入口。 */
  const beginSplitResize = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0 || bridge?.resizeStudioPanel === undefined) return
    event.preventDefault()
    const node = event.currentTarget
    // jsdom 与老版本 Chromium 没有指针捕获：有就用，没有也不影响拖拽主流程。
    if (typeof node.setPointerCapture === 'function') node.setPointerCapture(event.pointerId)
    splitResizeRef.current = {
      pointerId: event.pointerId,
      startScreenX: event.screenX,
      lastScreenX: event.screenX,
      pending: 0,
      frame: null,
      startWidth: Math.min(STUDIO_PANEL_MAX_WIDTH, Math.max(STUDIO_PANEL_MIN_WIDTH, Math.round(window.innerWidth))),
    }
    setSplitDragging(true)
  }

  /**
   * 拖动中缝：用 screenX 增量而不是 clientX，右栏变宽时元素自身在移动，
   * clientX 会跟着漂；同一帧内的多次移动合并成一次宿主调用。
   */
  const moveSplitResize = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const state = splitResizeRef.current
    if (state === null || state.pointerId !== event.pointerId) return
    const step = event.screenX - state.lastScreenX
    state.lastScreenX = event.screenX
    if (step === 0) return
    state.pending += step
    if (state.frame !== null) return
    state.frame = requestAnimationFrame(() => {
      const current = splitResizeRef.current
      if (current === null) return
      current.frame = null
      const deltaX = current.pending
      current.pending = 0
      if (deltaX !== 0) bridge?.resizeStudioPanel?.(deltaX)
    })
  }

  /** 松开中缝：冲掉最后一帧增量，按起点与终点重算宽度并记进偏好存储。 */
  const endSplitResize = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const state = splitResizeRef.current
    if (state === null || state.pointerId !== event.pointerId) return
    splitResizeRef.current = null
    if (state.frame !== null) cancelAnimationFrame(state.frame)
    if (state.pending !== 0) bridge?.resizeStudioPanel?.(state.pending)
    const node = event.currentTarget
    if (typeof node.hasPointerCapture === 'function' && node.hasPointerCapture(event.pointerId)
      && typeof node.releasePointerCapture === 'function') {
      node.releasePointerCapture(event.pointerId)
    }
    setSplitDragging(false)
    const width = Math.min(
      STUDIO_PANEL_MAX_WIDTH,
      Math.max(STUDIO_PANEL_MIN_WIDTH, state.startWidth + (state.startScreenX - state.lastScreenX)),
    )
    try {
      localStorage.setItem(STUDIO_PANEL_WIDTH_KEY, String(Math.round(width)))
    } catch {
      // 偏好存储不可用时只是不记忆宽度，不影响本次拖拽结果。
    }
  }

  const modeLabel = isFullscreen ? t('studio.exitFullscreen') : t('studio.enterFullscreen')
  const compareLabel = staged === null
    ? t('studio.quickCompareUnavailable')
    : t(isComparing ? 'studio.exitCompare' : 'studio.toggleCompare')

  /** 顶栏保存入口的语义：单页模板存为官方母版，云端模板落本机覆盖，其余按官方/自建分流。 */
  const headSaveKind = templateContext === null
    ? 'official-pattern'
    : cloudManagedTemplate ? 'save-override' : officialTemplate ? 'save-as-mine' : 'save'
  /** 有未保存改动才点亮保存图标：正文精调、增删页、元信息或外观改动都算。 */
  const headSaveDirty = templateContext === null
    ? staged !== null || committedHtml !== null
    : refinedCount > 0
      || templateDirty
      || templateMetaDirty
      || appearanceDiffers(appearanceOfContext(templateContext), savedAppearance)
  const headSaveEnabled = (templateContext !== null || maintenance) && headSaveDirty && !saveBusy && !busy
  const headSaveCount = Math.max(1, refinedCount)
  const headSaveTip = headSaveDirty
    ? t('studio.saveTipRefined', { count: headSaveCount })
    : t('studio.saveTip')

  /** 顶栏保存图标复用原保存入口的回调，单页模板仍存为官方母版。 */
  const runHeadSave = (): void => {
    if (!headSaveEnabled) return
    if (templateContext === null) {
      openOfficialPatternEditor()
      return
    }
    saveTemplateChanges()
  }

  /** 把当前暂存或正式版原型抽成中性骨架，预填单页模板编辑器。 */
  const openOfficialPatternEditor = (): void => {
    const source = staged?.html ?? committedHtml ?? ''
    const skeleton = extractNeutralPatternHtml(source)
    if (skeleton === '') {
      setNotice(t('studio.saveOfficialPatternEmpty'))
      return
    }
    setNotice(undefined)
    setOfficialPatternHtml(skeleton)
  }

  /** 单页模板编辑器的预填骨架；引用稳定，避免编辑器在输入时被重置。 */
  const officialPatternDraft = useMemo<PrototypePagePattern | undefined>(() => (
    officialPatternHtml === null
      ? undefined
      : {
        id: '',
        device: 'mobile',
        name: '',
        description: '',
        group: 'browse',
        keywords: [],
        html: officialPatternHtml,
      }
  ), [officialPatternHtml])

  return (
    <div className={`studio-app${isFullscreen ? ' studio-app-pinned' : ''}`} data-testid="studio-app" data-requirement-id={requirementId}>
      {!isFullscreen && (
        <div
          className={splitDragging ? 'studio-split-resizer studio-split-resizer-dragging' : 'studio-split-resizer'}
          data-testid="studio-split-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label={t('studio.splitResizerTip')}
          title={t('studio.splitResizerTip')}
          onPointerDown={beginSplitResize}
          onPointerMove={moveSplitResize}
          onPointerUp={endSplitResize}
          onPointerCancel={endSplitResize}
        />
      )}
      {isFullscreen && floatingCollapsed && (
        <button
          type="button"
          className="studio-floating studio-floating-collapsed"
          data-testid="studio-floating-collapse"
          aria-expanded={false}
          onClick={toggleFloating}
          onPointerDown={(event) => { beginFloatingDrag(event, true) }}
          onPointerMove={moveFloatingDrag}
          onPointerUp={endFloatingDrag}
          onPointerCancel={endFloatingDrag}
        >
          {t(isTemplateMode ? 'studio.templateCapsule' : 'studio.expandCapsule', { id: requirementId })}
        </button>
      )}
      <div className="studio-body" data-testid="studio-body" hidden={isFullscreen && floatingCollapsed}>
        <header
          className={isFullscreen ? 'studio-head studio-head-draggable' : 'studio-head'}
          data-testid="studio-head"
          onPointerDown={(event) => { beginFloatingDrag(event, false) }}
          onPointerMove={moveFloatingDrag}
          onPointerUp={endFloatingDrag}
          onPointerCancel={endFloatingDrag}
        >
          <div className="studio-title-wrap">
            <span className="studio-title" data-testid="studio-title">
              {templateContext === null
                ? t(isTemplateMode ? 'studio.templateTitle' : 'studio.title', { id: requirementId })
                : templateContext.templateName}
            </span>
            {templateContext !== null && (
              <>
                <button
                  type="button"
                  className="studio-title-edit"
                  data-testid="studio-template-meta-trigger"
                  data-tip={t('studio.metaEditTrigger')}
                  aria-label={t('studio.metaEditTrigger')}
                  aria-expanded={templateMetaOpen}
                  onClick={toggleTemplateMeta}
                >
                  <Pencil aria-hidden="true" size={12} />
                </button>
                {templateMetaOpen && (
                  <div
                    className="studio-popover studio-meta-popover"
                    data-testid="studio-template-meta-popover"
                    role="dialog"
                    aria-label={t('studio.metaTitle')}
                  >
                    <span className="studio-meta-title">{t('studio.metaTitle')}</span>
                    <label className="studio-meta-field">
                      <span>{t('studio.metaName')}</span>
                      <input
                        type="text"
                        data-testid="studio-template-meta-name"
                        value={templateMetaName}
                        onChange={(event) => { setTemplateMetaName(event.target.value) }}
                      />
                    </label>
                    <label className="studio-meta-field">
                      <span>{t('studio.metaCategory')}</span>
                      <select
                        data-testid="studio-template-meta-category"
                        value={templateMetaCategory}
                        onChange={(event) => { setTemplateMetaCategory(event.target.value as TemplateIndustryCategory) }}
                      >
                        {TEMPLATE_INDUSTRY_CATEGORIES.map(category => (
                          <option key={category.id} value={category.id}>{t(category.labelKey)}</option>
                        ))}
                      </select>
                    </label>
                    {templateMetaCategory === 'custom' && (
                      <label className="studio-meta-field">
                        <span>{t('studio.metaCustomCategory')}</span>
                        <input
                          type="text"
                          data-testid="studio-template-meta-custom-category"
                          value={templateMetaCustomCategory}
                          onChange={(event) => { setTemplateMetaCustomCategory(event.target.value) }}
                        />
                      </label>
                    )}
                    <label className="studio-meta-field">
                      <span>{t('studio.metaSummary')}</span>
                      <input
                        type="text"
                        data-testid="studio-template-meta-summary"
                        value={templateMetaSummary}
                        onChange={(event) => { setTemplateMetaSummary(event.target.value) }}
                      />
                    </label>
                    <label className="studio-meta-field">
                      <span>{t('studio.metaGuide')}</span>
                      <textarea
                        data-testid="studio-template-meta-guide"
                        rows={3}
                        value={templateMetaGuide}
                        onChange={(event) => { setTemplateMetaGuide(event.target.value) }}
                      />
                    </label>
                    {templateMetaError !== undefined && (
                      <p className="studio-meta-error" data-testid="studio-template-meta-error">{templateMetaError}</p>
                    )}
                    <div className="studio-meta-actions">
                      <Button
                        size="sm"
                        variant="primary"
                        data-testid="studio-template-meta-apply"
                        onPress={applyTemplateMeta}
                      >
                        {t('studio.metaApply')}
                      </Button>
                    </div>
                  </div>
                )}
              </>
            )}
            {chatSessionId !== null && chatSessionId !== '' && (
              <button
                type="button"
                className="studio-session-id"
                data-testid="studio-session-id"
                data-tip={`${t('chat.sessionIdCopyTip')} · ${chatSessionId}`}
                aria-label={t('chat.sessionIdCopyTip')}
                title={chatSessionId}
                onClick={() => { copyChatSessionId(chatSessionId) }}
              >
                {formatShortSessionId(chatSessionId)}
              </button>
            )}
            {sessionIdCopied && (
              <span className="studio-session-id-copied" data-testid="studio-session-id-copied" role="status">
                {t('chat.sessionIdCopied')}
              </span>
            )}
          </div>
          <div className="studio-head-actions" data-testid="studio-head-actions">
            <MobilePreviewButton
              t={t}
              getHtml={() => { return showingBefore ? committedHtml : staged?.html ?? committedHtml }}
              currentPageId={activePage?.pageId ?? null}
              currentPageName={activePage?.pageName ?? null}
              syncKey={staged?.html ?? committedHtml ?? ''}
            />
            {templateContext === null && maintenance && !isTemplateMode && (
              <Button
                size="sm"
                variant="secondary"
                className="studio-official-pattern"
                data-testid="studio-save-official-pattern"
                isDisabled={staged === null && committedHtml === null}
                onPress={openOfficialPatternEditor}
              >
                {t('studio.saveOfficialPattern')}
              </Button>
            )}
            {isFullscreen && (
              <Button
                isIconOnly
                size="sm"
                variant="ghost"
                className="studio-icon-button"
                data-testid="studio-floating-collapse"
                data-tip={t('studio.collapsePanel')}
                aria-expanded
                aria-label={t('studio.collapsePanel')}
                ref={(node) => { if (node !== null) node.title = t('studio.collapsePanel') }}
                onPress={toggleFloating}
              >
                <PanelRightClose aria-hidden="true" size={16} />
              </Button>
            )}
            {isTemplateMode && (
              <Button
                isIconOnly
                size="sm"
                variant="ghost"
                className="studio-icon-button"
                data-testid="studio-new-chat"
                data-tip={t('studio.newChat')}
                aria-label={t('studio.newChat')}
                isDisabled={turnRunning || busy || chatSessionId === null}
                ref={(node) => { if (node !== null) node.title = t('studio.newChat') }}
                onPress={startNewChat}
              >
                <MessageSquarePlus aria-hidden="true" size={16} />
              </Button>
            )}
            {bridge?.focusSessionInMainWindow !== undefined && (
              <Button
                isIconOnly
                size="sm"
                variant="ghost"
                className="studio-icon-button studio-open-in-chat"
                data-testid="studio-open-in-chat"
                data-tip={chatSessionId === null
                  ? t('studio.openInChat')
                  : `${t('studio.openInChat')} (${formatShortSessionId(chatSessionId)})`}
                aria-label={t('studio.openInChat')}
                isDisabled={chatSessionId === null}
                onPress={() => {
                  if (chatSessionId === null) return
                  void bridge.focusSessionInMainWindow?.(chatSessionId)
                }}
              >
                <ExternalLink aria-hidden="true" size={16} />
              </Button>
            )}
            <Button
              isIconOnly
              size="sm"
              variant={isComparing ? 'primary' : 'ghost'}
              className={isComparing ? 'studio-icon-button studio-icon-button-active' : 'studio-icon-button'}
              data-testid="studio-compare-toggle"
              data-tip={compareLabel}
              data-active={isComparing ? 'true' : 'false'}
              aria-label={compareLabel}
              aria-pressed={isComparing}
              isDisabled={staged === null}
              ref={(node) => { if (node !== null) node.title = compareLabel }}
              onPress={toggleCompare}
            >
              <GitCompareArrows aria-hidden="true" size={16} />
            </Button>
            <Button
              isIconOnly
              size="sm"
              variant="ghost"
              className="studio-icon-button"
              data-testid="studio-mode-toggle"
              data-tip={modeLabel}
              data-mode={viewMode}
              aria-label={modeLabel}
              ref={(node) => { if (node !== null) node.title = modeLabel }}
              onPress={toggleFullscreen}
            >
              {isFullscreen ? <Minimize2 aria-hidden="true" size={16} /> : <Maximize2 aria-hidden="true" size={16} />}
            </Button>
            {isTemplateMode && (templateContext !== null || maintenance) && (
              <button
                type="button"
                className={headSaveEnabled ? 'studio-head-save studio-head-save-dirty' : 'studio-head-save'}
                data-testid="studio-head-save"
                data-dirty={headSaveDirty ? 'true' : 'false'}
                data-save-kind={headSaveKind}
                data-save-testid={templateContext === null ? 'studio-save-official-pattern' : 'studio-template-save-local'}
                data-tip={headSaveTip}
                aria-label={headSaveTip}
                disabled={!headSaveEnabled}
                onClick={runHeadSave}
              >
                <Save aria-hidden="true" size={15} />
                {headSaveEnabled && (
                  <span className="studio-head-save-dot" data-testid="studio-head-save-dot" aria-hidden="true" />
                )}
              </button>
            )}
          </div>
        </header>

        {templateContext !== null && (
          <div className="studio-compact-bar" data-testid="studio-compact-bar" ref={compactBarRef}>
            <button
              type="button"
              className={pagePickerOpen ? 'studio-page-picker-trigger studio-page-picker-trigger-open' : 'studio-page-picker-trigger'}
              data-testid="studio-page-picker-trigger"
              aria-expanded={pagePickerOpen}
              aria-haspopup="dialog"
              aria-label={t('studio.pagePickerAria', {
                name: activePage?.pageName ?? '',
                index: activePageIndex + 1,
                total: templatePages.length,
              })}
              title={t('studio.pagePickerTooltip')}
              onClick={() => {
                setStylePanelOpen(false)
                setPagePickerOpen(open => !open)
              }}
            >
              <span className="studio-current-page" data-testid="studio-current-page">{activePage?.pageName}</span>
              <span className="studio-page-picker-meta">{`${String(activePageIndex + 1)}/${String(templatePages.length)} ▾`}</span>
            </button>
            <div className="studio-layout-seg" data-testid="studio-layout" role="group" aria-label={t('studio.layoutLabel')}>
              <button
                type="button"
                className={canvasLayout === 'single' ? 'studio-layout-btn studio-layout-btn-on' : 'studio-layout-btn'}
                data-testid="studio-layout-single"
                aria-pressed={canvasLayout === 'single'}
                onClick={() => { selectCanvasLayout('single') }}
              >
                {t('studio.layoutSingle')}
              </button>
              <button
                type="button"
                className={canvasLayout === 'canvas' ? 'studio-layout-btn studio-layout-btn-on' : 'studio-layout-btn'}
                data-testid="studio-layout-canvas"
                aria-pressed={canvasLayout === 'canvas'}
                aria-disabled={isComparing}
                disabled={isComparing}
                title={isComparing ? t('studio.compareLayoutLocked') : undefined}
                onClick={() => { selectCanvasLayout('canvas') }}
              >
                {t('studio.layoutCanvas')}
              </button>
            </div>
            <button
              type="button"
              className={stylePanelOpen ? 'studio-style-trigger studio-style-trigger-open' : 'studio-style-trigger'}
              data-testid="studio-style-trigger"
              data-tip={t('studio.styleTriggerTooltip')}
              aria-expanded={stylePanelOpen}
              aria-haspopup="dialog"
              aria-label={t('studio.styleTriggerTooltip')}
              onClick={() => {
                setPagePickerOpen(false)
                setStylePanelOpen(open => !open)
              }}
            >
              <Palette aria-hidden="true" size={15} />
            </button>
            {pagePickerOpen && (
              <div
                className="studio-popover studio-page-popover"
                data-testid="studio-page-bar"
                role="dialog"
                aria-label={t('studio.templatePagesLabel')}
              >
                <div className="studio-page-bar-head">
                  <span className="studio-page-label" data-testid="studio-page-label">
                    {t('studio.templatePagesLabel')}
                  </span>
                  {bothPortals && (
                    <div className="studio-page-segments" role="group" aria-label={t('studio.templatePagesLabel')}>
                      <button
                        type="button"
                        className={pagePortalTab === 'mobile' ? 'studio-page-segment studio-page-segment-on' : 'studio-page-segment'}
                        data-testid="studio-page-portal-mobile"
                        aria-pressed={pagePortalTab === 'mobile'}
                        onClick={() => { selectPortal('mobile') }}
                      >
                        {t('studio.pagePortalMobile', { count: templatePages.filter(page => page.portal === 'mobile').length })}
                      </button>
                      <button
                        type="button"
                        className={pagePortalTab === 'desktop' ? 'studio-page-segment studio-page-segment-on' : 'studio-page-segment'}
                        data-testid="studio-page-portal-desktop"
                        aria-pressed={pagePortalTab === 'desktop'}
                        onClick={() => { selectPortal('desktop') }}
                      >
                        {t('studio.pagePortalDesktop', { count: templatePages.filter(page => page.portal === 'desktop').length })}
                      </button>
                    </div>
                  )}
                </div>
                <div className="studio-page-pills" data-testid="studio-page-pills">
                  {visiblePagePills.map((page) => {
                    const pending = pendingByPage.get(page.pageId) ?? 0
                    const active = page.pageId === activePage?.pageId
                    const deletable = active && templatePages.length > 1
                    const pillClass = [
                      'studio-page-pill',
                      active ? 'studio-page-pill-on' : '',
                      deletable ? 'studio-page-pill-deletable' : '',
                    ].filter(token => token !== '').join(' ')
                    return (
                      <span key={page.pageId} className="studio-page-pill-wrap" data-page-id={page.pageId}>
                        <button
                          type="button"
                          className={pillClass}
                          data-testid="studio-page-pill"
                          data-page-id={page.pageId}
                          data-active={active ? 'true' : 'false'}
                          aria-pressed={active}
                          onClick={() => { switchPage(page.pageId) }}
                        >
                          {refinedPageIds.has(page.pageId) && (
                            <span className="studio-page-dot" data-testid="studio-page-refined" aria-label={t('studio.pageRefined')} />
                          )}
                          <span>{page.pageName}</span>
                          {pending > 0 && (
                            <span
                              className="studio-page-count"
                              data-testid="studio-page-notes"
                              title={t('studio.pagePendingNotes', { count: pending })}
                            >
                              {pending}
                            </span>
                          )}
                        </button>
                        {deletable && (
                          <button
                            type="button"
                            className="studio-page-pill-del"
                            data-testid="studio-page-delete"
                            data-page-id={page.pageId}
                            aria-label={t('studio.pageDelete')}
                            title={t('studio.pageDelete')}
                            onClick={(event) => {
                              event.stopPropagation()
                              deletePage(page.pageId)
                            }}
                          >
                            ×
                          </button>
                        )}
                      </span>
                    )
                  })}
                  <button
                    type="button"
                    className={addingPage ? 'studio-page-pill-add studio-page-pill-add-on' : 'studio-page-pill-add'}
                    data-testid="studio-page-add-toggle"
                    aria-expanded={addingPage}
                    onClick={toggleAddPagePanel}
                  >
                    {t('studio.pageAddToggle')}
                  </button>
                </div>
                {addingPage && (
                  <div className="studio-page-add-panel" data-testid="studio-page-add-panel">
                    <input
                      className="studio-page-add-name"
                      data-testid="studio-page-add-name"
                      value={newPageName}
                      placeholder={t('studio.pageAddNamePlaceholder')}
                      aria-label={t('studio.pageAddNamePlaceholder')}
                      onChange={(event) => { setNewPageName(event.target.value) }}
                      onKeyDown={(event) => {
                        if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
                        event.preventDefault()
                        confirmAddPage()
                      }}
                    />
                    <span className="studio-page-add-hint">{t('studio.pageAddPatternLabel')}</span>
                    <div className="studio-pattern-pills" data-testid="studio-page-add-patterns">
                      {patternChoices.map(choice => (
                        <button
                          key={choice.id}
                          type="button"
                          className={choice.id === patternChoiceId
                            ? 'studio-pattern-pill studio-pattern-pill-on'
                            : 'studio-pattern-pill'}
                          data-testid="studio-pattern-pill"
                          data-pattern-id={choice.id}
                          aria-pressed={choice.id === patternChoiceId}
                          onClick={() => { setNewPagePattern(choice.id) }}
                        >
                          {choice.label}
                        </button>
                      ))}
                    </div>
                    <div className="studio-page-add-actions">
                      <Button
                        size="sm"
                        variant="secondary"
                        data-testid="studio-page-add-cancel"
                        onPress={() => { setAddingPage(false) }}
                      >
                        {t('studio.pageAddCancel')}
                      </Button>
                      <Button
                        size="sm"
                        variant="primary"
                        data-testid="studio-page-add-confirm"
                        onPress={confirmAddPage}
                      >
                        {t('studio.pageAddConfirm')}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            )}
            {stylePanelOpen && (
              <div className="studio-popover studio-style-popover" data-testid="studio-theme-bar" role="group" aria-label={t('studio.stylePanelLabel')}>
                <div className="studio-theme-row" data-testid="studio-theme-mode">
                  <span className="studio-theme-label">{t('studio.themeModeLabel')}</span>
                  <div className="studio-theme-segments">
                    <button
                      type="button"
                      className={templateContext.theme === 'light' ? 'studio-theme-segment studio-theme-segment-on' : 'studio-theme-segment'}
                      data-testid="studio-theme-light"
                      aria-pressed={templateContext.theme === 'light'}
                      onClick={() => { applyTemplateAppearance({ theme: 'light' }) }}
                    >
                      {t('studio.themeLight')}
                    </button>
                    <button
                      type="button"
                      className={templateContext.theme === 'dark' ? 'studio-theme-segment studio-theme-segment-on' : 'studio-theme-segment'}
                      data-testid="studio-theme-dark"
                      aria-pressed={templateContext.theme === 'dark'}
                      onClick={() => { applyTemplateAppearance({ theme: 'dark' }) }}
                    >
                      {t('studio.themeDark')}
                    </button>
                  </div>
                </div>
                <div className="studio-theme-row" data-testid="studio-theme-libraries">
                  <span className="studio-theme-label">{t('studio.themeLibraryLabel')}</span>
                  <div className="studio-theme-pills">
                    {libraryState.libraries.map(library => (
                      <button
                        key={library.id}
                        type="button"
                        className={library.id === templateContext.libraryId
                          ? 'studio-theme-pill studio-theme-pill-on'
                          : 'studio-theme-pill'}
                        data-testid="studio-theme-library"
                        data-library-id={library.id}
                        aria-pressed={library.id === templateContext.libraryId}
                        onClick={() => { applyTemplateAppearance({ libraryId: library.id }) }}
                      >
                        {library.name}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="studio-theme-row" data-testid="studio-theme-accents">
                  <span className="studio-theme-label">{t('studio.themeAccentLabel')}</span>
                  <div className="studio-theme-accents">
                    {STUDIO_ACCENT_CHOICES.map(color => (
                      <button
                        key={color}
                        type="button"
                        className={templateContext.accentOverride === color
                          ? 'studio-theme-accent studio-theme-accent-on'
                          : 'studio-theme-accent'}
                        style={{ background: color }}
                        data-testid="studio-theme-accent"
                        data-accent={color}
                        aria-label={color}
                        aria-pressed={templateContext.accentOverride === color}
                        onClick={() => { applyTemplateAppearance({ accentOverride: color }) }}
                      />
                    ))}
                    <button
                      type="button"
                      className="studio-theme-accent-reset"
                      data-testid="studio-theme-accent-reset"
                      onClick={() => { applyTemplateAppearance({ accentOverride: null }) }}
                    >
                      {t('studio.themeAccentReset')}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {staged !== null && (
          <div className="studio-staged-bar" data-testid="studio-staged-bar" data-staged="true">
            {isComparing
              ? (
                <div className="studio-compare-status" data-testid="studio-compare-status">
                  <span className="studio-compare-label">{t('studio.comparingLabel')}</span>
                  <Button
                    size="sm"
                    variant="secondary"
                    className="studio-compare-exit"
                    data-testid="studio-compare-exit"
                    isDisabled={busy}
                    onPress={toggleCompare}
                  >
                    {t('studio.exitCompare')}
                  </Button>
                </div>
              )
              : (
                <div className="studio-segmented" role="group" aria-label={t('studio.viewSwitch')}>
                  <button
                    type="button"
                    className={showingBefore ? 'studio-segment studio-segment-on' : 'studio-segment'}
                    data-testid="studio-view-before"
                    aria-pressed={showingBefore}
                    onClick={() => { switchView(true) }}
                  >
                    {t('studio.viewBefore')}
                  </button>
                  <button
                    type="button"
                    className={!showingBefore ? 'studio-segment studio-segment-on' : 'studio-segment'}
                    data-testid="studio-view-after"
                    aria-pressed={!showingBefore}
                    onClick={() => { switchView(false) }}
                  >
                    {t('studio.viewAfter')}
                  </button>
                </div>
              )}
            <div className="studio-staged-actions">
              {!isTemplateMode && (
                <Button size="sm" variant="primary" data-testid="studio-commit-staged" isDisabled={busy} onPress={() => { void commit(false, false) }}>
                  {t('studio.confirmCommit')}
                </Button>
              )}
              <Button
                size="sm"
                variant="secondary"
                className="studio-staged-discard"
                data-testid="studio-discard-staged"
                isDisabled={busy}
                onPress={() => { void discard() }}
              >
                {t(isTemplateMode ? 'studio.templateDiscard' : 'studio.discard')}
              </Button>
            </div>
          </div>
        )}

        <CoDesignThread
          key={threadEpoch}
          t={t}
          bridge={bridge}
          sessionId={chatSessionId}
          streamId={followStreamId}
          turn={turn}
          onStageComplete={refreshAfterTurn}
          onRunningChange={handleRunningChange}
          onStagePreview={previewStagedChange}
          onFocusAnchor={focusAnchorOnCanvas}
          changeCard={staged === null
            ? undefined
            : (
              <>
                {visualAuditState === 'idle' ? null : (
                  <div
                    className={`studio-audit-strip studio-audit-strip-${visualAuditState}`}
                    data-testid="studio-visual-audit-strip"
                    data-state={visualAuditState}
                    role="status"
                  >
                    <div className="studio-audit-strip-head">
                      <span className="studio-audit-strip-title">
                        {visualAuditState === 'fixing' && <span className="studio-audit-pulse" aria-hidden="true" />}
                        {visualAuditState === 'fixed' && <span aria-hidden="true">✓</span>}
                        {visualAuditState === 'residual' && <span aria-hidden="true">!</span>}
                        {t(visualAuditState === 'fixing'
                          ? 'studio.visualAuditFixing'
                          : visualAuditState === 'fixed'
                            ? 'studio.visualAuditFixed'
                            : 'studio.visualAuditResidual',
                        { count: visualAuditIssues.length })}
                      </span>
                      {visualAuditState === 'fixed' && (
                        <button
                          type="button"
                          className="studio-audit-toggle"
                          data-testid="studio-visual-audit-toggle"
                          aria-expanded={visualAuditDetailOpen}
                          onClick={() => { visualAuditActorRef.send({ type: 'TOGGLE_DETAIL' }) }}
                        >
                          {visualAuditDetailOpen ? t('studio.visualAuditHideDetail') : t('studio.visualAuditShowDetail')}
                        </button>
                      )}
                      {visualAuditState === 'residual' && (
                        <button
                          type="button"
                          className="studio-audit-retry"
                          data-testid="studio-visual-audit-retry"
                          disabled={turnRunning || busy}
                          onClick={retryVisualAudit}
                        >
                          {t('studio.visualAuditRetry')}
                        </button>
                      )}
                    </div>
                    {visualAuditState === 'fixing'
                      || visualAuditState === 'residual'
                      || visualAuditDetailOpen
                      ? (
                        <ul className="studio-audit-issues" data-testid="studio-visual-audit-issues">
                          {visualAuditIssues.map(issue => (
                            <li key={`${issue.kind}-${issue.domPath}-${issue.message}`}>
                              <strong>{issue.message}</strong>
                              <span className="studio-audit-path">{issue.domPath}</span>
                            </li>
                          ))}
                        </ul>
                      )
                      : null}
                  </div>
                )}
                <ChangeCard
                  t={t}
                  staged={staged}
                  busy={busy}
                  syncStatus={syncStatus}
                  requirementLocked={isTemplateMode}
                  onCommit={(applyDiff, amend) => { void commit(applyDiff, amend) }}
                  onDiscard={() => { void discard() }}
                  onVisualReview={() => { void runVisualReview() }}
                  visualReviewDisabled={turnRunning || visualReviewBusy}
                />
              </>
            )}
        />
        <AnchorComposer
          t={t}
          bridge={bridge}
          running={turnRunning || busy}
          limits={imageLimits}
          onSend={handleComposerSend}
          {...(activePage === undefined ? {} : { page: { id: activePage.pageId, name: activePage.pageName } })}
          {...(templatePages.length === 0
            ? {}
            : { pages: templatePages.map(page => ({ id: page.pageId, name: page.pageName })) })}
          onJumpToPage={switchPage}
          onFocusAnchor={focusAnchorOnCanvas}
          onAnchorsChange={setAnchors}
          {...(droppedPageId === undefined ? {} : { droppedPageId })}
          modelControls={(
            <div className="studio-model-picker">
              <button
                type="button"
                className="studio-model-chip"
                data-testid="studio-model-chip"
                data-source={effectiveModel?.source ?? 'none'}
                aria-expanded={modelPickerOpen}
                aria-label={t('studio.modelChipAria')}
                title={effectiveModel === null
                  ? t('studio.modelChipAria')
                  : `${effectiveModel.providerName} · ${effectiveModel.modelName}`}
                onClick={() => { setModelPickerOpen(open => !open) }}
              >
                <span className="studio-model-chip-name">
                  {effectiveModel === null
                    ? t(modelCatalogQuery.isSuccess ? 'studio.modelNoOptions' : 'studio.modelUnavailable')
                    : effectiveModel.modelName}
                </span>
                <ChevronDown size={12} aria-hidden="true" className="studio-model-chip-icon" />
              </button>
              {modelPickerOpen && (
                <div
                  className="studio-model-options"
                  data-testid="studio-model-options"
                  role="listbox"
                  aria-label={t('studio.modelPickerTitle')}
                >
                  {modelCatalog.options.length === 0
                    ? <p className="studio-model-options-empty">{t('studio.modelUnavailable')}</p>
                    : modelCatalog.options.map((option) => {
                      const selected = effectiveModel !== null
                        && effectiveModel.provider === option.provider
                        && effectiveModel.model === option.model
                      return (
                        <button
                          key={`${option.provider}/${option.model}`}
                          type="button"
                          role="option"
                          className={selected ? 'studio-model-option studio-model-option-on' : 'studio-model-option'}
                          data-testid="studio-model-option"
                          data-provider={option.provider}
                          data-model={option.model}
                          aria-selected={selected}
                          onClick={() => { chooseModel(option) }}
                        >
                          <span>{option.providerName} · {option.modelName}</span>
                          {/* 供应商与来源标记只在下拉里出现，底行芯片保持纯模型名。 */}
                          {selected && (
                            <span className="studio-model-option-tag">{t(modelSourceKey(effectiveModel.source))}</span>
                          )}
                        </button>
                      )
                    })}
                </div>
              )}
            </div>
          )}
          reasoningControls={effectiveModel?.reasoning !== undefined && currentReasoningEffort !== undefined
            ? (
              <div className="studio-chip-wrap">
                <button
                  type="button"
                  className="studio-reasoning-chip"
                  data-testid="studio-reasoning-chip"
                  data-level={currentReasoningEffort}
                  aria-expanded={reasoningPickerOpen}
                  aria-label={t('studio.reasoningAria')}
                  onClick={() => { setReasoningPickerOpen(open => !open) }}
                >
                  {t('studio.reasoningChip', { level: reasoningText(t, currentReasoningEffort) })}
                  <ChevronDown size={11} aria-hidden="true" />
                </button>
                {reasoningPickerOpen && (
                  <div className="studio-popover-up studio-reasoning-menu" data-testid="studio-reasoning-menu" role="listbox" aria-label={t('studio.reasoningMenuTitle')}>
                    <span className="studio-popover-head">{t('studio.reasoningMenuTitle')}</span>
                    {STUDIO_REASONING_CHOICES.map(choice => (
                      <button
                        key={choice.id}
                        type="button"
                        role="option"
                        className={choice.id === currentReasoningEffort
                          ? 'studio-reasoning-option studio-reasoning-option-on'
                          : 'studio-reasoning-option'}
                        data-testid={`studio-reasoning-option-${choice.id}`}
                        aria-selected={choice.id === currentReasoningEffort}
                        onClick={() => { chooseReasoningEffort(choice.id) }}
                      >
                        <span>
                          {t(choice.labelKey)}
                          <span className="studio-reasoning-option-sub">{t(choice.descKey)}</span>
                        </span>
                        {choice.id === currentReasoningEffort && <span aria-hidden="true">✓</span>}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )
            : null}
          contextControls={contextWindow === undefined && contextUsage.used === undefined
            ? null
            : (
              <div className="studio-context-wrap">
                <button
                  type="button"
                  className="studio-context-chip"
                  data-testid="studio-context-chip"
                  aria-expanded={contextPanelOpen}
                  aria-label={t('studio.contextChipAria')}
                  onClick={() => { setContextPanelOpen(open => !open) }}
                >
                  {`${formatCompactTokens(contextUsage.used ?? 0)} / ${contextWindow === undefined ? '—' : formatCompactTokens(contextWindow)}`}
                </button>
                {contextPanelOpen && (
                  <div className="studio-popover-up studio-context-popover" data-testid="studio-context-popover" role="dialog" aria-label={t('studio.contextChipAria')}>
                    <div className="studio-context-meta">
                      <span>{t('studio.contextUsage')}</span>
                      <strong>{t('studio.contextPercent', { percent: contextPercent })}</strong>
                    </div>
                    <div className="studio-context-bar-bg">
                      <div
                        className="studio-context-bar-fill"
                        style={{ width: `${String(contextPercent)}%` }}
                      />
                    </div>
                    <p className="studio-context-hint">{t('studio.contextHint')}</p>
                    <div className="studio-context-actions">
                      <button
                        type="button"
                        className="studio-context-action"
                        data-testid="studio-context-compact"
                        disabled={turnRunning || busy || chatSessionId === null}
                        onClick={() => { void compactContext() }}
                      >
                        {t('studio.contextCompact')}
                      </button>
                      <button
                        type="button"
                        className="studio-context-action"
                        data-testid="studio-context-new"
                        disabled={turnRunning || busy || chatSessionId === null}
                        onClick={restartContext}
                      >
                        {t('studio.contextRestart')}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          notice={modelNotice === null
            ? null
            : (
              <div className="studio-model-change-notice" data-testid="studio-model-change-notice" role="status">
                <span>{modelNotice}</span>
                <button
                  type="button"
                  className="studio-model-notice-close"
                  data-testid="studio-model-notice-close"
                  aria-label={t('studio.modelNoticeClose')}
                  onClick={() => { setModelNotice(null) }}
                >
                  ×
                </button>
              </div>
            )}
        />

        {notice !== undefined && <p className="studio-notice" data-testid="studio-notice">{notice}</p>}
      </div>
      <PatternEditorModal
        t={t}
        isOpen={officialPatternHtml !== null}
        onOpenChange={(open) => { if (!open) setOfficialPatternHtml(null) }}
        mode="create"
        {...(officialPatternDraft === undefined ? {} : { source: officialPatternDraft })}
        libraries={libraryState.libraries}
        libraryId={libraryState.defaultLibraryId}
        canPublish
        onPublished={(pattern) => {
          setNotice(t('studio.officialPatternSaved', { name: pattern.name ?? pattern.id }))
        }}
      />
    </div>
  )
}
