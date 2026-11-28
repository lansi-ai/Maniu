/** 原型重新生成的悬浮任务卡：把生成会话映射成统一浮卡事实，供原型页与需求详情共用。 */

import type { OpLiveFeed } from '../shell/op-live-feed.ts'
import type { OperationCardView, OperationStatus, OperationStep, OperationStepState } from '../shell/operation-cards.tsx'
import { BUILTIN_PERSON_INFO } from '../shell/session-groups.ts'
import type { Translate } from '../locale.ts'

/** 双端拆分生成时的一端进度：第几段、共几段。 */
export interface PrototypeRegenPortalStep {
  readonly portal: 'user' | 'admin'
  readonly index: number
  readonly total: number
}

/** 生成阶段：先梳理功能清单，再绘制界面，最后检查完整度并准备预览。 */
export type PrototypeRegenPhase = 'blueprint' | 'building' | 'finalizing'

/** 构造一张原型生成浮卡所需的事实。 */
export interface PrototypeRegenCardInput {
  readonly sessionId: string
  readonly status: OperationStatus
  readonly minimized: boolean
  readonly t: Translate
  readonly liveFeed?: OpLiveFeed | undefined
  /** 本次生成是否覆盖用户端与管理端两端；双端产出更长，进度估算按双端目标字符数收敛。 */
  readonly isDual?: boolean | undefined
  /** 拆分生成时的当前端；双端顺序生成时卡片显示「绘制用户端（1/2）」。 */
  readonly portalStep?: PrototypeRegenPortalStep | undefined
  /** 当前阶段；缺省时保持旧的三步清单，兼容需求详情的单需求生成。 */
  readonly phase?: PrototypeRegenPhase | undefined
}

/** 只读工具：说明还在了解需求与设计系统，原型尚未开始绘制。 */
const READ_ONLY_TOOLS: readonly string[] = ['file_read', 'file_list', 'spec_query', 'task_read']

/** 写原型与暂存工具：产出已成形，进入检查与预览准备。 */
const PROTOTYPE_WRITE_TOOLS: readonly string[] = ['prototype_stage', 'prototype_stage_chunk', 'prototype_draft', 'prototype_patch']

/** 单端产出的典型字符数；用于让进度随流式内容平滑逼近上界。 */
const SINGLE_PORTAL_TARGET_CHARS = 18_000

/** 双端产出的典型字符数；比单端长，曲线同时长下推进得更慢。 */
const DUAL_PORTAL_TARGET_CHARS = 32_000

/** 绘制阶段的进度区间：不会低于 18，也不会在完成前越过 92。 */
const DRAW_PROGRESS_FLOOR = 18
const DRAW_PROGRESS_CEILING = 92

/** 蓝图梳理与收尾检查的固定进度；蓝图沿用起始值，避免切到绘制时进度回退。 */
const BLUEPRINT_PROGRESS = 8
const FINALIZE_PROGRESS = 96

/**
 * 同一生成会话的固定卡片键；重复发起会换新会话，因此不会复用旧卡。
 * @param sessionId - 生成会话标识。
 * @returns 浮卡键。
 */
export function prototypeRegenCardKey(sessionId: string): string {
  return `prototype-regen:${sessionId}`
}

function isReadOnlyTool(toolName: string | undefined): boolean {
  return toolName !== undefined && READ_ONLY_TOOLS.includes(toolName)
}

function isPrototypeWriteTool(toolName: string | undefined): boolean {
  return toolName !== undefined && PROTOTYPE_WRITE_TOOLS.includes(toolName)
}

/**
 * 当前进度落在第几步：0 梳理功能清单，1 绘制交互原型，2 检查功能完整度，3 准备预览。
 * @param liveFeed - 实时过程快照；缺省时按刚发起处理。
 * @param phase - 当前阶段；缺省按绘制处理。
 * @returns 当前步骤下标。
 */
function currentStepIndex(
  liveFeed: OpLiveFeed | undefined,
  phase: PrototypeRegenPhase | undefined,
): 0 | 1 | 2 | 3 {
  if (phase === 'blueprint') return 0
  if (phase === 'finalizing') return 2
  const drawing = phase === 'building' ? 1 : 0
  if (liveFeed === undefined) return drawing
  switch (liveFeed.phase) {
    case 'streaming':
    case 'tool-streaming':
      return 1
    case 'tool-running':
      return isPrototypeWriteTool(liveFeed.toolName) ? 2 : drawing
    case 'connecting':
    case 'thinking':
    case 'retrying':
    case 'auto-continuing':
    case 'idle':
      return drawing
  }
}

/**
 * 四步状态：已确定的步骤为 done，当前步骤按运行或失败落态，之后保持 pending。
 * 未传阶段时保持旧的三步清单，需求详情单需求生成仍按旧节奏展示。
 * @param status - 浮卡状态。
 * @param liveFeed - 实时过程快照。
 * @param phase - 当前阶段；缺省为旧调用。
 * @returns 每一步的状态。
 */
function stepStatesOf(
  status: OperationStatus,
  liveFeed: OpLiveFeed | undefined,
  phase: PrototypeRegenPhase | undefined,
): readonly OperationStepState[] {
  const last = phase === undefined ? 2 : 3
  const current = status === 'done' ? last : currentStepIndex(liveFeed, phase)
  const currentState: OperationStepState = status === 'done'
    ? 'done'
    : status === 'failed' ? 'failed' : 'active'
  return Array.from({ length: last + 1 }, (_unused, index): OperationStepState => {
    if (index < current) return 'done'
    return index === current ? currentState : 'pending'
  })
}

/**
 * 进度百分比估算：把实时阶段折算成单调、有界的百分比，卡片进度条与状态文本共用。
 *
 * 蓝图梳理与收尾检查给固定值；绘制阶段以流式字符数走指数曲线逼近上界；
 * 失败时保留当前估计值，不跳回零。
 * @param status - 浮卡状态。
 * @param liveFeed - 实时过程快照；缺省时按刚发起处理。
 * @param isDual - 是否双端生成；双端按更长的目标字符数收敛。
 * @param phase - 当前阶段；缺省按绘制界面处理。
 * @returns 0 到 100 之间的整数百分比。
 */
export function estimatePrototypeProgress(
  status: OperationStatus,
  liveFeed: OpLiveFeed | undefined,
  isDual = false,
  phase?: PrototypeRegenPhase,
): number {
  if (status === 'done') return 100
  if (phase === 'blueprint') return BLUEPRINT_PROGRESS
  if (phase === 'finalizing') return FINALIZE_PROGRESS
  if (liveFeed === undefined) return 8
  switch (liveFeed.phase) {
    case 'streaming':
    case 'tool-streaming': {
      const target = isDual ? DUAL_PORTAL_TARGET_CHARS : SINGLE_PORTAL_TARGET_CHARS
      const chars = liveFeed.toolChars ?? 0
      const ratio = 1 - Math.exp(-chars / target)
      const estimate = Math.round(DRAW_PROGRESS_FLOOR + (DRAW_PROGRESS_CEILING - DRAW_PROGRESS_FLOOR) * ratio)
      return Math.min(DRAW_PROGRESS_CEILING, Math.max(DRAW_PROGRESS_FLOOR, estimate))
    }
    case 'tool-running':
      if (isPrototypeWriteTool(liveFeed.toolName)) return 95
      return isReadOnlyTool(liveFeed.toolName) ? 15 : 8
    case 'connecting':
    case 'thinking':
    case 'retrying':
    case 'auto-continuing':
    case 'idle':
      return 8
  }
}

/**
 * 状态文本：按当前阶段给人话进度，不暴露工具名、字符数或内部路径。
 * @param status - 浮卡状态。
 * @param step - 当前步骤下标。
 * @param percent - 当前百分比。
 * @param t - 取词函数。
 * @param portalStep - 拆分生成时的当前端序号；可选。
 * @param phase - 当前阶段；缺省按旧调用处理。
 * @returns 可直接展示的状态文本。
 */
function statusTextOf(
  status: OperationStatus,
  step: 0 | 1 | 2 | 3,
  percent: number,
  t: Translate,
  portalStep: PrototypeRegenPortalStep | undefined,
  phase: PrototypeRegenPhase | undefined,
): string {
  if (status === 'done') return t('prototype.opCardDone')
  if (status === 'failed') return t('prototype.opCardFailed')
  if (phase === undefined) {
    if (step === 0) return t('prototype.opCardStepUnderstand')
    return step === 1 ? t('prototype.opCardStepDraw', { percent }) : t('prototype.opCardStepPreview')
  }
  if (phase === 'blueprint') return t('prototype.opCardBlueprint')
  if (phase === 'finalizing') return t('prototype.opCardFinalize')
  if (portalStep !== undefined) {
    return t('prototype.opCardPortalStep', {
      portal: t(portalStep.portal === 'admin' ? 'prototype.opCardPortalAdmin' : 'prototype.opCardPortalUser'),
      index: portalStep.index,
      total: portalStep.total,
      percent,
    })
  }
  if (step === 1) return t('prototype.opCardStepDraw', { percent })
  if (step === 2) return t('prototype.opCardFinalize')
  return t('prototype.opCardStepPreview')
}

/**
 * 把生成会话的进度映射成统一浮卡：标题、岗位、四步清单、实时过程与对话入口。
 * @param input - 会话标识、运行状态、最小化态、取词函数、实时过程快照、端数、拆分端序号与阶段。
 * @returns 可直接交给 OperationCards 的卡片事实。
 */
export function prototypeRegenCardView(input: PrototypeRegenCardInput): OperationCardView {
  const { sessionId, status, minimized, t, liveFeed } = input
  const isDual = input.isDual === true
  // 有分端进度就是分片生成：未显式给阶段时按绘制界面处理；都没有才走旧三步清单。
  const phase = input.phase ?? (input.portalStep === undefined ? undefined : 'building')
  const labels = phase === undefined
    ? [t('prototype.opStepStarted'), t('prototype.opStepWriting'), t('prototype.opStepStaged')]
    : [
      t('prototype.opStepBlueprint'),
      t('prototype.opStepWriting'),
      t('prototype.opStepCheck'),
      t('prototype.opStepPreview'),
    ]
  const states = stepStatesOf(status, liveFeed, phase)
  const steps: readonly OperationStep[] = labels.map((label, index) => ({
    label,
    state: states[index] ?? 'pending',
  }))
  const progressPercent = estimatePrototypeProgress(status, liveFeed, isDual, phase)
  const step = status === 'done' ? (phase === undefined ? 2 : 3) : currentStepIndex(liveFeed, phase)
  const personName = BUILTIN_PERSON_INFO['maniu-prototype']?.person
  return {
    key: prototypeRegenCardKey(sessionId),
    title: t('prototype.opCardTitle'),
    roleLabel: t('op.roleName.prototype'),
    ...(personName === undefined ? {} : { personName }),
    sourceLabel: t('prototype.opCardSource'),
    status,
    statusText: statusTextOf(status, step, progressPercent, t, input.portalStep, phase),
    steps,
    progressPercent,
    sessionId,
    minimized,
    ...(liveFeed === undefined ? {} : { liveFeed }),
  }
}
