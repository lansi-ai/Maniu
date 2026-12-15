// @vitest-environment jsdom
/** T-315：原型工作室协作界面的锚点、改动卡、暂存条与全屏胶囊。T-318：拖拽、实时进度与发送时序。 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { JSX } from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HostEvent, PendingInteractionSnapshot, RemoteResult, StreamFrame } from '@maniu/desktop/contract'
import { translate, type Translate } from '../src/locale.ts'
import type { ChatPendingImage } from '../src/chat/composer.ts'
import type { PrototypeVisualAuditResult } from '@maniu/desktop/contract'
import type { StagedPrototype } from '../src/prototype/remote.ts'
import type { PrototypeTemplate } from '../src/prototype/templates.ts'
import {
  BUILTIN_PROTOTYPE_TEMPLATES,
  loadPrototypeTemplates,
} from '../src/prototype/templates.ts'
import { resolvePrototypeLibrary } from '../src/prototype/libraries.ts'
import { readCloudOverrides } from '../src/cloud/resources.ts'
import { buildPatternPreviewHtml } from '../src/prototype/patterns.ts'
import {
  buildTemplateStudioContext,
  buildTemplateStudioHtml,
  extractTemplateStudioPages,
  loadTemplateStudioContext,
  renderTemplateSourceHtml,
  saveTemplateStudioContext,
  type TemplateStudioContext,
} from '../src/prototype/studio-entry.ts'
import type {
  StudioBridge,
  StudioFloatingBounds,
  StudioFloatingRect,
  StudioHtmlPayload,
  StudioPageChangeInfo,
  StudioSelectionInfo,
  StudioSelectedAnchor,
} from '../src/prototype-studio/bridge.ts'
import { AnchorComposer, type StudioAnchorDraft } from '../src/prototype-studio/anchor-composer.tsx'
import { buildStudioCoDesignPrompt } from '../src/prototype/prompt.ts'
import { ChangeCard } from '../src/prototype-studio/change-card.tsx'
import { CoDesignThread, type StudioTurnEcho } from '../src/prototype-studio/co-design-thread.tsx'
import {
  chatSessionStorageKey,
  PrototypeStudioApp,
  resolveRemoteSessionIds,
  resolveStudioSessionId,
  STUDIO_PANEL_WIDTH_KEY,
} from '../src/prototype-studio/studio-app.tsx'
import { StudioDock } from '../src/prototype-studio/studio-dock.tsx'
import { ROLE_MODELS_STORAGE_KEY } from '../src/talents/role-models.ts'

const t: Translate = (key, params) => translate('zh', key, params)
const COMMITTED = '<html><body>正式版</body></html>'

/** 主进程替身返回的局部截图；1x1 PNG 的最小 base64。 */
const SNAPSHOT = {
  mediaType: 'image/png' as const,
  dataBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  width: 120,
  height: 80,
}

const VISUAL: StagedPrototype = {
  requirementId: 'REQ-01',
  html: '<html><body>视觉暂存</body></html>',
  changeKind: 'visual',
  summary: ['按钮改成主色', '加大卡片间距'],
  changedDomPaths: ['body > button', 'section.card'],
  createdAt: '2026-11-23T00:00:00.000Z',
}

const BUSINESS: StagedPrototype = {
  ...VISUAL,
  html: '<html><body>业务暂存</body></html>',
  changeKind: 'business',
  requirementDiff: {
    baseContent: '旧标题\n公共段落',
    proposedContent: '新标题\n公共段落\n新增验证码入口',
    summary: '新增验证码入口',
  },
}

interface CallRecord {
  readonly namespace: string
  readonly method: string
  readonly args: Record<string, unknown>
}

interface HarnessState {
  staged: StagedPrototype | null
  committedHtml: string
  snapshots: readonly { readonly snapshotId: string; readonly createdAt: string; readonly bytes: number }[]
}

/**
 * 会话作用域开关：`stagedIn` 里的会话才看得到暂存，`missing` 里的会话按没有工作区失败，
 * `denied` 里的会话按普通失败返回；为 null 时不区分会话，所有会话都看得到暂存。
 */
interface SessionGate {
  readonly stagedIn: readonly string[]
  readonly missing: readonly string[]
  readonly denied: readonly string[]
}

let container: HTMLDivElement
let root: Root
let state: HarnessState
let sessionGate: SessionGate | null
let calls: CallRecord[]
let loadCalls: StudioHtmlPayload[]
let highlightCalls: string[][]
let modeCalls: string[]
let boundsCalls: StudioFloatingBounds[]
let interactionCalls: string[]
/** 分屏中缝拖拽交给宿主的像素增量。 */
let panelResizeCalls: number[]
/** 每次「在主窗口打开」请求的会话号。 */
let focusSessionCalls: string[]
/** 每次同步到画布的锚点编号。 */
let selectedAnchorCalls: StudioSelectedAnchor[][]
/** 胶囊悬停下发的路径；null 表示移出。 */
let hoveredAnchorCalls: (string | null)[]
/** 每轮下发给画布的“修改中”DOM 路径。 */
let editingPathCalls: string[][]
/** 一键同类的下发路径。 */
let selectSimilarCalls: string[]
/** 锚点定位请求的路径。 */
let focusAnchorCalls: string[]
let selectionListeners: Array<(info: StudioSelectionInfo) => void>
let pageChangeListeners: Array<(info: StudioPageChangeInfo) => void>
let frameListeners: Array<(streamId: string, frame: StreamFrame) => void>
let eventListeners: Array<(event: HostEvent) => void>
/** 岗位绑定后的 selectModel 是否失败，用于验证失败不阻断发送。 */
let selectModelFails: boolean
/** `maniuModels/list` 的返回值；默认读不到任何可选模型。 */
let modelCatalogValue: unknown
/** 新建会话依次返回 chat-1、chat-2……，便于区分「复用」与「新建」。 */
let createCount: number

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 一元调用替身：原型 Remote 改 state，会话发消息只记账。 */
async function fakeCall(namespace: string, method: string, args: object): Promise<RemoteResult> {
  calls.push({ namespace, method, args: isRecord(args) ? args : {} })
  const input = isRecord(args) && isRecord(args.input) ? args.input : undefined
  const sessionId = typeof input?.sessionId === 'string' ? input.sessionId : ''
  // 重启后旧协作会话尚未激活时，宿主就是这么回报的；只有这类失败允许换会话号重试。
  if (namespace === 'prototype' && sessionGate !== null) {
    if (sessionGate.missing.includes(sessionId)) {
      return { ok: false, error: { code: 'PROTOTYPE/NO_WORKSPACE', message: '会话不存在或没有工作区' } }
    }
    if (sessionGate.denied.includes(sessionId)) {
      return { ok: false, error: { code: 'PROTOTYPE/BAD_REQUEST', message: '参数不合法' } }
    }
  }
  if (namespace === 'prototype' && method === 'getStaged') {
    const visible = sessionGate === null || sessionGate.stagedIn.includes(sessionId)
    return { ok: true, value: { staged: visible ? state.staged : null, committedHtml: state.committedHtml } }
  }
  if (namespace === 'prototype' && method === 'listSnapshots') {
    return { ok: true, value: { snapshots: state.snapshots } }
  }
  if (namespace === 'prototype' && method === 'commitStaged') {
    state.staged = null
    return { ok: true, value: { committedAt: '2026-11-23T01:00:00.000Z', requirementSync: 'patched' } }
  }
  if (namespace === 'prototype' && method === 'discardStaged') {
    state.staged = null
    return { ok: true, value: { ok: true } }
  }
  if (namespace === 'prototype' && method === 'restoreSnapshot') {
    state.committedHtml = '<html><body>恢复版</body></html>'
    return { ok: true, value: { restoredAt: '2026-11-23T02:00:00.000Z', html: state.committedHtml } }
  }
  if (namespace === 'session' && method === 'create') {
    createCount += 1
    return { ok: true, value: { sessionId: `chat-${String(createCount)}` } }
  }
  if (namespace === 'maniuModels' && method === 'list') return { ok: true, value: modelCatalogValue }
  if (namespace === 'session' && method === 'selectModel') {
    if (selectModelFails) return { ok: false, error: { code: 'session/no-model', message: '模型不可用' } }
    const request = isRecord(args) && isRecord(args.request) ? args.request : {}
    return { ok: true, value: { selected: { provider: request.provider, model: request.model } } }
  }
  if (namespace === 'session' && method === 'prompt') return { ok: true, value: {} }
  if (namespace === 'commands' && method === 'execute') {
    return { ok: true, value: { result: { kind: 'success', text: 'compacted' } } }
  }
  return { ok: true, value: {} }
}

function makeBridge(): StudioBridge {
  return {
    call: fakeCall,
    setPrototypeStudioInteraction: vi.fn(async (_mode: string) => { interactionCalls.push(_mode) }),
    setPrototypeStudioMode: vi.fn(async (mode: string) => { modeCalls.push(mode) }),
    loadPrototypeStudioHtml: vi.fn(async (payload: StudioHtmlPayload) => { loadCalls.push(payload) }),
    highlightPrototypeStudioPaths: vi.fn(async (paths: readonly string[]) => { highlightCalls.push([...paths]) }),
    setEditingPaths: vi.fn(async (paths: readonly string[]) => { editingPathCalls.push([...paths]) }),
    syncSelectedAnchors: vi.fn(async (anchors: readonly StudioSelectedAnchor[]) => {
      selectedAnchorCalls.push(anchors.map(anchor => ({ ...anchor })))
    }),
    setHoveredAnchor: vi.fn(async (domPath: string | null) => { hoveredAnchorCalls.push(domPath) }),
    selectSimilarAnchors: vi.fn(async (domPath: string) => { selectSimilarCalls.push(domPath) }),
    focusAnchor: vi.fn(async (domPath: string) => { focusAnchorCalls.push(domPath) }),
    setPrototypeStudioFloatingBounds: vi.fn(async (bounds: StudioFloatingBounds): Promise<StudioFloatingRect | undefined> => {
      boundsCalls.push(bounds)
      return undefined
    }),
    resizeStudioPanel: vi.fn((deltaX: number) => { panelResizeCalls.push(deltaX) }),
    onPrototypeSelection: (listener: (info: StudioSelectionInfo) => void) => {
      selectionListeners.push(listener)
      return () => {
        const index = selectionListeners.indexOf(listener)
        if (index >= 0) selectionListeners.splice(index, 1)
      }
    },
    onPrototypeStudioPageChanged: (listener: (info: StudioPageChangeInfo) => void) => {
      pageChangeListeners.push(listener)
      return () => {
        const index = pageChangeListeners.indexOf(listener)
        if (index >= 0) pageChangeListeners.splice(index, 1)
      }
    },
    onStreamFrame: () => () => {},
    onEvent: () => () => {},
    onWaterfall: () => () => {},
    onWaterfallCancel: () => () => {},
    eventResult: vi.fn(async () => {}),
    focusSessionInMainWindow: vi.fn(async (sessionId: string) => { focusSessionCalls.push(sessionId) }),
    capturePreview: vi.fn(async () => null),
  }
}

beforeEach(() => {
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true })
  state = {
    staged: VISUAL,
    committedHtml: COMMITTED,
    snapshots: [{ snapshotId: 'snap-1', createdAt: '2026-11-22T00:00:00.000Z', bytes: 128 }],
  }
  calls = []
  sessionGate = null
  loadCalls = []
  highlightCalls = []
  modeCalls = []
  boundsCalls = []
  interactionCalls = []
  panelResizeCalls = []
  focusSessionCalls = []
  selectedAnchorCalls = []
  hoveredAnchorCalls = []
  editingPathCalls = []
  selectSimilarCalls = []
  focusAnchorCalls = []
  selectionListeners = []
  pageChangeListeners = []
  frameListeners = []
  eventListeners = []
  selectModelFails = false
  modelCatalogValue = {}
  createCount = 0
  liveTurnNumber = 0
  localStorage.clear()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
  Reflect.deleteProperty(window, 'maniu')
})

async function flush(): Promise<void> {
  for (let index = 0; index < 6; index += 1) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  }
}

function element(testId: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
}

function elements(testId: string): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`)]
}

async function click(testId: string): Promise<void> {
  const node = element(testId)
  expect(node).not.toBeNull()
  await act(async () => { node?.click() })
  await flush()
}

/** 按选择器点击（同组多个 testid 时用 data-* 精确定位）。 */
async function clickSelector(selector: string): Promise<void> {
  const node = container.querySelector<HTMLElement>(selector)
  expect(node).not.toBeNull()
  await act(async () => { node?.click() })
  await flush()
}

/** 往唯一主输入框写一轮修改意见（textarea 需要原生 setter 才能触发 React onChange）。 */
async function typeInstruction(value: string): Promise<void> {
  const input = element('studio-instruction-input') as HTMLTextAreaElement
  expect(input).not.toBeNull()
  await act(async () => {
    // oxlint-disable-next-line typescript/unbound-method -- 原生 value setter 要用 call 绑定到该输入框。
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set
    setter?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

/** 页面下拉是弹层：未展开时先点触发按钮。 */
async function openPagePicker(): Promise<void> {
  if (element('studio-page-bar') === null) await click('studio-page-picker-trigger')
}

/** 外观弹层同样按需展开。 */
async function openStylePanel(): Promise<void> {
  if (element('studio-theme-bar') === null) await click('studio-style-trigger')
}

async function render(node: JSX.Element): Promise<void> {
  await act(async () => { root.render(node) })
  await flush()
}

let renderSeq = 0

function renderApp(bridge: StudioBridge, initialSessionId = 'session-1'): Promise<void> {
  renderSeq += 1
  return render(
    <PrototypeStudioApp
      key={renderSeq}
      requirementId="REQ-01"
      initialSessionId={initialSessionId}
      t={t}
      bridge={bridge}
      call={fakeCall}
    />,
  )
}

/** 以 `__template__` 作用域打开 Studio；官方维护者才看得到云端保存动作。 */
function renderTemplateStudioApp(
  bridge: StudioBridge,
  canManageOfficialResources = true,
): Promise<void> {
  renderSeq += 1
  return render(
    <PrototypeStudioApp
      key={renderSeq}
      requirementId="__template__"
      initialSessionId="scope-template"
      t={t}
      bridge={bridge}
      call={fakeCall}
      canManageOfficialResources={canManageOfficialResources}
    />,
  )
}

/** 把一次画布点选送给当前挂载的订阅者。 */
function emitSelection(domPath: string, label: string, similarCount?: number): void {
  act(() => {
    for (const listener of [...selectionListeners]) {
      listener({
        domPath,
        html: '<button />',
        css: 'color: #333',
        label,
        ...(similarCount === undefined ? {} : { similarCount }),
      })
    }
  })
}

/** 把一次带局部截图的画布点选送给当前挂载的订阅者。 */
function emitSelectionSnapshot(domPath: string, label: string): void {
  act(() => {
    for (const listener of [...selectionListeners]) {
      listener({
        domPath,
        html: '<button />',
        css: 'color: #333',
        label,
        rect: { x: 10, y: 20, width: 120, height: 80 },
        snapshot: SNAPSHOT,
      })
    }
  })
}

/** 把一次画布内切页上报送给当前挂载的订阅者。 */
function emitPageChange(pageId: string): void {
  act(() => {
    for (const listener of [...pageChangeListeners]) listener({ pageId })
  })
}

describe('锚点输入区', () => {
  it('点选挂多锚点、按 DOM 路径去重、单项移除与清空，输入区不再切换画布交互模式', async () => {
    const bridge = makeBridge()
    const onSend = vi.fn(async () => true)
    await render(<AnchorComposer t={t} bridge={bridge} running={false} onSend={onSend} />)

    // 没选锚点时不渲染胶囊条，唯一主输入框的 placeholder 仍提示按住 Alt 点选。
    expect(element('studio-anchor-list')).toBeNull()
    expect((element('studio-instruction-input') as HTMLTextAreaElement).placeholder).toContain('按住 Alt')
    expect(element('studio-interaction-toggle')).toBeNull()
    expect(element('studio-interaction-interact')).toBeNull()
    expect(element('studio-interaction-select')).toBeNull()

    emitSelection('body > button', '登录')
    emitSelection('body > button', '重复点选')
    emitSelection('form > input', '邮箱')
    expect(element('studio-anchor-list')).not.toBeNull()
    expect(elements('studio-anchor-chip')).toHaveLength(2)
    expect(elements('studio-anchor-chip').map(node => node.textContent).join(' ')).toContain('登录')
    // 名称胶囊给出全称，超宽时靠 CSS 省略。
    expect(elements('studio-anchor-chip')[0]?.getAttribute('title')).toBe('登录')

    const removeButtons = elements('studio-anchor-remove')
    await act(async () => { removeButtons[0]?.click() })
    expect(elements('studio-anchor-chip')).toHaveLength(1)
    await click('studio-anchors-clear')
    expect(elements('studio-anchor-chip')).toHaveLength(0)
    expect(element('studio-anchor-list')).toBeNull()
    expect(interactionCalls).toEqual([])

    await typeInstruction('把按钮改成主色')
    await click('studio-send-instruction')
    expect(onSend).toHaveBeenCalledWith('把按钮改成主色', [], [])
    expect((element('studio-instruction-input') as HTMLTextAreaElement).value).toBe('')
  })

  it('锚点增删同步画布编号，胶囊悬停下发闪烁路径', async () => {
    const bridge = makeBridge()
    await render(<AnchorComposer t={t} bridge={bridge} running={false} onSend={vi.fn(async () => true)} />)

    emitSelection('body > button', '登录')
    emitSelection('form > input', '邮箱')
    await flush()
    expect(selectedAnchorCalls.at(-1)).toEqual([
      { domPath: 'body > button', index: 1 },
      { domPath: 'form > input', index: 2 },
    ])

    const chip = elements('studio-anchor-chip')[0]
    await act(async () => { chip?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    expect(hoveredAnchorCalls.at(-1)).toBe('body > button')
    await act(async () => {
      chip?.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }))
    })
    expect(hoveredAnchorCalls.at(-1)).toBeNull()

    await act(async () => { elements('studio-anchor-remove')[0]?.click() })
    expect(selectedAnchorCalls.at(-1)).toEqual([{ domPath: 'form > input', index: 1 }])
    await click('studio-anchors-clear')
    expect(selectedAnchorCalls.at(-1)).toEqual([])
  })

  it('点输入卡胶囊同时请求画布居中定位，并保留插入 #编号', async () => {
    const bridge = makeBridge()
    await renderApp(bridge)
    emitSelection('body > button', '登录')
    await flush()

    await click('studio-anchor-chip')
    expect(focusAnchorCalls).toEqual(['body > button'])
    expect((element('studio-instruction-input') as HTMLTextAreaElement).value).toBe('#1 ')
  })

  it('最新锚点 similarCount>=2 且未全选时出现同类按钮，点击下发目标路径', async () => {
    await render(<AnchorComposer t={t} bridge={makeBridge()} running={false} onSend={vi.fn(async () => true)} />)
    expect(element('studio-select-similar')).toBeNull()

    emitSelection('section.tabbar > button', '浏览', 3)
    expect(element('studio-select-similar')?.textContent).toBe('选中全部同类（共 3 处）')

    await click('studio-select-similar')
    expect(selectSimilarCalls).toEqual(['section.tabbar > button'])

    // 已选数与同类总数相等时不再提示重复全选。
    emitSelection('section.tabbar > button:nth-child(2)', '浏览', 2)
    expect(element('studio-select-similar')).toBeNull()
  })

  it('运行中锁住发送入口', async () => {
    await render(<AnchorComposer t={t} bridge={makeBridge()} running onSend={vi.fn(async () => true)} />)
    expect((element('studio-send-instruction') as HTMLButtonElement).disabled).toBe(true)
  })

  it('发送按钮是纯图标圆形，动作说明只走 aria-label 与 title', async () => {
    await render(<AnchorComposer t={t} bridge={makeBridge()} running={false} onSend={vi.fn(async () => true)} />)
    const send = element('studio-send-instruction') as HTMLButtonElement

    // 按钮里只剩一枚图标，不再渲染任何文字。
    expect(send.textContent).toBe('')
    expect(send.querySelector('svg')).not.toBeNull()
    expect(send.getAttribute('aria-label')).toBe('发送修改意见')
    expect(send.getAttribute('title')).toBe('发送修改意见')
  })

  it('发送按钮样式以 #root button 同权重锁反色前景，不被全局按钮色覆盖', async () => {
    const studio = readFileSync(resolve(process.cwd(), 'packages/maniu/client/src/prototype-studio/studio.css'), 'utf8')
    const main = readFileSync(resolve(process.cwd(), 'packages/maniu/client/src/main.tsx'), 'utf8')
    // 全局 `#root button:not(.button)` 是 (1,1,1)：发送按钮必须同权重选择器，且 studio.css 后加载才能胜出。
    expect(studio).toContain('#root button.studio-send-button {')
    expect(studio).toContain('#root button.studio-send-button:hover:not(:disabled) {')
    expect(studio).toContain('#root button.studio-send-button:disabled {')
    const start = studio.indexOf('#root button.studio-send-button {')
    expect(studio.slice(start, studio.indexOf('}', start))).toContain('color: var(--primary-pill-fg)')
    // 不用 !important 兜底，避免后续覆盖成本变高。
    expect(studio).not.toContain('!important')
    expect(main.indexOf("import './prototype-studio/studio.css'"))
      .toBeGreaterThan(main.indexOf("import './styles.css'"))
  })

  it('发送中把箭头换成旋转加载圈并锁住按钮', async () => {
    let finish: ((accepted: boolean) => void) | undefined
    const onSend = vi.fn(() => new Promise<boolean>((resolve) => { finish = resolve }))
    await render(<AnchorComposer t={t} bridge={makeBridge()} running={false} onSend={onSend} />)

    await typeInstruction('把按钮改成主色')
    await click('studio-send-instruction')

    const sending = element('studio-send-instruction') as HTMLButtonElement
    expect(sending.disabled).toBe(true)
    expect(sending.querySelector('.studio-send-spinner')).not.toBeNull()
    expect(sending.getAttribute('aria-label')).toBe('发送中…')

    await act(async () => { finish?.(true) })
    await flush()
    expect(element('studio-send-instruction')?.querySelector('.studio-send-spinner')).toBeNull()
  })

  it('唯一主输入框按 #编号写多处修改，点胶囊插入编号并并入点选截图', async () => {
    const onSend = vi.fn(async (
      _instruction: string,
      _anchors: readonly StudioAnchorDraft[],
      _images: readonly ChatPendingImage[],
    ): Promise<boolean> => true)
    await render(<AnchorComposer t={t} bridge={makeBridge()} running={false} onSend={onSend} />)

    emitSelectionSnapshot('body > div.mini:nth-child(1)', '本月已提交报销总额')
    emitSelection('body > section.card:nth-child(2)', '待审批列表')

    // 旧版逐锚点小输入框已删除，锚点只以胶囊条形式出现。
    expect(element('studio-anchor-note')).toBeNull()
    expect(element('studio-anchor-list')).not.toBeNull()
    expect((element('studio-instruction-input') as HTMLTextAreaElement).placeholder).toContain('按住 Alt')

    const preview = element('studio-anchor-preview')
    expect(preview).not.toBeNull()
    expect(preview?.querySelector('img')?.getAttribute('src')).toBe(`data:image/png;base64,${SNAPSHOT.dataBase64}`)
    expect(preview?.textContent).toContain('#1 本月已提交报销总额')

    // 点第 1 颗胶囊插入 `#1 `，再点第 2 颗自动换行追加 `#2 `。
    await click('studio-anchor-chip')
    const input = element('studio-instruction-input') as HTMLTextAreaElement
    expect(input.value).toBe('#1 ')
    expect(document.activeElement).toBe(input)
    await act(async () => { elements('studio-anchor-chip')[1]?.click() })
    expect(input.value).toBe('#1 \n#2 ')

    await typeInstruction('#1 改成主色按钮\n#2 按提交时间倒序')
    expect((element('studio-send-instruction') as HTMLButtonElement).disabled).toBe(false)
    await click('studio-send-instruction')
    expect(onSend).toHaveBeenCalledTimes(1)
    const first = onSend.mock.calls[0]
    if (first === undefined) throw new Error('缺少发送调用')
    const [instruction, sent, images] = first
    expect(instruction).toBe('#1 改成主色按钮\n#2 按提交时间倒序')
    expect(sent.map(anchor => anchor.note)).toEqual([undefined, undefined])
    expect(images).toHaveLength(1)
    expect(images[0]).toMatchObject({
      kind: 'image', mediaType: 'image/png', name: '#1 本月已提交报销总额.png', data: SNAPSHOT.dataBase64,
    })

    const prompt = buildStudioCoDesignPrompt({
      requirementId: 'REQ-01',
      requirementTitle: 'REQ-01',
      baselineNote: '当前基准：本轮暂存版 HTML。',
      instruction,
      anchors: sent,
    })
    expect(prompt).toContain('#1 改成主色按钮')
    expect(prompt).toContain('#2 按提交时间倒序')
    expect(prompt).toContain('用户对该元素的修改指令：')
  })
})

describe('输入框 Enter 发送', () => {
  /** 在唯一主输入框上派发一次回车；React 的 onKeyDown 需要事件冒泡。 */
  async function pressEnter(init: KeyboardEventInit = {}): Promise<KeyboardEvent> {
    const input = element('studio-instruction-input') as HTMLTextAreaElement
    expect(input).not.toBeNull()
    const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init })
    await act(async () => { input.dispatchEvent(event) })
    await flush()
    return event
  }

  /** 文件选择器替身：直接塞一张 PNG 进 input.files。 */
  async function selectImage(name: string): Promise<void> {
    const input = element('studio-attach-image-input') as HTMLInputElement
    expect(input).not.toBeNull()
    Object.defineProperty(input, 'files', {
      configurable: true,
      value: [new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], name, { type: 'image/png' })],
    })
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }))
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    await flush()
  }

  it('无修饰键 Enter 直接发送一次并清空草稿，与发送按钮走同一条链路', async () => {
    const onSend = vi.fn(async (
      _instruction: string,
      _anchors: readonly StudioAnchorDraft[],
      _images: readonly ChatPendingImage[],
    ): Promise<boolean> => true)
    await render(<AnchorComposer t={t} bridge={makeBridge()} running={false} onSend={onSend} />)
    await typeInstruction('把按钮改成主色')

    const event = await pressEnter()
    expect(event.defaultPrevented).toBe(true)
    expect(onSend).toHaveBeenCalledTimes(1)
    expect(onSend).toHaveBeenCalledWith('把按钮改成主色', [], [])
    expect((element('studio-instruction-input') as HTMLTextAreaElement).value).toBe('')
  })

  it('Shift+Enter 留给原生换行，不发送也不清草稿', async () => {
    const onSend = vi.fn(async () => true)
    await render(<AnchorComposer t={t} bridge={makeBridge()} running={false} onSend={onSend} />)
    await typeInstruction('第一行')

    const event = await pressEnter({ shiftKey: true })
    expect(event.defaultPrevented).toBe(false)
    expect(onSend).not.toHaveBeenCalled()
    expect((element('studio-instruction-input') as HTMLTextAreaElement).value).toBe('第一行')
  })

  it('输入法组字确认不发：isComposing 与 keyCode 229 都放行给输入法', async () => {
    const onSend = vi.fn(async () => true)
    await render(<AnchorComposer t={t} bridge={makeBridge()} running={false} onSend={onSend} />)
    await typeInstruction('shuru')
    const input = element('studio-instruction-input') as HTMLTextAreaElement

    const composing = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    Object.defineProperty(composing, 'isComposing', { configurable: true, value: true })
    await act(async () => { input.dispatchEvent(composing) })
    await flush()
    expect(composing.defaultPrevented).toBe(false)

    // 部分输入法只报 keyCode 229，同样不能当成发送。
    const legacy = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    Object.defineProperty(legacy, 'keyCode', { configurable: true, value: 229 })
    await act(async () => { input.dispatchEvent(legacy) })
    await flush()
    expect(legacy.defaultPrevented).toBe(false)

    expect(onSend).not.toHaveBeenCalled()
    expect(input.value).toBe('shuru')
  })

  it('按住回车产生的重复事件只吞掉不发送，草稿保持原样', async () => {
    const onSend = vi.fn(async () => true)
    await render(<AnchorComposer t={t} bridge={makeBridge()} running={false} onSend={onSend} />)
    await typeInstruction('把按钮改成主色')

    const event = await pressEnter({ repeat: true })
    expect(event.defaultPrevented).toBe(true)
    expect(onSend).not.toHaveBeenCalled()
    expect((element('studio-instruction-input') as HTMLTextAreaElement).value).toBe('把按钮改成主色')
  })

  it('运行中与发送中的回车都不换行、不清草稿、不二次发送', async () => {
    const runningSend = vi.fn(async () => true)
    await render(<AnchorComposer t={t} bridge={makeBridge()} running onSend={runningSend} />)
    await typeInstruction('运行中的草稿')

    const busyEvent = await pressEnter()
    expect(busyEvent.defaultPrevented).toBe(true)
    expect(runningSend).not.toHaveBeenCalled()
    expect((element('studio-instruction-input') as HTMLTextAreaElement).value).toBe('运行中的草稿')

    // 发送中：上一轮还没落定时再按回车不产生第二次发送。
    let finish: ((accepted: boolean) => void) | undefined
    const onSend = vi.fn(() => new Promise<boolean>((resolve) => { finish = resolve }))
    await render(<AnchorComposer t={t} bridge={makeBridge()} running={false} onSend={onSend} />)
    await typeInstruction('第一轮')
    await click('studio-send-instruction')
    await typeInstruction('发送中补写')
    const sendingEvent = await pressEnter()
    expect(sendingEvent.defaultPrevented).toBe(true)
    expect(onSend).toHaveBeenCalledTimes(1)
    expect((element('studio-instruction-input') as HTMLTextAreaElement).value).toBe('发送中补写')

    await act(async () => { finish?.(true) })
    await flush()
  })

  it('只有参考图没有文字时与发送按钮一致：按钮可点，回车也能发送', async () => {
    const onSend = vi.fn(async (
      _instruction: string,
      _anchors: readonly StudioAnchorDraft[],
      _images: readonly ChatPendingImage[],
    ): Promise<boolean> => true)
    await render(<AnchorComposer t={t} bridge={makeBridge()} running={false} onSend={onSend} />)

    // 空输入：按钮不可发送，回车同样只吞掉不发送。
    expect((element('studio-send-instruction') as HTMLButtonElement).disabled).toBe(true)
    const emptyEvent = await pressEnter()
    expect(emptyEvent.defaultPrevented).toBe(true)
    expect(onSend).not.toHaveBeenCalled()

    await selectImage('参考.png')
    expect(elements('studio-image-chip')).toHaveLength(1)
    expect((element('studio-send-instruction') as HTMLButtonElement).disabled).toBe(false)

    const event = await pressEnter()
    expect(event.defaultPrevented).toBe(true)
    expect(onSend).toHaveBeenCalledTimes(1)
    const [, sentAnchors, sentImages] = onSend.mock.calls[0] as [
      string, readonly StudioAnchorDraft[], readonly ChatPendingImage[],
    ]
    expect(sentAnchors).toEqual([])
    expect(sentImages).toHaveLength(1)
    expect(elements('studio-image-chip')).toHaveLength(0)
  })

  it('输入框下方给出 Enter 提示并作为 aria-describedby 的目标', async () => {
    await render(<AnchorComposer t={t} bridge={makeBridge()} running={false} onSend={vi.fn(async () => true)} />)
    const hint = element('studio-instruction-keyboard-hint')
    expect(hint?.textContent).toBe('Enter 发送 · Shift + Enter 换行')
    expect(hint?.getAttribute('id')).toBe('studio-instruction-keyboard-hint')
    expect(hint?.getAttribute('style')).toContain('var(--muted)')
    const input = element('studio-instruction-input') as HTMLTextAreaElement
    expect(input.getAttribute('aria-describedby')).toBe('studio-instruction-keyboard-hint')
  })
})

describe('点选截图与视觉复核', () => {
  it('点选带截图时显示缩略图，发送时并入参考图且名称带锚点序号', async () => {
    const onSend = vi.fn(async (
      _instruction: string,
      _anchors: readonly StudioAnchorDraft[],
      _images: readonly ChatPendingImage[],
    ): Promise<boolean> => true)
    await render(<AnchorComposer t={t} bridge={makeBridge()} running={false} onSend={onSend} />)

    emitSelectionSnapshot('body > div.banner:nth-child(1)', '顶部轮播图')
    const preview = element('studio-anchor-preview')
    expect(preview).not.toBeNull()
    expect(preview?.textContent).toContain('#1 顶部轮播图')
    expect(preview?.querySelector('img')?.getAttribute('src')).toBe(`data:image/png;base64,${SNAPSHOT.dataBase64}`)

    await typeInstruction('白字看不清，修一下')
    await click('studio-send-instruction')

    const sent = onSend.mock.calls[0]
    if (sent === undefined) throw new Error('缺少发送调用')
    const images = sent[2]
    expect(images).toHaveLength(1)
    expect(images[0]).toMatchObject({
      kind: 'image', mediaType: 'image/png', name: '#1 顶部轮播图.png', data: SNAPSHOT.dataBase64,
    })
  })

  it('带截图胶囊只提供上方预览，× 一次移除整个锚点', async () => {
    const onSend = vi.fn(async (): Promise<boolean> => true)
    await render(<AnchorComposer t={t} bridge={makeBridge()} running={false} onSend={onSend} />)
    emitSelectionSnapshot('body > div.banner:nth-child(1)', '顶部轮播图')

    expect(element('studio-anchor-preview')).not.toBeNull()
    expect(element('studio-anchor-snapshot')).toBeNull()

    await click('studio-anchor-remove')
    expect(element('studio-anchor-chip')).toBeNull()
    expect(element('studio-anchor-preview')).toBeNull()
  })

  it('一键视觉复核截整页图并带图发起一轮评审，截图不可用只提示不发空请求', async () => {
    /** 先跑完一个普通回合，让改动卡与视觉复核入口出现在线程里。 */
    const stageTurn = async (): Promise<void> => {
      await typeInstruction('把轮播间距调大')
      await click('studio-send-instruction')
      emitLiveTurnStart()
      state.staged = VISUAL
      emitEvent('api-session/status', 'chat-1', true)
      await flush()
      emitEvent('api-session/status', 'chat-1', false)
      await flush()
    }

    const capture = vi.fn(async () => SNAPSHOT)
    const bridge: StudioBridge = { ...makeStreamBridge(), capturePreview: capture }
    await renderApp(bridge)
    await stageTurn()

    expect(element('studio-change-card-visual')).not.toBeNull()
    await click('studio-visual-review')
    expect(capture).toHaveBeenCalledTimes(1)
    const promptCalls = calls.filter(call => call.namespace === 'session' && call.method === 'prompt')
    expect(promptCalls).toHaveLength(2)
    const request = isRecord(promptCalls[1]?.args) && isRecord(promptCalls[1].args.request)
      ? promptCalls[1].args.request
      : undefined
    const content = request?.content
    expect(Array.isArray(content)).toBe(true)
    const parts = content as readonly unknown[]
    const text = parts.find(part => isRecord(part) && part.type === 'text')
    expect(isRecord(text) ? text.text : '').toContain('整页视觉复核')
    expect(isRecord(text) ? text.text : '').toContain('【视觉复核】')
    expect(parts.filter(part => isRecord(part) && part.type === 'image')).toHaveLength(1)
    // 对对话流只回显一行「视觉复核」：完整提示词只发给模型，不铺进用户气泡。
    expect(elements('studio-user-turn').at(-1)?.textContent).toBe('视觉复核')

    // 换一个截图不可用的宿主：同一路径只提示，不再发空请求。
    calls = []
    await act(async () => { root.unmount() })
    container.remove()
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    await renderApp(makeStreamBridge())
    await stageTurn()
    await click('studio-visual-review')
    expect(element('studio-notice')?.textContent).toContain('截图不可用')
    expect(calls.filter(call => call.namespace === 'session' && call.method === 'prompt')).toHaveLength(1)
  })
})

describe('半静默视觉体检自愈', () => {
  const AUDIT_ISSUE = {
    kind: 'low-contrast' as const,
    message: '文字对比度不足（1.2:1），低于 2.6:1 的可读下限',
    domPath: 'body > p.slogan',
    css: 'color: #ffffff; background-color: #ffffff',
  }
  const DIRTY: PrototypeVisualAuditResult = {
    issues: [AUDIT_ISSUE],
    unionRect: { x: 0, y: 0, width: 320, height: 140 },
    snapshot: SNAPSHOT,
  }
  const RESIDUAL: PrototypeVisualAuditResult = {
    issues: [{ ...AUDIT_ISSUE, message: '内容横向溢出（超出 24px）', kind: 'overflow' }],
    snapshot: SNAPSHOT,
  }

  /** 跑完一个普通回合；宿主暂存出 VISUAL。 */
  async function stageTurn(): Promise<void> {
    await typeInstruction('把轮播改成高对比度')
    await click('studio-send-instruction')
    emitLiveTurnStart()
    state.staged = VISUAL
    emitEvent('api-session/status', 'chat-1', true)
    await flush()
    emitEvent('api-session/status', 'chat-1', false)
    await flush()
  }

  /** 等过 180ms 的体检延迟并完成状态更新。 */
  async function settleVisualAudit(): Promise<void> {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 220)) })
    await flush()
  }

  function auditBridge(results: readonly (PrototypeVisualAuditResult | null)[]): {
    readonly bridge: StudioBridge
    readonly audit: ReturnType<typeof vi.fn>
    readonly marks: ReturnType<typeof vi.fn>
  } {
    const remaining = [...results]
    const audit = vi.fn(async () => remaining.shift() ?? null)
    const marks = vi.fn(async () => {})
    const bridge: StudioBridge = { ...makeStreamBridge(), runVisualAudit: audit, markAuditPaths: marks }
    return { bridge, audit, marks }
  }

  function promptCalls(): readonly CallRecord[] {
    return calls.filter(call => call.namespace === 'session' && call.method === 'prompt')
  }

  it('0 异常时完全静默：不渲染状态条，也不额外追修', async () => {
    state.staged = null
    const { bridge, audit, marks } = auditBridge([{ issues: [] }])
    await renderApp(bridge)
    await stageTurn()
    marks.mockClear()
    await settleVisualAudit()

    expect(audit).toHaveBeenCalledWith([...VISUAL.changedDomPaths])
    expect(marks).not.toHaveBeenCalled()
    expect(element('studio-visual-audit-strip')).toBeNull()
    expect(promptCalls()).toHaveLength(1)
  })

  it('有异常先标红并带图自动追修一轮，修好后转可折叠绿条', async () => {
    state.staged = null
    const { bridge, audit, marks } = auditBridge([DIRTY, { issues: [] }])
    await renderApp(bridge)
    await stageTurn()
    await settleVisualAudit()

    expect(marks).toHaveBeenCalledWith([AUDIT_ISSUE.domPath])
    const fixing = element('studio-visual-audit-strip')
    expect(fixing?.getAttribute('data-state')).toBe('fixing')
    expect(fixing?.textContent).toContain('正在看图自动修正')
    expect(promptCalls()).toHaveLength(2)
    const promptCall = promptCalls()[1]
    const promptArgs = promptCall?.args
    const request: Record<string, unknown> | undefined =
      isRecord(promptArgs) && isRecord(promptArgs['request']) ? promptArgs['request'] : undefined
    const content: unknown = request?.['content']
    const parts: readonly unknown[] = Array.isArray(content) ? content : []
    expect(parts.length).toBeGreaterThan(0)
    const text = parts.find(part => isRecord(part) && part.type === 'text')
    expect(isRecord(text) ? text.text : '').toContain('【自动修复视觉异常】')
    expect(parts.filter(part => isRecord(part) && part.type === 'image')).toHaveLength(1)

    // 自动追修回合结束：体检 0 异常，绿条可展开看修前问题。
    emitLiveTurnStart()
    emitEvent('api-session/status', 'chat-1', true)
    await flush()
    emitEvent('api-session/status', 'chat-1', false)
    await flush()
    await settleVisualAudit()
    const fixed = element('studio-visual-audit-strip')
    expect(fixed?.getAttribute('data-state')).toBe('fixed')
    expect(fixed?.textContent).toContain('已自动修正')
    expect(promptCalls()).toHaveLength(2)
    expect(audit).toHaveBeenCalledTimes(2)

    await click('studio-visual-audit-toggle')
    expect(element('studio-visual-audit-issues')?.textContent).toContain('文字对比度不足')
  })

  it('自愈后仍有异常转残留并停止循环，重试可再修一轮', async () => {
    state.staged = null
    const { bridge, audit, marks } = auditBridge([DIRTY, RESIDUAL, DIRTY])
    await renderApp(bridge)
    await stageTurn()
    marks.mockClear()
    await settleVisualAudit()

    emitLiveTurnStart()
    emitEvent('api-session/status', 'chat-1', true)
    await flush()
    emitEvent('api-session/status', 'chat-1', false)
    await flush()
    await settleVisualAudit()

    const residual = element('studio-visual-audit-strip')
    expect(residual?.getAttribute('data-state')).toBe('residual')
    expect(residual?.textContent).toContain('停止自动修复')
    expect(element('studio-visual-audit-retry')).not.toBeNull()
    // 严格 1 轮：残留后不再自动发送第三次。
    expect(promptCalls()).toHaveLength(2)
    expect(marks).toHaveBeenCalledTimes(2)

    await click('studio-visual-audit-retry')
    await settleVisualAudit()
    expect(audit).toHaveBeenCalledTimes(3)
    expect(promptCalls()).toHaveLength(3)
    expect(element('studio-visual-audit-strip')?.getAttribute('data-state')).toBe('fixing')
  })
})

describe('暂存改动卡', () => {
  it('视觉卡只列摘要与 DOM 区域数，不再渲染重复操作按钮', async () => {
    await render(<ChangeCard t={t} staged={VISUAL} busy={false} onCommit={vi.fn()} onDiscard={vi.fn()} />)
    expect(element('studio-change-card-visual')).not.toBeNull()
    expect(element('studio-change-summary')?.textContent).toContain('按钮改成主色')
    expect(element('studio-change-dom-count')?.textContent).toContain('2')
    expect(element('studio-change-card-confirm')).toBeNull()
    expect(element('studio-change-card-discard')).toBeNull()
    expect(element('studio-card-view-before')).toBeNull()
    expect(element('studio-card-view-after')).toBeNull()
    expect(element('studio-card-compare')).toBeNull()
  })

  it('需求变更卡展开 Diff 显示增删行并区分同步与仅落盘，不渲染重复画布切换按钮', async () => {
    const onCommit = vi.fn()
    await render(<ChangeCard t={t} staged={BUSINESS} busy={false} syncStatus="skipped_pending" onCommit={onCommit} onDiscard={vi.fn()} />)
    expect(element('studio-change-card-business')).not.toBeNull()
    expect(element('studio-change-requirement-summary')?.textContent).toContain('新增验证码入口')
    expect(element('studio-change-sync')?.getAttribute('data-sync')).toBe('skipped_pending')
    expect(element('studio-card-view-before')).toBeNull()
    expect(element('studio-card-compare')).toBeNull()

    await click('studio-diff-toggle')
    expect(elements('studio-diff-line').some(node => node.getAttribute('data-kind') === 'added')).toBe(true)
    expect(elements('studio-diff-line').some(node => node.getAttribute('data-kind') === 'removed')).toBe(true)

    await act(async () => { (element('studio-amend-toggle') as HTMLInputElement).click() })
    await click('studio-change-card-confirm-sync')
    expect(onCommit).toHaveBeenCalledWith(true, true)
    await click('studio-change-card-commit-only')
    expect(onCommit).toHaveBeenCalledWith(false, false)
  })

  it('模板精调作用域按视觉卡渲染：业务态也不出现需求同步与 amend 入口', async () => {
    await render(
      <ChangeCard t={t} staged={BUSINESS} busy={false} requirementLocked onCommit={vi.fn()} onDiscard={vi.fn()} />,
    )
    expect(element('studio-change-card-visual')).not.toBeNull()
    expect(element('studio-change-card-business')).toBeNull()
    expect(element('studio-change-card-confirm-sync')).toBeNull()
    expect(element('studio-change-card-commit-only')).toBeNull()
    expect(element('studio-amend-toggle')).toBeNull()
    expect(element('studio-requirement-diff')).toBeNull()
  })
})

describe('暂存控制条', () => {
  it('修改前后瞬切与并排对比走宿主画布面，无历史图标与高亮按钮', async () => {
    const bridge = makeBridge()
    await renderApp(bridge)
    expect(element('studio-staged-bar')?.getAttribute('data-staged')).toBe('true')
    expect(element('studio-snapshots-trigger')).toBeNull()
    expect(element('studio-snapshots')).toBeNull()
    expect(element('studio-highlight-toggle')).toBeNull()

    await click('studio-view-before')
    expect(loadCalls.at(-1)).toMatchObject({ html: COMMITTED, beforeHtml: COMMITTED })
    await click('studio-view-after')
    expect(loadCalls.at(-1)).toMatchObject({ html: VISUAL.html, beforeHtml: COMMITTED })

    // 打开即自动高亮本轮改动区域。
    expect(highlightCalls.at(-1)).toEqual([...VISUAL.changedDomPaths])

    // 顶栏并排对比开关可进可退，退出后恢复修改前/修改后分段胶囊。
    await click('studio-compare-toggle')
    expect(modeCalls.at(-1)).toBe('compare-side-by-side')
    expect(element('studio-compare-toggle')?.getAttribute('data-active')).toBe('true')
    expect(element('studio-compare-status')?.textContent).toContain('并排对比中')
    expect(element('studio-view-before')).toBeNull()

    await click('studio-compare-exit')
    expect(modeCalls.at(-1)).toBe('split')
    expect(element('studio-compare-toggle')?.getAttribute('data-active')).toBe('false')
    expect(element('studio-view-before')).not.toBeNull()
    await click('studio-view-before')
    expect(loadCalls.at(-1)).toMatchObject({ html: COMMITTED, beforeHtml: COMMITTED })
  })

  it('没有暂存时顶部不渲染占位操作条，并排对比图标禁用并说明原因', async () => {
    state.staged = null
    const bridge = makeBridge()
    await renderApp(bridge)
    expect(element('studio-staged-bar')).toBeNull()
    expect(container.textContent).not.toContain('暂无未落盘的修改')
    const compare = element('studio-compare-toggle') as HTMLButtonElement
    expect(compare.disabled).toBe(true)
    expect(compare.getAttribute('title')).toBe('暂无可对比的修改')
    expect(compare.getAttribute('aria-label')).toBe('暂无可对比的修改')
    expect(element('studio-snapshots-trigger')).toBeNull()
    expect(element('studio-mode-toggle')).not.toBeNull()
  })

  it('顶部并排对比图标可进可退，全屏悬浮态保留并排对比且支持退出', async () => {
    const bridge = makeBridge()
    await renderApp(bridge)
    const compare = (): HTMLElement | null => element('studio-compare-toggle')
    expect(compare()?.getAttribute('title')).toBe('并排对比')
    expect(compare()?.getAttribute('aria-label')).toBe('并排对比')
    expect(compare()?.getAttribute('data-active')).toBe('false')

    await click('studio-compare-toggle')
    expect(modeCalls.at(-1)).toBe('compare-side-by-side')
    expect(loadCalls.at(-1)).toMatchObject({ html: VISUAL.html, beforeHtml: COMMITTED })
    expect(compare()?.getAttribute('data-active')).toBe('true')
    expect(compare()?.getAttribute('aria-pressed')).toBe('true')
    expect(compare()?.getAttribute('title')).toBe('退出对比')

    // 切全屏时保留并排对比状态，且显示浮窗折叠胶囊。
    await click('studio-mode-toggle')
    expect(modeCalls.at(-1)).toBe('compare-fullscreen-pinned')
    expect(element('studio-app')?.className).toContain('studio-app-pinned')
    expect(element('studio-floating-collapse')).not.toBeNull()

    // 悬浮态退出并排对比回到 fullscreen-pinned。
    await click('studio-compare-toggle')
    expect(modeCalls.at(-1)).toBe('fullscreen-pinned')
    expect(compare()?.getAttribute('data-active')).toBe('false')
    expect(element('studio-app')?.className).toContain('studio-app-pinned')

    // 悬浮态再次进入并排对比，再切回分屏保留并排对比。
    await click('studio-compare-toggle')
    expect(modeCalls.at(-1)).toBe('compare-fullscreen-pinned')
    await click('studio-mode-toggle')
    expect(modeCalls.at(-1)).toBe('compare-side-by-side')
  })

  it('确认落盘刷新正式版、放弃回退重载画布，线上入参都包 input', async () => {
    const bridge = makeBridge()
    await renderApp(bridge)
    await click('studio-commit-staged')
    expect(calls.some(call => call.namespace === 'prototype' && call.method === 'commitStaged'
      && isRecord(call.args.input) && call.args.input.requirementId === 'REQ-01')).toBe(true)
    expect(loadCalls.at(-1)).toMatchObject({ html: COMMITTED })
    expect(element('studio-staged-bar')).toBeNull()

    state.staged = BUSINESS
    await renderApp(bridge)
    await click('studio-discard-staged')
    expect(calls.some(call => call.namespace === 'prototype' && call.method === 'discardStaged'
      && isRecord(call.args.input) && call.args.input.requirementId === 'REQ-01')).toBe(true)
    expect(loadCalls.at(-1)).toMatchObject({ html: COMMITTED })
  })

  it('回合完成后自动切到修改后、高亮改动区域，并在该轮回复后紧跟精简改动卡', async () => {
    state.staged = null
    const bridge = makeStreamBridge()
    await renderApp(bridge)
    expect(element('studio-change-card-visual')).toBeNull()

    await typeInstruction('把主按钮改成主色')
    await click('studio-send-instruction')
    expect(element('studio-turn-running')).not.toBeNull()

    // 这一轮宿主暂存出结果：回合结束后画布自动切到修改后，并高亮改动区域。
    state.staged = VISUAL
    emitLiveTurnStart()
    emitEvent('api-session/status', 'chat-1', true)
    await flush()
    emitEvent('api-session/status', 'chat-1', false)
    await flush()

    expect(loadCalls.at(-1)).toMatchObject({ html: VISUAL.html, beforeHtml: COMMITTED })
    expect(highlightCalls.at(-1)).toEqual([...VISUAL.changedDomPaths])
    expect(element('studio-view-after')?.getAttribute('aria-pressed')).toBe('true')
    const card = element('studio-change-card-visual')
    expect(card).not.toBeNull()
    expect(element('studio-round-card')?.contains(card)).toBe(true)
    // 视觉卡不再渲染重复操作按钮，操作统一收口在顶部暂存控制条。
    expect(element('studio-card-view-before')).toBeNull()
    expect(element('studio-card-compare')).toBeNull()
    expect(element('studio-change-card-confirm')).toBeNull()
  })

  it('全屏折叠为胶囊再展开不丢暂存态与会话', async () => {
    const bridge = makeBridge()
    await renderApp(bridge)
    await click('studio-mode-toggle')
    expect(modeCalls).toContain('fullscreen-pinned')
    expect(element('studio-floating-collapse')).not.toBeNull()

    await click('studio-floating-collapse')
    expect(boundsCalls.at(-1)).toMatchObject({ x: -1, y: -1, width: 260, height: 48, collapsed: true })
    expect(element('studio-body')?.hidden).toBe(true)
    expect(element('studio-staged-bar')).not.toBeNull()

    await click('studio-floating-collapse')
    expect(boundsCalls.at(-1)).toMatchObject({ x: -1, y: -1, width: 380, height: 520, collapsed: false })
    expect(element('studio-body')?.hidden).toBe(false)
    expect(element('studio-anchor-composer')).not.toBeNull()
  })
})

describe('会话兜底', () => {
  it('优先用显式会话号，其次本需求上次用过的工作室会话', () => {
    expect(resolveStudioSessionId('REQ-01', 'url-session')).toBe('url-session')
    localStorage.setItem('lcoder.studio.session.REQ-01', 'stored-session')
    expect(resolveStudioSessionId('REQ-01')).toBe('stored-session')
  })

  it('prototype/* 先问协作会话、再用作用域会话兜底，同一会话号只问一次', () => {
    expect(resolveRemoteSessionIds('chat-1', 'scope-1')).toEqual(['chat-1', 'scope-1'])
    expect(resolveRemoteSessionIds('chat-1', 'chat-1')).toEqual(['chat-1'])
    expect(resolveRemoteSessionIds(null, 'scope-1')).toEqual(['scope-1'])
    expect(resolveRemoteSessionIds('', 'scope-1')).toEqual(['scope-1'])
    expect(resolveRemoteSessionIds(null, null)).toEqual([])
  })
})

/** 取 prototype/* 某方法依次用过的会话号。 */
function prototypeSessions(method: string): readonly string[] {
  return calls
    .filter(call => call.namespace === 'prototype' && call.method === method)
    .map(call => isRecord(call.args.input) && typeof call.args.input.sessionId === 'string' ? call.args.input.sessionId : '')
}

/** 取 prototype/* 某方法最后一次的 input 字段。 */
function lastPrototypeInput(method: string): Record<string, unknown> | undefined {
  const found = calls.filter(call => call.namespace === 'prototype' && call.method === method).at(-1)
  return found !== undefined && isRecord(found.args.input) ? found.args.input : undefined
}

describe('暂存会话作用域', () => {
  /** 本需求上次用过协作会话 chat-1；URL 带来的作用域会话号只作兜底。 */
  const openScoped = async (): Promise<void> => {
    localStorage.setItem('lcoder.studio.session.REQ-01', 'chat-1')
    await renderApp(makeBridge(), 'scope-url')
  }

  it('协作会话有暂存时打开即显示修改后、高亮改动区域，并排对比图标可点', async () => {
    sessionGate = { stagedIn: ['chat-1'], missing: [], denied: [] }
    await openScoped()

    // 暂存落在协作会话名下：prototype/* 先问它，作用域会话看不到暂存也不该被用来请求。
    expect(prototypeSessions('getStaged')[0]).toBe('chat-1')
    expect(loadCalls.at(-1)).toMatchObject({ html: VISUAL.html, beforeHtml: COMMITTED })
    expect(highlightCalls.at(-1)).toEqual([...VISUAL.changedDomPaths])
    expect(element('studio-staged-bar')?.getAttribute('data-staged')).toBe('true')
    expect(element('studio-view-after')?.getAttribute('aria-pressed')).toBe('true')
    const compare = element('studio-compare-toggle') as HTMLButtonElement
    expect(compare.disabled).toBe(false)
    expect(compare.getAttribute('data-active')).toBe('false')

    // 落盘同样走协作会话，不回到作用域会话。
    await click('studio-commit-staged')
    expect(lastPrototypeInput('commitStaged')?.sessionId).toBe('chat-1')
  })

  it('协作会话报没有工作区时回退作用域会话重试一次并拿到暂存', async () => {
    sessionGate = { stagedIn: ['scope-url'], missing: ['chat-1'], denied: [] }
    await openScoped()

    expect(prototypeSessions('getStaged').slice(0, 2)).toEqual(['chat-1', 'scope-url'])
    expect(element('studio-notice')).toBeNull()
    expect(loadCalls.at(-1)).toMatchObject({ html: VISUAL.html, beforeHtml: COMMITTED })
    expect(highlightCalls.at(-1)).toEqual([...VISUAL.changedDomPaths])
    expect((element('studio-compare-toggle') as HTMLButtonElement).disabled).toBe(false)

    // 回退后的会话号同样用于写操作：放弃不该再撞上没有工作区。
    await click('studio-discard-staged')
    expect(lastPrototypeInput('discardStaged')?.sessionId).toBe('scope-url')
    expect(loadCalls.at(-1)).toMatchObject({ html: COMMITTED })
  })

  it('并排对比图标可进可退，退出后可切修改前', async () => {
    sessionGate = { stagedIn: ['chat-1'], missing: [], denied: [] }
    await openScoped()

    await click('studio-compare-toggle')
    expect(modeCalls.at(-1)).toBe('compare-side-by-side')
    expect(element('studio-compare-toggle')?.getAttribute('data-active')).toBe('true')

    await click('studio-compare-toggle')
    expect(modeCalls.at(-1)).toBe('split')
    expect(element('studio-compare-toggle')?.getAttribute('data-active')).toBe('false')
    expect(element('studio-view-after')?.getAttribute('aria-pressed')).toBe('true')

    await click('studio-view-before')
    expect(loadCalls.at(-1)).toMatchObject({ html: COMMITTED, beforeHtml: COMMITTED })
    expect(element('studio-view-before')?.getAttribute('aria-pressed')).toBe('true')
  })

  it('两个会话都报没有工作区时不再重试，直接报错', async () => {
    sessionGate = { stagedIn: [], missing: ['chat-1', 'scope-url'], denied: [] }
    await openScoped()

    // 每类候选只问一次：没有第三个会话号可以再试。
    expect(prototypeSessions('getStaged')).toEqual(['chat-1', 'scope-url'])
    expect(element('studio-notice')?.textContent).toContain('会话不存在或没有工作区')
    expect((element('studio-compare-toggle') as HTMLButtonElement).disabled).toBe(true)
  })

  it('其它失败不换会话重试，直接把错误交给界面', async () => {
    sessionGate = { stagedIn: ['chat-1'], missing: [], denied: ['chat-1'] }
    await openScoped()

    expect(prototypeSessions('getStaged')).toEqual(['chat-1'])
    expect(element('studio-notice')?.textContent).toContain('参数不合法')
  })
})

describe('模板精调模式', () => {
  it('按 __template__ 读取播种页，隐藏提交与需求同步，只保留存为官方单页和撤销暂存', async () => {
    state.committedHtml = '<html><body>模板页</body></html>'
    state.staged = {
      ...BUSINESS,
      requirementId: '__template__',
    }
    await renderTemplateStudioApp(makeBridge())

    expect(lastPrototypeInput('getStaged')?.requirementId).toBe('__template__')
    expect(element('studio-title')?.textContent).toContain('模板精调模式')
    expect(element('studio-template-mode')).toBeNull()
    // 顶栏不再放大按钮；模板模式的保存入口只剩最右那颗图标，单页模板走官方母版。
    expect(element('studio-head-actions')?.querySelector('[data-testid="studio-save-official-pattern"]')).toBeNull()
    expect(element('studio-head-save')?.getAttribute('data-save-kind')).toBe('official-pattern')
    expect(element('studio-head-save')?.getAttribute('data-save-testid')).toBe('studio-save-official-pattern')
    expect(element('studio-head-save')?.closest('[data-testid="studio-head-actions"]')).not.toBeNull()
    expect(element('studio-template-save')).toBeNull()

    // 模板作用域没有正式版与需求正文：提交正式版入口不出现，只留下撤销暂存。
    expect(element('studio-commit-staged')).toBeNull()
    expect(element('studio-discard-staged')?.textContent).toContain('撤销暂存')
    expect(element('studio-staged-bar')?.getAttribute('data-staged')).toBe('true')
  })

  it('撤销暂存走 __template__，画布回到最初选中的模板页', async () => {
    state.committedHtml = '<html><body>模板页</body></html>'
    state.staged = { ...VISUAL, requirementId: '__template__' }
    await renderTemplateStudioApp(makeBridge())

    await click('studio-discard-staged')
    expect(lastPrototypeInput('discardStaged')?.requirementId).toBe('__template__')
    expect(loadCalls.at(-1)).toMatchObject({ html: state.committedHtml })
    expect(element('studio-notice')?.textContent).toContain('最初选中的模板页')
  })
})

describe('分屏右栏拖拽调宽', () => {
  const initialWidth = window.innerWidth

  /** jsdom 没有 PointerEvent 构造器；MouseEvent 带上 screenX 同样能触发 React 的 pointer 监听。 */
  function pointerEvent(type: string, screenX: number): MouseEvent {
    return new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, screenX })
  }

  /** 覆盖视口宽度：组件按 innerWidth 推当前右栏宽度。 */
  function setViewportWidth(width: number): void {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
  }

  afterEach(() => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: initialWidth })
  })

  it('分屏显示中缝、置顶浮窗隐藏；拖动按 screenX 增量节流上报并在松手后记忆宽度', async () => {
    setViewportWidth(520)
    await renderApp(makeBridge())
    const resizer = element('studio-split-resizer')
    expect(resizer).not.toBeNull()
    expect(resizer?.getAttribute('role')).toBe('separator')
    expect(resizer?.getAttribute('aria-orientation')).toBe('vertical')

    await act(async () => {
      resizer?.dispatchEvent(pointerEvent('pointerdown', 500))
      resizer?.dispatchEvent(pointerEvent('pointermove', 490))
      resizer?.dispatchEvent(pointerEvent('pointermove', 460))
    })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)) })
    // 同一帧内的两次移动合并成一次 -40：向左拖，右栏变宽。
    expect(panelResizeCalls).toEqual([-40])

    await act(async () => { resizer?.dispatchEvent(pointerEvent('pointerup', 460)) })
    // 起点 520 + 40 = 560；只有松手才写偏好存储。
    expect(localStorage.getItem(STUDIO_PANEL_WIDTH_KEY)).toBe('560')

    await click('studio-mode-toggle')
    expect(element('studio-split-resizer')).toBeNull()
  })

  it('打开时按记忆宽度与当前视口的差值恢复右栏，越界值按 340–640 钳位', async () => {
    setViewportWidth(600)
    localStorage.setItem(STUDIO_PANEL_WIDTH_KEY, '480')
    await renderApp(makeBridge())
    expect(panelResizeCalls).toEqual([120])

    panelResizeCalls = []
    await act(async () => { root.unmount() })
    container.remove()
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    localStorage.setItem(STUDIO_PANEL_WIDTH_KEY, '9999')
    await renderApp(makeBridge())
    expect(panelResizeCalls).toEqual([600 - 640])
  })
})

describe('多页模板联合精调', () => {
  /** 以零售双端模板打开 Studio，激活第 3 页（移动端）。 */
  function multiPageFixture(templateOverride?: PrototypeTemplate): {
    readonly template: PrototypeTemplate
    readonly context: TemplateStudioContext
    readonly html: string
  } {
    const template = templateOverride ?? BUILTIN_PROTOTYPE_TEMPLATES[0]
    if (template === undefined) throw new Error('缺少内置零售模板')
    const library = resolvePrototypeLibrary(template.libraryId)
    const input = {
      template,
      activePageIndex: 2,
      library,
      theme: 'light' as const,
      t,
      scopeSessionId: 'scope-template',
    }
    const context = buildTemplateStudioContext(input)
    saveTemplateStudioContext(context)
    return { template, context, html: buildTemplateStudioHtml(input) }
  }

  function renderMultiTemplate(bridge: StudioBridge, canManage = true): Promise<void> {
    return renderTemplateStudioApp(bridge, canManage)
  }

  async function typePageName(value: string): Promise<void> {
    const input = element('studio-page-add-name') as HTMLInputElement
    await act(async () => {
      // oxlint-disable-next-line typescript/unbound-method -- 原生 value setter 要用 call 绑定到该输入框。
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
      setter?.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await flush()
  }

  /** 往模板信息弹层的单行/多行输入写值。 */
  async function typeMetaField(testId: string, value: string): Promise<void> {
    const node = element(testId) as HTMLInputElement | HTMLTextAreaElement
    const prototype = node instanceof window.HTMLTextAreaElement
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype
    await act(async () => {
      // oxlint-disable-next-line typescript/unbound-method -- 原生 value setter 要用 call 绑定到该输入控件。
      const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set
      setter?.call(node, value)
      node.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await flush()
  }

  /** 选择模板信息弹层的行业分类。 */
  async function chooseMetaCategory(value: string): Promise<void> {
    const node = element('studio-template-meta-category') as HTMLSelectElement
    await act(async () => {
      // oxlint-disable-next-line typescript/unbound-method -- 原生 value setter 要用 call 绑定到该下拉。
      const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')?.set
      setter?.call(node, value)
      node.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await flush()
  }

  async function openPage(pageId: string): Promise<void> {
    await openPagePicker()
    const pill = elements('studio-page-pill').find(node => node.dataset.pageId === pageId)
    expect(pill).toBeDefined()
    await act(async () => { pill?.click() })
    await flush()
  }

  it('母版预览的图标宫格、设置行与底部导航都内联 16px 线性 SVG', () => {
    const library = resolvePrototypeLibrary('modern-glass')
    const mobile = buildPatternPreviewHtml(library, 'mobile.home', 'light', t)
    expect(mobile).toContain('preview-tabbar')
    expect(mobile).toMatch(/<span class="preview-tab-dot"><svg[^>]*width="16"/u)
    expect(mobile).toMatch(/<span class="ui-icon-badge"><svg[^>]*width="16"/u)
    expect(mobile).toContain('stroke="currentColor"')

    const profile = buildPatternPreviewHtml(library, 'mobile.profile-grid', 'light', t)
    expect(profile).toMatch(/<span class="ui-icon-badge"><svg[^>]*width="16"/u)
    expect(profile).toContain('ui-setting-row')

    const desktop = buildPatternPreviewHtml(library, 'desktop.dashboard', 'light', t)
    expect(desktop).toMatch(/<div class="preview-nav[^"]*"><svg[^>]*width="16"/u)
  })

  it('整套模板组装成多页 HTML，全部页面都带 data-tpl-page-id，移动端页包手机框', async () => {
    const { context, html } = multiPageFixture()
    expect(loadTemplateStudioContext('scope-template')?.templateId).toBe(context.templateId)
    expect(html).toContain(`data-active-page="${context.activePageId}"`)
    for (const page of context.pages) {
      expect(html).toContain(`data-tpl-page-id="${page.pageId}"`)
      expect(html).toContain(`data-tpl-page-name="${page.pageName}"`)
    }
    expect((html.match(/<section class="lcoder-tpl-page"/gu) ?? [])).toHaveLength(context.pages.length)
    expect(html).toContain('data-tpl-portal="mobile"')
    expect(html).toContain('data-tpl-portal="desktop"')
    // 移动端画布固定手机框，桌面端宽屏居中，不随窗口拉伸。
    expect(html).toContain('lcoder-phone')
    expect(html).toContain('width: 390px')
    expect(html).toContain('border: 8px solid #18181b')
    expect(html).toContain('max-width: 1280px')
    expect(html).toContain('#eef0f4')

    const extracted = extractTemplateStudioPages(html)
    expect(extracted.map(page => page.pageId)).toEqual(context.pages.map(page => page.pageId))
    expect(extracted.some(page => page.html.includes('preview-mobile'))).toBe(true)
    expect(extracted.some(page => page.html.includes('preview-desktop'))).toBe(true)
  })

  it('纯模板源码进画布前由 loadHtml 现场套壳，前后对比也各套一份', async () => {
    const { context, template } = multiPageFixture()
    const html = renderTemplateSourceHtml(context, resolvePrototypeLibrary(template.libraryId))
    state.committedHtml = html
    state.staged = null
    await renderMultiTemplate(makeBridge())

    const loaded = loadCalls.at(-1)
    expect(loaded?.html).toContain('lcoder-inf-stage')
    expect(loaded?.html).toContain('lcoder-phone')
    expect(loaded?.html).toContain(`data-active-page="${context.activePageId}"`)
    expect(loaded?.html).not.toBe(html)
    // 后端暂存仍是纯模板源码，画布载荷只是现场包装，不写回模板基线。
    expect(html).not.toContain('lcoder-inf-stage')

    await click('studio-compare-toggle')
    expect(loadCalls.at(-1)?.beforeHtml).toContain('lcoder-inf-stage')
    expect(loadCalls.at(-1)?.beforeHtml).not.toBe(html)
  })

  it('外观弹层切亮暗、素材与主色都会重载画布并写回上下文', async () => {
    const { context, html } = multiPageFixture()
    state.committedHtml = html
    state.staged = null
    await renderMultiTemplate(makeBridge())

    // 外观弹层默认收起，图标按钮点开后才有主题控件。
    expect(element('studio-theme-bar')).toBeNull()
    await openStylePanel()
    expect(element('studio-theme-bar')).not.toBeNull()

    await click('studio-theme-dark')
    expect(element('studio-theme-dark')?.getAttribute('aria-pressed')).toBe('true')
    const darkHtml = loadCalls.at(-1)?.html ?? ''
    expect(darkHtml).toContain('data-theme="dark"')
    // 保留激活页：切换前后仍是第 3 页。
    expect(darkHtml).toContain(`data-active-page="${context.activePageId}"`)

    await clickSelector('[data-testid="studio-theme-accent"][data-accent="#7C3AED"]')
    const accentHtml = loadCalls.at(-1)?.html ?? ''
    expect(accentHtml).toContain('--accent: #7C3AED')
    expect(accentHtml).toContain('--accent-soft: color-mix(in srgb, #7C3AED 14%, transparent)')
    expect(loadTemplateStudioContext('scope-template')?.theme).toBe('dark')
    expect(loadTemplateStudioContext('scope-template')?.accentOverride).toBe('#7C3AED')

    await click('studio-theme-accent-reset')
    expect(loadCalls.at(-1)?.html ?? '').not.toContain('--accent: #7C3AED')
    expect(loadTemplateStudioContext('scope-template')?.accentOverride).toBeUndefined()

    await clickSelector('[data-testid="studio-theme-library"][data-library-id="pixel-8bit"]')
    expect(loadTemplateStudioContext('scope-template')?.libraryId).toBe('pixel-8bit')
    expect(loadCalls.at(-1)?.html).toContain(resolvePrototypeLibrary('pixel-8bit').tokensCss)

    // Esc 关闭弹层：不再渲染主题控件，布局分段仍在顶栏。
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
    await flush()
    expect(element('studio-theme-bar')).toBeNull()
    expect(element('studio-layout')).not.toBeNull()
  })

  it('只改素材即可保存，保存后外观基线刷新并能按已保存外观重开', async () => {
    const { html } = multiPageFixture()
    state.committedHtml = html
    state.staged = null
    await renderMultiTemplate(makeBridge())

    expect((element('studio-head-save') as HTMLButtonElement).disabled).toBe(true)
    await openStylePanel()
    await clickSelector('[data-testid="studio-theme-library"][data-library-id="pixel-8bit"]')
    expect((element('studio-head-save') as HTMLButtonElement).disabled).toBe(false)

    await click('studio-head-save')
    const saved = loadPrototypeTemplates().userTemplates[0]
    if (saved === undefined) throw new Error('缺少保存后的自建模板')
    expect(saved.libraryId).toBe('pixel-8bit')
    expect(saved.theme).toBe('light')
    expect(saved.accentOverride).toBeUndefined()
    // 保存成功后基线更新：外观不再待保存。
    expect((element('studio-head-save') as HTMLButtonElement).disabled).toBe(true)

    const reopened = buildTemplateStudioContext({
      template: saved,
      library: resolvePrototypeLibrary(saved.libraryId),
      t,
      scopeSessionId: 'scope-template',
    })
    expect(reopened.libraryId).toBe('pixel-8bit')
    expect(reopened.theme).toBe('light')
    expect(reopened.accentOverride).toBeUndefined()
  })

  it('只改主色即可保存，重开后仍带显式主色', async () => {
    const { html } = multiPageFixture()
    state.committedHtml = html
    state.staged = null
    await renderMultiTemplate(makeBridge())

    await openStylePanel()
    await clickSelector('[data-testid="studio-theme-accent"][data-accent="#059669"]')
    expect((element('studio-head-save') as HTMLButtonElement).disabled).toBe(false)
    await click('studio-head-save')

    const saved = loadPrototypeTemplates().userTemplates[0]
    if (saved === undefined) throw new Error('缺少保存后的自建模板')
    expect(saved.accentOverride).toBe('#059669')
    expect(saved.libraryId).toBe('soft-card')
    expect(saved.theme).toBe('light')
    expect((element('studio-head-save') as HTMLButtonElement).disabled).toBe(true)

    const library = resolvePrototypeLibrary(saved.libraryId)
    const reopened = buildTemplateStudioContext({
      template: saved,
      library,
      t,
      scopeSessionId: 'scope-template',
    })
    expect(reopened.accentOverride).toBe('#059669')
    expect(renderTemplateSourceHtml(reopened, library)).toContain('--accent: #059669')
  })

  it('只改主题即可保存，重开后按已保存主题渲染', async () => {
    const { html } = multiPageFixture()
    state.committedHtml = html
    state.staged = null
    await renderMultiTemplate(makeBridge())

    await openStylePanel()
    await click('studio-theme-dark')
    expect((element('studio-head-save') as HTMLButtonElement).disabled).toBe(false)
    await click('studio-head-save')

    const saved = loadPrototypeTemplates().userTemplates[0]
    if (saved === undefined) throw new Error('缺少保存后的自建模板')
    expect(saved.theme).toBe('dark')
    expect(saved.libraryId).toBe('soft-card')
    expect(saved.accentOverride).toBeUndefined()
    expect((element('studio-head-save') as HTMLButtonElement).disabled).toBe(true)

    const library = resolvePrototypeLibrary(saved.libraryId)
    const reopened = buildTemplateStudioContext({
      template: saved,
      library,
      t,
      scopeSessionId: 'scope-template',
    })
    expect(reopened.theme).toBe('dark')
    expect(renderTemplateSourceHtml(reopened, library)).toContain('data-theme="dark"')
  })

  it('显式主色跨素材与主题保留，重置回到素材默认色，改回已保存值取消待保存', async () => {
    const { html } = multiPageFixture()
    state.committedHtml = html
    state.staged = null
    await renderMultiTemplate(makeBridge())

    await openStylePanel()
    await clickSelector('[data-testid="studio-theme-accent"][data-accent="#7C3AED"]')
    // 切素材与切主题只换默认主色，用户显式选过的主色继续生效。
    await clickSelector('[data-testid="studio-theme-library"][data-library-id="pixel-8bit"]')
    expect(loadTemplateStudioContext('scope-template')?.accentOverride).toBe('#7C3AED')
    await click('studio-theme-dark')
    expect(loadTemplateStudioContext('scope-template')?.accentOverride).toBe('#7C3AED')
    expect(loadCalls.at(-1)?.html ?? '').toContain('--accent: #7C3AED')
    expect((element('studio-head-save') as HTMLButtonElement).disabled).toBe(false)

    // 重置：清空覆盖，回到所选素材当前主题的默认主色。
    await click('studio-theme-accent-reset')
    expect(loadTemplateStudioContext('scope-template')?.accentOverride).toBeUndefined()
    expect(loadCalls.at(-1)?.html ?? '').not.toContain('--accent: #7C3AED')

    // 改回已保存的素材与主题：外观差异归零，保存图标回到灰态。
    await click('studio-theme-light')
    await clickSelector('[data-testid="studio-theme-library"][data-library-id="soft-card"]')
    expect((element('studio-head-save') as HTMLButtonElement).disabled).toBe(true)
  })

  it('外观切换保留暂存正文、精调标记与跨页批注', async () => {
    const { context, html } = multiPageFixture()
    state.committedHtml = html
    state.staged = {
      ...VISUAL,
      requirementId: '__template__',
      html: html.replace('class="preview-mobile-body"', 'class="preview-mobile-body refined"'),
    }
    await renderMultiTemplate(makeBridge())

    emitSelection('body > div.hero', '核心数值卡')
    await openPagePicker()
    expect(element('studio-page-refined')).not.toBeNull()
    expect(elements('studio-anchor-chip')).toHaveLength(1)

    await openStylePanel()
    await click('studio-theme-dark')
    await clickSelector('[data-testid="studio-theme-library"][data-library-id="pixel-8bit"]')
    await clickSelector('[data-testid="studio-theme-accent"][data-accent="#7C3AED"]')

    // 暂存正文没被清掉：暂存条仍在，画布仍带精调后的正文。
    expect(element('studio-staged-bar')).not.toBeNull()
    const appearanceHtml = loadCalls.at(-1)?.html ?? ''
    expect(appearanceHtml).toContain('preview-mobile-body refined')
    expect(appearanceHtml).toContain('data-theme="dark"')
    expect(appearanceHtml).toContain('--accent: #7C3AED')
    // 跨页批注与所属页仍在。
    expect(elements('studio-anchor-chip')).toHaveLength(1)
    expect(element('studio-anchor-page')?.textContent).toBe(context.pages[2]?.pageName)
    await openPagePicker()
    expect(element('studio-page-refined')).not.toBeNull()
  })

  it('页面胶囊切换激活页并保留跨页批注计数与卡片', async () => {
    const { context, html } = multiPageFixture()
    state.committedHtml = html
    state.staged = null
    await renderMultiTemplate(makeBridge())

    const mobilePages = context.pages.filter(page => page.portal === 'mobile')
    const desktopPages = context.pages.filter(page => page.portal === 'desktop')
    // 页面下拉收起时只显示当前页名，展开后才有页面弹层。
    expect(element('studio-page-bar')).toBeNull()
    expect(element('studio-current-page')?.textContent).toBe(context.pages[2]?.pageName)
    await openPagePicker()
    expect(element('studio-page-bar')).not.toBeNull()
    // 双端模板先分段：默认只显示当前端的页面胶囊。
    expect(element('studio-page-portal-mobile')?.getAttribute('aria-pressed')).toBe('true')
    expect(elements('studio-page-pill')).toHaveLength(mobilePages.length)

    emitSelection('body > div.hero', '核心数值卡')
    expect(element('studio-page-notes')?.textContent).toBe('1')
    expect(element('studio-anchor-page')?.textContent).toBe(context.pages[2]?.pageName)

    await click('studio-page-portal-desktop')
    expect(element('studio-page-portal-desktop')?.getAttribute('aria-pressed')).toBe('true')
    expect(elements('studio-page-pill')).toHaveLength(desktopPages.length)
    expect(loadCalls.at(-1)?.html).toContain(`data-active-page="${desktopPages[0]?.pageId}"`)
    // 跨页批注不因切页丢失。
    expect(elements('studio-anchor-chip')).toHaveLength(1)
    expect(element('studio-anchor-page')?.textContent).toBe(context.pages[2]?.pageName)

    await click('studio-page-portal-mobile')
    expect(element('studio-page-notes')?.textContent).toBe('1')
  })

  it('跨页点选按 DOM 路径里的模板页 id 显示各自真实页名', async () => {
    const { context, html } = multiPageFixture()
    state.committedHtml = html
    state.staged = null
    await renderMultiTemplate(makeBridge())

    const mobilePage = context.pages.find(page => page.portal === 'mobile')
    const desktopPage = context.pages.find(page => page.portal === 'desktop')
    if (mobilePage === undefined || desktopPage === undefined) throw new Error('缺少双端页面')
    // 画布总览一屏里点两张不同页的元素：路径前缀决定归属，而不是当前激活页。
    emitSelection(
      `section[data-tpl-page-id="${mobilePage.pageId}"] > div.preview-mobile:nth-child(1) > button.tab:nth-child(1)`,
      '浏览',
    )
    emitSelection(
      `section[data-tpl-page-id="${desktopPage.pageId}"] > div.preview-desktop:nth-child(1) > button.nav:nth-child(1)`,
      '导航',
    )

    expect(elements('studio-anchor-page').map(node => node.textContent)).toEqual([
      mobilePage.pageName,
      desktopPage.pageName,
    ])
    // 画布编号也按真实锚点顺序同步。
    expect(selectedAnchorCalls.at(-1)).toEqual([
      { domPath: `section[data-tpl-page-id="${mobilePage.pageId}"] > div.preview-mobile:nth-child(1) > button.tab:nth-child(1)`, index: 1 },
      { domPath: `section[data-tpl-page-id="${desktopPage.pageId}"] > div.preview-desktop:nth-child(1) > button.nav:nth-child(1)`, index: 2 },
    ])
  })

  it('画布内点击跳页后右侧页面胶囊只同步高亮，不重载画布', async () => {
    const { context, html } = multiPageFixture()
    state.committedHtml = html
    state.staged = null
    await renderMultiTemplate(makeBridge())

    const loadsBefore = loadCalls.length
    expect(element('studio-current-page')?.textContent).toBe(context.pages[2]?.pageName)

    const target = context.pages.find(page => page.portal === 'desktop')
    if (target === undefined) throw new Error('缺少 PC 端页面')
    emitPageChange(target.pageId)

    // 右端分段与高亮跟着画布走：切到 PC 端并只显示 PC 页胶囊。
    await openPagePicker()
    expect(element('studio-current-page')?.textContent).toBe(target.pageName)
    expect(element('studio-page-portal-desktop')?.getAttribute('aria-pressed')).toBe('true')
    expect(elements('studio-page-pill')).toHaveLength(context.pages.filter(page => page.portal === 'desktop').length)
    expect(elements('studio-page-pill').some(node => node.dataset.pageId === target.pageId)).toBe(true)
    // 存储里的激活页也写回，重新打开 Studio 不会跳回旧页。
    expect(loadTemplateStudioContext('scope-template')?.activePageId).toBe(target.pageId)
    // 关键：这是画布内自己的切页，不能再下发一次 HTML 重载。
    expect(loadCalls).toHaveLength(loadsBefore)
  })

  it('批注绑定 [页面名]，发送提示词带涉及页面清单与 data-tpl-page-id', async () => {
    const { context, html } = multiPageFixture()
    state.committedHtml = html
    state.staged = null
    await renderMultiTemplate(makeStreamBridge())

    emitSelection('body > div.hero', '核心数值卡')
    await openPagePicker()
    await click('studio-page-portal-desktop')
    // 卡片头部页面胶囊点回批注所属页。
    await click('studio-anchor-page')
    expect(loadCalls.at(-1)?.html).toContain(`data-active-page="${context.pages[2]?.pageId}"`)

    await typeInstruction('#1 改成深灰高级感卡片')
    await click('studio-send-instruction')
    const promptCall = calls.find(call => call.namespace === 'session' && call.method === 'prompt')
    const request = isRecord(promptCall?.args.request) ? promptCall?.args.request : undefined
    const content = Array.isArray(request?.content) ? request.content : []
    const text = isRecord(content[0]) && typeof content[0].text === 'string' ? content[0].text : ''
    expect(text).toContain('【模板多页工作区】')
    expect(text).toContain(`【${context.pages[2]?.pageName}】`)
    expect(text).toContain(`data-tpl-page-id=${context.pages[2]?.pageId}`)
    expect(text).toContain(`.spec/prototypes/__template__/pages/${context.pages[2]?.pageId ?? ''}.html`)
    expect(text).not.toContain('staged/')
    expect(text).toContain('保留其余页面的 section')
    expect(text).toContain('#1 改成深灰高级感卡片')
  })

  it('顶栏保存图标可仅保存本机，底部保存栏已移除', async () => {
    const { html } = multiPageFixture()
    state.committedHtml = html
    state.staged = {
      ...VISUAL,
      requirementId: '__template__',
      html: html.replace('class="preview-mobile-body"', 'class="preview-mobile-body refined"'),
    }
    await renderMultiTemplate(makeBridge())

    expect(element('studio-head-actions')?.querySelector('[data-testid="studio-save-official-pattern"]')).toBeNull()
    expect(element('studio-head-save')).not.toBeNull()
    expect(element('studio-template-save')).toBeNull()
    // 原保存 testid 作为兼容别名保留，老选择器仍能认出这颗按钮。
    expect(element('studio-head-save')?.getAttribute('data-save-testid')).toBe('studio-template-save-local')
    expect(element('studio-head-save')?.getAttribute('data-tip')).toContain('已精调 1 个页面')
    expect(element('studio-head-save-dot')).not.toBeNull()
    await openPagePicker()
    expect(element('studio-page-refined')).not.toBeNull()
    expect((element('studio-head-save') as HTMLButtonElement).disabled).toBe(false)
    // 内置模板没有云端 id：只提供本机保存。
    expect(element('studio-template-upload-cloud')).toBeNull()

    await click('studio-head-save')
    const stored = loadPrototypeTemplates().userTemplates
    expect(stored).toHaveLength(1)
    expect(stored[0]?.pages.some(page => page.customHtml !== undefined)).toBe(true)
    expect(element('studio-notice')?.textContent).toContain('已保存到本机模板')
  })

  it('模板信息弹层校验名称并写回分类、简介与规范，应用后保存即可用', async () => {
    const { html } = multiPageFixture()
    state.committedHtml = html
    state.staged = null
    await renderMultiTemplate(makeBridge())

    expect(element('studio-template-meta-popover')).toBeNull()
    expect((element('studio-head-save') as HTMLButtonElement).disabled).toBe(true)
    await click('studio-template-meta-trigger')
    expect(element('studio-template-meta-popover')).not.toBeNull()

    // 名称必填：留空应用只报错，不关闭弹层也不写脏。
    await typeMetaField('studio-template-meta-name', '   ')
    await click('studio-template-meta-apply')
    expect(element('studio-template-meta-error')?.textContent).toContain('请填写模板名称')
    expect(element('studio-template-meta-popover')).not.toBeNull()
    expect((element('studio-head-save') as HTMLButtonElement).disabled).toBe(true)

    await typeMetaField('studio-template-meta-name', '我的零售模板')
    await chooseMetaCategory('custom')
    await typeMetaField('studio-template-meta-custom-category', '本地零售')
    await typeMetaField('studio-template-meta-summary', '本机零售改版')
    await typeMetaField('studio-template-meta-guide', '保留卡片层级与主色。')
    await click('studio-template-meta-apply')

    expect(element('studio-template-meta-popover')).toBeNull()
    expect(loadTemplateStudioContext('scope-template')).toMatchObject({
      templateName: '我的零售模板',
      category: 'custom',
      customCategoryLabel: '本地零售',
      summary: '本机零售改版',
      designGuide: '保留卡片层级与主色。',
    })
    expect(element('studio-title')?.textContent).toBe('我的零售模板')
    expect(element('studio-head-save')?.getAttribute('data-tip')).toContain('保存')
    expect((element('studio-head-save') as HTMLButtonElement).disabled).toBe(false)

    await click('studio-head-save')
    const saved = loadPrototypeTemplates().userTemplates
    expect(saved).toHaveLength(1)
    expect(saved[0]).toMatchObject({
      name: '我的零售模板',
      category: 'custom',
      customCategoryLabel: '本地零售',
      summary: '本机零售改版',
      designGuide: '保留卡片层级与主色。',
    })
  })

  it('官方模板显示「另存」，另存一次后转为本地并继续更新同一份', async () => {
    const { html } = multiPageFixture()
    state.committedHtml = html
    state.staged = null
    await renderMultiTemplate(makeBridge())

    expect(element('studio-head-save')?.getAttribute('data-save-kind')).toBe('save-as-mine')
    // 无改动时保存图标是灰态禁用，提示就是一句「保存」。
    expect(element('studio-head-save')?.getAttribute('data-tip')).toBe('保存')
    expect(element('studio-head-save-dot')).toBeNull()
    expect((element('studio-head-save') as HTMLButtonElement).disabled).toBe(true)

    // 元信息改动让保存变可用，但语义仍按官方模板是「另存」。
    await click('studio-template-meta-trigger')
    await typeMetaField('studio-template-meta-summary', '官方模板另存后的简介')
    await click('studio-template-meta-apply')
    expect(element('studio-head-save')?.getAttribute('data-save-kind')).toBe('save-as-mine')
    expect((element('studio-head-save') as HTMLButtonElement).disabled).toBe(false)
    await click('studio-head-save')

    const created = loadPrototypeTemplates().userTemplates
    expect(created).toHaveLength(1)
    expect(loadTemplateStudioContext('scope-template')).toMatchObject({
      builtin: false,
      templateId: created[0]?.id,
    })
    expect(element('studio-head-save')?.getAttribute('data-save-kind')).toBe('save')

    // 再改一次信息并保存：更新同一份本地副本，不再新建。
    await click('studio-template-meta-trigger')
    await typeMetaField('studio-template-meta-summary', '更新后的简介')
    await click('studio-template-meta-apply')
    await click('studio-head-save')

    const after = loadPrototypeTemplates().userTemplates
    expect(after).toHaveLength(1)
    expect(after[0]?.id).toBe(created[0]?.id)
    expect(after[0]?.summary).toBe('更新后的简介')
  })

  it('管理员编辑云端官方模板只保存本地覆盖，提示回资源库发布', async () => {
    const base = BUILTIN_PROTOTYPE_TEMPLATES[0]
    if (base === undefined) throw new Error('缺少内置零售模板')
    const cloudTemplate: PrototypeTemplate = {
      ...base,
      cloudId: 'res_tpl',
      cloudRevision: 2,
      cloudStatus: 'published',
    }
    const { html } = multiPageFixture(cloudTemplate)
    state.committedHtml = html
    state.staged = {
      ...VISUAL,
      requirementId: '__template__',
      html: html.replace('class="preview-mobile-body"', 'class="preview-mobile-body refined"'),
    }
    await renderMultiTemplate(makeBridge())

    // Studio 只负责本地保存：上传与强制覆盖入口都已移除。
    expect(element('studio-template-upload-cloud')).toBeNull()
    expect(element('studio-template-force-cloud')).toBeNull()
    expect(element('studio-head-save')?.getAttribute('data-save-kind')).toBe('save-override')

    await click('studio-head-save')
    const override = readCloudOverrides().find(item => item.id === 'res_tpl')
    expect(override).toBeDefined()
    expect(override?.kind).toBe('prototype-template')
    expect(Array.isArray(override?.manifest.pages)).toBe(true)
    // 不脱离 cloudId、不建孤立副本，也不直接写云端。
    expect(loadTemplateStudioContext('scope-template')?.cloudId).toBe('res_tpl')
    expect(loadPrototypeTemplates().userTemplates).toHaveLength(0)
    expect(calls.filter(call => call.namespace === 'lcoderCloud' && call.method === 'updateResource')).toHaveLength(0)
    expect(element('studio-notice')?.textContent).toContain('回到资源库上传覆盖')
  })

  it('普通用户编辑云端官方模板时另存，随后保存更新同一份', async () => {
    const base = BUILTIN_PROTOTYPE_TEMPLATES[0]
    if (base === undefined) throw new Error('缺少内置零售模板')
    const cloudTemplate: PrototypeTemplate = {
      ...base,
      cloudId: 'res_tpl',
      cloudRevision: 2,
      cloudStatus: 'published',
    }
    const { html } = multiPageFixture(cloudTemplate)
    state.committedHtml = html
    state.staged = {
      ...VISUAL,
      requirementId: '__template__',
      html: html.replace('class="preview-mobile-body"', 'class="preview-mobile-body refined"'),
    }
    await renderMultiTemplate(makeBridge(), false)

    expect(element('studio-head-save')?.getAttribute('data-save-kind')).toBe('save-as-mine')
    await click('studio-head-save')

    const created = loadPrototypeTemplates().userTemplates
    expect(created).toHaveLength(1)
    expect(readCloudOverrides()).toHaveLength(0)
    const context = loadTemplateStudioContext('scope-template')
    expect(context?.templateId).toBe(created[0]?.id)
    expect(context?.cloudId).toBeUndefined()
    expect(element('studio-head-save')?.getAttribute('data-save-kind')).toBe('save')

    await click('studio-template-meta-trigger')
    await typeMetaField('studio-template-meta-summary', '普通用户改过的简介')
    await click('studio-template-meta-apply')
    await click('studio-head-save')
    const after = loadPrototypeTemplates().userTemplates
    expect(after).toHaveLength(1)
    expect(after[0]?.id).toBe(created[0]?.id)
    expect(after[0]?.summary).toBe('普通用户改过的简介')
  })

  it('新增页面后胶囊 +1、自动切到新页并启用保存', async () => {
    const { html } = multiPageFixture()
    state.committedHtml = html
    state.staged = null
    await renderMultiTemplate(makeBridge())

    await openPagePicker()
    const before = elements('studio-page-pill').length
    await click('studio-page-add-toggle')
    expect(element('studio-page-add-panel')).not.toBeNull()
    // 初始页型是胶囊组，不是原生下拉；空白自由页也在候选里。
    expect(element('studio-page-add-patterns')?.querySelector('select')).toBeNull()
    expect(elements('studio-pattern-pill').length).toBeGreaterThan(1)
    expect(elements('studio-pattern-pill').some(node => node.getAttribute('data-pattern-id') === 'custom')).toBe(true)

    await typePageName('优惠券中心')
    await click('studio-page-add-confirm')

    expect(elements('studio-page-pill')).toHaveLength(before + 1)
    const added = loadTemplateStudioContext('scope-template')?.pages.at(-1)
    expect(added?.pageName).toBe('优惠券中心')
    // 自动切到新页：画布激活页与顶栏当前页一致。
    expect(loadCalls.at(-1)?.html).toContain(`data-active-page="${added?.pageId}"`)
    expect(element('studio-current-page')?.textContent).toBe('优惠券中心')
    expect(element('studio-notice')?.textContent).toContain('优惠券中心')
    expect(element('studio-head-save')?.getAttribute('data-tip')).toContain('已精调')
    expect((element('studio-head-save') as HTMLButtonElement).disabled).toBe(false)
    // 新页集合已种进模板基线，下一轮 AI 的基准包含新页。
    const seeded = calls.filter(call => call.namespace === 'prototype' && call.method === 'seedTemplateStage').at(-1)
    const seededHtml = isRecord(seeded?.args.input) && typeof seeded.args.input.html === 'string'
      ? seeded.args.input.html
      : ''
    expect(seededHtml).toContain(`data-tpl-page-id="${added?.pageId}"`)
    // 红线：播种进 __template__ 的 HTML 是纯模板源码，不得带画布 stage/world/manifest。
    expect(seededHtml).toContain('section class="lcoder-tpl-page"')
    expect(seededHtml).not.toContain('lcoder-inf-stage')
    expect(seededHtml).not.toContain('lcoder-inf-world')
    expect(seededHtml).not.toContain('lcoder-inf-manifest')
    expect(element('studio-page-add-panel')).toBeNull()
  })

  it('删除页面后移除胶囊并切到同端相邻页，仅剩一页时没有删除入口', async () => {
    const { context, html } = multiPageFixture()
    state.committedHtml = html
    state.staged = null
    await renderMultiTemplate(makeBridge())

    await openPagePicker()
    const before = elements('studio-page-pill').length
    const removed = context.pages[2]
    // 删除角标只挂在当前激活胶囊上。
    expect(elements('studio-page-delete')).toHaveLength(1)
    await click('studio-page-delete')

    expect(elements('studio-page-pill')).toHaveLength(before - 1)
    expect(loadTemplateStudioContext('scope-template')?.pages.some(page => page.pageId === removed?.pageId)).toBe(false)
    // 同端相邻页成为激活页。
    const adjacent = context.pages[0]
    expect(element('studio-current-page')?.textContent).toBe(adjacent?.pageName)
    expect(loadCalls.at(-1)?.html).toContain(`data-active-page="${adjacent?.pageId}"`)
    expect(element('studio-notice')?.textContent).toContain('删除')

    // 一直删到只剩一页：删除入口消失，页面条与新增按钮仍在。
    for (let index = 0; index < context.pages.length - 2; index += 1) {
      await click('studio-page-delete')
    }
    expect(elements('studio-page-pill')).toHaveLength(1)
    expect(element('studio-page-delete')).toBeNull()
    expect(element('studio-page-bar')).not.toBeNull()
    expect(element('studio-page-add-toggle')).not.toBeNull()
  })

  it('只增删页面也能保存本机，写回的模板含新页且不含被删页', async () => {
    const { context, html } = multiPageFixture()
    state.committedHtml = html
    state.staged = null
    await renderMultiTemplate(makeBridge())

    const removed = context.pages[2]
    await openPage(removed?.pageId ?? '')
    await click('studio-page-delete')

    await click('studio-page-add-toggle')
    await typePageName('优惠券中心')
    await click('studio-page-add-confirm')

    expect((element('studio-head-save') as HTMLButtonElement).disabled).toBe(false)
    await click('studio-head-save')

    const stored = loadPrototypeTemplates().userTemplates
    expect(stored).toHaveLength(1)
    const pages = stored[0]?.pages ?? []
    expect(pages).toHaveLength(context.pages.length)
    expect(pages.map(page => page.name)).toContain('优惠券中心')
    expect(pages.map(page => page.name)).not.toContain(removed?.pageName)
    const added = pages.find(page => page.name === '优惠券中心')
    expect(added?.customHtml !== undefined && added.customHtml !== '').toBe(true)
    expect(element('studio-notice')?.textContent).toContain('已保存到本机模板')
  })

  it('画布布局默认单页，可切画布总览并保留激活页', async () => {
    const { context, html } = multiPageFixture()
    state.committedHtml = html
    state.staged = null
    await renderMultiTemplate(makeBridge())

    expect(element('studio-layout-single')?.getAttribute('aria-pressed')).toBe('true')
    expect(loadCalls.at(-1)?.html).toContain('data-canvas-layout="single"')

    await click('studio-layout-canvas')
    expect(element('studio-layout-canvas')?.getAttribute('aria-pressed')).toBe('true')
    const canvasHtml = loadCalls.at(-1)?.html ?? ''
    expect(canvasHtml).toContain('data-canvas-layout="canvas"')
    // 切布局不跳页：仍停在打开时的第 3 页。
    expect(canvasHtml).toContain(`data-active-page="${context.activePageId}"`)

    await click('studio-layout-single')
    expect(loadCalls.at(-1)?.html).toContain('data-canvas-layout="single"')
  })

  it('对比模式强制单页并禁用画布切换', async () => {
    const { html } = multiPageFixture()
    state.committedHtml = html
    state.staged = { ...VISUAL, html }
    await renderMultiTemplate(makeBridge())

    await click('studio-layout-canvas')
    expect(loadCalls.at(-1)?.html).toContain('data-canvas-layout="canvas"')

    await click('studio-compare-toggle')
    expect(element('studio-layout-single')?.getAttribute('aria-pressed')).toBe('true')
    expect(element('studio-layout-canvas')?.getAttribute('aria-disabled')).toBe('true')
    expect((element('studio-layout-canvas') as HTMLButtonElement).disabled).toBe(true)
    expect(loadCalls.at(-1)?.html).toContain('data-canvas-layout="single"')
  })

  it('画布双击回单页消息切回单页并定位该页', async () => {
    const { context, html } = multiPageFixture()
    state.committedHtml = html
    state.staged = null
    await renderMultiTemplate(makeBridge())

    await click('studio-layout-canvas')
    const target = context.pages[0]
    if (target === undefined) throw new Error('缺少页面')
    await act(async () => {
      window.dispatchEvent(new MessageEvent('message', {
        data: { type: 'lcoder-canvas-open-single', pageId: target.pageId },
      }))
    })
    await flush()

    expect(element('studio-layout-single')?.getAttribute('aria-pressed')).toBe('true')
    expect(loadCalls.at(-1)?.html).toContain('data-canvas-layout="single"')
    expect(loadCalls.at(-1)?.html).toContain(`data-active-page="${target.pageId}"`)
  })

  it('画布选择模式与 Alt 点击直接放行，双击回单页走宿主消息', () => {
    const { html } = multiPageFixture()
    // 画布运行时总随文档内联：选择模式守卫与双击消息都必须存在。
    expect(html).toContain('root.dataset.lcoderSelectMode')
    expect(html).toContain('if (selectMode(event)) return')
    expect(html).toContain('event.altKey === true')
    expect(html).toContain("type: 'lcoder-canvas-open-single'")
    expect(html).toContain('data-lcoder-select-mode')
  })
})

describe('画布内点击跳页', () => {
  let host: HTMLDivElement | null = null

  /** 按画布口径把多页 HTML 挂进文档，再执行同一份切页脚本。 */
  function mountCanvas(): { readonly context: TemplateStudioContext; readonly canvas: HTMLDivElement; readonly html: string } {
    const template = BUILTIN_PROTOTYPE_TEMPLATES[0]
    if (template === undefined) throw new Error('缺少内置零售模板')
    const input = {
      template,
      activePageIndex: 0,
      library: resolvePrototypeLibrary(template.libraryId),
      theme: 'light' as const,
      t,
      scopeSessionId: '',
    }
    const context = buildTemplateStudioContext(input)
    const html = buildTemplateStudioHtml(input)
    const parsed = new DOMParser().parseFromString(html, 'text/html')
    const scriptText = parsed.querySelector('script:not([type])')?.textContent ?? ''
    // 内联脚本带着点击跳页的委托；脚本没进 HTML 就说明画布拿不到这份行为。
    expect(scriptText).toContain('data-go-page')
    const canvas = document.createElement('div')
    canvas.innerHTML = parsed.body.innerHTML
    document.body.append(canvas)
    // innerHTML 插入的 <script> 不执行；按运行时口径另接一个脚本节点跑同一份源码。
    const runner = document.createElement('script')
    runner.textContent = scriptText
    canvas.append(runner)
    host = canvas
    return { context, canvas, html }
  }

  function pageSection(canvas: HTMLDivElement, pageId: string): HTMLElement {
    const section = canvas.querySelector<HTMLElement>(`.lcoder-tpl-page[data-tpl-page-id="${pageId}"]`)
    if (section === null) throw new Error(`缺少页面 ${pageId}`)
    return section
  }

  function activePage(): string | null {
    return document.body.getAttribute('data-active-page')
  }

  afterEach(() => {
    host?.remove()
    host = null
    document.body.removeAttribute('data-active-page')
    document.documentElement.removeAttribute('data-lcoder-select-mode')
  })

  it('data-go-page 按页面名切到目标页，并把当前页滚动位置拉回顶部', () => {
    const { context, canvas } = mountCanvas()
    const target = context.pages[2]
    if (target === undefined) throw new Error('缺少目标页')
    const section = pageSection(canvas, context.pages[0]?.pageId ?? '')
    const button = document.createElement('button')
    button.setAttribute('data-go-page', target.pageName)
    section.append(button)
    const scroller = pageSection(canvas, target.pageId).querySelector<HTMLElement>('.lcoder-phone-body')
    if (scroller !== null) scroller.scrollTop = 120

    button.click()

    expect(activePage()).toBe(target.pageId)
    expect(scroller?.scrollTop).toBe(0)
  })

  it('点移动端底部导航按同端第 N 页切换 body[data-active-page]', () => {
    const { context, canvas } = mountCanvas()
    const mobilePages = context.pages.filter(page => page.portal === 'mobile')
    const first = mobilePages[0]
    if (first === undefined) throw new Error('缺少移动端页面')
    const tabs = [...pageSection(canvas, first.pageId).querySelectorAll<HTMLElement>('.preview-tabbar button')]
    expect(tabs).toHaveLength(4)

    tabs[2]?.click()

    expect(activePage()).toBe(mobilePages[2]?.pageId)
  })

  it('点底部导航第 2/3 项后目标页对应导航带 .is-active 且旧项移除', () => {
    const { context, canvas } = mountCanvas()
    const mobilePages = context.pages.filter(page => page.portal === 'mobile')
    const first = mobilePages[0]
    if (first === undefined) throw new Error('缺少移动端页面')

    const firstTabs = [...pageSection(canvas, first.pageId).querySelectorAll<HTMLElement>('.preview-tabbar button')]
    firstTabs[1]?.click()
    expect(activePage()).toBe(mobilePages[1]?.pageId)
    const secondTabs = [...pageSection(canvas, mobilePages[1]?.pageId ?? '').querySelectorAll<HTMLElement>('.preview-tabbar button')]
    const secondActive = secondTabs.filter(tab => tab.classList.contains('is-active'))
    expect(secondActive).toHaveLength(1)
    expect(secondActive[0]).toBe(secondTabs[1])
    expect(secondTabs[0]?.classList.contains('is-active')).toBe(false)
    expect(secondActive[0]?.getAttribute('aria-current')).toBe('page')

    const secondFirstTabs = [...pageSection(canvas, mobilePages[1]?.pageId ?? '').querySelectorAll<HTMLElement>('.preview-tabbar button')]
    secondFirstTabs[2]?.click()
    expect(activePage()).toBe(mobilePages[2]?.pageId)
    const thirdTabs = [...pageSection(canvas, mobilePages[2]?.pageId ?? '').querySelectorAll<HTMLElement>('.preview-tabbar button')]
    const thirdActive = thirdTabs.filter(tab => tab.classList.contains('is-active'))
    expect(thirdActive).toHaveLength(1)
    expect(thirdActive[0]).toBe(thirdTabs[2])
    expect(thirdTabs[0]?.classList.contains('is-active')).toBe(false)
  })

  it('多页画布含浮层入口；普通点击弹出底部抽屉，Alt+点击不弹', () => {
    const { context, canvas, html } = mountCanvas()
    expect(html).toContain('window.__lcoderOpenSheet')
    expect(html).toContain('window.__lcoderOpenModal')
    expect(html).toContain('data-open-sheet')
    expect(html).toContain('data-open-modal')

    const first = context.pages[0]
    if (first === undefined) throw new Error('缺少首页')
    document.body.setAttribute('data-active-page', first.pageId)
    const section = pageSection(canvas, first.pageId)
    const button = document.createElement('button')
    button.type = 'button'
    button.setAttribute('data-open-sheet', '')
    section.querySelector('.lcoder-phone-body')?.append(button)

    button.dispatchEvent(new MouseEvent('click', { bubbles: true, altKey: true }))
    expect(document.querySelector('.lcoder-overlay-backdrop')).toBeNull()

    button.click()
    const backdrop = document.querySelector<HTMLElement>('.lcoder-overlay-backdrop[data-kind="sheet"]')
    expect(backdrop).not.toBeNull()
    // 抽屉挂进手机框，不越出设备边界。
    expect(backdrop?.closest('.lcoder-phone')).not.toBeNull()
    expect(backdrop?.querySelector('.lcoder-overlay-panel')).not.toBeNull()
  })

  it('带业务标识的抽屉入口交给页面脚本；无值入口仍弹通用演示浮层', () => {
    const { context, canvas } = mountCanvas()
    const first = context.pages[0]
    if (first === undefined) throw new Error('缺少首页')
    document.body.setAttribute('data-active-page', first.pageId)
    const section = pageSection(canvas, first.pageId)
    const body = section.querySelector('.lcoder-phone-body')
    if (body === null) throw new Error('缺少手机正文')

    const spec = document.createElement('button')
    spec.type = 'button'
    spec.setAttribute('data-open-sheet', 'spec')
    body.append(spec)
    const specClick = new MouseEvent('click', { bubbles: true, cancelable: true })
    spec.dispatchEvent(specClick)
    expect(specClick.defaultPrevented).toBe(false)
    expect(canvas.querySelector('.lcoder-overlay-backdrop')).toBeNull()

    const demo = document.createElement('button')
    demo.type = 'button'
    demo.setAttribute('data-open-sheet', '')
    body.append(demo)
    const demoClick = new MouseEvent('click', { bubbles: true, cancelable: true })
    demo.dispatchEvent(demoClick)
    expect(demoClick.defaultPrevented).toBe(true)
    expect(canvas.querySelector('.lcoder-overlay-backdrop[data-kind="sheet"]')).not.toBeNull()
  })

  it('Alt+点击与选择模式下的点击都不跳页，留给元素选择', () => {
    const { context, canvas } = mountCanvas()
    const before = activePage()
    const button = document.createElement('button')
    button.setAttribute('data-go-page', context.pages[1]?.pageId ?? '')
    pageSection(canvas, context.pages[0]?.pageId ?? '').append(button)

    button.dispatchEvent(new MouseEvent('click', { bubbles: true, altKey: true }))
    expect(activePage()).toBe(before)

    document.documentElement.setAttribute('data-lcoder-select-mode', 'true')
    button.click()
    expect(activePage()).toBe(before)
  })
})

describe('协作对话会话隔离', () => {
  it('发送后立即回显用户回合；聊天会话号独立于 URL 的作用域会话号', async () => {
    localStorage.setItem('lcoder.m2.project', JSON.stringify({ workspaceId: 'ws-1', scopeSessionId: 'scope-stored' }))
    const bridge = makeBridge()
    await renderApp(bridge, 'scope-url')

    // 作用域会话号只服务 prototype/*：URL 显式值优先于本机项目档。
    const staged = calls.find(call => call.namespace === 'prototype' && call.method === 'getStaged')
    expect(isRecord(staged?.args.input) && staged?.args.input.sessionId).toBe('scope-url')

    act(() => {
      for (const listener of [...selectionListeners]) {
        listener({ domPath: 'body > div.mini:nth-child(1)', html: '<div />', css: 'color: #333', label: '本月已提交报销总额' })
      }
    })
    await typeInstruction('#1 改成主色按钮')
    await click('studio-send-instruction')

    const created = calls.find(call => call.namespace === 'session' && call.method === 'create')
    expect(created).toBeDefined()
    expect(isRecord(created?.args.request) && created?.args.request.agentPreset).toBe('maniu-prototype')
    expect(localStorage.getItem('lcoder.studio.session.REQ-01')).toBe('chat-1')

    const promptCall = calls.find(call => call.namespace === 'session' && call.method === 'prompt')
    const request = isRecord(promptCall?.args.request) ? promptCall?.args.request : undefined
    expect(request?.sessionId).toBe('chat-1')
    expect(request?.sessionId).not.toBe('scope-url')
    const content = Array.isArray(request?.content) ? request.content : []
    const text = isRecord(content[0]) && typeof content[0].text === 'string' ? content[0].text : ''
    expect(text).toContain('用户对该元素的修改指令：')
    expect(text).toContain('#1 改成主色按钮')

    // 对话流立刻回显本轮锚点与要求，并进入运行进度。
    const turn = element('studio-user-turn')
    expect(turn).not.toBeNull()
    expect(turn?.textContent).toContain('本月已提交报销总额')
    expect(turn?.textContent).toContain('改成主色按钮')
    expect(element('studio-turn-running')?.textContent).toContain('正在根据你的意见调整原型')
  })
})

/** 选中一个锚点并填一句意见，点发送触发协作会话创建。 */
async function sendAnchorNote(text: string): Promise<void> {
  act(() => {
    for (const listener of [...selectionListeners]) {
      listener({ domPath: 'body > button', html: '<button />', css: 'color: #333', label: '提交按钮' })
    }
  })
  await typeInstruction(`#1 ${text}`)
  await click('studio-send-instruction')
}

/** 取最后一次 session/prompt 用的会话号。 */
function lastSessionPromptId(): string {
  const call = calls.filter(entry => entry.namespace === 'session' && entry.method === 'prompt').at(-1)
  return isRecord(call?.args.request) && typeof call.args.request.sessionId === 'string'
    ? call.args.request.sessionId
    : ''
}

describe('模板精调独立会话', () => {
  /** 按模板写一套 `__template__` 上下文；scope 固定在 URL 带来的 scope-template。 */
  function seedTemplate(template: PrototypeTemplate): TemplateStudioContext {
    const context = buildTemplateStudioContext({
      template,
      activePageIndex: 0,
      library: resolvePrototypeLibrary(template.libraryId),
      theme: 'light',
      t,
      scopeSessionId: 'scope-template',
    })
    saveTemplateStudioContext(context)
    return context
  }

  /** 用宿主运行态事件收束本轮，让发送入口与新会话按钮恢复可用。 */
  async function settleTurn(sessionId: string): Promise<void> {
    emitLiveTurnStart()
    emitEvent('api-session/status', sessionId, true)
    await flush()
    emitEvent('api-session/status', sessionId, false)
    await flush()
  }

  it('打开不继承旧 chatSessionId，首轮新建并按模板命名，同窗第二轮复用', async () => {
    const base = BUILTIN_PROTOTYPE_TEMPLATES[0]
    if (base === undefined) throw new Error('缺少内置零售模板')
    const context = seedTemplate(base)
    // 普通聊天、旧模板作用域与当前模板槽位都留着旧会话，模板精调都不该读到。
    localStorage.setItem('lcoder.studio.session.REQ-01', 'chat-old')
    localStorage.setItem('lcoder.studio.session.__template__.scope-template', 'template-old')
    localStorage.setItem(chatSessionStorageKey('__template__', 'scope-template', context.templateId), 'template-slot-old')

    const bridge = makeStreamBridge()
    await renderTemplateStudioApp(bridge)
    // 打开时没有会话：既不建会话，也不跟随旧会话流。
    expect((element('studio-new-chat') as HTMLButtonElement).disabled).toBe(true)
    expect(calls.some(call => call.namespace === 'session' && call.method === 'create')).toBe(false)
    expect(bridge.openStream).not.toHaveBeenCalled()

    await sendAnchorNote('把主按钮改成主色')

    expect(calls.filter(call => call.namespace === 'session' && call.method === 'create')).toHaveLength(1)
    const renamed = calls.find(call => call.namespace === 'session' && call.method === 'rename')
    expect(isRecord(renamed?.args.request) && renamed?.args.request.title)
      .toBe(t('studio.templateSessionTitle', { name: context.templateName }))
    expect(lastSessionPromptId()).toBe('chat-1')
    expect(localStorage.getItem(chatSessionStorageKey('__template__', 'scope-template', context.templateId)))
      .toBe('chat-1')

    // 同一次打开期间的第二轮继续复用内存里的 chat-1，不再新建。
    await settleTurn('chat-1')
    await sendAnchorNote('再把卡片间距调大')
    expect(calls.filter(call => call.namespace === 'session' && call.method === 'create')).toHaveLength(1)
    expect(lastSessionPromptId()).toBe('chat-1')
  })

  it('首轮模板发送后把第一句意图补进会话标题，顶栏出现低调短会话号', async () => {
    const base = BUILTIN_PROTOTYPE_TEMPLATES[0]
    if (base === undefined) throw new Error('缺少内置零售模板')
    const context = seedTemplate(base)
    await renderTemplateStudioApp(makeStreamBridge())
    expect(element('studio-session-id')).toBeNull()

    await sendAnchorNote('把主按钮改成主色')

    const chip = element('studio-session-id')
    expect(chip?.textContent).toBe('#chat-1')
    expect(chip?.getAttribute('title')).toBe('chat-1')
    expect(chip?.getAttribute('data-tip')).toContain('chat-1')
    expect(element('studio-open-in-chat')?.getAttribute('data-tip')).toContain('#chat-1')

    const renames = calls.filter(entry => entry.namespace === 'session' && entry.method === 'rename')
    const appended = renames.at(-1)
    const title = isRecord(appended?.args.request) ? appended.args.request.title : undefined
    expect(title).toBe(`${t('studio.templateSessionTitle', { name: context.templateName })} · 把主按钮改成主色`)
  })

  it('同一会话首轮注入完整上下文、第二轮精简，新建对话后重新按首轮发送', async () => {
    const base = BUILTIN_PROTOTYPE_TEMPLATES[0]
    if (base === undefined) throw new Error('缺少内置零售模板')
    seedTemplate(base)
    await renderTemplateStudioApp(makeStreamBridge())
    const lastPromptText = (): string => {
      const call = calls.filter(entry => entry.namespace === 'session' && entry.method === 'prompt').at(-1)
      const request = isRecord(call?.args) && isRecord(call.args.request) ? call.args.request : undefined
      const content: readonly unknown[] = Array.isArray(request?.content) ? request.content : []
      const text = content.find(part => isRecord(part) && part.type === 'text')
      return isRecord(text) && typeof text.text === 'string' ? text.text : ''
    }

    await sendAnchorNote('把主按钮改成主色')
    const first = lastPromptText()
    expect(first).toContain('【模板精调作用域】')
    expect(first).toContain('【模板多页工作区】')
    expect(first).toContain('.spec/prototypes/__template__/staged/')
    expect(first).not.toContain('/pages/')
    expect(first).toContain('【交付要求】')

    await settleTurn('chat-1')
    await sendAnchorNote('再把卡片间距调大')
    const second = lastPromptText()
    expect(second).toContain('【当前页】')
    expect(second).toContain('再把卡片间距调大')
    expect(second).toContain('目标页路径：')
    expect(second).not.toContain('【模板精调作用域】')
    expect(second).not.toContain('【模板多页工作区】')
    expect(second).not.toContain('其余页面（本轮保持原样）')
    expect(second).not.toContain('【交付要求】')
    expect(second.length).toBeLessThan(first.length)

    await settleTurn('chat-1')
    await click('studio-new-chat')
    await sendAnchorNote('重新开始')
    expect(lastSessionPromptId()).toBe('chat-2')
    const third = lastPromptText()
    expect(third).toContain('【模板精调作用域】')
    expect(third).toContain('【交付要求】')
  })

  it('点 studio-new-chat 断开旧跟随流并清空线程记录，下一条消息新建会话', async () => {
    const base = BUILTIN_PROTOTYPE_TEMPLATES[0]
    if (base === undefined) throw new Error('缺少内置零售模板')
    seedTemplate(base)
    const bridge = makeStreamBridge()
    await renderTemplateStudioApp(bridge)
    const newChat = (): HTMLButtonElement => element('studio-new-chat') as HTMLButtonElement
    expect(newChat().disabled).toBe(true)

    await sendAnchorNote('把主按钮改成主色')
    // 运行中不能换会话：按钮保持禁用。
    expect(newChat().disabled).toBe(true)
    await settleTurn('chat-1')
    expect(elements('studio-round')).toHaveLength(1)
    expect(newChat().disabled).toBe(false)

    const loadsBefore = loadCalls.length
    await click('studio-new-chat')
    expect(newChat().disabled).toBe(true)
    expect(bridge.cancelStream).toHaveBeenCalledWith('stream-1')
    // 线程展示记录清空，但画布与暂存保持原样。
    expect(elements('studio-round')).toHaveLength(0)
    expect(element('studio-user-turn')).toBeNull()
    expect(state.staged).toBe(VISUAL)
    expect(loadCalls.length).toBe(loadsBefore)

    await sendAnchorNote('重新开始')
    expect(calls.filter(call => call.namespace === 'session' && call.method === 'create')).toHaveLength(2)
    expect(lastSessionPromptId()).toBe('chat-2')
  })

  it('无协作会话时 studio-open-in-chat 禁用，建会后点击请求主窗打开该会话', async () => {
    const base = BUILTIN_PROTOTYPE_TEMPLATES[0]
    if (base === undefined) throw new Error('缺少内置零售模板')
    seedTemplate(base)
    await renderTemplateStudioApp(makeStreamBridge())
    const open = (): HTMLButtonElement => element('studio-open-in-chat') as HTMLButtonElement
    expect(open()).not.toBeNull()
    expect(open().disabled).toBe(true)
    expect(open().getAttribute('aria-label')).toBe(t('studio.openInChat'))

    await sendAnchorNote('把主按钮改成主色')
    expect(open().disabled).toBe(false)
    await click('studio-open-in-chat')
    expect(focusSessionCalls).toEqual(['chat-1'])
  })
})

describe('原型岗位专属模型', () => {
  it('绑定后新建协作会话先切模型再发提示词', async () => {
    localStorage.setItem(ROLE_MODELS_STORAGE_KEY, JSON.stringify({
      'maniu-prototype': { provider: 'provider-a', model: 'model-a' },
    }))
    await renderApp(makeBridge(), 'scope-url')
    await sendAnchorNote('改成主色')

    const methods = calls.filter(call => call.namespace === 'session').map(call => call.method)
    expect(methods.indexOf('selectModel')).toBeGreaterThan(methods.indexOf('create'))
    expect(methods.indexOf('prompt')).toBeGreaterThan(methods.indexOf('selectModel'))
    const selected = calls.find(call => call.namespace === 'session' && call.method === 'selectModel')
    expect(selected?.args.request).toEqual({ sessionId: 'chat-1', provider: 'provider-a', model: 'model-a' })
  })

  it('未绑定时沿用默认模型，不发 selectModel', async () => {
    await renderApp(makeBridge(), 'scope-url')
    await sendAnchorNote('改成主色')
    expect(calls.some(call => call.namespace === 'session' && call.method === 'selectModel')).toBe(false)
    expect(calls.some(call => call.namespace === 'session' && call.method === 'prompt')).toBe(true)
  })

  it('切模型失败时静默回退，仍照常发提示词', async () => {
    selectModelFails = true
    localStorage.setItem(ROLE_MODELS_STORAGE_KEY, JSON.stringify({
      'maniu-prototype': { provider: 'provider-a', model: 'model-a' },
    }))
    await renderApp(makeBridge(), 'scope-url')
    await sendAnchorNote('改成主色')

    expect(calls.some(call => call.namespace === 'session' && call.method === 'selectModel')).toBe(true)
    expect(calls.some(call => call.namespace === 'session' && call.method === 'prompt')).toBe(true)
    expect(element('studio-user-turn')).not.toBeNull()
  })

  it('复用旧会话且目录默认已下线时，发送前先对齐模型再发提示词', async () => {
    localStorage.setItem('lcoder.studio.session.REQ-01', 'chat-old')
    modelCatalogValue = {
      default: { provider: 'lcoder-cloud', model: 'deepseek-flash' },
      routableProviders: ['lcoder-cloud'],
      groups: [{ id: 'lcoder-cloud', name: '慢牛云', models: [{ id: 'hy4-flash-free', name: 'HY4-Flash-Free' }] }],
      failures: [],
    }
    await renderApp(makeBridge(), 'scope-url')
    await sendAnchorNote('改成主色')

    expect(calls.some(call => call.namespace === 'session' && call.method === 'create')).toBe(false)
    const methods = calls.filter(call => call.namespace === 'session').map(call => call.method)
    expect(methods.indexOf('selectModel')).toBeGreaterThan(-1)
    expect(methods.indexOf('prompt')).toBeGreaterThan(methods.indexOf('selectModel'))
    const selected = calls.find(call => call.namespace === 'session' && call.method === 'selectModel')
    expect(selected?.args.request).toEqual({ sessionId: 'chat-old', provider: 'lcoder-cloud', model: 'hy4-flash-free' })
    const promptCall = calls.find(call => call.namespace === 'session' && call.method === 'prompt')
    expect(isRecord(promptCall?.args.request) && promptCall?.args.request.sessionId).toBe('chat-old')
  })

  it('复用旧会话时，人才库新绑的岗位模型下一轮发送前先生效', async () => {
    localStorage.setItem('lcoder.studio.session.REQ-01', 'chat-old')
    localStorage.setItem(ROLE_MODELS_STORAGE_KEY, JSON.stringify({
      'maniu-prototype': { provider: 'provider-a', model: 'model-a' },
    }))
    modelCatalogValue = {
      default: { provider: 'lcoder-cloud', model: 'hy4-flash-free' },
      routableProviders: ['lcoder-cloud'],
      groups: [{ id: 'lcoder-cloud', name: '慢牛云', models: [{ id: 'hy4-flash-free', name: 'HY4-Flash-Free' }] }],
      failures: [],
    }
    await renderApp(makeBridge(), 'scope-url')
    await sendAnchorNote('改成主色')

    expect(calls.some(call => call.namespace === 'session' && call.method === 'create')).toBe(false)
    const methods = calls.filter(call => call.namespace === 'session').map(call => call.method)
    expect(methods.indexOf('prompt')).toBeGreaterThan(methods.indexOf('selectModel'))
    const selected = calls.find(call => call.namespace === 'session' && call.method === 'selectModel')
    expect(selected?.args.request).toEqual({ sessionId: 'chat-old', provider: 'provider-a', model: 'model-a' })
  })
})

describe('Studio 模型透明切换', () => {
  /** 一份可读的模型目录：同组两个模型，默认项由调用方指定。 */
  function catalogWith(defaultModel: string): unknown {
    return {
      default: { provider: 'lcoder-cloud', model: defaultModel },
      routableProviders: ['lcoder-cloud'],
      groups: [{
        id: 'lcoder-cloud',
        name: '慢牛云',
        models: [
          { id: 'hy4-flash-free', name: 'HY4-Flash-Free' },
          { id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash' },
        ],
      }],
      failures: [],
    }
  }

  it('旧会话默认模型改为合法模型后，发送必须显式切到新默认，芯片只显示模型名', async () => {
    localStorage.setItem('lcoder.studio.session.REQ-01', 'chat-old')
    modelCatalogValue = catalogWith('deepseek-v4.1-flash')
    await renderApp(makeBridge(), 'scope-url')

    const chip = element('studio-model-chip')
    expect(chip?.textContent).toContain('DeepSeek V4.1 Flash')
    expect(chip?.textContent).not.toContain('慢牛云')
    expect(chip?.textContent).not.toContain('默认模型')
    expect(chip?.getAttribute('data-source')).toBe('default')

    // 供应商与来源标记收进下拉：选中项仍标「慢牛云 · 模型」与「默认模型」。
    await click('studio-model-chip')
    const current = elements('studio-model-option').find(option => option.getAttribute('aria-selected') === 'true')
    expect(current?.textContent).toContain('慢牛云 · DeepSeek V4.1 Flash')
    expect(current?.textContent).toContain('默认模型')
    await click('studio-model-chip')

    await sendAnchorNote('改成主色')
    const selected = calls.filter(call => call.namespace === 'session' && call.method === 'selectModel').at(-1)
    expect(selected?.args.request).toEqual({
      sessionId: 'chat-old', provider: 'lcoder-cloud', model: 'deepseek-v4.1-flash',
    })
    const promptCall = calls.find(call => call.namespace === 'session' && call.method === 'prompt')
    expect(isRecord(promptCall?.args.request) && promptCall?.args.request.sessionId).toBe('chat-old')
  })

  it('岗位绑定优先时菜单内标「岗位绑定」，芯片仍是纯模型名', async () => {
    localStorage.setItem(ROLE_MODELS_STORAGE_KEY, JSON.stringify({
      'maniu-prototype': { provider: 'lcoder-cloud', model: 'hy4-flash-free' },
    }))
    modelCatalogValue = catalogWith('deepseek-v4.1-flash')
    await renderApp(makeBridge(), 'scope-url')

    const chip = element('studio-model-chip')
    expect(chip?.textContent).toContain('HY4-Flash-Free')
    expect(chip?.textContent).not.toContain('慢牛云')
    expect(chip?.textContent).not.toContain('岗位绑定')
    expect(chip?.getAttribute('data-source')).toBe('role')

    await click('studio-model-chip')
    const current = elements('studio-model-option').find(option => option.getAttribute('aria-selected') === 'true')
    expect(current?.textContent).toContain('慢牛云 · HY4-Flash-Free')
    expect(current?.textContent).toContain('岗位绑定')
  })

  it('设置变更导致有效模型变化时出现可关闭提示', async () => {
    modelCatalogValue = catalogWith('hy4-flash-free')
    await renderApp(makeStreamBridge(), 'scope-url')
    expect(element('studio-model-chip')?.textContent).toContain('HY4-Flash-Free')
    expect(element('studio-model-change-notice')).toBeNull()

    modelCatalogValue = catalogWith('deepseek-v4.1-flash')
    emitEvent('settings/document-updated')
    await flush()

    expect(element('studio-model-change-notice')?.textContent).toContain('DeepSeek V4.1 Flash')
    expect(element('studio-model-chip')?.textContent).toContain('DeepSeek V4.1 Flash')
    await click('studio-model-notice-close')
    expect(element('studio-model-change-notice')).toBeNull()
  })

  it('手动选择模型后立即同步当前会话，后续目录刷新也不会被静默改回', async () => {
    localStorage.setItem('lcoder.studio.session.REQ-01', 'chat-old')
    modelCatalogValue = catalogWith('hy4-flash-free')
    await renderApp(makeStreamBridge(), 'scope-url')

    await click('studio-model-chip')
    await clickSelector('[data-testid="studio-model-option"][data-model="deepseek-v4.1-flash"]')
    expect(element('studio-model-chip')?.textContent).toContain('DeepSeek V4.1 Flash')
    expect(element('studio-model-chip')?.textContent).not.toContain('手动选择')
    await click('studio-model-chip')
    const picked = elements('studio-model-option').find(option => option.getAttribute('aria-selected') === 'true')
    expect(picked?.textContent).toContain('手动选择')
    await click('studio-model-chip')
    const synced = calls.filter(call => call.namespace === 'session' && call.method === 'selectModel').at(-1)
    expect(synced?.args.request).toEqual({
      sessionId: 'chat-old', provider: 'lcoder-cloud', model: 'deepseek-v4.1-flash',
    })

    // 目录默认仍是 hy4：设置刷新后发送前仍必须切到用户手选的模型。
    modelCatalogValue = catalogWith('hy4-flash-free')
    emitEvent('settings/document-updated')
    await flush()
    expect(element('studio-model-chip')?.textContent).toContain('DeepSeek V4.1 Flash')

    await sendAnchorNote('改成主色')
    const selected = calls.filter(call => call.namespace === 'session' && call.method === 'selectModel').at(-1)
    expect(selected?.args.request).toEqual({
      sessionId: 'chat-old', provider: 'lcoder-cloud', model: 'deepseek-v4.1-flash',
    })
  })
})
describe('Studio 思考等级与上下文控制', () => {
  /** 目录里一个声明了四档思考等级的模型；可按需带上下文窗口。 */
  function reasoningCatalog(defaultEffort = 'medium', contextWindow?: number): unknown {
    return {
      default: { provider: 'lcoder-cloud', model: 'deepseek-v4.1-flash' },
      routableProviders: ['lcoder-cloud'],
      groups: [{
        id: 'lcoder-cloud',
        name: '慢牛云',
        models: [
          { id: 'hy4-flash-free', name: 'HY4-Flash-Free' },
          {
            id: 'deepseek-v4.1-flash',
            name: 'DeepSeek V4.1 Flash',
            ...(contextWindow === undefined ? {} : { contextWindow }),
            reasoning: {
              efforts: [
                { id: 'off', name: '关闭' },
                { id: 'low', name: '低' },
                { id: 'medium', name: '中' },
                { id: 'high', name: '高' },
              ],
              defaultEffort,
            },
          },
        ],
      }],
      failures: [],
    }
  }

  it('模型声明思考等级时显示纯文字芯片，切换后立即把等级写回会话', async () => {
    localStorage.setItem('lcoder.studio.session.REQ-01', 'chat-old')
    modelCatalogValue = reasoningCatalog('medium')
    await renderApp(makeBridge(), 'scope-url')

    // 原型岗位缺省推荐「低」，优先于模型目录的默认档。
    expect(element('studio-reasoning-chip')?.textContent).toContain('思考·低')
    await click('studio-reasoning-chip')
    expect(element('studio-reasoning-menu')).not.toBeNull()
    await click('studio-reasoning-option-high')

    expect(element('studio-reasoning-chip')?.textContent).toContain('思考·高')
    expect(element('studio-reasoning-chip')?.getAttribute('data-level')).toBe('high')
    const selected = calls.filter(call => call.namespace === 'session' && call.method === 'selectModel').at(-1)
    expect(selected?.args.request).toEqual({
      sessionId: 'chat-old',
      provider: 'lcoder-cloud',
      model: 'deepseek-v4.1-flash',
      reasoningEffort: 'high',
    })
  })

  it('模型未声明思考等级时不显示思考芯片', async () => {
    modelCatalogValue = {
      default: { provider: 'lcoder-cloud', model: 'hy4-flash-free' },
      routableProviders: ['lcoder-cloud'],
      groups: [{ id: 'lcoder-cloud', name: '慢牛云', models: [{ id: 'hy4-flash-free', name: 'HY4-Flash-Free' }] }],
      failures: [],
    }
    await renderApp(makeBridge(), 'scope-url')
    expect(element('studio-reasoning-chip')).toBeNull()
  })

  it('跟随流下发投影与 token 用量时上下文胶囊实时更新，目录窗口兜底新会话容量', async () => {
    localStorage.setItem('lcoder.studio.session.REQ-01', 'chat-old')
    modelCatalogValue = reasoningCatalog('medium', 1_000_000)
    const bridge = makeStreamBridge()
    await renderApp(bridge, 'scope-url')

    // 会话还没发首轮：没有投影，容量先用目录里当前模型的真实窗口，不显示 0 / —。
    expect(element('studio-context-chip')?.textContent).toContain('0 / 1M')

    // 开场快照的 contextPressure 投影同时给出已用与容量。
    emitFrame({ type: 'snapshot', projections: { values: { contextPressure: { projectedTokens: 28_000, contextWindow: 1_000_000 } } } })
    await flush()
    expect(element('studio-context-chip')?.textContent).toContain('28k / 1M')

    // assistant/message 的 usage.totalTokens 兜底已用，流式回合里胶囊继续跳动。
    emitFrame({ type: 'event', event: { type: 'assistant/message', seq: 2, data: { usage: { totalTokens: 42_000 } } } })
    await flush()
    expect(element('studio-context-chip')?.textContent).toContain('42k / 1M')

    // request/context 兜底容量，切换路由模型后窗口跟着更新。
    emitFrame({ type: 'event', event: { type: 'request/context', seq: 3, data: { contextWindow: 200_000 } } })
    await flush()
    expect(element('studio-context-chip')?.textContent).toContain('42k / 200k')
  })

  it('目录也没有容量时首轮前不渲染上下文胶囊，收到容量后再出现', async () => {
    localStorage.setItem('lcoder.studio.session.REQ-01', 'chat-old')
    modelCatalogValue = reasoningCatalog('medium')
    const bridge = makeStreamBridge()
    await renderApp(bridge, 'scope-url')

    // 没有投影、目录也没给窗口：不再显示 0 / —，整颗胶囊先隐藏。
    expect(element('studio-context-chip')).toBeNull()

    emitFrame({ type: 'event', event: { type: 'request/context', seq: 1, data: { contextWindow: 200_000 } } })
    await flush()
    expect(element('studio-context-chip')?.textContent).toContain('0 / 200k')
  })

  it('手动压缩走 /compact 命令，清空重开复用新会话逻辑', async () => {
    localStorage.setItem('lcoder.studio.session.REQ-01', 'chat-old')
    // 胶囊只在有容量或有用量时渲染；这里给目录一份窗口，胶囊才可点开。
    modelCatalogValue = reasoningCatalog('medium', 200_000)
    const bridge = makeStreamBridge()
    await renderApp(bridge, 'scope-url')

    await click('studio-context-chip')
    expect(element('studio-context-popover')).not.toBeNull()
    await click('studio-context-compact')

    const compacted = calls.find(call => call.namespace === 'commands' && call.method === 'execute')
    expect(compacted?.args).toMatchObject({ agentId: 'chat-old', line: '/compact' })
    expect(element('studio-notice')?.textContent).toContain('已手动压缩')

    await click('studio-context-chip')
    await click('studio-context-new')
    expect(bridge.cancelStream).toHaveBeenCalledWith('stream-1')
    expect(element('studio-notice')?.textContent).toContain('已清空上下文')
  })
})

describe('Studio 参考图上传', () => {
  /** 模拟文件选择器选中一批图片。 */
  async function selectImages(files: readonly File[]): Promise<void> {
    const input = element('studio-attach-image-input') as HTMLInputElement
    expect(input).not.toBeNull()
    Object.defineProperty(input, 'files', { configurable: true, value: files })
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }))
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    await flush()
  }

  it('选图与 Ctrl+V 粘贴的参考图都随消息作为多模态附件发送', async () => {
    await renderApp(makeBridge(), 'scope-url')

    await selectImages([new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], '轮播参考图.png', { type: 'image/png' })])
    expect(elements('studio-image-chip')).toHaveLength(1)

    const pasted = new File([new Uint8Array([0xff, 0xd8, 0xff])], '粘贴截图.jpg', { type: 'image/jpeg' })
    const paste = new Event('paste', { bubbles: true })
    Object.defineProperty(paste, 'clipboardData', { configurable: true, value: { files: [pasted] } })
    await act(async () => {
      element('studio-anchor-composer')?.dispatchEvent(paste)
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    await flush()
    expect(elements('studio-image-chip')).toHaveLength(2)

    await typeInstruction('参考这两张图改轮播')
    await click('studio-send-instruction')

    const promptCall = calls.find(call => call.namespace === 'session' && call.method === 'prompt')
    const request = isRecord(promptCall?.args) && isRecord(promptCall.args.request) ? promptCall.args.request : undefined
    const content = request?.content
    expect(Array.isArray(content)).toBe(true)
    const imageParts = (content as readonly unknown[]).filter(part => isRecord(part) && part.type === 'image')
    expect(imageParts).toHaveLength(2)
    expect(imageParts[0]).toMatchObject({ mediaType: 'image/png', name: '轮播参考图.png' })
    expect(imageParts[1]).toMatchObject({ mediaType: 'image/jpeg', name: '粘贴截图.jpg' })
  })
})

/** 带跟随流的宿主替身：开流顺序进 order，帧与事件交给测试触发。 */
function makeStreamBridge(order?: string[]): StudioBridge {
  return {
    ...makeBridge(),
    openStream: vi.fn(async () => {
      order?.push('openStream')
      return 'stream-1'
    }),
    cancelStream: vi.fn(async () => {}),
    onStreamFrame: (listener) => {
      frameListeners.push(listener)
      return () => {
        const index = frameListeners.indexOf(listener)
        if (index >= 0) frameListeners.splice(index, 1)
      }
    },
    onEvent: (listener) => {
      eventListeners.push(listener)
      return () => {
        const index = eventListeners.indexOf(listener)
        if (index >= 0) eventListeners.splice(index, 1)
      }
    },
  }
}

/** 把一条跟随流帧送给当前挂载的订阅者。 */
function emitFrame(value: unknown, streamId = 'stream-1'): void {
  act(() => {
    for (const listener of [...frameListeners]) listener(streamId, { kind: 'item', value })
  })
}

/** 一条宿主任务清单帧：整表替换，空数组表示清空。 */
function emitTodoWrite(
  seq: number,
  todos: readonly { readonly content: string; readonly status: string }[],
  streamId = 'stream-1',
): void {
  emitFrame({ type: 'event', event: { type: 'todo/write', seq, time: Date.now(), data: { todos } } }, streamId)
}

/** 一条流级错误帧（不是物品帧），用于验证失败收尾。 */
function emitStreamError(message: string): void {
  act(() => {
    for (const listener of [...frameListeners]) {
      listener('stream-1', { kind: 'error', error: { message, code: 'TEST_ERROR' } })
    }
  })
}

/** 让当前回合先带上真实回合号；宿主运行态回落才会被当成该回合结束。 */
let liveTurnNumber = 0

/** 宿主回合号逐轮递增；替身也递增，迟到的旧回合帧才和本轮区分得开。 */
function emitLiveTurnStart(turn = liveTurnNumber + 1): void {
  liveTurnNumber = turn
  emitFrame({ type: 'event', event: { type: 'turn/start', seq: 0, time: Date.now() + 1, data: { turn } } })
}

/** 把一条宿主事件送给当前挂载的订阅者。 */
function emitEvent(name: string, ...args: readonly unknown[]): void {
  act(() => {
    for (const listener of [...eventListeners]) listener({ name, args })
  })
}

describe('发送时序', () => {
  it('先建会话、再打开跟随流、回显本轮，最后才发消息', async () => {
    const order: string[] = []
    const bridge = makeStreamBridge(order)
    const call = async (namespace: string, method: string, args: object) => {
      if (namespace === 'session' || namespace === 'maniuModels') order.push(`${namespace}/${method}`)
      return fakeCall(namespace, method, args)
    }
    await render(<PrototypeStudioApp requirementId="REQ-01" t={t} bridge={bridge} call={call} />)

    await typeInstruction('把主按钮改成主色')
    await click('studio-send-instruction')

    // 会话、模型对齐与跟随流都先于 prompt 就绪，宿主那次 running=true 才不会被漏掉。
    // 挂载时先读一次目录供模型芯片展示；发送时目录已空，只能在建会话后复用这份快照。
    expect(order).toEqual(['maniuModels/list', 'session/create', 'openStream', 'session/prompt'])
    expect(element('studio-turn-running')).not.toBeNull()
  })
})

describe('修改中流光路径', () => {
  it('回合运行即下发本轮锚点去重路径，回合结束立即清空', async () => {
    state.staged = null
    const bridge = makeStreamBridge()
    await renderApp(bridge)

    emitSelection('body > div.hero', '核心数值卡')
    emitSelection('body > div.hero', '重复点选')
    emitSelection('form > input', '邮箱')
    await typeInstruction('把主按钮改成主色')
    await click('studio-send-instruction')

    expect(editingPathCalls.at(-1)).toEqual(['body > div.hero', 'form > input'])
    expect(element('studio-turn-running')).not.toBeNull()

    emitLiveTurnStart()
    emitEvent('api-session/status', 'chat-1', true)
    await flush()
    emitEvent('api-session/status', 'chat-1', false)
    await flush()

    expect(editingPathCalls.at(-1)).toEqual([])
  })

  it('跨页同名组件各占一份，本轮暂存的可归属改动并进覆盖，回合结束清空', async () => {
    state.staged = null
    const bridge = makeStreamBridge()
    await renderApp(bridge)

    const homeCta = 'section[data-tpl-page-id="home"] > button.cta:nth-child(2)'
    const cartCta = 'section[data-tpl-page-id="cart"] > button.cta:nth-child(2)'
    // 两页各有一个同名「立即购买」按钮：点选去重不得把两页合成一个目标。
    emitSelection(homeCta, '立即购买')
    emitSelection(cartCta, '立即购买')
    emitSelection(homeCta, '重复点选')
    await typeInstruction('把两个立即购买按钮改成主色')
    await click('studio-send-instruction')

    expect(editingPathCalls.at(-1)).toEqual([homeCta, cartCta])
    expect(element('studio-turn-running')).not.toBeNull()

    emitLiveTurnStart()
    emitEvent('api-session/status', 'chat-1', true)
    await flush()

    // 本回合 prototype_stage 成功：暂存里可明确归属的改动区域并入本轮覆盖，锚点目标仍在。
    const price = 'section[data-tpl-page-id="cart"] > div.price:nth-child(3)'
    state.staged = { ...VISUAL, changedDomPaths: [homeCta, price] }
    emitFrame({
      type: 'event',
      event: {
        type: 'tool/call',
        seq: 2,
        time: Date.now() + 1,
        data: { callId: 'stage-1', name: 'prototype_stage', arguments: '{"requirement":"REQ-01"}' },
      },
    })
    emitFrame({
      type: 'event',
      event: {
        type: 'tool/result',
        seq: 3,
        time: Date.now() + 1,
        data: {
          message: {
            toolCallId: 'stage-1',
            isError: false,
            content: [{ type: 'text', text: '{"ok":true,"staged_path":".spec/prototypes/REQ-01/staged.json"}' }],
          },
        },
      },
    })
    await flush()

    expect(editingPathCalls.at(-1)).toEqual([homeCta, cartCta, price])

    emitEvent('api-session/status', 'chat-1', false)
    await flush()

    expect(editingPathCalls.at(-1)).toEqual([])
  })
})

describe('全屏浮窗拖拽', () => {
  const pointer = (node: HTMLElement | null, type: string, screenX: number, screenY: number): void => {
    act(() => {
      node?.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, screenX, screenY }))
    })
  }

  it('按住顶栏拖动按指针位移更新浮窗坐标，样式不加 app-region', async () => {
    const bridge = makeStreamBridge()
    await renderApp(bridge)
    await click('studio-mode-toggle')
    const head = element('studio-head')
    expect(head).not.toBeNull()

    pointer(head, 'pointerdown', 900, 60)
    // 自动贴位时先向宿主核对一次真实矩形；核对完成后才开始按位移写入坐标。
    await flush()
    pointer(head, 'pointermove', 700, 160)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 40)) })
    // 默认贴右上：x = 1024 - 380 - 24，y = 24；位移 (-200, +100) 直接加到起点上。
    expect(boundsCalls.at(-1)).toMatchObject({
      x: 1024 - 380 - 24 - 200,
      y: 24 + 100,
      width: 380,
      height: 520,
      collapsed: false,
    })
    pointer(head, 'pointerup', 700, 160)

    // 浮窗拖拽只用指针事件：样式里不能出现 app-region 或背景滤镜（拖拽区红线）。
    const css = readFileSync(resolve(process.cwd(), 'packages/maniu/client/src/prototype-studio/studio.css'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//gu, '')
    expect(css).not.toContain('-webkit-app-region')
    expect(css).not.toContain('backdrop-filter')
  })

  it('折叠胶囊也能拖；拖过的松手不再当作展开点击', async () => {
    const bridge = makeStreamBridge()
    await renderApp(bridge)
    await click('studio-mode-toggle')
    await click('studio-floating-collapse')
    expect(element('studio-body')?.hidden).toBe(true)

    const capsule = element('studio-floating-collapse')
    pointer(capsule, 'pointerdown', 800, 40)
    await flush()
    pointer(capsule, 'pointermove', 760, 140)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 40)) })
    expect(boundsCalls.at(-1)).toMatchObject({ width: 260, height: 48, collapsed: true })
    expect(boundsCalls.at(-1)?.y).toBe(24 + 100)
    pointer(capsule, 'pointerup', 760, 140)

    // 拖拽尾巴上那一次 click 不该展开面板。
    await act(async () => { capsule?.click() })
    await flush()
    expect(element('studio-body')?.hidden).toBe(true)
  })

  it('全屏并排对比态（compare-fullscreen-pinned）下顶栏拖拽依然生效', async () => {
    const bridge = makeStreamBridge()
    await renderApp(bridge)
    await click('studio-mode-toggle')
    await click('studio-compare-toggle')
    expect(modeCalls.at(-1)).toBe('compare-fullscreen-pinned')

    const head = element('studio-head')
    pointer(head, 'pointerdown', 900, 60)
    await flush()
    pointer(head, 'pointermove', 850, 110)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 40)) })
    expect(boundsCalls.at(-1)).toMatchObject({
      x: 1024 - 380 - 24 - 50,
      y: 24 + 50,
      width: 380,
      height: 520,
      collapsed: false,
    })
    pointer(head, 'pointerup', 850, 110)
  })
})

describe('协作流实时进度', () => {
  const turn = (): StudioTurnEcho => ({ instruction: '把主按钮改成主色', anchors: [], sentAt: Date.now() })

  it('运行期展示工具步骤与人话正文，回合结束帧一到就退出等待', async () => {
    const onStageComplete = vi.fn()
    const bridge = makeStreamBridge()
    await render(
      <CoDesignThread t={t} bridge={bridge} sessionId="chat-1" streamId="stream-1" turn={turn()} onStageComplete={onStageComplete} />,
    )
    expect(element('studio-turn-running')).not.toBeNull()

    // 本回合的 turn/start 先到，后面的 turn/end 才能算到这一轮头上。
    emitFrame({ type: 'event', event: { type: 'turn/start', seq: 1, time: Date.now() + 1, data: { turn: 1 } } })
    emitFrame({
      type: 'event',
      event: {
        type: 'tool/call', seq: 2, time: Date.now() + 1,
        data: { name: 'prototype_stage', arguments: '{"requirement":"REQ-01"}' },
      },
    })
    await flush()
    expect(element('studio-turn-activity')?.textContent).toContain('prototype_stage')
    expect(element('studio-turn-activity')?.textContent).toContain('REQ-01')

    emitFrame({
      type: 'assistant-stream',
      frame: {
        type: 'chunk', attemptId: 'a1', revision: 2, index: 0,
        chunk: { type: 'text-delta', text: '已把主按钮改成主色 ```html<div class="x"></div>``` 其余保持不动' },
      },
    })
    await flush()
    const live = element('studio-turn-live-text')
    expect(live?.textContent).toContain('已把主按钮改成主色')
    expect(live?.textContent).not.toContain('class="x"')

    emitFrame({ type: 'event', event: { type: 'turn/end', seq: 3, time: Date.now() + 2, data: { turn: 1, reason: { kind: 'completed' } } } })
    await flush()
    expect(onStageComplete).toHaveBeenCalledTimes(1)
    expect(element('studio-turn-running')).toBeNull()
    expect(element('studio-turn-done')).not.toBeNull()
    // 助手回复默认可见：耗时只作角标，过程详情默认收起。
    expect(element('studio-turn-brief')?.textContent).toContain('已把主按钮改成主色')
    expect(element('studio-turn-process-toggle')).not.toBeNull()
    expect(element('studio-turn-process-panel')).toBeNull()
  })

  it('实时状态与完成摘要都能展开本轮完整工具轨迹与思考，面板独立滚动', async () => {
    const bridge = makeStreamBridge()
    const sentAt = Date.now()
    await render(
      <CoDesignThread t={t} bridge={bridge} sessionId="chat-1" streamId="stream-1" turn={{ instruction: '调整首页', anchors: [], sentAt }} onStageComplete={vi.fn()} />,
    )
    emitFrame({ type: 'event', event: { type: 'turn/start', seq: 1, time: Date.now() + 1, data: { turn: 1 } } })
    emitFrame({
      type: 'event',
      event: {
        type: 'tool/call', seq: 2, time: Date.now() + 1,
        data: { name: 'prototype_stage', arguments: '{"requirement":"REQ-01"}' },
      },
    })
    await flush()
    // 工具调用期间实时状态仍是一行，右侧图标带步数角标。
    expect(element('studio-turn-activity')?.textContent).toContain('prototype_stage')
    expect(element('studio-turn-process-toggle')).not.toBeNull()
    expect(element('studio-turn-process-panel')).toBeNull()

    emitFrame({
      type: 'assistant-stream',
      frame: {
        type: 'chunk', attemptId: 'a1', revision: 1, index: 0,
        chunk: { type: 'reasoning-delta', text: '先比较卡片密度，再调整间距。' },
      },
    })
    await flush()
    expect(element('studio-turn-activity')?.textContent).toContain('先比较卡片密度')
    expect(element('studio-turn-process-toggle')?.textContent).toContain('2')

    await click('studio-turn-process-toggle')
    expect(element('studio-turn-process-panel')?.textContent).toContain('prototype_stage')
    expect(element('studio-turn-process-reasoning')?.textContent).toContain('先比较卡片密度')
    const css = readFileSync(resolve(process.cwd(), 'packages/maniu/client/src/prototype-studio/studio.css'), 'utf8')
    expect(css).toContain('max-height: 240px')

    await click('studio-turn-process-toggle')
    expect(element('studio-turn-process-panel')).toBeNull()

    emitFrame({ type: 'event', event: { type: 'turn/end', seq: 3, time: Date.now() + 2, data: { turn: 1, reason: { kind: 'completed' } } } })
    await flush()
    const doneToggle = element('studio-turn-done')?.querySelector<HTMLElement>('[data-testid="studio-turn-process-toggle"]')
    expect(doneToggle).not.toBeNull()
    await act(async () => { doneToggle?.click() })
    await flush()
    expect(element('studio-turn-done')?.querySelector('[data-testid="studio-turn-process-panel"]')?.textContent)
      .toContain('prototype_stage')
  })

  it('多轮回合累积成历史列表，每轮都有用户气泡、助手回复与耗时角标', async () => {
    const bridge = makeStreamBridge()
    const first: StudioTurnEcho = { instruction: '把主按钮改成主色', anchors: [], sentAt: Date.now() }
    await render(
      <CoDesignThread t={t} bridge={bridge} sessionId="chat-1" streamId="stream-1" turn={first} onStageComplete={vi.fn()} />,
    )
    emitFrame({ type: 'event', event: { type: 'turn/start', seq: 1, time: Date.now() + 1, data: { turn: 1 } } })
    emitFrame({
      type: 'assistant-stream',
      frame: {
        type: 'chunk', attemptId: 'a1', revision: 1, index: 0,
        chunk: { type: 'text-delta', text: '已经把主按钮改成主色' },
      },
    })
    emitFrame({ type: 'event', event: { type: 'turn/end', seq: 2, time: Date.now() + 2, data: { turn: 1, reason: { kind: 'completed' } } } })
    await flush()
    expect(elements('studio-round')).toHaveLength(1)

    const second: StudioTurnEcho = {
      instruction: '把卡片间距调大', anchors: [], sentAt: Math.max(Date.now(), first.sentAt + 1),
    }
    await act(async () => {
      root.render(
        <CoDesignThread t={t} bridge={bridge} sessionId="chat-1" streamId="stream-1" turn={second} onStageComplete={vi.fn()} />,
      )
    })
    await flush()
    emitFrame({ type: 'event', event: { type: 'turn/start', seq: 3, time: Date.now() + 3, data: { turn: 2 } } })
    emitFrame({
      type: 'assistant-stream',
      frame: {
        type: 'chunk', attemptId: 'a2', revision: 1, index: 0,
        chunk: { type: 'text-delta', text: '卡片间距已调大' },
      },
    })
    emitFrame({ type: 'event', event: { type: 'turn/end', seq: 4, time: Date.now() + 4, data: { turn: 2, reason: { kind: 'completed' } } } })
    await flush()

    expect(elements('studio-round')).toHaveLength(2)
    expect(elements('studio-user-turn')).toHaveLength(2)
    const replies = elements('studio-turn-brief').map(node => node.textContent).join(' | ')
    expect(replies).toContain('已经把主按钮改成主色')
    expect(replies).toContain('卡片间距已调大')
  })

  it('历史气泡的已发锚点标签是按钮，点击请求画布定位并闪烁', async () => {
    const bridge = makeStreamBridge()
    const sentAt = Date.now()
    const anchor: StudioAnchorDraft = {
      domPath: 'section[data-tpl-page-id="tpl-page-1"] > button#go',
      html: '<button id="go" />',
      css: 'color: #333',
      label: '提交',
      pageId: 'tpl-page-1',
    }
    await render(
      <CoDesignThread
        t={t}
        bridge={bridge}
        sessionId="chat-1"
        streamId="stream-1"
        turn={{ instruction: '改成主色', anchors: [anchor], sentAt }}
        onStageComplete={vi.fn()}
        onFocusAnchor={(domPath) => { void bridge.focusAnchor?.(domPath) }}
      />,
    )
    emitFrame({ type: 'event', event: { type: 'turn/start', seq: 1, time: Date.now() + 1, data: { turn: 1 } } })
    emitFrame({ type: 'event', event: { type: 'turn/end', seq: 2, time: Date.now() + 2, data: { turn: 1, reason: { kind: 'completed' } } } })
    await flush()
    expect(elements('studio-round')).toHaveLength(1)

    await click('studio-user-anchor-label')
    expect(focusAnchorCalls).toEqual([anchor.domPath])
    const css = readFileSync(resolve(process.cwd(), 'packages/maniu/client/src/prototype-studio/studio.css'), 'utf8')
    expect(css).toContain('#root button.studio-user-anchor-label {')
    const start = css.indexOf('#root button.studio-user-anchor-label {')
    expect(css.slice(start, css.indexOf('}', start))).toContain('cursor: pointer')
  })

  it('补放历史 turn/start 与 turn/end 不会把新轮次判成 0 秒完成', async () => {
    const onStageComplete = vi.fn()
    const bridge = makeStreamBridge()
    const history = Date.now() - 60_000
    await render(
      <CoDesignThread t={t} bridge={bridge} sessionId="chat-1" turn={turn()} onStageComplete={onStageComplete} />,
    )
    // 跟随流标识晚到：开场快照里的历史回合先被缓存，等 streamId 传下来再补放。
    emitFrame({ type: 'event', event: { type: 'turn/start', seq: 1, time: history, data: { turn: 1 } } })
    emitFrame({
      type: 'event',
      event: { type: 'turn/end', seq: 2, time: history + 1000, data: { turn: 1, reason: { kind: 'completed' } } },
    })
    await act(async () => {
      root.render(
        <CoDesignThread t={t} bridge={bridge} sessionId="chat-1" streamId="stream-1" turn={turn()} onStageComplete={onStageComplete} />,
      )
    })
    await flush()

    // 历史帧补放后本轮仍在等待，不能被判成「已完成 · 耗时 0s」。
    expect(element('studio-turn-running')).not.toBeNull()
    expect(elements('studio-round')).toHaveLength(0)
    expect(onStageComplete).not.toHaveBeenCalled()

    // 本轮自己的实时帧仍然一到就收束。
    emitFrame({ type: 'event', event: { type: 'turn/start', seq: 3, time: Date.now() + 1, data: { turn: 2 } } })
    emitFrame({
      type: 'event',
      event: { type: 'turn/end', seq: 4, time: Date.now() + 2, data: { turn: 2, reason: { kind: 'completed' } } },
    })
    await flush()
    expect(elements('studio-round')).toHaveLength(1)
    expect(element('studio-turn-running')).toBeNull()
    expect(onStageComplete).toHaveBeenCalledTimes(1)
  })

  it('新回合先收到上一轮的 turn/end 不会提前收束，匹配到本轮回合号才完成', async () => {
    const onStageComplete = vi.fn()
    const bridge = makeStreamBridge()
    const first: StudioTurnEcho = {
      instruction: '把主按钮改成主色', anchors: [], sentAt: Date.now() - 60_000,
    }
    await render(
      <CoDesignThread t={t} bridge={bridge} sessionId="chat-1" streamId="stream-1" turn={first} onStageComplete={onStageComplete} />,
    )
    emitFrame({ type: 'event', event: { type: 'turn/start', seq: 1, time: first.sentAt + 1, data: { turn: 4 } } })
    emitFrame({
      type: 'event',
      event: { type: 'turn/end', seq: 2, time: first.sentAt + 2, data: { turn: 4, reason: { kind: 'completed' } } },
    })
    await flush()
    expect(onStageComplete).toHaveBeenCalledTimes(1)
    expect(elements('studio-round')).toHaveLength(1)

    const second: StudioTurnEcho = {
      instruction: '把卡片间距调大', anchors: [], sentAt: Date.now(),
    }
    await act(async () => {
      root.render(
        <CoDesignThread t={t} bridge={bridge} sessionId="chat-1" streamId="stream-1" turn={second} onStageComplete={onStageComplete} />,
      )
    })
    await flush()

    // 上一轮的结束帧迟到（事件时间已落在新回合之后），但回合号仍是旧的，不能收束新回合。
    emitFrame({ type: 'event', event: { type: 'turn/end', seq: 3, time: Date.now() + 1, data: { turn: 4, reason: { kind: 'completed' } } } })
    await flush()
    expect(element('studio-turn-running')).not.toBeNull()
    expect(elements('studio-round')).toHaveLength(1)
    expect(onStageComplete).toHaveBeenCalledTimes(1)

    emitFrame({ type: 'event', event: { type: 'turn/start', seq: 4, time: Date.now() + 2, data: { turn: 5 } } })
    await flush()
    expect(element('studio-turn-running')).not.toBeNull()

    emitFrame({ type: 'event', event: { type: 'turn/end', seq: 5, time: Date.now() + 3, data: { turn: 5, reason: { kind: 'completed' } } } })
    await flush()
    expect(elements('studio-round')).toHaveLength(2)
    expect(element('studio-turn-running')).toBeNull()
    expect(onStageComplete).toHaveBeenCalledTimes(2)
  })

  it('收到回合错误后卡片显示失败原因而不是已完成', async () => {
    const onStageComplete = vi.fn()
    const bridge = makeStreamBridge()
    await render(
      <CoDesignThread t={t} bridge={bridge} sessionId="chat-1" streamId="stream-1" turn={turn()} onStageComplete={onStageComplete} />,
    )
    emitFrame({ type: 'event', event: { type: 'turn/start', seq: 1, time: Date.now() + 1, data: { turn: 1 } } })
    emitFrame({
      type: 'event',
      event: {
        type: 'turn/end', seq: 2, time: Date.now() + 2,
        data: { turn: 1, reason: { kind: 'error', error: { message: '默认模型未配置', code: 'MODEL_NOT_CONFIGURED' } } },
      },
    })
    await flush()

    expect(element('studio-turn-error-badge')?.textContent).toContain('失败')
    expect(element('studio-turn-error-detail')?.textContent).toContain('默认模型未配置')
    expect(element('studio-turn-done')?.textContent).not.toContain('已完成')
    expect(element('studio-turn-collapsed')).toBeNull()
    expect(element('studio-turn-empty-result')).toBeNull()
    expect(onStageComplete).toHaveBeenCalledTimes(1)
  })

  it('宿主运行态由 true 变 false 也立刻结束等待', async () => {
    const onStageComplete = vi.fn()
    const bridge = makeStreamBridge()
    await render(
      <CoDesignThread t={t} bridge={bridge} sessionId="chat-1" streamId="stream-1" turn={turn()} onStageComplete={onStageComplete} />,
    )
    // 先看到本轮回合号，宿主运行态回落才算本轮结束；否则排队新回合可能被上一轮回执提前收束。
    emitFrame({ type: 'event', event: { type: 'turn/start', seq: 1, time: Date.now() + 1, data: { turn: 1 } } })
    emitEvent('api-session/status', 'chat-1', true)
    await flush()
    emitEvent('api-session/status', 'chat-1', false)
    await flush()
    expect(onStageComplete).toHaveBeenCalledTimes(1)
    expect(element('studio-turn-running')).toBeNull()
  })

  it('同一回合 3 次 prototype_stage 成功只静默刷新一次预览，turn/end 前不收束', async () => {
    const onStageComplete = vi.fn()
    const onStagePreview = vi.fn()
    const bridge = makeStreamBridge()
    await render(
      <CoDesignThread
        t={t}
        bridge={bridge}
        sessionId="chat-1"
        streamId="stream-1"
        turn={turn()}
        onStageComplete={onStageComplete}
        onStagePreview={onStagePreview}
      />,
    )
    emitFrame({ type: 'event', event: { type: 'turn/start', seq: 1, time: Date.now() + 1, data: { turn: 1 } } })
    for (let index = 0; index < 3; index += 1) {
      const callId = `call-${String(index + 1)}`
      emitFrame({
        type: 'event',
        event: {
          type: 'tool/call', seq: 2 + index * 2, time: Date.now() + 1,
          data: { callId, name: 'prototype_stage', arguments: '{"requirement":"REQ-01"}' },
        },
      })
      emitFrame({
        type: 'event',
        event: {
          type: 'tool/result', seq: 3 + index * 2, time: Date.now() + 1,
          data: {
            message: {
              toolCallId: callId,
              isError: false,
              content: [{ type: 'text', text: '{"ok":true,"staged_path":".spec/prototypes/REQ-01/staged.json"}' }],
            },
          },
        },
      })
    }
    await flush()
    // 成功暂存只刷新预览，绝不提前收束、也不放开发送入口。
    expect(onStagePreview).toHaveBeenCalledTimes(1)
    expect(onStageComplete).not.toHaveBeenCalled()
    expect(element('studio-turn-running')).not.toBeNull()
    expect(elements('studio-round')).toHaveLength(0)

    // 匹配本回合的 turn/end 一到立即收束。
    emitFrame({ type: 'event', event: { type: 'turn/end', seq: 8, time: Date.now() + 2, data: { turn: 1, reason: { kind: 'completed' } } } })
    await flush()
    expect(onStageComplete).toHaveBeenCalledTimes(1)
    expect(element('studio-turn-running')).toBeNull()
    expect(elements('studio-round')).toHaveLength(1)
  })
})

describe('协作流本轮任务卡', () => {
  /** 一项任务；测试只关心标题与状态。 */
  const todo = (content: string, status: 'pending' | 'in_progress' | 'completed') => ({ content, status })

  /** 一轮回显；每例单独取时间戳，避免跨例串轮。 */
  const turn = (sentAt = Date.now()): StudioTurnEcho => ({ instruction: '把主按钮改成主色', anchors: [], sentAt })

  /** 挂载协作流并开到本轮 running：turn/start 的 seq 作为任务帧的下限。 */
  async function renderRunning(bridge: StudioBridge, sentAt?: number): Promise<void> {
    await render(
      <CoDesignThread t={t} bridge={bridge} sessionId="chat-1" streamId="stream-1" turn={turn(sentAt)} onStageComplete={vi.fn()} />,
    )
    emitFrame({ type: 'event', event: { type: 'turn/start', seq: 10, time: Date.now() + 1, data: { turn: 1 } } })
    await flush()
  }

  /** 本轮任务卡上的折叠按钮。 */
  function taskToggle(): HTMLElement | null {
    return element('studio-turn-task-toggle')
  }

  /** 只看运行轮的任务卡：上一轮收束后历史轮也会保留一张卡。 */
  function runningCard(): HTMLElement | null {
    return container.querySelector<HTMLElement>('[data-testid="studio-turn-task-card"][data-live="true"]')
  }

  it('没有清单或只有一步时不渲染任务卡，沿用原有运行反馈', async () => {
    const bridge = makeStreamBridge()
    await renderRunning(bridge)
    expect(element('studio-turn-running')).not.toBeNull()
    expect(element('studio-turn-task-card')).toBeNull()

    // 单步骤清单也不占位：卡片只在两步及以上出现。
    emitTodoWrite(11, [todo('改一处按钮颜色', 'in_progress')])
    await flush()
    expect(element('studio-turn-task-card')).toBeNull()
    expect(element('studio-turn-running')).not.toBeNull()

    emitFrame({ type: 'event', event: { type: 'turn/end', seq: 12, time: Date.now() + 2, data: { turn: 1, reason: { kind: 'completed' } } } })
    await flush()
    expect(element('studio-round')).not.toBeNull()
    expect(element('studio-turn-task-card')).toBeNull()
  })

  it('整表替换：连续两次 todo/write 只显示后一份清单与计数', async () => {
    const bridge = makeStreamBridge()
    await renderRunning(bridge)
    emitTodoWrite(11, [todo('读取首页', 'completed'), todo('压缩首屏', 'in_progress')])
    await flush()
    expect(element('studio-turn-task-card')?.textContent).toContain('读取首页')

    emitTodoWrite(12, [
      todo('压缩首屏', 'completed'),
      todo('强化领券按钮', 'in_progress'),
      todo('检查窄屏溢出', 'pending'),
    ])
    await flush()
    const card = element('studio-turn-task-card')
    expect(card?.textContent).toContain('压缩首屏')
    expect(card?.textContent).toContain('强化领券按钮')
    expect(card?.textContent).not.toContain('读取首页')
    expect(elements('studio-turn-task-row')).toHaveLength(3)
    expect(element('studio-turn-task-count')?.textContent).toBe('1 / 3 已完成')
  })

  it('空表视为有效快照：清空后任务卡消失', async () => {
    const bridge = makeStreamBridge()
    await renderRunning(bridge)
    emitTodoWrite(11, [todo('读取首页', 'completed'), todo('压缩首屏', 'in_progress')])
    await flush()
    expect(element('studio-turn-task-card')).not.toBeNull()

    emitTodoWrite(12, [])
    await flush()
    expect(element('studio-turn-task-card')).toBeNull()
  })

  it('用户收起后同一轮内的进度更新保持收起，不自动展开', async () => {
    const bridge = makeStreamBridge()
    await renderRunning(bridge)
    emitTodoWrite(11, [todo('读取首页', 'completed'), todo('压缩首屏', 'in_progress')])
    await flush()
    expect(taskToggle()?.getAttribute('aria-expanded')).toBe('true')
    expect(elements('studio-turn-task-row')).toHaveLength(2)

    await click('studio-turn-task-toggle')
    expect(taskToggle()?.getAttribute('aria-expanded')).toBe('false')
    expect(elements('studio-turn-task-row')).toHaveLength(0)

    emitTodoWrite(12, [
      todo('读取首页', 'completed'),
      todo('压缩首屏', 'completed'),
      todo('检查窄屏溢出', 'in_progress'),
    ])
    await flush()
    expect(taskToggle()?.getAttribute('aria-expanded')).toBe('false')
    expect(elements('studio-turn-task-row')).toHaveLength(0)
    expect(element('studio-turn-task-count')?.textContent).toBe('2 / 3 已完成')
  })

  it('正常结束保留最后一份真实进度：历史轮默认折叠，展开后未完成项状态不变', async () => {
    const bridge = makeStreamBridge()
    const sentAt = Date.now()
    await renderRunning(bridge, sentAt)
    emitTodoWrite(11, [
      todo('读取首页', 'completed'),
      todo('压缩首屏', 'completed'),
      todo('强化领券按钮', 'in_progress'),
    ])
    emitFrame({ type: 'event', event: { type: 'turn/end', seq: 12, time: Date.now() + 2, data: { turn: 1, reason: { kind: 'completed' } } } })
    await flush()

    const round = element('studio-round') as HTMLElement
    const toggle = round.querySelector<HTMLElement>('[data-testid="studio-turn-task-toggle"]')
    expect(toggle).not.toBeNull()
    expect(toggle?.getAttribute('aria-expanded')).toBe('false')
    expect(round.querySelector('[data-testid="studio-turn-task-count"]')?.textContent).toContain('2 / 3')
    // 历史轮不再转圈。
    expect(round.querySelector('[data-active="true"]')).toBeNull()

    await act(async () => { toggle?.click() })
    await flush()
    const rows = [...round.querySelectorAll<HTMLElement>('[data-testid="studio-turn-task-row"]')]
    expect(rows).toHaveLength(3)
    expect(rows[2]?.getAttribute('data-status')).toBe('in_progress')
    expect(rows[2]?.textContent).toContain('进行中')
    expect(rows[0]?.textContent).toContain('已完成')
  })

  it('失败收尾保留卡片但停止动画，回合结果与错误详情照常可见', async () => {
    const bridge = makeStreamBridge()
    await renderRunning(bridge)
    emitTodoWrite(11, [todo('读取首页', 'completed'), todo('压缩首屏', 'in_progress')])
    expect(element('studio-turn-task-card')).not.toBeNull()
    emitFrame({
      type: 'event',
      event: {
        type: 'turn/end', seq: 12, time: Date.now() + 2,
        data: { turn: 1, reason: { kind: 'error', error: { message: '默认模型未配置', code: 'MODEL_NOT_CONFIGURED' } } },
      },
    })
    await flush()

    expect(element('studio-turn-error-badge')?.textContent).toContain('失败')
    expect(element('studio-turn-error-detail')?.textContent).toContain('默认模型未配置')
    expect(element('studio-turn-task-card')).not.toBeNull()
    expect(container.querySelector('[data-active="true"]')).toBeNull()

    await click('studio-turn-task-toggle')
    const rows = elements('studio-turn-task-row')
    expect(rows).toHaveLength(2)
    expect(rows[1]?.getAttribute('data-status')).toBe('in_progress')
  })

  it('流级错误帧同样收束并保留已收到的清单', async () => {
    const bridge = makeStreamBridge()
    await renderRunning(bridge)
    emitTodoWrite(11, [todo('读取首页', 'completed'), todo('压缩首屏', 'in_progress')])
    emitStreamError('连接中断')
    await flush()

    expect(element('studio-turn-running')).toBeNull()
    expect(element('studio-turn-error-badge')).not.toBeNull()
    expect(element('studio-turn-error-detail')?.textContent).toContain('连接中断')
    expect(element('studio-turn-task-card')).not.toBeNull()
    expect(container.querySelector('[data-active="true"]')).toBeNull()
  })

  it('旧轮、重复 seq、错回合号与其它流的清单都不会覆盖当前卡片', async () => {
    const bridge = makeStreamBridge()
    const first = turn()
    await renderRunning(bridge, first.sentAt)
    emitTodoWrite(11, [todo('读取首页', 'completed'), todo('压缩首屏', 'in_progress')])
    emitFrame({ type: 'event', event: { type: 'turn/end', seq: 12, time: Date.now() + 2, data: { turn: 1, reason: { kind: 'completed' } } } })
    await flush()

    // 下一轮：turn/start seq 20，早于它的清单属于上一轮。
    const second: StudioTurnEcho = { instruction: '把卡片间距调大', anchors: [], sentAt: Math.max(Date.now(), first.sentAt + 1) }
    await act(async () => {
      root.render(
        <CoDesignThread t={t} bridge={bridge} sessionId="chat-1" streamId="stream-1" turn={second} onStageComplete={vi.fn()} />,
      )
    })
    await flush()
    emitFrame({ type: 'event', event: { type: 'turn/start', seq: 20, time: Date.now() + 3, data: { turn: 2 } } })
    emitTodoWrite(13, [todo('上一轮的旧清单', 'in_progress'), todo('不该显示', 'pending')])
    await flush()
    expect(runningCard()).toBeNull()

    emitTodoWrite(21, [todo('读取当前页', 'completed'), todo('调整卡片间距', 'in_progress')])
    await flush()
    expect(runningCard()?.textContent).toContain('调整卡片间距')

    // 重复 seq：后写不覆盖先写。
    emitTodoWrite(21, [todo('重复序号', 'completed'), todo('仍然不该显示', 'pending')])
    await flush()
    const card = runningCard()
    expect(card?.textContent).toContain('调整卡片间距')
    expect(card?.textContent).not.toContain('重复序号')

    // 错回合号：帧里带 turn:1，但当前已是 turn:2。
    emitFrame({
      type: 'event',
      event: { type: 'todo/write', seq: 22, time: Date.now(), data: { turn: 1, todos: [todo('旧回合', 'completed'), todo('不该显示', 'pending')] } },
    })
    await flush()
    expect(runningCard()?.textContent).not.toContain('旧回合')

    // 其它跟随流：上层已按流过滤，仍不能覆盖。
    emitTodoWrite(23, [todo('别的流', 'completed'), todo('不该显示', 'pending')], 'stream-2')
    await flush()
    expect(runningCard()?.textContent).not.toContain('别的流')
    expect(runningCard()?.textContent).toContain('调整卡片间距')
  })

  it('streamId 晚到补放的历史清单不会覆盖本轮卡片', async () => {
    const bridge = makeStreamBridge()
    const sentAt = Date.now()
    await renderRunning(bridge, sentAt)
    emitTodoWrite(11, [todo('读取首页', 'completed'), todo('压缩首屏', 'in_progress')])
    await flush()
    expect(element('studio-turn-task-card')?.textContent).toContain('压缩首屏')

    // 流标识暂缺时重新缓存，再补放一条 seq 早于本轮 turn/start 的历史清单。
    await act(async () => {
      root.render(
        <CoDesignThread t={t} bridge={bridge} sessionId="chat-1" turn={turn(sentAt)} onStageComplete={vi.fn()} />,
      )
    })
    await flush()
    emitTodoWrite(2, [todo('历史轮清单', 'completed'), todo('不该覆盖', 'pending')])
    await act(async () => {
      root.render(
        <CoDesignThread t={t} bridge={bridge} sessionId="chat-1" streamId="stream-1" turn={turn(sentAt)} onStageComplete={vi.fn()} />,
      )
    })
    await flush()

    const card = element('studio-turn-task-card')
    expect(card?.textContent).toContain('压缩首屏')
    expect(card?.textContent).not.toContain('历史轮清单')
  })
})

describe('协作流提问卡跟随当前轮', () => {
  /** 主进程权威待答快照替身：初值由 getPendingInteractions 返回，变化只能靠广播。 */
  function makePendingBridge(initial: readonly PendingInteractionSnapshot[] = []): {
    readonly bridge: StudioBridge
    readonly broadcast: (items: readonly PendingInteractionSnapshot[]) => void
  } {
    let items = initial
    const listeners: Array<(items: readonly PendingInteractionSnapshot[]) => void> = []
    const bridge: StudioBridge = {
      ...makeStreamBridge(),
      eventResult: vi.fn(async () => {}),
      getPendingInteractions: vi.fn(async () => items),
      onPendingInteractions: (listener) => {
        listeners.push(listener)
        return () => {
          const index = listeners.indexOf(listener)
          if (index >= 0) listeners.splice(index, 1)
        }
      },
      clearSessionPending: vi.fn(async () => {}),
    }
    return {
      bridge,
      broadcast: (next) => {
        items = next
        act(() => {
          for (const listener of [...listeners]) listener(next)
        })
      },
    }
  }

  /** 一条提问快照；归属只看 agentId 与会话号是否相等。 */
  function questionSnapshot(agentId: string, eventId: string, text: string): PendingInteractionSnapshot {
    return {
      eventId,
      clientId: `client-${agentId}`,
      name: 'user-questions/request',
      request: {
        questions: [{
          id: `q-${eventId}`,
          question: text,
          options: [{ label: '仅当前页' }, { label: '全部页面' }],
        }],
      },
      agentId,
    }
  }

  /** 先让第 1 轮正常收束，再发出第 2 轮并带上真实回合号；返回第 2 轮的回显。 */
  async function startSecondRound(bridge: StudioBridge): Promise<StudioTurnEcho> {
    const first: StudioTurnEcho = { instruction: '都改成分类', anchors: [], sentAt: Date.now() - 1000 }
    await render(
      <CoDesignThread t={t} bridge={bridge} sessionId="chat-1" streamId="stream-1" turn={first} onStageComplete={vi.fn()} />,
    )
    emitLiveTurnStart(1)
    emitFrame({ type: 'event', event: { type: 'turn/end', seq: 2, time: Date.now(), data: { turn: 1, reason: { kind: 'completed' } } } })
    await flush()
    expect(elements('studio-round')).toHaveLength(1)

    const second: StudioTurnEcho = { instruction: '确认范围', anchors: [], sentAt: Date.now() }
    await act(async () => {
      root.render(
        <CoDesignThread t={t} bridge={bridge} sessionId="chat-1" streamId="stream-1" turn={second} onStageComplete={vi.fn()} />,
      )
    })
    await flush()
    emitLiveTurnStart(2)
    return second
  }

  it('第 2 轮提问排在当前轮指令之后、进度之前，且只显示当前会话的卡', async () => {
    const { bridge, broadcast } = makePendingBridge()
    await startSecondRound(bridge)
    broadcast([
      questionSnapshot('chat-1', 'evt-1', '只改当前页还是全部页面？'),
      questionSnapshot('chat-2', 'evt-2', '别的会话的提问'),
    ])
    await flush()

    const thread = element('studio-thread')
    expect(thread).not.toBeNull()
    const nodes = [...(thread as HTMLElement).querySelectorAll<HTMLElement>('[data-testid]')]
    const round = element('studio-round') as HTMLElement
    const currentInstruction = elements('studio-user-instruction').at(-1) as HTMLElement
    const card = element('question-card') as HTMLElement
    const running = element('studio-turn-running') as HTMLElement
    const order = [round, currentInstruction, card, running].map(node => nodes.indexOf(node))
    expect(order.every(index => index >= 0)).toBe(true)
    expect(order).toEqual([...order].sort((left, right) => left - right))

    expect(elements('question-card')).toHaveLength(1)
    expect(card.textContent).toContain('只改当前页还是全部页面？')
    expect(card.textContent).not.toContain('别的会话的提问')
  })

  it('第 2 轮任务卡排在提问卡之后、当前操作与耗时之前', async () => {
    const { bridge, broadcast } = makePendingBridge()
    await startSecondRound(bridge)
    broadcast([questionSnapshot('chat-1', 'evt-1', '只改当前页还是全部页面？')])
    emitTodoWrite(1, [
      { content: '读取当前页', status: 'completed' },
      { content: '修改主按钮', status: 'in_progress' },
    ])
    await flush()

    const thread = element('studio-thread') as HTMLElement
    const nodes = [...thread.querySelectorAll<HTMLElement>('[data-testid]')]
    const question = element('question-card') as HTMLElement
    const task = element('studio-turn-task-card') as HTMLElement
    const running = element('studio-turn-running') as HTMLElement
    const order = [question, task, running].map(node => nodes.indexOf(node))
    expect(order.every(index => index >= 0)).toBe(true)
    expect(order).toEqual([...order].sort((left, right) => left - right))
  })

  it('回执带回正确 clientId 与 eventId，清空快照后卡片收起且第 2 轮由匹配 turn/end 收束', async () => {
    const { bridge, broadcast } = makePendingBridge()
    const second = await startSecondRound(bridge)
    broadcast([questionSnapshot('chat-1', 'evt-1', '确认范围？')])
    await flush()

    await click('question-option')
    await click('question-submit')
    const eventResult = bridge.eventResult
    if (eventResult === undefined) throw new Error('missing eventResult bridge')
    const call = vi.mocked(eventResult).mock.calls[0]
    expect(call?.[0]).toBe('client-chat-1')
    expect(call?.[1]).toBe('evt-1')
    expect(call?.[2]).toEqual({
      kind: 'result',
      value: { answers: [{ id: 'q-evt-1', selected: ['仅当前页'] }] },
    })

    broadcast([])
    await flush()
    expect(element('question-card')).toBeNull()

    emitFrame({ type: 'event', event: { type: 'turn/end', seq: 3, time: second.sentAt + 2, data: { turn: 2, reason: { kind: 'completed' } } } })
    await flush()
    expect(elements('studio-round')).toHaveLength(2)
    expect(element('studio-turn-running')).toBeNull()
  })

  it('重开工作室时已有待答快照也能显示卡片，不显示空白提示', async () => {
    const { bridge } = makePendingBridge([questionSnapshot('chat-1', 'evt-1', '确认范围？')])
    await render(
      <CoDesignThread t={t} bridge={bridge} sessionId="chat-1" streamId="stream-1" onStageComplete={vi.fn()} />,
    )
    expect(element('question-card')).not.toBeNull()
    expect(element('studio-thread-empty')).toBeNull()
  })
})

describe('工作台停靠胶囊', () => {
  it('显示需求编号，恢复与关闭各自回主进程', async () => {
    const onRestore = vi.fn()
    const onClose = vi.fn()
    await render(<StudioDock t={t} requirementId="REQ-01" onRestore={onRestore} onClose={onClose} />)
    expect(element('studio-minimized-dock')?.textContent).toContain('REQ-01')
    expect(element('studio-dock-restore')?.textContent).toContain('恢复窗口')
    await click('studio-dock-restore')
    expect(onRestore).toHaveBeenCalledTimes(1)
    await click('studio-dock-close')
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
