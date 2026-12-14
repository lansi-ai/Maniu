/** 原型生成推荐：场景、双端范围、素材库推荐与错配修复。 */
import { describe, expect, it } from 'vitest'

import { BUILTIN_PROTOTYPE_LIBRARIES } from '../src/prototype/libraries.ts'
import {
  ADMIN_BIAS_PRESETS,
  biasMismatch,
  biasRuleFor,
  inferBias,
  portalMismatch,
  rankLibraries,
  recommendPortalDevice,
  recommendPrototype,
  sceneLabelKey,
  USER_BIAS_PRESETS,
  type PrototypeBiasId,
  type PrototypeRecommendationRequirement,
} from '../src/prototype/recommend.ts'

const LIBS = BUILTIN_PROTOTYPE_LIBRARIES

describe('recommendPrototype 范围与场景推断', () => {
  it('纯消费商城需求只生成用户端，推荐柔和卡片与手机端', () => {
    const recommendation = recommendPrototype({
      requirements: [{ title: '自营商城', text: '商品列表、购物车、下单与支付流程。' }],
      libraries: LIBS,
    })
    expect(recommendation.sceneId).toBe('mall')
    expect(recommendation.scope).toBe('user')
    expect(recommendation.portals).toHaveLength(1)
    expect(recommendation.portals[0]).toMatchObject({
      portal: 'user',
      libraryId: 'soft-card',
      device: 'mobile',
      darkTheme: true,
    })
    expect(sceneLabelKey(recommendation.sceneId)).toBe('prototypePage.sceneMall')
  })

  it('纯后台审批需求只生成管理端，推荐经典规整与桌面端', () => {
    const recommendation = recommendPrototype({
      requirements: [{ title: '报销审批后台', text: '员工提交报销，管理员审批并配置权限。' }],
      libraries: LIBS,
    })
    expect(recommendation.sceneId).toBe('admin')
    expect(recommendation.scope).toBe('admin')
    expect(recommendation.portals).toHaveLength(1)
    expect(recommendation.portals[0]).toMatchObject({ portal: 'admin', libraryId: 'crisp-compact', device: 'desktop' })
  })

  it('同时出现用户端与管理端词表时推断双端，并各给一套素材库', () => {
    const requirements: readonly PrototypeRecommendationRequirement[] = [{
      title: '商城订单',
      text: '用户在商城下单购买商品；商家后台管理发货并审批售后。',
    }]
    const recommendation = recommendPrototype({ requirements, libraries: LIBS })
    expect(recommendation.scope).toBe('both')
    expect(recommendation.portals.map(plan => plan.portal)).toEqual(['user', 'admin'])
    expect(recommendation.portals.map(plan => plan.libraryId)).toEqual(['soft-card', 'crisp-compact'])
    expect(recommendation.portals.map(plan => plan.device)).toEqual(['mobile', 'desktop'])
  })

  it('用户端默认手机端，只有明确桌面/PC 工具需求才推荐桌面端', () => {
    expect(recommendPortalDevice('user', [{ title: '会员商城', text: '商品浏览与下单。' }])).toBe('mobile')
    expect(recommendPortalDevice('user', [{
      title: '桌面工具',
      text: '这是一个 PC 端桌面软件，带 Windows 客户端。',
    }])).toBe('desktop')
    expect(recommendPortalDevice('admin', [{ title: '商城', text: '商品与订单。' }])).toBe('desktop')
    expect(recommendPrototype({
      requirements: [{ title: '桌面工具', text: 'PC 端桌面应用，管理本地文件。' }],
      libraries: LIBS,
    }).portals[0]?.device).toBe('desktop')
  })

  it('推荐是纯函数：同样输入得到同样结果，缺失的推荐库回落到可用库', () => {
    const input = {
      requirements: [{ title: '数据看板', text: '指标卡、报表与图表分析。' }],
      libraries: LIBS.filter(library => library.id !== 'modern-glass'),
    }
    const first = recommendPrototype(input)
    const second = recommendPrototype(input)
    expect(second).toEqual(first)
    expect(LIBS.some(library => library.id === first.portals[0]?.libraryId)).toBe(true)
    expect(first.sceneId).toBe('dashboard')
  })
})

describe('portalMismatch 错配提示与一键修复', () => {
  const mall = recommendPrototype({
    requirements: [{ title: '自营商城', text: '商品列表、购物车、下单与支付流程。' }],
    libraries: LIBS,
  })

  it('商城用户端选现代微光被判错配，修复结果直接给出柔和卡片', () => {
    const mismatch = portalMismatch({
      portal: 'user',
      sceneId: 'mall',
      libraryId: 'modern-glass',
      libraries: LIBS,
      recommendation: mall,
    })
    expect(mismatch).not.toBeNull()
    expect(mismatch?.messageKey).toBe('prototypePage.recommendMismatch')
    expect(mismatch?.params).toMatchObject({
      portal: 'user',
      scene: 'mall',
      libraryId: 'modern-glass',
      recommendedLibraryId: 'soft-card',
    })
    expect(mismatch?.fix).toMatchObject({ portal: 'user', libraryId: 'soft-card', sceneId: 'mall' })
  })

  it('商城用户端选柔和卡片不错配；管理端选柔和卡片错配并改回经典规整', () => {
    expect(portalMismatch({
      portal: 'user',
      sceneId: 'mall',
      libraryId: 'soft-card',
      libraries: LIBS,
      recommendation: mall,
    })).toBeNull()

    const adminMismatch = portalMismatch({
      portal: 'admin',
      sceneId: 'mall',
      libraryId: 'soft-card',
      libraries: LIBS,
      recommendation: mall,
    })
    expect(adminMismatch?.fix.libraryId).toBe('crisp-compact')
  })

  it('未知素材库不做无依据的错配判断', () => {
    expect(portalMismatch({
      portal: 'user',
      sceneId: 'mall',
      libraryId: 'not-exists',
      libraries: LIBS,
      recommendation: mall,
    })).toBeNull()
  })
})

describe('业务偏向规则、稳定排序与动态错配', () => {
  it('用户端四个预设与管理端三个预设各自提供可选项', () => {
    expect(USER_BIAS_PRESETS.map(preset => preset.id)).toEqual(['mall', 'community', 'tool', 'dashboard'])
    expect(ADMIN_BIAS_PRESETS.map(preset => preset.id)).toEqual(['admin', 'dashboard', 'tool'])
  })

  it('按确认口径给出各偏向的推荐库与不推荐库', () => {
    const cases: readonly (readonly [PrototypeBiasId, string, readonly string[]])[] = [
      ['mall', 'soft-card', ['crisp-compact', 'retro-winform', 'rpg-fantasy']],
      ['community', 'soft-card', ['crisp-compact', 'retro-winform']],
      ['tool', 'minimal-linear', ['soft-card', 'rpg-fantasy', 'pixel-8bit']],
      ['dashboard', 'modern-glass', ['soft-card', 'retro-winform', 'rpg-fantasy']],
      ['admin', 'crisp-compact', ['soft-card', 'pixel-8bit', 'rpg-fantasy']],
    ]
    for (const [id, recommended, avoid] of cases) {
      const rule = biasRuleFor('user', { kind: 'preset', id })
      expect(rule.recommendedLibraryId).toBe(recommended)
      expect(rule.avoidLibraryIds).toEqual(avoid)
      expect(rule.device).toBe('mobile')
    }
  })

  it('自定义偏向按端兜底：用户端现代微光无禁令，管理端避开柔和卡片与 RPG', () => {
    const user = biasRuleFor('user', { kind: 'custom', text: '高端酒旅营销页' })
    expect(user.id).toBe('custom')
    expect(user.customText).toBe('高端酒旅营销页')
    expect(user.recommendedLibraryId).toBe('modern-glass')
    expect(user.avoidLibraryIds).toEqual([])
    expect(user.device).toBe('mobile')

    const admin = biasRuleFor('admin', { kind: 'custom', text: '内部审批台' })
    expect(admin.recommendedLibraryId).toBe('crisp-compact')
    expect(admin.avoidLibraryIds).toEqual(['soft-card', 'rpg-fantasy'])
    expect(admin.device).toBe('desktop')

    // 自定义文本清空后回落到该端默认预设。
    expect(biasRuleFor('admin', { kind: 'custom', text: '   ' }).id).toBe('admin')
  })

  it('排序稳定且只依赖推荐清单：同档保持输入顺序，重复计算不漂移', () => {
    const rule = biasRuleFor('user', { kind: 'preset', id: 'mall' })
    const first = rankLibraries(LIBS, rule).map(library => library.id)
    const second = rankLibraries(LIBS, rule).map(library => library.id)
    expect(second).toEqual(first)
    expect(first).toEqual([
      'soft-card', 'modern-glass', 'minimal-linear', 'pixel-8bit',
      'bento-pro', 'fintech-trust', 'warm-editorial', 'cyber-dashboard',
      'crisp-compact', 'retro-winform', 'rpg-fantasy',
    ])

    // 换成倒序输入时，同档仍按新输入顺序排列，不会因为推荐库被选中而重排。
    const reversed = rankLibraries([...LIBS].reverse(), rule).map(library => library.id)
    expect(reversed[0]).toBe('soft-card')
    expect(reversed.slice(-3)).toEqual(['rpg-fantasy', 'retro-winform', 'crisp-compact'])
  })

  it('错配提示跟随当前偏向即时计算，修复目标就是推荐库', () => {
    const mallRule = biasRuleFor('user', { kind: 'preset', id: 'mall' })
    const mismatch = biasMismatch({ rule: mallRule, libraryId: 'crisp-compact', libraries: LIBS })
    expect(mismatch).toMatchObject({
      messageKey: 'prototypePage.regenMismatch',
      libraryId: 'crisp-compact',
      recommendedLibraryId: 'soft-card',
      biasLabelKey: 'prototypePage.biasMall',
      biasLabelText: '',
    })
    expect(biasMismatch({ rule: mallRule, libraryId: 'soft-card', libraries: LIBS })).toBeNull()

    const adminRule = biasRuleFor('admin', { kind: 'preset', id: 'admin' })
    expect(biasMismatch({ rule: adminRule, libraryId: 'rpg-fantasy', libraries: LIBS })?.recommendedLibraryId)
      .toBe('crisp-compact')
    expect(biasMismatch({ rule: adminRule, libraryId: 'not-exists', libraries: LIBS })).toBeNull()

    const customRule = biasRuleFor('user', { kind: 'custom', text: '极简叙事' })
    const customMismatch = biasMismatch({ rule: customRule, libraryId: 'modern-glass', libraries: LIBS })
    expect(customMismatch).toBeNull()
  })

  it('需求文本只用于推断初始偏向：商城需求在两端分别落到商城与企业后台', () => {
    const requirements: readonly PrototypeRecommendationRequirement[] = [{
      title: '自营商城',
      text: '商品列表、购物车、下单、支付与优惠券。',
    }]
    expect(inferBias('user', requirements)).toBe('mall')
    expect(inferBias('admin', requirements)).toBe('admin')

    const dashboard: readonly PrototypeRecommendationRequirement[] = [{ title: '经营看板', text: '指标卡与报表分析。' }]
    expect(inferBias('user', dashboard)).toBe('dashboard')
    expect(inferBias('admin', dashboard)).toBe('dashboard')

    const tool: readonly PrototypeRecommendationRequirement[] = [{ title: '文档工作台', text: '知识库与协作编辑器。' }]
    expect(inferBias('user', tool)).toBe('tool')
    expect(inferBias('admin', tool)).toBe('tool')
  })
})
