/** 视觉审计状态机的回合契约：额度、收尾、残留、发送失败与复位后重新自愈。 */

import { describe, expect, it } from 'vitest'
import { createActor } from 'xstate'
import type { PrototypeVisualAuditIssue } from '@maniu/desktop/contract'
import { visualAuditMachine } from '../src/prototype-studio/visual-audit-machine.ts'

/** 一条体检问题；本文件只关心状态拓扑，取值固定即可。 */
const ISSUE: PrototypeVisualAuditIssue = {
  kind: 'low-contrast',
  message: '文字对比度不足',
  domPath: 'body>div>button',
}

/** 另一条问题，用来验证残留态会更新问题列表。 */
const RESIDUAL_ISSUE: PrototypeVisualAuditIssue = {
  ...ISSUE,
  kind: 'overflow',
  message: '内容横向溢出',
}

describe('视觉审计状态机', () => {
  it('首次发现异常进入 fixing，记下问题并只申请一次自动追修', () => {
    const actor = createActor(visualAuditMachine).start()
    actor.send({ type: 'AUDIT_FOUND', issues: [ISSUE] })

    const snapshot = actor.getSnapshot()
    expect(snapshot.value).toBe('fixing')
    expect(snapshot.context.issues).toEqual([ISSUE])
    expect(snapshot.context.autoHealUsed).toBe(true)
    expect(snapshot.context.healTurnPending).toBe(true)
    expect(snapshot.context.autoHealRequestSeq).toBe(1)
  })

  it('追修回合干净收尾转 fixed，保留修前问题供展开', () => {
    const actor = createActor(visualAuditMachine).start()
    actor.send({ type: 'AUDIT_FOUND', issues: [ISSUE] })
    actor.send({ type: 'AUDIT_CLEAN' })

    const snapshot = actor.getSnapshot()
    expect(snapshot.value).toBe('fixed')
    expect(snapshot.context.issues).toEqual([ISSUE])
    expect(snapshot.context.healTurnPending).toBe(false)
    expect(snapshot.context.autoHealRequestSeq).toBe(1)
  })

  it('再次发现异常转 residual，不再申请追修', () => {
    const actor = createActor(visualAuditMachine).start()
    actor.send({ type: 'AUDIT_FOUND', issues: [ISSUE] })
    actor.send({ type: 'AUDIT_CLEAN' })
    actor.send({ type: 'AUDIT_FOUND', issues: [RESIDUAL_ISSUE] })

    const snapshot = actor.getSnapshot()
    expect(snapshot.value).toBe('residual')
    expect(snapshot.context.issues).toEqual([RESIDUAL_ISSUE])
    expect(snapshot.context.healTurnPending).toBe(false)
    expect(snapshot.context.autoHealRequestSeq).toBe(1)
  })

  it('fixing 中发送失败转 residual', () => {
    const actor = createActor(visualAuditMachine).start()
    actor.send({ type: 'AUDIT_FOUND', issues: [ISSUE] })
    actor.send({ type: 'HEAL_SEND_FAILED' })

    const snapshot = actor.getSnapshot()
    expect(snapshot.value).toBe('residual')
    expect(snapshot.context.issues).toEqual([ISSUE])
    expect(snapshot.context.healTurnPending).toBe(false)
    expect(snapshot.context.autoHealRequestSeq).toBe(1)
  })

  it('任意状态 RESET 清空上下文回 idle，之后仍能再获一次自愈', () => {
    const reach = (state: 'idle' | 'fixing' | 'fixed' | 'residual') => {
      const actor = createActor(visualAuditMachine).start()
      if (state === 'idle') return actor
      actor.send({ type: 'AUDIT_FOUND', issues: [ISSUE] })
      if (state === 'fixing') return actor
      actor.send({ type: 'AUDIT_CLEAN' })
      if (state === 'fixed') return actor
      actor.send({ type: 'AUDIT_FOUND', issues: [RESIDUAL_ISSUE] })
      return actor
    }

    for (const state of ['idle', 'fixing', 'fixed', 'residual'] as const) {
      const actor = reach(state)
      actor.send({ type: 'TOGGLE_DETAIL' })
      const seq = actor.getSnapshot().context.autoHealRequestSeq
      actor.send({ type: 'RESET' })

      const reset = actor.getSnapshot()
      expect(reset.value).toBe('idle')
      expect(reset.context.issues).toEqual([])
      expect(reset.context.detailOpen).toBe(false)
      expect(reset.context.autoHealUsed).toBe(false)
      expect(reset.context.healTurnPending).toBe(false)
      expect(reset.context.autoHealRequestSeq).toBe(seq)

      actor.send({ type: 'AUDIT_FOUND', issues: [ISSUE] })
      const healed = actor.getSnapshot()
      expect(healed.value).toBe('fixing')
      expect(healed.context.autoHealUsed).toBe(true)
      expect(healed.context.autoHealRequestSeq).toBe(seq + 1)
    }
  })
})
