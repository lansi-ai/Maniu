// @vitest-environment jsdom
/** T-457：AI 沉淀提示词、解析校验、直接入库与极简弹窗交互。 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PROTOTYPE_TEMPLATES_STORAGE_KEY } from '../src/prototype/templates.ts'
import { parseResourceDistillOutput, saveDistilledResources, buildResourceDistillPrompt } from '../src/prototype/resource-distill.ts'
import { ResourceDistillModal } from '../src/pages/resource-distill-modal.tsx'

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
    expect(modal()?.querySelector('[data-testid="resource-distill-chip"]')?.textContent).toContain('src/Home.tsx')
    await press(modal()?.querySelector('[data-testid="resource-distill-save"]') ?? null)

    expect(distill).toHaveBeenCalledTimes(1)
    expect(onSaved).toHaveBeenCalledTimes(1)
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({
      libraryId: expect.any(String), templateId: expect.any(String),
    }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
