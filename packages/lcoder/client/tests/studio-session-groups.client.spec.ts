// @vitest-environment jsdom
/** 模板精调会话的短号、相对时间、同模板折叠与短号搜索命中。 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { translate, type Translate } from '../src/locale.ts'
import { ChatSidebar } from '../src/shell/chat-sidebar.tsx'
import {
  formatRelativeSessionTime, formatShortSessionId, groupSessionsWithRuns, groupTemplateSessions,
  parseTemplateSessionTitle, sessionIntentSnippet, sessionIntentSummary,
} from '../src/shell/session-groups.ts'
import type { SessionSummary } from '../src/store.ts'

const t: Translate = (key, params) => translate('zh', key, params)

function session(sessionId: string, updatedAt: number, extra: Partial<SessionSummary> = {}): SessionSummary {
  return { sessionId, updatedAt, running: false, blank: false, ...extra }
}

describe('formatShortSessionId', () => {
  it('去掉 session- 前缀取前 6 位，空串保持空串', () => {
    expect(formatShortSessionId('session-fcc456a6-64c4-4be3')).toBe('#fcc456')
    expect(formatShortSessionId('session-4d22cd2e-fce2-4c31')).toBe('#4d22cd')
    expect(formatShortSessionId('')).toBe('')
    expect(formatShortSessionId('session-')).toBe('')
    expect(formatShortSessionId('chat-1')).toBe('#chat-1')
  })
})

describe('formatRelativeSessionTime', () => {
  const now = new Date(2026, 11, 4, 10, 30, 0).getTime()

  it('两分钟内说刚刚，当天给时分，昨天与更早分别给昨天和月日', () => {
    expect(formatRelativeSessionTime(now - 60_000, now, t)).toBe(t('chat.timeJustNow'))
    expect(formatRelativeSessionTime(new Date(2026, 11, 4, 9, 5).getTime(), now, t)).toBe('09:05')
    expect(formatRelativeSessionTime(new Date(2026, 11, 3, 23, 50).getTime(), now, t)).toBe(t('chat.timeYesterday'))
    expect(formatRelativeSessionTime(new Date(2026, 11, 2, 8, 0).getTime(), now, t)).toBe('12-02')
    expect(formatRelativeSessionTime(Number.NaN, now, t)).toBe('')
  })

  it('英文词典同样按相对时间取词', () => {
    const en: Translate = (key, params) => translate('en', key, params)
    expect(formatRelativeSessionTime(now - 30_000, now, en)).toBe('Just now')
    expect(formatRelativeSessionTime(new Date(2026, 11, 3, 9, 0).getTime(), now, en)).toBe('Yesterday')
  })
})

describe('模板精调标题', () => {
  const title = (name: string, summary?: string): string => {
    const base = t('studio.templateSessionTitle', { name })
    return summary === undefined ? base : `${base} · ${summary}`
  }

  it('拆出模板名与第三段摘要，旧标题没有摘要', () => {
    expect(parseTemplateSessionTitle(title('零售商城双端', '底栏改为购物车'), t))
      .toEqual({ templateName: '零售商城双端', summary: '底栏改为购物车' })
    expect(parseTemplateSessionTitle(title('零售商城双端'), t)).toEqual({ templateName: '零售商城双端' })
    expect(parseTemplateSessionTitle(translate('en', 'studio.templateSessionTitle', { name: 'Retail' }), t))
      .toEqual({ templateName: 'Retail' })
    expect(parseTemplateSessionTitle('蓝图梳理', t)).toBeUndefined()
    expect(parseTemplateSessionTitle('', t)).toBeUndefined()
  })

  it('子行优先显示意图摘要，旧会话没有摘要时回退短号', () => {
    const fresh = session('session-fcc456a6-64c4-4be3', 20)
    const old = session('session-4d22cd2e-fce2-4c31', 10)
    const titles = {
      'session-fcc456a6-64c4-4be3': title('零售商城双端', '底栏改为购物车'),
      'session-4d22cd2e-fce2-4c31': title('零售商城双端'),
    }
    expect(sessionIntentSummary(fresh, titles, t)).toBe('底栏改为购物车')
    expect(sessionIntentSummary(old, titles, t)).toBe('#4d22cd')
  })

  it('首句摘要取第一行、去列表符号并压到 16 字以内', () => {
    expect(sessionIntentSnippet('把主按钮改成主色')).toBe('把主按钮改成主色')
    expect(sessionIntentSnippet('#1 把主按钮改成主色')).toBe('把主按钮改成主色')
    expect(sessionIntentSnippet('- **把主按钮改成主色**\n补充说明')).toBe('把主按钮改成主色')
    expect(sessionIntentSnippet('视觉复核：请对当前页做一次完整的整页视觉复核并列出问题')).toHaveLength(16)
    expect(sessionIntentSnippet('视觉复核：请对当前页做一次完整的整页视觉复核并列出问题')).toMatch(/^视觉复核/u)
    expect(sessionIntentSnippet('   \n  ')).toBe('')
  })
})

describe('groupTemplateSessions', () => {
  const templateTitle = (name: string, summary?: string): string => {
    const base = t('studio.templateSessionTitle', { name })
    return summary === undefined ? base : `${base} · ${summary}`
  }

  it('同模板两条以上聚成折叠组，单条与普通会话保持平铺', () => {
    const first = session('session-fcc456a6-64c4-4be3', 30)
    const second = session('session-f9210ed7-77a1-4369', 20)
    const plain = session('session-4d22cd2e-fce2-4c31', 10)
    const titles = {
      'session-fcc456a6-64c4-4be3': templateTitle('零售商城双端', '底栏改为购物车'),
      'session-f9210ed7-77a1-4369': templateTitle('零售商城双端', '首页改成轮播图'),
      'session-4d22cd2e-fce2-4c31': templateTitle('门店预约'),
    }
    const entries = groupTemplateSessions([first, second, plain], titles, t)
    expect(entries.map(entry => entry.kind)).toEqual(['template', 'session'])
    const group = entries[0]
    if (group?.kind !== 'template') throw new Error('缺少模板分组')
    expect(group.group.groupTitle).toBe(templateTitle('零售商城双端'))
    expect(group.group.count).toBe(2)
    expect(group.group.latestTime).toBe(30)
    expect(group.group.children.map(child => child.sessionId))
      .toEqual(['session-fcc456a6-64c4-4be3', 'session-f9210ed7-77a1-4369'])
  })
})

describe('短会话号搜索', () => {
  const sessions = [
    session('session-fcc456a6-64c4-4be3', 30, { agentPreset: 'maniu-prototype' }),
    session('session-4d22cd2e-fce2-4c31', 20, { agentPreset: 'maniu-prototype' }),
  ]
  const fallbacks = { role: '通用对话', person: '团队通用', task: '项目运维与日常' }

  it('搜索完整 ID 与 # 短码都不区分大小写命中会话', () => {
    for (const query of ['session-fcc456a6', '#fcc456', '#FCC456']) {
      const buckets = groupSessionsWithRuns(sessions, [], 'role', {}, {}, [], query, fallbacks)
      const ids = buckets.flatMap(bucket => bucket.sessions.map(item => item.sessionId))
      expect(ids).toEqual(['session-fcc456a6-64c4-4be3'])
    }
  })
})

describe('侧栏同模板折叠', () => {
  let container: HTMLDivElement
  let root: Root

  const title = (name: string, summary: string): string => `${t('studio.templateSessionTitle', { name })} · ${summary}`
  const sessions = [
    session('session-fcc456a6-64c4-4be3', Date.now() - 60_000, { agentPreset: 'maniu-prototype' }),
    session('session-4d22cd2e-fce2-4c31', Date.now() - 3_600_000, { agentPreset: 'maniu-prototype' }),
  ]
  const titles = {
    'session-fcc456a6-64c4-4be3': title('零售商城双端', '底栏改为购物车'),
    'session-4d22cd2e-fce2-4c31': title('零售商城双端', '整页视觉复核'),
  }

  const sidebar = (active: string | null) => createElement(ChatSidebar, {
    t,
    sessions,
    titles,
    active,
    talentNames: {},
    tasks: [],
    onSelect: vi.fn(),
    onCreate: vi.fn(),
    onBack: vi.fn(),
    onCollapse: vi.fn(),
  })

  beforeEach(() => {
    Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true })
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => { root.unmount() })
    container.remove()
  })

  it('无活跃子会话时默认收起，含当前会话时展开，子行只显示摘要与相对时间', () => {
    act(() => { root.render(sidebar(null)) })
    const toggle = (): HTMLElement | null =>
      container.querySelector<HTMLElement>('[data-testid="session-template-toggle"]')
    expect(toggle()?.getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelector<HTMLElement>('.session-template-items')?.hidden).toBe(true)

    act(() => { toggle()?.click() })
    expect(toggle()?.getAttribute('aria-expanded')).toBe('true')
    const rows = [...container.querySelectorAll<HTMLElement>('[data-testid="session-item"]')]
    expect(rows.map(row => row.querySelector('.label')?.textContent))
      .toEqual(['底栏改为购物车', '整页视觉复核'])
    expect(rows[0]?.getAttribute('title')).toContain('session-fcc456a6-64c4-4be3')

    act(() => { root.render(sidebar('session-4d22cd2e-fce2-4c31')) })
    expect(toggle()?.getAttribute('aria-expanded')).toBe('true')
  })

  it('搜索命中子项时自动展开，并支持 #短码', () => {
    act(() => { root.render(sidebar(null)) })
    const input = container.querySelector<HTMLInputElement>('[data-testid="session-search"]')
    if (input === null) throw new Error('缺少搜索框')
    // oxlint-disable-next-line typescript/unbound-method -- 原生 value setter 需绑定到该输入框。
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
    act(() => {
      setter?.call(input, '零售商城')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(container.querySelector<HTMLElement>('[data-testid="session-template-toggle"]')?.getAttribute('aria-expanded')).toBe('true')
    expect(container.querySelector<HTMLElement>('.session-template-items')?.hidden).toBe(false)
    expect(container.querySelectorAll('[data-testid="session-item"]')).toHaveLength(2)

    // 短码只命中一条时不再折叠，直接以普通会话行露出。
    act(() => {
      setter?.call(input, '#FCC456')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const rows = [...container.querySelectorAll<HTMLElement>('[data-testid="session-item"]')]
    expect(rows.map(row => row.getAttribute('data-session-id'))).toEqual(['session-fcc456a6-64c4-4be3'])
    expect(container.querySelector('[data-testid="session-template-toggle"]')).toBeNull()
  })
})
