// @vitest-environment jsdom
/** 项目模板向导、体验模式持久化与省心工作台运行卡。 */
import { act } from 'react'
import type { JSX } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { translate, type Translate } from '../src/locale.ts'
import {
  EasyWorkbench, EXPERIENCE_MODE_KEY, readExperienceMode, useExperienceMode, writeExperienceMode,
} from '../src/pages/easy-workbench.tsx'
import { ProjectsPage } from '../src/pages/projects.tsx'
import { SaveProjectTemplateModal } from '../src/pages/save-project-template-modal.tsx'
import type { StarterCreatedProject } from '../src/pages/project-starter-modal.tsx'
import type { RemoteResult } from '../src/contract.ts'
import type { RequirementDocRow } from '../src/spec/rows.ts'
import type { ProjectScope } from '../src/workspace/use-workspaces.ts'

const zh: Translate = (key, params) => translate('zh', key, params)

let container: HTMLDivElement
let root: Root

const PROJECT: ProjectScope = {
  workspaceId: 'w1',
  path: 'E:/projects/mall',
  title: '零售预览',
  scopeSessionId: 's1',
}

const ROW: RequirementDocRow = {
  id: 'REQ-01',
  title: '商品与订单',
  text: '# 商品与订单',
  state: 'draft',
  options: [],
  versions: [],
  reviews: [],
}

function meta(
  id: string,
  name: string,
  category: 'retail' | 'booking' | 'crm' | 'community' | 'kanban' | 'custom',
  portal: 'dual' | 'mobile' | 'desktop',
  libraryId: string,
  builtin = true,
): Record<string, unknown> {
  return {
    id,
    name,
    category,
    portal,
    libraryId,
    summary: `${name} 的一句话定位`,
    modules: ['模块一', '模块二', '模块三'],
    builtin,
    updatedAt: '2026-12-01T00:00:00.000Z',
  }
}

const TEMPLATES = [
  meta('retail', '轻零售商城', 'retail', 'dual', 'soft-card'),
  meta('booking', '门店预约核销', 'booking', 'dual', 'modern-glass'),
  meta('crm', '客户与工单 CRM', 'crm', 'desktop', 'crisp-compact'),
  meta('community', '知识专栏社区', 'community', 'mobile', 'minimal-linear'),
  meta('kanban', '任务与记账看板', 'kanban', 'desktop', 'modern-glass'),
  meta('mine-asset', '资产领用', 'crm', 'desktop', 'modern-glass', false),
]

async function flush(): Promise<void> {
  for (let index = 0; index < 8; index += 1) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  }
}

async function press(node: Element | null): Promise<void> {
  expect(node).not.toBeNull()
  await act(async () => {
    ;(node as HTMLElement).click()
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  await flush()
}

async function setInput(node: HTMLInputElement | HTMLTextAreaElement | null, value: string): Promise<void> {
  expect(node).not.toBeNull()
  await act(async () => {
    const proto = node instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    // oxlint-disable-next-line typescript/unbound-method -- 原生 value setter 必须通过 call 绑定当前表单元素。
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
    setter?.call(node, value)
    node?.dispatchEvent(new Event('input', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  await flush()
}

beforeEach(() => {
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true })
  Object.defineProperty(globalThis, 'CSS', {
    configurable: true,
    value: { escape: (value: string) => value.replace(/[^\w-]/g, '\\$&') },
  })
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
  localStorage.clear()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
  localStorage.clear()
  Reflect.deleteProperty(window, 'lcoder')
})

describe('项目模板向导', () => {
  it('筛选模板、切换皮肤并按创建参数回传目录和皮肤', async () => {
    const projectCalls: { readonly namespace: string; readonly method: string; readonly args: unknown }[] = []
    const call = vi.fn(async (namespace: string, method: string, args: unknown): Promise<RemoteResult> => {
      projectCalls.push({ namespace, method, args })
      if (namespace === 'projectTemplates' && method === 'list') {
        return { ok: true, value: { templates: TEMPLATES } }
      }
      if (namespace === 'projectTemplates' && method === 'createProject') {
        return {
          ok: true,
          value: {
            templateId: 'booking',
            targetDir: 'E:/new-app',
            requirementPath: '.spec/requirements/REQ-01.md',
            designSystemDir: '.spec/design-system',
            files: ['server.mjs', 'public/index.html'],
          },
        }
      }
      return { ok: true, value: {} }
    })
    const pick = vi.fn(async (): Promise<string | null> => 'E:/new-app')
    Object.defineProperty(window, 'lcoder', { configurable: true, value: { call, pickDirectory: pick } })
    const onProjectCreated = vi.fn(async (_created: StarterCreatedProject) => ({ ok: true as const }))

    await act(async () => {
      root.render(
        <ProjectsPage
          items={[]}
          current={null}
          error={null}
          t={zh}
          onSelect={() => {}}
          onOpened={() => {}}
          onProjectCreated={onProjectCreated}
        />,
      )
    })
    await flush()

    await press(container.querySelector('[data-testid="project-template-new"]'))
    expect(document.body.querySelector('[data-testid="project-starter-modal"]')).not.toBeNull()
    expect(document.body.querySelectorAll('[data-testid^="starter-card-"]')).toHaveLength(6)

    await press(document.body.querySelector('[data-testid="starter-cat-retail"]'))
    expect(document.body.querySelectorAll('[data-testid^="starter-card-"]')).toHaveLength(1)
    await press(document.body.querySelector('[data-testid="starter-cat-all"]'))

    await press(document.body.querySelector('[data-testid="starter-card-booking"]'))
    await press(document.body.querySelector('[data-testid="starter-skin-soft-card"]'))
    await press(document.body.querySelector('[data-testid="starter-pick-dir"]'))
    await setInput(document.body.querySelector<HTMLInputElement>('[data-testid="starter-project-name"]'), '预约新店')
    await setInput(document.body.querySelector<HTMLTextAreaElement>('[data-testid="starter-custom-note"]'), '保留核销码')

    await press(document.body.querySelector('[data-testid="starter-create"]'))
    const createCall = projectCalls.find(entry => entry.method === 'createProject')
    expect(createCall).toBeDefined()
    expect(createCall?.args).toEqual({
      input: {
        templateId: 'booking',
        projectName: '预约新店',
        targetDir: 'E:/new-app',
        customNote: '保留核销码',
      },
    })
    expect(onProjectCreated).toHaveBeenCalledWith({
      targetDir: 'E:/new-app',
      templateId: 'booking',
      libraryId: 'soft-card',
    })
  })

  it('空白项目页保留打开已有目录入口', async () => {
    const call = vi.fn(async (): Promise<RemoteResult> => ({
      ok: true,
      value: { templates: TEMPLATES },
    }))
    const pick = vi.fn(async (): Promise<string | null> => null)
    Object.defineProperty(window, 'lcoder', { configurable: true, value: { call, pickDirectory: pick } })
    await act(async () => {
      root.render(<ProjectsPage items={[]} current={null} error={null} t={zh} onSelect={() => {}} onOpened={() => {}} />)
    })
    await flush()
    await press(container.querySelector('[data-testid="project-template-new"]'))
    await press(document.body.querySelector('[data-testid="starter-tab-blank"]'))
    expect(document.body.querySelector('[data-testid="starter-blank"]')).not.toBeNull()
    await press(document.body.querySelector('[data-testid="starter-open-existing"]'))
    expect(pick).toHaveBeenCalledTimes(1)
  })
})

describe('体验模式持久化', () => {
  it('默认专业模式，切到省心后写入 localStorage', () => {
    expect(readExperienceMode()).toBe('pro')
    writeExperienceMode('easy')
    expect(localStorage.getItem(EXPERIENCE_MODE_KEY)).toBe('easy')
    expect(readExperienceMode()).toBe('easy')
    writeExperienceMode('pro')
    expect(readExperienceMode()).toBe('pro')
  })

  it('useExperienceMode 在组件内切换并持久化', async () => {
    function Harness(): JSX.Element {
      const mode = useExperienceMode()
      return (
        <button
          type="button"
          data-testid="mode-toggle"
          onClick={() => { mode.setMode(mode.mode === 'easy' ? 'pro' : 'easy') }}
        >
          {mode.mode}
        </button>
      )
    }
    await act(async () => { root.render(<Harness />) })
    await flush()
    expect(container.querySelector('[data-testid="mode-toggle"]')?.textContent).toBe('pro')
    await press(container.querySelector('[data-testid="mode-toggle"]'))
    expect(localStorage.getItem(EXPERIENCE_MODE_KEY)).toBe('easy')
    expect(container.querySelector('[data-testid="mode-toggle"]')?.textContent).toBe('easy')
  })
})

describe('省心工作台运行卡', () => {
  it('挂载拉一次状态，启动后显示本地地址，停止后回到未运行', async () => {
    const actions: string[] = []
    const call = vi.fn(async (_namespace: string, method: string, args: object): Promise<RemoteResult> => {
      if (method !== 'devServer') return { ok: true, value: {} }
      const input = (args as { readonly input?: { readonly action?: unknown } }).input
      const action = typeof input?.action === 'string' ? input.action : 'status'
      actions.push(action)
      if (action === 'start') {
        return {
          ok: true,
          value: {
            running: true,
            workspacePath: PROJECT.path,
            url: 'http://127.0.0.1:5123',
            port: 5123,
          },
        }
      }
      return { ok: true, value: { running: false, workspacePath: PROJECT.path } }
    })
    Object.defineProperty(window, 'lcoder', { configurable: true, value: { call } })

    await act(async () => {
      root.render(
        <EasyWorkbench
          t={zh}
          project={PROJECT}
          requirements={[ROW]}
          mode="easy"
          onModeChange={() => {}}
          onOpenChat={() => {}}
          onOpenPrototype={() => {}}
          onSaveTemplate={() => {}}
          call={call}
        />,
      )
    })
    await flush()

    expect(container.querySelector('[data-testid="easy-run-toggle"]')?.textContent).toContain(zh('easy.runStart'))
    expect(container.querySelector('[data-testid="easy-card-run"]')?.textContent).toContain(zh('easy.runStopped'))

    await press(container.querySelector('[data-testid="easy-run-toggle"]'))
    expect(container.querySelector('[data-testid="easy-run-address"]')?.textContent).toBe('http://127.0.0.1:5123')
    expect(container.querySelector('[data-testid="easy-run-toggle"]')?.textContent).toContain(zh('easy.runStop'))

    await press(container.querySelector('[data-testid="easy-run-toggle"]'))
    expect(container.querySelector('[data-testid="easy-run-address"]')).toBeNull()
    expect(container.querySelector('[data-testid="easy-run-toggle"]')?.textContent).toContain(zh('easy.runStart'))
    expect(call).toHaveBeenCalledWith('projectTemplates', 'devServer', {
      input: { workspacePath: PROJECT.path, action: 'status' },
    })
  })
})

describe('存为项目模板', () => {
  it('取消勾选时按项排除需求、设计系统与种子数据', async () => {
    const calls: { readonly method: string; readonly args: unknown }[] = []
    const call = vi.fn(async (namespace: string, method: string, args: unknown) => {
      calls.push({ method, args })
      if (namespace !== 'projectTemplates') return { ok: false as const, error: { code: 'x', message: 'y' } }
      return {
        ok: true as const,
        value: {
          template: meta('mine-asset', '资产领用', 'custom', 'desktop', 'modern-glass', false),
          fileCount: 4,
          skipped: [],
        },
      }
    })
    await act(async () => {
      root.render(
        <SaveProjectTemplateModal
          t={zh}
          isOpen
          onOpenChange={() => {}}
          workspacePath="E:/projects/mall"
          defaultName="零售预览"
          onSaved={() => {}}
          call={call}
        />,
      )
    })
    await flush()

    for (const id of ['save-template-include-requirements', 'save-template-include-design', 'save-template-include-seed']) {
      const box = document.querySelector<HTMLInputElement>(`[data-testid="${id}"]`)
      expect(box?.checked).toBe(true)
      await press(box)
    }
    await press(document.querySelector('[data-testid="save-template-submit"]'))

    expect(calls).toHaveLength(1)
    expect(calls[0]?.args).toMatchObject({
      input: {
        workspacePath: 'E:/projects/mall',
        includeRequirements: false,
        includeDesignSystem: false,
        includeSeedData: false,
      },
    })
  })
})
