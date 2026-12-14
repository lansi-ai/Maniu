/**
 * T-359：功能蓝图读取、按导航分组分片，以及蓝图/外壳/分片三段提示词的硬约束。
 */
import { describe, expect, it } from 'vitest'

import {
  BLUEPRINT_RELATIVE_PATH,
  describeBlueprintFeature,
  needsBlueprintSharding,
  parseBlueprintText,
  partitionBlueprintFeatures,
} from '../src/prototype/blueprint.ts'
import type { PrototypeBlueprintFeature } from '../src/prototype/blueprint.ts'
import { DEFAULT_PROTOTYPE_LIBRARY as DEFAULT_LIBRARY } from '../src/prototype/libraries.ts'
import { BUILTIN_PROTOTYPE_TEMPLATES } from '../src/prototype/templates.ts'
import {
  buildBlueprintPrompt,
  buildPortalChunkPrompt,
  buildPortalShellPrompt,
  buildProjectPrototypeRegeneratePrompt,
  buildPrototypeRuntimeFixPrompt,
} from '../src/prototype/prompt.ts'

function feature(id: string, name = id, navGroup = '默认'): PrototypeBlueprintFeature {
  return { id, name, navGroup, mustHave: ['form'], keyRules: [`${id} 的规则`] }
}

function blueprintJson(portals: Record<string, unknown>): string {
  return JSON.stringify({ version: 1, generatedAt: '2026-11-28T00:00:00.000Z', portals })
}

describe('蓝图文件读取', () => {
  it('路径固定在项目级目录，解析两端功能', () => {
    expect(BLUEPRINT_RELATIVE_PATH).toBe('.spec/prototypes/__project__/blueprint.json')
    const blueprint = parseBlueprintText(blueprintJson({
      user: [{ id: 'user.login', name: '登录', navGroup: '账号', mustHave: ['form'], keyRules: ['邮箱必填'] }],
      admin: [{ id: 'admin.member', name: '会员', navGroup: '会员', mustHave: ['table', 'unknown'], keyRules: [] }],
    }))
    expect(blueprint?.user).toHaveLength(1)
    expect(blueprint?.admin[0]?.mustHave).toEqual(['table'])
    expect(blueprint?.admin[0]?.keyRules).toEqual([])
  })

  it('可选 pattern 去空白后保留；空串或缺失时省略字段', () => {
    const blueprint = parseBlueprintText(blueprintJson({
      user: [
        { id: 'user.home', name: '首页', navGroup: '首页', mustHave: [], keyRules: [], pattern: '  mobile.home  ' },
        { id: 'user.more', name: '更多', navGroup: '更多', mustHave: [], keyRules: [], pattern: '   ' },
        { id: 'user.legacy', name: '旧数据', navGroup: '更多', mustHave: [], keyRules: [] },
      ],
    }))
    expect(blueprint?.user[0]?.pattern).toBe('mobile.home')
    expect(blueprint?.user[1] === undefined ? 'missing' : 'pattern' in blueprint.user[1]).toBe(false)
    expect(blueprint?.user[2] === undefined ? 'missing' : 'pattern' in blueprint.user[2]).toBe(false)
  })

  it('坏 JSON、版本不对、两端为空或字段缺失时返回 null，页面据此降级', () => {
    expect(parseBlueprintText('{ bad')).toBeNull()
    expect(parseBlueprintText(JSON.stringify({ version: 2, portals: { user: [feature('user.a')] } }))).toBeNull()
    expect(parseBlueprintText(JSON.stringify({ version: 1, portals: { user: [], admin: [] } }))).toBeNull()
    expect(parseBlueprintText(blueprintJson({ user: [{ id: 'user.a', navGroup: '账号' }] }))).toBeNull()
    expect(parseBlueprintText(blueprintJson({ user: [feature('user.a')] }))?.user).toHaveLength(1)
  })
})

describe('客户端分片规划', () => {
  it('不超过 6 个不分片，超过时按导航分组切成 3 到 4 个', () => {
    const six = Array.from({ length: 6 }, (_unused, index) => feature(`user.f${String(index)}`, `功能${String(index)}`, `组${String(index)}`))
    expect(needsBlueprintSharding(six)).toBe(false)
    expect(partitionBlueprintFeatures(six)).toHaveLength(1)

    const sixteen = Array.from({ length: 16 }, (_unused, index) => feature(`user.f${String(index)}`, `功能${String(index)}`, `组${String(index % 4)}`))
    expect(needsBlueprintSharding(sixteen)).toBe(true)
    const chunks = partitionBlueprintFeatures(sixteen)
    expect(chunks.map(chunk => chunk.chunkId)).toEqual(['c1', 'c2', 'c3', 'c4'])
    expect(chunks.map(chunk => chunk.features.length)).toEqual([4, 4, 4, 4])
    // 同一导航分组聚在同一片：每个分组 4 个功能。
    for (const chunk of chunks) expect(new Set(chunk.features.map(item => item.navGroup)).size).toBe(1)

    const nine = Array.from({ length: 9 }, (_unused, index) => feature(`user.f${String(index)}`, `功能${String(index)}`, `组${String(index)}`))
    expect(partitionBlueprintFeatures(nine).map(chunk => chunk.features.length)).toEqual([3, 3, 3])
  })

  it('功能描述包含标识、导航分组、交互形态、推荐母版与规则', () => {
    const line = describeBlueprintFeature({
      ...feature('user.login', '登录', '账号'),
      mustHave: ['form', 'modal'],
      pattern: 'mobile.form-step',
    })
    expect(line).toContain('user.login 登录')
    expect(line).toContain('导航分组：账号')
    expect(line).toContain('表单')
    expect(line).toContain('弹窗 / 抽屉')
    expect(line).toContain('推荐母版：mobile.form-step')
    expect(line).toContain('user.login 的规则')

    expect(describeBlueprintFeature(feature('user.home'))).not.toContain('推荐母版')
  })
})

describe('蓝图 / 外壳 / 分片提示词', () => {
  const requirements = [{
    id: 'REQ-01',
    title: '自营商城',
    state: '已确认',
    text: '# 自营商城\n\n商品列表、购物车与订单。',
  }]

  it('蓝图提示词只梳理功能清单，要求 keyRules 且不写界面；需求只给编号与路径', () => {
    const prompt = buildBlueprintPrompt(requirements)
    expect(prompt).toContain('prototype_blueprint')
    expect(prompt).toContain('keyRules')
    expect(prompt).toContain('portals.user')
    expect(prompt).toContain('REQ-01')
    expect(prompt).toContain('.spec/requirements/REQ-01.md')
    expect(prompt).not.toContain('商品列表、购物车与订单。')
    expect(prompt).toContain('不画界面')
    expect(prompt).not.toContain('data-feature')
  })

  it('增量模式不再内联当前整份 HTML，只给项目原型路径', () => {
    const html = '<!doctype html><html><body><div id="portal-user">独特基线标记</div></body></html>'
    const prompt = buildProjectPrototypeRegeneratePrompt({
      mode: 'incremental',
      requirement: requirements[0] ?? { id: 'REQ-01', title: '商城', state: '已确认', text: '' },
      currentHtml: html,
    })
    expect(prompt).toContain('.spec/prototypes/__project__/index.html')
    expect(prompt).not.toContain('独特基线标记')
    expect(prompt).not.toContain('商品列表、购物车与订单。')
  })

  it('外壳提示词要求导航、视图容器与路由注册，并禁止预写 data-feature 模块', () => {
    const prompt = buildPortalShellPrompt('user', [
      feature('user.login', '登录', '账号'),
      feature('user.orders', '订单', '订单'),
    ])
    expect(prompt).toContain("kind 填 'shell'")
    expect(prompt).toContain('#app-view-user')
    expect(prompt).toContain('data-app-view="user"')
    expect(prompt).toContain('__lcoderStore')
    expect(prompt).toContain('__lcoderModules || {}')
    expect(prompt).toContain("window.__lcoderRouteUser('<功能id>')")
    expect(prompt).toContain('不要写带 `data-feature` 的模块容器')
    expect(prompt).toContain('账号、订单')
    expect(prompt).toContain('prototype_stage_chunk')
  })

  it('分片提示词只写这一片，要求 data-feature、keyRules 与 15–20KB 上限', () => {
    const features = [
      { ...feature('user.login', '登录', '账号'), keyRules: ['邮箱必填', '密码至少 8 位'] },
      feature('user.orders', '订单列表', '订单'),
    ]
    const prompt = buildPortalChunkPrompt('user', { chunkId: 'c1', index: 1, total: 2 }, features)
    expect(prompt).toContain("kind 填 'chunk'")
    expect(prompt).toContain("chunkId 填 'c1'")
    expect(prompt).toContain('data-feature="<功能id>"')
    expect(prompt).toContain('邮箱必填')
    expect(prompt).toContain('密码至少 8 位')
    expect(prompt).toContain('15–20KB')
    expect(prompt).toContain('严禁空壳占位')
    expect(prompt).toContain('["user.login","user.orders"]')
  })

  it('提示词按端引用母版规范，并要求宿主弹窗与图标宫格', () => {
    const blueprint = buildBlueprintPrompt(requirements)
    expect(blueprint).toContain('.spec/standards/ui-patterns-mobile.md')
    expect(blueprint).toContain('.spec/standards/ui-patterns-desktop.md')
    expect(blueprint).toContain('pattern')
    expect(blueprint).toContain('mobile.card-grid')
    expect(blueprint).toContain('desktop.crud-table')
    expect(blueprint).toContain('custom')

    const mobileShell = buildPortalShellPrompt('user', [feature('user.home', '首页', '首页')], {
      portal: 'user',
      library: DEFAULT_LIBRARY,
      scene: '示例业务',
      device: 'mobile',
      darkTheme: true,
    })
    expect(mobileShell).toContain('.spec/standards/ui-patterns-mobile.md')
    expect(mobileShell).toContain('window.__lcoderOpenSheet')
    expect(mobileShell).toContain('window.__lcoderOpenModal')
    expect(mobileShell).toContain('document.body.appendChild')
    expect(mobileShell).toContain('.ui-icon-grid')

    const desktopShell = buildPortalShellPrompt('admin', [feature('admin.list', '列表', '列表')], {
      portal: 'admin',
      library: DEFAULT_LIBRARY,
      scene: '示例业务',
      device: 'desktop',
      darkTheme: true,
    })
    expect(desktopShell).toContain('.spec/standards/ui-patterns-desktop.md')
    expect(desktopShell).not.toContain('.spec/standards/ui-patterns-mobile.md')

    const chunk = buildPortalChunkPrompt('user', { chunkId: 'c1', index: 1, total: 1 }, [feature('user.home')], {
      portal: 'user',
      library: DEFAULT_LIBRARY,
      scene: '示例业务',
      device: 'mobile',
      darkTheme: true,
    })
    expect(chunk).toContain('.spec/standards/ui-patterns-mobile.md')
    expect(chunk).toContain('window.__lcoderOpenSheet')
  })

  it('选中模板时注入页面映射、设计规范与三条裁决，自由匹配不注入', () => {
    const retail = BUILTIN_PROTOTYPE_TEMPLATES.find(template => template.id === 'retail-dual')
    expect(retail).toBeDefined()
    if (retail === undefined) return

    const blueprint = buildBlueprintPrompt(requirements, retail)
    expect(blueprint).toContain('【参考模板结构】')
    expect(blueprint).toContain('零售商城双端')
    expect(blueprint).toContain('用户端：商城首页 → mobile.home')
    expect(blueprint).toContain('管理端：商品与库存管理 → desktop.crud-table')
    expect(blueprint).toContain('模板设计规范（仅作体验参考）')
    expect(blueprint).toContain('四列图标宫格')
    expect(blueprint).toContain('【模板裁决（三条）】')
    expect(blueprint).toContain('需求正文优先')
    expect(blueprint).toContain('按需增删模块')
    expect(blueprint).toContain('禁止业务串味')
    expect(blueprint).toContain('尽量沿用模板映射')

    const regenerate = buildProjectPrototypeRegeneratePrompt({
      mode: 'all',
      requirements,
      template: retail,
    })
    expect(regenerate).toContain('【参考模板结构】')
    expect(regenerate).toContain('零售商城双端')
    expect(regenerate).toContain('模板设计规范（仅作体验参考）')
    expect(regenerate).toContain('禁止业务串味')

    expect(buildBlueprintPrompt(requirements)).not.toContain('【参考模板结构】')
    expect(buildProjectPrototypeRegeneratePrompt({ mode: 'all', requirements })).not.toContain('【参考模板结构】')
  })

  it('整端生成可以附带功能清单与模块标识硬约束', () => {
    const prompt = buildProjectPrototypeRegeneratePrompt({
      mode: 'all',
      requirements,
      targetPortal: 'user',
      featureChecklist: [feature('user.login', '登录', '账号')],
    })
    expect(prompt).toContain('【功能清单（逐项实现，缺一不可）】')
    expect(prompt).toContain('user.login 登录')
    expect(prompt).toContain('data-feature="<功能id>"')
    expect(prompt).toContain('严禁用「敬请期待')
  })
})

describe('运行期自动修复提示词', () => {
  const HTML = '<!doctype html><html><head><title>项目原型</title></head><body><div id="portal-user"><p>价格 undefined 元</p></div><div id="portal-admin" hidden></div></body></html>'

  it('把结构化问题交给模型，只修这几项并保持双端结构与消息监听', () => {
    const prompt = buildPrototypeRuntimeFixPrompt({
      currentHtml: HTML,
      issues: [
        { kind: 'undefined-text', message: '页面文本出现 undefined', context: '商品价格 undefined 元' },
        { kind: 'overflow', message: '页面宽度存在横向溢出（超出 12 像素）', selector: 'div.price-card', delta: 12 },
        { kind: 'js-error', message: '页面脚本报错：无法读取 null', detail: 'TypeError: null\n  at render' },
      ],
    })
    expect(prompt).toContain('只修这几项')
    expect(prompt).toContain('商品价格 undefined 元')
    expect(prompt).toContain('div.price-card')
    expect(prompt).toContain('超出 12 像素')
    expect(prompt).toContain('空值保护')
    expect(prompt).toContain('不要重写整份')
    expect(prompt).toContain('保持双端结构')
    expect(prompt).toContain('set-theme')
    expect(prompt).toContain('switch-portal')
    expect(prompt).toContain('prototype_stage')
    expect(prompt).toContain(HTML)
  })
})
