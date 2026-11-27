/** 原型生成推荐：场景、双端范围、素材库推荐与错配修复。 */
import { describe, expect, it } from 'vitest'

import { BUILTIN_PROTOTYPE_LIBRARIES } from '../src/prototype/libraries.ts'
import {
  portalMismatch,
  recommendPrototype,
  sceneLabelKey,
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
