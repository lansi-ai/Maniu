/** T-403：原生离线 UX 知识库的检索、格式化与数据完备性。 */
import { describe, expect, it } from 'vitest'

import { PROTOTYPE_SCENES } from '../src/prototype/recommend.ts'
import {
  COMPONENT_UX_PATTERNS,
  INDUSTRY_DESIGN_RECIPES,
  UX_CORE_PRINCIPLES,
  formatUxComponentTip,
  formatUxGuidanceBlock,
  retrieveUxGuidance,
} from '../src/prototype/ux-knowledge.ts'

describe('UX 知识库数据', () => {
  it('核心原则、行业配方与组件模式达到约定规模', () => {
    expect(UX_CORE_PRINCIPLES).toHaveLength(6)
    expect(INDUSTRY_DESIGN_RECIPES.length).toBeGreaterThanOrEqual(12)
    expect(COMPONENT_UX_PATTERNS.length).toBeGreaterThanOrEqual(10)
    expect(new Set(INDUSTRY_DESIGN_RECIPES.map(recipe => recipe.id)).size)
      .toBe(INDUSTRY_DESIGN_RECIPES.length)
    expect(new Set(COMPONENT_UX_PATTERNS.map(pattern => pattern.id)).size)
      .toBe(COMPONENT_UX_PATTERNS.length)
  })

  it('行业只映射现有原型场景，且都带布局、图表与反模式', () => {
    for (const recipe of INDUSTRY_DESIGN_RECIPES) {
      expect(PROTOTYPE_SCENES).toContain(recipe.recommendedScene)
      expect(recipe.keywords.length).toBeGreaterThan(0)
      expect(recipe.layoutGuidance.trim()).not.toBe('')
      expect(recipe.chartGuidance.trim()).not.toBe('')
      expect(recipe.antiPatterns.length).toBeGreaterThan(0)
    }
    for (const pattern of COMPONENT_UX_PATTERNS) {
      expect(pattern.keywords.length).toBeGreaterThan(0)
      expect(pattern.structure.trim()).not.toBe('')
      expect(pattern.interaction.trim()).not.toBe('')
      expect(pattern.tokenTips).toContain('--')
    }
  })

  it('静态数据不包含任何外链', () => {
    const serialized = JSON.stringify({ INDUSTRY_DESIGN_RECIPES, COMPONENT_UX_PATTERNS, UX_CORE_PRINCIPLES })
    expect(serialized).not.toMatch(/https?:\/\//u)
  })
})

describe('retrieveUxGuidance 检索', () => {
  it('商城首页轮播同时命中电商配方与轮播组件', () => {
    const bundle = retrieveUxGuidance({ query: '商城首页顶部改成轮播图', device: 'mobile' })
    expect(bundle.industry?.id).toBe('ecommerce')
    expect(bundle.components[0]?.id).toBe('carousel')
    expect(bundle.principles.length).toBeGreaterThanOrEqual(3)
    expect(bundle.principles.length).toBeLessThanOrEqual(4)
  })

  it('医疗挂号、IoT 监控与金融报表命中对应配方且都给出图表口径', () => {
    const cases: readonly (readonly [string, string])[] = [
      ['医疗挂号', 'healthcare'],
      ['IoT 设备监控', 'iot'],
      ['金融报表', 'finance'],
    ]
    for (const [query, id] of cases) {
      const bundle = retrieveUxGuidance({ query })
      expect(bundle.industry?.id).toBe(id)
      expect(bundle.industry?.chartGuidance.trim()).not.toBe('')
      expect(formatUxGuidanceBlock(bundle)).toContain('图表')
    }
  })

  it('普通改字改色不命中组件，格式化返回空串', () => {
    const bundle = retrieveUxGuidance({ query: '把浏览改成分类' })
    expect(bundle.industry).toBeUndefined()
    expect(bundle.components).toEqual([])
    expect(formatUxGuidanceBlock(bundle)).toBe('')
    expect(formatUxComponentTip(bundle)).toBe('')
  })

  it('默认最多两条组件，可用 maxComponents 收窄', () => {
    const query = '轮播图、双列卡、筛选排序、步骤向导、弹窗与空状态'
    expect(retrieveUxGuidance({ query }).components).toHaveLength(2)
    expect(retrieveUxGuidance({ query, maxComponents: 1 }).components).toHaveLength(1)
  })

  it('按设备给 3 到 4 条原则，并且同样输入结果稳定', () => {
    const query = '商城首页顶部改成轮播图'
    const counts = (['mobile', 'desktop', 'responsive'] as const)
      .map(device => retrieveUxGuidance({ query, device }).principles.length)
    for (const count of counts) {
      expect(count).toBeGreaterThanOrEqual(3)
      expect(count).toBeLessThanOrEqual(4)
    }
    expect(retrieveUxGuidance({ query, device: 'responsive' }))
      .toEqual(retrieveUxGuidance({ query, device: 'responsive' }))
  })
})

describe('formatUxGuidanceBlock 输出', () => {
  it('紧凑块严格不超过 600 字符且不含外链', () => {
    const bundle = retrieveUxGuidance({
      query: '商城首页顶部改成轮播图，商品双列卡，筛选排序，空状态与骨架',
      device: 'responsive',
      maxComponents: 5,
    })
    const block = formatUxGuidanceBlock(bundle)
    expect(block.length).toBeGreaterThan(0)
    expect(block.length).toBeLessThanOrEqual(600)
    expect(block.length).toBeLessThanOrEqual(650)
    expect(block).not.toMatch(/https?:\/\//u)
    expect(block).toContain('行业·电商零售')
  })

  it('单条组件要点不超过 180 字符', () => {
    const bundle = retrieveUxGuidance({ query: '轮播图', maxComponents: 1 })
    const tip = formatUxComponentTip(bundle)
    expect(tip).toContain('轮播')
    expect(tip.length).toBeLessThanOrEqual(180)
  })
})
