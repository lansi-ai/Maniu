// @vitest-environment jsdom
/**
 * 模板编辑闭环：行业模板编辑器、单页模板中文骨架抽取与云端覆盖更新传参。
 *
 * 覆盖新增手机/桌面页、custom 布局说明、排序与至少一页、设计规范拦截、
 * `updateResource` 的 `expectedRevision`、409 冲突保留表单，以及云端单页模板并入规划工作台。
 */
import { act } from 'react'
import type { JSX } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { translate, type Translate } from '../src/locale.ts'
import { useCloudPagePatterns } from '../src/cloud/resources.ts'
import { BUILTIN_PROTOTYPE_LIBRARIES } from '../src/prototype/libraries.ts'
import { extractNeutralPatternHtml } from '../src/prototype/pattern-extract.ts'
import {
  mergePagePatterns,
  PROTOTYPE_PAGE_PATTERNS,
  type PrototypePagePattern,
} from '../src/prototype/patterns.ts'
import {
  createUserTemplate,
  loadPrototypeTemplates,
  PROTOTYPE_TEMPLATES_STORAGE_KEY,
  type PrototypeTemplate,
} from '../src/prototype/templates.ts'
import { PrototypePlannerView } from '../src/pages/prototype-planner-view.tsx'
import { SaveProjectTemplateModal } from '../src/pages/save-project-template-modal.tsx'
import { TemplateEditorModal } from '../src/pages/template-editor-modal.tsx'
import type { StudioOpenRequest } from '../src/prototype-studio/bridge.ts'

const zh: Translate = (key, params) => translate('zh', key, params)

let container: HTMLDivElement
let root: Root

function cloudOk(value: unknown): unknown {
  return { ok: true, value: { ok: true, value } }
}

interface CloudMockOptions {
  readonly pagePatterns?: readonly Record<string, unknown>[]
  readonly pagePatternHtml?: string
  readonly projectStarters?: readonly Record<string, unknown>[]
  readonly updateError?: { readonly code: string; readonly message: string }
  readonly publishError?: { readonly code: string; readonly message: string }
}

function installCloud(options: CloudMockOptions = {}): ReturnType<typeof vi.fn> {
  const pagePatterns = options.pagePatterns ?? []
  const projectStarters = options.projectStarters ?? []
  const call = vi.fn(async (namespace: string, method: string, args: Record<string, unknown>) => {
    if (namespace === 'projectTemplates' && method === 'list') {
      return { ok: true, value: { templates: [] } }
    }
    if (namespace === 'lcoderCloud' && method === 'resources') {
      return cloudOk({ items: [...pagePatterns, ...projectStarters], fromCache: false, etag: null })
    }
    if (namespace === 'lcoderCloud' && method === 'resourceDetail') {
      const input = args['input'] as { readonly id?: string } | undefined
      const item = pagePatterns.find(entry => entry['id'] === input?.id) ?? projectStarters[0]
      return cloudOk({
        detail: {
          ...item,
          payload: { html: options.pagePatternHtml ?? '' },
        },
        fromCache: false,
      })
    }
    if (namespace === 'lcoderCloud' && method === 'updateResource') {
      if (options.updateError !== undefined) return { ok: false, error: options.updateError }
      return cloudOk({ id: 'res_updated', kind: 'prototype-template', revision: 4 })
    }
    if (namespace === 'lcoderCloud' && method === 'createResource') {
      return cloudOk({ id: 'res_created', kind: 'prototype-template', revision: 1 })
    }
    if (namespace === 'lcoderCloud' && method === 'publishProjectStarter') {
      if (options.publishError !== undefined) return { ok: false, error: options.publishError }
      return cloudOk({ resource: projectStarters[0] ?? {}, status: 'published' })
    }
    return cloudOk({})
  })
  Object.defineProperty(window, 'lcoder', { configurable: true, value: { call, pickDirectory: async () => null } })
  return call
}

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

async function setControl(node: Element | null, value: string, kind: 'input' | 'textarea' = 'input'): Promise<void> {
  expect(node).not.toBeNull()
  await act(async () => {
    const proto = kind === 'textarea' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    // oxlint-disable-next-line typescript/unbound-method -- 原生 value setter 必须绑定当前控件。
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
    setter?.call(node, value)
    node?.dispatchEvent(new Event('input', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  await flush()
}

function value(testId: string): string {
  const node = document.body.querySelector<HTMLInputElement>(`[data-testid="${testId}"]`)
  return node?.value ?? ''
}

function text(testId: string): string {
  return document.body.querySelector(`[data-testid="${testId}"]`)?.textContent ?? ''
}

const LIBS = BUILTIN_PROTOTYPE_LIBRARIES

function cloudTemplate(overrides: Partial<PrototypeTemplate> = {}): PrototypeTemplate {
  return {
    id: 'retail-cloud',
    name: '云端零售双端',
    category: 'retail',
    builtin: true,
    portal: 'dual',
    libraryId: 'soft-card',
    summary: '云端覆盖版本',
    pages: [
      { name: '商城首页', pattern: 'mobile.home', portal: 'user' },
      { name: '经营看板', pattern: 'desktop.dashboard', portal: 'admin' },
    ],
    designGuide: '价格与主操作同屏。',
    cloudId: 'res_retail',
    cloudStatus: 'published',
    cloudRevision: 3,
    ...overrides,
  }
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
  Reflect.deleteProperty(window, 'lcoder')
  localStorage.clear()
})

describe('行业模板编辑器', () => {
  it('可加手机页与桌面页，并把 custom 页的布局说明存进自建模板', async () => {
    await act(async () => {
      root.render(
        <TemplateEditorModal
          t={zh}
          isOpen
          onOpenChange={() => undefined}
          mode="create"
          libraries={LIBS}
          defaultLibraryId="soft-card"
        />,
      )
    })
    await flush()
    expect(document.body.querySelector('[data-testid="template-editor-modal"]')).not.toBeNull()
    const initialPages = document.body.querySelectorAll('[data-testid^="template-editor-page-name-"]').length
    expect(initialPages).toBeGreaterThanOrEqual(4)

    await press(document.body.querySelector('[data-testid="template-editor-add-mobile"]'))
    await press(document.body.querySelector('[data-testid="template-editor-add-desktop"]'))
    expect(document.body.querySelectorAll('[data-testid^="template-editor-page-name-"]').length)
      .toBe(initialPages + 2)

    await setControl(document.body.querySelector('[data-testid="template-editor-name"]'), '云端资产台账')
    await setControl(
      document.body.querySelector('[data-testid="template-editor-guide"]'),
      '台账首列放资产编码；审批保留领用人与归还日期。',
      'textarea',
    )

    await press(document.body.querySelector('[data-testid="template-editor-page-pattern-0"]'))
    await press(document.body.querySelector('[data-testid="template-editor-pattern-0-custom"]'))
    const note = document.body.querySelector('[data-testid="template-editor-page-note-0"]')
    expect(note).not.toBeNull()
    await setControl(note, '顶部账户卡片 + 4 列图标宫格 + 记录列表')

    await press(document.body.querySelector('[data-testid="template-editor-save"]'))

    const stored = loadPrototypeTemplates().userTemplates
    expect(stored).toHaveLength(1)
    expect(stored[0]?.name).toBe('云端资产台账')
    expect(stored[0]?.pages[0]?.pattern).toBe('custom')
    expect(stored[0]?.pages[0]?.layoutNote).toBe('顶部账户卡片 + 4 列图标宫格 + 记录列表')
    expect(stored[0]?.pages.length).toBe(initialPages + 2)
    const raw = localStorage.getItem(PROTOTYPE_TEMPLATES_STORAGE_KEY) ?? ''
    expect(raw).toContain('layoutNote')
  })

  it('页面可上移、可删除，但至少保留 1 页', async () => {
    await act(async () => {
      root.render(
        <TemplateEditorModal
          t={zh}
          isOpen
          onOpenChange={() => undefined}
          mode="create"
          libraries={LIBS}
        />,
      )
    })
    await flush()
    const before = value('template-editor-page-name-1')
    await press(document.body.querySelector('[data-testid="template-editor-page-up-1"]'))
    expect(value('template-editor-page-name-0')).toBe(before)

    let rows = document.body.querySelectorAll('[data-testid^="template-editor-page-name-"]').length
    while (rows > 1) {
      await press(document.body.querySelector('[data-testid="template-editor-page-remove-0"]'))
      rows = document.body.querySelectorAll('[data-testid^="template-editor-page-name-"]').length
    }
    expect(rows).toBe(1)
    await press(document.body.querySelector('[data-testid="template-editor-page-remove-0"]'))
    expect(document.body.querySelectorAll('[data-testid^="template-editor-page-name-"]').length).toBe(1)
    expect(text('template-editor-page-error-0')).toBe(zh('cloudEditor.keepOnePage'))
  })

  it('空名称与空设计规范就地标红，不写任何模板', async () => {
    const call = installCloud()
    await act(async () => {
      root.render(
        <TemplateEditorModal
          t={zh}
          isOpen
          onOpenChange={() => undefined}
          mode="create"
          libraries={LIBS}
        />,
      )
    })
    await flush()
    await press(document.body.querySelector('[data-testid="template-editor-save"]'))
    expect(text('template-editor-name-error')).toBe(zh('cloudEditor.errorName'))
    expect(text('template-editor-guide-error')).toBe(zh('cloudEditor.errorGuide'))
    expect(loadPrototypeTemplates().userTemplates).toHaveLength(0)
    expect(call.mock.calls.some(entry => entry[0] === 'lcoderCloud')).toBe(false)
  })

  it('编辑自建模板保留原 id，名称落在同一个模板上', async () => {
    const created = createUserTemplate({
      name: '本机资产模板',
      category: 'productivity',
      portal: 'desktop',
      libraryId: 'soft-card',
      summary: '本机版本',
      pages: [{ name: '台账', pattern: 'desktop.crud-table', portal: 'single' }],
      designGuide: '宽表展示资产。',
    }).created
    await act(async () => {
      root.render(
        <TemplateEditorModal
          t={zh}
          isOpen
          onOpenChange={() => undefined}
          mode="edit-local"
          source={created}
          libraries={LIBS}
        />,
      )
    })
    await flush()
    await setControl(document.body.querySelector('[data-testid="template-editor-name"]'), '本机资产模板（改）')
    await press(document.body.querySelector('[data-testid="template-editor-save"]'))
    const stored = loadPrototypeTemplates().userTemplates
    expect(stored).toHaveLength(1)
    expect(stored[0]?.id).toBe(created.id)
    expect(stored[0]?.name).toBe('本机资产模板（改）')
  })

  it('官方模板提交带 expectedRevision，409 冲突时保留表单并可导出备份', async () => {
    const call = installCloud({ updateError: { code: 'conflict', message: 'revision mismatch' } })
    await act(async () => {
      root.render(
        <TemplateEditorModal
          t={zh}
          isOpen
          onOpenChange={() => undefined}
          mode="edit-official"
          source={cloudTemplate()}
          libraries={LIBS}
        />,
      )
    })
    await flush()
    await setControl(document.body.querySelector('[data-testid="template-editor-name"]'), '云端零售双端 v4')
    await press(document.body.querySelector('[data-testid="template-editor-publish"]'))

    const update = call.mock.calls.find(entry => entry[0] === 'lcoderCloud' && entry[1] === 'updateResource')
    expect(update).toBeDefined()
    const input = (update?.[2] as { readonly input?: Record<string, unknown> }).input
    expect(input?.['id']).toBe('res_retail')
    expect(input?.['expectedRevision']).toBe(3)
    expect(input?.['status']).toBe('published')

    expect(value('template-editor-name')).toBe('云端零售双端 v4')
    expect(text('template-editor-error')).toContain('v3')
    expect(document.body.querySelector('[data-testid="template-editor-export-backup"]')).not.toBeNull()
    expect(document.body.querySelector('[data-testid="template-editor-modal"]')).not.toBeNull()
  })

  it('「在 Studio 中精调」先种模板作用域再开窗，缺工作区时只给引导', async () => {
    const openStudio = vi.fn(async (request: StudioOpenRequest) => { void request })
    const call = installCloud()
    Object.defineProperty(window, 'lcoder', {
      configurable: true,
      value: { call, pickDirectory: async () => null, openPrototypeStudio: openStudio },
    })
    await act(async () => {
      root.render(
        <TemplateEditorModal
          t={zh}
          isOpen
          onOpenChange={() => undefined}
          mode="edit-official"
          source={cloudTemplate()}
          libraries={LIBS}
          scopeSessionId="scope-1"
        />,
      )
    })
    await flush()

    const button = document.body.querySelector('[data-testid="template-editor-open-studio"]')
    expect(button).not.toBeNull()
    expect((button as HTMLButtonElement).disabled).toBe(false)
    await press(button)

    const seeded = call.mock.calls.find(entry => entry[0] === 'prototype' && entry[1] === 'seedTemplateStage')
    expect(seeded?.[2]).toMatchObject({ input: { sessionId: 'scope-1' } })
    expect(openStudio).toHaveBeenCalledTimes(1)
    const request = openStudio.mock.calls[0]?.[0]
    expect(request?.requirementId).toBe('__template__')
    expect(request?.sessionId).toBe('scope-1')
    expect(request?.html).toContain('data-theme="light"')

    await act(async () => {
      root.render(
        <TemplateEditorModal
          t={zh}
          isOpen
          onOpenChange={() => undefined}
          mode="edit-official"
          source={cloudTemplate()}
          libraries={LIBS}
        />,
      )
    })
    await flush()
    call.mockClear()
    await press(document.body.querySelector('[data-testid="template-editor-open-studio"]'))
    expect(text('template-editor-studio-notice')).toContain('请先打开任意项目工作区')
    expect(call.mock.calls.some(entry => entry[0] === 'prototype')).toBe(false)
    expect(openStudio).toHaveBeenCalledTimes(1)
  })
})

describe('中性骨架抽取', () => {
  it('剥离运行时外壳样式与脚本、内联脚本、双端外框与内联事件', () => {
    const dual = `<!doctype html>
<html lang="zh-CN" data-theme="light">
<head>
<meta charset="utf-8">
<style data-lcoder-runtime-shell="true">[hidden] { display: none !important; }</style>
<style>.card { color: red; }</style>
</head>
<body>
<div id="portal-user" class="portal-user"><div id="app-view" data-app-view="user">
  <section class="ui-card" onclick="doThing()">
    <h2>账户总览</h2>
    <div class="ui-icon-grid" hidden><button class="ui-icon-tile">订单</button></div>
  </section>
</div></div>
<div id="portal-admin" class="portal-admin" hidden><section class="ui-card">管理端台账</section></div>
<script data-lcoder-runtime-shell="true">window.__lcoderRuntime = 1</script>
<script>document.body.innerHTML = ''</script>
</body>
</html>`
    const skeleton = extractNeutralPatternHtml(dual)
    expect(skeleton).toContain('账户总览')
    expect(skeleton).toContain('ui-icon-grid')
    expect(skeleton).not.toContain('管理端台账')
    expect(skeleton).not.toContain('<script')
    expect(skeleton).not.toContain('data-lcoder-runtime-shell')
    expect(skeleton).not.toContain('portal-user')
    expect(skeleton).not.toContain('portal-admin')
    expect(skeleton).not.toContain('onclick')
    expect(skeleton).not.toContain('color: red')
    expect(skeleton).not.toContain('hidden')
    expect(extractNeutralPatternHtml('   ')).toBe('')
  })
})

describe('云端单页模板合并', () => {
  const summary = {
    id: 'res_wallet',
    slug: 'mobile.wallet-center',
    kind: 'page-pattern',
    scope: 'official',
    status: 'published',
    name: '资产与卡券中心',
    category: 'account',
    summary: '资产卡片 + 卡券列表',
    portal: 'mobile',
    manifest: { device: 'mobile', group: 'account', keywords: ['资产', '卡券'] },
    revision: 2,
    installedRevision: 2,
    updatedAt: '2026-12-01T00:00:00.000Z',
  }

  const cloudPattern: PrototypePagePattern = {
    id: 'mobile.wallet-center',
    device: 'mobile',
    name: '资产与卡券中心',
    group: 'account',
    keywords: ['资产'],
  }

  /** 只暴露 hook 合并结果，验证云端 id 追加在内置 10 套之后。 */
  function PatternProbe(): JSX.Element {
    const view = useCloudPagePatterns()
    return (
      <>
        <span data-testid="pattern-ids">{view.patterns.map(pattern => pattern.id).join('|')}</span>
        <span data-testid="library-pattern-ids">{view.libraryPatterns.map(pattern => pattern.id).join('|')}</span>
      </>
    )
  }

  it('已安装的云端单页模板按 id 追加到内置 10 套之后', async () => {
    installCloud({ pagePatterns: [summary], pagePatternHtml: '<section class="ui-card">资产</section>' })
    await act(async () => { root.render(<PatternProbe />) })
    await flush()
    const ids = text('pattern-ids').split('|')
    expect(ids.slice(0, PROTOTYPE_PAGE_PATTERNS.length)).toEqual(PROTOTYPE_PAGE_PATTERNS.map(pattern => pattern.id))
    expect(ids).toContain('mobile.wallet-center')
    expect(text('library-pattern-ids')).toBe(ids.join('|'))
  })

  it('未安装的云端单页模板只进资源库列表，不进可用母版池', async () => {
    installCloud({
      pagePatterns: [{ ...summary, installedRevision: null }],
      pagePatternHtml: '<section class="ui-card">资产</section>',
    })
    await act(async () => { root.render(<PatternProbe />) })
    await flush()
    expect(text('pattern-ids').split('|')).not.toContain('mobile.wallet-center')
    expect(text('library-pattern-ids').split('|')).toContain('mobile.wallet-center')
  })

  it('规划工作台母版面板展示合并后的云端单页模板', async () => {
    await act(async () => {
      root.render(
        <PrototypePlannerView
          t={zh}
          requirements={[{ id: 'R1', title: '资产中心', text: '查看资产与卡券' }]}
          templates={[]}
          libraries={LIBS}
          pagePatterns={mergePagePatterns(PROTOTYPE_PAGE_PATTERNS, [cloudPattern])}
          onBack={() => undefined}
          onStart={() => undefined}
        />,
      )
    })
    await flush()
    const card = document.body.querySelector('[data-testid="planner-pattern-card-mobile.wallet-center"]')
    expect(card).not.toBeNull()
    expect(card?.textContent).toContain('资产与卡券中心')
  })
})

describe('覆盖更新已有官方项目', () => {
  it('发布参数带目标 id 与 expectedRevision，并递增版本', async () => {
    const starter = {
      id: 'proj_retail',
      slug: 'light-retail',
      kind: 'project-starter',
      scope: 'official',
      status: 'published',
      name: '轻零售商城',
      category: 'retail',
      summary: '轻零售包',
      portal: 'dual',
      manifest: { libraryId: 'soft-card', modules: [] },
      revision: 2,
      updatedAt: '2026-12-01T00:00:00.000Z',
    }
    const call = installCloud({ projectStarters: [starter] })
    await act(async () => {
      root.render(
        <SaveProjectTemplateModal
          t={zh}
          isOpen
          onOpenChange={() => undefined}
          workspacePath="E:\\demo"
          defaultName="轻零售商城"
          maintenance
          onSaved={() => undefined}
        />,
      )
    })
    await flush()

    await press(document.body.querySelector('[data-testid="save-template-target-published"]'))
    await press(document.body.querySelector('[data-testid="save-template-mode-update"]'))
    await press(document.body.querySelector('[data-testid="save-template-update-trigger"]'))
    await press(document.body.querySelector('[data-testid="save-template-update-proj_retail"]'))
    expect(text('save-template-update-version')).toContain('v2')
    await setControl(document.body.querySelector('[data-testid="save-template-update-note"]'), '新增优惠券中心')
    await press(document.body.querySelector('[data-testid="save-template-submit"]'))

    const publish = call.mock.calls.find(entry => entry[0] === 'lcoderCloud' && entry[1] === 'publishProjectStarter')
    expect(publish).toBeDefined()
    const input = (publish?.[2] as { readonly input?: Record<string, unknown> }).input
    expect(input?.['id']).toBe('proj_retail')
    expect(input?.['expectedRevision']).toBe(2)
    expect(input?.['status']).toBe('published')
    expect(input?.['forceOverwrite']).toBeUndefined()
    expect(input?.['summary']).toBe('新增优惠券中心')
  })

  it('项目发布遇 409 时保留现场，强制覆盖后才重试', async () => {
    const starter = {
      id: 'proj_retail',
      slug: 'retail-dual',
      kind: 'project-starter' as const,
      scope: 'official' as const,
      status: 'published' as const,
      name: '轻零售商城',
      category: 'retail',
      summary: '轻零售包',
      portal: 'dual' as const,
      manifest: { libraryId: 'soft-card', modules: [] },
      revision: 2,
      updatedAt: '2026-12-01T00:00:00.000Z',
    }
    const call = installCloud({
      projectStarters: [starter],
      publishError: { code: 'conflict', message: 'revision mismatch' },
    })
    await act(async () => {
      root.render(
        <SaveProjectTemplateModal
          t={zh}
          isOpen
          onOpenChange={() => undefined}
          workspacePath="E:\\demo"
          defaultName="轻零售商城"
          maintenance
          onSaved={() => undefined}
        />,
      )
    })
    await flush()

    await press(document.body.querySelector('[data-testid="save-template-target-published"]'))
    await press(document.body.querySelector('[data-testid="save-template-mode-update"]'))
    await press(document.body.querySelector('[data-testid="save-template-update-trigger"]'))
    await press(document.body.querySelector('[data-testid="save-template-update-proj_retail"]'))
    await press(document.body.querySelector('[data-testid="save-template-submit"]'))

    expect(text('save-template-error')).toContain('云端已有新版本')
    const force = document.body.querySelector('[data-testid="save-template-force-overwrite"]')
    expect(force).not.toBeNull()

    await press(force)
    const forced = call.mock.calls.filter(entry => entry[0] === 'lcoderCloud' && entry[1] === 'publishProjectStarter').at(-1)
    const input = (forced?.[2] as { readonly input?: Record<string, unknown> }).input
    expect(input?.['forceOverwrite']).toBe(true)
  })
})
