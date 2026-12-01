// @vitest-environment jsdom
/** 资源库「项目」栏：筛选、创建、删除自建模板与刷新。 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { RemoteResult } from '../src/contract.ts'
import { translate, type Translate } from '../src/locale.ts'
import { PrototypeLibraryPage } from '../src/pages/prototype-library.tsx'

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
  it('只读展示项目资产，保留当前项目存为模板入口', async () => {
    const calls: { readonly method: string; readonly args: unknown }[] = []
    const call = vi.fn(async (namespace: string, method: string, args: unknown): Promise<RemoteResult> => {
      if (namespace !== 'projectTemplates') return { ok: true, value: {} }
      calls.push({ method, args })
      if (method === 'list') return { ok: true, value: { templates: TEMPLATES } }
      return { ok: true, value: { id: 'mine-asset', deleted: true } }
    })
    Object.defineProperty(window, 'lcoder', { configurable: true, value: { call, pickDirectory: async () => null } })
    const saveCurrent = vi.fn()

    await act(async () => {
      root.render(
        <PrototypeLibraryPage
          t={zh}
          initialSection="projects"
          project={{ path: 'E:/current', title: '现有项目' }}
          onProjectCreated={async () => ({ ok: true })}
          onSaveCurrentProjectTemplate={saveCurrent}
        />,
      )
    })
    await flush()

    expect(container.querySelectorAll('[data-testid^="resource-project-card-"]')).toHaveLength(6)
    expect(container.querySelector('[data-testid="resource-project-project-name"]')).toBeNull()
    expect(container.querySelector('[data-testid="resource-project-pick-dir"]')).toBeNull()
    expect(container.querySelector('[data-testid="resource-project-create"]')).toBeNull()
    expect(container.querySelector('[data-testid="resource-project-skin-preview"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="resource-project-spec"]')?.textContent).toContain('模块一')
    expect(container.querySelector('.starter-cat.active')).not.toBeNull()

    await press(container.querySelector('[data-testid="proto-lib-save-project-template"]'))
    expect(saveCurrent).toHaveBeenCalledTimes(1)

    await press(container.querySelector('[data-testid="resource-project-cat-retail"]'))
    expect(container.querySelectorAll('[data-testid^="resource-project-card-"]')).toHaveLength(1)
  })

  it('自建模板可二次确认删除，一个刷新同时重拉云端与本机列表', async () => {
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

    expect(container.querySelector('[data-testid="proto-lib-cloud-refresh"]')).toBeNull()
    expect(container.querySelectorAll('[data-testid="proto-lib-projects-refresh"]')).toHaveLength(1)
    const listCalls = methods.filter(method => method === 'projectTemplates/list').length
    const cloudCalls = methods.filter(method => method === 'lcoderCloud/resources').length
    await press(container.querySelector('[data-testid="proto-lib-projects-refresh"]'))
    expect(methods.filter(method => method === 'projectTemplates/list').length).toBeGreaterThan(listCalls)
    expect(methods.filter(method => method === 'lcoderCloud/resources').length).toBeGreaterThan(cloudCalls)
  })
})
