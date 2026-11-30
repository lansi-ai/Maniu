// @vitest-environment jsdom
/**
 * T-323：左侧「原型」菜单、项目级活原型页（预览 / 四个操作区 / 暂存提示 / 历史快照），
 * 以及需求详情快捷入口带 REQ-xx 打开工作室。
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { App } from '../src/app.tsx'
import { PrototypePage, artifactSettledThisRun, firstStepWithoutArtifact, type PrototypePageProps } from '../src/pages/prototype-page.tsx'
import { PrototypePanel, type PrototypePanelProps } from '../src/pages/prototype-panel.tsx'
import type { UnaryCall } from '../src/prototype/remote.ts'
import { withOfflineInteractiveCsp } from '../src/prototype/sandbox-html.ts'
import { loadPrototypeTemplates } from '../src/prototype/templates.ts'
import type { RequirementDocRow } from '../src/spec/rows.ts'
import { translate, type Translate } from '../src/locale.ts'
import {
  appendRunSteps, createTaskRun, listTaskRuns, type TaskRunRecord,
} from '../src/shell/task-runs.ts'

const HTML = '<!doctype html><html><head><title>项目原型</title></head><body><nav>导航</nav><div id="portal-user" class="portal-user"><h1>项目原型</h1><section><ul><li>内容</li></ul></section><footer>页脚</footer></div><div id="portal-admin" class="portal-admin" hidden><h1>管理端</h1></div></body></html>'
const STAGED_HTML = HTML.replace('页脚', '暂存页脚')
const SNAPSHOT_HTML = HTML.replace('页脚', '历史页脚')
const LEGACY_HTML = '<!doctype html><html><head><title>旧原型</title></head><body><nav>导航</nav><h1>旧原型</h1><footer>页脚</footer></body></html>'
const USER_ONLY_HTML = '<!doctype html><html><head><title>用户端</title></head><body><div id="portal-user" class="portal-user"><h1>用户端页面</h1><footer>页脚</footer></div></body></html>'
const ADMIN_ONLY_HTML = '<!doctype html><html><head><title>管理端</title></head><body><div class="portal-admin" id="portal-admin"><h1>管理端页面</h1><footer>页脚</footer></div></body></html>'

const zh: Translate = (key, params) => translate('zh', key, params)

const STAGED = {
  requirementId: '__project__',
  html: STAGED_HTML,
  changeKind: 'visual' as const,
  summary: ['页脚换个颜色', '补一条列表项'],
  changedDomPaths: ['body:nth-child(2) > footer:nth-child(4)'],
  createdAt: '2026-11-23T00:00:00.000Z',
}

const SNAPSHOT = { snapshotId: '1769000000000-0', createdAt: '2026-11-23T00:00:00.000Z', bytes: 128 }

const ROW: RequirementDocRow = {
  id: 'REQ-01',
  title: '登录改造',
  text: '# 登录改造\n\n邮箱登录与验证码入口。',
  state: 'draft',
  options: [],
  versions: [],
  reviews: [],
}

interface ViewState {
  readonly staged: typeof STAGED | null
  readonly committedHtml: string | null
  /** 磁盘上还有未收尾的分片成果；渲染空态时提供一键装配。 */
  hasPendingPortals?: boolean
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true })
  // HeroUI Modal 的 react-aria 依赖在 jsdom 里调用 CSS.escape，需补最小实现。
  Object.defineProperty(globalThis, 'CSS', { configurable: true, value: { escape: (value: string) => value.replace(/[^\w-]/g, '\\$&') } })
  if (typeof globalThis.ResizeObserver === 'undefined') {
    Object.defineProperty(globalThis, 'ResizeObserver', {
      configurable: true,
      value: class {
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
      },
    })
  }
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
  Reflect.deleteProperty(window, 'lcoder')
  localStorage.clear()
})

async function flush(): Promise<void> {
  for (let index = 0; index < 5; index += 1) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  }
}

async function pressElement(node: Element | null): Promise<void> {
  expect(node).not.toBeNull()
  await act(async () => {
    ;(node as HTMLElement).click()
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  await flush()
}

/** 等一段真实时间，供 150ms 的自检请求触发。 */
async function waitFor(ms: number): Promise<void> {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, ms)) })
  await flush()
}

/** 模拟 iframe 回传一条自检结果；source 由调用方决定是否匹配。 */
async function dispatchAuditResult(source: unknown, data: unknown): Promise<void> {
  await act(async () => {
    const event = new MessageEvent('message', { data })
    Object.defineProperty(event, 'source', { configurable: true, value: source })
    window.dispatchEvent(event)
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  await flush()
}

/** 取某个 Remote 方法的全部入参；用于断言设计系统落盘顺序。 */
function callsOf(call: ReturnType<typeof pageCall>, method: string): Record<string, unknown>[] {
  return call.mock.calls
    .filter(entry => entry[0] === 'prototype' && entry[1] === method)
    .map(entry => entry[2])
}

/** 浮卡步骤清单：悬浮 popover 里每步的完成态与步骤名。 */
function popoverSteps(card: Element | null): { readonly state: string; readonly label: string }[] {
  return [...(card?.querySelectorAll('[data-testid="op-steps-popover"] .op-popover-step') ?? [])].map(node => ({
    state: ['done', 'active', 'pending', 'failed'].find(state => node.classList.contains(`op-popover-${state}`)) ?? '',
    label: node.lastElementChild?.textContent ?? '',
  }))
}

/** 只在文件通道里出现的蓝图/产物回执选项。 */
interface PageFiles {
  /** 蓝图正文；缺省或 null 表示读不到蓝图。 */
  readonly blueprint?: string | null
  /** 为 true 时外壳与分片产物也读不到，用于验证失败即停。 */
  readonly missingArtifacts?: boolean
}

/** 本地一键装配的假回执；缺省让宿主返回「没有可装配产物」。 */
interface ReassemblePlan {
  /** 装配后仍缺的项。 */
  readonly warnings?: readonly { readonly code: string; readonly message: string }[]
  /** 为 false 时模拟宿主阻断，不写暂存。 */
  readonly staged?: boolean
}

/** 只回答原型页需要的 Remote；支持按快照编号回传历史 HTML 与文件通道回执。 */
function pageCall(
  view: ViewState,
  snapshots: readonly typeof SNAPSHOT[] = [SNAPSHOT],
  files: PageFiles = {},
  reassemble?: ReassemblePlan,
) {
  return vi.fn(async (namespace: string, method: string, args: Record<string, unknown>) => {
    if (namespace === 'workspaceFiles' && method === 'read') {
      const path = typeof args.path === 'string' ? args.path : ''
      if (path.endsWith('blueprint.json')) {
        return files.blueprint === undefined || files.blueprint === null
          ? { ok: false as const, error: { code: 'fs/not-found', message: '缺少功能清单' } }
          : { ok: true as const, value: { text: files.blueprint } }
      }
      if (files.missingArtifacts === true) {
        return { ok: false as const, error: { code: 'fs/not-found', message: '缺少产物' } }
      }
      return { ok: true as const, value: { text: 'ok' } }
    }
    if (namespace === 'prototype' && method === 'getStaged') {
      return {
        ok: true as const,
        value: {
          staged: view.staged,
          committedHtml: view.committedHtml,
          ...(view.hasPendingPortals === true ? { hasPendingPortals: true } : {}),
        },
      }
    }
    if (namespace === 'prototype' && method === 'reassemble') {
      if (reassemble === undefined) {
        return {
          ok: false as const,
          error: { code: 'PROTOTYPE/NOTHING_TO_ASSEMBLE', message: '本地没有可装配的原型外壳或分片文件' },
        }
      }
      const staged = reassemble.staged !== false
      if (staged) view.staged = { ...STAGED, createdAt: '2026-11-23T00:01:00.000Z' }
      return {
        ok: true as const,
        value: {
          assembledPortals: ['user'],
          chunkCounts: { user: 1, admin: 0 },
          warnings: reassemble.warnings ?? [],
          staged,
          blocked: !staged,
          ...(staged ? {} : { reason: '缺少 user.f7' }),
        },
      }
    }
    if (namespace === 'prototype' && method === 'listSnapshots') {
      return { ok: true as const, value: { snapshots } }
    }
    if (namespace === 'prototype' && method === 'getSnapshot') {
      const input = args.input as { readonly snapshotId?: string } | undefined
      return { ok: true as const, value: { html: `${SNAPSHOT_HTML}<!--${input?.snapshotId ?? ''}-->` } }
    }
    if (namespace === 'prototype' && method === 'commitStaged') {
      return { ok: true as const, value: { committedAt: '2026-11-24T00:00:00.000Z', requirementSync: 'none' } }
    }
    if (namespace === 'prototype' && method === 'discardStaged') {
      return { ok: true as const, value: { ok: true } }
    }
    if (namespace === 'prototype' && method === 'restoreSnapshot') {
      return { ok: true as const, value: { restoredAt: '2026-11-24T00:00:00.000Z', html: SNAPSHOT_HTML } }
    }
    if (namespace === 'prototype' && method === 'syncDesignSystem') {
      return { ok: true as const, value: { dir: '.spec/design-system', files: ['tokens.css', 'base.css', 'DESIGN.md', 'manifest.json'] } }
    }
    if (namespace === 'prototype' && method === 'prefetch') {
      return {
        ok: true as const,
        value: {
          url: 'https://example.com',
          title: '示例站点',
          headings: [],
          text: '参考正文',
          colors: ['#111111'],
          font: 'Inter',
          layout: 'flex',
          buttonStyle: '胶囊',
          truncated: false,
        },
      }
    }
    return { ok: true as const, value: {} }
  })
}

function pageProps(call: UnaryCall, overrides: Partial<PrototypePageProps> = {}): PrototypePageProps {
  return {
    t: zh,
    scopeSessionId: 'session-1',
    requirementIds: ['REQ-02', 'REQ-01'],
    onOpenRequirements: vi.fn(),
    call,
    ...overrides,
  }
}

/** 主窗 preload 替身：只装原型页用到的两个打开入口。 */
function installWindowApi(): {
  readonly studio: ReturnType<typeof vi.fn>
  readonly preview: ReturnType<typeof vi.fn>
} {
  const studio = vi.fn(async (_request: unknown): Promise<void> => {})
  const preview = vi.fn(async (_html: string): Promise<void> => {})
  Object.defineProperty(window, 'lcoder', {
    configurable: true,
    value: { openPrototypeStudio: studio, openPrototypePreview: preview },
  })
  return { studio, preview }
}

/** 工作台 App 需要的窄宿主面；原型页之外的方法一律返回空回执。 */
function installMinimalWindowApi(): void {
  Object.defineProperty(window, 'lcoder', {
    configurable: true,
    value: {
      call: vi.fn(async (namespace: string, method: string) => {
        if (namespace === 'lcoderCloud' && method === 'state') {
          return {
            ok: true,
            value: { ok: true, value: { signedIn: true, needsLogin: false, user: null, quota: null, estimate: null, lastError: null } },
          }
        }
        if (namespace === 'session' && method === 'list') return { ok: true, value: { items: [] } }
        return { ok: true, value: {} }
      }),
      hostState: () => () => {},
      hostStateNow: async () => ({ kind: 'ready', url: 'http://127.0.0.1:1' }),
      openStream: async () => 'stream-1',
      cancelStream: async () => {},
      onStreamFrame: () => () => {},
      onEvent: () => () => {},
      onWaterfall: () => () => {},
      onWaterfallCancel: () => () => {},
      eventResult: async () => {},
      window: async () => {},
      onCloseRequest: () => () => {},
      confirmClose: async () => {},
      windowState: () => () => {},
      windowStateNow: async () => ({ maximized: false, fullscreen: false }),
      appInfo: async () => ({ version: '0.0.0' }),
      update: async () => ({ kind: 'unavailable', version: '0.0.0', reason: 'no-feed' }),
      setLocale: async () => {},
      readPreferences: async () => ({ skin: 'dark', font: 'system', locale: 'zh', lastPickedDirectory: null }),
      writePreferences: async () => ({ skin: 'dark', font: 'system', locale: 'zh', lastPickedDirectory: null }),
      pickDirectory: async () => null,
    },
  })
}

/** 生成一份功能蓝图 JSON；用于分片与整端的编排断言。 */
function blueprintJson(userCount: number, adminCount: number): string {
  const features = (portal: 'user' | 'admin', count: number): Record<string, unknown>[] =>
    Array.from({ length: count }, (_unused, index) => ({
      id: `${portal}.f${String(index)}`,
      name: `${portal === 'user' ? '用户' : '管理'}功能${String(index)}`,
      navGroup: `分组${String(index % 4)}`,
      mustHave: ['form'],
      keyRules: [`${portal}规则${String(index)}`],
    }))
  return JSON.stringify({
    version: 1,
    generatedAt: '2026-11-28T00:00:00.000Z',
    portals: { user: features('user', userCount), admin: features('admin', adminCount) },
  })
}

/**
 * 让当前生成会话走完一轮：先标记运行中，再标记结束，等页面读蓝图并接下一棒。
 * @param props - 本次渲染的页面参数。
 * @param sessionId - 当前生成会话号。
 */
async function finishSession(props: PrototypePageProps, sessionId: string): Promise<void> {
  await act(async () => {
    root.render(
      <PrototypePage
        {...props}
        sessions={[{ sessionId, title: '原型生成', running: true, updatedAt: '2026-11-24T00:00:00.500Z' }]}
      />,
    )
  })
  await flush()
  await act(async () => {
    root.render(
      <PrototypePage
        {...props}
        sessions={[{ sessionId, title: '原型生成', running: false, updatedAt: '2026-11-24T00:00:01.000Z' }]}
      />,
    )
  })
  await flush()
}

describe('左侧「原型」菜单', () => {
  it('位于需求之后、任务之前，点击后打开项目原型页', async () => {
    installMinimalWindowApi()
    await act(async () => { root.render(<App />) })
    await flush()

    const navIds = [...container.querySelectorAll('[data-testid^="nav-"]')]
      .map(node => node.getAttribute('data-testid'))
    const requirementsIndex = navIds.indexOf('nav-requirements')
    const prototypeIndex = navIds.indexOf('nav-prototype')
    const tasksIndex = navIds.indexOf('nav-tasks')

    expect(requirementsIndex).toBeGreaterThanOrEqual(0)
    expect(prototypeIndex).toBe(requirementsIndex + 1)
    expect(tasksIndex).toBe(prototypeIndex + 1)

    await pressElement(container.querySelector('[data-testid="nav-prototype"]'))
    expect(container.querySelector('[data-testid="page-prototype"]')).not.toBeNull()
  })

  it('素材库菜单显示新名称', async () => {
    installMinimalWindowApi()
    await act(async () => { root.render(<App />) })
    await flush()

    expect(container.querySelector('[data-testid="nav-prototype-library"]')?.textContent).toBe('资源库')
  })
})

describe('PrototypePage', () => {
  it('展示左窄版本列表与右宽实时画布，清理多余顶栏按钮与机理文案', async () => {
    const api = installWindowApi()
    const call = pageCall({ staged: null, committedHtml: HTML }, [])
    await act(async () => { root.render(<PrototypePage {...pageProps(call)} />) })
    await flush()

    expect(call).toHaveBeenCalledWith('prototype', 'getStaged', { input: { sessionId: 'session-1' } })
    expect(container.querySelector('[data-testid="prototype-page-refresh"]')).toBeNull()
    expect(container.querySelector('[data-testid="prototype-page-open-window"]')).toBeNull()
    expect(container.querySelector('[data-testid="prototype-page-snapshots-toggle"]')).toBeNull()
    expect(container.querySelector('[data-testid="prototype-page-studio-context"]')).toBeNull()
    expect(container.querySelector('[data-testid="prototype-page-preview-note"]')).toBeNull()

    expect(container.querySelector('[data-testid="prototype-version-list"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="prototype-version-committed"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="prototype-version-history-empty"]')?.textContent).toContain('确认修改后会自动保留上一版')

    const frame = container.querySelector('iframe[data-testid="prototype-page-iframe"]')
    expect(frame).not.toBeNull()
    const sandboxAttr = frame?.getAttribute('sandbox') ?? ''
    expect(sandboxAttr).toBe('allow-scripts allow-forms')
    expect(sandboxAttr).not.toContain('allow-same-origin')
    const srcdoc = frame?.getAttribute('srcdoc') ?? ''
    expect(srcdoc).toContain('http-equiv="Content-Security-Policy"')
    expect(srcdoc).toContain("default-src 'none'")
    expect(srcdoc).toContain("connect-src 'none'")
    expect(srcdoc).toBe(withOfflineInteractiveCsp(HTML))
    expect(container.querySelector('[data-testid="prototype-canvas-title"]')?.textContent).toBe('当前正式版')

    await pressElement(container.querySelector('[data-testid="prototype-action-edit"]'))
    expect(api.studio).toHaveBeenCalledWith({
      requirementId: 'REQ-02',
      sessionId: 'session-1',
      html: HTML,
      beforeHtml: HTML,
      mode: 'split',
    })
  })

  it('有待确认修改时置顶并默认选中，点当前正式版可原地秒切对比，支持确认采用与放弃修改', async () => {
    const api = installWindowApi()
    const call = pageCall({ staged: STAGED, committedHtml: HTML })
    await act(async () => { root.render(<PrototypePage {...pageProps(call, { initialRequirementId: 'REQ-01' })} />) })
    await flush()

    const stagedBtn = container.querySelector('[data-testid="prototype-version-staged"]')
    expect(stagedBtn?.getAttribute('aria-current')).toBe('true')
    expect(container.querySelector('iframe[data-testid="prototype-page-iframe"]')?.getAttribute('srcdoc')).toBe(
      withOfflineInteractiveCsp(STAGED_HTML),
    )
    expect(container.querySelector('[data-testid="prototype-action-continue"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="prototype-action-commit"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="prototype-action-discard"]')).not.toBeNull()

    // 点击「当前正式版」，右侧大画布原地切换为正式版 HTML；有待确认修改时收口编辑入口并提示前往处理。
    await pressElement(container.querySelector('[data-testid="prototype-version-committed"]'))
    expect(container.querySelector('iframe[data-testid="prototype-page-iframe"]')?.getAttribute('srcdoc')).toBe(
      withOfflineInteractiveCsp(HTML),
    )
    expect(container.querySelector('[data-testid="prototype-action-edit"]')).toBeNull()
    expect(container.querySelector('[data-testid="prototype-pending-hint"]')?.textContent).toBe('有待确认修改尚未处理')
    expect(container.querySelector('[data-testid="prototype-action-go-pending"]')).not.toBeNull()

    // 有待确认修改时切到历史版本，同样隐藏「恢复此版」并提示前往处理。
    await pressElement(container.querySelector('[data-testid="prototype-version-snapshot"]'))
    expect(container.querySelector('[data-testid="prototype-action-restore"]')).toBeNull()
    expect(container.querySelector('[data-testid="prototype-action-go-pending"]')).not.toBeNull()

    // 点「前往处理」直接切回「待确认修改」，再点「继续修改」打开协作窗。
    await pressElement(container.querySelector('[data-testid="prototype-action-go-pending"]'))
    expect(container.querySelector('[data-testid="prototype-version-staged"]')?.getAttribute('aria-current')).toBe('true')
    await pressElement(container.querySelector('[data-testid="prototype-action-continue"]'))
    expect(api.studio).toHaveBeenCalledWith(expect.objectContaining({
      requirementId: 'REQ-01',
      html: STAGED_HTML,
      beforeHtml: HTML,
    }))

    // 点「确认采用」调用 commitStaged。
    await pressElement(container.querySelector('[data-testid="prototype-action-commit"]'))
    expect(call).toHaveBeenCalledWith('prototype', 'commitStaged', { input: { sessionId: 'session-1' } })

    // 重新渲染有暂存，点「放弃修改」调用 discardStaged。
    await act(async () => { root.render(<PrototypePage {...pageProps(call)} />) })
    await flush()
    await pressElement(container.querySelector('[data-testid="prototype-version-staged"]'))
    await pressElement(container.querySelector('[data-testid="prototype-action-discard"]'))
    expect(call).toHaveBeenCalledWith('prototype', 'discardStaged', { input: { sessionId: 'session-1' } })
  })

  it('点击历史版本只读预览（不显示字节数），点恢复此版恢复并切回当前正式版', async () => {
    const call = pageCall({ staged: null, committedHtml: HTML })
    await act(async () => { root.render(<PrototypePage {...pageProps(call)} />) })
    await flush()

    const snapshotItem = container.querySelector('[data-testid="prototype-version-snapshot"]')
    expect(snapshotItem).not.toBeNull()
    expect(snapshotItem?.textContent).not.toContain('字节')

    await pressElement(snapshotItem)
    expect(call).toHaveBeenCalledWith('prototype', 'getSnapshot', {
      input: { sessionId: 'session-1', snapshotId: SNAPSHOT.snapshotId },
    })
    expect(container.querySelector('iframe[data-testid="prototype-page-iframe"]')?.getAttribute('srcdoc')).toContain('历史页脚')

    await pressElement(container.querySelector('[data-testid="prototype-action-restore"]'))
    expect(call).toHaveBeenCalledWith('prototype', 'restoreSnapshot', {
      input: { sessionId: 'session-1', snapshotId: SNAPSHOT.snapshotId },
    })
    expect(container.querySelector('[data-testid="prototype-version-committed"]')?.getAttribute('aria-current')).toBe('true')
  })

  it('没有原型时隐藏左侧列表与顶栏按钮，仅展示居中空态与需求页入口', async () => {
    const onOpenRequirements = vi.fn()
    const call = pageCall({ staged: null, committedHtml: null }, [])
    await act(async () => { root.render(<PrototypePage {...pageProps(call, { onOpenRequirements })} />) })
    await flush()

    expect(container.querySelector('[data-testid="prototype-version-list"]')).toBeNull()
    expect(container.querySelector('[data-testid="prototype-page-empty"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="prototype-page-iframe"]')).toBeNull()
    await pressElement(container.querySelector('[data-testid="prototype-page-empty-action"]'))
    expect(onOpenRequirements).toHaveBeenCalledTimes(1)
  })

  it('withOfflineInteractiveCsp 在 <head> 注入离线 CSP，无 <head> 时兜底包裹', () => {
    const withHead = withOfflineInteractiveCsp('<!doctype html><html><head><title>x</title></head><body>ok</body></html>')
    expect(withHead).toMatch(
      /<head><meta http-equiv="Content-Security-Policy" content="[^"]*default-src 'none'[^"]*"><title>x<\/title><\/head>/,
    )

    const withoutHead = withOfflineInteractiveCsp('<div>fragment</div>')
    expect(withoutHead).toMatch(
      /^<head><meta http-equiv="Content-Security-Policy" content="[^"]*connect-src 'none'[^"]*"><\/head><div>fragment<\/div>$/,
    )
  })
})

describe('需求详情的原型快捷入口', () => {
  function panelCall() {
    return vi.fn(async (namespace: string, method: string, _args: object) => {
      if (namespace === 'workspaceFiles' && method === 'read') return { ok: true as const, value: { text: HTML } }
      if (namespace === 'prototype' && method === 'getStaged') {
        return { ok: true as const, value: { staged: null, committedHtml: HTML } }
      }
      return { ok: true as const, value: { ok: true } }
    })
  }

  it('预览同一份项目活原型，并带 REQ-xx 打开工作室', async () => {
    const api = installWindowApi()
    const call = panelCall()
    const onOpenProjectPrototype = vi.fn()
    const props: PrototypePanelProps = {
      row: ROW,
      scopeSessionId: 'session-scope',
      running: false,
      onGenerate: vi.fn(async () => ({ ok: true, message: 'ok' })),
      onReload: vi.fn(),
      onOpenProjectPrototype,
      call,
    }
    await act(async () => { root.render(<PrototypePanel {...props} />) })
    await flush()

    expect(container.querySelector('iframe[data-testid="prototype-iframe"]')?.getAttribute('srcdoc')).toBe(HTML)

    await pressElement(container.querySelector('[data-testid="prototype-open-studio"]'))
    expect(api.studio).toHaveBeenCalledWith(expect.objectContaining({ requirementId: 'REQ-01', html: HTML }))

    await pressElement(container.querySelector('[data-testid="prototype-open-project"]'))
    expect(onOpenProjectPrototype).toHaveBeenCalledTimes(1)
  })
})
describe('原型页重新生成与增量补充', () => {
  const REQUIREMENTS: readonly RequirementDocRow[] = [
    {
      ...ROW,
      id: 'REQ-01',
      title: '自营商城',
      text: '# 自营商城\n\n商品列表、购物车、下单、支付、优惠券与促销活动。',
      state: 'confirmed',
    },
    { ...ROW, id: 'REQ-02', title: '报销审批', text: '# 报销审批\n\n支持差旅报销提交与审批。', state: 'draft' },
    { ...ROW, id: 'REQ-03', title: '已作废模块', text: '# 作废\n\n不再使用。', state: 'closed' },
  ]

  function menuTrigger(testId: string): Element | null {
    return document.body.querySelector(`[data-testid="${testId}-trigger"]`)
  }

  function menuLabel(testId: string): string {
    return document.body.querySelector(`[data-testid="${testId}-label"]`)?.textContent ?? ''
  }

  /** 浮层菜单项走真实的指针序列；仅派发 click 时 react-aria 的 press 不会命中。 */
  async function chooseMenu(testId: string, value: string): Promise<void> {
    await pressElement(menuTrigger(testId))
    const item = document.body.querySelector(`[data-testid="${testId}-item-${value}"]`)
    expect(item).not.toBeNull()
    await act(async () => {
      for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
        item?.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }))
      }
      ;(item as HTMLElement).click()
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    await flush()
  }

  async function setTextAreaValue(testId: string, value: string): Promise<void> {
    const textarea = document.body.querySelector(`[data-testid="${testId}"]`) as HTMLTextAreaElement | null
    expect(textarea).not.toBeNull()
    await act(async () => {
      // oxlint-disable-next-line typescript/unbound-method -- 原生 value setter 要绑定到该控件。
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
      setter?.call(textarea, value)
      textarea?.dispatchEvent(new Event('input', { bubbles: true }))
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    await flush()
  }

  async function setInputValue(testId: string, value: string): Promise<void> {
    const input = document.body.querySelector(`[data-testid="${testId}"]`) as HTMLInputElement | null
    expect(input).not.toBeNull()
    await act(async () => {
      // oxlint-disable-next-line typescript/unbound-method -- 原生 value setter 要绑定到该控件。
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
      setter?.call(input, value)
      input?.dispatchEvent(new Event('input', { bubbles: true }))
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    await flush()
  }

  function libraryOrder(): string[] {
    return [...document.body.querySelectorAll('[data-testid^="prototype-regen-library-card-"]')]
      .map(node => node.getAttribute('data-testid')?.replace('prototype-regen-library-card-', '') ?? '')
  }

  async function openRegen(): Promise<void> {
    await pressElement(container.querySelector('[data-testid="prototype-action-regenerate"]'))
    expect(document.body.querySelector('[data-testid="prototype-regen-modal"]')).not.toBeNull()
  }

  it('默认宽版全展开：业务偏向驱动推荐、4 张稳定排序卡与双端摘要，提交先梳理功能清单再落盘双端设计系统', async () => {
    const call = pageCall({ staged: null, committedHtml: HTML })
    const onOpenSession = vi.fn()
    const onStartSession = vi.fn(async () => ({ ok: true, message: 'started', sessionId: 'gen-1' }))
    const props = pageProps(call, {
      requirements: REQUIREMENTS,
      onStartSession,
      onOpenSession,
    })
    await act(async () => {
      root.render(<PrototypePage {...props} />)
    })
    await flush()

    await openRegen()
    // 顶栏：范围与生成方式都是轻量浮层下拉，默认双端全量重做。
    expect(menuLabel('prototype-regen-scope')).toBe('双端')
    expect(menuLabel('prototype-regen-mode')).toBe('全量重做')
    expect(document.body.querySelector('[data-testid="prototype-regen-expand"]')).toBeNull()
    expect(document.body.querySelector('[data-testid="prototype-regen-dark-theme"]')).toBeNull()

    // 需求正文推断出商城偏向，默认推荐柔和卡片与手机端；管理端默认经典规整 + 桌面端。
    expect(document.body.querySelector('[data-testid="prototype-regen-bias-mall"]')?.getAttribute('data-selected')).toBe('true')
    expect(document.body.querySelector('[data-testid="prototype-regen-bias-custom"]')).not.toBeNull()
    expect(libraryOrder()).toEqual(['soft-card', 'modern-glass', 'minimal-linear', 'pixel-8bit'])
    expect(document.body.querySelector('[data-testid="prototype-regen-library-card-soft-card"]')?.textContent).toContain('推荐')
    await pressElement(document.body.querySelector('[data-testid="prototype-regen-library-expand"]'))
    expect(document.body.querySelector('[data-testid="prototype-regen-library-card-crisp-compact"]')?.textContent).toContain('不推荐')
    expect(document.body.querySelector('[data-testid="prototype-regen-summary"]')?.textContent)
      .toBe('将生成：用户端（柔和卡片 · 手机端） + 管理端（经典规整 · 桌面端）')

    await pressElement(document.body.querySelector('[data-testid="prototype-regen-submit"]'))
    expect(onStartSession).toHaveBeenCalledTimes(1)
    const blueprintPrompt = onStartSession.mock.calls[0]?.[0] ?? ''
    expect(blueprintPrompt).toContain('功能清单')
    expect(blueprintPrompt).toContain('prototype_blueprint')
    expect(blueprintPrompt).toContain('REQ-01')
    expect(blueprintPrompt).toContain('REQ-02')
    expect(blueprintPrompt).not.toContain('REQ-03')

    const blueprintCard = document.body.querySelector('[data-testid="operation-cards"]')
    expect(popoverSteps(blueprintCard)).toEqual([
      { state: 'active', label: '梳理功能清单' },
      { state: 'pending', label: '绘制交互原型' },
      { state: 'pending', label: '检查功能完整度' },
      { state: 'pending', label: '准备预览' },
    ])

    // 蓝图没落盘时优雅降级：下一棒回到整端生成，设计系统与业务偏向照旧注入。
    await finishSession(props, 'gen-1')
    expect(onStartSession).toHaveBeenCalledTimes(2)
    const [prompt, preset] = onStartSession.mock.calls[1] ?? []
    expect(preset).toBe('maniu-prototype')
    expect(prompt).toContain('REQ-01')
    expect(prompt).toContain('REQ-02')
    expect(prompt).not.toContain('REQ-03')
    expect(prompt).toContain('业务偏向：商城零售')
    expect(prompt).toContain('设备形态：手机端')
    expect(prompt).not.toContain('业务偏向：企业后台')
    expect(prompt).toContain('只专注编写用户端')
    expect(prompt).toContain('统一加上 `.portal-user` 作用域')
    expect(prompt).toContain("portal 填 'user'")
    expect(prompt).toContain('宿主运行时')
    expect(prompt).not.toContain('宿主消息协议照抄')
    expect(prompt).toContain('prototype_stage')

    const syncs = callsOf(call, 'syncDesignSystem')
    expect(syncs.map(entry => (entry.input as { readonly portal: string }).portal)).toEqual(['user', 'admin'])
    expect((syncs[0]?.input as { readonly tokensCss: string }).tokensCss).toContain('--accent: #e1251b')
    expect((syncs[1]?.input as { readonly tokensCss: string }).tokensCss).toContain('--accent: #1d4ed8')

    const card = document.body.querySelector('[data-testid="operation-cards"]')
    expect(card).not.toBeNull()
    expect(card?.querySelector('h3')?.textContent).toBe('生成原型')
    expect(popoverSteps(card)).toEqual([
      { state: 'done', label: '梳理功能清单' },
      { state: 'active', label: '绘制交互原型' },
      { state: 'pending', label: '检查功能完整度' },
      { state: 'pending', label: '准备预览' },
    ])
    await pressElement(card?.querySelector('[data-testid="op-view-session"]') ?? null)
    expect(onOpenSession).toHaveBeenCalledWith('gen-1')
  })

  it('双端生成先梳理功能清单，再依次绘制用户端与管理端并显示分端进度', async () => {
    const view: ViewState = { staged: null, committedHtml: HTML }
    const call = pageCall(view)
    let started = 0
    const onStartSession = vi.fn(async () => {
      started += 1
      return {
        ok: true,
        message: 'started',
        sessionId: started === 1 ? 'gen-blueprint' : started === 2 ? 'gen-user' : 'gen-admin',
      }
    })
    const baseProps = pageProps(call, {
      requirements: REQUIREMENTS,
      sessions: [],
      onStartSession,
    })
    await act(async () => { root.render(<PrototypePage {...baseProps} />) })
    await flush()

    await openRegen()
    await pressElement(document.body.querySelector('[data-testid="prototype-regen-submit"]'))
    expect(onStartSession).toHaveBeenCalledTimes(1)
    expect(onStartSession.mock.calls[0]?.[0] ?? '').toContain('prototype_blueprint')
    const blueprintCard = document.body.querySelector('[data-testid="operation-cards"]')
    expect(blueprintCard?.querySelector('[data-testid="op-progress-bar"]')?.getAttribute('aria-label'))
      .toBe('第 1 步 · 梳理功能清单 · 0%')

    // 蓝图没有落盘：降级为整端生成，用户端先跑。
    await finishSession(baseProps, 'gen-blueprint')
    expect(onStartSession).toHaveBeenCalledTimes(2)
    const firstPrompt = onStartSession.mock.calls[1]?.[0] ?? ''
    expect(firstPrompt).toContain("portal 填 'user'")
    expect(firstPrompt).toContain('只专注编写用户端')
    const card = document.body.querySelector('[data-testid="operation-cards"]')
    expect(card?.querySelector('[data-testid="op-progress-bar"]')?.getAttribute('aria-label'))
      .toBe('第 2/3 步 · 绘制用户端 · 33%')

    // 用户端落盘后自动衔接管理端。
    view.staged = { ...STAGED, createdAt: '2026-11-23T00:00:05.000Z' }
    await finishSession(baseProps, 'gen-user')
    expect(onStartSession).toHaveBeenCalledTimes(3)
    const secondPrompt = onStartSession.mock.calls[2]?.[0] ?? ''
    expect(secondPrompt).toContain("portal 填 'admin'")
    expect(secondPrompt).toContain('只专注编写管理端')
    expect(container.querySelector('[data-testid="prototype-version-staged"]')?.getAttribute('aria-current')).toBe('true')
    const secondCard = document.body.querySelector('[data-testid="operation-cards"]')
    expect(secondCard?.querySelector('[data-testid="op-progress-bar"]')?.getAttribute('aria-label'))
      .toBe('第 3/3 步 · 绘制管理端 · 67%')

    // 管理端结束：不再发起第四段，浮卡收口为完成。
    view.staged = { ...STAGED, createdAt: '2026-11-23T00:00:06.000Z' }
    await finishSession(baseProps, 'gen-admin')
    expect(onStartSession).toHaveBeenCalledTimes(3)
    const doneCard = document.body.querySelector('[data-testid="operation-cards"]')
    expect(doneCard?.querySelector('.op-status')?.textContent).toBe('已生成，待确认')
  })

  it('蓝图功能多时按端分片：外壳 → 两片，管理端功能少仍整端生成', async () => {
    const view: ViewState = { staged: null, committedHtml: HTML }
    const call = pageCall(view, [SNAPSHOT], { blueprint: blueprintJson(8, 1) })
    const ids = ['gen-blueprint', 'gen-shell', 'gen-c1', 'gen-c2', 'gen-admin']
    let started = 0
    const onStartSession = vi.fn(async () => {
      const sessionId = ids[started] ?? 'gen-extra'
      started += 1
      return { ok: true, message: 'started', sessionId }
    })
    const onIntermediateSessionsChange = vi.fn()
    const props = pageProps(call, {
      requirements: REQUIREMENTS,
      sessions: [],
      onStartSession,
      onIntermediateSessionsChange,
    })
    await act(async () => { root.render(<PrototypePage {...props} />) })
    await flush()

    await openRegen()
    await pressElement(document.body.querySelector('[data-testid="prototype-regen-submit"]'))
    expect(onStartSession).toHaveBeenCalledTimes(1)
    // 蓝图只是中间步骤：它的子会话登记为静默，结束时不触发全局完成提示。
    expect(onIntermediateSessionsChange).toHaveBeenLastCalledWith(['gen-blueprint'])
    // 会话列表用简洁短标题，不截断提示词首句。
    expect(onStartSession.mock.calls[0]?.[3]).toBe('蓝图梳理')
    const blueprintPrompt = onStartSession.mock.calls[0]?.[0] ?? ''
    expect(blueprintPrompt).toContain('prototype_blueprint')
    expect(blueprintPrompt).not.toContain('portal 填')

    await finishSession(props, 'gen-blueprint')
    expect(onStartSession).toHaveBeenCalledTimes(2)
    expect(onStartSession.mock.calls[1]?.[3]).toBe('用户端骨架')
    const shellPrompt = onStartSession.mock.calls[1]?.[0] ?? ''
    expect(shellPrompt).toContain('界面骨架')
    expect(shellPrompt).toContain("kind 填 'shell'")
    expect(shellPrompt).toContain('#app-view')
    expect(shellPrompt).toContain('__lcoderModules')
    expect(shellPrompt).toContain('data-feature')
    expect(shellPrompt).toContain('分组0')
    expect(shellPrompt).not.toContain('user规则0')
    expect(document.body.querySelector('[data-testid="operation-cards"] [data-testid="op-progress-bar"]')?.getAttribute('aria-label'))
      .toBe('第 2/5 步 · 搭建用户端框架 · 20%')

    await finishSession(props, 'gen-shell')
    expect(onStartSession).toHaveBeenCalledTimes(3)
    expect(onStartSession.mock.calls[2]?.[3]).toBe('用户端 1/2 · 用户功能0')
    const firstChunkPrompt = onStartSession.mock.calls[2]?.[0] ?? ''
    expect(firstChunkPrompt).toContain("kind 填 'chunk'")
    expect(firstChunkPrompt).toContain("chunkId 填 'c1'")
    expect(firstChunkPrompt).toContain('user.f0')
    expect(firstChunkPrompt).toContain('user规则0')
    expect(firstChunkPrompt).toContain('data-feature')
    expect(firstChunkPrompt).toContain('15–20KB')
    expect(firstChunkPrompt).toContain('严禁空壳占位')
    expect(document.body.querySelector('[data-testid="operation-cards"] [data-testid="op-progress-bar"]')?.getAttribute('aria-label'))
      .toBe('第 3/5 步 · 用户端 1/2 · 40%')

    await finishSession(props, 'gen-c1')
    expect(onStartSession).toHaveBeenCalledTimes(4)
    expect(onStartSession.mock.calls[3]?.[0] ?? '').toContain("chunkId 填 'c2'")

    await finishSession(props, 'gen-c2')
    expect(onStartSession).toHaveBeenCalledTimes(5)
    // 最后一步（管理端）不是中间会话：它结束时应当触发一次全局完成提示。
    expect(onIntermediateSessionsChange).toHaveBeenLastCalledWith([
      'gen-blueprint', 'gen-shell', 'gen-c1', 'gen-c2',
    ])
    const adminPrompt = onStartSession.mock.calls[4]?.[0] ?? ''
    expect(adminPrompt).toContain("portal 填 'admin'")
    expect(adminPrompt).toContain('admin.f0')
    expect(adminPrompt).toContain('data-feature')

    view.staged = { ...STAGED, createdAt: '2026-11-23T00:00:09.000Z' }
    await finishSession(props, 'gen-admin')
    expect(onStartSession).toHaveBeenCalledTimes(5)
    // 计划收口后解除静默，下一轮与其它页面不再受影响。
    expect(onIntermediateSessionsChange).toHaveBeenLastCalledWith([])
    const doneCard = document.body.querySelector('[data-testid="operation-cards"]')
    expect(doneCard?.querySelector('.op-status')?.textContent).toBe('已生成，待确认')
  })

  it('分片没有落盘时停在当前步，不自动进入下一步', async () => {
    const call = pageCall({ staged: null, committedHtml: HTML }, [SNAPSHOT], {
      blueprint: blueprintJson(8, 0),
      missingArtifacts: true,
    })
    const ids = ['gen-blueprint', 'gen-shell']
    let started = 0
    const onStartSession = vi.fn(async () => {
      const sessionId = ids[started] ?? 'gen-extra'
      started += 1
      return { ok: true, message: 'started', sessionId }
    })
    const props = pageProps(call, { requirements: REQUIREMENTS, sessions: [], onStartSession })
    await act(async () => { root.render(<PrototypePage {...props} />) })
    await flush()

    await openRegen()
    await pressElement(document.body.querySelector('[data-testid="prototype-regen-submit"]'))
    await finishSession(props, 'gen-blueprint')
    expect(onStartSession).toHaveBeenCalledTimes(2)

    await finishSession(props, 'gen-shell')
    expect(onStartSession).toHaveBeenCalledTimes(2)
    expect(container.querySelector('[data-testid="prototype-page-warning"]')?.textContent)
      .toContain('这一步没有产出可用的界面')
    expect(document.body.querySelector('[data-testid="operation-cards"] .op-status')?.textContent)
      .toBe('生成未完成')
  })

  it('蓝图缺失或非法时给温和提示并降级为整端生成', async () => {
    const call = pageCall({ staged: null, committedHtml: HTML }, [SNAPSHOT], { blueprint: '{ 坏掉的蓝图' })
    const onStartSession = vi.fn(async () => ({ ok: true, message: 'started', sessionId: 'gen-fallback' }))
    const props = pageProps(call, { requirements: REQUIREMENTS, sessions: [], onStartSession })
    await act(async () => { root.render(<PrototypePage {...props} />) })
    await flush()

    await openRegen()
    await pressElement(document.body.querySelector('[data-testid="prototype-regen-submit"]'))
    await finishSession(props, 'gen-fallback')
    expect(onStartSession).toHaveBeenCalledTimes(2)
    expect(onStartSession.mock.calls[1]?.[0] ?? '').toContain("portal 填 'user'")
    expect(container.querySelector('[data-testid="prototype-page-warning"]')?.textContent)
      .toContain('没能读到完整的功能清单')
  })

  it('首次生成没有正式或暂存原型时隐藏生成方式，只按全部有效需求生成', async () => {
    const call = pageCall({ staged: null, committedHtml: null }, [])
    const onStartSession = vi.fn(async () => ({ ok: true, message: 'started', sessionId: 'gen-first' }))
    await act(async () => {
      root.render(<PrototypePage {...pageProps(call, { requirements: REQUIREMENTS, onStartSession })} />)
    })
    await flush()

    await pressElement(container.querySelector('[data-testid="prototype-page-empty-generate"]'))
    expect(document.body.querySelector('[data-testid="prototype-regen-modal"]')).not.toBeNull()
    expect(menuTrigger('prototype-regen-mode')).toBeNull()
    expect(menuLabel('prototype-regen-scope')).toBe('双端')

    await pressElement(document.body.querySelector('[data-testid="prototype-regen-submit"]'))
    expect(onStartSession).toHaveBeenCalledTimes(1)
    const [prompt] = onStartSession.mock.calls[0] ?? []
    expect(prompt).toContain('REQ-01')
    expect(prompt).toContain('REQ-02')
    expect(prompt).not.toContain('REQ-03')
  })

  it('首次生成没有原型时不画顶部横幅与空态卡，只显示居中等待占位', async () => {
    const call = pageCall({ staged: null, committedHtml: null }, [])
    const onStartSession = vi.fn(async () => ({ ok: true, message: 'started', sessionId: 'gen-wait' }))
    await act(async () => {
      root.render(<PrototypePage {...pageProps(call, { requirements: REQUIREMENTS, onStartSession })} />)
    })
    await flush()

    // 空态文案直接引导点「生成原型」，不再指向需求详情或工作室。
    const empty = container.querySelector('[data-testid="prototype-page-empty"]')
    expect(empty?.textContent).toContain('生成原型')
    expect(empty?.textContent).not.toContain('交互原型')
    expect(empty?.textContent).not.toContain('原型工作室')

    await pressElement(container.querySelector('[data-testid="prototype-page-empty-generate"]'))
    await pressElement(document.body.querySelector('[data-testid="prototype-regen-submit"]'))
    await flush()

    expect(container.querySelector('[data-testid="prototype-generating-bar"]')).toBeNull()
    expect(container.querySelector('[data-testid="prototype-page-empty"]')).toBeNull()
    expect(container.querySelector('[data-testid="prototype-page-empty-action"]')).toBeNull()
    const placeholder = container.querySelector('[data-testid="prototype-page-generating"]')
    expect(placeholder).not.toBeNull()
    expect(placeholder?.textContent).toContain('正在生成原型，请稍候')
  })

  it('范围切到仅用户端后隐藏端 Tab，提交只落盘一份 default 设计系统', async () => {
    const call = pageCall({ staged: null, committedHtml: HTML })
    const onStartSession = vi.fn(async () => ({ ok: true, message: 'started', sessionId: 'gen-user' }))
    const props = pageProps(call, { requirements: REQUIREMENTS, onStartSession })
    await act(async () => { root.render(<PrototypePage {...props} />) })
    await flush()

    await openRegen()
    await chooseMenu('prototype-regen-scope', 'user')
    expect(menuLabel('prototype-regen-scope')).toBe('仅用户端')
    expect(document.body.querySelector('[data-testid="prototype-regen-portal-user"]')).toBeNull()
    expect(document.body.querySelector('[data-testid="prototype-regen-portal-admin"]')).toBeNull()
    expect(document.body.querySelector('[data-testid="prototype-regen-summary"]')?.textContent)
      .toBe('将生成：用户端（柔和卡片 · 手机端）')

    await pressElement(document.body.querySelector('[data-testid="prototype-regen-submit"]'))
    const syncs = callsOf(call, 'syncDesignSystem')
    expect(syncs.map(entry => (entry.input as { readonly portal: string }).portal)).toEqual(['default'])
    expect((syncs[0]?.input as { readonly tokensCss: string }).tokensCss).toContain('--accent: #e1251b')
    await finishSession(props, 'gen-user')
    const [prompt] = onStartSession.mock.calls[1] ?? []
    expect(prompt).toContain('柔和卡片')
    expect(prompt).not.toContain('经典规整')
  })

  it('「仅改当前端」锁定管理端，只生成管理端并同步双端设计系统', async () => {
    const call = pageCall({ staged: null, committedHtml: HTML })
    const onStartSession = vi.fn(async () => ({ ok: true, message: 'started', sessionId: 'gen-admin' }))
    const props = pageProps(call, { requirements: REQUIREMENTS, onStartSession })
    await act(async () => { root.render(<PrototypePage {...props} />) })
    await flush()

    await pressElement(container.querySelector('[data-testid="prototype-portal-admin"]'))
    await pressElement(container.querySelector('[data-testid="prototype-action-regenerate-current"]'))
    expect(menuLabel('prototype-regen-scope')).toBe('仅管理端')
    expect(document.body.querySelector('[data-testid="prototype-regen-portal-user"]')).toBeNull()
    expect(document.body.querySelector('[data-testid="prototype-regen-portal-admin"]')).toBeNull()
    await pressElement(document.body.querySelector('[data-testid="prototype-regen-submit"]'))

    const syncs = callsOf(call, 'syncDesignSystem')
    expect(syncs.map(entry => (entry.input as { readonly portal: string }).portal)).toEqual(['user', 'admin'])
    expect((syncs[0]?.input as { readonly tokensCss: string }).tokensCss).toContain('--accent: #e1251b')
    expect((syncs[1]?.input as { readonly tokensCss: string }).tokensCss).toContain('--accent: #1d4ed8')
    expect(onStartSession).toHaveBeenCalledTimes(1)
    await finishSession(props, 'gen-admin')
    expect(onStartSession).toHaveBeenCalledTimes(2)
    const [prompt] = onStartSession.mock.calls[1] ?? []
    expect(prompt).toContain('经典规整')
    expect(prompt).not.toContain('柔和卡片')
    expect(prompt).toContain("portal 填 'admin'")
  })

  it('两端设备各自保存：用户端手机端、管理端桌面端分别注入提示词', async () => {
    const call = pageCall({ staged: null, committedHtml: HTML })
    const onStartSession = vi.fn(async () => ({ ok: true, message: 'started', sessionId: 'gen-device' }))
    const props = pageProps(call, { requirements: REQUIREMENTS, onStartSession })
    await act(async () => { root.render(<PrototypePage {...props} />) })
    await flush()

    await openRegen()
    expect(menuLabel('prototype-regen-device')).toBe('手机端')
    await chooseMenu('prototype-regen-device', 'mobile')
    await pressElement(document.body.querySelector('[data-testid="prototype-regen-portal-admin"]'))
    expect(menuLabel('prototype-regen-device')).toBe('桌面端')

    await pressElement(document.body.querySelector('[data-testid="prototype-regen-portal-user"]'))
    expect(menuLabel('prototype-regen-device')).toBe('手机端')
    expect(document.body.querySelector('[data-testid="prototype-regen-summary"]')?.textContent)
      .toBe('将生成：用户端（柔和卡片 · 手机端） + 管理端（经典规整 · 桌面端）')

    await pressElement(document.body.querySelector('[data-testid="prototype-regen-submit"]'))
    await finishSession(props, 'gen-device')
    const [prompt] = onStartSession.mock.calls[1] ?? []
    expect(prompt).toContain('设备形态：手机端')
    expect(prompt).not.toContain('设备形态：桌面端')
  })

  it('切换预设业务偏向即时刷新推荐、排序与错配提示', async () => {
    const call = pageCall({ staged: null, committedHtml: HTML })
    const onStartSession = vi.fn(async () => ({ ok: true, message: 'started', sessionId: 'gen-bias' }))
    const props = pageProps(call, { requirements: REQUIREMENTS, onStartSession })
    await act(async () => { root.render(<PrototypePage {...props} />) })
    await flush()

    await openRegen()
    await pressElement(document.body.querySelector('[data-testid="prototype-regen-bias-dashboard"]'))
    expect(document.body.querySelector('[data-testid="prototype-regen-bias-dashboard"]')?.getAttribute('data-selected')).toBe('true')
    // 选中的柔和卡片落到不推荐档，自动保持展开以便对照。
    expect(libraryOrder()).toEqual([
      'modern-glass', 'crisp-compact', 'minimal-linear', 'pixel-8bit',
      'soft-card', 'retro-winform', 'rpg-fantasy',
    ])

    await pressElement(document.body.querySelector('[data-testid="prototype-regen-library-card-soft-card"]'))
    expect(document.body.querySelector('[data-testid="prototype-regen-mismatch"]')?.textContent)
      .toContain('「数据看板」不推荐搭配「柔和卡片」，建议改用「现代微光」。')

    await pressElement(document.body.querySelector('[data-testid="prototype-regen-submit"]'))
    await finishSession(props, 'gen-bias')
    const [prompt] = onStartSession.mock.calls[1] ?? []
    expect(prompt).toContain('业务偏向：数据看板')
    expect(prompt).not.toContain('业务偏向：商城零售')
  })

  it('自定义业务偏向即时改写推荐与排序，并把原文注入提示词', async () => {
    const call = pageCall({ staged: null, committedHtml: HTML })
    const onStartSession = vi.fn(async () => ({ ok: true, message: 'started', sessionId: 'gen-custom' }))
    const props = pageProps(call, { requirements: REQUIREMENTS, onStartSession })
    await act(async () => { root.render(<PrototypePage {...props} />) })
    await flush()

    await openRegen()
    await setInputValue('prototype-regen-bias-custom', '高端酒旅营销页')
    expect(document.body.querySelector('[data-testid="prototype-regen-bias-mall"]')?.getAttribute('data-selected')).toBe('false')
    expect(libraryOrder()).toEqual(['modern-glass', 'crisp-compact', 'minimal-linear', 'soft-card'])

    await pressElement(document.body.querySelector('[data-testid="prototype-regen-submit"]'))
    await finishSession(props, 'gen-custom')
    const [prompt] = onStartSession.mock.calls[1] ?? []
    expect(prompt).toContain('业务偏向：高端酒旅营销页')
    expect(prompt).not.toContain('业务偏向：商城零售')
  })

  it('点选素材库不会改变稳定排序；不推荐搭配显示温和提示并可改用推荐', async () => {
    const call = pageCall({ staged: null, committedHtml: HTML })
    const onStartSession = vi.fn(async () => ({ ok: true, message: 'started', sessionId: 'gen-order' }))
    await act(async () => {
      root.render(<PrototypePage {...pageProps(call, { requirements: REQUIREMENTS, onStartSession })} />)
    })
    await flush()

    await openRegen()
    await pressElement(document.body.querySelector('[data-testid="prototype-regen-library-expand"]'))
    const before = libraryOrder()
    expect(before).toEqual([
      'soft-card', 'modern-glass', 'minimal-linear', 'pixel-8bit',
      'crisp-compact', 'retro-winform', 'rpg-fantasy',
    ])
    await pressElement(document.body.querySelector('[data-testid="prototype-regen-library-card-crisp-compact"]'))
    expect(libraryOrder()).toEqual(before)
    expect(document.body.querySelector('[data-testid="prototype-regen-library-card-crisp-compact"]')?.getAttribute('data-selected')).toBe('true')

    const mismatch = document.body.querySelector('[data-testid="prototype-regen-mismatch"]')
    expect(mismatch?.textContent).toContain('「商城零售」不推荐搭配「经典规整」，建议改用「柔和卡片」。')
    await pressElement(document.body.querySelector('[data-testid="prototype-regen-mismatch-fix"]'))
    expect(document.body.querySelector('[data-testid="prototype-regen-mismatch"]')).toBeNull()
    expect(document.body.querySelector('[data-testid="prototype-regen-library-card-soft-card"]')?.getAttribute('data-selected')).toBe('true')
    expect(libraryOrder()).toEqual(before)
  })

  it('合并输入框提取首个网址抓样式，其余文本作为补充说明', async () => {
    const call = pageCall({ staged: null, committedHtml: HTML })
    const onStartSession = vi.fn(async () => ({ ok: true, message: 'started', sessionId: 'gen-url' }))
    const props = pageProps(call, { requirements: REQUIREMENTS, onStartSession })
    await act(async () => { root.render(<PrototypePage {...props} />) })
    await flush()

    await openRegen()
    await setTextAreaValue('prototype-regen-extra', 'https://example.com 保留顶部导航，增加筛选栏')
    await pressElement(document.body.querySelector('[data-testid="prototype-regen-submit"]'))
    expect(onStartSession).toHaveBeenCalledTimes(1)
    expect(call).toHaveBeenCalledWith('prototype', 'prefetch', { input: { url: 'https://example.com' } })
    await finishSession(props, 'gen-url')
    const [prompt] = onStartSession.mock.calls[1] ?? []
    expect(prompt).toContain('参考网页：https://example.com')
    expect(prompt).toContain('【用户补充要求】')
    expect(prompt).toContain('保留顶部导航，增加筛选栏')
  })

  it('合并输入框没有网址时不抓样式，文本仍作为补充说明', async () => {
    const call = pageCall({ staged: null, committedHtml: HTML })
    const onStartSession = vi.fn(async () => ({ ok: true, message: 'started', sessionId: 'gen-note' }))
    const props = pageProps(call, { requirements: REQUIREMENTS, onStartSession })
    await act(async () => { root.render(<PrototypePage {...props} />) })
    await flush()

    await openRegen()
    await setTextAreaValue('prototype-regen-extra', '增加筛选栏并保留顶部导航')
    await pressElement(document.body.querySelector('[data-testid="prototype-regen-submit"]'))
    expect(onStartSession).toHaveBeenCalledTimes(1)
    expect(callsOf(call, 'prefetch')).toHaveLength(0)
    await finishSession(props, 'gen-note')
    const [prompt] = onStartSession.mock.calls[1] ?? []
    expect(prompt).toContain('增加筛选栏并保留顶部导航')
    expect(prompt).not.toContain('参考网页：')
  })

  it('右侧预览随素材库与亮暗切换更新，且不含任何外部资源', async () => {
    const call = pageCall({ staged: null, committedHtml: HTML })
    const onStartSession = vi.fn(async () => ({ ok: true, message: 'started', sessionId: 'gen-preview' }))
    await act(async () => {
      root.render(<PrototypePage {...pageProps(call, { requirements: REQUIREMENTS, onStartSession })} />)
    })
    await flush()

    await openRegen()
    const preview = document.body.querySelector('iframe[data-testid="prototype-regen-preview"]')
    expect(preview?.getAttribute('data-library')).toBe('soft-card')
    const light = preview?.getAttribute('srcdoc') ?? ''
    expect(light).toContain('--accent: #e1251b')
    expect(light).toContain('data-theme="light"')
    expect(light).toContain('overflow: hidden')
    expect(light).not.toContain('http://')
    expect(light).not.toContain('https://')
    expect(light).not.toContain('<script')

    await pressElement(document.body.querySelector('[data-testid="prototype-regen-preview-theme"]'))
    const dark = document.body.querySelector('iframe[data-testid="prototype-regen-preview"]')
    expect(dark?.getAttribute('data-preview-theme')).toBe('dark')
    expect(dark?.getAttribute('srcdoc')).toContain('data-theme="dark"')

    await pressElement(document.body.querySelector('[data-testid="prototype-regen-library-card-modern-glass"]'))
    const switched = document.body.querySelector('iframe[data-testid="prototype-regen-preview"]')
    expect(switched?.getAttribute('data-library')).toBe('modern-glass')
    expect(switched?.getAttribute('srcdoc')).toContain('--accent: #006fee')
  })

  it('增量补充指定需求：把当前正式版 HTML 与目标需求正文一起发给后台，并在结束后自动切到待确认修改', async () => {
    const view: { staged: typeof STAGED | null; committedHtml: string | null } = { staged: null, committedHtml: HTML }
    const call = pageCall(view)
    const onStartSession = vi.fn(async () => ({ ok: true, message: 'started', sessionId: 'gen-2' }))
    const onOpenSession = vi.fn()
    const baseProps = pageProps(call, {
      requirements: REQUIREMENTS,
      sessions: [],
      onStartSession,
      onOpenSession,
    })
    await act(async () => { root.render(<PrototypePage {...baseProps} />) })
    await flush()

    await openRegen()
    // 单端增量只跑目标端，不触发双端串联，便于断言结束后自动切到待确认修改。
    await chooseMenu('prototype-regen-scope', 'user')
    await chooseMenu('prototype-regen-mode', 'incremental')
    expect(menuLabel('prototype-regen-mode')).toBe('增量补充')

    const select = document.body.querySelector('[data-testid="prototype-regen-target-select"] select') as HTMLSelectElement
    await act(async () => {
      select.value = 'REQ-02'
      select.dispatchEvent(new Event('change', { bubbles: true }))
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    await flush()

    await pressElement(document.body.querySelector('[data-testid="prototype-regen-submit"]'))
    expect(onStartSession).toHaveBeenCalledTimes(1)
    await finishSession(baseProps, 'gen-2')
    expect(onStartSession).toHaveBeenCalledTimes(2)
    const [prompt] = onStartSession.mock.calls[1] ?? []
    expect(prompt).toContain('增量补充')
    expect(prompt).toContain('REQ-02')
    expect(prompt).toContain('报销审批')
    expect(prompt).toContain('.spec/requirements/REQ-02.md')
    expect(prompt).not.toContain('支持差旅报销提交与审批')
    expect(prompt).toContain('.spec/prototypes/__project__/index.html')
    expect(prompt).not.toContain(HTML)

    await act(async () => {
      root.render(
        <PrototypePage
          {...baseProps}
          sessions={[{
            sessionId: 'gen-2',
            title: '原型生成',
            running: true,
            updatedAt: '2026-11-24T00:00:00.000Z',
          }]}
        />,
      )
    })
    await flush()
    expect(container.querySelector('[data-testid="prototype-action-regenerate"] .prototype-spin')).not.toBeNull()
    // 顶部不再画生成横幅；已有正式版时画布保持可见，进度只在悬浮卡里。
    expect(container.querySelector('[data-testid="prototype-generating-bar"]')).toBeNull()
    expect(container.querySelector('[data-testid="prototype-page-iframe"]')).not.toBeNull()

    // 模拟后台产出暂存原型，会话结束时应自动从「当前正式版」切换到「待确认修改」。
    view.staged = STAGED
    await act(async () => {
      root.render(
        <PrototypePage
          {...baseProps}
          sessions={[{
            sessionId: 'gen-2',
            title: '原型生成',
            running: false,
            updatedAt: '2026-11-24T00:00:01.000Z',
          }]}
        />,
      )
    })
    await flush()
    expect(container.querySelector('[data-testid="prototype-version-staged"]')?.getAttribute('aria-current')).toBe('true')
    expect(container.querySelector('iframe[data-testid="prototype-page-iframe"]')?.getAttribute('srcdoc')).toContain('暂存页脚')
    expect(container.querySelector('[data-testid="prototype-page-notice-row"]')).toBeNull()
    expect(document.body.querySelector('[data-testid="requirement-op-success"]')).not.toBeNull()
  })

  it('生成会话结束但未产出暂存原型时，提示并可点击查看生成过程', async () => {
    const call = pageCall({ staged: null, committedHtml: HTML })
    const onStartSession = vi.fn(async () => ({ ok: true, message: 'started', sessionId: 'gen-empty' }))
    const onOpenSession = vi.fn()
    const baseProps = pageProps(call, {
      requirements: REQUIREMENTS,
      sessions: [],
      onStartSession,
      onOpenSession,
    })
    await act(async () => { root.render(<PrototypePage {...baseProps} />) })
    await flush()

    await openRegen()
    await pressElement(document.body.querySelector('[data-testid="prototype-regen-submit"]'))

    // 蓝图结束（读不到 → 降级整端），整端会话结束仍没有暂存产出。
    await finishSession(baseProps, 'gen-empty')
    expect(onStartSession).toHaveBeenCalledTimes(2)
    await finishSession(baseProps, 'gen-empty')

    expect(container.querySelector('[data-testid="prototype-page-warning"]')?.textContent).toContain('尚未产出待确认原型')
    expect(container.querySelector('[data-testid="prototype-page-notice-row"]')).toBeNull()
    await pressElement(document.body.querySelector('[data-testid="requirement-op-timeout-session"]'))
    expect(onOpenSession).toHaveBeenCalledWith('gen-empty')
  })

  it('参考网址抓取失败只给温和提示，不阻塞生成', async () => {
    const baseCall = pageCall({ staged: null, committedHtml: HTML })
    const call = vi.fn(async (namespace: string, method: string, args: Record<string, unknown>) => {
      if (namespace === 'prototype' && method === 'prefetch') {
        return { ok: false as const, error: { code: 'FETCH_FAILED', message: '目标站点不可达' } }
      }
      return baseCall(namespace, method, args)
    }) as unknown as ReturnType<typeof pageCall>
    const onStartSession = vi.fn(async () => ({ ok: true, message: 'started', sessionId: 'gen-warn' }))
    await act(async () => {
      root.render(<PrototypePage {...pageProps(call, { requirements: REQUIREMENTS, onStartSession })} />)
    })
    await flush()

    await openRegen()
    await setTextAreaValue('prototype-regen-extra', 'https://unreachable.example')
    await pressElement(document.body.querySelector('[data-testid="prototype-regen-submit"]'))

    expect(onStartSession).toHaveBeenCalledTimes(1)
    expect(container.querySelector('[data-testid="prototype-page-warning"]')?.textContent)
      .toContain('参考网址没抓到样式')
  })

  it('设计系统落盘失败时给人话提示且不发起生成', async () => {
    const baseCall = pageCall({ staged: null, committedHtml: HTML })
    const call = vi.fn(async (namespace: string, method: string, args: Record<string, unknown>) => {
      if (namespace === 'prototype' && method === 'syncDesignSystem') {
        return { ok: false as const, error: { code: 'WRITE_FAILED', message: '规格目录只读' } }
      }
      return baseCall(namespace, method, args)
    }) as unknown as ReturnType<typeof pageCall>
    const onStartSession = vi.fn(async () => ({ ok: true, message: 'started', sessionId: 'gen-sync' }))
    await act(async () => {
      root.render(<PrototypePage {...pageProps(call, { requirements: REQUIREMENTS, onStartSession })} />)
    })
    await flush()

    await openRegen()
    await pressElement(document.body.querySelector('[data-testid="prototype-regen-submit"]'))

    expect(onStartSession).not.toHaveBeenCalled()
    expect(container.querySelector('[data-testid="prototype-page-warning"]')?.textContent)
      .toContain('设计系统落盘失败')
    expect(container.querySelector('[data-testid="prototype-page-warning"]')?.textContent).toContain('规格目录只读')
  })

  it('分片全部跑完但暂存未更新时先本地装配：切到待确认修改并逐条列出缺失项', async () => {
    const view: ViewState = { staged: null, committedHtml: null }
    const call = pageCall(view, [], { blueprint: blueprintJson(8, 0) }, {
      warnings: [{ code: 'MISSING_FEATURES', message: '缺少 user.f7（用户功能7）' }],
    })
    const ids = ['gen-blueprint', 'gen-shell', 'gen-c1', 'gen-c2']
    let started = 0
    const onStartSession = vi.fn(async () => {
      const sessionId = ids[started] ?? 'gen-extra'
      started += 1
      return { ok: true, message: 'started', sessionId }
    })
    const props = pageProps(call, { requirements: REQUIREMENTS, sessions: [], onStartSession })
    await act(async () => { root.render(<PrototypePage {...props} />) })
    await flush()

    await pressElement(container.querySelector('[data-testid="prototype-page-empty-generate"]'))
    expect(document.body.querySelector('[data-testid="prototype-regen-modal"]')).not.toBeNull()
    await chooseMenu('prototype-regen-scope', 'user')
    await pressElement(document.body.querySelector('[data-testid="prototype-regen-submit"]'))
    await finishSession(props, 'gen-blueprint')
    await finishSession(props, 'gen-shell')
    await finishSession(props, 'gen-c1')
    await finishSession(props, 'gen-c2')

    expect(call).toHaveBeenCalledWith('prototype', 'reassemble', {
      input: { sessionId: 'session-1', allowPartial: true },
    })
    expect(container.querySelector('[data-testid="prototype-page-warning"]')).toBeNull()
    expect(container.querySelector('[data-testid="prototype-version-staged"]')?.getAttribute('aria-current')).toBe('true')
    const notice = container.querySelector('[data-testid="prototype-assembly-notice"]')
    expect(notice?.textContent).toContain('已装配，但仍有缺失项')
    expect(container.querySelector('[data-testid="prototype-assembly-notice-item"]')?.textContent)
      .toContain('缺少 user.f7')
    expect(document.body.querySelector('[data-testid="operation-cards"] .op-status')?.textContent)
      .toBe('已生成，待确认')
  })

  it('本地装配被阻断时失败条给出原因、进度与三个恢复动作', async () => {
    const view: ViewState = { staged: null, committedHtml: null }
    const call = pageCall(view, [], { blueprint: blueprintJson(8, 0) }, { staged: false })
    const ids = ['gen-blueprint', 'gen-shell', 'gen-c1', 'gen-c2']
    let started = 0
    const onStartSession = vi.fn(async () => {
      const sessionId = ids[started] ?? 'gen-extra'
      started += 1
      return { ok: true, message: 'started', sessionId }
    })
    const onOpenSession = vi.fn()
    const props = pageProps(call, { requirements: REQUIREMENTS, sessions: [], onStartSession, onOpenSession })
    await act(async () => { root.render(<PrototypePage {...props} />) })
    await flush()

    await pressElement(container.querySelector('[data-testid="prototype-page-empty-generate"]'))
    expect(document.body.querySelector('[data-testid="prototype-regen-modal"]')).not.toBeNull()
    await chooseMenu('prototype-regen-scope', 'user')
    await pressElement(document.body.querySelector('[data-testid="prototype-regen-submit"]'))
    await finishSession(props, 'gen-blueprint')
    await finishSession(props, 'gen-shell')
    await finishSession(props, 'gen-c1')
    await finishSession(props, 'gen-c2')

    const warning = container.querySelector('[data-testid="prototype-page-warning"]')
    expect(warning?.textContent).toContain('这一轮生成没有走完')
    expect(container.querySelector('[data-testid="prototype-failure-reason"]')?.textContent)
      .toContain('本地没有可装配的原型外壳或分片文件')
    expect(container.querySelector('[data-testid="prototype-failure-progress"]')?.textContent)
      .toContain('卡在')
    expect(container.querySelector('[data-testid="prototype-reassemble-run"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="prototype-resume-run"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="prototype-failure-session"]')).not.toBeNull()

    await pressElement(container.querySelector('[data-testid="prototype-failure-session"]'))
    expect(onOpenSession).toHaveBeenCalledWith('gen-c2')
  })

  it('从历史页续跑时按台账重建剩余计划：已落盘步骤标绿并从第一个缺失分片继续', async () => {
    const projectPath = 'E:/Projects/LCoder/lcoder/seed-sandbox/resume-ledger'
    const startedAt = Date.now() - 60_000
    const baseCall = pageCall({ staged: null, committedHtml: null }, [], { blueprint: blueprintJson(9, 0) })
    const settled = new Set([
      '.spec/prototypes/__project__/portals/user/shell.html',
      '.spec/prototypes/__project__/portals/user/chunks/c1.js',
      '.spec/prototypes/__project__/portals/user/chunks/c2.js',
    ])
    const call = vi.fn(async (namespace: string, method: string, args: Record<string, unknown>) => {
      if (namespace === 'workspaceFiles' && method === 'stat') {
        const path = typeof args.path === 'string' ? args.path : ''
        if (!settled.has(path)) {
          return { ok: false as const, error: { code: 'workspace-file/not-found', message: '缺少产物' } }
        }
        // `dsh-fs-local` 的版本标记：dev:ino:size:mtimeNs:ctimeNs。
        const mtimeNs = Math.trunc((startedAt + 5_000) * 1_000_000)
        return { ok: true as const, value: { version: `1:2:512:${String(mtimeNs)}:3` } }
      }
      return baseCall(namespace, method, args)
    })
    const run = createTaskRun({
      projectPath,
      kind: 'prototype',
      title: '生成项目原型（用户端）',
      agentPreset: 'maniu-prototype',
      startedAt,
      steps: [{
        stepId: 'blueprint',
        role: 'orchestrator',
        stageLabel: '梳理功能清单',
        label: '梳理功能清单',
        sessionId: 'gen-blueprint',
        status: 'done',
      }],
    })
    appendRunSteps(projectPath, run.runId, [
      { stepId: 'shell-user', role: 'subtask', stageLabel: '用户端', label: '绘制用户端外壳', sessionId: 'gen-shell', status: 'done' },
      { stepId: 'chunk-user-c1', role: 'subtask', stageLabel: '用户端', label: '绘制用户端第 1 片', sessionId: 'gen-c1', status: 'done' },
      { stepId: 'chunk-user-c2', role: 'subtask', stageLabel: '用户端', label: '绘制用户端第 2 片', sessionId: 'gen-c2', status: 'done' },
      { stepId: 'chunk-user-c3', role: 'subtask', stageLabel: '用户端', label: '绘制用户端第 3 片', sessionId: 'gen-c3', status: 'running' },
    ])
    const ledger = listTaskRuns(projectPath)[0]
    if (ledger === undefined) throw new Error('缺少台账样本')
    const onStartSession = vi.fn(async () => ({ ok: true, message: 'started', sessionId: 'gen-resume' }))
    type ResumeHandler = (target: TaskRunRecord) => Promise<{ readonly ok: boolean; readonly message: string }>
    const registered: { current: ResumeHandler | null } = { current: null }
    const onResumeHandle = vi.fn((handler: ResumeHandler | null) => { registered.current = handler })
    const props = pageProps(call, { projectPath, requirements: REQUIREMENTS, onStartSession, onResumeHandle })
    await act(async () => { root.render(<PrototypePage {...props} />) })
    await flush()

    const handler = registered.current
    if (handler === null) throw new Error('原型页没有注册续跑入口')
    let result: { readonly ok: boolean; readonly message: string } | undefined
    await act(async () => { result = await handler(ledger) })
    await flush()

    expect(result?.ok).toBe(true)
    expect(onStartSession).toHaveBeenCalledTimes(1)
    const [prompt] = onStartSession.mock.calls[0] ?? []
    expect(prompt).toContain('分片 c3')
    // 续跑只发新一步的生成会话，不向蓝图或前几步的旧会话补发继续指令。
    expect(call.mock.calls.some(([namespace, method]) => namespace === 'session' && method === 'prompt')).toBe(false)

    const after = listTaskRuns(projectPath).find(item => item.runId === ledger.runId)
    expect(after?.steps.find(step => step.stepId === 'shell-user')?.status).toBe('done')
    expect(after?.steps.find(step => step.stepId === 'chunk-user-c1')?.status).toBe('done')
    expect(after?.steps.find(step => step.stepId === 'chunk-user-c2')?.status).toBe('done')
    const resumed = after?.steps.find(step => step.stepId === 'chunk-user-c3')
    expect(resumed?.status).toBe('running')
    expect(resumed?.sessionId).toBe('gen-resume')
  })

  it('空态探测到本地未收尾分片时提供一键装配预览', async () => {
    const view: ViewState = { staged: null, committedHtml: null, hasPendingPortals: true }
    const call = pageCall(view, [], {}, {})
    await act(async () => { root.render(<PrototypePage {...pageProps(call, { requirements: REQUIREMENTS })} />) })
    await flush()

    expect(container.querySelector('[data-testid="prototype-page-empty"]')?.textContent)
      .toContain('本地已有未收尾的分片成果')
    await pressElement(container.querySelector('[data-testid="prototype-page-assemble-pending"]'))
    expect(call).toHaveBeenCalledWith('prototype', 'reassemble', {
      input: { sessionId: 'session-1', allowPartial: true },
    })
    expect(container.querySelector('[data-testid="prototype-version-staged"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="prototype-page-iframe"]')).not.toBeNull()
  })
})

describe('单端 / 双端对称闭环', () => {
  const REQUIREMENTS: readonly RequirementDocRow[] = [{
    ...ROW,
    id: 'REQ-01',
    title: '自营商城',
    text: '# 自营商城\n\n商品列表、购物车、下单、支付与促销活动。',
    state: 'confirmed',
  }]

  it('双端原型显示端 Tab 与「仅改当前端」', async () => {
    const call = pageCall({ staged: null, committedHtml: HTML }, [])
    const onStartSession = vi.fn(async () => ({ ok: true, message: 'started', sessionId: 'gen-both' }))
    await act(async () => { root.render(<PrototypePage {...pageProps(call, { requirements: REQUIREMENTS, onStartSession })} />) })
    await flush()

    expect(container.querySelector('[data-testid="prototype-portal-user"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="prototype-portal-admin"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="prototype-action-regenerate-current"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="prototype-add-admin-portal"]')).toBeNull()
    expect(container.querySelector('[data-testid="prototype-add-user-portal"]')).toBeNull()
  })

  it('仅用户端时隐藏端 Tab 与「仅改当前端」，提供「+ 补充管理端」并预置增量双端补充模式', async () => {
    const call = pageCall({ staged: null, committedHtml: USER_ONLY_HTML })
    const onStartSession = vi.fn(async () => ({ ok: true, message: 'started', sessionId: 'gen-supp-admin' }))
    const props = pageProps(call, { requirements: REQUIREMENTS, onStartSession })
    await act(async () => { root.render(<PrototypePage {...props} />) })
    await flush()

    expect(container.querySelector('[data-testid="prototype-portal-user"]')).toBeNull()
    expect(container.querySelector('[data-testid="prototype-portal-admin"]')).toBeNull()
    expect(container.querySelector('[data-testid="prototype-action-regenerate-current"]')).toBeNull()
    const addAdmin = container.querySelector('[data-testid="prototype-add-admin-portal"]')
    expect(addAdmin?.textContent).toBe('+ 补充管理端')

    await pressElement(addAdmin)
    const modal = document.body.querySelector('[data-testid="prototype-regen-modal"]')
    expect(modal?.getAttribute('data-supplement-portal')).toBe('admin')
    expect(document.body.querySelector('[data-testid="prototype-regen-scope-label"]')?.textContent).toBe('双端')
    expect(document.body.querySelector('[data-testid="prototype-regen-mode-label"]')?.textContent).toBe('增量补充')
    expect(document.body.querySelector('[data-testid="prototype-regen-portal-admin"]')?.getAttribute('aria-selected')).toBe('true')
    expect(document.body.querySelector('[data-testid="prototype-regen-summary"]')?.textContent)
      .toBe('将生成：用户端（柔和卡片 · 手机端） + 管理端（经典规整 · 桌面端）')

    await pressElement(document.body.querySelector('[data-testid="prototype-regen-submit"]'))
    expect(onStartSession).toHaveBeenCalledTimes(1)
    await finishSession(props, 'gen-supp-admin')
    const [prompt] = onStartSession.mock.calls[1] ?? []
    expect(prompt).toContain('增量补充')
    expect(prompt).toContain('保留已存在端')
    expect(prompt).toContain('宿主会把两端装配')
    expect(prompt).toContain('.spec/prototypes/__project__/index.html')
    expect(prompt).not.toContain(USER_ONLY_HTML)
    const syncs = callsOf(call, 'syncDesignSystem')
    expect(syncs.map(entry => (entry.input as { readonly portal: string }).portal)).toEqual(['user', 'admin'])
  })

  it('仅管理端时对称隐藏端 Tab，提供「+ 补充用户端」并切到用户端 Tab', async () => {
    const call = pageCall({ staged: null, committedHtml: ADMIN_ONLY_HTML })
    const onStartSession = vi.fn(async () => ({ ok: true, message: 'started', sessionId: 'gen-supp-user' }))
    const props = pageProps(call, { requirements: REQUIREMENTS, onStartSession })
    await act(async () => { root.render(<PrototypePage {...props} />) })
    await flush()

    expect(container.querySelector('[data-testid="prototype-portal-user"]')).toBeNull()
    expect(container.querySelector('[data-testid="prototype-portal-admin"]')).toBeNull()
    expect(container.querySelector('[data-testid="prototype-action-regenerate-current"]')).toBeNull()
    const addUser = container.querySelector('[data-testid="prototype-add-user-portal"]')
    expect(addUser?.textContent).toBe('+ 补充用户端')

    await pressElement(addUser)
    expect(document.body.querySelector('[data-testid="prototype-regen-modal"]')?.getAttribute('data-supplement-portal')).toBe('user')
    expect(document.body.querySelector('[data-testid="prototype-regen-portal-user"]')?.getAttribute('aria-selected')).toBe('true')

    await pressElement(document.body.querySelector('[data-testid="prototype-regen-submit"]'))
    expect(onStartSession).toHaveBeenCalledTimes(1)
    await finishSession(props, 'gen-supp-user')
    const [prompt] = onStartSession.mock.calls[1] ?? []
    expect(prompt).toContain('保留已存在端')
    expect(prompt).toContain('宿主会把两端装配')
    expect(prompt).toContain('.spec/prototypes/__project__/index.html')
    expect(prompt).not.toContain(ADMIN_ONLY_HTML)
    expect(callsOf(call, 'syncDesignSystem').map(entry => (entry.input as { readonly portal: string }).portal))
      .toEqual(['user', 'admin'])
  })

  it('历史老原型没有端标识时隐藏端 Tab 与「仅改当前端」，也不显示补充死按钮', async () => {
    const call = pageCall({ staged: null, committedHtml: LEGACY_HTML }, [])
    await act(async () => { root.render(<PrototypePage {...pageProps(call, { requirements: REQUIREMENTS })} />) })
    await flush()

    expect(container.querySelector('[data-testid="prototype-portal-user"]')).toBeNull()
    expect(container.querySelector('[data-testid="prototype-portal-admin"]')).toBeNull()
    expect(container.querySelector('[data-testid="prototype-action-regenerate-current"]')).toBeNull()
    expect(container.querySelector('[data-testid="prototype-add-admin-portal"]')).toBeNull()
    expect(container.querySelector('[data-testid="prototype-add-user-portal"]')).toBeNull()
  })
})

describe('画布双端、设备与管理端消息同步', () => {
  const REQUIREMENTS_FOR_MISMATCH: readonly RequirementDocRow[] = [{
    ...ROW,
    id: 'REQ-01',
    title: '自营商城',
    text: '# 自营商城\n\n商品列表、购物车、下单、支付与促销活动。',
    state: 'confirmed',
  }]

  it('业务端切换与主题变化都通过 postMessage 推给原型 iframe，加载完成后也补发一次', async () => {
    document.documentElement.classList.remove('dark')
    const call = pageCall({ staged: null, committedHtml: HTML }, [])
    await act(async () => { root.render(<PrototypePage {...pageProps(call)} />) })
    await flush()

    const frame = container.querySelector<HTMLIFrameElement>('iframe[data-testid="prototype-page-iframe"]')
    expect(frame).not.toBeNull()
    const target = frame?.contentWindow
    expect(target).not.toBeNull()
    const postMessage = vi.fn()
    Object.defineProperty(target, 'postMessage', { configurable: true, value: postMessage })

    await act(async () => {
      frame?.dispatchEvent(new Event('load'))
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    expect(postMessage).toHaveBeenCalledWith({ type: 'switch-portal', portal: 'user' }, '*')
    expect(postMessage).toHaveBeenCalledWith({ type: 'set-theme', theme: 'light' }, '*')

    postMessage.mockClear()
    await pressElement(container.querySelector('[data-testid="prototype-portal-admin"]'))
    expect(postMessage).toHaveBeenCalledWith({ type: 'switch-portal', portal: 'admin' }, '*')

    // 管理端默认桌面预览，切端会联动换成宽屏 iframe；重新拿到新窗口再验证主题消息。
    const adminPostMessage = vi.fn()
    const adminTarget = container.querySelector<HTMLIFrameElement>('iframe[data-testid="prototype-page-iframe"]')?.contentWindow
    if (adminTarget !== null && adminTarget !== undefined) {
      Object.defineProperty(adminTarget, 'postMessage', { configurable: true, value: adminPostMessage })
    }
    postMessage.mockClear()
    await act(async () => {
      document.documentElement.classList.add('dark')
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    await flush()
    expect(adminPostMessage).toHaveBeenCalledWith({ type: 'set-theme', theme: 'dark' }, '*')
  })

  it('桌面端铺满，手机与平板套严格等比设备框，预设、翻转与自定义尺寸即时生效', async () => {
    const call = pageCall({ staged: null, committedHtml: HTML }, [])
    await act(async () => { root.render(<PrototypePage {...pageProps(call)} />) })
    await flush()
    // 用户端默认手机框；切到桌面端后铺满宽屏。
    expect(container.querySelector('[data-testid="prototype-device-caption"]')?.textContent).toBe('标准屏 · 390 × 844')
    expect(container.querySelector('[data-testid="prototype-device-frame"]')).not.toBeNull()

    // 平板默认 iPad Air：内屏 820×1180，外框四边各 10px 即 840×1200。
    await pressElement(container.querySelector('[data-testid="prototype-device-tablet"]'))
    const frame = container.querySelector('[data-testid="prototype-device-frame"]')
    expect(frame?.className).toContain('prototype-device-frame-tablet')
    expect(frame?.getAttribute('style')).toContain('840px')
    expect(frame?.getAttribute('style')).toContain('1200px')
    const screen = container.querySelector('[data-testid="prototype-device-screen"]')
    expect(screen?.getAttribute('style')).toContain('820px')
    expect(screen?.getAttribute('style')).toContain('1180px')
    expect(container.querySelector('[data-testid="prototype-device-caption"]')?.textContent).toBe('iPad Air · 820 × 1180')

    const sizeSelect = container.querySelector('[data-testid="prototype-device-size"] select') as HTMLSelectElement
    expect([...sizeSelect.options].map(option => option.value).filter(value => value !== '').sort()).toEqual(
      ['custom', 'tablet-air', 'tablet-android', 'tablet-mini', 'tablet-pro'],
    )
    await act(async () => {
      sizeSelect.value = 'tablet-pro'
      sizeSelect.dispatchEvent(new Event('change', { bubbles: true }))
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    await flush()
    expect(container.querySelector('[data-testid="prototype-device-caption"]')?.textContent).toBe('iPad Pro · 1024 × 1366')

    await pressElement(container.querySelector('[data-testid="prototype-device-flip"]'))
    expect(container.querySelector('[data-testid="prototype-device-screen"]')?.getAttribute('style')).toContain('1366px')
    expect(container.querySelector('[data-testid="prototype-device-caption"]')?.textContent).toBe('iPad Pro · 1366 × 1024')

    await pressElement(container.querySelector('[data-testid="prototype-device-mobile"]'))
    expect(container.querySelector('[data-testid="prototype-device-caption"]')?.textContent).toBe('标准屏 · 390 × 844')
    expect(container.querySelector('[data-testid="prototype-device-frame"]')?.getAttribute('style')).toContain('410px')

    await pressElement(container.querySelector('[data-testid="prototype-device-desktop"]'))
    expect(container.querySelector('[data-testid="prototype-device-caption"]')).toBeNull()
    expect(container.querySelector('[data-testid="prototype-device-frame"]')).toBeNull()
  })

  it('切到管理端自动换桌面预览，切回用户端恢复手机框', async () => {
    const call = pageCall({ staged: null, committedHtml: HTML }, [])
    await act(async () => { root.render(<PrototypePage {...pageProps(call)} />) })
    await flush()
    expect(container.querySelector('[data-testid="prototype-device-caption"]')?.textContent).toBe('标准屏 · 390 × 844')

    await pressElement(container.querySelector('[data-testid="prototype-portal-admin"]'))
    expect(container.querySelector('[data-testid="prototype-device-frame"]')).toBeNull()
    expect(container.querySelector('[data-testid="prototype-device-caption"]')).toBeNull()

    await pressElement(container.querySelector('[data-testid="prototype-portal-user"]'))
    expect(container.querySelector('[data-testid="prototype-device-caption"]')?.textContent).toBe('标准屏 · 390 × 844')
  })

  it('自定义尺寸即时生效并钳制在 280..2560', async () => {
    const call = pageCall({ staged: null, committedHtml: HTML }, [])
    await act(async () => { root.render(<PrototypePage {...pageProps(call)} />) })
    await flush()

    await pressElement(container.querySelector('[data-testid="prototype-device-tablet"]'))
    const sizeSelect = container.querySelector('[data-testid="prototype-device-size"] select') as HTMLSelectElement
    await act(async () => {
      sizeSelect.value = 'custom'
      sizeSelect.dispatchEvent(new Event('change', { bubbles: true }))
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    await flush()

    const widthInput = container.querySelector('[data-testid="prototype-device-custom-width"]') as HTMLInputElement
    expect(widthInput.value).toBe('820')
    expect(container.querySelector('[data-testid="prototype-device-custom-hint"]')).toBeNull()

    await act(async () => {
      // oxlint-disable-next-line typescript/unbound-method -- 原生 value setter 要绑定到该控件。
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
      setter?.call(widthInput, '3000')
      widthInput.dispatchEvent(new Event('input', { bubbles: true }))
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    await flush()
    expect(container.querySelector('[data-testid="prototype-device-caption"]')?.textContent).toBe('自定义尺寸 · 2560 × 1180')
    expect(container.querySelector('[data-testid="prototype-device-custom-hint"]')?.textContent).toContain('280')

    // 失焦后输入框回写钳制后的值，提示随之消失。
    await act(async () => {
      widthInput.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    await flush()
    expect((container.querySelector('[data-testid="prototype-device-custom-width"]') as HTMLInputElement).value).toBe('2560')
    expect(container.querySelector('[data-testid="prototype-device-custom-hint"]')).toBeNull()

    const heightInput = container.querySelector('[data-testid="prototype-device-custom-height"]') as HTMLInputElement
    await act(async () => {
      // oxlint-disable-next-line typescript/unbound-method -- 原生 value setter 要绑定到该控件。
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
      setter?.call(heightInput, '100')
      heightInput.dispatchEvent(new Event('input', { bubbles: true }))
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    await flush()
    expect(container.querySelector('[data-testid="prototype-device-caption"]')?.textContent).toBe('自定义尺寸 · 2560 × 280')
  })

  it('按舞台可用空间等比缩小，并追加缩放百分比', async () => {
    const call = pageCall({ staged: null, committedHtml: HTML }, [])
    await act(async () => { root.render(<PrototypePage {...pageProps(call)} />) })
    await flush()

    const stage = container.querySelector('.prototype-canvas-stage')
    expect(stage).not.toBeNull()
    Object.defineProperty(stage, 'clientWidth', { configurable: true, value: 1000 })
    Object.defineProperty(stage, 'clientHeight', { configurable: true, value: 600 })

    await pressElement(container.querySelector('[data-testid="prototype-device-desktop"]'))
    await pressElement(container.querySelector('[data-testid="prototype-device-mobile"]'))
    // (600 - 48) / 864 = 0.6389，取 64%。
    expect(container.querySelector('[data-testid="prototype-device-caption"]')?.textContent).toBe('标准屏 · 390 × 844 · 64%')
    const frameStyle = container.querySelector('[data-testid="prototype-device-frame"]')?.getAttribute('style') ?? ''
    expect(frameStyle).toContain('scale(0.6388')
    const scaleStyle = container.querySelector('.prototype-device-scale')?.getAttribute('style') ?? ''
    expect(scaleStyle).toContain('261.')
  })

  it('推荐错配时给出温和提示并可一键采用推荐', async () => {
    const call = pageCall({ staged: null, committedHtml: HTML }, [])
    const onStartSession = vi.fn(async () => ({ ok: true, message: 'started', sessionId: 'gen-mismatch' }))
    await act(async () => {
      root.render(<PrototypePage {...pageProps(call, { requirements: REQUIREMENTS_FOR_MISMATCH, onStartSession })} />)
    })
    await flush()

    await pressElement(container.querySelector('[data-testid="prototype-action-regenerate"]'))
    await pressElement(document.body.querySelector('[data-testid="prototype-regen-library-expand"]'))
    await pressElement(document.body.querySelector('[data-testid="prototype-regen-library-card-crisp-compact"]'))

    const tip = document.body.querySelector('[data-testid="prototype-regen-mismatch"]')
    expect(tip?.textContent).toContain('不推荐搭配')
    expect(tip?.textContent).toContain('柔和卡片')
    await pressElement(document.body.querySelector('[data-testid="prototype-regen-mismatch-fix"]'))
    expect(document.body.querySelector('[data-testid="prototype-regen-library-card-soft-card"]')?.getAttribute('data-selected')).toBe('true')
    expect(document.body.querySelector('[data-testid="prototype-regen-mismatch"]')).toBeNull()
  })
})

describe('画布运行期自检与一键修复', () => {
  const AUDIT_ISSUES = [
    { kind: 'undefined-text', message: '页面文本出现 undefined', context: '商品价格 undefined 元' },
    { kind: 'overflow', message: '页面宽度存在横向溢出（超出 12 像素）', selector: 'div.price-card', delta: 12 },
    { kind: 'theme', message: '暗夜主题切换没有生效' },
    { kind: 'portal', message: '用户端与管理端切换没有生效' },
  ]

  /** 渲染页面、派发 iframe onLoad 并取回 150ms 后发出的 auditId。 */
  async function startAudit(props: PrototypePageProps): Promise<{
    readonly frame: HTMLIFrameElement
    readonly target: Window
    readonly postMessage: ReturnType<typeof vi.fn>
    readonly auditId: string
  }> {
    await act(async () => { root.render(<PrototypePage {...props} />) })
    await flush()
    const frame = container.querySelector<HTMLIFrameElement>('iframe[data-testid="prototype-page-iframe"]')
    expect(frame).not.toBeNull()
    const target = frame?.contentWindow
    expect(target).not.toBeNull()
    if (frame === null || target === null || target === undefined) throw new Error('缺少预览 iframe')
    const postMessage = vi.fn()
    Object.defineProperty(target, 'postMessage', { configurable: true, value: postMessage })
    await act(async () => {
      frame.dispatchEvent(new Event('load'))
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    // 主题与端同步立即发送，自检要等 150ms。
    expect(postMessage.mock.calls.some(([message]) => (message as { type?: string }).type === 'lcoder-run-audit')).toBe(false)
    await waitFor(180)
    const call = postMessage.mock.calls.find(([message]) => (message as { type?: string }).type === 'lcoder-run-audit')
    expect(call).toBeDefined()
    const auditId = (call?.[0] as { auditId: string }).auditId
    expect(auditId).not.toBe('')
    return { frame, target, postMessage, auditId }
  }

  it('暂存版加载后请求自检；只接受当前 iframe 与最新 auditId 的成功结果', async () => {
    const call = pageCall({ staged: STAGED, committedHtml: HTML })
    const { target, auditId } = await startAudit(pageProps(call))

    await dispatchAuditResult({}, { type: 'lcoder-audit-result', auditId, ok: false, issues: AUDIT_ISSUES })
    expect(container.querySelector('[data-testid="prototype-runtime-audit-bar"]')).toBeNull()
    await dispatchAuditResult(target, { type: 'lcoder-audit-result', auditId: 'stale-id', ok: false, issues: AUDIT_ISSUES })
    expect(container.querySelector('[data-testid="prototype-runtime-audit-bar"]')).toBeNull()

    await dispatchAuditResult(target, { type: 'lcoder-audit-result', auditId, ok: true, issues: [] })
    expect(container.querySelector('[data-testid="prototype-runtime-audit-ok"]')?.textContent).toBe('运行检查通过')
    expect(container.querySelector('[data-testid="prototype-runtime-audit-bar"]')).toBeNull()
  })

  it('失败结果显示最多三条明细，一键修复发起会话；修复失败保留诊断条，可手动忽略', async () => {
    const call = pageCall({ staged: STAGED, committedHtml: HTML })
    const onStartSession = vi.fn(async () => ({ ok: true, message: 'started', sessionId: 'fix-1' }))
    const props = pageProps(call, { requirements: [ROW], onStartSession })
    const { target, auditId } = await startAudit(props)
    await dispatchAuditResult(target, { type: 'lcoder-audit-result', auditId, ok: false, issues: AUDIT_ISSUES })

    const bar = container.querySelector('[data-testid="prototype-runtime-audit-bar"]')
    expect(bar).not.toBeNull()
    expect(bar?.textContent).toContain('检测到 4 项运行问题')
    expect(bar?.textContent).toContain('页面文本出现 undefined')
    expect(bar?.textContent).toContain('当前宽度存在横向溢出')
    expect(container.querySelectorAll('[data-testid="prototype-runtime-audit-issue"]')).toHaveLength(3)
    expect(container.querySelector('[data-testid="prototype-runtime-audit-issue"]')?.textContent).toContain('商品价格 undefined 元')

    await pressElement(container.querySelector('[data-testid="prototype-runtime-audit-fix"]'))
    expect(onStartSession).toHaveBeenCalledTimes(1)
    const [prompt, preset] = onStartSession.mock.calls[0] ?? []
    expect(preset).toBe('maniu-prototype')
    expect(prompt).toContain('只修这几项')
    expect(prompt).toContain('商品价格 undefined 元')
    expect(prompt).toContain('div.price-card')
    expect(prompt).toContain('prototype_stage')

    // 修复会话结束但没有新的暂存：诊断条保留，人仍可手动忽略。
    await finishSession(props, 'fix-1')
    expect(container.querySelector('[data-testid="prototype-runtime-audit-bar"]')).not.toBeNull()
    await pressElement(container.querySelector('[data-testid="prototype-runtime-audit-dismiss"]'))
    expect(container.querySelector('[data-testid="prototype-runtime-audit-bar"]')).toBeNull()
  })

  it('画布从 0 尺寸拿到真实尺寸时补发一次自检', async () => {
    interface SizedEntry { readonly contentRect: { readonly width: number; readonly height: number } }
    const created: { callback: (entries: readonly SizedEntry[]) => void }[] = []
    const original = globalThis.ResizeObserver
    Object.defineProperty(globalThis, 'ResizeObserver', {
      configurable: true,
      value: class {
        constructor(callback: (entries: readonly SizedEntry[]) => void) {
          created.push({ callback })
        }
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
      },
    })
    try {
      const call = pageCall({ staged: STAGED, committedHtml: HTML })
      const { postMessage } = await startAudit(pageProps(call))
      const audits = (): number => postMessage.mock.calls
        .filter(([message]) => (message as { type?: string }).type === 'lcoder-run-audit')
        .length
      const before = audits()
      const observer = created.at(-1)
      expect(observer).toBeDefined()
      await act(async () => {
        observer?.callback([{ contentRect: { width: 800, height: 600 } }])
        await new Promise(resolve => setTimeout(resolve, 0))
      })
      await waitFor(180)
      expect(audits()).toBe(before + 1)
    } finally {
      Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: original })
    }
  })

  it('当前正式版加载后不主动自检，只同步端与主题', async () => {
    document.documentElement.classList.remove('dark')
    const call = pageCall({ staged: null, committedHtml: HTML })
    await act(async () => { root.render(<PrototypePage {...pageProps(call)} />) })
    await flush()
    const frame = container.querySelector<HTMLIFrameElement>('iframe[data-testid="prototype-page-iframe"]')
    const target = frame?.contentWindow
    expect(frame).not.toBeNull()
    expect(target).not.toBeNull()
    if (frame === null || target === null || target === undefined) throw new Error('缺少预览 iframe')
    const postMessage = vi.fn()
    Object.defineProperty(target, 'postMessage', { configurable: true, value: postMessage })
    await act(async () => {
      frame.dispatchEvent(new Event('load'))
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    await waitFor(180)
    expect(postMessage).toHaveBeenCalledWith({ type: 'switch-portal', portal: 'user' }, '*')
    expect(postMessage).toHaveBeenCalledWith({ type: 'set-theme', theme: 'light' }, '*')
    expect(postMessage.mock.calls.some(([message]) => (message as { type?: string }).type === 'lcoder-run-audit')).toBe(false)
  })
})

describe('断点续跑产物探测', () => {
  const shell = {
    kind: 'shell' as const,
    portal: 'user' as const,
    prompt: '外壳',
    index: 1,
    total: 3,
    portalTotal: 3,
  }
  const firstChunk = {
    kind: 'chunk' as const,
    portal: 'user' as const,
    prompt: '分片 1',
    index: 1,
    total: 2,
    portalTotal: 3,
    chunkId: 'login',
  }
  const secondChunk = {
    kind: 'chunk' as const,
    portal: 'user' as const,
    prompt: '分片 2',
    index: 2,
    total: 2,
    portalTotal: 3,
    chunkId: 'orders',
  }
  const shellPath = '.spec/prototypes/__project__/portals/user/shell.html'
  const firstChunkPath = '.spec/prototypes/__project__/portals/user/chunks/login.js'
  const secondChunkPath = '.spec/prototypes/__project__/portals/user/chunks/orders.js'

  it('前序产物已落盘时返回第一个缺失步下标，不重跑已补齐的分片', async () => {
    const existing = new Set([shellPath, firstChunkPath])
    const probe = async (path: string): Promise<boolean> => existing.has(path)
    expect(await firstStepWithoutArtifact([shell, firstChunk, secondChunk], probe)).toBe(2)
  })

  it('全部产物齐全时返回 null，由调用方转去本地装配', async () => {
    const existing = new Set([shellPath, firstChunkPath, secondChunkPath])
    const probe = async (path: string): Promise<boolean> => existing.has(path)
    expect(await firstStepWithoutArtifact([shell, firstChunk, secondChunk], probe)).toBeNull()
  })

  it('整端步骤没有独立产物，按缺失处理后交回模型重新生成', async () => {
    const portal = {
      kind: 'portal' as const,
      portal: 'admin' as const,
      prompt: '管理端整体生成',
      index: 1,
      total: 1,
      portalTotal: 1,
    }
    expect(await firstStepWithoutArtifact([portal], async () => true)).toBe(0)
  })
})

describe('断点续跑产物时间守卫', () => {
  const STARTED_AT = 1_000_000

  function statOf(version: string | null): UnaryCall {
    return async () => (version === null
      ? { ok: false, error: { code: 'workspace-file/not-found', message: '没有这个文件' } }
      : { ok: true, value: { version } })
  }

  /** `dsh-fs-local` 的版本标记：dev:ino:size:mtimeNs:ctimeNs。 */
  function versionAt(mtimeMs: number, bytes = 512): string {
    return `1:2:${String(bytes)}:${String(Math.trunc(mtimeMs * 1_000_000))}:3`
  }

  it('上一轮遗留的旧分片修改时刻早于本轮开始，不算本轮产出', async () => {
    const call = statOf(versionAt(STARTED_AT - 60_000))
    expect(await artifactSettledThisRun(call, 'scope', 'path', STARTED_AT)).toBe(false)
  })

  it('本轮写入的产物算完成，并容忍 2 秒时钟误差', async () => {
    expect(await artifactSettledThisRun(statOf(versionAt(STARTED_AT + 5_000)), 'scope', 'path', STARTED_AT))
      .toBe(true)
    expect(await artifactSettledThisRun(statOf(versionAt(STARTED_AT - 1_500)), 'scope', 'path', STARTED_AT))
      .toBe(true)
  })

  it('文件不存在时不判完成', async () => {
    expect(await artifactSettledThisRun(statOf(null), 'scope', 'path', STARTED_AT)).toBe(false)
  })
})

describe('存为模板', () => {
  it('从当前原型保存到我的模板，保留设计规范并提示去模板库查看', async () => {
    localStorage.clear()
    const call = pageCall({ staged: null, committedHtml: HTML }, [])
    const openLibrary = vi.fn()
    await act(async () => {
      root.render(<PrototypePage {...pageProps(call, {
        requirements: [ROW],
        onOpenTemplateLibrary: openLibrary,
      })} />)
    })
    await flush()

    await pressElement(container.querySelector('[data-testid="prototype-save-template"]'))
    expect(document.querySelector('[data-testid="prototype-save-template-modal"]')).not.toBeNull()
    const name = document.querySelector<HTMLInputElement>('[data-testid="prototype-save-template-name"]')
    expect(name?.value).toBe('登录改造')

    const guide = document.querySelector<HTMLTextAreaElement>('[data-testid="prototype-save-template-guide"]')
    expect(guide).not.toBeNull()
    await act(async () => {
      // oxlint-disable-next-line typescript/unbound-method -- 原生 value setter 必须通过 call 绑定当前表单元素。
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
      setter?.call(guide, '个人中心用四列图标宫格；下单走底部抽屉。')
      guide?.dispatchEvent(new Event('input', { bubbles: true }))
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    await flush()

    await pressElement(document.querySelector('[data-testid="prototype-save-template-submit"]'))
    const stored = loadPrototypeTemplates().userTemplates
    expect(stored).toHaveLength(1)
    expect(stored[0]?.name).toBe('登录改造')
    expect(stored[0]?.portal).toBe('dual')
    expect(stored[0]?.designGuide).toContain('底部抽屉')
    expect(stored[0]?.pages.length).toBeGreaterThanOrEqual(4)
    expect(document.querySelector('[data-testid="prototype-save-template-modal"]')).toBeNull()
    expect(container.querySelector('[data-testid="prototype-template-saved"]')?.textContent).toContain('登录改造')

    await pressElement(container.querySelector('[data-testid="prototype-template-open-library"]'))
    expect(openLibrary).toHaveBeenCalledTimes(1)
  })
})

describe('生成弹窗套用模板', () => {
  it('选择行业模板后带入端范围与设计系统，并把模板结构写进蓝图提示词', async () => {
    localStorage.clear()
    const call = pageCall({ staged: null, committedHtml: HTML })
    const onStartSession = vi.fn(async () => ({ ok: true, message: 'started', sessionId: 'gen-tpl' }))
    await act(async () => {
      root.render(<PrototypePage {...pageProps(call, {
        requirements: [ROW],
        onStartSession,
      })} />)
    })
    await flush()

    await pressElement(container.querySelector('[data-testid="prototype-action-regenerate"]'))
    expect(document.body.querySelector('[data-testid="prototype-regen-modal"]')).not.toBeNull()
    await pressElement(document.body.querySelector('[data-testid="prototype-regen-layout-template"]'))
    expect(document.body.querySelector('[data-testid="prototype-regen-template-picker"]')).not.toBeNull()
    await pressElement(document.body.querySelector('[data-testid="prototype-regen-template-retail-dual"]'))

    expect(document.body.querySelector('[data-testid="prototype-regen-template-selected"]')?.textContent)
      .toContain('零售商城双端')
    expect(document.body.querySelector('[data-testid="prototype-regen-summary"]')?.textContent)
      .toContain('柔和卡片')
    expect(document.body.querySelector('[data-testid="prototype-regen-template-note"]')).not.toBeNull()

    await pressElement(document.body.querySelector('[data-testid="prototype-regen-submit"]'))
    expect(onStartSession).toHaveBeenCalledTimes(1)
    const prompt = onStartSession.mock.calls[0]?.[0] ?? ''
    expect(prompt).toContain('【参考模板结构】')
    expect(prompt).toContain('零售商城双端')
    expect(prompt).toContain('用户端：商城首页 → mobile.home')
    expect(prompt).toContain('禁止业务串味')
  })
})

describe('模板库带入生成弹窗', () => {
  it('pendingTemplateId 打开生成弹窗、带入设计风格并只消费一次', async () => {
    localStorage.clear()
    const call = pageCall({ staged: null, committedHtml: HTML })
    const onConsume = vi.fn()
    const props = pageProps(call, {
      requirements: [ROW],
      pendingTemplateId: 'retail-dual',
      onConsumePendingTemplate: onConsume,
    })
    await act(async () => { root.render(<PrototypePage {...props} />) })
    await flush()

    expect(document.body.querySelector('[data-testid="prototype-regen-modal"]')).not.toBeNull()
    expect(document.body.querySelector('[data-testid="prototype-regen-layout-template"]')?.getAttribute('data-selected')).toBe('true')
    expect(document.body.querySelector('[data-testid="prototype-regen-template-retail-dual"]')?.getAttribute('data-selected')).toBe('true')
    expect(document.body.querySelector('[data-testid="prototype-regen-summary"]')?.textContent).toContain('柔和卡片')
    expect(onConsume).toHaveBeenCalledTimes(1)

    await act(async () => {
      root.render(<PrototypePage {...props} pendingTemplateId={null} />)
    })
    await flush()
    expect(onConsume).toHaveBeenCalledTimes(1)
  })
})
