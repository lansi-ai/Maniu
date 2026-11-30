/**
 * 原型页：左窄版本列表（待确认修改 / 当前正式版 / 历史版本）+ 右宽实时画布。
 *
 * 预览 iframe 使用 `sandbox="allow-scripts allow-forms"`（无 `allow-same-origin`）叠加离线 CSP，
 * 实现窗口内直接交互的同时隔离主窗权限与外网请求；页面只读 `prototype/*` Remote，
 * 不直连磁盘或网络，也不展示开发机理黑话。画布通过 `postMessage` 同步业务端与主题，
 * 暂存版加载后还会触发一次运行期自检：脚本错误、undefined 文本、横向溢出与主题/端切换
 * 由外壳回传，页面用诊断条汇总并支持一键自动修复。
 * 生成前先把设计系统包落盘成 `.spec/design-system/` 的单一真相源。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { JSX } from 'react'
import {
  Button, Dropdown, Input, ListBox, Modal, Select, TextArea, useOverlayState,
} from '@heroui/react'
import { Bookmark, ChevronDown, Loader2, Monitor, Moon, RotateCcw, Smartphone, Sun, Tablet } from 'lucide-react'

import type { SessionSummary } from '../store.ts'
import { browserStorage } from '../prefs.ts'
import { useOpLiveFeeds, type OpLiveFeed } from '../shell/op-live-feed.ts'
import { OperationCardsPortal } from '../shell/operation-cards-portal.tsx'
import type { OperationCardView } from '../shell/operation-cards.tsx'
import {
  appendRunSteps, createTaskRun, finishTaskRun, listTaskRuns, reconcileRunStatus, setTaskRunModel, updateRunStep,
  type TaskRunArtifact, type TaskRunParam, type TaskRunRecord, type TaskRunSessionSignal, type TaskRunStepInput,
} from '../shell/task-runs.ts'
import { prototypeRegenCardKey, prototypeRegenCardView, type PrototypeRegenPhase, type PrototypeRegenPlanProgress } from '../prototype/regen-card.ts'
import type { Translate } from '../locale.ts'
import type {
  PrototypeAssemblyWarning, PrototypeSnapshotMeta, PrototypeStagedView, UnaryCall,
} from '../prototype/remote.ts'
import {
  commitStagedPrototype,
  discardStagedPrototype,
  getPrototypeSnapshot,
  getStagedPrototype,
  listPrototypeSnapshots,
  prefetchStyle,
  reassemblePrototype,
  restorePrototypeSnapshot,
  syncDesignSystem,
} from '../prototype/remote.ts'
import {
  buildBlueprintPrompt,
  buildPortalChunkPrompt,
  buildPortalShellPrompt,
  buildProjectPrototypeRegeneratePrompt,
  buildPrototypeRuntimeFixPrompt,
  styleSummaryText,
  type PrototypePortalPromptConfig,
} from '../prototype/prompt.ts'
import {
  createRuntimeAuditId,
  parseRuntimeAuditResult,
  runtimeAuditIssueDetail,
  runtimeAuditIssueLabelKey,
  runtimeAuditSummary,
  type RuntimeAuditResult,
} from '../prototype/runtime-audit.ts'
import {
  BLUEPRINT_RELATIVE_PATH,
  needsBlueprintSharding,
  parseBlueprintText,
  partitionBlueprintFeatures,
  type PrototypeBlueprint,
  type PrototypeBlueprintFeature,
} from '../prototype/blueprint.ts'
import { WORKSPACE_READ_LINES } from '../spec/files.ts'
import {
  buildDesignSystemFiles,
  buildMiniSpecimenPreviewHtml,
  DEFAULT_PROTOTYPE_LIBRARY_ID,
  librarySwatches,
  resolveLibraryCopy,
  resolvePrototypeLibrary,
  usePrototypeLibraryState,
} from '../prototype/libraries.ts'
import {
  biasMismatch,
  biasPresets,
  biasRuleFor,
  inferBias,
  rankLibraries,
  recommendPortalDevice,
  type PrototypeBiasId,
  type PrototypeBiasSelection,
  type PrototypeDevice,
  type PrototypePortal,
  type PrototypePortalScope,
} from '../prototype/recommend.ts'
import { detectHtmlPortals } from '../prototype/portals.ts'
import {
  buildDefaultTemplatePages,
  createUserTemplate,
  extractTemplatePagesFromBlueprint,
  filterTemplatePagesForPortal,
  TEMPLATE_INDUSTRY_CATEGORIES,
  templateName,
  templatePortalLabelKey,
  templateSummary,
  usePrototypeTemplateState,
  type PrototypeTemplate,
  type TemplateIndustryCategory,
  type TemplatePageMapping,
  type TemplatePortalKind,
} from '../prototype/templates.ts'
import {
  CUSTOM_SIZE_ID,
  CUSTOM_SIZE_MAX,
  CUSTOM_SIZE_MIN,
  clampCustomSize,
  computePreviewScale,
  defaultPresetId,
  deviceFrameSize,
  presetsForDevice,
  resolveDeviceViewport,
  type PreviewDevice,
  type SizedPreviewDevice,
} from '../prototype/device-preview.ts'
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
  /** 当前项目根目录；多窗口任务编排按它隔离持久化。 */
  readonly projectPath?: string | undefined
  /** 现有需求编号，按新到旧排列；打开协作修改时需要一个需求作为上下文。 */
  readonly requirementIds: readonly string[]
  /** 投影里的需求列表，用于多需求汇总重新生成与增量补充。 */
  readonly requirements?: readonly RequirementDocRow[] | undefined
  /** 会话列表，用于感知后台生成会话完成并自动刷新画布。 */
  readonly sessions?: readonly SessionSummary[] | undefined
  /** 后台发起一条 maniu-prototype 会话；label 决定会话列表里的短标题。 */
  readonly onStartSession?: ((
    prompt: string,
    agentPreset?: string,
    taskId?: string,
    label?: string,
  ) => Promise<{ readonly ok: boolean; readonly message: string; readonly sessionId?: string }>) | undefined
  /** 跳转到指定会话查看生成过程。 */
  readonly onOpenSession?: ((sessionId: string) => void) | undefined
  /** 报告本轮计划里的中间子会话；全局完成提示据此静默，只在最后一步结束后提醒。 */
  readonly onIntermediateSessionsChange?: ((sessionIds: readonly string[]) => void) | undefined
  /** 从需求详情带来的上下文；缺省用最新一条需求。 */
  readonly initialRequirementId?: string | undefined
  /** 当前页面是否处于可见态；从其它页面切回时刷新一次。 */
  readonly visible?: boolean | undefined
  /** 跳到需求页新建或查看需求。 */
  readonly onOpenRequirements: () => void
  /** 一元调用注入点；缺省走宿主 preload。 */
  readonly call?: UnaryCall | undefined
  /** 本轮执行结束时读取会话模型与 Token 占用。 */
  readonly runSignals?: ((sessionId: string) => TaskRunSessionSignal) | undefined
  /** 浮卡「全部历史」：打开执行台账并选中本轮记录。 */
  readonly onOpenHistory?: ((runId: string | null) => void) | undefined
  /** 把「按台账重建剩余计划并自动续跑」的处理函数交给 App；传 null 表示注销。 */
  readonly onResumeHandle?: ((
    handler: ((run: TaskRunRecord) => Promise<{ readonly ok: boolean; readonly message: string }>) | null,
  ) => void) | undefined
  /** 模板库点「使用此模板」带来的一次性模板 id。 */
  readonly pendingTemplateId?: string | null | undefined
  /** 消费一次性模板 id 后清空，避免切页回来重复套用。 */
  readonly onConsumePendingTemplate?: (() => void) | undefined
  /** 保存模板成功后的「去模板库查看」入口。 */
  readonly onOpenTemplateLibrary?: (() => void) | undefined
}

type RegenMode = 'all' | 'single' | 'incremental'

/** 项目级暂存文件：收尾成功时与蓝图一起作为本轮产出。 */
const STAGED_PROTOTYPE_PATH = '.spec/prototypes/__project__/staged.json'

/** 一端的业务偏向草稿；`custom` 非空时优先于预设。 */
interface BiasDraft {
  readonly biasId: PrototypeBiasId
  readonly custom: string
}

function biasSelection(draft: BiasDraft): PrototypeBiasSelection {
  const custom = draft.custom.trim()
  return custom === '' ? { kind: 'preset', id: draft.biasId } : { kind: 'custom', text: custom }
}

function deviceLabel(device: PrototypeDevice, t: Translate): string {
  if (device === 'mobile') return t('prototypePage.deviceMobile')
  if (device === 'desktop') return t('prototypePage.deviceDesktop')
  return t('prototypePage.regenDeviceResponsive')
}

/** 项目级端设备缓存键前缀：按项目路径隔离，刷新或重启后仍能识别上次选择。 */
const PORTAL_DEVICES_KEY_PREFIX = 'lcoder.prototype.portal-devices.'

/** 缓存里各端上次选择的设备形态；缺省表示还没选过。 */
interface PortalDeviceCache {
  readonly user?: PrototypeDevice
  readonly admin?: PrototypeDevice
}

function isPrototypeDevice(value: unknown): value is PrototypeDevice {
  return value === 'mobile' || value === 'desktop' || value === 'responsive'
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 读取某个项目缓存的两端设备选择；没有项目或存储不可用时返回空缓存。
 * @param projectPath - 项目根目录。
 * @returns 已持久化的端设备；缺省字段表示还没选过。
 */
function readPortalDevices(projectPath: string | undefined): PortalDeviceCache {
  if (projectPath === undefined || projectPath === '') return {}
  try {
    const raw = browserStorage()?.getItem(`${PORTAL_DEVICES_KEY_PREFIX}${projectPath}`)
    if (raw === null || raw === undefined) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!isPlainRecord(parsed)) return {}
    return {
      ...(isPrototypeDevice(parsed['user']) ? { user: parsed['user'] } : {}),
      ...(isPrototypeDevice(parsed['admin']) ? { admin: parsed['admin'] } : {}),
    }
  } catch {
    // 坏数据或存储不可用时按未选过处理，界面回到默认设备。
    return {}
  }
}

/**
 * 把两端设备选择按项目写进本地缓存；写入失败只影响下次启动的默认值。
 * @param projectPath - 项目根目录。
 * @param devices - 当前两端设备。
 */
function writePortalDevices(projectPath: string | undefined, devices: PortalDeviceCache): void {
  if (projectPath === undefined || projectPath === '') return
  try {
    browserStorage()?.setItem(`${PORTAL_DEVICES_KEY_PREFIX}${projectPath}`, JSON.stringify(devices))
  } catch {
    // 配额满或被禁用时保留本次内存选择，不阻塞生成。
  }
}

/**
 * 端设备到预览框的映射：手机端套手机框，桌面端与自适应铺满宽屏。
 * @param device - 该端生成设备。
 * @param portal - 目标端，用于缺省兜底。
 * @returns 预览设备。
 */
function previewDeviceOf(device: PrototypeDevice | undefined, portal: PrototypePortal): PreviewDevice {
  const resolved = device ?? (portal === 'user' ? 'mobile' : 'desktop')
  return resolved === 'mobile' ? 'mobile' : 'desktop'
}

/** 自定义尺寸的两个输入框草稿；保留原始文本便于连续输入。 */
interface CustomSizeDraft {
  readonly width: string
  readonly height: string
}

/** 手机与平板的自定义尺寸初始值，来源于各自默认预设。 */
const DEFAULT_CUSTOM_DRAFTS: Readonly<Record<SizedPreviewDevice, CustomSizeDraft>> = {
  mobile: { width: '390', height: '844' },
  tablet: { width: '820', height: '1180' },
}

/** 「存为模板」表单草稿。 */
interface SaveTemplateForm {
  readonly name: string
  readonly category: TemplateIndustryCategory
  readonly customCategoryLabel: string
  readonly summary: string
  readonly designGuide: string
  readonly bindLibrary: boolean
  readonly includeRequirements: boolean
}

/** 新建「存为模板」表单的默认值。 */
const EMPTY_SAVE_TEMPLATE_FORM: SaveTemplateForm = {
  name: '',
  category: 'productivity',
  customCategoryLabel: '',
  summary: '',
  designGuide: '',
  bindLibrary: true,
  includeRequirements: true,
}

/**
 * 按当前原型与生成范围判断模板端形态。
 * @param html - 当前展示的原型 HTML；没有时传 null。
 * @param portalScope - 生成弹窗的端范围。
 * @param userDevice - 用户端设备形态。
 * @returns 模板端形态。
 */
function templatePortalKindOf(
  html: string | null,
  portalScope: PrototypePortalScope,
  userDevice: PrototypeDevice,
): TemplatePortalKind {
  if (html !== null) {
    const presence = detectHtmlPortals(html)
    if (presence.user && presence.admin) return 'dual'
    if (presence.admin) return 'desktop'
    if (presence.user) return userDevice === 'desktop' ? 'desktop' : 'mobile'
  }
  if (portalScope === 'both') return 'dual'
  if (portalScope === 'admin') return 'desktop'
  return userDevice === 'desktop' ? 'desktop' : 'mobile'
}

/**
 * 按当前业务偏向给出模板行业分类初值。
 * @param biasId - 业务偏向标识。
 * @returns 模板行业分类。
 */
function templateCategoryOfBias(biasId: PrototypeBiasId): TemplateIndustryCategory {
  if (biasId === 'mall') return 'retail'
  if (biasId === 'community') return 'community'
  if (biasId === 'admin') return 'crm'
  return 'productivity'
}

/**
 * 取「存为模板」的默认名称：主需求标题，其次项目目录名。
 * @param requirements - 当前未关闭需求。
 * @param projectPath - 项目根目录。
 * @param t - 取词函数。
 * @returns 预填的模板名称。
 */
function defaultTemplateName(
  requirements: readonly RequirementDocRow[],
  projectPath: string | undefined,
  t: Translate,
): string {
  const title = requirements.map(row => row.title?.trim() ?? '').find(item => item !== '')
  if (title !== undefined) return title
  const base = projectPath?.replaceAll('\\', '/').split('/').filter(Boolean).at(-1)
  return base === undefined || base === '' ? t('protoTpl.defaultName') : base
}

function firstUrl(text: string): string | undefined {
  return /https?:\/\/[^\s]+/.exec(text)?.[0]
}

function withoutFirstUrl(text: string): string {
  const url = firstUrl(text)
  return url === undefined ? text.trim() : text.replace(url, ' ').trim()
}

/**
 * 弹窗顶栏的磨砂浮层下拉：无底色触发器 + 圆角菜单 + 选中项勾选。
 * @param props - 选项、当前值与选择回调。
 * @returns 下拉菜单。
 */
function RegenMenu<T extends string>(props: {
  readonly testId: string
  readonly ariaLabel: string
  readonly label: string
  readonly options: readonly { readonly id: T; readonly label: string }[]
  readonly selected: T
  readonly onSelect: (id: T) => void
  readonly align?: 'start' | 'end'
}): JSX.Element {
  return (
    <Dropdown>
      <Dropdown.Trigger
        className="prototype-regen-menu-trigger"
        data-testid={`${props.testId}-trigger`}
        aria-label={props.ariaLabel}
      >
        <span data-testid={`${props.testId}-label`}>{props.label}</span>
        <ChevronDown size={12} aria-hidden="true" />
      </Dropdown.Trigger>
      <Dropdown.Popover
        className="prototype-regen-menu-popover"
        placement={props.align === 'end' ? 'bottom right' : 'bottom left'}
      >
        <Dropdown.Menu
          aria-label={props.ariaLabel}
          selectionMode="single"
          selectedKeys={[props.selected]}
          onAction={(key) => {
            const next = props.options.find(option => option.id === key)
            if (next !== undefined) props.onSelect(next.id)
          }}
        >
          {props.options.map(option => (
            <Dropdown.Item
              key={option.id}
              id={option.id}
              textValue={option.label}
              data-testid={`${props.testId}-item-${option.id}`}
            >
              <span>{option.label}</span>
              <Dropdown.ItemIndicator />
            </Dropdown.Item>
          ))}
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  )
}

function requirementStateLabel(state: RequirementDocRow['state'], t: Translate): string {
  if (state === 'confirmed') return t('prototypePage.regenStateConfirmed')
  if (state === 'released') return t('prototypePage.regenStateReleased')
  return t('prototypePage.regenStateDraft')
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
  /** 本次生成是否覆盖双端，供进度估算选择对应的目标字符数。 */
  readonly isDual: boolean
  /** 双端拆分生成时的当前端与序号；单端生成时不带。 */
  readonly portalStep?: { readonly portal: PrototypePortal; readonly index: number; readonly total: number }
  /** 当前阶段：梳理功能清单、绘制界面或收尾检查。 */
  readonly phase?: PrototypeRegenPhase
  /** 整套计划的位置；跨子会话显示第几步、共几步与正在绘制的模块。 */
  readonly planProgress?: PrototypeRegenPlanProgress
}

/** 一次生成里的一步：蓝图、整端、外壳或分片。 */
type RunStep =
  | { readonly kind: 'blueprint'; readonly prompt: string }
  | {
    readonly kind: 'portal' | 'shell' | 'chunk'
    readonly portal: PrototypePortal
    readonly prompt: string
    /** 该步的展示序号与总数：分片用自身 1/6…6/6，外壳与整端用端内步数。 */
    readonly index: number
    readonly total: number
    /** 本端总步数（外壳 + 各分片）；步骤阶段标签按它显示「用户端（7 步）」。 */
    readonly portalTotal: number
    readonly chunkId?: string
    /** 这一步要绘制的模块展示名；卡片副标用来告诉人正在画什么。 */
    readonly moduleNames?: readonly string[]
  }

/** 非蓝图步骤：整端、外壳或分片。 */
type PortalRunStep = Exclude<RunStep, { readonly kind: 'blueprint' }>

/** 一次生成按顺序跑完的步骤；失败即停在当前步。 */
interface RunPlan {
  readonly steps: readonly RunStep[]
  readonly index: number
  readonly isDual: boolean
  /** 蓝图已经跑过，整套计划从第 2 步开始；用于整轮进度与步数展示。 */
  readonly blueprintCounted?: boolean
}

/** 蓝图完成后逐端/逐片建步骤所需的本轮输入。 */
interface PendingRun {
  readonly portals: readonly PrototypePortal[]
  readonly references: Partial<Record<PrototypePortal, string>>
  readonly extraInstruction: string
  readonly dualProduct: boolean
  /** 选中的行业或自建模板；缺省表示自由匹配。 */
  readonly template: PrototypeTemplate | undefined
}

/** 手工装配时显式指定的轮次与计划：失败条与历史页进入时不再依赖活动会话。 */
interface ReassembleTarget {
  readonly plan: RunPlan
  readonly runId: string | null
}

/** 续跑核对结果：从哪一步继续，或产物齐全时是否装配成功。 */
interface ResumePlanOutcome {
  /** 第一个未落盘步骤的下标；全部落盘时为 null。 */
  readonly firstMissing: number | null
  /** 有未落盘步骤时，续跑会话是否成功发起。 */
  readonly started: boolean
  /** 全部落盘时，本地装配是否拿到可预览的暂存。 */
  readonly assembled: boolean
}

/** 一次生成失败后的诊断：卡点、原因、进度、缺失项与还能走的恢复动作。 */
interface PrototypeRunFailure {
  /** 卡在哪一步；没有步骤计划时为页面标题。 */
  readonly stepLabel: string
  /** 具体原因，已折成人话；内核诊断附在后面。 */
  readonly reason: string
  readonly completedCount: number
  readonly totalCount: number
  /** 一键装配后仍缺的项；失败本身没有装配结果时为空。 */
  readonly warnings: readonly PrototypeAssemblyWarning[]
  /** 蓝图之后的失败保留计划；可从失败步继续。 */
  readonly resumablePlan: RunPlan | null
  readonly failedStepIndex: number | null
  /** 失败步对应的生成会话；用于「查看该步对话」。 */
  readonly sessionId: string | null
  /** 失败时收口的台账轮次；失败条上的续跑与装配仍要回写这条记录。 */
  readonly runId: string | null
  /** 本轮已有外壳或分片步骤，可尝试本地重新装配。 */
  readonly canReassemble: boolean
}

function formatLocalTimestamp(iso: string): string {
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) return formatTimestamp(iso)
  const d = new Date(ms)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/**
 * 取宿主文件回执里的正文。
 * @param value - `workspaceFiles.read` 的 value 字段。
 * @returns 正文；字段缺失时返回 null。
 */
function fileTextOf(value: unknown): string | null {
  if (typeof value !== 'object' || value === null) return null
  const text = (value as { readonly text?: unknown }).text
  return typeof text === 'string' ? text : null
}

/**
 * 外壳/分片步骤落盘产物在 `.spec` 下的相对路径；用于确认这一步真的写了东西。
 * @param step - 当前生成步骤。
 * @returns 相对路径；整端与蓝图步骤返回 null。
 */
function stepArtifactPath(step: RunStep): string | null {
  if (step.kind === 'shell') return `.spec/prototypes/__project__/portals/${step.portal}/shell.html`
  if (step.kind === 'chunk') return `.spec/prototypes/__project__/portals/${step.portal}/chunks/${step.chunkId ?? ''}.js`
  return null
}

const ARTIFACT_CLOCK_TOLERANCE_MS = 2_000

/**
 * 从宿主文件版本里读出修改时刻。
 * `dsh-fs-local` 的版本标记形如 `dev:ino:size:mtimeNs:ctimeNs`；拿不到时刻的后端返回 undefined。
 * @param version - `workspaceFiles.stat` 返回的不透明版本标记。
 * @returns 修改时刻（毫秒）；无法解析时为 undefined。
 */
function modifiedAtOf(version: string): number | undefined {
  const parts = version.split(':')
  if (parts.length !== 5) return undefined
  const nanoseconds = Number(parts[3])
  return Number.isFinite(nanoseconds) ? nanoseconds / 1_000_000 : undefined
}

/**
 * 判断磁盘产物是否属于本轮：文件存在，且修改时刻不早于本轮开始（含 2 秒时钟误差）。
 * 上一轮遗留的同名外壳或分片时间更早，一律算本轮尚未产出，不能标绿跳过。
 * @param call - 宿主一元调用。
 * @param scopeSessionId - 提供 `.spec` 相对基准的工作区文件作用域会话。
 * @param path - `.spec` 下的相对路径。
 * @param startedAt - 本轮开始时刻（毫秒）。
 * @returns 产物由本轮写出时为 true。
 */
export async function artifactSettledThisRun(
  call: UnaryCall,
  scopeSessionId: string,
  path: string,
  startedAt: number,
): Promise<boolean> {
  try {
    const answer = await call('workspaceFiles', 'stat', { workspaceFileScopeId: scopeSessionId, path })
    if (!answer.ok) return false
    const value = answer.value
    if (typeof value !== 'object' || value === null) return false
    const version = (value as { readonly version?: unknown }).version
    if (typeof version !== 'string') return false
    const modifiedAt = modifiedAtOf(version)
    // 后端给不出修改时刻时退回「存在即本轮」，避免把正常产生的产物判成缺失。
    if (modifiedAt === undefined) return true
    return modifiedAt + ARTIFACT_CLOCK_TOLERANCE_MS >= startedAt
  } catch {
    // 读元数据失败按「本轮尚未产出」处理：宁可重跑这一步，也不把旧文件记成本轮完成。
    return false
  }
}

/**
 * 定位计划里第一个磁盘产物缺失的步骤；蓝图没有独立产物，直接跳过。
 * @param steps - 本轮计划的步骤。
 * @param hasArtifact - 判断某个产物路径是否已落盘。
 * @returns 第一个缺失步骤的下标；全部存在或没有可探测步骤时为 null。
 */
export async function firstStepWithoutArtifact(
  steps: readonly RunStep[],
  hasArtifact: (path: string) => Promise<boolean>,
): Promise<number | null> {
  for (const [index, step] of steps.entries()) {
    if (step.kind === 'blueprint') continue
    const path = stepArtifactPath(step)
    if (path === null) return index
    if (!(await hasArtifact(path))) return index
  }
  return null
}

/**
 * 本轮计划预计落盘的文件；失败收口时也把已经写下的分片记进台账。
 * @param plan - 当前计划；null 时只记蓝图路径。
 * @returns 去重后的仓库相对路径。
 */
function planArtifacts(plan: RunPlan | null): readonly TaskRunArtifact[] {
  const paths = [
    BLUEPRINT_RELATIVE_PATH,
    STAGED_PROTOTYPE_PATH,
    ...(plan?.steps ?? []).flatMap((step) => {
      const path = stepArtifactPath(step)
      return path === null ? [] : [path]
    }),
  ]
  return [...new Set(paths)].map(path => ({ path }))
}

/**
 * 本轮各端已实现的模块数；外壳与蓝图不计，整端按功能清单计。
 * @param plan - 当前计划。
 * @returns 用户端与管理端的模块数。
 */
function planModuleCounts(plan: RunPlan | null): { readonly user: number; readonly admin: number } {
  const counts = { user: 0, admin: 0 }
  for (const step of plan?.steps ?? []) {
    if (step.kind === 'blueprint' || step.kind === 'shell') continue
    counts[step.portal] += step.moduleNames?.length ?? 0
  }
  return counts
}

/**
 * 编排里一步的稳定标识：同一轮重跑同一步时按它就地合并。
 * @param step - 生成步骤。
 * @returns 步骤标识。
 */
function runStepId(step: RunStep): string {
  if (step.kind === 'blueprint') return 'blueprint'
  if (step.kind === 'shell') return `shell-${step.portal}`
  if (step.kind === 'chunk') return `chunk-${step.portal}-${step.chunkId ?? String(step.index)}`
  return `portal-${step.portal}`
}

/**
 * 台账步骤 id 里携带的端键。
 * @param stepId - 台账步骤标识，例如 `shell-user`、`chunk-admin-c2`、`portal-user`。
 * @returns 端键；蓝图步骤或无法识别的 id 返回 null。
 */
function portalOfRunStepId(stepId: string): PrototypePortal | null {
  if (stepId.startsWith('shell-') || stepId.startsWith('portal-')) {
    const value = stepId.slice(stepId.indexOf('-') + 1)
    return value === 'user' || value === 'admin' ? value : null
  }
  if (!stepId.startsWith('chunk-')) return null
  const rest = stepId.slice('chunk-'.length)
  const separator = rest.indexOf('-')
  const value = separator <= 0 ? rest : rest.slice(0, separator)
  return value === 'user' || value === 'admin' ? value : null
}

/**
 * 从台账步骤推断这一轮要生成哪些端；台账只有蓝图步骤时退回蓝图里有功能的端。
 * @param run - 台账里的一轮执行。
 * @param blueprint - 本轮读回的功能蓝图；不可用时为 null。
 * @returns 至少一个端的列表，按用户端、管理端排序。
 */
function ledgerPortalsOf(run: TaskRunRecord, blueprint: PrototypeBlueprint | null): readonly PrototypePortal[] {
  const seen = new Set<PrototypePortal>()
  for (const step of run.steps) {
    const portal = portalOfRunStepId(step.stepId)
    if (portal !== null) seen.add(portal)
  }
  if (seen.size === 0 && blueprint !== null) {
    if (blueprint.user.length > 0) seen.add('user')
    if (blueprint.admin.length > 0) seen.add('admin')
  }
  if (seen.size === 0) seen.add('user')
  return (['user', 'admin'] as const).filter(portal => seen.has(portal))
}

/**
 * 本轮编排标题：双端、单端一或多端补充各自一句话。
 * @param portals - 本轮要生成的端。
 * @param supplement - 正在补充的一端；整体重新生成时为 null。
 * @param t - 取词函数。
 * @returns 侧栏父节点标题。
 */
function prototypeRunTitle(
  portals: readonly PrototypePortal[],
  supplement: PrototypePortal | null,
  t: Translate,
): string {
  if (portals.length > 1) return t('prototype.runTitleDual')
  const portal = portals[0] ?? 'user'
  if (supplement !== null) {
    return t(portal === 'admin' ? 'prototype.runTitleSupplementAdmin' : 'prototype.runTitleSupplementUser')
  }
  return t(portal === 'admin' ? 'prototype.runTitleAdmin' : 'prototype.runTitleUser')
}

/**
 * 把一个子任务步骤登记成编排记录里的等待项。
 * @param step - 外壳、分片或整端步骤。
 * @param t - 取词函数。
 * @returns 待登记的步骤字段。
 */
function portalRunStepInput(step: PortalRunStep, t: Translate): TaskRunStepInput {
  const portalLabel = step.portal === 'admin'
    ? t('prototype.opCardPortalAdminShort')
    : t('prototype.opCardPortalUserShort')
  const stageLabel = t('prototype.runStagePortal', { portal: portalLabel, count: step.portalTotal })
  const label = step.kind === 'shell'
    ? t('prototype.runLabelShell', { portal: portalLabel })
    : step.kind === 'chunk'
      ? (step.moduleNames?.[0] === undefined
        ? t('prototype.runLabelChunkPlain', { portal: portalLabel, index: step.index, total: step.total })
        : t('prototype.runLabelChunk', {
          portal: portalLabel,
          index: step.index,
          total: step.total,
          module: step.moduleNames[0],
        }))
      : t('prototype.runLabelPortal', { portal: portalLabel })
  const modules = step.moduleNames ?? []
  return {
    stepId: runStepId(step),
    role: 'subtask',
    stageLabel,
    label,
    description: modules.length === 0
      ? undefined
      : t('prototype.runDescModules', { modules: modules.join(t('prototype.runModuleSeparator')) }),
    status: 'pending',
  }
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

/**
 * 画出项目级统一活原型页。
 * @param props - 作用域会话、需求上下文与宿主调用。
 * @returns 原型页。
 */
export function PrototypePage(props: PrototypePageProps): JSX.Element {
  const t = props.t
  const scopeSessionId = props.scopeSessionId
  // 编排记录按项目隔离；没有项目时走进程内账本，不串到别的仓库。
  const runScope = props.projectPath ?? null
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
  const [warningNotice, setWarningNotice] = useState<string | undefined>(undefined)
  // 失败后停在当前步：保留计划、卡点、进度与恢复动作，供失败条一键续跑或重新装配。
  const [runFailure, setRunFailure] = useState<PrototypeRunFailure | null>(null)
  // 一键装配成功但仍有缺失项时，在预览顶部逐条说明；不阻断预览。
  const [assemblyWarnings, setAssemblyWarnings] = useState<readonly PrototypeAssemblyWarning[]>([])
  const [reassembling, setReassembling] = useState(false)
  // 边生成边预览：自动刷新开关与暂存的最新画面。
  const [autoRefreshPreview, setAutoRefreshPreview] = useState(true)
  const [pendingLiveView, setPendingLiveView] = useState<PrototypeStagedView | null>(null)
  const autoRefreshPreviewRef = useRef(true)
  const livePreviewShownRef = useRef(false)
  const applyLiveViewRef = useRef<((next: PrototypeStagedView) => void) | null>(null)
  useEffect(() => { autoRefreshPreviewRef.current = autoRefreshPreview }, [autoRefreshPreview])
  const [regenOpen, setRegenOpen] = useState(false)
  const [regenMode, setRegenMode] = useState<RegenMode>('all')
  const [targetRequirementId, setTargetRequirementId] = useState('')
  const [mergedNote, setMergedNote] = useState('')
  const [submittingRegen, setSubmittingRegen] = useState(false)
  const [generatingSessionId, setGeneratingSessionId] = useState<string | null>(null)
  const [opCard, setOpCard] = useState<PrototypeRegenCard | null>(null)
  const sawGeneratingRunningRef = useRef(false)
  const baselineStagedAtRef = useRef<string | null>(null)
  // 一次生成要顺序跑完的步骤（蓝图 → 各端/各片）；换新生成任务时整体替换。
  const runPlanRef = useRef<RunPlan | null>(null)
  // 本轮编排记录；侧栏聚合树与总览据此显示进度。
  const activeRunIdRef = useRef<string | null>(null)
  /** 浮卡仍展示的那一轮执行；完成后 activeRunIdRef 清空，但「全部历史」仍要选中它。 */
  const cardRunIdRef = useRef<string | null>(null)
  // 本轮最近一次子会话；失败条据此提供「查看该步对话」。
  const activeRunSessionRef = useRef<string | null>(null)
  // 整轮开始的时刻：浮卡计时跨子会话连续，不随步骤切换归零。
  const planStartedAtRef = useRef<number | null>(null)
  // 本轮已发起、但还不是最后一步的子会话；全局完成提示对这些会话静默。
  const quietSessionsRef = useRef<string[]>([])
  // 蓝图完成后建步骤所需的本轮输入；蓝图读取失败时用它退回整端生成。
  const pendingRunRef = useRef<PendingRun | null>(null)
  // 步骤构建器取最新闭包：生成方式、补充端与业务偏向变化后仍按最终选择建步骤。
  const buildRunPlanRef = useRef<((pending: PendingRun, blueprint: PrototypeBlueprint | null) => RunPlan) | null>(null)
  const finishingRef = useRef(false)

  // 画布交互：业务端、预览设备、设备尺寸与锁定端。
  const [activePortal, setActivePortal] = useState<PrototypePortal>('user')
  const [previewDevice, setPreviewDevice] = useState<PreviewDevice>(
    () => previewDeviceOf(readPortalDevices(props.projectPath).user, 'user'),
  )
  const [deviceSizeId, setDeviceSizeId] = useState(() => defaultPresetId('mobile'))
  const [deviceFlipped, setDeviceFlipped] = useState(false)
  const [customDrafts, setCustomDrafts] = useState<Readonly<Record<SizedPreviewDevice, CustomSizeDraft>>>(DEFAULT_CUSTOM_DRAFTS)
  const theme = useDocumentTheme()
  const frameRef = useRef<HTMLIFrameElement | null>(null)
  // 运行期自检：结果只来自同源 iframe 的 postMessage 回传，auditId 用于丢弃过期结果。
  const [runtimeAudit, setRuntimeAudit] = useState<RuntimeAuditResult | null>(null)
  const [auditFixing, setAuditFixing] = useState(false)
  const auditIdRef = useRef<string | null>(null)
  const auditTimerRef = useRef<number | null>(null)
  // 自动修复会话完成后要确认暂存确实更新过；与常规生成计划分开记，并记住它挂在哪一轮的哪一步。
  const auditFixRef = useRef<{
    readonly baseline: string | null
    readonly runId: string | null
    readonly stepId: string | null
  } | null>(null)

  // 重新生成弹窗：宽度全展开，业务偏向驱动素材库推荐，两端各自保存设备。
  const [portalScope, setPortalScope] = useState<PrototypePortalScope>('both')
  const [modalPortal, setModalPortal] = useState<PrototypePortal>('user')
  const [supplementPortal, setSupplementPortal] = useState<PrototypePortal | null>(null)
  // 「仅改当前端」锁在双端产品的一侧：仍按双端同步设计系统，只重生成该端。
  const [lockedPortal, setLockedPortal] = useState(false)
  const [userBias, setUserBias] = useState<BiasDraft>({ biasId: 'mall', custom: '' })
  const [adminBias, setAdminBias] = useState<BiasDraft>({ biasId: 'admin', custom: '' })
  const [userLibraryId, setUserLibraryId] = useState('')
  const [adminLibraryId, setAdminLibraryId] = useState('')
  const [userDevice, setUserDevice] = useState<PrototypeDevice>(
    () => readPortalDevices(props.projectPath).user ?? 'mobile',
  )
  const [adminDevice, setAdminDevice] = useState<PrototypeDevice>(
    () => readPortalDevices(props.projectPath).admin ?? 'desktop',
  )
  const [librariesExpanded, setLibrariesExpanded] = useState(false)
  const [previewTheme, setPreviewTheme] = useState<'light' | 'dark'>('light')
  const biasInitializedRef = useRef(false)
  // 设备缓存对齐到当前项目：切换项目时先读该项目缓存，再允许写回，避免串账。
  const [devicesProject, setDevicesProject] = useState(props.projectPath)
  useEffect(() => {
    const stored = readPortalDevices(props.projectPath)
    setUserDevice(stored.user ?? 'mobile')
    setAdminDevice(stored.admin ?? 'desktop')
    setDevicesProject(props.projectPath)
  }, [props.projectPath])
  useEffect(() => {
    if (devicesProject !== props.projectPath) return
    writePortalDevices(props.projectPath, { user: userDevice, admin: adminDevice })
  }, [adminDevice, devicesProject, props.projectPath, userDevice])
  // 点「用户端 / 管理端」或首次确定活动端时，预览框按该端设备自动切换；之后仍可手动切平板/横屏/自定义。
  useEffect(() => {
    if (devicesProject !== props.projectPath) return
    const stored = readPortalDevices(props.projectPath)
    const device = stored[activePortal] ?? (activePortal === 'user' ? userDevice : adminDevice)
    setPreviewDevice(previewDeviceOf(device, activePortal))
  }, [activePortal, adminDevice, devicesProject, props.projectPath, userDevice])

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
  const templateState = usePrototypeTemplateState()
  const [layoutSource, setLayoutSource] = useState<'auto' | 'template'>('auto')
  const [selectedTemplateId, setSelectedTemplateId] = useState('')
  const selectedTemplate = layoutSource === 'template'
    ? templateState.templates.find(template => template.id === selectedTemplateId)
    : undefined
  const [saveTemplateOpen, setSaveTemplateOpen] = useState(false)
  const [saveTemplateBusy, setSaveTemplateBusy] = useState(false)
  const [saveTemplateError, setSaveTemplateError] = useState<string | null>(null)
  const [saveTemplatePortal, setSaveTemplatePortal] = useState<TemplatePortalKind>('dual')
  const [saveTemplatePages, setSaveTemplatePages] = useState<readonly TemplatePageMapping[]>([])
  const [saveTemplateFallback, setSaveTemplateFallback] = useState(false)
  const [saveTemplateForm, setSaveTemplateForm] = useState<SaveTemplateForm>(EMPTY_SAVE_TEMPLATE_FORM)
  const [savedTemplateNotice, setSavedTemplateNotice] = useState<PrototypeTemplate | null>(null)
  const consumedTemplateRef = useRef<string | null>(null)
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
  const saveTemplateOverlay = useOverlayState({
    isOpen: saveTemplateOpen,
    onOpenChange: (open) => {
      if (saveTemplateBusy) return
      setSaveTemplateOpen(open)
      if (!open) setSaveTemplateError(null)
    },
  })

  /** 把模板的端范围与设计系统带入生成弹窗；用户随后仍可手动调整。 */
  const applyTemplateLayout = useCallback((template: PrototypeTemplate): void => {
    setLayoutSource('template')
    setSelectedTemplateId(template.id)
    const scope: PrototypePortalScope = template.portal === 'dual'
      ? 'both'
      : template.portal === 'mobile' ? 'user' : 'admin'
    setPortalScope(scope)
    if (template.portal !== 'desktop') {
      setUserLibraryId(template.libraryId)
      if (template.portal === 'mobile') setUserDevice('mobile')
    }
    if (template.portal !== 'mobile') {
      setAdminLibraryId(template.libraryId)
      setAdminDevice('desktop')
    }
    setModalPortal(template.portal === 'desktop' ? 'admin' : 'user')
  }, [])

  // 模板库「使用此模板」：消费一次性 id，带入端范围与设计系统并打开生成弹窗。
  useEffect(() => {
    const id = props.pendingTemplateId
    if (id === null || id === undefined || consumedTemplateRef.current === id) return
    const template = templateState.templates.find(item => item.id === id)
    if (template === undefined) {
      props.onConsumePendingTemplate?.()
      return
    }
    consumedTemplateRef.current = id
    applyTemplateLayout(template)
    setRegenOpen(true)
    props.onConsumePendingTemplate?.()
  }, [applyTemplateLayout, props.onConsumePendingTemplate, props.pendingTemplateId, templateState.templates])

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

  // 边生成边预览：把最新暂存直接切到画布；首片出现时立即亮画面。
  const applyLiveView = useCallback((next: PrototypeStagedView): void => {
    setView(next)
    setSelection({ kind: 'staged' })
    if (next.staged !== null) baselineStagedAtRef.current = next.staged.createdAt
    livePreviewShownRef.current = true
    setPendingLiveView(null)
  }, [])
  applyLiveViewRef.current = applyLiveView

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
  const hasPendingPortals = view?.hasPendingPortals === true
  const studioRequirementId = props.initialRequirementId ?? props.requirementIds[0]
  const activeSelection = selection ?? defaultSelectionOf(view, snapshots)

  const openStudio = async (): Promise<void> => {
    const html = staged?.html ?? committedHtml
    if (html === null || studioRequirementId === undefined) return
    setWarningNotice(undefined)
    try {
      await openStudioWindow({
        requirementId: studioRequirementId,
        ...(scopeSessionId === null ? {} : { sessionId: scopeSessionId }),
        html,
        beforeHtml: committedHtml ?? html,
      })
    } catch (cause: unknown) {
      setWarningNotice(t('prototypePage.openFailed', { detail: causeText(cause) }))
    }
  }

  const selectVersion = async (next: VersionSelection): Promise<void> => {
    setSelection(next)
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
    setWarningNotice(undefined)
    try {
      await commitStagedPrototype({ sessionId: scopeSessionId }, invoke)
      setSelection({ kind: 'committed' })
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
    setWarningNotice(undefined)
    try {
      await discardStagedPrototype(scopeSessionId, undefined, invoke)
      setSelection({ kind: 'committed' })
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
    setWarningNotice(undefined)
    try {
      const restored = await restorePrototypeSnapshot(scopeSessionId, undefined, snapshotId, invoke)
      setView(current => current === null ? current : { ...current, committedHtml: restored.html })
      setSelection({ kind: 'committed' })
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
  const selectedTargetRequirement = useMemo(
    () => activeRequirements.find(row => row.id === targetRequirementId) ?? activeRequirements.at(0),
    [activeRequirements, targetRequirementId],
  )
  const canStartGenerate = props.onStartSession !== undefined && activeRequirements.length > 0
  const isGenerating = generatingSessionId !== null

  /** 把当前轮次的一步收口为完成或失败；进入终态时自动补齐耗时并记录会话用量。 */
  const settleRunStep = useCallback((
    stepId: string,
    status: 'done' | 'failed',
    sessionId?: string,
    explicitRunId?: string | null,
  ): void => {
    const runId = explicitRunId ?? activeRunIdRef.current
    if (runId === null) return
    // 逐步收口时多数调用只拿得到当前会话；统一从活动会话补读用量，避免只有最后一步有成本。
    const resolvedSession = sessionId ?? activeRunSessionRef.current ?? undefined
    const signal = resolvedSession === undefined ? undefined : props.runSignals?.(resolvedSession)
    updateRunStep(runScope, runId, stepId, {
      status,
      ...(signal?.usage === undefined ? {} : { usage: signal.usage }),
      ...(status === 'failed' && props.runSignals !== undefined
        ? { errorSummary: t('prototypePage.regenNoResult') }
        : {}),
    })
  }, [props.runSignals, runScope, t])

  /** 运行期自检修复挂到当前轮次；本轮已结束时挂到最近一轮。 */
  const resolveRunId = useCallback((): string | null => (
    activeRunIdRef.current ?? listTaskRuns(runScope)[0]?.runId ?? null
  ), [runScope])

  /**
   * 本轮收口时间：显式写结束时刻与总耗时，旧记录因此不必按当前时间反推。
   * @returns 台账终态需要的时间字段。
   */
  const finishTiming = useCallback((): { readonly endedAt: number; readonly durationMs?: number } => {
    const endedAt = Date.now()
    const startedAt = planStartedAtRef.current
    return { endedAt, ...(startedAt === null ? {} : { durationMs: Math.max(0, endedAt - startedAt) }) }
  }, [])

  /** 一端的配置摘要：素材库 · 设备 · 业务偏向 · 主题，写入执行参数。 */
  const portalConfigSummary = useCallback((portal: PrototypePortal): string => {
    const rule = biasRuleFor(portal, biasSelection(portal === 'user' ? userBias : adminBias))
    const bias = rule.labelKey === null ? rule.customText : t(rule.labelKey)
    return [
      libraryName(portal === 'user' ? userLibraryId : adminLibraryId),
      deviceLabel(portal === 'user' ? userDevice : adminDevice, t),
      bias,
      t('prototype.paramTheme'),
    ].join(' · ')
  }, [adminBias, adminDevice, adminLibraryId, libraryName, t, userBias, userDevice, userLibraryId])

  /**
   * 本轮生成参数：范围、模式、各端配置与补充说明，写进执行台账的「执行参数」。
   * @param portals - 本轮实际生成的端。
   * @param note - 弹窗里的补充说明与参考网址原文。
   * @returns 非空参数的键值列表。
   */
  const runParams = useCallback((portals: readonly PrototypePortal[], note: string): readonly TaskRunParam[] => {
    const scope = supplementPortal !== null
      ? t(supplementPortal === 'admin' ? 'prototype.paramScopeSupplementAdmin' : 'prototype.paramScopeSupplementUser')
      : portalScope === 'both'
        ? t('prototypePage.regenScopeBoth')
        : portalScope === 'admin'
          ? t('prototypePage.regenScopeAdmin')
          : t('prototypePage.regenScopeUser')
    const params: TaskRunParam[] = [
      { label: t('taskHistory.param.scope'), value: scope },
      {
        label: t('taskHistory.param.mode'),
        value: t(regenMode === 'all' ? 'prototype.paramModeFull' : 'prototype.paramModeIncremental'),
      },
    ]
    if (portals.includes('user')) {
      params.push({ label: t('taskHistory.param.userPortal'), value: portalConfigSummary('user') })
    }
    if (portals.includes('admin')) {
      params.push({ label: t('taskHistory.param.adminPortal'), value: portalConfigSummary('admin') })
    }
    const trimmed = note.trim()
    if (trimmed !== '') params.push({ label: t('taskHistory.param.note'), value: trimmed })
    return params
  }, [portalConfigSummary, portalScope, regenMode, supplementPortal, t])

  /**
   * 收尾成功的人话摘要：双端分别报模块数，单端只报本端。
   * @param plan - 已完成的计划。
   * @returns 台账摘要文本。
   */
  const runDoneSummary = useCallback((plan: RunPlan | null): string => {
    const counts = planModuleCounts(plan)
    const steps = plan === null ? 0 : plan.steps.length + (plan.blueprintCounted === true ? 1 : 0)
    if (counts.user > 0 && counts.admin > 0) {
      return t('prototype.runSummaryDoneDual', {
        steps,
        userModules: counts.user,
        adminModules: counts.admin,
      })
    }
    const portal = plan?.steps.find(step => step.kind !== 'blueprint')?.portal ?? 'user'
    const modules = counts[portal]
    const label = t(portal === 'admin' ? 'prototype.opCardPortalAdminShort' : 'prototype.opCardPortalUserShort')
    return modules > 0
      ? t('prototype.runSummaryDoneSingle', { portal: label, steps, modules })
      : t('prototype.runSummaryDoneSinglePlain', { portal: label, steps })
  }, [t])

  /**
   * 发起计划里当前步骤的生成会话，并按阶段切换浮卡。
   * 第一步启动失败标失败；后续步骤启动失败保留已完成的卡片，只给温和提示。
   * @param plan - 已准备好的步骤、提示词与当前序号。
   * @returns 会话是否成功发起。
   */
  const startStep = useCallback(async (plan: RunPlan): Promise<boolean> => {
    const step = plan.steps[plan.index]
    if (step === undefined || props.onStartSession === undefined) {
      runPlanRef.current = null
      return false
    }
    runPlanRef.current = plan
    sawGeneratingRunningRef.current = false
    const isBlueprint = step.kind === 'blueprint'
    const portalLabel = t(isBlueprint
      ? 'prototype.opCardPortalUser'
      : step.portal === 'admin' ? 'prototype.opCardPortalAdminShort' : 'prototype.opCardPortalUserShort')
    // 会话列表里的短标题：一眼看出这是整轮里的哪一步，不再截断提示词首句。
    const sessionTitle = isBlueprint
      ? t('prototype.opTitleBlueprint')
      : step.kind === 'shell'
        ? t('prototype.opTitleShell', { portal: portalLabel })
        : step.kind === 'chunk'
          ? (step.moduleNames?.[0] === undefined
            ? t('prototype.opTitleChunkPlain', { portal: portalLabel, index: step.index, total: step.total })
            : t('prototype.opTitleChunk', {
              portal: portalLabel,
              index: step.index,
              total: step.total,
              module: step.moduleNames[0],
            }))
          : t('prototype.opTitlePortal', { portal: portalLabel })
    const result = await props.onStartSession(step.prompt, PROTOTYPE_PRESET_ID, undefined, sessionTitle)
    if (!result.ok || result.sessionId === undefined) {
      const runId = activeRunIdRef.current
      if (runId !== null) {
        updateRunStep(runScope, runId, runStepId(step), {
          status: 'failed',
          errorSummary: result.message,
        })
        finishTaskRun(runScope, runId, {
          ...finishTiming(),
          diagnostic: result.message,
          summary: t('taskHistory.summary.failed'),
          artifacts: planArtifacts(plan),
        })
      }
      activeRunIdRef.current = null
      activeRunSessionRef.current = null
      runPlanRef.current = null
      quietSessionsRef.current = []
      props.onIntermediateSessionsChange?.([])
      if (plan.index === 0) {
        setOpCard(current => current === null ? current : { ...current, status: 'failed' })
      }
      setWarningNotice(t('prototypePage.regenStartFailed', { detail: result.message }))
      return false
    }
    activeRunSessionRef.current = result.sessionId
    const runId = activeRunIdRef.current
    if (runId !== null) {
      // 页面拿不到输入区的模型选择，只能从刚建好的会话读取；拿到即补写，历史页不再显示空模型。
      const signal = props.runSignals?.(result.sessionId)
      if (signal?.model !== undefined) setTaskRunModel(runScope, runId, signal.model)
      updateRunStep(runScope, runId, runStepId(step), {
        sessionId: result.sessionId,
        status: 'running',
        startedAt: Date.now(),
      })
    }
    setGeneratingSessionId(result.sessionId)
    // 蓝图汇总前的步骤总数未知：此时只用开头一小段进度，拿到清单后再摊进整套计划。
    const blueprintOffset = plan.blueprintCounted === true ? 1 : 0
    const stageLabel = isBlueprint
      ? t('prototype.opStepBlueprint')
      : step.kind === 'shell'
        ? t('prototype.opCardStageShell', { portal: portalLabel })
        : step.kind === 'chunk'
          ? t('prototype.opCardStageChunk', { portal: portalLabel, index: step.index, total: step.total })
          : t('prototype.opCardStagePortal', { portal: portalLabel })
    const planProgress: PrototypeRegenPlanProgress = {
      stepIndex: isBlueprint ? 0 : plan.index + blueprintOffset,
      totalSteps: isBlueprint ? 0 : plan.steps.length + blueprintOffset,
      stageLabel,
      ...(step.kind === 'blueprint' || step.moduleNames === undefined ? {} : { moduleNames: step.moduleNames }),
    }
    if (!isBlueprint && plan.index + 1 >= plan.steps.length) {
      // 最后一步不再是中间会话：它结束时应当弹出一次全局完成提示。
      quietSessionsRef.current = quietSessionsRef.current.filter(id => id !== result.sessionId)
    } else {
      quietSessionsRef.current = [...quietSessionsRef.current, result.sessionId]
    }
    props.onIntermediateSessionsChange?.([...quietSessionsRef.current])
    setOpCard({
      sessionId: result.sessionId,
      status: 'running',
      minimized: false,
      isDual: plan.isDual,
      planProgress,
      ...(step.kind === 'blueprint'
        ? { phase: 'blueprint' as const }
        : { portalStep: { portal: step.portal, index: step.index, total: step.total } }),
    })
    return true
  }, [finishTiming, props.onIntermediateSessionsChange, props.onStartSession, props.runSignals, runScope, t])

  /**
   * 读宿主文件通道里的一段文本。
   * @param path - `.spec` 下的相对路径。
   * @param limit - 最多读取的行数。
   * @returns 正文；读不到时返回 null。
   */
  const readWorkspaceText = useCallback(async (path: string, limit: number): Promise<string | null> => {
    if (scopeSessionId === null) return null
    try {
      const answer = await invoke('workspaceFiles', 'read', {
        workspaceFileScopeId: scopeSessionId,
        path,
        range: { offset: 1, limit },
      })
      return answer.ok ? fileTextOf(answer.value) : null
    } catch {
      // 宿主文件通道偶发失败时按「这一步没有产物」处理：停在本步并用人话提示，不继续下一步。
      return null
    }
  }, [invoke, scopeSessionId])

  /** 读回本轮生成的功能蓝图；读不到或字段不合法时返回 null，页面降级为整端生成。 */
  const readBlueprintText = useCallback(async (): Promise<PrototypeBlueprint | null> => {
    const text = await readWorkspaceText(BLUEPRINT_RELATIVE_PATH, WORKSPACE_READ_LINES)
    return text === null ? null : parseBlueprintText(text)
  }, [readWorkspaceText])

  /** 计划结束（完成或失败）后解除静默，避免影响下一轮与其它页面的完成提示。 */
  const clearQuietSessions = useCallback((): void => {
    if (quietSessionsRef.current.length === 0) return
    quietSessionsRef.current = []
    props.onIntermediateSessionsChange?.([])
  }, [props.onIntermediateSessionsChange])

  /**
   * 把失败收口：停住整个计划，记录卡点、进度与还能走的恢复动作。
   * @param turnEnd - 生成会话的结束帧；缺省表示由页面主动收口。
   * @param kind - 失败类别：没有产出，或这一步缺产物。
   * @param extra - 调用方已算好的具体原因与装配缺失项。
   */
  const failRun = useCallback((
    turnEnd?: OpLiveFeed['turnEnd'],
    kind: 'no-result' | 'step-missing' = 'step-missing',
    extra?: { readonly detail?: string; readonly warnings?: readonly PrototypeAssemblyWarning[] },
  ): void => {
    const runId = activeRunIdRef.current
    const plan = runPlanRef.current
    const failedStep = plan?.steps[plan.index]
    const blueprintOffset = plan?.blueprintCounted === true ? 1 : 0
    const totalCount = plan === null ? 0 : plan.steps.length + blueprintOffset
    const completedCount = plan === null ? 0 : plan.index + blueprintOffset
    const stepLabel = failedStep === undefined
      ? t('prototypePage.title')
      : failedStep.kind === 'blueprint'
        ? t('prototype.opStepBlueprint')
        : portalRunStepInput(failedStep, t).label
    const reason = extra?.detail
      ?? (turnEnd?.kind === 'error'
        ? t('prototypePage.regenStartFailed', { detail: turnEnd.message })
        : turnEnd?.kind === 'max-tokens'
          ? t('prototypePage.regenTruncated')
          : t(kind === 'no-result' ? 'prototypePage.regenNoResult' : 'prototypePage.regenStepMissing'))
    if (runId !== null && failedStep !== undefined) {
      const baseDescription = failedStep.kind === 'blueprint'
        ? t('prototype.runDescBlueprint')
        : portalRunStepInput(failedStep, t).description
      const failureNote = t('prototype.runFailureReason', { reason })
      const sessionId = activeRunSessionRef.current
      const signal = sessionId === null ? undefined : props.runSignals?.(sessionId)
      updateRunStep(runScope, runId, runStepId(failedStep), {
        status: 'failed',
        errorSummary: reason,
        ...(signal?.usage === undefined ? {} : { usage: signal.usage }),
        description: baseDescription === undefined ? failureNote : `${baseDescription} · ${failureNote}`,
      })
      finishTaskRun(runScope, runId, {
        ...finishTiming(),
        diagnostic: reason,
        summary: t('taskHistory.summary.failed'),
        artifacts: planArtifacts(plan),
        ...(signal?.model === undefined ? {} : { model: signal.model }),
      })
    }
    // 蓝图之后的失败保留计划：磁盘上的外壳与前几片都在，可从这个失败步继续。
    const resumable = plan !== null && plan.blueprintCounted === true && failedStep !== undefined
    setRunFailure({
      stepLabel,
      reason,
      completedCount,
      totalCount,
      warnings: extra?.warnings ?? [],
      resumablePlan: resumable ? plan : null,
      failedStepIndex: resumable ? plan.index : null,
      sessionId: activeRunSessionRef.current,
      runId,
      canReassemble: plan !== null
        && plan.steps.some(step => step.kind === 'shell' || step.kind === 'chunk'),
    })
    activeRunIdRef.current = null
    activeRunSessionRef.current = null
    runPlanRef.current = null
    pendingRunRef.current = null
    clearQuietSessions()
    setOpCard(current => current === null ? current : { ...current, status: 'failed' })
    // 失败条自己展示原因；旧的温和提示让位，避免两段相似文案并存。
    setWarningNotice(undefined)
  }, [clearQuietSessions, finishTiming, props.runSignals, runScope, t])

  /**
   * 本地一键装配：把磁盘上已有的外壳与分片重新装成预览，不调用模型。
   *
   * 这是收尾兜底：全部步骤跑完但暂存没更新时先走它，成功即把本轮置完成；
   * 失败把内核诊断写进失败状态，界面仍可「查看该步对话」或从失败步继续。
   * @param turnEnd - 触发兜底的会话结束帧；缺省表示人点按钮。
   * @returns 是否拿到了可预览的暂存。
   */
  const reassembleNow = useCallback(async (
    turnEnd?: OpLiveFeed['turnEnd'],
    target?: ReassembleTarget,
  ): Promise<boolean> => {
    if (scopeSessionId === null || reassembling) return false
    setReassembling(true)
    setError(null)
    const plan = target?.plan ?? runPlanRef.current
    const step = plan?.steps[plan.index]
    try {
      const result = await reassemblePrototype({ sessionId: scopeSessionId, allowPartial: true }, invoke)
      if (!result.staged) {
        const detail = result.reason === undefined
          ? t('prototypePage.reassembleNothing')
          : `${t('prototypePage.reassembleNothing')}：${result.reason}`
        if (target === undefined && plan !== null && step !== undefined) {
          failRun(turnEnd, 'no-result', { detail, warnings: result.warnings })
        } else {
          setRunFailure(current => current === null ? null : {
            ...current,
            reason: detail,
            warnings: result.warnings,
            canReassemble: true,
          })
        }
        return false
      }
      await load(true)
      setSelection({ kind: 'staged' })
      setAssemblyWarnings(result.warnings)
      setRunFailure(null)
      setWarningNotice(undefined)
      if (target !== undefined) {
        // 磁盘上已有齐全部产物：已落盘的步骤逐条收口，整轮随之完成。
        for (const item of target.plan.steps) {
          settleRunStep(runStepId(item), 'done', undefined, target.runId)
        }
        if (target.runId !== null) {
          finishTaskRun(runScope, target.runId, {
            ...finishTiming(),
            summary: runDoneSummary(target.plan),
            artifacts: planArtifacts(target.plan),
          })
          reconcileRunStatus(runScope, target.runId)
        }
      } else if (plan !== null && step !== undefined) {
        const sessionId = activeRunSessionRef.current ?? undefined
        settleRunStep(runStepId(step), 'done', sessionId)
        const runId = activeRunIdRef.current
        if (runId !== null) {
          const signal = sessionId === undefined ? undefined : props.runSignals?.(sessionId)
          finishTaskRun(runScope, runId, {
            ...finishTiming(),
            summary: runDoneSummary(plan),
            artifacts: planArtifacts(plan),
            ...(signal?.model === undefined ? {} : { model: signal.model }),
          })
          reconcileRunStatus(runScope, runId)
        }
        activeRunIdRef.current = null
        activeRunSessionRef.current = null
        runPlanRef.current = null
        pendingRunRef.current = null
        clearQuietSessions()
        setOpCard(current => current === null ? current : { ...current, status: 'done' })
      }
      if (result.warnings.length === 0) {
        setWarningNotice(t('prototypePage.reassembleDone', {
          count: result.chunkCounts.user + result.chunkCounts.admin,
        }))
      }
      return true
    } catch (cause: unknown) {
      const detail = `${t('prototypePage.regenNoResult')} ${t('prototypePage.reassembleFailed', { detail: causeText(cause) })}`
      if (plan !== null && step !== undefined) {
        failRun(turnEnd, 'no-result', { detail })
      } else {
        setRunFailure(current => current === null ? null : { ...current, reason: detail })
      }
      return false
    } finally {
      setReassembling(false)
    }
  }, [
    clearQuietSessions, failRun, finishTiming, invoke, load, props.runSignals, reassembling, runDoneSummary,
    runScope, scopeSessionId, settleRunStep, t,
  ])

  /**
   * 核对计划里每一步的磁盘产物：已落盘的步骤标完成，从第一个缺失步续跑；
   * 全部落盘时改为本地装配收口。
   * @param plan - 要核对并继续执行的计划。
   * @param runId - 台账轮次；null 时只走页面内续跑。
   * @param startedAt - 本轮开始时刻，早于它落盘的同名产物不算本轮产出。
   * @returns 续跑起点与发起/装配结果。
   */
  const resumePlanFromDisk = useCallback(async (
    plan: RunPlan,
    runId: string | null,
    startedAt: number,
  ): Promise<ResumePlanOutcome> => {
    const firstMissing = await firstStepWithoutArtifact(
      plan.steps,
      async (path) => {
        if (scopeSessionId === null) return false
        return artifactSettledThisRun(invoke, scopeSessionId, path, startedAt)
      },
    )
    if (firstMissing === null) {
      const assembled = await reassembleNow(undefined, { plan, runId })
      return { firstMissing, started: false, assembled }
    }
    for (let index = 0; index < firstMissing; index += 1) {
      const settled = plan.steps[index]
      if (settled !== undefined) settleRunStep(runStepId(settled), 'done', undefined, runId)
    }
    const next = plan.steps[firstMissing]
    if (next !== undefined && runId !== null) {
      updateRunStep(runScope, runId, runStepId(next), { errorSummary: null })
    }
    // 失败收口会清空活动轮次；续跑要把轮次接回来，后续步骤与收尾才写得回台账。
    if (runId !== null) activeRunIdRef.current = runId
    runPlanRef.current = { ...plan, index: firstMissing }
    const started = await startStep({ ...plan, index: firstMissing })
    if (runId !== null) reconcileRunStatus(runScope, runId)
    return { firstMissing, started, assembled: false }
  }, [invoke, reassembleNow, runScope, scopeSessionId, settleRunStep, startStep])

  /**
   * 从失败步恢复本轮：先核对磁盘产物，已落盘的步骤直接收口，从第一个缺失步继续；
   * 全部产物齐全时只做本地装配，不再调用模型。
   * @param failure - 失败条记录的计划、轮次与恢复入口。
   */
  const resumeRunFromDisk = useCallback(async (failure: PrototypeRunFailure): Promise<void> => {
    const plan = failure.resumablePlan
    if (plan === null) {
      await reassembleNow()
      return
    }
    setRunFailure(null)
    const runStartedAt = (failure.runId === null
      ? undefined
      : listTaskRuns(runScope).find(item => item.runId === failure.runId)?.startedAt)
      ?? planStartedAtRef.current
      ?? Date.now()
    await resumePlanFromDisk(plan, failure.runId, runStartedAt)
  }, [reassembleNow, resumePlanFromDisk, runScope])

  /**
   * 按台账记录重建剩余计划并自动串行续跑。
   *
   * 内存里还留着同一条轮次的失败计划时直接复用；丢失时读蓝图重建完整步骤，
   * 已落盘的步骤标绿，从第一个缺失步继续，后续由生成本身的推进逻辑跑完。
   * @param run - 历史页选中的一轮执行。
   * @returns 续跑或装配的回执；无法续跑时带可展示原因。
   */
  const resumeRunFromLedger = useCallback(async (
    run: TaskRunRecord,
  ): Promise<{ readonly ok: boolean; readonly message: string }> => {
    if (scopeSessionId === null) return { ok: false, message: t('taskHistory.action.sessionUnavailable') }
    if (props.onStartSession === undefined) return { ok: false, message: t('prototypePage.resumeUnavailable') }
    if (isGenerating) return { ok: false, message: t('prototypePage.resumeBusy') }
    let plan: RunPlan
    if (runFailure !== null && runFailure.runId === run.runId && runFailure.resumablePlan !== null) {
      plan = runFailure.resumablePlan
    } else {
      const blueprint = await readBlueprintText()
      if (blueprint === null) return { ok: false, message: t('prototypePage.resumeBlueprintMissing') }
      const build = buildRunPlanRef.current
      if (build === null) return { ok: false, message: t('prototypePage.resumeBlueprintMissing') }
      const portals = ledgerPortalsOf(run, blueprint)
      plan = build({ portals, references: {}, extraInstruction: '', dualProduct: portals.length > 1, template: undefined }, blueprint)
      if (plan.steps.length === 0) return { ok: false, message: t('prototypePage.resumePlanEmpty') }
      // 台账缺少重建出来的步骤时补登记：后续收口要能按同一步骤 id 写回。
      const known = new Set(run.steps.map(step => step.stepId))
      const missing = plan.steps.flatMap((step): TaskRunStepInput[] => (
        step.kind === 'blueprint' || known.has(runStepId(step)) ? [] : [portalRunStepInput(step, t)]
      ))
      if (missing.length > 0) appendRunSteps(runScope, run.runId, missing)
    }
    setRunFailure(null)
    setAssemblyWarnings([])
    livePreviewShownRef.current = false
    setPendingLiveView(null)
    baselineStagedAtRef.current = staged?.createdAt ?? null
    planStartedAtRef.current = run.startedAt
    cardRunIdRef.current = run.runId
    activeRunSessionRef.current = null
    quietSessionsRef.current = []
    props.onIntermediateSessionsChange?.([])
    activeRunIdRef.current = run.runId
    runPlanRef.current = plan
    const outcome = await resumePlanFromDisk(plan, run.runId, run.startedAt)
    if (outcome.firstMissing === null) {
      return outcome.assembled
        ? { ok: true, message: t('prototypePage.resumeAssembled') }
        : { ok: false, message: t('prototypePage.resumeAssembleFailed') }
    }
    if (!outcome.started) return { ok: false, message: t('prototypePage.resumeStartFailed') }
    return {
      ok: true,
      message: t('prototypePage.resumeQueued', {
        index: outcome.firstMissing + 1,
        total: plan.steps.length,
      }),
    }
  }, [
    isGenerating, props.onIntermediateSessionsChange, props.onStartSession, readBlueprintText,
    resumePlanFromDisk, runFailure, runScope, scopeSessionId, staged?.createdAt, t,
  ])

  // 注册给 App：历史页续跑原型轮次时调用这条入口；调用方保持稳定，避免每次渲染抖动。
  const onResumeHandle = props.onResumeHandle
  useEffect(() => {
    if (onResumeHandle === undefined) return
    onResumeHandle(resumeRunFromLedger)
    return () => { onResumeHandle(null) }
  }, [onResumeHandle, resumeRunFromLedger])

  /** 失败浮卡挂一键恢复：写清具体诊断，并给出「从失败步继续 / 先预览已生成」。 */
  const withFailureActions = useCallback((view: OperationCardView): OperationCardView => {
    if (view.status !== 'failed' || runFailure === null) return view
    return {
      ...view,
      failureDetail: runFailure.reason,
      failureActions: [
        {
          id: 'resume-failed-step',
          label: t('taskHistory.action.resumeFailedStep'),
          tone: 'primary',
          onPress: () => { void resumeRunFromDisk(runFailure) },
        },
        {
          id: 'assemble-first',
          label: t('taskHistory.action.assembleFirst'),
          tone: 'secondary',
          onPress: () => { void reassembleNow() },
        },
      ],
    }
  }, [reassembleNow, resumeRunFromDisk, runFailure, t])

  const finishGenerating = useCallback(async (turnEnd?: OpLiveFeed['turnEnd']): Promise<void> => {
    if (finishingRef.current) return
    finishingRef.current = true
    try {
      sawGeneratingRunningRef.current = false
      setGeneratingSessionId(null)
      const fix = auditFixRef.current
      const plan = runPlanRef.current
      const step = plan?.steps[plan.index]
      if (plan === null || step === undefined) {
        // 自动修复没有常规步骤计划：以暂存是否更新判断成败，失败时保留诊断条。
        if (fix !== null) {
          auditFixRef.current = null
          setAuditFixing(false)
          const nextView = await load(true)
          const fixed = nextView?.staged !== null && nextView?.staged !== undefined
            && nextView.staged.createdAt !== fix.baseline
          if (fix.runId !== null && fix.stepId !== null) {
            updateRunStep(runScope, fix.runId, fix.stepId, { status: fixed ? 'done' : 'failed' })
            // 修复轮次独立计时：沿用生成计划的开始时刻会把耗时报成整轮生成时长。
            finishTaskRun(runScope, fix.runId, fixed
              ? { summary: t('taskHistory.summary.done') }
              : {
                summary: t('taskHistory.summary.failed'),
                diagnostic: turnEnd?.kind === 'error'
                  ? turnEnd.message
                  : turnEnd?.kind === 'max-tokens'
                    ? t('prototypePage.regenTruncated')
                    : t('prototypePage.regenNoResult'),
              })
          }
          setOpCard(current => current === null ? current : { ...current, status: fixed ? 'done' : 'failed' })
          if (!fixed) {
            if (turnEnd?.kind === 'error') setWarningNotice(t('prototypePage.regenStartFailed', { detail: turnEnd.message }))
            else if (turnEnd?.kind === 'max-tokens') setWarningNotice(t('prototypePage.regenTruncated'))
            else setWarningNotice(t('prototypePage.regenNoResult'))
          }
        }
        return
      }
      if (turnEnd?.kind === 'max-tokens') {
        failRun(turnEnd)
        return
      }

      if (step.kind === 'blueprint') {
        const pending = pendingRunRef.current
        const blueprint = await readBlueprintText()
        if (pending === null) {
          failRun(turnEnd)
          return
        }
        // 蓝图缺失或非法时优雅降级：只提示一句，回到整端生成。
        if (blueprint === null) setWarningNotice(t('prototypePage.blueprintFallback'))
        const baselineView = await load()
        baselineStagedAtRef.current = baselineView?.staged?.createdAt ?? null
        const plan = buildRunPlanRef.current
        if (plan === null) {
          failRun(turnEnd)
          return
        }
        const next = plan(pending, blueprint)
        if (next.steps.length === 0) {
          failRun(turnEnd)
          return
        }
        const runId = activeRunIdRef.current
        if (runId !== null) {
          settleRunStep(runStepId(step), 'done', activeRunSessionRef.current ?? undefined)
          appendRunSteps(runScope, runId, next.steps.flatMap(item => (
            item.kind === 'blueprint' ? [] : [portalRunStepInput(item, t)]
          )))
        }
        await startStep(next)
        return
      }

      if (step.kind === 'portal') {
        const nextView = await load(true)
        const hasNewStaged = nextView?.staged !== null && nextView?.staged !== undefined
          && nextView.staged.createdAt !== baselineStagedAtRef.current
        if (!hasNewStaged) {
          // 全部步骤已跑完却还没暂存：先本地装配已有外壳/分片，而不是直接判死。
          if (plan.index + 1 >= plan.steps.length) {
            await reassembleNow(turnEnd)
            return
          }
          failRun(turnEnd, 'no-result')
          return
        }
        // 这一端已落盘：以它的 createdAt 作为下一段的基线，避免下一端被当成没有产出。
        baselineStagedAtRef.current = nextView.staged.createdAt
      } else {
        // 外壳与分片各自落一个文件；文件读不到就是这一步没产出，停在当前步。
        const artifact = stepArtifactPath(step)
        if (artifact === null || await readWorkspaceText(artifact, 1) === null) {
          failRun(turnEnd)
          return
        }
        // 边生成边预览：每片完成立刻拉一次暂存，首片直接亮画面，其余按自动刷新策略应用。
        if (scopeSessionId !== null) {
          const live = await getStagedPrototype(scopeSessionId, undefined, invoke)
          if (live.staged !== null) {
            const changed = live.staged.createdAt !== baselineStagedAtRef.current
            if (!livePreviewShownRef.current) {
              applyLiveViewRef.current?.(live)
            } else if (changed && autoRefreshPreviewRef.current) {
              applyLiveViewRef.current?.(live)
            } else if (changed) {
              setPendingLiveView(live)
            }
          }
        }
      }

      if (plan.index + 1 < plan.steps.length) {
        settleRunStep(runStepId(step), 'done')
        await startStep({ ...plan, index: plan.index + 1 })
        return
      }

      setOpCard(current => current === null ? current : { ...current, phase: 'finalizing' })
      if (step.kind !== 'portal') {
        const finalView = await load(true)
        const hasNewStaged = finalView?.staged !== null && finalView?.staged !== undefined
          && finalView.staged.createdAt !== baselineStagedAtRef.current
        if (!hasNewStaged) {
          // 收尾兜底：外壳与分片都在磁盘上，本地装配秒级出预览，不让整轮死在这里。
          await reassembleNow(turnEnd)
          return
        }
      }
      settleRunStep(runStepId(step), 'done', activeRunSessionRef.current ?? undefined)
      const completedRunId = activeRunIdRef.current
      if (completedRunId !== null) {
        const sessionId = activeRunSessionRef.current
        const signal = sessionId === null ? undefined : props.runSignals?.(sessionId)
        finishTaskRun(runScope, completedRunId, {
          ...finishTiming(),
          summary: runDoneSummary(plan),
          artifacts: planArtifacts(plan),
          ...(signal?.model === undefined ? {} : { model: signal.model }),
        })
        reconcileRunStatus(runScope, completedRunId)
      }
      activeRunIdRef.current = null
      activeRunSessionRef.current = null
      runPlanRef.current = null
      pendingRunRef.current = null
      setRunFailure(null)
      clearQuietSessions()
      setOpCard(current => current === null ? current : { ...current, status: 'done' })
    } finally {
      finishingRef.current = false
    }
  }, [
    clearQuietSessions, failRun, finishTiming, invoke, load, props.runSignals, readBlueprintText, readWorkspaceText,
    reassembleNow, runDoneSummary, runScope, scopeSessionId, settleRunStep, startStep, t,
  ])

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

  // 只接受当前预览 iframe 回传、且 auditId 与最近一次请求一致的自检结果。
  useEffect(() => {
    const onMessage = (event: MessageEvent): void => {
      const source = frameRef.current?.contentWindow
      if (source === null || source === undefined || event.source !== source) return
      const result = parseRuntimeAuditResult(event.data)
      if (result === undefined || result.auditId !== auditIdRef.current) return
      setRuntimeAudit(result)
    }
    window.addEventListener('message', onMessage)
    return () => { window.removeEventListener('message', onMessage) }
  }, [])

  // 暂存版加载完成后才自检；生成中的增量帧不打断，等全部完成后再做最终自检。
  const requestRuntimeAudit = useCallback((): void => {
    if (activeSelection?.kind !== 'staged') return
    if (isGenerating) return
    const target = frameRef.current?.contentWindow
    if (target === null || target === undefined) return
    const auditId = createRuntimeAuditId()
    auditIdRef.current = auditId
    if (auditTimerRef.current !== null) window.clearTimeout(auditTimerRef.current)
    auditTimerRef.current = window.setTimeout(() => {
      auditTimerRef.current = null
      frameRef.current?.contentWindow?.postMessage({ type: 'lcoder-run-audit', auditId }, '*')
    }, 150)
  }, [activeSelection?.kind, isGenerating])

  const handleFrameLoad = useCallback((): void => {
    syncFrame()
    requestRuntimeAudit()
  }, [requestRuntimeAudit, syncFrame])

  // 生成结束：对最终装配版补一次运行期自检。
  useEffect(() => {
    if (isGenerating) return
    requestRuntimeAudit()
  }, [isGenerating, requestRuntimeAudit])

  useEffect(() => () => {
    if (auditTimerRef.current !== null) window.clearTimeout(auditTimerRef.current)
  }, [])

  useEffect(() => {
    if (activeSelection?.kind === 'staged') return
    auditIdRef.current = null
    if (auditTimerRef.current !== null) {
      window.clearTimeout(auditTimerRef.current)
      auditTimerRef.current = null
    }
    setRuntimeAudit(null)
  }, [activeSelection?.kind])

  // 启动时画布可能先是 0 尺寸，iframe 在无布局阶段跑自检会漏掉正文与溢出；拿到真实尺寸后补一次。
  useEffect(() => {
    const node = stageRef.current
    if (node === null || typeof ResizeObserver === 'undefined') return
    let sized = node.clientWidth > 0 && node.clientHeight > 0
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect
      if (rect === undefined || rect.width <= 0 || rect.height <= 0) return
      if (sized) return
      sized = true
      requestRuntimeAudit()
    })
    observer.observe(node)
    return () => { observer.disconnect() }
  }, [requestRuntimeAudit])

  const availableLibraryId = useCallback((preferred: string): string => {
    if (libraryState.libraries.some(library => library.id === preferred)) return preferred
    return libraryState.libraries[0]?.id ?? preferred
  }, [libraryState.libraries])

  /** 需求文本只在首次打开弹窗时推断一次偏向，之后完全跟随用户选择。 */
  const applyBiasDefaults = useCallback((): void => {
    const requirements = activeRequirements.map(row => ({ title: row.title ?? row.id, text: row.text }))
    const stored = readPortalDevices(props.projectPath)
    for (const portal of ['user', 'admin'] as const) {
      const id = inferBias(portal, requirements)
      const rule = biasRuleFor(portal, { kind: 'preset', id })
      if (portal === 'user') {
        setUserBias({ biasId: id, custom: '' })
        setUserLibraryId(availableLibraryId(rule.recommendedLibraryId))
        setUserDevice(stored.user ?? recommendPortalDevice(portal, requirements))
      } else {
        setAdminBias({ biasId: id, custom: '' })
        setAdminLibraryId(availableLibraryId(rule.recommendedLibraryId))
        setAdminDevice(stored.admin ?? recommendPortalDevice(portal, requirements))
      }
    }
  }, [activeRequirements, availableLibraryId, props.projectPath])

  const openRegenModal = (lockCurrent: boolean, supplement?: PrototypePortal): void => {
    if (isGenerating || busy || activeRequirements.length === 0) return
    const defaultTarget = (studioRequirementId !== undefined && activeRequirements.some(row => row.id === studioRequirementId))
      ? studioRequirementId
      : activeRequirements[0]?.id ?? ''
    setRegenMode(supplement === undefined ? 'all' : 'incremental')
    // 每次手动打开生成弹窗都回到「自由匹配」；模板库带入的模板由 effect 单独设置。
    setLayoutSource('auto')
    setSelectedTemplateId('')
    setTargetRequirementId(defaultTarget)
    setMergedNote('')
    setWarningNotice(undefined)
    setLibrariesExpanded(false)
    setSupplementPortal(supplement ?? null)
    setLockedPortal(supplement === undefined && lockCurrent)
    if (!biasInitializedRef.current) {
      applyBiasDefaults()
      biasInitializedRef.current = true
    }
    if (supplement !== undefined) {
      setPortalScope('both')
      setModalPortal(supplement)
    } else if (lockCurrent) {
      setPortalScope(activePortal)
      setModalPortal(activePortal)
    } else {
      setPortalScope('both')
      setModalPortal('user')
    }
    setRegenOpen(true)
  }

  const configFor = useCallback((
    portal: PrototypePortal,
    references: Partial<Record<PrototypePortal, string>>,
  ): PrototypePortalPromptConfig => {
    const rule = biasRuleFor(portal, biasSelection(portal === 'user' ? userBias : adminBias))
    const reference = references[portal]
    return {
      portal: portal === 'admin' ? 'admin' : portalScope === 'user' ? 'single' : 'user',
      library: resolvePrototypeLibrary(portal === 'user' ? userLibraryId : adminLibraryId, libraryState),
      scene: rule.labelKey === null ? rule.customText : t(rule.labelKey),
      ...(rule.customText === '' ? {} : { businessStyle: rule.customText }),
      ...(reference === undefined ? {} : { referenceText: reference }),
      device: portal === 'user' ? userDevice : adminDevice,
      darkTheme: true,
    }
  }, [adminBias, adminDevice, adminLibraryId, libraryState, portalScope, t, userBias, userDevice, userLibraryId])

  /** 弹窗当前生效的单端或双端配置；`single` 表示只生成一端。 */
  const portalConfigs = useCallback((
    references: Partial<Record<PrototypePortal, string>>,
  ): readonly PrototypePortalPromptConfig[] => {
    const configs: PrototypePortalPromptConfig[] = []
    if (portalScope !== 'admin') configs.push(configFor('user', references))
    if (portalScope !== 'user') configs.push(configFor('admin', references))
    return configs
  }, [configFor, portalScope])

  /** 按当前弹窗选项拼出重新生成提示词；条件不满足时返回 null，不发起任何会话。 */
  const regenPrompt = (
    references: Partial<Record<PrototypePortal, string>>,
    extraInstruction: string,
    template: PrototypeTemplate | undefined,
    targetPortal?: PrototypePortal,
    featureChecklist?: readonly PrototypeBlueprintFeature[],
  ): string | null => {
    const portals = targetPortal === undefined
      ? portalConfigs(references)
      : [{ ...configFor(targetPortal, references), portal: targetPortal }]
    const target = targetPortal === undefined ? {} : { targetPortal }
    const supplement = supplementPortal === null ? {} : { supplement: { portal: supplementPortal } }
    const features = featureChecklist === undefined || featureChecklist.length === 0
      ? {}
      : { featureChecklist }
    const templateInput = template === undefined ? {} : { template }
    if (regenMode === 'all') {
      if (activeRequirements.length === 0) return null
      return buildProjectPrototypeRegeneratePrompt({
        mode: 'all',
        requirements: activeRequirements.map(row => ({
          id: row.id,
          title: row.title ?? row.id,
          state: requirementStateLabel(row.state, t),
          text: row.text,
        })),
        portals,
        extraInstruction,
        ...supplement,
        ...target,
        ...features,
        ...templateInput,
      })
    }
    if (selectedTargetRequirement === undefined) return null
    const requirement = {
      id: selectedTargetRequirement.id,
      title: selectedTargetRequirement.title ?? selectedTargetRequirement.id,
      state: requirementStateLabel(selectedTargetRequirement.state, t),
      text: selectedTargetRequirement.text,
    }
    if (regenMode === 'single') {
      return buildProjectPrototypeRegeneratePrompt({
        mode: 'single',
        requirement,
        portals,
        extraInstruction,
        ...supplement,
        ...target,
        ...features,
        ...templateInput,
      })
    }
    const baseline = activeHtml ?? committedHtml
    if (baseline === null) return null
    return buildProjectPrototypeRegeneratePrompt({
      mode: 'incremental',
      requirement,
      currentHtml: baseline,
      portals,
      extraInstruction,
      ...supplement,
      ...target,
      ...features,
      ...templateInput,
    })
  }

  /**
   * 蓝图读回后把本轮生成拆成步骤：功能多的一端先外壳再分片，少的一端一次画完。
   * 蓝图不可用时退回整端生成，行为与升级前一致。
   * @param pending - 本轮生成的端、参考摘要与补充要求。
   * @param blueprint - 已读回的功能蓝图；不可用时为 null。
   * @returns 按顺序执行的动作计划。
   */
  const buildRunPlan = (pending: PendingRun, blueprint: PrototypeBlueprint | null): RunPlan => {
    const steps: RunStep[] = []
    for (const portal of pending.portals) {
      const features = blueprint === null ? [] : blueprint[portal]
      const config = configFor(portal, pending.references)
      const portalSteps: PortalRunStep[] = []
      if (blueprint !== null && needsBlueprintSharding(features)) {
        const chunks = partitionBlueprintFeatures(features)
        // 分片标签只用分片自身的 1/6…6/6；外壳与阶段标签另按端内总步数（含外壳）计。
        const portalTotal = chunks.length + 1
        portalSteps.push({
          kind: 'shell',
          portal,
          prompt: buildPortalShellPrompt(portal, features, config),
          index: 1,
          total: portalTotal,
          portalTotal,
        })
        for (const [chunkIndex, chunk] of chunks.entries()) {
          portalSteps.push({
            kind: 'chunk',
            portal,
            prompt: buildPortalChunkPrompt(
              portal,
              { chunkId: chunk.chunkId, index: chunkIndex + 1, total: chunks.length },
              chunk.features,
              config,
            ),
            index: chunkIndex + 1,
            total: chunks.length,
            portalTotal,
            chunkId: chunk.chunkId,
            moduleNames: chunk.features.map(feature => feature.name),
          })
        }
      } else {
        const prompt = regenPrompt(
          pending.references,
          pending.extraInstruction,
          pending.template,
          pending.dualProduct ? portal : undefined,
          features,
        )
        if (prompt === null) continue
        portalSteps.push({
          kind: 'portal',
          portal,
          prompt,
          index: 1,
          total: 1,
          portalTotal: 1,
          ...(features.length === 0 ? {} : { moduleNames: features.map(feature => feature.name) }),
        })
      }
      steps.push(...portalSteps)
    }
    return { steps, index: 0, isDual: pending.portals.length > 1, blueprintCounted: true }
  }
  buildRunPlanRef.current = buildRunPlan

  /** 把各端设计系统包落盘成研发阶段的单一真相源；双端按用户端、管理端顺序写。 */
  const syncDesignSystems = async (dualProduct: boolean): Promise<void> => {
    if (scopeSessionId === null) return
    const targets: readonly {
      readonly portal: 'default' | PrototypePortal
      readonly libraryId: string
      readonly device: PrototypeDevice
    }[] = dualProduct
      ? [
        { portal: 'user', libraryId: userLibraryId, device: userDevice },
        { portal: 'admin', libraryId: adminLibraryId, device: adminDevice },
      ]
      : [{
        portal: 'default',
        libraryId: portalScope === 'admin' ? adminLibraryId : userLibraryId,
        device: portalScope === 'admin' ? adminDevice : userDevice,
      }]
    for (const target of targets) {
      const files = buildDesignSystemFiles(resolvePrototypeLibrary(target.libraryId, libraryState), target.device)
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

  /** 抓合并输入框里首个网址的样式摘要；失败只记温和提示，不阻塞生成。 */
  const collectReferences = async (note: string): Promise<{
    readonly references: Partial<Record<PrototypePortal, string>>
    readonly warning: string | undefined
  }> => {
    const references: Partial<Record<PrototypePortal, string>> = {}
    const url = firstUrl(note)
    if (url === undefined) return { references, warning: undefined }
    const targets: readonly PrototypePortal[] = supplementPortal !== null || portalScope === 'both'
      ? ['user', 'admin']
      : [portalScope === 'admin' ? 'admin' : 'user']
    try {
      const summary = styleSummaryText(await prefetchStyle(url, invoke))
      for (const portal of targets) references[portal] = summary
      return { references, warning: undefined }
    } catch (cause: unknown) {
      return { references, warning: causeText(cause) }
    }
  }

  /** 最终提交：抓样式 → 落盘设计系统 → 先梳理功能清单，再按端/分片顺序生成。 */
  const confirmRegenerate = async (): Promise<void> => {
    if (props.onStartSession === undefined || submittingRegen || isGenerating) return
    setSubmittingRegen(true)
    setError(null)
    setWarningNotice(undefined)
    setRunFailure(null)
    setAssemblyWarnings([])
    livePreviewShownRef.current = false
    setPendingLiveView(null)
    try {
      const { references, warning } = await collectReferences(mergedNote)
      const extraInstruction = withoutFirstUrl(mergedNote)
      // 双端拆成两次独立生成：双端范围、补另一端、仅改当前端都属于同一份双端产品。
      const dualProduct = supplementPortal !== null || portalScope === 'both' || lockedPortal
      const portals: readonly PrototypePortal[] = supplementPortal !== null
        ? [supplementPortal]
        : portalScope === 'both' ? ['user', 'admin'] : [portalScope]
      try {
        await syncDesignSystems(dualProduct)
      } catch (cause: unknown) {
        setWarningNotice(t('prototypePage.regenSyncFailed', { detail: causeText(cause) }))
        return
      }
      pendingRunRef.current = { portals, references, extraInstruction, dualProduct, template: selectedTemplate }
      baselineStagedAtRef.current = staged?.createdAt ?? null
      // 新的一轮重新计时，并清空上一轮遗留的静默会话。
      planStartedAtRef.current = Date.now()
      quietSessionsRef.current = []
      props.onIntermediateSessionsChange?.([])
      const blueprintPrompt = buildBlueprintPrompt(activeRequirements.map(row => ({
        id: row.id,
        title: row.title ?? row.id,
        state: requirementStateLabel(row.state, t),
        text: row.text,
      })), selectedTemplate)
      const runRequirement = regenMode === 'all' ? activeRequirements[0] : selectedTargetRequirement
      const run = createTaskRun({
        projectPath: runScope,
        kind: 'prototype',
        title: prototypeRunTitle(portals, supplementPortal, t),
        agentPreset: PROTOTYPE_PRESET_ID,
        params: runParams(portals, mergedNote),
        requirementId: runRequirement?.id,
        requirementLabel: runRequirement === undefined
          ? undefined
          : `${runRequirement.id} ${runRequirement.title ?? runRequirement.id}`,
        taskKey: runRequirement === undefined ? 'general' : runRequirement.id,
        taskLabel: runRequirement === undefined
          ? undefined
          : `${runRequirement.id} ${runRequirement.title ?? runRequirement.id}`,
        startedAt: planStartedAtRef.current,
        steps: [{
          stepId: 'blueprint',
          role: 'orchestrator',
          stageLabel: t('prototype.runStageOrchestrator'),
          label: t('prototype.opTitleBlueprint'),
          description: t('prototype.runDescBlueprint'),
          status: 'running',
          startedAt: Date.now(),
        }],
      })
      activeRunIdRef.current = run.runId
      cardRunIdRef.current = run.runId
      const started = await startStep({
        steps: [{ kind: 'blueprint', prompt: blueprintPrompt }],
        index: 0,
        isDual: portals.length > 1,
      })
      if (!started) return
      setRegenOpen(false)
      if (warning !== undefined) {
        setWarningNotice(t('prototypePage.regenPrefetchFailed', { detail: warning }))
      }
    } catch (cause: unknown) {
      setWarningNotice(t('prototypePage.regenStartFailed', { detail: causeText(cause) }))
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

  /** 打开「存为模板」：读蓝图抽取页型，读不到时按当前端形态生成默认摘要。 */
  const openSaveTemplate = async (): Promise<void> => {
    if (!hasPrototype) return
    const portal = templatePortalKindOf(activeHtml, portalScope, userDevice)
    const blueprint = await readBlueprintText()
    const extracted = extractTemplatePagesFromBlueprint(blueprint)
    const filtered = filterTemplatePagesForPortal(extracted, portal)
    const pages = filtered.length > 0 ? filtered : buildDefaultTemplatePages(portal, t)
    setSaveTemplatePortal(portal)
    setSaveTemplatePages(pages)
    setSaveTemplateFallback(blueprint === null || filtered.length === 0)
    const biasId = portal === 'desktop' ? adminBias.biasId : userBias.biasId
    setSaveTemplateForm({
      ...EMPTY_SAVE_TEMPLATE_FORM,
      name: defaultTemplateName(activeRequirements, props.projectPath, t),
      category: templateCategoryOfBias(biasId),
    })
    setSaveTemplateError(null)
    setSaveTemplateOpen(true)
  }

  /** 保存当前原型为自建模板。 */
  const saveCurrentPrototype = (): void => {
    const name = saveTemplateForm.name.trim()
    if (name === '') {
      setSaveTemplateError(t('protoTpl.saveNameRequired'))
      return
    }
    const customLabel = saveTemplateForm.customCategoryLabel.trim()
    if (saveTemplateForm.category === 'custom' && customLabel === '') {
      setSaveTemplateError(t('protoTpl.saveCustomCategoryRequired'))
      return
    }
    setSaveTemplateBusy(true)
    setSaveTemplateError(null)
    try {
      const libraryId = saveTemplateForm.bindLibrary
        ? (saveTemplatePortal === 'desktop' ? adminLibraryId : userLibraryId)
        : DEFAULT_PROTOTYPE_LIBRARY_ID
      const outline = saveTemplateForm.includeRequirements
        ? activeRequirements.map(row => row.title?.trim() || row.id)
        : []
      const { created } = createUserTemplate({
        name,
        category: saveTemplateForm.category,
        ...(saveTemplateForm.category === 'custom' ? { customCategoryLabel: customLabel } : {}),
        portal: saveTemplatePortal,
        libraryId,
        summary: saveTemplateForm.summary,
        pages: saveTemplatePages,
        ...(outline.length === 0 ? {} : { requirementOutline: outline }),
        designGuide: saveTemplateForm.designGuide,
      })
      setSaveTemplateOpen(false)
      setSavedTemplateNotice(created)
    } catch (error: unknown) {
      setSaveTemplateError(t('protoTpl.saveFailed', {
        detail: error instanceof Error ? error.message : String(error),
      }))
    } finally {
      setSaveTemplateBusy(false)
    }
  }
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
  const sizedDevice: SizedPreviewDevice = previewDevice === 'tablet' ? 'tablet' : 'mobile'
  const devicePresets = presetsForDevice(sizedDevice)
  const defaultDeviceViewport = devicePresets.find(preset => preset.id === defaultPresetId(sizedDevice))
    ?? devicePresets[0]
    ?? { width: 390, height: 844 }
  const customDraft = customDrafts[sizedDevice]
  const customWidth = clampCustomSize(customDraft.width, defaultDeviceViewport.width)
  const customHeight = clampCustomSize(customDraft.height, defaultDeviceViewport.height)
  const deviceViewport = resolveDeviceViewport(
    sizedDevice,
    deviceSizeId,
    { width: customWidth.value, height: customHeight.value },
    deviceFlipped,
  )
  const deviceFrame = deviceFrameSize(deviceViewport)
  const activeDevicePreset = deviceSizeId === CUSTOM_SIZE_ID
    ? undefined
    : devicePresets.find(preset => preset.id === deviceSizeId)
      ?? devicePresets.find(preset => preset.id === defaultPresetId(sizedDevice))
  const customSizeClamped = deviceSizeId === CUSTOM_SIZE_ID && (customWidth.clamped || customHeight.clamped)
  const stageRef = useRef<HTMLDivElement | null>(null)
  const [previewScale, setPreviewScale] = useState(1)
  // 设备框保持真实像素，按舞台可用空间等比缩小；桌面端铺满不缩放。
  useEffect(() => {
    if (previewDevice === 'desktop') {
      setPreviewScale(1)
      return
    }
    const node = stageRef.current
    if (node === null) return
    const fit = (): void => {
      const next = computePreviewScale(
        node.clientWidth,
        node.clientHeight,
        deviceFrame.width,
        deviceFrame.height,
      )
      setPreviewScale(next ?? 1)
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(node)
    return () => { observer.disconnect() }
  }, [deviceFrame.height, deviceFrame.width, previewDevice])
  const deviceCaptionLabel = activeDevicePreset === undefined
    ? t('prototypePage.sizeCustom')
    : t(activeDevicePreset.labelKey)
  const deviceCaption = previewScale < 1
    ? t('prototypePage.deviceCaptionZoom', {
      label: deviceCaptionLabel,
      width: deviceViewport.width,
      height: deviceViewport.height,
      percent: Math.round(previewScale * 100),
    })
    : t('prototypePage.deviceCaption', {
      label: deviceCaptionLabel,
      width: deviceViewport.width,
      height: deviceViewport.height,
    })

  const selectPreviewDevice = (next: PreviewDevice): void => {
    setPreviewDevice(next)
    if (next === 'desktop') return
    setDeviceSizeId(defaultPresetId(next))
    setDeviceFlipped(false)
  }

  const selectDeviceSize = (sizeId: string): void => {
    setDeviceSizeId(sizeId)
    setDeviceFlipped(false)
    if (sizeId === CUSTOM_SIZE_ID) {
      setCustomDrafts(current => ({
        ...current,
        [sizedDevice]: {
          width: String(deviceViewport.width),
          height: String(deviceViewport.height),
        },
      }))
    }
  }

  const flipDevice = (): void => {
    if (deviceSizeId === CUSTOM_SIZE_ID) {
      setCustomDrafts((current) => {
        const draft = current[sizedDevice]
        return { ...current, [sizedDevice]: { width: draft.height, height: draft.width } }
      })
      return
    }
    setDeviceFlipped(current => !current)
  }

  const updateCustomDraft = (
    axis: 'width' | 'height',
    raw: string,
    fallback: number,
    normalize: boolean,
  ): void => {
    const text = normalize ? String(clampCustomSize(raw, fallback).value) : raw
    setCustomDrafts(current => ({
      ...current,
      [sizedDevice]: { ...current[sizedDevice], [axis]: text },
    }))
  }
  const canRegenerate = props.onStartSession !== undefined
  const portalPresence = useMemo(() => detectHtmlPortals(activeHtml ?? ''), [activeHtml])
  const dualPortalTabs = portalPresence.user && portalPresence.admin

  // 单端原型强制停留在唯一存在的一端；HTML 变化后重新收敛，不使用一次性状态。
  useEffect(() => {
    if (dualPortalTabs) return
    if (portalPresence.user && activePortal !== 'user') setActivePortal('user')
    if (!portalPresence.user && portalPresence.admin && activePortal !== 'admin') setActivePortal('admin')
  }, [activePortal, dualPortalTabs, portalPresence.admin, portalPresence.user])

  const runtimeAuditFailure = runtimeAudit !== null && !runtimeAudit.ok && activeSelection?.kind === 'staged'
    ? runtimeAudit
    : null
  const runtimeAuditSummaryText = runtimeAuditFailure === null ? '' : runtimeAuditSummary(runtimeAuditFailure.issues, t)

  /** 用自检问题拼修复提示词，发起一次原型会话；成功后新暂存会触发再次自检。 */
  const fixRuntimeIssues = async (): Promise<void> => {
    if (runtimeAudit === null || runtimeAudit.ok || runtimeAudit.issues.length === 0) return
    if (props.onStartSession === undefined || scopeSessionId === null || isGenerating) return
    const currentHtml = staged?.html ?? activeHtml
    if (currentHtml === null) return
    setAuditFixing(true)
    setWarningNotice(undefined)
    setError(null)
    try {
      const result = await props.onStartSession(
        buildPrototypeRuntimeFixPrompt({ currentHtml, issues: runtimeAudit.issues }),
        PROTOTYPE_PRESET_ID,
        undefined,
        t('prototype.opTitleFix'),
      )
      if (!result.ok || result.sessionId === undefined) {
        setAuditFixing(false)
        setWarningNotice(t('prototypePage.regenStartFailed', { detail: result.message }))
        return
      }
      // 自检修复作为当前轮次的一条子步骤追加；本轮结束较久时挂到最近一轮。
      const runId = resolveRunId()
      let fixRunId: string | null = null
      let fixStepId: string | null = null
      if (runId !== null) {
        const used = new Set(
          listTaskRuns(runScope).find(run => run.runId === runId)?.steps.map(step => step.stepId) ?? [],
        )
        fixRunId = runId
        fixStepId = 'runtime-fix'
        for (let suffix = 2; used.has(fixStepId); suffix += 1) fixStepId = `runtime-fix-${suffix}`
        appendRunSteps(runScope, runId, [{
          stepId: fixStepId,
          role: 'subtask',
          stageLabel: t('prototype.runStageFix'),
          label: t('prototype.opTitleFix'),
          description: t('prototype.runDescFix'),
          sessionId: result.sessionId,
          status: 'running',
          startedAt: Date.now(),
        }])
      }
      auditFixRef.current = {
        baseline: staged?.createdAt ?? null,
        runId: fixRunId,
        stepId: fixStepId,
      }
      cardRunIdRef.current = fixRunId
      runPlanRef.current = null
      pendingRunRef.current = null
      sawGeneratingRunningRef.current = false
      planStartedAtRef.current = Date.now()
      setGeneratingSessionId(result.sessionId)
      setOpCard({
        sessionId: result.sessionId,
        status: 'running',
        minimized: false,
        isDual: dualPortalTabs,
        phase: 'finalizing',
      })
    } catch (cause: unknown) {
      setAuditFixing(false)
      setWarningNotice(t('prototypePage.regenStartFailed', { detail: causeText(cause) }))
    }
  }

  const modalBias = modalPortal === 'user' ? userBias : adminBias
  const modalLibraryId = modalPortal === 'user' ? userLibraryId : adminLibraryId
  const modalDevice = modalPortal === 'user' ? userDevice : adminDevice
  const biasRule = biasRuleFor(modalPortal, biasSelection(modalBias))
  const sortedLibraries = useMemo(
    () => rankLibraries(libraryState.libraries, biasRule),
    [biasRule, libraryState.libraries],
  )
  const selectedLibrary = resolvePrototypeLibrary(modalLibraryId, libraryState)
  const selectedLibraryIndex = sortedLibraries.findIndex(library => library.id === modalLibraryId)
  const showAllLibraries = librariesExpanded || selectedLibraryIndex >= 4
  const visibleLibraries = showAllLibraries ? sortedLibraries : sortedLibraries.slice(0, 4)
  const modalMismatch = biasMismatch({
    rule: biasRule,
    libraryId: modalLibraryId,
    libraries: libraryState.libraries,
  })
  const mismatchText = modalMismatch === null
    ? undefined
    : t(modalMismatch.messageKey, {
      bias: modalMismatch.biasLabelKey === null
        ? modalMismatch.biasLabelText
        : t(modalMismatch.biasLabelKey),
      library: libraryName(modalMismatch.libraryId),
      suggested: libraryName(modalMismatch.recommendedLibraryId),
    })
  const scopeLabel = t(portalScope === 'both'
    ? 'prototypePage.regenScopeBoth'
    : portalScope === 'user' ? 'prototypePage.regenScopeUser' : 'prototypePage.regenScopeAdmin')
  const modeLabel = t(regenMode === 'all'
    ? 'prototypePage.regenModeAll'
    : regenMode === 'single' ? 'prototypePage.regenModeSingle' : 'prototypePage.regenModeIncremental')
  const summaryParts: string[] = []
  if (portalScope !== 'admin') {
    summaryParts.push(t('prototypePage.regenSummaryPortal', {
      portal: t('prototypePage.portalUser'),
      library: libraryName(userLibraryId),
      device: deviceLabel(userDevice, t),
    }))
  }
  if (portalScope !== 'user') {
    summaryParts.push(t('prototypePage.regenSummaryPortal', {
      portal: t('prototypePage.portalAdmin'),
      library: libraryName(adminLibraryId),
      device: deviceLabel(adminDevice, t),
    }))
  }

  return (
    <section className="page prototype-page" data-testid="page-prototype">
      <header className="page-head prototype-page-head">
        <h2>{t('prototypePage.title')}</h2>
        {hasPrototype && (
          <div className="page-actions">
            <Button
              size="sm"
              variant="secondary"
              data-testid="prototype-save-template"
              isDisabled={busy || isGenerating || scopeSessionId === null}
              onPress={() => { void openSaveTemplate() }}
            >
              <Bookmark size={14} aria-hidden="true" />
              {t('protoTpl.saveAction')}
            </Button>
          </div>
        )}
      </header>

      {savedTemplateNotice !== null && (
        <div className="prototype-generating-bar" role="status" data-testid="prototype-template-saved">
          <p className="detail-note">
            {t('protoTpl.saved', { name: savedTemplateNotice.name })}
          </p>
          <div className="prototype-failure-actions">
            {props.onOpenTemplateLibrary !== undefined && (
              <Button
                size="sm"
                variant="secondary"
                data-testid="prototype-template-open-library"
                onPress={() => {
                  setSavedTemplateNotice(null)
                  props.onOpenTemplateLibrary?.()
                }}
              >
                {t('protoTpl.goLibrary')}
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              data-testid="prototype-template-dismiss"
              onPress={() => { setSavedTemplateNotice(null) }}
            >
              {t('prototypePage.regenWarningDismiss')}
            </Button>
          </div>
        </div>
      )}

      {error !== null && (
        <p className="problem" data-testid="prototype-page-error">{t('prototypePage.error', { detail: error })}</p>
      )}
      {runFailure !== null && (
        <div className="prototype-generating-bar prototype-failure-bar" data-testid="prototype-page-warning" role="alert">
          <div className="prototype-failure-text">
            <strong data-testid="prototype-failure-title">{t('prototypePage.failureTitle')}</strong>
            <p className="detail-note" data-testid="prototype-failure-reason">{runFailure.reason}</p>
            {runFailure.totalCount > 0 && (
              <p className="prototype-failure-progress" data-testid="prototype-failure-progress">
                {t('prototypePage.failureProgress', {
                  done: runFailure.completedCount,
                  total: runFailure.totalCount,
                  step: runFailure.stepLabel,
                })}
              </p>
            )}
            {runFailure.warnings.length > 0 && (
              <ul className="prototype-failure-warnings" data-testid="prototype-failure-warnings">
                {runFailure.warnings.map((warning, index) => (
                  <li key={`${warning.code}-${String(index)}`}>{warning.message}</li>
                ))}
              </ul>
            )}
          </div>
          <div className="prototype-failure-actions">
            {runFailure.canReassemble && (
              <Button
                size="sm"
                variant="secondary"
                data-testid="prototype-reassemble-run"
                isDisabled={reassembling || scopeSessionId === null}
                onPress={() => {
                  if (runFailure.resumablePlan !== null) void resumeRunFromDisk(runFailure)
                  else void reassembleNow()
                }}
              >
                {reassembling ? t('prototypePage.reassembling') : t('prototypePage.reassembleAction')}
              </Button>
            )}
            {runFailure.resumablePlan !== null && runFailure.failedStepIndex !== null && !isGenerating && (
              <Button
                size="sm"
                variant="secondary"
                data-testid="prototype-resume-run"
                onPress={() => { void resumeRunFromDisk(runFailure) }}
              >
                {t('prototypePage.resumeFailedStep', {
                  index: runFailure.failedStepIndex + 1,
                  total: runFailure.resumablePlan.steps.length,
                  step: runFailure.stepLabel,
                })}
              </Button>
            )}
            {runFailure.sessionId !== null && props.onOpenSession !== undefined && (
              <Button
                size="sm"
                variant="ghost"
                data-testid="prototype-failure-session"
                onPress={() => {
                  if (runFailure.sessionId !== null) props.onOpenSession?.(runFailure.sessionId)
                }}
              >
                {t('prototypePage.failureOpenSession')}
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              data-testid="prototype-warning-dismiss"
              onPress={() => { setRunFailure(null) }}
            >
              {t('prototypePage.regenWarningDismiss')}
            </Button>
          </div>
        </div>
      )}
      {runFailure === null && warningNotice !== undefined && (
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
            {isGenerating && activeHtml === null
              ? (
                <div className="prototype-page-generating" data-testid="prototype-page-generating" role="status">
                  <Loader2 className="prototype-spin" size={20} aria-hidden="true" />
                  <p>{t('prototypePage.generatingPlaceholder')}</p>
                </div>
              )
              : loading
                ? <p className="empty" data-testid="prototype-page-loading">{t('prototypePage.loading')}</p>
                : (
                  <div className="info-card prototype-page-empty" data-testid="prototype-page-empty">
                    <p>{t('prototypePage.empty')}</p>
                    <div className="prototype-page-empty-actions">
                      {canStartGenerate && (
                        <Button
                          size="sm"
                          variant="primary"
                          data-testid="prototype-page-empty-generate"
                          isDisabled={busy}
                          onPress={() => { openRegenModal(false) }}
                        >
                          <span>{t('prototypePage.emptyGenerate')}</span>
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
                      {hasPendingPortals && (
                        <Button
                          size="sm"
                          variant="secondary"
                          data-testid="prototype-page-assemble-pending"
                          isDisabled={reassembling || scopeSessionId === null}
                          onPress={() => { void reassembleNow() }}
                        >
                          {reassembling ? t('prototypePage.reassembling') : t('prototypePage.pendingPortalsAssemble')}
                        </Button>
                      )}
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
                  {dualPortalTabs && (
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
                  )}
                  <div className="prototype-seg" role="group" aria-label={t('prototypePage.deviceSwitchAria')}>
                    <Button
                      size="sm"
                      variant={previewDevice === 'desktop' ? 'secondary' : 'ghost'}
                      data-testid="prototype-device-desktop"
                      aria-pressed={previewDevice === 'desktop'}
                      onPress={() => { selectPreviewDevice('desktop') }}
                    >
                      <Monitor size={14} aria-hidden="true" />
                      {t('prototypePage.deviceDesktop')}
                    </Button>
                    <Button
                      size="sm"
                      variant={previewDevice === 'tablet' ? 'secondary' : 'ghost'}
                      data-testid="prototype-device-tablet"
                      aria-pressed={previewDevice === 'tablet'}
                      onPress={() => { selectPreviewDevice('tablet') }}
                    >
                      <Tablet size={14} aria-hidden="true" />
                      {t('prototypePage.deviceTablet')}
                    </Button>
                    <Button
                      size="sm"
                      variant={previewDevice === 'mobile' ? 'secondary' : 'ghost'}
                      data-testid="prototype-device-mobile"
                      aria-pressed={previewDevice === 'mobile'}
                      onPress={() => { selectPreviewDevice('mobile') }}
                    >
                      <Smartphone size={14} aria-hidden="true" />
                      {t('prototypePage.deviceMobile')}
                    </Button>
                  </div>
                  {previewDevice !== 'desktop' && (
                    <>
                      <Select
                        className="prototype-size-select"
                        data-testid="prototype-device-size"
                        value={deviceSizeId}
                        aria-label={t('prototypePage.sizeLabel')}
                        onChange={(key) => {
                          if (typeof key === 'string') selectDeviceSize(key)
                        }}
                      >
                        <Select.Trigger><Select.Value /><Select.Indicator /></Select.Trigger>
                        <Select.Popover>
                          <ListBox>
                            {devicePresets.map(preset => (
                              <ListBox.Item
                                key={preset.id}
                                id={preset.id}
                                textValue={`${t(preset.labelKey)} · ${String(preset.width)} × ${String(preset.height)}`}
                              >
                                {t(preset.labelKey)} · {preset.width} × {preset.height}
                              </ListBox.Item>
                            ))}
                            <ListBox.Item id={CUSTOM_SIZE_ID} textValue={t('prototypePage.sizeCustom')}>
                              {t('prototypePage.sizeCustom')}
                            </ListBox.Item>
                          </ListBox>
                        </Select.Popover>
                      </Select>
                      <Button
                        isIconOnly
                        size="sm"
                        variant="ghost"
                        className="prototype-device-flip"
                        data-testid="prototype-device-flip"
                        aria-label={t('prototypePage.deviceFlipAria')}
                        onPress={flipDevice}
                      >
                        <RotateCcw size={14} aria-hidden="true" />
                      </Button>
                      {deviceSizeId === CUSTOM_SIZE_ID && (
                        <div className="prototype-device-custom">
                          <Input
                            type="number"
                            className="prototype-device-custom-input"
                            data-testid="prototype-device-custom-width"
                            aria-label={t('prototypePage.customWidthAria')}
                            min={CUSTOM_SIZE_MIN}
                            max={CUSTOM_SIZE_MAX}
                            value={customDraft.width}
                            onChange={(event) => {
                              updateCustomDraft('width', event.target.value, defaultDeviceViewport.width, false)
                            }}
                            onBlur={() => {
                              updateCustomDraft('width', customDraft.width, defaultDeviceViewport.width, true)
                            }}
                          />
                          <span className="prototype-device-custom-times" aria-hidden="true">×</span>
                          <Input
                            type="number"
                            className="prototype-device-custom-input"
                            data-testid="prototype-device-custom-height"
                            aria-label={t('prototypePage.customHeightAria')}
                            min={CUSTOM_SIZE_MIN}
                            max={CUSTOM_SIZE_MAX}
                            value={customDraft.height}
                            onChange={(event) => {
                              updateCustomDraft('height', event.target.value, defaultDeviceViewport.height, false)
                            }}
                            onBlur={() => {
                              updateCustomDraft('height', customDraft.height, defaultDeviceViewport.height, true)
                            }}
                          />
                          {customSizeClamped && (
                            <span className="prototype-device-custom-hint" data-testid="prototype-device-custom-hint" role="status">
                              {t('prototypePage.customSizeHint', { min: CUSTOM_SIZE_MIN, max: CUSTOM_SIZE_MAX })}
                            </span>
                          )}
                        </div>
                      )}
                    </>
                  )}
                </div>
                <div className="prototype-canvas-actions">
                  {runtimeAudit !== null && runtimeAudit.ok && activeSelection?.kind === 'staged' && (
                    <span className="prototype-audit-chip" data-testid="prototype-runtime-audit-ok" role="status">
                      {t('prototypePage.runtimeAuditPassed')}
                    </span>
                  )}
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
                        isDisabled={busy || isGenerating || scopeSessionId === null}
                        onPress={() => { void commitStaged() }}
                      >
                        {t('prototypePage.actionCommit')}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        data-testid="prototype-action-discard"
                        isDisabled={busy || isGenerating || scopeSessionId === null}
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
                          {dualPortalTabs && (
                            <Button
                              size="sm"
                              variant="ghost"
                              data-testid="prototype-action-regenerate-current"
                              isDisabled={busy || isGenerating || activeRequirements.length === 0}
                              onPress={() => { openRegenModal(true) }}
                            >
                              {t('prototypePage.actionRegenerateCurrent')}
                            </Button>
                          )}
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
                  {canRegenerate && portalPresence.user !== portalPresence.admin && (
                    <Button
                      size="sm"
                      variant="secondary"
                      data-testid={portalPresence.user ? 'prototype-add-admin-portal' : 'prototype-add-user-portal'}
                      isDisabled={busy || isGenerating || activeRequirements.length === 0}
                      onPress={() => { openRegenModal(false, portalPresence.user ? 'admin' : 'user') }}
                    >
                      {portalPresence.user ? t('prototypePage.addAdminPortal') : t('prototypePage.addUserPortal')}
                    </Button>
                  )}
                </div>
              </div>

              {assemblyWarnings.length > 0 && (
                <div className="prototype-assembly-notice" data-testid="prototype-assembly-notice" role="status">
                  <div className="prototype-assembly-notice-main">
                    <strong>{t('prototypePage.assemblyNoticeTitle')}</strong>
                    <ul className="prototype-assembly-notice-list">
                      {assemblyWarnings.map((warning, index) => (
                        <li key={`${warning.code}-${String(index)}`} data-testid="prototype-assembly-notice-item">
                          {warning.message}
                        </li>
                      ))}
                    </ul>
                  </div>
                  <Button
                    size="sm"
                    variant="ghost"
                    data-testid="prototype-assembly-notice-dismiss"
                    onPress={() => { setAssemblyWarnings([]) }}
                  >
                    {t('prototypePage.regenWarningDismiss')}
                  </Button>
                </div>
              )}

              {isGenerating && (
                <div className="prototype-live-bar" data-testid="prototype-live-bar" role="status">
                  <span className="prototype-live-dot" aria-hidden="true" />
                  <span className="prototype-live-text" data-testid="prototype-live-text">
                    {opCard?.planProgress === undefined || opCard.planProgress.totalSteps <= 0
                      ? t('prototypePage.liveGenerating')
                      : t('prototypePage.liveProgress', {
                        index: opCard.planProgress.stepIndex + 1,
                        total: opCard.planProgress.totalSteps,
                        stage: opCard.planProgress.stageLabel,
                      })}
                  </span>
                  <div className="prototype-live-actions">
                    {pendingLiveView !== null && (
                      <Button
                        size="sm"
                        variant="secondary"
                        data-testid="prototype-live-refresh"
                        onPress={() => { applyLiveView(pendingLiveView) }}
                      >
                        {t('prototypePage.liveRefresh')}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      data-testid="prototype-live-auto"
                      aria-pressed={autoRefreshPreview}
                      onPress={() => { setAutoRefreshPreview(current => !current) }}
                    >
                      {autoRefreshPreview ? t('prototypePage.liveAutoOn') : t('prototypePage.liveAutoOff')}
                    </Button>
                  </div>
                </div>
              )}

              <div
                ref={stageRef}
                className={`prototype-canvas-stage${previewDevice === 'desktop' ? '' : ' prototype-canvas-stage-device'}`}
              >
                {snapshotLoading && activeHtml === null
                  ? <p className="empty prototype-canvas-loading" data-testid="prototype-snapshot-loading">{t('prototypePage.snapshotLoading')}</p>
                  : interactiveHtml !== null
                    ? (previewDevice === 'desktop'
                      ? (
                        <iframe
                          ref={frameRef}
                          title={t('prototypePage.title')}
                          className="prototype-frame prototype-page-frame"
                          data-testid="prototype-page-iframe"
                          sandbox={PROTOTYPE_INTERACTIVE_SANDBOX}
                          srcDoc={interactiveHtml}
                          onLoad={handleFrameLoad}
                        />
                      )
                      : (
                        <div
                          className="prototype-device-scale"
                          style={{
                            width: `${String(deviceFrame.width * previewScale)}px`,
                            height: `${String(deviceFrame.height * previewScale)}px`,
                          }}
                        >
                          <div
                            className={`prototype-device-frame prototype-device-frame-${sizedDevice}`}
                            data-testid="prototype-device-frame"
                            data-device={previewDevice}
                            style={{
                              width: `${String(deviceFrame.width)}px`,
                              height: `${String(deviceFrame.height)}px`,
                              transform: `scale(${String(previewScale)})`,
                              transformOrigin: 'top left',
                            }}
                          >
                            <div
                              className="prototype-device-screen"
                              data-testid="prototype-device-screen"
                              data-preview-theme={previewTheme}
                              style={{
                                width: `${String(deviceViewport.width)}px`,
                                height: `${String(deviceViewport.height)}px`,
                              }}
                            >
                              <div className="prototype-device-status" aria-hidden="true">
                                <span>9:41</span>
                                <span className="prototype-device-notch" />
                                <span>{t('prototypePage.phoneStatus')}</span>
                              </div>
                              <iframe
                                ref={frameRef}
                                title={t('prototypePage.title')}
                                className="prototype-frame prototype-page-frame prototype-device-iframe"
                                data-testid="prototype-page-iframe"
                                sandbox={PROTOTYPE_INTERACTIVE_SANDBOX}
                                srcDoc={interactiveHtml}
                                onLoad={handleFrameLoad}
                              />
                              <div className="prototype-device-home" aria-hidden="true">
                                <span />
                              </div>
                            </div>
                          </div>
                        </div>
                      ))
                    : null}
                {previewDevice !== 'desktop' && (
                  <span className="prototype-device-caption" data-testid="prototype-device-caption">
                    {deviceCaption}
                  </span>
                )}
              </div>
              {runtimeAuditFailure !== null && (
                <div
                  className="prototype-audit-bar"
                  data-testid="prototype-runtime-audit-bar"
                  role="status"
                  aria-label={t('prototypePage.runtimeAuditBarAria')}
                >
                  <p className="prototype-audit-summary">{runtimeAuditSummaryText}</p>
                  <ul className="prototype-audit-issues">
                    {runtimeAuditFailure.issues.slice(0, 3).map((issue, index) => {
                      const detail = runtimeAuditIssueDetail(issue)
                      return (
                        <li key={`${issue.kind}-${String(index)}`} data-testid="prototype-runtime-audit-issue">
                          {t(runtimeAuditIssueLabelKey(issue.kind))}
                          {detail === undefined ? '' : ` · ${detail}`}
                        </li>
                      )
                    })}
                  </ul>
                  <div className="prototype-audit-actions">
                    <Button
                      size="sm"
                      variant="secondary"
                      data-testid="prototype-runtime-audit-fix"
                      isDisabled={auditFixing || isGenerating}
                      onPress={() => { void fixRuntimeIssues() }}
                    >
                      {auditFixing || isGenerating
                        ? t('prototypePage.runtimeAuditFixing')
                        : t('prototypePage.runtimeAuditFix')}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      data-testid="prototype-runtime-audit-dismiss"
                      isDisabled={auditFixing}
                      onPress={() => { setRuntimeAudit(null) }}
                    >
                      {t('prototypePage.runtimeAuditDismiss')}
                    </Button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

      <Modal.Root state={regenOverlay}>
        <Modal.Backdrop isDismissable={!submittingRegen} variant="transparent" className="glass-modal-backdrop">
          <Modal.Container placement="center" size="md" className="glass-modal">
            <Modal.Dialog
              className="glass-modal-panel prototype-regen-modal-panel"
              data-testid="prototype-regen-modal"
              {...(supplementPortal === null ? {} : { 'data-supplement-portal': supplementPortal })}
            >
              <Modal.Header className="prototype-regen-head">
                <div className="prototype-regen-head-main">
                  <Modal.Heading className="prototype-regen-title">{t('prototypePage.regenTitle')}</Modal.Heading>
                  {supplementPortal === null
                    ? (
                      <RegenMenu
                        testId="prototype-regen-scope"
                        ariaLabel={t('prototypePage.regenScopeAria')}
                        label={scopeLabel}
                        options={[
                          { id: 'both' as const, label: t('prototypePage.regenScopeBoth') },
                          { id: 'user' as const, label: t('prototypePage.regenScopeUser') },
                          { id: 'admin' as const, label: t('prototypePage.regenScopeAdmin') },
                        ]}
                        selected={portalScope}
                        onSelect={(id) => {
                          setPortalScope(id)
                          if (id !== 'both' && modalPortal !== id) setModalPortal(id)
                        }}
                      />
                    )
                    : <span className="prototype-regen-scope-static" data-testid="prototype-regen-scope-label">{scopeLabel}</span>}
                  {hasPrototype && (
                    <>
                      <span className="prototype-regen-head-divider" aria-hidden="true" />
                      <RegenMenu
                        testId="prototype-regen-mode"
                        ariaLabel={t('prototypePage.regenModeAria')}
                        label={modeLabel}
                        options={supplementPortal === null
                          ? [
                            { id: 'all' as const, label: t('prototypePage.regenModeAll') },
                            { id: 'incremental' as const, label: t('prototypePage.regenModeIncremental') },
                            ...(activeRequirements.length === 0
                              ? []
                              : [{ id: 'single' as const, label: t('prototypePage.regenModeSingle') }]),
                          ]
                          : [{ id: 'incremental' as const, label: t('prototypePage.regenModeIncremental') }]}
                        selected={regenMode}
                        onSelect={(id) => {
                          if (supplementPortal === null) setRegenMode(id)
                        }}
                      />
                    </>
                  )}
                </div>
                <div className="prototype-regen-head-actions">
                  <Button
                    isIconOnly
                    size="sm"
                    variant="ghost"
                    data-testid="prototype-regen-preview-theme"
                    aria-label={t('prototypePage.regenPreviewThemeAria')}
                    onPress={() => { setPreviewTheme(current => current === 'light' ? 'dark' : 'light') }}
                  >
                    {previewTheme === 'light'
                      ? <Moon size={15} aria-hidden="true" />
                      : <Sun size={15} aria-hidden="true" />}
                  </Button>
                  <Modal.CloseTrigger data-testid="prototype-regen-close" aria-label={t('prototypePage.regenCloseAria')} />
                </div>
              </Modal.Header>
              <Modal.Body className="prototype-regen-body">
                <section className="prototype-regen-layout" data-testid="prototype-regen-layout">
                  <span className="prototype-regen-section-title">{t('protoTpl.layoutTitle')}</span>
                  <div className="prototype-regen-layout-cards">
                    <button
                      type="button"
                      className="prototype-regen-layout-card"
                      data-selected={layoutSource === 'auto' ? 'true' : 'false'}
                      data-testid="prototype-regen-layout-auto"
                      aria-pressed={layoutSource === 'auto'}
                      onClick={() => { setLayoutSource('auto') }}
                    >
                      <strong>{t('protoTpl.layoutAuto')}</strong>
                      <span>{t('protoTpl.layoutAutoDesc')}</span>
                    </button>
                    <button
                      type="button"
                      className="prototype-regen-layout-card"
                      data-selected={layoutSource === 'template' ? 'true' : 'false'}
                      data-testid="prototype-regen-layout-template"
                      aria-pressed={layoutSource === 'template'}
                      onClick={() => { setLayoutSource('template') }}
                    >
                      <strong>{t('protoTpl.layoutTemplate')}</strong>
                      <span>{t('protoTpl.layoutTemplateDesc')}</span>
                    </button>
                  </div>

                  {layoutSource === 'template' && (
                    <div className="prototype-regen-template-picker" data-testid="prototype-regen-template-picker">
                      {templateState.userTemplates.length > 0 && (
                        <>
                          <span className="prototype-regen-template-group">{t('protoTpl.pickerMine')}</span>
                          <div className="prototype-regen-template-grid">
                            {templateState.userTemplates.map(template => (
                              <button
                                key={template.id}
                                type="button"
                                className="prototype-regen-template-card"
                                data-selected={template.id === selectedTemplateId ? 'true' : 'false'}
                                data-testid={`prototype-regen-template-${template.id}`}
                                aria-pressed={template.id === selectedTemplateId}
                                onClick={() => { applyTemplateLayout(template) }}
                              >
                                <strong>{templateName(template, t)}</strong>
                                <span>{templateSummary(template, t)}</span>
                                <span className="prototype-regen-template-meta">
                                  {t('protoTpl.meta', {
                                    portal: t(templatePortalLabelKey(template.portal)),
                                    library: libraryName(template.libraryId),
                                    count: template.pages.length,
                                  })}
                                </span>
                              </button>
                            ))}
                          </div>
                        </>
                      )}
                      <span className="prototype-regen-template-group">{t('protoTpl.pickerOfficial')}</span>
                      <div className="prototype-regen-template-grid">
                        {templateState.templates.filter(template => template.builtin).map(template => (
                          <button
                            key={template.id}
                            type="button"
                            className="prototype-regen-template-card"
                            data-selected={template.id === selectedTemplateId ? 'true' : 'false'}
                            data-testid={`prototype-regen-template-${template.id}`}
                            aria-pressed={template.id === selectedTemplateId}
                            onClick={() => { applyTemplateLayout(template) }}
                          >
                            <strong>{templateName(template, t)}</strong>
                            <span>{templateSummary(template, t)}</span>
                            <span className="prototype-regen-template-meta">
                              {t('protoTpl.meta', {
                                portal: t(templatePortalLabelKey(template.portal)),
                                library: libraryName(template.libraryId),
                                count: template.pages.length,
                              })}
                            </span>
                          </button>
                        ))}
                      </div>
                      {props.onOpenTemplateLibrary !== undefined && (
                        <button
                          type="button"
                          className="prototype-regen-template-all"
                          data-testid="prototype-regen-template-all"
                          onClick={() => {
                            setRegenOpen(false)
                            props.onOpenTemplateLibrary?.()
                          }}
                        >
                          {t('protoTpl.pickerAll')}
                        </button>
                      )}
                      {selectedTemplate !== undefined && (
                        <p className="prototype-regen-template-selected" data-testid="prototype-regen-template-selected">
                          {t('protoTpl.summary', { name: templateName(selectedTemplate, t) })}
                        </p>
                      )}
                    </div>
                  )}
                </section>
                <div className="prototype-regen-columns">
                  <div className="prototype-regen-left">
                    <div className="prototype-regen-portal-bar">
                      {portalScope === 'both'
                        ? (
                          <div className="prototype-regen-tabs" role="tablist" aria-label={t('prototypePage.regenPortalTabAria')}>
                            <button
                              type="button"
                              role="tab"
                              className="prototype-regen-tab"
                              data-selected={modalPortal === 'user' ? 'true' : 'false'}
                              aria-selected={modalPortal === 'user'}
                              data-testid="prototype-regen-portal-user"
                              onClick={() => { setModalPortal('user') }}
                            >
                              <span className="prototype-regen-dot prototype-regen-dot-user" aria-hidden="true" />
                              {t('prototypePage.portalUser')}
                            </button>
                            <button
                              type="button"
                              role="tab"
                              className="prototype-regen-tab"
                              data-selected={modalPortal === 'admin' ? 'true' : 'false'}
                              aria-selected={modalPortal === 'admin'}
                              data-testid="prototype-regen-portal-admin"
                              onClick={() => { setModalPortal('admin') }}
                            >
                              <span className="prototype-regen-dot prototype-regen-dot-admin" aria-hidden="true" />
                              {t('prototypePage.portalAdmin')}
                            </button>
                          </div>
                        )
                        : <span className="prototype-regen-portal-single" />}
                      <RegenMenu
                        testId="prototype-regen-device"
                        ariaLabel={t('prototypePage.regenDeviceAria')}
                        label={deviceLabel(modalDevice, t)}
                        options={[
                          { id: 'mobile' as const, label: t('prototypePage.deviceMobile') },
                          { id: 'desktop' as const, label: t('prototypePage.deviceDesktop') },
                          { id: 'responsive' as const, label: t('prototypePage.regenDeviceResponsive') },
                        ]}
                        selected={modalDevice}
                        align="end"
                        onSelect={(id) => {
                          if (modalPortal === 'user') setUserDevice(id)
                          else setAdminDevice(id)
                        }}
                      />
                    </div>

                    <section className="prototype-regen-section">
                      <div className="prototype-regen-section-head">
                        <span className="prototype-regen-section-title">{t('prototypePage.regenBiasLabel')}</span>
                      </div>
                      <div className="prototype-regen-bias-row">
                        {biasPresets(modalPortal).map((preset) => {
                          const selected = modalBias.custom.trim() === '' && modalBias.biasId === preset.id
                          const recommendLibrary = biasRuleFor(modalPortal, { kind: 'preset', id: preset.id }).recommendedLibraryId
                          const starred = selected && modalLibraryId === recommendLibrary
                          return (
                            <button
                              key={preset.id}
                              type="button"
                              className="prototype-regen-bias-chip"
                              data-selected={selected ? 'true' : 'false'}
                              aria-pressed={selected}
                              data-testid={`prototype-regen-bias-${preset.id}`}
                              onClick={() => {
                                if (modalPortal === 'user') setUserBias({ biasId: preset.id, custom: '' })
                                else setAdminBias({ biasId: preset.id, custom: '' })
                              }}
                            >
                              {t(preset.labelKey)}{starred ? ' ★' : ''}
                            </button>
                          )
                        })}
                        <Input
                          variant="secondary"
                          className="prototype-regen-bias-custom"
                          data-testid="prototype-regen-bias-custom"
                          value={modalBias.custom}
                          aria-label={t('prototypePage.regenBiasCustomAria')}
                          placeholder={t('prototypePage.regenBiasCustomPlaceholder')}
                          onChange={(event) => {
                            if (modalPortal === 'user') setUserBias({ biasId: userBias.biasId, custom: event.target.value })
                            else setAdminBias({ biasId: adminBias.biasId, custom: event.target.value })
                          }}
                        />
                      </div>
                    </section>

                    {regenMode !== 'all' && (
                      <section className="prototype-regen-section">
                        <div className="prototype-regen-section-head">
                          <span className="prototype-regen-section-title">{t('prototypePage.regenTargetLabel')}</span>
                        </div>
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
                      </section>
                    )}

                    <section className="prototype-regen-section">
                      <div className="prototype-regen-section-head">
                        <span className="prototype-regen-section-title">{t('prototypePage.regenLibrariesLabel')}</span>
                        <button
                          type="button"
                          className="prototype-regen-expand"
                          data-testid="prototype-regen-library-expand"
                          onClick={() => { setLibrariesExpanded(current => !current) }}
                        >
                          {showAllLibraries
                            ? t('prototypePage.regenLibraryCollapse')
                            : t('prototypePage.regenLibraryExpand', { count: libraryState.libraries.length })}
                        </button>
                      </div>
                      <div className="prototype-regen-lib-grid">
                        {visibleLibraries.map((library) => {
                          const isRecommended = library.id === biasRule.recommendedLibraryId
                          const isAvoid = biasRule.avoidLibraryIds.includes(library.id)
                          const selected = library.id === modalLibraryId
                          return (
                            <button
                              key={library.id}
                              type="button"
                              className="prototype-regen-lib-card"
                              data-selected={selected ? 'true' : 'false'}
                              data-avoid={isAvoid ? 'true' : 'false'}
                              aria-pressed={selected}
                              data-testid={`prototype-regen-library-card-${library.id}`}
                              onClick={() => {
                                if (modalPortal === 'user') setUserLibraryId(library.id)
                                else setAdminLibraryId(library.id)
                              }}
                            >
                              <span className="prototype-regen-lib-name">{resolveLibraryCopy(library, t).name}</span>
                              {isRecommended && (
                                <span className="prototype-regen-lib-badge prototype-regen-lib-badge-rec">
                                  {t('prototypePage.regenLibraryRecommended')}
                                </span>
                              )}
                              {isAvoid && (
                                <span className="prototype-regen-lib-badge prototype-regen-lib-badge-avoid">
                                  {t('prototypePage.regenLibraryAvoid')}
                                </span>
                              )}
                              <span className="prototype-regen-lib-dots" aria-hidden="true">
                                {librarySwatches(library).map((color, index) => (
                                  <span key={index} className="prototype-regen-lib-dot" style={{ background: color }} />
                                ))}
                              </span>
                            </button>
                          )
                        })}
                      </div>
                    </section>

                    {modalMismatch !== null && (
                      <div className="prototype-regen-mismatch" data-testid="prototype-regen-mismatch">
                        <span>{mismatchText}</span>
                        <button
                          type="button"
                          className="prototype-regen-mismatch-fix"
                          data-testid="prototype-regen-mismatch-fix"
                          onClick={() => {
                            if (modalPortal === 'user') setUserLibraryId(modalMismatch.recommendedLibraryId)
                            else setAdminLibraryId(modalMismatch.recommendedLibraryId)
                          }}
                        >
                          {t('prototypePage.regenUseRecommended')}
                        </button>
                      </div>
                    )}

                    <TextArea
                      className="prototype-regen-note"
                      data-testid="prototype-regen-extra"
                      value={mergedNote}
                      aria-label={t('prototypePage.regenExtraLabel')}
                      placeholder={t('prototypePage.regenNotePlaceholder')}
                      onChange={(event) => { setMergedNote(event.target.value) }}
                    />

                    {activeRequirements.length === 0 && (
                      <p className="problem" data-testid="prototype-regen-no-requirements">{t('prototypePage.regenNoRequirements')}</p>
                    )}
                  </div>

                  <aside className="prototype-regen-right">
                    <iframe
                      title={t('prototypePage.regenPreviewAria')}
                      className="prototype-regen-preview-frame"
                      data-testid="prototype-regen-preview"
                      data-library={selectedLibrary.id}
                      data-preview-theme={previewTheme}
                      srcDoc={buildMiniSpecimenPreviewHtml(selectedLibrary, previewTheme)}
                    />
                  </aside>
                </div>
              </Modal.Body>
              <Modal.Footer className="prototype-regen-foot">
                <div className="prototype-regen-foot-notes">
                  <p className="prototype-regen-summary" data-testid="prototype-regen-summary">
                    {t('prototypePage.regenSummaryPrefix')}{summaryParts.join(' + ')}
                  </p>
                  {selectedTemplate !== undefined && (
                    <p className="prototype-regen-template-footnote" data-testid="prototype-regen-template-note">
                      {t('protoTpl.footerNote')}
                    </p>
                  )}
                </div>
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
                      || (regenMode === 'all' ? activeRequirements.length === 0 : selectedTargetRequirement === undefined)
                    }
                    onPress={() => { void confirmRegenerate() }}
                  >
                    {submittingRegen ? t('prototypePage.regenSubmitting') : t('prototypePage.regenSubmit')}
                  </Button>
                </div>
              </Modal.Footer>
            </Modal.Dialog>
          </Modal.Container>
        </Modal.Backdrop>
      </Modal.Root>

      <Modal.Root state={saveTemplateOverlay}>
        <Modal.Backdrop isDismissable={!saveTemplateBusy} variant="transparent" className="glass-modal-backdrop">
          <Modal.Container placement="center" size="lg" className="glass-modal">
            <Modal.Dialog className="glass-modal-panel proto-lib-modal-panel" data-testid="prototype-save-template-modal">
              <Modal.Header>
                <Modal.Heading>{t('protoTpl.saveTitle')}</Modal.Heading>
                <Modal.CloseTrigger data-testid="prototype-save-template-close" aria-label={t('protoTpl.saveClose')} />
              </Modal.Header>
              <Modal.Body>
                <div className="proto-lib-form">
                  <label className="proto-lib-field">
                    <span>{t('protoTpl.saveName')}</span>
                    <input
                      className="proto-lib-input"
                      data-testid="prototype-save-template-name"
                      value={saveTemplateForm.name}
                      placeholder={t('protoTpl.saveNamePlaceholder')}
                      onChange={(event) => {
                        setSaveTemplateForm(current => ({ ...current, name: event.target.value }))
                      }}
                    />
                  </label>

                  <div className="proto-lib-form-grid">
                    <label className="proto-lib-field">
                      <span>{t('protoTpl.saveCategory')}</span>
                      <select
                        className="proto-lib-input"
                        data-testid="prototype-save-template-category"
                        value={saveTemplateForm.category}
                        onChange={(event) => {
                          const value = event.target.value
                          const category = TEMPLATE_INDUSTRY_CATEGORIES
                            .find(item => item.id === value)?.id ?? 'productivity'
                          setSaveTemplateForm(current => ({ ...current, category }))
                        }}
                      >
                        {TEMPLATE_INDUSTRY_CATEGORIES.map(item => (
                          <option key={item.id} value={item.id}>{t(item.labelKey)}</option>
                        ))}
                      </select>
                    </label>
                    <div className="proto-lib-field">
                      <span>{t('protoTpl.savePortal')}</span>
                      <span className="prototype-save-template-portal" data-testid="prototype-save-template-portal">
                        {t('protoTpl.savePortalAuto', { portal: t(templatePortalLabelKey(saveTemplatePortal)) })}
                      </span>
                    </div>
                  </div>

                  {saveTemplateForm.category === 'custom' && (
                    <label className="proto-lib-field">
                      <span>{t('protoTpl.saveCustomCategory')}</span>
                      <input
                        className="proto-lib-input"
                        data-testid="prototype-save-template-custom-category"
                        value={saveTemplateForm.customCategoryLabel}
                        placeholder={t('protoTpl.saveCustomCategoryPlaceholder')}
                        onChange={(event) => {
                          setSaveTemplateForm(current => ({ ...current, customCategoryLabel: event.target.value }))
                        }}
                      />
                    </label>
                  )}

                  <label className="proto-lib-field">
                    <span>{t('protoTpl.saveSummary')}</span>
                    <textarea
                      className="proto-lib-textarea"
                      rows={2}
                      data-testid="prototype-save-template-summary"
                      value={saveTemplateForm.summary}
                      placeholder={t('protoTpl.saveSummaryPlaceholder')}
                      onChange={(event) => {
                        setSaveTemplateForm(current => ({ ...current, summary: event.target.value }))
                      }}
                    />
                  </label>

                  <label className="proto-lib-field">
                    <span>{t('protoTpl.saveGuide')}</span>
                    <textarea
                      className="proto-lib-textarea"
                      rows={3}
                      data-testid="prototype-save-template-guide"
                      value={saveTemplateForm.designGuide}
                      placeholder={t('protoTpl.saveGuidePlaceholder')}
                      onChange={(event) => {
                        setSaveTemplateForm(current => ({ ...current, designGuide: event.target.value }))
                      }}
                    />
                  </label>

                  <div className="prototype-save-template-pack" data-testid="prototype-save-template-pack">
                    <span className="proto-tpl-pack-title">{t('protoTpl.savePackTitle')}</span>
                    <label className="proto-tpl-pack-row">
                      <span>{t('protoTpl.savePackPages')}</span>
                      <input type="checkbox" checked disabled readOnly />
                    </label>
                    <label className="proto-tpl-pack-row">
                      <span>
                        {t('protoTpl.savePackLibrary', {
                          library: libraryName(saveTemplatePortal === 'desktop' ? adminLibraryId : userLibraryId),
                        })}
                      </span>
                      <input
                        type="checkbox"
                        data-testid="prototype-save-template-bind-library"
                        checked={saveTemplateForm.bindLibrary}
                        onChange={(event) => {
                          const bindLibrary = event.target.checked
                          setSaveTemplateForm(current => ({ ...current, bindLibrary }))
                        }}
                      />
                    </label>
                    <label className="proto-tpl-pack-row">
                      <span>
                        {t('protoTpl.savePackRequirements')}
                        <em>{t('protoTpl.savePackRequirementsHint')}</em>
                      </span>
                      <input
                        type="checkbox"
                        data-testid="prototype-save-template-requirements"
                        checked={saveTemplateForm.includeRequirements}
                        onChange={(event) => {
                          const includeRequirements = event.target.checked
                          setSaveTemplateForm(current => ({ ...current, includeRequirements }))
                        }}
                      />
                    </label>
                  </div>

                  {saveTemplateFallback && (
                    <p className="detail-note" data-testid="prototype-save-template-fallback">
                      {t('protoTpl.saveFallbackPages')}
                    </p>
                  )}
                  {saveTemplateError !== null && (
                    <p className="problem" data-testid="prototype-save-template-error">{saveTemplateError}</p>
                  )}
                  <div className="proto-lib-modal-actions">
                    <Button
                      size="sm"
                      variant="secondary"
                      data-testid="prototype-save-template-cancel"
                      onPress={() => { setSaveTemplateOpen(false) }}
                    >
                      {t('protoTpl.cancel')}
                    </Button>
                    <Button
                      size="sm"
                      variant="primary"
                      data-testid="prototype-save-template-submit"
                      isDisabled={saveTemplateBusy}
                      onPress={saveCurrentPrototype}
                    >
                      {t('protoTpl.saveSubmit')}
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
          : [withFailureActions(prototypeRegenCardView({
            sessionId: opCard.sessionId,
            status: opCard.status,
            minimized: opCard.minimized,
            isDual: opCard.isDual,
            t,
            ...(opCard.portalStep === undefined ? {} : { portalStep: opCard.portalStep }),
            ...(opCard.phase === undefined ? {} : { phase: opCard.phase }),
            ...(opCard.planProgress === undefined ? {} : { planProgress: opCard.planProgress }),
            ...(planStartedAtRef.current === null ? {} : { planStartedAt: planStartedAtRef.current }),
            ...(cardRunIdRef.current === null ? {} : { runId: cardRunIdRef.current }),
            ...(liveFeeds[opCard.sessionId] === undefined ? {} : { liveFeed: liveFeeds[opCard.sessionId] }),
          }))]}
        {...(props.onOpenHistory === undefined ? {} : { onOpenHistory: props.onOpenHistory })}
        onToggleMinimize={(key) => {
          setOpCard(current => current !== null && prototypeRegenCardKey(current.sessionId) === key
            ? { ...current, minimized: !current.minimized }
            : current)
        }}
        onOpenSession={(sessionId) => { props.onOpenSession?.(sessionId) }}
        onClose={(key) => {
          setOpCard(current => current !== null && prototypeRegenCardKey(current.sessionId) === key ? null : current)
          if (opCard !== null && prototypeRegenCardKey(opCard.sessionId) === key) cardRunIdRef.current = null
        }}
        t={t}
      />
    </section>
  )
}
