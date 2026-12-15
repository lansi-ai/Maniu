/**
 * `maniu/scripts/verify-client-state-ratchet.mjs` 的单测：用构造源码覆盖水位计数、
 * 待答交互与会话广播的白名单收口，以及 ceilings 覆盖。
 */

import { describe, expect, it } from 'vitest'

import {
  PENDING_STORE_WHITELIST,
  SESSION_STORE_WHITELIST,
  checkClientStateRatchet,
  type ClientStateRatchetFile,
} from '../../../../maniu/scripts/verify-client-state-ratchet.mjs'

const file = (path: string, text: string): ClientStateRatchetFile => ({ path, text })

const repeat = (snippet: string, times: number): string =>
  Array.from({ length: times }, () => snippet).join('\n')

describe('checkClientStateRatchet', () => {
  it.each(["call('session', 'modelCatalog', {})", 'invoke("models",\n "catalog", {})', "post('models/catalog')"])(
    '拒绝业务层直接请求引擎目录 %s',
    (text) => {
      expect(checkClientStateRatchet([file('screen.ts', text)]).ok).toBe(false)
      expect(checkClientStateRatchet([file('screen.ts', 'listModels(call)')]).ok).toBe(true)
    },
  )

  it('合法输入：计数正确且白名单文件放行订阅调用', () => {
    const result = checkClientStateRatchet([
      file('packages/maniu/client/src/state/pending-store.ts', 'bridge.onPendingInteractions(() => {})'),
      file('packages/maniu/client/src/state/sessions-store.ts', 'bridge.onSessionsChanged(() => {})'),
      file('packages/maniu/client/src/panel.tsx', 'useEffect(() => {})\nuseRef(null)\nuseEffect(() => {})'),
    ])

    expect(result.ok).toBe(true)
    expect(result.errors).toEqual([])
    expect(result.counts).toEqual({ useEffect: 2, useRef: 1 })
  })

  it('useEffect 超过上限时报告实测值', () => {
    const result = checkClientStateRatchet([
      file('packages/maniu/client/src/panel.tsx', repeat('useEffect(() => {})', 219)),
    ])

    expect(result.ok).toBe(false)
    expect(result.counts.useEffect).toBe(219)
    expect(result.errors.some(error => error.includes('useEffect') && error.includes('219'))).toBe(true)
  })

  it('useRef 超过上限时报告实测值', () => {
    const result = checkClientStateRatchet([
      file('packages/maniu/client/src/panel.tsx', repeat('useRef(null)', 59)),
    ])

    expect(result.ok).toBe(false)
    expect(result.counts.useRef).toBe(59)
    expect(result.errors.some(error => error.includes('useRef') && error.includes('59'))).toBe(true)
  })

  it('非白名单文件调用 onPendingInteractions 被拦下', () => {
    const path = 'packages/maniu/client/src/chat/pending.ts'
    const result = checkClientStateRatchet([file(path, 'bridge.onPendingInteractions(() => {})')])

    expect(result.ok).toBe(false)
    expect(result.errors.some(error => error.includes(path))).toBe(true)
  })

  it('非白名单文件调用 getPendingInteractions 被拦下', () => {
    const path = 'packages/maniu/client/src/chat/pending-fetch.ts'
    const result = checkClientStateRatchet([file(path, 'void bridge.getPendingInteractions()')])

    expect(result.ok).toBe(false)
    expect(result.errors.some(error => error.includes(path))).toBe(true)
  })

  it('非白名单文件调用 onSessionsChanged 被拦下', () => {
    const path = 'packages/maniu/client/src/chat/sessions.ts'
    const result = checkClientStateRatchet([file(path, 'bridge.onSessionsChanged(() => {})')])

    expect(result.ok).toBe(false)
    expect(result.errors.some(error => error.includes(path))).toBe(true)
  })

  it('options.ceilings 覆盖生效', () => {
    const files = [file('packages/maniu/client/src/panel.tsx', repeat('useEffect(() => {})', 3))]

    expect(checkClientStateRatchet(files, { ceilings: { useEffect: 3, useRef: 0 } }).ok).toBe(true)

    const strict = checkClientStateRatchet(files, { ceilings: { useEffect: 2 } })
    expect(strict.ok).toBe(false)
    expect(strict.errors.some(error => error.includes('useEffect') && error.includes('3'))).toBe(true)
  })

  it('白名单常量指向收口文件', () => {
    expect(PENDING_STORE_WHITELIST).toContain('packages/maniu/client/src/state/pending-store.ts')
    expect(SESSION_STORE_WHITELIST).toContain('packages/maniu/client/src/state/sessions-store.ts')
  })
})
