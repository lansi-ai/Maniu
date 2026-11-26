// @vitest-environment jsdom
/** 云端模型列表驱动的模型 chip、空列表门禁与 429 退避提示。 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act } from 'react'
import type { ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChatView, type ChatViewProps } from '../src/shell/chat-view.tsx'
import { translate, type Translate } from '../src/locale.ts'
import { cloudModelOptions } from '../src/chat/composer.ts'
import { cloudModelsOf } from '../src/account/cloud.ts'
import { emptyChat } from '../src/store.ts'

const t: Translate = (key, params) => translate('zh', key, params)
const CLOUD = 'lcoder-cloud'

let container: HTMLDivElement
let root: Root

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

function element(testId: string): HTMLElement {
  const node = container.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
  expect(node).not.toBeNull()
  return node as HTMLElement
}

function query(testId: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
}

function viewProps(overrides: Partial<ChatViewProps> = {}): ChatViewProps {
  return {
    t,
    sessions: [{ sessionId: 's1', updatedAt: 1, running: false, blank: false }],
    titles: {},
    active: 's1',
    chat: emptyChat,
    notice: null,
    sending: false,
    running: false,
    limits: {
      maxImageBytes: 1,
      maxImagesPerMessage: 1,
      maxMessageImageBytes: 1,
      maxImagePixels: 1,
      maxImageDimension: 1,
      mediaTypes: [],
    },
    models: [],
    selection: undefined,
    availability: { kind: 'ready' },
    usage: {},
    composerRef: { current: null },
    talentNames: {},
    pending: [],
    onAnswer: vi.fn(async () => ({ ok: true as const })),
    onSelect: vi.fn(),
    onCreate: vi.fn(),
    onSend: vi.fn(async () => true),
    onStop: vi.fn(),
    onRename: vi.fn(async () => true),
    ensureSession: vi.fn(async () => 's1'),
    onSelectModel: vi.fn(async () => true),
    ...overrides,
  }
}

function render(tree: ReactElement): void {
  act(() => { root.render(tree) })
}

describe('云端模型列表解析', () => {
  it('展示名缺失或为空时回退 id', () => {
    expect(cloudModelsOf({
      models: [
        { id: 'hy4-flash-free', displayName: 'HY4 Flash（免费）' },
        { id: 'hy4-flash-pro', displayName: '' },
        { id: 'deepseek-flash' },
      ],
    })).toEqual([
      { id: 'hy4-flash-free', displayName: 'HY4 Flash（免费）' },
      { id: 'hy4-flash-pro', displayName: 'hy4-flash-pro' },
      { id: 'deepseek-flash', displayName: 'deepseek-flash' },
    ])
  })

  it('结构不完整时返回 undefined，不冒充空列表', () => {
    expect(cloudModelsOf({})).toBeUndefined()
    expect(cloudModelsOf({ models: 'nope' })).toBeUndefined()
    expect(cloudModelsOf(null)).toBeUndefined()
  })

  it('空数组是明确的空列表', () => {
    expect(cloudModelsOf({ models: [] })).toEqual([])
  })
})

describe('云端模型 chip', () => {
  it('只发布一个模型时 chip 只显示它', () => {
    const models = cloudModelOptions([{ id: 'hy4-flash-free', displayName: 'HY4 Flash（免费）' }], CLOUD, '慢牛云')
    const only = models[0]
    render(<ChatView {...viewProps({ models, selection: only === undefined ? undefined : { ...only, source: 'session' } })} />)
    expect(element('model-chip').textContent).toContain('HY4 Flash（免费）')
    expect(query('model-blocked')).toBeNull()
  })

  it('芯片容器用完整名称作为 title，窄窗口省略时仍可悬停查看', () => {
    const models = cloudModelOptions([{ id: 'hy4-flash-free', displayName: 'HY4 Flash（免费）' }], CLOUD, '慢牛云')
    const only = models[0]
    render(<ChatView {...viewProps({ models, selection: only === undefined ? undefined : { ...only, source: 'session' } })} />)

    const chip = element('model-chip')
    expect(chip.textContent).toContain('慢牛云 · HY4 Flash（免费）')
    expect(chip.getAttribute('title')).toBe('慢牛云 · HY4 Flash（免费）')
  })

  it('多个模型按云端 displayName 展示', () => {
    const models = cloudModelOptions([
      { id: 'hy4-flash-free', displayName: 'HY4 Flash（免费）' },
      { id: 'hy4-flash-pro', displayName: 'HY4 Flash Pro' },
    ], CLOUD, '慢牛云')
    const second = models[1]
    render(<ChatView {...viewProps({ models, selection: second === undefined ? undefined : { ...second, source: 'session' } })} />)
    expect(element('model-chip').textContent).toContain('HY4 Flash Pro')
  })

  it('云端列表为空时提示并禁用发送', () => {
    render(<ChatView {...viewProps({ models: [], availability: { kind: 'cloud-empty' } })} />)
    expect(element('model-blocked').textContent).toContain('云端暂无可用模型')
    expect(element('model-blocked').getAttribute('data-reason')).toBe('cloud-empty')
    expect(element('send').hasAttribute('disabled') || element('send').getAttribute('data-disabled') === 'true').toBe(true)
  })

  it('触发器单行省略、箭头固定，芯片宽度可伸缩', () => {
    const css = readFileSync(resolve(import.meta.dirname, '../src/styles.css'), 'utf8')
    const body = (selector: string): string => {
      const start = css.indexOf(selector)
      expect(start).toBeGreaterThan(-1)
      const open = css.indexOf('{', start)
      return css.slice(open + 1, css.indexOf('}', open))
    }

    const select = body('.model-chip-select')
    expect(select).toContain('min-width: 0')
    expect(select).toContain('max-width: min(420px, 72vw)')

    const trigger = body(".model-chip-select [data-slot='select-trigger']")
    expect(trigger).toContain('display: flex')
    expect(trigger).toContain('min-width: 0')

    const value = body(".model-chip-select [data-slot='select-value']")
    expect(value).toContain('overflow: hidden')
    expect(value).toContain('text-overflow: ellipsis')
    expect(value).toContain('white-space: nowrap')
    expect(value).toContain('min-width: 0')

    expect(body(".model-chip-select [data-slot='select-indicator']")).toContain('flex: 0 0 auto')
  })

  it('429 退避期间显示等待秒数且不能发送', () => {
    const models = cloudModelOptions([{ id: 'hy4-flash-free', displayName: 'HY4 Flash（免费）' }], CLOUD, '慢牛云')
    const only = models[0]
    render(<ChatView {...viewProps({
      models,
      selection: only === undefined ? undefined : { ...only, source: 'session' },
      availability: { kind: 'rate-limited', seconds: 60 },
    })} />)
    expect(element('model-blocked').textContent).toContain('60 秒后重试')
    expect(element('model-blocked').getAttribute('data-reason')).toBe('rate-limited')
    expect(element('send').hasAttribute('disabled') || element('send').getAttribute('data-disabled') === 'true').toBe(true)
  })
})
