/** 功能蓝图：字段校验、原子读写、按导航分组分片与余数重平衡。 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

import {
  blueprintFeaturesOf, blueprintPath, needsSharding, parseBlueprint, partitionFeatures, readBlueprint, writeBlueprint,
} from '../src/prototype/blueprint.js'
import type { BlueprintFeature } from '../src/prototype/blueprint.js'

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

function makeRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'lcoder-blueprint-'))
  dirs.push(dir)
  return dir
}

function feature(id: string, name = id, navGroup = '默认'): BlueprintFeature {
  return { id, name, navGroup, mustHave: ['form'], keyRules: ['必填校验'] }
}

function blueprintOf(user: readonly unknown[], admin: readonly unknown[] = []): unknown {
  return { version: 1, generatedAt: '2026-11-28T00:00:00.000Z', portals: { user, admin } }
}

describe('parseBlueprint', () => {
  it('接受两端功能并补全缺省端', () => {
    const blueprint = parseBlueprint(blueprintOf([feature('user.login', '登录', '账号')]))
    expect(blueprint.version).toBe(1)
    expect(blueprintFeaturesOf(blueprint, 'user')).toHaveLength(1)
    expect(blueprintFeaturesOf(blueprint, 'admin')).toEqual([])
  })

  it('接受模型以 JSON 字符串传来的蓝图，并归一化版本与 mustHave 写法', () => {
    const text = JSON.stringify({
      version: '1',
      portals: { user: [{ ...feature('user.login', '登录', '账号'), mustHave: [' Form ', 'TABLE'] }] },
    })
    const blueprint = parseBlueprint(text)
    expect(blueprint.version).toBe(1)
    expect(blueprintFeaturesOf(blueprint, 'user')[0]?.mustHave).toEqual(['form', 'table'])
    expect(Number.isNaN(Date.parse(blueprint.generatedAt))).toBe(false)
  })

  it('version 缺省补 1，其他取值仍拒绝；坏 JSON 字符串给出中文原因', () => {
    const withoutVersion = parseBlueprint({ portals: { user: [feature('user.a')] } })
    expect(withoutVersion.version).toBe(1)
    expect(() => parseBlueprint({ version: '2', portals: { user: [feature('user.a')] } })).toThrow(/version 必须是 1/)
    expect(() => parseBlueprint('{ version: 1 }')).toThrow(/blueprint 不是合法 JSON/)
    expect(() => parseBlueprint('   ')).toThrow(/blueprint 是空字符串/)
  })

  it('只给一端也可以，但两端都空要拒收', () => {
    const adminOnly = parseBlueprint({ version: 1, generatedAt: '2026-11-28T00:00:00.000Z', portals: { admin: [feature('admin.member')] } })
    expect(blueprintFeaturesOf(adminOnly, 'admin')).toHaveLength(1)
    expect(blueprintFeaturesOf(adminOnly, 'user')).toEqual([])
    expect(() => parseBlueprint(blueprintOf([], []))).toThrow(/至少要包含 1 个功能/)
  })

  it('版本、端名、必填文本与 id 唯一都要拦下并给出中文原因', () => {
    expect(() => parseBlueprint({ version: 2, portals: { user: [feature('user.a')] } })).toThrow(/version 必须是 1/)
    expect(() => parseBlueprint({ version: 1, portals: { owner: [feature('owner.a')] } })).toThrow(/未知端「owner」/)
    expect(() => parseBlueprint(blueprintOf([{ ...feature('user.a'), name: '  ' }]))).toThrow(/name 必须是非空文本/)
    expect(() => parseBlueprint(blueprintOf([{ ...feature('user.a'), navGroup: '' }]))).toThrow(/navGroup 必须是非空文本/)
    expect(() => parseBlueprint(blueprintOf([feature('user.a'), feature('user.a', '另一项')]))).toThrow(/「user.a」重复/)
  })

  it('可选的 pattern 去空白、限 1–40 字符并只接受小写标识；空值或缺省时省略字段', () => {
    const withPattern = parseBlueprint(blueprintOf([
      { ...feature('user.home'), pattern: '  mobile.home  ' },
      { ...feature('user.grid'), pattern: '' },
      feature('user.legacy'),
    ]))
    const [home, grid, legacy] = blueprintFeaturesOf(withPattern, 'user')
    expect(home?.pattern).toBe('mobile.home')
    expect(grid === undefined ? 'missing' : 'pattern' in grid).toBe(false)
    expect(legacy === undefined ? 'missing' : 'pattern' in legacy).toBe(false)

    expect(() => parseBlueprint(blueprintOf([{ ...feature('user.a'), pattern: 'mobile home' }])))
      .toThrow(/pattern「mobile home」只能使用小写字母/)
    expect(() => parseBlueprint(blueprintOf([{ ...feature('user.a'), pattern: 'Mobile.Home' }])))
      .toThrow(/只能使用小写字母/)
    expect(() => parseBlueprint(blueprintOf([{ ...feature('user.a'), pattern: 'a'.repeat(41) }])))
      .toThrow(/不能超过 40 个字符/)
    expect(() => parseBlueprint(blueprintOf([{ ...feature('user.a'), pattern: 7 }])))
      .toThrow(/pattern 必须是文本/)
  })

  it('mustHave 只认五类，keyRules 必须是字符串数组', () => {
    expect(() => parseBlueprint(blueprintOf([{ ...feature('user.a'), mustHave: ['wizard'] }]))).toThrow(/未知项「wizard」/)
    expect(() => parseBlueprint(blueprintOf([{ ...feature('user.a'), keyRules: [1] }]))).toThrow(/keyRules 必须是字符串数组/)
    const parsed = parseBlueprint(blueprintOf([{ ...feature('user.a'), mustHave: ['form', 'form', 'table'], keyRules: [' 规则 ', ''] }]))
    expect(blueprintFeaturesOf(parsed, 'user')[0]?.mustHave).toEqual(['form', 'table'])
    expect(blueprintFeaturesOf(parsed, 'user')[0]?.keyRules).toEqual(['规则'])
  })
})

describe('蓝图读写', () => {
  it('写到 __project__/blueprint.json，读回同一份；没有文件时返回 undefined', () => {
    const root = makeRoot()
    expect(readBlueprint(root)).toBeUndefined()
    const blueprint = parseBlueprint(blueprintOf([feature('user.login', '登录', '账号')]))
    const path = writeBlueprint(root, blueprint)
    expect(path).toBe(blueprintPath(root))
    expect(path.endsWith(join('prototypes', '__project__', 'blueprint.json'))).toBe(true)
    expect(readBlueprint(root)).toEqual(blueprint)
  })

  it('磁盘上是坏 JSON 时点名蓝图层，不静默当没有蓝图', () => {
    const root = makeRoot()
    const blueprint = parseBlueprint(blueprintOf([feature('user.a')]))
    writeBlueprint(root, blueprint)
    const target = blueprintPath(root)
    // 覆盖成半截 JSON，模拟手改坏文件。
    writeFileSync(target, '{ not json', 'utf8')
    expect(() => readBlueprint(root)).toThrow(/蓝图文件不是合法 JSON/)
  })
})

describe('partitionFeatures', () => {
  it('0、3、6 个功能都不分片，编号固定 c1', () => {
    for (const count of [0, 3, 6]) {
      const features = Array.from({ length: count }, (_unused, index) => feature(`user.f${String(index)}`))
      const chunks = partitionFeatures(features)
      expect(chunks).toHaveLength(1)
      expect(chunks[0]?.chunkId).toBe('c1')
      expect(chunks[0]?.features).toHaveLength(count)
      expect(needsSharding(features)).toBe(false)
    }
    expect(needsSharding(Array.from({ length: 7 }, (_unused, index) => feature(`user.f${String(index)}`)))).toBe(true)
  })

  it('16 个功能按导航分组聚合，切成 4 片每片 4 个且顺序稳定', () => {
    const groups = ['账号', '商品', '订单', '会员']
    // 交错输入；分组内仍按原始顺序排列。
    const features: BlueprintFeature[] = []
    for (let round = 0; round < 4; round += 1) {
      for (const [index, group] of groups.entries()) {
        features.push(feature(`user.${String(index)}-${String(round)}`, `${group}${String(round)}`, group))
      }
    }
    const chunks = partitionFeatures(features)
    expect(chunks.map(chunk => chunk.chunkId)).toEqual(['c1', 'c2', 'c3', 'c4'])
    expect(chunks.map(chunk => chunk.features.length)).toEqual([4, 4, 4, 4])
    // 每片一个导航分组，片内保持原始轮次顺序。
    expect(chunks.map(chunk => chunk.features[0]?.navGroup)).toEqual(['账号', '商品', '订单', '会员'])
    for (const chunk of chunks) {
      expect(new Set(chunk.features.map(item => item.navGroup)).size).toBe(1)
      expect(chunk.features.map(item => item.name)).toEqual([0, 1, 2, 3].map(round => `${chunk.features[0]?.navGroup ?? ''}${String(round)}`))
    }
    // 全部功能一个不少，且保持分组内的原始顺序。
    expect(chunks.flatMap(chunk => chunk.features)).toHaveLength(16)
  })

  it('9、10、13 个功能都不会留下 1 到 2 个的碎片', () => {
    const sizes = (count: number): number[] => partitionFeatures(
      Array.from({ length: count }, (_unused, index) => feature(`user.f${String(index)}`, `功能${String(index)}`, `组${String(index)}`)),
    ).map(chunk => chunk.features.length)
    expect(sizes(7)).toEqual([4, 3])
    expect(sizes(9)).toEqual([3, 3, 3])
    expect(sizes(10)).toEqual([4, 3, 3])
    expect(sizes(13)).toEqual([4, 3, 3, 3])
    expect(sizes(16)).toEqual([4, 4, 4, 4])
  })

  it('chunkSize 只接受 3 或 4', () => {
    expect(() => partitionFeatures([feature('user.a')], 5)).toThrow(/chunkSize 只能取 3 或 4/)
    expect(partitionFeatures([feature('user.a')], 3)[0]?.chunkId).toBe('c1')
  })
})
