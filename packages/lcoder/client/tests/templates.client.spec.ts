// @vitest-environment jsdom
/** 行业模板：内置清单、自建持久化、模板包往返、硬校验、设计系统降级与蓝图抽取。 */
import { beforeEach, describe, expect, it } from 'vitest'

import { translate, type Translate } from '../src/locale.ts'
import { DEFAULT_PROTOTYPE_LIBRARY_ID, resolvePrototypeLibrary } from '../src/prototype/libraries.ts'
import type { BlueprintMustHave, PrototypeBlueprint } from '../src/prototype/blueprint.ts'
import { buildTemplateStudioDocument } from '../src/prototype/studio-entry.ts'
import {
  ALLOWED_TEMPLATE_PATTERNS,
  BUILTIN_PROTOTYPE_TEMPLATES,
  buildDefaultTemplatePages,
  createUserTemplate,
  deleteUserTemplate,
  extractTemplatePagesFromBlueprint,
  filterTemplatePagesForPortal,
  loadPrototypeTemplates,
  parseTemplatePackJson,
  PROTOTYPE_TEMPLATES_STORAGE_KEY,
  serializeTemplatePack,
  templateDesignGuide,
  templateName,
  templateOutline,
  templatePageName,
  templateSummary,
  updateUserTemplate,
  type PrototypeTemplateDraft,
} from '../src/prototype/templates.ts'

const zh: Translate = (key, params) => translate('zh', key, params)
const en: Translate = (key, params) => translate('en', key, params)

function draft(overrides: Partial<PrototypeTemplateDraft> = {}): PrototypeTemplateDraft {
  return {
    name: '资产领用审批',
    category: 'productivity',
    portal: 'desktop',
    libraryId: 'modern-glass',
    summary: '自建资产台账与领用审批',
    pages: [
      { name: '库存总览', pattern: 'desktop.dashboard', portal: 'single' },
      { name: '设备台账', pattern: 'desktop.crud-table', portal: 'single' },
      { name: '领用审批', pattern: 'desktop.master-detail', portal: 'single' },
    ],
    requirementOutline: ['资产台账', '领用与归还'],
    designGuide: '列表首列固定资产编码；审批保留领用人与归还日期。',
    ...overrides,
  }
}

interface BlueprintFeatureInput {
  readonly id: string
  readonly name: string
  readonly mustHave: readonly BlueprintMustHave[]
  readonly pattern?: string
}

function blueprintOf(
  user: readonly BlueprintFeatureInput[],
  admin: readonly BlueprintFeatureInput[],
): PrototypeBlueprint {
  const feature = (item: BlueprintFeatureInput) => ({
    id: item.id,
    name: item.name,
    navGroup: '分组',
    mustHave: item.mustHave,
    keyRules: [],
    ...(item.pattern === undefined ? {} : { pattern: item.pattern }),
  })
  return { user: user.map(feature), admin: admin.map(feature) }
}

beforeEach(() => {
  localStorage.clear()
})

describe('内置行业模板', () => {
  it('6 套官方模板 id、端形态、设计系统与母版映射稳定', () => {
    expect(BUILTIN_PROTOTYPE_TEMPLATES.map(template => template.id)).toEqual([
      'retail-dual',
      'booking-dual',
      'crm-desktop',
      'community-mobile',
      'productivity-desktop',
      'healthcare-dual',
    ])
    const expectedLibrary: Readonly<Record<string, string>> = {
      'retail-dual': 'soft-card',
      'booking-dual': 'modern-glass',
      'crm-desktop': 'crisp-compact',
      'community-mobile': 'minimal-linear',
      'productivity-desktop': 'modern-glass',
      'healthcare-dual': 'crisp-compact',
    }
    for (const template of BUILTIN_PROTOTYPE_TEMPLATES) {
      expect(template.builtin).toBe(true)
      expect(template.libraryId).toBe(expectedLibrary[template.id])
      expect(template.pages.length).toBeGreaterThanOrEqual(4)
      for (const page of template.pages) expect(ALLOWED_TEMPLATE_PATTERNS).toContain(page.pattern)
      expect(templateName(template, zh)).not.toBe(template.name)
      expect(templateSummary(template, zh)).not.toBe(template.summary)
      expect(templateDesignGuide(template, zh).split('\n').length).toBeGreaterThanOrEqual(4)
      expect(templateOutline(template, zh).length).toBeGreaterThanOrEqual(3)
    }
    const retail = BUILTIN_PROTOTYPE_TEMPLATES[0]
    expect(retail).toBeDefined()
    if (retail === undefined) return
    expect(retail.pages.map(page => page.pattern)).toEqual([
      'mobile.home',
      'mobile.card-grid',
      'mobile.detail',
      'mobile.record-list',
      'mobile.form-step',
      'mobile.record-list',
      'mobile.card-grid',
      'mobile.profile-grid',
      'desktop.dashboard',
      'desktop.crud-table',
      'desktop.master-detail',
      'desktop.crud-table',
      'desktop.crud-table',
      'desktop.settings',
    ])
    // 零售双端模板固定 14 页：手机端 8 页、管理端 6 页，页名不重复。
    expect(retail.pages).toHaveLength(14)
    expect(retail.pages.filter(page => page.portal === 'user')).toHaveLength(8)
    expect(retail.pages.filter(page => page.portal === 'admin')).toHaveLength(6)
    expect(new Set(retail.pages.map(page => templatePageName(page, retail, zh))).size).toBe(14)
    expect(retail.pages.filter(page => page.pattern.startsWith('mobile.')))
      .toHaveLength(retail.pages.filter(page => page.portal === 'user').length)
    const guide = templateDesignGuide(retail, zh)
    expect(guide).toContain('__lcoderOpenSheet')
    expect(guide).toContain('__lcoderOpenModal')
    expect(guide).toContain('.spinner')
    expect(guide).toContain('.skeleton')
    expect(guide).toContain('.empty-state')
    expect(templateName(retail, zh)).toContain('零售')
    expect(templateName(retail, en)).toContain('Retail')
    expect(templatePageName(retail.pages[0]!, retail, zh)).toBe('商城首页')
    expect(templatePageName(retail.pages[0]!, retail, en)).toBe('Store home')
  })
})

describe('自建模板持久化', () => {
  it('新建后刷新仍存在，id 唯一，同名自动加后缀', () => {
    const first = createUserTemplate(draft())
    expect(first.created.builtin).toBe(false)
    expect(first.created.name).toBe('资产领用审批')
    expect(first.created.updatedAt).toBeDefined()

    const second = createUserTemplate(draft({ summary: '第二套' }))
    expect(second.created.id).not.toBe(first.created.id)
    expect(second.created.name).toBe('资产领用审批（2）')

    const loaded = loadPrototypeTemplates()
    expect(loaded.userTemplates.map(template => template.id)).toEqual([first.created.id, second.created.id])
    expect(loaded.templates).toHaveLength(BUILTIN_PROTOTYPE_TEMPLATES.length + 2)
    expect(loaded.userTemplates[0]?.designGuide).toContain('资产编码')
  })

  it('删除自建模板；内置模板不可删除', () => {
    const created = createUserTemplate(draft())
    const afterDelete = deleteUserTemplate(created.created.id)
    expect(afterDelete.userTemplates).toHaveLength(0)
    expect(afterDelete.templates).toHaveLength(BUILTIN_PROTOTYPE_TEMPLATES.length)
    const builtinId = BUILTIN_PROTOTYPE_TEMPLATES[0]?.id ?? ''
    expect(deleteUserTemplate(builtinId).templates).toHaveLength(BUILTIN_PROTOTYPE_TEMPLATES.length)
  })

  it('localStorage 里损坏的条目被跳过，其余模板仍可读取', () => {
    const good = createUserTemplate(draft())
    const raw = JSON.parse(localStorage.getItem(PROTOTYPE_TEMPLATES_STORAGE_KEY) ?? '[]') as Record<string, unknown>[]
    localStorage.setItem(PROTOTYPE_TEMPLATES_STORAGE_KEY, JSON.stringify([
      ...raw,
      { id: 'broken', name: '', pages: [] },
      { ...raw[0], id: 'unknown-pattern', pages: [{ name: '坏页', pattern: 'mobile.unknown', portal: 'single' }] },
    ]))
    const loaded = loadPrototypeTemplates()
    expect(loaded.userTemplates.map(template => template.id)).toEqual([good.created.id])
  })
})

describe('模板包导入导出', () => {
  it('导出后导入往返，designGuide 与页面映射完整保留', () => {
    const created = createUserTemplate(draft())
    const raw = serializeTemplatePack(created.created)
    const parsed = parseTemplatePackJson(raw)
    expect(parsed.name).toBe(created.created.name)
    expect(parsed.category).toBe('productivity')
    expect(parsed.portal).toBe('desktop')
    expect(parsed.designGuide).toBe(created.created.designGuide)
    expect(parsed.pages).toEqual([...created.created.pages])
    expect(parsed.requirementOutline).toEqual(['资产台账', '领用与归还'])
    const again = createUserTemplate(parsed)
    expect(again.created.name).toBe('资产领用审批（2）')
    expect(again.created.designGuide).toBe(created.created.designGuide)
  })

  it('页面 customHtml 随模板包与本地存储往返；缺失字段向后兼容', () => {
    const pageHtml = '<div class="preview-mobile"><div class="preview-mobile-body">精调后的库存页</div></div>'
    const created = createUserTemplate(draft({
      pages: [
        { name: '库存总览', pattern: 'desktop.dashboard', portal: 'single', customHtml: pageHtml },
        { name: '设备台账', pattern: 'desktop.crud-table', portal: 'single' },
      ],
    }))
    expect(created.created.pages[0]?.customHtml).toBe(pageHtml)
    expect(created.created.pages[1]?.customHtml).toBeUndefined()

    const raw = serializeTemplatePack(created.created)
    expect(raw).toContain('"customHtml"')
    const parsed = parseTemplatePackJson(raw)
    expect(parsed.pages[0]?.customHtml).toBe(pageHtml)
    expect(parsed.pages[1]?.customHtml).toBeUndefined()

    const loaded = loadPrototypeTemplates()
    expect(loaded.userTemplates[0]?.pages[0]?.customHtml).toBe(pageHtml)
  })

  it('非法 JSON、格式与版本不符被明确拒绝', () => {
    expect(() => parseTemplatePackJson('{ bad')).toThrow(/不是合法的 JSON/)
    expect(() => parseTemplatePackJson(JSON.stringify({ format: 'other', version: 1, template: draft() })))
      .toThrow(/格式标识不匹配/)
    expect(() => parseTemplatePackJson(JSON.stringify({
      format: 'lcoder.prototype-template-pack',
      version: 2,
      template: draft(),
    }))).toThrow(/版本必须是 1/)
    expect(() => parseTemplatePackJson(JSON.stringify({
      format: 'lcoder.prototype-template-pack',
      version: 1,
    }))).toThrow(/缺少 template/)
  })

  it('未知母版、端与页型冲突、空名称与自定义分类缺名都被拒绝', () => {
    expect(() => createUserTemplate(draft({
      pages: [{ name: '坏页', pattern: 'mobile.unknown', portal: 'single' }],
    }))).toThrow(/未知母版「mobile.unknown」/)

    expect(() => createUserTemplate(draft({
      portal: 'desktop',
      pages: [{ name: '手机首页', pattern: 'mobile.home', portal: 'single' }],
    }))).toThrow(/纯桌面模板.*不能使用手机母版/)

    expect(() => createUserTemplate(draft({
      portal: 'mobile',
      pages: [{ name: '桌面看板', pattern: 'desktop.dashboard', portal: 'single' }],
    }))).toThrow(/纯手机模板.*不能使用桌面母版/)

    expect(() => createUserTemplate(draft({
      portal: 'dual',
      pages: [{ name: '用户首页', pattern: 'desktop.dashboard', portal: 'user' }],
    }))).toThrow(/用户端.*不能使用桌面母版/)

    expect(() => createUserTemplate(draft({ name: '   ' }))).toThrow(/名称不能为空/)
    expect(() => createUserTemplate(draft({ category: 'custom', customCategoryLabel: '  ' })))
      .toThrow(/自定义行业分类需要填写分类名称/)
  })

  it('未知 libraryId 在保存与读取时降级到默认设计系统', () => {
    const created = createUserTemplate(draft({ libraryId: 'missing-library' }))
    expect(created.created.libraryId).toBe(DEFAULT_PROTOTYPE_LIBRARY_ID)
    const raw = JSON.parse(localStorage.getItem(PROTOTYPE_TEMPLATES_STORAGE_KEY) ?? '[]') as unknown[]
    expect(raw).toHaveLength(1)
  })
})

describe('模板外观往返', () => {
  it('新建与更新都保留主题与主色覆盖，并写进本机存储', () => {
    const created = createUserTemplate(draft({ theme: 'dark', accentOverride: '#7C3AED' }))
    expect(created.created.theme).toBe('dark')
    expect(created.created.accentOverride).toBe('#7C3AED')
    expect(loadPrototypeTemplates().userTemplates[0]).toMatchObject({
      theme: 'dark',
      accentOverride: '#7C3AED',
    })

    const updated = updateUserTemplate(created.created.id, draft({ theme: 'light', accentOverride: '#059669' }))
    expect(updated.updated.theme).toBe('light')
    expect(updated.updated.accentOverride).toBe('#059669')
    expect(loadPrototypeTemplates().userTemplates).toHaveLength(1)
    expect(loadPrototypeTemplates().userTemplates[0]).toMatchObject({
      theme: 'light',
      accentOverride: '#059669',
    })
  })

  it('主题与主色随模板包导入导出往返', () => {
    const created = createUserTemplate(draft({ theme: 'dark', accentOverride: '#E1251B' }))
    const raw = serializeTemplatePack(created.created)
    expect(raw).toContain('"theme": "dark"')
    expect(raw).toContain('"accentOverride": "#E1251B"')
    const parsed = parseTemplatePackJson(raw)
    expect(parsed.theme).toBe('dark')
    expect(parsed.accentOverride).toBe('#E1251B')
    const again = createUserTemplate(parsed)
    expect(again.created.theme).toBe('dark')
    expect(again.created.accentOverride).toBe('#E1251B')
  })

  it('旧模板缺外观字段时读取后仍无外观数据，继续用原有默认值', () => {
    const created = createUserTemplate(draft())
    expect(created.created.theme).toBeUndefined()
    expect(created.created.accentOverride).toBeUndefined()

    const raw = JSON.parse(localStorage.getItem(PROTOTYPE_TEMPLATES_STORAGE_KEY) ?? '[]') as Record<string, unknown>[]
    expect(raw[0]).not.toHaveProperty('theme')
    expect(raw[0]).not.toHaveProperty('accentOverride')
    const loaded = loadPrototypeTemplates().userTemplates[0]
    expect(loaded?.theme).toBeUndefined()
    expect(loaded?.accentOverride).toBeUndefined()

    const parsed = parseTemplatePackJson(serializeTemplatePack(created.created))
    expect(parsed.theme).toBeUndefined()
    expect(parsed.accentOverride).toBeUndefined()
    for (const template of BUILTIN_PROTOTYPE_TEMPLATES) {
      expect(template.theme).toBeUndefined()
      expect(template.accentOverride).toBeUndefined()
    }
  })

  it('非法主题与主色被明确拒绝', () => {
    expect(() => createUserTemplate(draft({ theme: 'dim' as 'light' }))).toThrow(/主题不合法/)
    expect(() => createUserTemplate(draft({ accentOverride: 'red' }))).toThrow(/主色不合法/)
    expect(() => createUserTemplate(draft({ accentOverride: '#7C3AE' }))).toThrow(/主色不合法/)
    expect(() => parseTemplatePackJson(JSON.stringify({
      format: 'lcoder.prototype-template-pack',
      version: 1,
      template: { ...draft(), theme: 'sepia' },
    }))).toThrow(/主题不合法/)
  })
})

describe('蓝图页面抽取', () => {
  it('pattern 缺失时按端与 mustHave 推断，自定义 pattern 原样保留', () => {
    const blueprint = blueprintOf(
      [
        { id: 'user.home', name: '首页', mustHave: [] },
        { id: 'user.orders', name: '订单', mustHave: ['table'] },
        { id: 'user.apply', name: '申请', mustHave: ['form'] },
        { id: 'user.special', name: '特殊页', mustHave: [], pattern: 'custom' },
      ],
      [
        { id: 'admin.dash', name: '看板', mustHave: [] },
        { id: 'admin.list', name: '列表', mustHave: ['filter'] },
        { id: 'admin.config', name: '配置', mustHave: ['form', 'modal'] },
      ],
    )
    expect(extractTemplatePagesFromBlueprint(blueprint)).toEqual([
      { name: '首页', pattern: 'mobile.home', portal: 'user' },
      { name: '订单', pattern: 'mobile.record-list', portal: 'user' },
      { name: '申请', pattern: 'mobile.form-step', portal: 'user' },
      { name: '特殊页', pattern: 'custom', portal: 'user' },
      { name: '看板', pattern: 'desktop.dashboard', portal: 'admin' },
      { name: '列表', pattern: 'desktop.crud-table', portal: 'admin' },
      { name: '配置', pattern: 'desktop.settings', portal: 'admin' },
    ])
    expect(extractTemplatePagesFromBlueprint(null)).toEqual([])
  })

  it('端形态过滤与默认页面兜底保持端一致', () => {
    const blueprint = blueprintOf(
      [{ id: 'user.home', name: '首页', mustHave: [] }],
      [{ id: 'admin.list', name: '列表', mustHave: ['table'] }],
    )
    const pages = extractTemplatePagesFromBlueprint(blueprint)
    expect(filterTemplatePagesForPortal(pages, 'mobile').map(page => page.pattern)).toEqual(['mobile.home'])
    expect(filterTemplatePagesForPortal(pages, 'desktop').map(page => page.pattern)).toEqual(['desktop.crud-table'])
    expect(filterTemplatePagesForPortal(pages, 'dual')).toHaveLength(2)

    const mobileDefaults = buildDefaultTemplatePages('mobile', zh)
    expect(mobileDefaults.every(page => page.pattern.startsWith('mobile.'))).toBe(true)
    const desktopDefaults = buildDefaultTemplatePages('desktop', zh)
    expect(desktopDefaults.every(page => page.pattern.startsWith('desktop.'))).toBe(true)
    const dualDefaults = buildDefaultTemplatePages('dual', zh)
    expect(dualDefaults.some(page => page.portal === 'user')).toBe(true)
    expect(dualDefaults.some(page => page.portal === 'admin')).toBe(true)
  })
})

describe('模板 Studio 文档', () => {
  it('精调页以 <style> 开头时，页面样式仍完整保留在文档里', () => {
    const customHtml = '<style>@scope (section[data-tpl-page-id="tpl-page-2"]) { .demo { color: red; } }</style><div class="demo">内容</div>'
    const created = createUserTemplate(draft({
      pages: [
        { name: '库存总览', pattern: 'desktop.dashboard', portal: 'single' },
        { name: '设备台账', pattern: 'desktop.crud-table', portal: 'single', customHtml },
      ],
    }))
    const document = buildTemplateStudioDocument({
      template: created.created,
      activePageIndex: 1,
      library: resolvePrototypeLibrary(DEFAULT_PROTOTYPE_LIBRARY_ID),
      theme: 'light',
      t: zh,
    })

    expect(document.html).toContain('@scope (section[data-tpl-page-id="tpl-page-2"])')
    expect(document.html).toContain('.demo { color: red; }')
    expect(document.html).toContain('<div class="demo">内容</div>')
  })
})
