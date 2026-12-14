/** 蓝图 × PRD 覆盖核对：业务章节与功能清单表的候选提取、元信息过滤与词块匹配。 */
import { describe, expect, it } from 'vitest'

import { parseBlueprint } from '../src/prototype/blueprint.js'
import type { BlueprintFeature } from '../src/prototype/blueprint.js'
import { auditBlueprintAgainstPrd } from '../src/prototype/blueprint-audit.js'

function feature(id: string, name: string, navGroup: string, keyRules: readonly string[] = []): BlueprintFeature {
  return { id, name, navGroup, mustHave: ['form'], keyRules }
}

function blueprintOf(user: readonly BlueprintFeature[], admin: readonly BlueprintFeature[] = []) {
  return parseBlueprint({ version: 1, generatedAt: '2026-11-28T00:00:00.000Z', portals: { user, admin } })
}

const PRD = [
  '# 自营商城',
  '',
  '## 商品列表',
  '展示在售商品。',
  '',
  '## 登录',
  '邮箱与验证码登录。',
  '',
  '## 发货物流',
  '发货后展示物流轨迹。',
  '',
  '## 变更记录',
  '| 版本 | 日期 |',
  '| --- | --- |',
  '| 1.0 | 2026-11-01 |',
  '',
  '## 术语',
  'SKU：库存单位。',
  '',
  '## 附录 A',
  '参考资料。',
].join('\n')

describe('auditBlueprintAgainstPrd', () => {
  it('PRD 业务章节都被蓝图覆盖时通过，元信息章节不计入候选', () => {
    const blueprint = blueprintOf([
      feature('user.goods', '商品列表', '商品', ['支持价格排序']),
      feature('user.login', '登录', '账号', ['邮箱必填']),
      feature('user.shipping', '发货物流', '订单', ['展示物流轨迹']),
    ])
    const coverage = auditBlueprintAgainstPrd(blueprint, PRD)
    expect(coverage.totalCandidates).toBe(3)
    expect(coverage.coveredCount).toBe(3)
    expect(coverage.uncoveredItems).toEqual([])
    expect(coverage.coverageRate).toBe(1)
  })

  it('遗漏「登录」「发货物流」时点名未覆盖项，覆盖率保留两位小数', () => {
    const blueprint = blueprintOf([feature('user.goods', '商品列表', '商品')])
    const coverage = auditBlueprintAgainstPrd(blueprint, PRD)
    expect(coverage.totalCandidates).toBe(3)
    expect(coverage.coveredCount).toBe(1)
    expect(coverage.uncoveredItems).toEqual(['登录', '发货物流'])
    expect(coverage.coverageRate).toBe(0.33)
  })

  it('只有元信息章节或纯文字需求时没有候选，按全覆盖处理', () => {
    const metaOnly = ['## 系统范围', '## 版本', '## 变更记录', '## 修订历史', '## 术语', '## 附录'].join('\n')
    expect(auditBlueprintAgainstPrd(blueprintOf([feature('user.a', '任意', '默认')]), metaOnly)).toMatchObject({
      totalCandidates: 0,
      coveredCount: 0,
      uncoveredItems: [],
      coverageRate: 1,
    })
    expect(auditBlueprintAgainstPrd(blueprintOf([feature('user.a', '任意', '默认')]), '一段没有标题的正文。')).toMatchObject({
      totalCandidates: 0,
      coverageRate: 1,
    })
  })

  it('功能清单表按模块列与功能列提取候选，并能被同名功能覆盖', () => {
    const table = [
      '# 商城后台',
      '',
      '## 功能清单',
      '| 模块 | 功能 | 说明 |',
      '| --- | --- | --- |',
      '| 订单 | 退款处理 | 支持部分退款 |',
      '| 商品 | 上架下架 | 批量操作 |',
    ].join('\n')
    const covered = auditBlueprintAgainstPrd(blueprintOf([
      feature('admin.refund', '退款处理', '订单'),
      feature('admin.goods', '上架下架', '商品'),
    ]), table)
    expect(covered.totalCandidates).toBe(2)
    expect(covered.uncoveredItems).toEqual([])

    const partial = auditBlueprintAgainstPrd(blueprintOf([feature('admin.refund', '退款处理', '订单')]), table)
    expect(partial.uncoveredItems).toEqual(['商品 上架下架'])
  })

  it('不是功能清单的表格不产生候选', () => {
    const versionTable = [
      '## 版本',
      '| 版本 | 日期 |',
      '| --- | --- |',
      '| 1.0 | 2026-11-01 |',
    ].join('\n')
    expect(auditBlueprintAgainstPrd(blueprintOf([feature('user.a', '任意', '默认')]), versionTable).totalCandidates).toBe(0)
  })

  it('「商品管理」这类章节可由导航分组「商品」与功能名共同覆盖', () => {
    const coverage = auditBlueprintAgainstPrd(
      blueprintOf([feature('user.goods', '商品列表', '商品')]),
      '## 商品管理\n\n维护商品。\n',
    )
    expect(coverage.totalCandidates).toBe(1)
    expect(coverage.uncoveredItems).toEqual([])
  })

  it('英文标题与英文蓝图为单词级匹配，忽略大小写', () => {
    const coverage = auditBlueprintAgainstPrd(
      blueprintOf([feature('user.login', 'Login', 'Account')]),
      '### Login Flow\n\nEmail login.\n',
    )
    expect(coverage.uncoveredItems).toEqual([])
  })
})
