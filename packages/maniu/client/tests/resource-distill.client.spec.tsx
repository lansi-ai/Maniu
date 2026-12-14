// @vitest-environment jsdom
/** T-457：AI 沉淀提示词、解析校验、直接入库与极简弹窗交互。 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RemoteResult, StreamFrame } from '@maniu/desktop/contract'
import { PROTOTYPE_TEMPLATES_STORAGE_KEY } from '../src/prototype/templates.ts'
import {
  parseResourceDistillOutput, saveDistilledResources, buildResourceDistillPrompt,
  runResourceDistillSteps, type DistillBridge, type ResourceDistillEvent, type ResourceDistillResume,
} from '../src/prototype/resource-distill.ts'
import { ResourceDistillModal } from '../src/pages/resource-distill-modal.tsx'
import { createResourceDistillStore, type DistillStepRunner } from '../src/state/resource-distill-store.ts'

const TOKENS = `:root {
  --bg-canvas: #f3f4f6;
  --bg-surface: #ffffff;
  --bg-subtle: #f1f3f7;
  --fg: #18181b;
  --fg-secondary: #3f3f46;
  --fg-muted: #71717a;
  --border: rgba(24, 24, 27, 0.10);
  --accent: #3b82f6;
  --accent-fg: #ffffff;
  --accent-soft: rgba(59, 130, 246, 0.12);
  --radius-card: 12px;
  --shadow-card: 0 10px 30px rgba(15, 23, 42, 0.12);
}
[data-theme="dark"] {
  --bg-canvas: #0f1014;
  --bg-surface: #181a20;
  --bg-subtle: #22252e;
  --fg: #f4f4f5;
  --fg-secondary: #d4d4d8;
  --fg-muted: #a1a1aa;
  --border: rgba(255, 255, 255, 0.10);
  --accent: #4f8cff;
  --accent-fg: #09090b;
  --accent-soft: rgba(79, 140, 255, 0.16);
  --radius-card: 14px;
  --shadow-card: 0 16px 36px rgba(0, 0, 0, 0.65);
}`

const LIBRARY = {
  name: '柔和卡片',
  summary: '柔和留白的卡片式设计系统',
  densityLabel: '适中',
  palette: ['#3b82f6', '#f3f4f6', '#18181b'],
  tokensCss: TOKENS,
}

const TEMPLATE = {
  name: '审批中心',
  summary: '移动端的待办与审批页面',
  category: 'productivity',
  portal: 'mobile',
  pages: [
    { pageName: '审批列表', portal: 'mobile', html: '<!doctype html><html><body style="background:var(--bg-surface)">待办</body></html>' },
  ],
}

function output(withStyle: boolean, withTemplate: boolean): string {
  const json = {
    ...(withStyle ? { library: LIBRARY } : {}),
    ...(withTemplate ? { template: TEMPLATE } : {}),
  }
  return `分析完成：\n\`\`\`json\n${JSON.stringify(json)}\n\`\`\``
}

describe('buildResourceDistillPrompt', () => {
  it('要求严格 JSON，并把令牌与离线 HTML 约束写进提示词', () => {
    const prompt = buildResourceDistillPrompt(
      { style: true, template: true },
      [{ relativePath: 'tailwind.config.ts', content: 'export default {}' }],
      true,
      '希望更紧凑',
    )
    expect(prompt).toContain('严格 JSON')
    expect(prompt).toContain('--bg-canvas')
    expect(prompt).toContain('[data-theme="dark"]')
    expect(prompt).toContain('离线可运行')
    expect(prompt).toContain('tailwind.config.ts')
    expect(prompt).toContain('希望更紧凑')
    expect(prompt).toContain('不要照搬后端接口')
    expect(prompt).toContain('脱敏演示数据')
  })

  it('单轮限定只要求 library 或 template 对象', () => {
    const style = buildResourceDistillPrompt(
      { style: true, template: true }, [], false, undefined, 'style',
    )
    expect(style).toContain('本轮只输出 library 对象')
    expect(style).not.toContain('本轮只输出 template 对象')
    const template = buildResourceDistillPrompt(
      { style: true, template: true }, [], false, undefined, 'template',
    )
    expect(template).toContain('本轮只输出 template 对象')
  })
})

describe('parseResourceDistillOutput', () => {
  it('分别解析 style 与 template 输出', () => {
    const style = parseResourceDistillOutput(output(true, false), { style: true, template: false })
    expect(style.ok).toBe(true)
    if (style.ok) {
      expect(style.value.style?.name).toBe('柔和卡片')
      expect(style.value.template).toBeUndefined()
    }
    const template = parseResourceDistillOutput(output(false, true), { style: false, template: true })
    expect(template.ok).toBe(true)
    if (template.ok) {
      expect(template.value.template?.pages[0]?.portal).toBe('mobile')
      expect(template.value.style).toBeUndefined()
    }
  })

  it('两个目标都选时一次解析出两段结构', () => {
    const parsed = parseResourceDistillOutput(output(true, true), { style: true, template: true })
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.value.style?.palette).toHaveLength(3)
      expect(parsed.value.template?.name).toBe('审批中心')
    }
  })

  it('非法 JSON、缺失对象、非法色值与令牌不全都给出可读原因', () => {
    const broken = parseResourceDistillOutput('```json\n{broken\n```', { style: true, template: false })
    expect(broken.ok).toBe(false)
    if (!broken.ok) expect(broken.reason).toContain('JSON 解析失败')

    const missing = parseResourceDistillOutput(output(true, false), { style: true, template: true })
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.reason).toContain('template')

    const badColor = parseResourceDistillOutput(output(true, false).replace('#3b82f6', 'blue'), { style: true, template: false })
    expect(badColor.ok).toBe(false)
    if (!badColor.ok) expect(badColor.reason).toContain('色值')

    const noDark = parseResourceDistillOutput(output(true, false).replace('--fg: #f4f4f5', '--text: #f4f4f5'), { style: true, template: false })
    expect(noDark.ok).toBe(false)
    if (!noDark.ok) expect(noDark.reason).toContain('--fg')
  })
})

describe('saveDistilledResources', () => {
  it('直接写入本机素材与模板，且新模板绑定新建 libraryId', () => {
    localStorage.clear()
    const parsed = parseResourceDistillOutput(output(true, true), { style: true, template: true })
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    const result = saveDistilledResources(parsed.value, { style: true, template: true })
    expect(result.libraryId).not.toBeNull()
    expect(result.templateId).not.toBeNull()
    const templates = JSON.parse(localStorage.getItem(PROTOTYPE_TEMPLATES_STORAGE_KEY) ?? '[]') as { libraryId: string }[]
    expect(templates.at(-1)?.libraryId).toBe(result.libraryId)
  })
})

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true })
  localStorage.clear()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
  localStorage.clear()
  vi.useRealTimers()
})

async function press(node: Element | null): Promise<void> {
  expect(node).not.toBeNull()
  await act(async () => {
    ;(node as HTMLElement).click()
  })
}

function modal(): HTMLElement | null {
  return document.querySelector('[data-testid="resource-distill-modal"]')
}

describe('ResourceDistillModal', () => {
  it('默认素材与模板全选，至少保留一项', async () => {
    await act(async () => {
      root.render(<ResourceDistillModal onClose={vi.fn()} onSaved={vi.fn()} />)
    })
    const style = modal()?.querySelector('[data-testid="resource-distill-target-style"]')
    const template = modal()?.querySelector('[data-testid="resource-distill-target-template"]')
    expect(style?.getAttribute('aria-pressed')).toBe('true')
    expect(template?.getAttribute('aria-pressed')).toBe('true')
    await press(style ?? null)
    expect(style?.getAttribute('aria-pressed')).toBe('false')
    await press(template ?? null)
    expect(template?.getAttribute('aria-pressed')).toBe('true')
    await press(style ?? null)
    expect(style?.getAttribute('aria-pressed')).toBe('true')
  })

  it('上传材料后点沉淀并保存直接入库、回执并关弹窗', async () => {
    const onClose = vi.fn()
    const onSaved = vi.fn()
    const scanned = {
      dirName: 'demo',
      files: [{ relativePath: 'src/Home.tsx', content: 'export default null' }],
      skippedCount: 0,
    }
    const distill = vi.fn(async (request: {
      readonly targets: { readonly style: boolean; readonly template: boolean }
    }) => {
      const parsed = parseResourceDistillOutput(output(true, true), request.targets)
      if (!parsed.ok) throw new Error(parsed.reason)
      return saveDistilledResources(parsed.value, request.targets)
    })

    await act(async () => {
      root.render(
        <ResourceDistillModal
          onClose={onClose} onSaved={onSaved}
          pickCodeDir={async () => scanned} distill={distill}
        />,
      )
    })
    expect(modal()?.querySelector('[data-testid="resource-distill-save"]')?.hasAttribute('disabled')).toBe(true)
    await press(modal()?.querySelector('[data-testid="resource-distill-pick-code"]') ?? null)
    const dirChip = modal()?.querySelector('[data-testid="resource-distill-dir-chip"]')
    expect(dirChip?.textContent).toContain('demo')
    expect(dirChip?.textContent).toContain('1 个文件')
    await press(modal()?.querySelector('[data-testid="resource-distill-save"]') ?? null)

    expect(distill).toHaveBeenCalledTimes(1)
    expect(onSaved).toHaveBeenCalledTimes(1)
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({
      libraryId: expect.any(String), templateId: expect.any(String),
    }))
    // 保存后弹窗不关，原地切到进度卡；完成并查看才收尾关窗。
    expect(modal()?.querySelector('[data-testid="resource-distill-progress"]')).not.toBeNull()
    expect(onClose).not.toHaveBeenCalled()
    await press(modal()?.querySelector('[data-testid="resource-distill-finish"]') ?? null)
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

/** 记录提示词与调用的宿主桥替身；每轮提示后喂一段流并结束。 */
function fakeHost(replies: readonly string[], afterPrompt?: () => void): {
  readonly bridge: DistillBridge
  readonly prompts: readonly { readonly sessionId: string; readonly content: string }[]
  readonly calls: readonly { readonly method: string; readonly args: object }[]
} {
  const prompts: { readonly sessionId: string; readonly content: string }[] = []
  const calls: { readonly method: string; readonly args: object }[] = []
  const listeners: ((streamId: string, frame: StreamFrame) => void)[] = []
  let promptIndex = 0
  const bridge: DistillBridge = {
    call: async (namespace: string, method: string, args: object): Promise<RemoteResult> => {
      calls.push({ method, args })
      if (namespace === 'session' && method === 'create') {
        return { ok: true, value: { sessionId: 'session-distill-test' } }
      }
      if (namespace === 'session' && method === 'events') {
        return {
          ok: true,
          value: {
            records: [{
              type: 'event',
              event: { type: 'assistant/message', data: { message: { content: replies[promptIndex - 1] ?? '' } } },
            }],
          },
        }
      }
      if (namespace === 'session' && method === 'prompt') {
        const request = (args as { request: { sessionId: string; content: string } }).request
        prompts.push({ sessionId: request.sessionId, content: JSON.stringify(request.content) })
        promptIndex += 1
        const chunk = replies[promptIndex - 1] ?? ''
        queueMicrotask(() => {
          afterPrompt?.()
          for (const listener of [...listeners]) {
            listener('stream-1', {
              kind: 'item',
              value: { type: 'assistant-stream', frame: { type: 'chunk', chunk } },
            })
            listener('stream-1', {
              kind: 'item',
              value: { type: 'assistant-stream', frame: { type: 'end', outcome: { kind: 'committed' } } },
            })
          }
        })
      }
      return { ok: true, value: {} }
    },
    openStream: async () => 'stream-1',
    onStreamFrame: (listener) => {
      listeners.push(listener)
      return () => { /* 测试替身不维护订阅表 */ }
    },
    cancelStream: async () => {},
  }
  return { bridge, prompts, calls }
}

describe('runResourceDistillSteps', () => {
  const codeFiles = [{ relativePath: 'tailwind.config.ts', content: 'export default {}' }]

  it('只建一次会话，两轮复用上下文，逐轮落盘并上报字数', async () => {
    localStorage.clear()
    const host = fakeHost([output(true, false), output(false, true)])
    const events: ResourceDistillEvent[] = []
    const created: string[] = []
    const result = await runResourceDistillSteps(
      { targets: { style: true, template: true }, codeFiles, images: [] },
      {
        bridge: host.bridge,
        sourceLabel: '直销系统-V1.0.20',
        onSessionCreated: (id) => { created.push(id) },
        onEvent: (event) => { events.push(event) },
      },
    )

    expect(created).toEqual(['session-distill-test'])
    expect(host.calls.filter(call => call.method === 'create')).toHaveLength(1)
    expect(host.prompts).toHaveLength(2)
    expect(host.prompts[0]?.content).toContain('tailwind.config.ts')
    expect(host.prompts[1]?.content).not.toContain('tailwind.config.ts')
    expect(host.prompts[1]?.content).toContain('本轮只输出 template 对象')
    const rename = host.calls.find(call => call.method === 'rename')?.args as { request: { title: string } }
    expect(rename.request.title).toBe('工具任务 · 沉淀 · 直销系统-V1.0.20')
    expect(result.libraryId).not.toBeNull()
    expect(result.templateId).not.toBeNull()
    const templates = JSON.parse(localStorage.getItem(PROTOTYPE_TEMPLATES_STORAGE_KEY) ?? '[]') as { libraryId: string }[]
    expect(templates.at(-1)?.libraryId).toBe(result.libraryId)
    expect(events.filter(event => event.type === 'stream')).toHaveLength(2)
    expect(events.filter((event): event is Extract<ResourceDistillEvent, { type: 'step' }> => event.type === 'step' && event.status === 'done').map(event => event.step))
      .toContain('style')
  })

  it('只选模板时第一轮直接带材料', async () => {
    localStorage.clear()
    const host = fakeHost([output(false, true)])
    const result = await runResourceDistillSteps(
      { targets: { style: false, template: true }, codeFiles, images: [] },
      { bridge: host.bridge, sourceLabel: 'demo' },
    )
    expect(host.prompts).toHaveLength(1)
    expect(host.prompts[0]?.content).toContain('tailwind.config.ts')
    expect(result.libraryId).toBeNull()
    expect(result.templateId).not.toBeNull()
  })

  it('断点重试复用会话与已保存素材，只续跑模板轮', async () => {
    localStorage.clear()
    const host = fakeHost([output(false, true)])
    const resume: ResourceDistillResume = { sessionId: 'session-existing', libraryId: 'lib-existing' }
    await runResourceDistillSteps(
      { targets: { style: true, template: true }, codeFiles, images: [] },
      { bridge: host.bridge, resume },
    )
    expect(host.calls.filter(call => call.method === 'create')).toHaveLength(0)
    expect(host.prompts).toHaveLength(1)
    expect(host.prompts[0]?.sessionId).toBe('session-existing')
  })

  it('取消时跟随流停掉并通知会话 abort', async () => {
    const controller = new AbortController()
    const host = fakeHost([output(true, false)], () => { controller.abort() })
    await expect(runResourceDistillSteps(
      { targets: { style: true, template: false }, codeFiles, images: [] },
      { bridge: host.bridge, signal: controller.signal },
    )).rejects.toThrow()
    expect(controller.signal.aborted).toBe(true)
    expect(host.calls.some(call => call.method === 'abort')).toBe(true)
  })
})

describe('resource distill store', () => {
  it('计时、失败快照与断点重试都由 store 内维护', async () => {
    vi.useFakeTimers()
    localStorage.clear()
    const store = createResourceDistillStore()
    let attempt = 0
    let seenResume: ResourceDistillResume | undefined
    const run: DistillStepRunner = async (args) => {
      attempt += 1
      seenResume = args.resume
      args.onEvent({ type: 'session', sessionId: 'session-store' })
      args.onEvent({ type: 'saved', libraryId: 'lib-1', templateId: null })
      if (attempt === 1) {
        args.onEvent({ type: 'step', step: 'scan', status: 'done' })
        args.onEvent({ type: 'step', step: 'style', status: 'done' })
        args.onEvent({ type: 'failure', step: 'template', message: 'timeout' })
        throw new Error('timeout')
      }
      args.onEvent({ type: 'step', step: 'template', status: 'done' })
      return { sessionId: 'session-store', libraryId: 'lib-1', templateId: 'tpl-1' }
    }

    await store.getState().start({
      sourceLabel: 'demo',
      request: { targets: { style: true, template: true }, codeFiles: [], images: [] },
      run,
      describe: event => event.type,
    })
    vi.advanceTimersByTime(1000)
    expect(store.getState().elapsedSeconds).toBe(1)
    expect(store.getState().steps.find(step => step.id === 'template')?.status).toBe('error')
    expect(store.getState().sessionId).toBe('session-store')
    expect(store.getState().savedResult?.libraryId).toBe('lib-1')

    await store.getState().retryFailed()
    expect(seenResume?.sessionId).toBe('session-store')
    expect(seenResume?.libraryId).toBe('lib-1')
    expect(seenResume?.completed).toEqual(['scan', 'style'])
    expect(store.getState().unreadFailure).toBe(false)
    await Promise.resolve()
    expect(store.getState().steps.find(step => step.id === 'template')?.status).toBe('done')
    expect(store.getState().savedResult?.templateId).toBe('tpl-1')
    store.getState().finishAndReset()
    expect(store.getState().steps).toHaveLength(0)
  })
})
