/**
 * 视觉审计状态机：把「体检 → 自动追修 → 收束/残留」的时序收敛成显式拓扑。
 * 组件只发事件并按快照渲染，自愈额度与单调请求计数都由这里裁决。
 */

import type { PrototypeVisualAuditIssue } from '@maniu/desktop/contract'
import { assign, setup } from 'xstate'

/**
 * 视觉审计上下文：问题列表与自愈事实只在这里保存。
 */
export interface VisualAuditContext {
  /** 最近一次体检的问题；`fixed` 时保留供「查看根因」展开。 */
  readonly issues: readonly PrototypeVisualAuditIssue[]
  /** 问题根因面板是否展开。 */
  readonly detailOpen: boolean
  /** 本回合是否已经用掉那一次自动追修。 */
  readonly autoHealUsed: boolean
  /** 自动追修回合是否还在跑；回合结束时据此区分普通与自愈收尾。 */
  readonly healTurnPending: boolean
  /** 单调追修计数：组件只在它变化时发出一次自动追修。 */
  readonly autoHealRequestSeq: number
}

/**
 * 视觉审计事件：宿主体检结果与组件侧发送回执都走这里。
 */
export type VisualAuditEvent =
  | { readonly type: 'RESET' }
  | { readonly type: 'AUDIT_CLEAN' }
  | { readonly type: 'AUDIT_FOUND'; readonly issues: readonly PrototypeVisualAuditIssue[] }
  | { readonly type: 'HEAL_SEND_FAILED' }
  | { readonly type: 'TOGGLE_DETAIL' }

/**
 * 造一份干净上下文；复位时复用它但保留单调计数。
 * @returns 初始的视觉审计上下文。
 */
function emptyContext(): VisualAuditContext {
  return {
    issues: [],
    detailOpen: false,
    autoHealUsed: false,
    healTurnPending: false,
    autoHealRequestSeq: 0,
  }
}

/**
 * 视觉审计状态机：`idle` 静默、`fixing` 追修中、`fixed` 已修好、`residual` 留有残留。
 */
export const visualAuditMachine = setup({
  types: {
    context: {} as VisualAuditContext,
    events: {} as VisualAuditEvent,
  },
  guards: {
    healPending: ({ context }) => context.healTurnPending,
    healAvailable: ({ context }) => !context.autoHealUsed,
  },
  actions: {
    resetAudit: assign(({ context }) => ({
      ...emptyContext(),
      autoHealRequestSeq: context.autoHealRequestSeq,
    })),
    toggleDetail: assign(({ context }) => ({ detailOpen: !context.detailOpen })),
    markFixed: assign(() => ({ healTurnPending: false, detailOpen: false })),
    cleanIdle: assign(() => ({ issues: [], healTurnPending: false })),
    beginHeal: assign(({ context, event }) => ({
      issues: event.type === 'AUDIT_FOUND' ? event.issues : context.issues,
      detailOpen: false,
      autoHealUsed: true,
      healTurnPending: true,
      autoHealRequestSeq: context.autoHealRequestSeq + 1,
    })),
    markResidual: assign(({ context, event }) => ({
      issues: event.type === 'AUDIT_FOUND' ? event.issues : context.issues,
      healTurnPending: false,
    })),
    sendFailed: assign(() => ({ healTurnPending: false })),
  },
}).createMachine({
  id: 'visualAudit',
  initial: 'idle',
  context: emptyContext,
  on: {
    RESET: { target: '.idle', actions: 'resetAudit' },
    TOGGLE_DETAIL: { actions: 'toggleDetail' },
    HEAL_SEND_FAILED: { target: '.residual', actions: 'sendFailed' },
    AUDIT_CLEAN: [
      { guard: 'healPending', target: '.fixed', actions: 'markFixed' },
      { target: '.idle', actions: 'cleanIdle' },
    ],
    AUDIT_FOUND: [
      { guard: 'healAvailable', target: '.fixing', actions: 'beginHeal' },
      { target: '.residual', actions: 'markResidual' },
    ],
  },
  states: {
    idle: {},
    fixing: {},
    fixed: {},
    residual: {},
  },
})
