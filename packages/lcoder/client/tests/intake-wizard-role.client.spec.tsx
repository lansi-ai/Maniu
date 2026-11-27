// @vitest-environment jsdom
/** 立项向导的角色名片、档位切换与准入阻塞：不再展示人设段落与内部指令预览。 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IntakeWizard, type IntakeDocumentPayload } from '../src/pages/intake-wizard.tsx'
import type { SpecProjection } from '../src/spec/load.ts'
import type { ProjectScope } from '../src/workspace/use-workspaces.ts'

const PROJECT: ProjectScope = {
  workspaceId: 'workspace-1',
  path: 'E:/repo',
  title: 'Repo',
  scopeSessionId: 'session-scope',
}

const EMPTY: SpecProjection = {
  tasks: [],
  rules: [],
  contracts: [],
  proposals: [],
  requirements: [],
  groups: [],
  roles: [],
  project: null,
  secrets: {},
  automation: null,
  agents: null,
  problems: [],
}

const WITH_REQUIREMENT: SpecProjection = {
  ...EMPTY,
  requirements: [{ id: 'REQ-01', text: '正文', title: '探针需求', state: 'confirmed', options: [], versions: [], reviews: [] }],
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true })
  // HeroUI Modal 的 react-aria 依赖在 jsdom 里调用 CSS.escape，需补最小实现。
  Object.defineProperty(globalThis, 'CSS', { configurable: true, value: { escape: (value: string) => value.replace(/[^\w-]/g, '\\$&') } })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
  Reflect.deleteProperty(window, 'lcoder')
})

function stub(answer: unknown): ReturnType<typeof vi.fn> {
  const call = vi.fn(async () => answer)
  Object.defineProperty(window, 'lcoder', { configurable: true, value: { call } })
  return call
}

async function render(props: {
  readonly projection?: SpecProjection
  readonly onClose?: () => void
  readonly onStart?: (prompt: string) => Promise<{ readonly ok: boolean; readonly message: string }>
  readonly onImportDocument?: (
    payload: IntakeDocumentPayload,
  ) => Promise<{ readonly ok: boolean; readonly message: string; readonly requirementId?: string }>
} = {}): Promise<void> {
  await act(async () => {
    root.render(
      <IntakeWizard
        isOpen
        project={PROJECT}
        projection={props.projection ?? EMPTY}
        result={null}
        onClearResult={() => {}}
        onClose={props.onClose ?? (() => {})}
        onStart={props.onStart ?? (async () => ({ ok: true, message: 'ok' }))}
        {...(props.onImportDocument === undefined ? {} : { onImportDocument: props.onImportDocument })}
        onOpenRequirement={() => {}}
        onReload={() => {}}
      />,
    )
    await new Promise(resolve => setTimeout(resolve, 0))
  })
}

function element(testId: string): Element | null {
  // HeroUI Modal 通过 React Aria Portal 挂到 document.body，不能只查挂载容器。
  return document.querySelector(`[data-testid="${testId}"]`)
}

/** 在想法输入框里输入一句话，触发 React 的受控更新。 */
function typeIdea(value: string): void {
  const node = element('intake-idea-input') as HTMLTextAreaElement
  expect(node).not.toBeNull()
  // oxlint-disable-next-line typescript/unbound-method -- 原生 value setter 要用 call 绑定到该输入框。
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set
  setter?.call(node, value)
  node.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('立项向导的角色名片', () => {
  it('显示具体人名与人才库名册里的显示名，去掉创建者小字', async () => {
    const call = stub({ ok: true, value: { presets: [{ id: 'maniu-intake', name: '产品需求分析', isDefault: false }] } })
    await render()
    expect(call).toHaveBeenCalledWith('agentPresets', 'list', {})
    const role = element('intake-role')
    expect(role?.textContent).toContain('子墨')
    expect(role?.textContent).toContain('产品需求分析')
    expect(role?.textContent).not.toContain('慢牛 Maniu')
    expect(role?.textContent?.match(/产品需求分析/g)?.length).toBe(1)
    expect(element('intake-persona-section')).toBeNull()
    expect(element('intake-persona')).toBeNull()
    expect(document.body.textContent).not.toContain('角色人设')
  })

  it('名册读不到时回退词典里的角色名，仍显示具体人名', async () => {
    stub({ ok: false, error: { code: 'lcoder/host-not-ready', message: '宿主尚未就绪' } })
    await render()
    expect(element('intake-role')?.textContent).toContain('子墨')
    expect(element('intake-role')?.textContent).toContain('需求分析师')
    expect(element('intake-role')?.textContent).not.toContain('慢牛 Maniu')
  })
})

describe('非空项目的立项阻塞', () => {
  it('已有需求时不给开始按钮，显示阻塞提示与回列表入口', async () => {
    stub({ ok: true, value: { presets: [] } })
    const onClose = vi.fn()
    await render({ projection: WITH_REQUIREMENT, onClose })
    expect(element('intake-blocked')?.textContent).toContain('只对空项目开放')
    expect(element('intake-start')).toBeNull()
    expect(element('intake-prompt')).toBeNull()
    expect(element('intake-idea-section')).toBeNull()
    act(() => { (element('intake-blocked-open') as HTMLElement).click() })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('居中 Modal 的关闭入口', () => {
  it('关闭按钮经 overlay 状态回调通知父级收起', async () => {
    stub({ ok: true, value: { presets: [] } })
    const onClose = vi.fn()
    await render({ onClose })
    expect(element('intake-wizard')).not.toBeNull()
    expect(element('intake-close')).not.toBeNull()
    act(() => { (element('intake-close') as HTMLElement).click() })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('内部指令预览已移除', () => {
  it('不再渲染折叠区与内部指令正文', async () => {
    stub({ ok: true, value: { presets: [] } })
    await render()
    expect(element('intake-prompt-details')).toBeNull()
    expect(element('intake-prompt')).toBeNull()
    expect(document.body.textContent).not.toContain('指令预览')
  })
})

describe('档位切换与立项发送', () => {
  it('默认全新项目档：想法未填时开始禁用，填一句后解锁并把想法送进提示词', async () => {
    stub({ ok: true, value: { presets: [] } })
    let sent = ''
    const onStart = vi.fn(async (prompt: string) => {
      sent = prompt
      return { ok: true, message: 'ok' }
    })
    await render({ onStart })
    expect((element('intake-mode-fresh') as HTMLElement).getAttribute('aria-checked')).toBe('true')
    expect((element('intake-mode-onboarding') as HTMLElement).getAttribute('aria-checked')).toBe('false')
    expect(element('intake-idea-section')).not.toBeNull()
    expect(element('intake-idea-input')).not.toBeNull()
    expect((element('intake-start') as HTMLButtonElement).disabled).toBe(true)
    act(() => { (element('intake-start') as HTMLElement).click() })
    expect(onStart).not.toHaveBeenCalled()
    act(() => { typeIdea('做一个团队人员名单维护工具') })
    expect((element('intake-start') as HTMLButtonElement).disabled).toBe(false)
    act(() => { (element('intake-start') as HTMLElement).click() })
    expect(onStart).toHaveBeenCalledTimes(1)
    expect(sent).toContain('全新项目立项：')
    expect(sent).toContain('做一个团队人员名单维护工具')
  })

  it('切到已有资料档后想法可选填，点开始立项发送已有资料提示词', async () => {
    stub({ ok: true, value: { presets: [] } })
    let sent = ''
    const onStart = vi.fn(async (prompt: string) => {
      sent = prompt
      return { ok: true, message: 'ok' }
    })
    await render({ onStart })
    act(() => { (element('intake-mode-onboarding') as HTMLElement).click() })
    expect((element('intake-mode-onboarding') as HTMLElement).getAttribute('aria-checked')).toBe('true')
    expect((element('intake-mode-fresh') as HTMLElement).getAttribute('aria-checked')).toBe('false')
    expect(element('intake-idea-section')).toBeNull()
    expect((element('intake-start') as HTMLButtonElement).disabled).toBe(false)
    act(() => { (element('intake-start') as HTMLElement).click() })
    expect(onStart).toHaveBeenCalledTimes(1)
    expect(sent).toContain('已有资料立项：')
  })
})

async function selectDocFiles(files: readonly File[]): Promise<void> {
  const input = element('intake-doc-file-input') as HTMLInputElement
  expect(input).not.toBeNull()
  Object.defineProperty(input, 'files', { configurable: true, value: files })
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 0))
  })
}

describe('全新项目上传需求文档', () => {
  it('切到上传需求文档后隐藏想法输入，未选文件前禁用开始按钮', async () => {
    stub({ ok: true, value: { presets: [] } })
    const onImportDocument = vi.fn(async () => ({ ok: true, message: 'ok', requirementId: 'REQ-01' }))
    await render({ onImportDocument })

    act(() => { (element('intake-source-document') as HTMLElement).click() })
    expect(element('intake-idea-section')).toBeNull()
    expect(element('intake-doc-section')).not.toBeNull()
    expect(element('intake-doc-dropzone')).not.toBeNull()
    expect((element('intake-start') as HTMLButtonElement).disabled).toBe(true)
  })

  it('支持多选需求文档与图片附件，自动提取标题并提交完整载荷', async () => {
    stub({ ok: true, value: { presets: [] } })
    let received: IntakeDocumentPayload | undefined
    const onImportDocument = vi.fn(async (payload: IntakeDocumentPayload) => {
      received = payload
      return { ok: true, message: 'ok', requirementId: 'REQ-01' }
    })
    await render({ onImportDocument })

    act(() => { (element('intake-source-document') as HTMLElement).click() })
    const docFile = new File(['# 订单风控中心\n\n支持规则配置。'], 'risk.md', { type: 'text/markdown' })
    const imgFile = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'home.png', { type: 'image/png' })
    await selectDocFiles([docFile, imgFile])

    expect(element('intake-doc-file')).not.toBeNull()
    expect(document.querySelectorAll('[data-testid="intake-doc-item"]').length).toBe(2)
    expect((element('intake-doc-title') as HTMLInputElement).value).toBe('订单风控中心')
    expect((element('intake-start') as HTMLButtonElement).disabled).toBe(false)

    await act(async () => {
      ;(element('intake-start') as HTMLElement).click()
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    expect(onImportDocument).toHaveBeenCalledTimes(1)
    expect(received).toEqual({
      title: '订单风控中心',
      documents: [{ name: 'risk.md', content: '# 订单风控中心\n\n支持规则配置。' }],
      attachments: [{ name: 'home.png', mediaType: 'image/png', dataBase64: 'iVBORw==' }],
    })
  })

  it('空文本文档给出错误提示并保持按钮禁用，支持单条移除与清空', async () => {
    stub({ ok: true, value: { presets: [] } })
    const onImportDocument = vi.fn(async () => ({ ok: true, message: 'ok' }))
    await render({ onImportDocument })

    act(() => { (element('intake-source-document') as HTMLElement).click() })

    await selectDocFiles([new File(['   '], 'empty.md', { type: 'text/markdown' })])
    expect(element('intake-error')?.textContent).toContain('为空')
    expect((element('intake-start') as HTMLButtonElement).disabled).toBe(true)

    await selectDocFiles([
      new File(['# 需求一'], 'a.md', { type: 'text/markdown' }),
      new File(['# 需求二'], 'b.md', { type: 'text/markdown' }),
    ])
    expect(document.querySelectorAll('[data-testid="intake-doc-item"]').length).toBe(2)

    const removeButtons = document.querySelectorAll('[data-testid="intake-doc-item-remove"]')
    await act(async () => { (removeButtons[0] as HTMLElement).click() })
    expect(document.querySelectorAll('[data-testid="intake-doc-item"]').length).toBe(1)

    await act(async () => { (element('intake-doc-remove') as HTMLElement).click() })
    expect(element('intake-doc-dropzone')).not.toBeNull()
    expect((element('intake-start') as HTMLButtonElement).disabled).toBe(true)
  })
})
