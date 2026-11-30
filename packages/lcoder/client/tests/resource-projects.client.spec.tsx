// @vitest-environment jsdom
/** 资源库「项目」栏：筛选、创建、删除自建模板与刷新。 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { RemoteResult } from '../src/contract.ts'
import { translate, type Translate } from '../src/locale.ts'
import { PrototypeLibraryPage } from '../src/pages/prototype-library.tsx'
import type { TemplateCreatedProject } from '../src/pages/project-template-picker.tsx'

const zh: Translate = (key, params) => translate('zh', key, params)

let container: HTMLDivElement
let root: Root

function meta(
  id: string,
  name: string,
  category: 'retail' | 'booking' | 'crm' | 'community' | 'kanban',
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

describe('资源库项目栏', () => {
  it('筛选模板、按配置创建，并显示当前项目存为模板入口', async () => {
    const calls: { readonly method: string; readonly args: unknown }[] = []
    const call = vi.fn(async (namespace: string, method: string, args: unknown): Promise<RemoteResult> => {
      if (namespace !== 'projectTemplates') return { ok: true, value: {} }
      calls.push({ method, args })
      if (method === 'list') return { ok: true, value: { templates: TEMPLATES } }
      if (method === 'createProject') {
        return {
          ok: true,
          value: {
            templateId: 'booking',
            targetDir: 'E:/resource-new',
            requirementPath: '.spec/requirements/REQ-01.md',
            designSystemDir: '.spec/design-system',
            files: ['server.mjs'],
          },
        }
      }
      return { ok: true, value: { id: 'mine-asset', deleted: true } }
    })
    const pick = vi.fn(async (): Promise<string | null> => 'E:/resource-new')
    Object.defineProperty(window, 'lcoder', { configurable: true, value: { call, pickDirectory: pick } })
    const created = vi.fn(async (_input: TemplateCreatedProject) => ({ ok: true as const }))
    const saveCurrent = vi.fn()

    await act(async () => {
      root.render(
        <PrototypeLibraryPage
          t={zh}
          initialSection="projects"
          project={{ path: 'E:/current', title: '现有项目' }}
          onProjectCreated={created}
          onSaveCurrentProjectTemplate={saveCurrent}
        />,
      )
    })
    await flush()

    expect(container.querySelectorAll('[data-testid^="resource-project-card-"]')).toHaveLength(6)
    await press(container.querySelector('[data-testid="proto-lib-save-project-template"]'))
    expect(saveCurrent).toHaveBeenCalledTimes(1)

    await press(container.querySelector('[data-testid="resource-project-cat-retail"]'))
    expect(container.querySelectorAll('[data-testid^="resource-project-card-"]')).toHaveLength(1)

    await press(container.querySelector('[data-testid="resource-project-cat-all"]'))
    await press(container.querySelector('[data-testid="resource-project-card-booking"]'))
    await press(container.querySelector('[data-testid="resource-project-skin-soft-card"]'))
    await press(container.querySelector('[data-testid="resource-project-pick-dir"]'))
    await setInput(container.querySelector<HTMLInputElement>('[data-testid="resource-project-project-name"]'), '资源库新项目')
    await setInput(container.querySelector<HTMLTextAreaElement>('[data-testid="resource-project-custom-note"]'), '保留核销码')
    await press(container.querySelector('[data-testid="resource-project-create"]'))

    const createCall = calls.find(entry => entry.method === 'createProject')
    expect(createCall?.args).toEqual({
      input: {
        templateId: 'booking',
        projectName: '资源库新项目',
        targetDir: 'E:/resource-new',
        customNote: '保留核销码',
      },
    })
    expect(created).toHaveBeenCalledWith({
      targetDir: 'E:/resource-new',
      templateId: 'booking',
      libraryId: 'soft-card',
    })
  })

  it('自建模板可二次确认删除，刷新会重拉列表', async () => {
    const methods: string[] = []
    const call = vi.fn(async (namespace: string, method: string): Promise<RemoteResult> => {
      methods.push(`${namespace}/${method}`)
      if (method === 'list') return { ok: true, value: { templates: TEMPLATES } }
      if (method === 'deleteUserTemplate') return { ok: true, value: { id: 'mine-asset', deleted: true } }
      return { ok: true, value: {} }
    })
    Object.defineProperty(window, 'lcoder', { configurable: true, value: { call, pickDirectory: async () => null } })

    await act(async () => {
      root.render(<PrototypeLibraryPage t={zh} initialSection="projects" onProjectCreated={async () => ({ ok: true })} />)
    })
    await flush()

    await press(container.querySelector('[data-testid="resource-project-delete-mine-asset"]'))
    expect(container.querySelector('[data-testid="resource-project-delete-confirm-mine-asset"]')).not.toBeNull()
    await press(container.querySelector('[data-testid="resource-project-delete-confirm-mine-asset"]'))
    expect(methods).toContain('projectTemplates/deleteUserTemplate')
    expect(container.querySelector('[data-testid="resource-project-card-mine-asset"]')).toBeNull()

    const listCalls = methods.filter(method => method === 'projectTemplates/list').length
    await press(container.querySelector('[data-testid="proto-lib-projects-refresh"]'))
    expect(methods.filter(method => method === 'projectTemplates/list').length).toBeGreaterThan(listCalls)
  })
})
