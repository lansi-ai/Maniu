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

/** 构造一张原型生成浮卡所需的事实。 */
export interface PrototypeRegenCardInput {
  readonly sessionId: string
  readonly status: OperationStatus
  readonly minimized: boolean
  readonly t: Translate
  readonly liveFeed?: OpLiveFeed | undefined
  /** 本次生成是否覆盖用户端与管理端两端；双端产出更长，进度估算按双端目标字符数收敛。 */
  readonly isDual?: boolean | undefined
  /** 拆分生成时的当前端；双端顺序生成时卡片显示「生成用户端 (1/2)」。 */
  readonly portalStep?: PrototypeRegenPortalStep | undefined
}

/** 只读工具：说明还在了解需求与设计系统，原型尚未开始绘制。 */
const READ_ONLY_TOOLS: readonly string[] = ['file_read', 'file_list', 'spec_query', 'task_read']

/** 写原型与暂存工具：产出已成形，进入检查与预览准备。 */
const PROTOTYPE_WRITE_TOOLS: readonly string[] = ['prototype_stage', 'prototype_draft', 'prototype_patch']

/** 单端产出的典型字符数；用于让进度随流式内容平滑逼近上界。 */
const SINGLE_PORTAL_TARGET_CHARS = 18_000

/** 双端产出的典型字符数；比单端长，曲线同时长下推进得更慢。 */
const DUAL_PORTAL_TARGET_CHARS = 32_000

/** 绘制阶段的进度区间：不会低于 18，也不会在完成前越过 92。 */
const DRAW_PROGRESS_FLOOR = 18
const DRAW_PROGRESS_CEILING = 92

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

/** 当前进度落在第几步：0 理解需求与风格，1 绘制交互原型，2 检查并准备预览。 */
function currentStepIndex(liveFeed: OpLiveFeed | undefined): 0 | 1 | 2 {
  if (liveFeed === undefined) return 0
  switch (liveFeed.phase) {
    case 'streaming':
    case 'tool-streaming':
      return 1
    case 'tool-running':
      return isPrototypeWriteTool(liveFeed.toolName) ? 2 : 0
    case 'connecting':
    case 'thinking':
    case 'retrying':
    case 'auto-continuing':
    case 'idle':
      return 0
  }
}

/** 三步状态：已确定的步骤为 done，当前步骤按运行或失败落态，之后保持 pending。 */
function stepStates(status: OperationStatus, liveFeed: OpLiveFeed | undefined): readonly OperationStepState[] {
  const current = status === 'done' ? 2 : currentStepIndex(liveFeed)
  const currentState: OperationStepState = status === 'done'
    ? 'done'
    : status === 'failed' ? 'failed' : 'active'
  return [0, 1, 2].map((index): OperationStepState => {
    if (index < current) return 'done'
    return index === current ? currentState : 'pending'
  })
}

/**
 * 进度百分比估算：把实时阶段折算成单调、有界的百分比，卡片进度条与状态文本共用。
 *
 * 绘制阶段以流式字符数走指数曲线逼近上界；失败时保留当前估计值，不跳回零。
 * @param status - 浮卡状态。
 * @param liveFeed - 实时过程快照；缺省时按刚发起处理。
 * @param isDual - 是否双端生成；双端按更长的目标字符数收敛。
 * @returns 0 到 100 之间的整数百分比。
 */
export function estimatePrototypeProgress(
  status: OperationStatus,
  liveFeed: OpLiveFeed | undefined,
  isDual = false,
): number {
  if (status === 'done') return 100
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

/** 状态文本：按当前步骤给人话进度，不暴露工具名、字符数或内部路径。 */
function statusTextOf(
  status: OperationStatus,
  step: 0 | 1 | 2,
  percent: number,
  t: Translate,
  portalStep: PrototypeRegenPortalStep | undefined,
): string {
  if (status === 'done') return t('prototype.opCardDone')
  if (status === 'failed') return t('prototype.opCardFailed')
  if (portalStep !== undefined) {
    return t('prototype.opCardPortalStep', {
      portal: t(portalStep.portal === 'admin' ? 'prototype.opCardPortalAdmin' : 'prototype.opCardPortalUser'),
      index: portalStep.index,
      total: portalStep.total,
      percent,
    })
  }
  if (step === 0) return t('prototype.opCardStepUnderstand')
  if (step === 1) return t('prototype.opCardStepDraw', { percent })
  return t('prototype.opCardStepPreview')
}

/**
 * 把生成会话的进度映射成统一浮卡：标题、岗位、三步清单、实时过程与对话入口。
 * @param input - 会话标识、运行状态、最小化态、取词函数、实时过程快照、端数与拆分端序号。
 * @returns 可直接交给 OperationCards 的卡片事实。
 */
export function prototypeRegenCardView(input: PrototypeRegenCardInput): OperationCardView {
  const { sessionId, status, minimized, t, liveFeed } = input
  const isDual = input.isDual === true
  const labels = [
    t('prototype.opStepStarted'),
    t('prototype.opStepWriting'),
    t('prototype.opStepStaged'),
  ]
  const states = stepStates(status, liveFeed)
  const steps: readonly OperationStep[] = labels.map((label, index) => ({
    label,
    state: states[index] ?? 'pending',
  }))
  const progressPercent = estimatePrototypeProgress(status, liveFeed, isDual)
  const step = status === 'done' ? 2 : currentStepIndex(liveFeed)
  const personName = BUILTIN_PERSON_INFO['maniu-prototype']?.person
  return {
    key: prototypeRegenCardKey(sessionId),
    title: t('prototype.opCardTitle'),
    roleLabel: t('op.roleName.prototype'),
    ...(personName === undefined ? {} : { personName }),
    sourceLabel: t('prototype.opCardSource'),
    status,
    statusText: statusTextOf(status, step, progressPercent, t, input.portalStep),
    steps,
    progressPercent,
    sessionId,
    minimized,
    ...(liveFeed === undefined ? {} : { liveFeed }),
  }
}
