// @vitest-environment jsdom
/** 原型规划工作台：算页、模板覆盖、主题色、卡片墙与蓝图回填。 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { PrototypeBlueprint } from '../src/prototype/blueprint.ts'
import { BUILTIN_PROTOTYPE_LIBRARIES } from '../src/prototype/libraries.ts'
import {
  applyCustomAccentToTokensCss,
  blueprintPagesBeyondPlan,
  computeTemplateCoverage,
  planPagesFromBlueprintOrRequirements,
  type PlannedPage,
  type PrototypePlannerResult,
} from '../src/prototype/planner.ts'
import { BUILTIN_PROTOTYPE_TEMPLATES } from '../src/prototype/templates.ts'
import { translate, type Translate } from '../src/locale.ts'
import {
  PrototypePlannerView,
  type PlannerStartOptions,
} from '../src/pages/prototype-planner-view.tsx'

const zh: Translate = (key, params) => translate('zh', key, params)

let container: HTMLDivElement
let root: Root

const BLUEPRINT: PrototypeBlueprint = {
  user: [
    {
      id: 'user.home',
      name: '商城首页',
      navGroup: '首页',
      mustHave: [],
      keyRules: [],
      pattern: 'mobile.home',
    },
    {
      id: 'user.catalog',
      name: '商品分类',
      navGroup: '商品',
      mustHave: [],
      keyRules: [],
    },
  ],
  admin: [
    {
      id: 'admin.orders',
      name: '订单审核',
      navGroup: '订单',
      mustHave: [],
      keyRules: [],
      pattern: 'desktop.master-detail',
    },
  ],
}

const REQUIREMENTS = [
  {
    id: 'REQ-01',
    title: '轻零售商城',
    text: [
      '# 轻零售商城',
      '## 首页',
      '- 推荐商品',
      '## 商品列表',
      '- 分类筛选',
      '## 商品详情',
      '- 立即购买',
    ].join('\n'),
  },
  {
    id: 'REQ-02',
    title: '管理端订单审核',
    text: [
      '# 管理端',
      '## 订单审核',
      '- 批量通过',
    ].join('\n'),
  },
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

async function setInput(node: Element | null, value: string): Promise<void> {
  expect(node).not.toBeNull()
  await act(async () => {
    const target = node as HTMLInputElement
    // oxlint-disable-next-line typescript/unbound-method -- 原生 value setter 必须绑定当前输入框。
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(target, value)
    target.dispatchEvent(new Event('input', { bubbles: true }))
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
  document.body.innerHTML = ''
  localStorage.clear()
})

describe('算页与覆盖度', () => {
  it('有蓝图时按蓝图映射页面，缺失母版按语义补推并保留 custom', () => {
    const pages = planPagesFromBlueprintOrRequirements({ blueprint: BLUEPRINT, requirements: REQUIREMENTS, t: zh })
    expect(pages.map(page => page.id)).toEqual(['user.home', 'user.catalog', 'admin.orders'])
    expect(pages[0]?.pattern).toBe('mobile.home')
    expect(pages[1]?.pattern).toBe('mobile.card-grid')
    expect(pages[2]?.pattern).toBe('desktop.master-detail')
    expect(pages.every(page => page.recommendedPatterns.length === 2)).toBe(true)
  })

  it('没有蓝图时解析需求标题与二三级章节；空需求给默认起步页', () => {
    const pages = planPagesFromBlueprintOrRequirements({ requirements: REQUIREMENTS, t: zh })
    expect(pages.map(page => page.name)).toEqual(['首页', '商品列表', '商品详情', '订单审核'])
    expect(pages.find(page => page.name === '订单审核')?.portal).toBe('admin')
    expect(pages.find(page => page.name === '商品列表')?.pattern).toBe('mobile.card-grid')

    const defaults = planPagesFromBlueprintOrRequirements({ requirements: [], t: zh })
    expect(defaults).toHaveLength(6)
    expect(defaults.filter(page => page.portal === 'admin')).toHaveLength(2)
  })

  it('模板覆盖度按母版与端计算并保留 0–100', () => {
    // 零售双端已覆盖全部 10 套母版，这里用预约双端留出未覆盖的配置页。
    const template = BUILTIN_PROTOTYPE_TEMPLATES.find(item => item.id === 'booking-dual')
    const pages: readonly PlannedPage[] = [
      { id: 'a', portal: 'user', name: '首页', pattern: 'mobile.home', recommendedPatterns: [] },
      { id: 'b', portal: 'admin', name: '配置', pattern: 'desktop.settings', recommendedPatterns: [] },
    ]
    const result = computeTemplateCoverage(pages, template)
    expect(result.coveredIds).toEqual(['a'])
    expect(result.missingIds).toEqual(['b'])
    expect(result.matchPercent).toBe(50)
    expect(computeTemplateCoverage([], template).matchPercent).toBe(0)
    expect(computeTemplateCoverage(pages, undefined).matchPercent).toBe(0)
  })

  it('主题色同时改写亮暗令牌，空值与非法值原样返回', () => {
    const tokens = [
      ':root {',
      '  --accent: #111111;',
      '  --accent-fg: #ffffff;',
      '  --accent-soft: rgba(17, 17, 17, 0.12);',
      '}',
      '[data-theme=\'dark\'] {',
      '  --accent: #222222;',
      '  --accent-fg: #ffffff;',
      '  --accent-soft: rgba(34, 34, 34, 0.2);',
      '}',
    ].join('\n')
    const next = applyCustomAccentToTokensCss(tokens, '#E1251B')
    expect(next.match(/--accent: #e1251b;/g)).toHaveLength(2)
    expect(next).toContain('--accent-soft: rgba(225, 37, 27, 0.12);')
    expect(next).toContain('--accent-soft: rgba(225, 37, 27, 0.2);')
    expect(applyCustomAccentToTokensCss(tokens, '')).toBe(tokens)
    expect(applyCustomAccentToTokensCss(tokens, 'red')).toBe(tokens)
  })

  it('蓝图补齐页面对比出发清单', () => {
    const planned: readonly PlannedPage[] = [
      { id: 'user.home', portal: 'user', name: '商城首页', pattern: 'mobile.home', recommendedPatterns: [] },
    ]
    expect(blueprintPagesBeyondPlan(planned, BLUEPRINT)).toEqual(['商品分类', '订单审核'])
  })
})

describe('规划工作台', () => {
  async function renderPlanner(overrides: {
    readonly onStart?: (result: PrototypePlannerResult, options: PlannerStartOptions) => void
    readonly onDeepPlan?: () => Promise<PrototypeBlueprint | null>
  } = {}): Promise<void> {
    const onStart = overrides.onStart ?? vi.fn()
    await act(async () => {
      root.render(
        <PrototypePlannerView
          t={zh}
          requirements={REQUIREMENTS}
          blueprint={BLUEPRINT}
          templates={BUILTIN_PROTOTYPE_TEMPLATES}
          libraries={BUILTIN_PROTOTYPE_LIBRARIES}
          onBack={vi.fn()}
          onStart={onStart}
          {...(overrides.onDeepPlan === undefined ? {} : { onDeepPlan: overrides.onDeepPlan })}
        />,
      )
    })
    await flush()
  }

  it('切换模板后按缺页筛选，并允许自选皮肤与主题色', async () => {
    await renderPlanner()
    expect(document.body.querySelector('[data-testid="prototype-planner"]')).not.toBeNull()
    expect(container.querySelectorAll('[data-testid^="planner-page-card-"]')).toHaveLength(3)

    await press(container.querySelector('[data-testid="planner-layout-template"]'))
    expect(document.body.querySelector('[data-testid="planner-template-modal"]')).not.toBeNull()
    const templateCards = [...document.body.querySelectorAll('[data-testid^="planner-template-card-"]')]
    expect(templateCards[0]?.getAttribute('data-testid')).toBe('planner-template-card-booking-dual')
    await press(document.body.querySelector('[data-testid="planner-template-card-retail-dual"]'))
    expect(container.querySelector('[data-testid="planner-template-trigger"]')?.textContent).toContain('100% 匹配')

    // 零售模板 14 页覆盖全部母版，缺页为空；换成覆盖较少的 CRM 模板才能验证缺页筛选。
    await press(container.querySelector('[data-testid="planner-template-trigger"]'))
    await press(document.body.querySelector('[data-testid="planner-template-card-crm-desktop"]'))
    expect(container.querySelector('[data-testid="planner-template-trigger"]')?.textContent).toContain('33% 匹配')

    await press(container.querySelector('[data-testid="planner-filter-missing"]'))
    expect(container.querySelectorAll('[data-testid^="planner-page-card-"]')).toHaveLength(2)

    await press(container.querySelector('[data-testid="planner-skin-trigger"]'))
    expect(document.body.querySelector('[data-testid="planner-skin-modal"]')).not.toBeNull()
    await press(document.body.querySelector('[data-testid="planner-accent-E1251B"]'))
    expect(container.querySelector('[data-testid="planner-skin-trigger"]')?.textContent).toContain('#E1251B')
  })

  it('右侧母版替换即时刷新卡片，并开始生成回调最终页面', async () => {
    const onStart = vi.fn()
    await renderPlanner({ onStart })
    await press(container.querySelector('[data-testid="planner-page-card-user.catalog"]'))
    await press(container.querySelector('[data-testid="planner-pattern-card-desktop.dashboard"]'))
    expect(container.querySelector('[data-testid="planner-pattern-card-desktop.dashboard"]')?.getAttribute('data-selected')).toBe('true')

    await press(container.querySelector('[data-testid="planner-start"]'))
    expect(onStart).toHaveBeenCalledTimes(1)
    const result = onStart.mock.calls[0]?.[0] as PrototypePlannerResult
    expect(result.pages.find(page => page.id === 'user.catalog')?.pattern).toBe('desktop.dashboard')
    expect(result.pages).toHaveLength(3)
    expect(onStart.mock.calls[0]?.[1]).toEqual({ blueprintBacked: false })
  })

  it('手动增删页，至少保留 1 页', async () => {
    await renderPlanner()
    await press(container.querySelector('[data-testid="planner-add-page"]'))
    await setInput(document.body.querySelector('[data-testid="planner-add-name"]'), '售后工单')
    await press(document.body.querySelector('[data-testid="planner-add-confirm"]'))
    expect(container.querySelectorAll('[data-testid^="planner-page-card-"]')).toHaveLength(4)
    expect(container.textContent).toContain('售后工单')

    const removeButtons = [...container.querySelectorAll('[data-testid^="planner-remove-"]')]
    for (const button of removeButtons) {
      if (container.querySelectorAll('[data-testid^="planner-page-card-"]').length <= 1) break
      await press(button)
    }
    expect(container.querySelectorAll('[data-testid^="planner-page-card-"]')).toHaveLength(1)
    const lastRemove = container.querySelector('[data-testid^="planner-remove-"]')
    expect((lastRemove as HTMLButtonElement).disabled).toBe(true)
  })

  it('AI 深度算页回填蓝图后跳过蓝图梳理；手动新增后恢复梳理', async () => {
    const onDeepPlan = vi.fn(async () => BLUEPRINT)
    const onStart = vi.fn()
    await renderPlanner({ onDeepPlan, onStart })
    expect(container.querySelector('[data-testid="prototype-planner"]')?.getAttribute('data-blueprint-backed')).toBe('false')

    await press(container.querySelector('[data-testid="planner-deep-plan"]'))
    expect(onDeepPlan).toHaveBeenCalledTimes(1)
    expect(container.querySelector('[data-testid="prototype-planner"]')?.getAttribute('data-blueprint-backed')).toBe('true')
    expect(container.textContent).toContain('已按蓝图回填 3 个页面')

    await press(container.querySelector('[data-testid="planner-start"]'))
    expect(onStart.mock.calls[0]?.[1]).toEqual({ blueprintBacked: true })

    await press(container.querySelector('[data-testid="planner-add-page"]'))
    await setInput(document.body.querySelector('[data-testid="planner-add-name"]'), '补录页')
    await press(document.body.querySelector('[data-testid="planner-add-confirm"]'))
    expect(container.querySelector('[data-testid="prototype-planner"]')?.getAttribute('data-blueprint-backed')).toBe('false')
    await press(container.querySelector('[data-testid="planner-start"]'))
    expect(onStart.mock.calls[1]?.[1]).toEqual({ blueprintBacked: false })
  })
})

describe('全屏工作台与标题栏拖拽', () => {
  it('全屏工作台退出标题栏拖拽命中，顶栏按钮可点', () => {
    const css = readFileSync(resolve(process.cwd(), 'packages/lcoder/client/src/pages/workbench.css'), 'utf8')
    const planner = /#root \.prototype-planner \{[^}]*\}/u.exec(css)?.[0] ?? ''
    const top = /#root \.planner-top \{[^}]*\}/u.exec(css)?.[0] ?? ''
    const button = /#root \.planner-top button \{[^}]*\}/u.exec(css)?.[0] ?? ''
    expect(planner).toContain('-webkit-app-region: no-drag')
    expect(top).toContain('-webkit-app-region: drag')
    expect(button).toContain('-webkit-app-region: no-drag')
  })
})
