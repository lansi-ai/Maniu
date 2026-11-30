/** 分片装配与分片工具：脚本内联顺序、运行时可执行、覆盖率点名、齐全后自动装配。 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'

import { afterAll, describe, expect, it } from 'vitest'

import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { createRequirement } from '../src/kernel/requirement-store.js'
import type { BlueprintFeature } from '../src/prototype/blueprint.js'
import { validatePrototypeHtml } from '../src/prototype/quality.js'
import { assembleDualPortalHtml, assemblePortalModules, injectPrototypeRuntimeShell } from '../src/prototype/runtime-shell.js'
import { readPrototypePortalHtml, readStagedPrototype } from '../src/prototype/store.js'
import { createPrototypeTools } from '../src/tools/prototype-tools.js'

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

const DEMO = fileURLToPath(new URL('../fixtures/demo', import.meta.url))
const REQ = '# 原型测试需求\n\n一段正文。\n'

function makeSpec(): string {
  const repo = mkdtempSync(join(tmpdir(), 'lcoder-proto-chunk-'))
  dirs.push(repo)
  cpSync(DEMO, repo, { recursive: true })
  const spec = join(repo, '.spec')
  createRequirement(spec, { title: '原型测试需求', content: REQ, opened_at: '2026-11-28T00:00:00.000Z' })
  return spec
}

function toolOf(spec: string, name: string): ToolDefinition {
  const tool = createPrototypeTools(spec).find(item => item.name === name)
  if (tool === undefined) throw new Error(`没有 ${name}`)
  return tool
}

async function call(spec: string, name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  return toolOf(spec, name).execute(args, {} as Parameters<ToolDefinition['execute']>[1]) as Promise<Record<string, unknown>>
}

/** 测试蓝图：两端功能与工作单一致。 */
interface TestBlueprint {
  readonly version: 1
  readonly generatedAt: string
  readonly portals: {
    readonly user: readonly BlueprintFeature[]
    readonly admin: readonly BlueprintFeature[]
  }
}

const BLUEPRINT: TestBlueprint = {
  version: 1,
  generatedAt: '2026-11-28T00:00:00.000Z',
  portals: {
    user: [
      { id: 'user.login', name: '登录', navGroup: '账号', mustHave: ['form'], keyRules: ['邮箱必填'] },
      { id: 'user.list', name: '订单列表', navGroup: '订单', mustHave: ['table', 'filter'], keyRules: ['按状态筛选'] },
      { id: 'user.mine', name: '我的', navGroup: '账号', mustHave: ['action'], keyRules: ['显示余额'] },
    ],
    admin: [
      { id: 'admin.audit', name: '审核', navGroup: '审核', mustHave: ['table'], keyRules: ['批量通过'] },
    ],
  },
}

function shellHtml(label: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>原型测试需求</title><style>:root{--accent:#e1251b}body{color:var(--accent)}</style></head><body><nav>${label}导航 原型测试需求</nav><main class="view" id="app-view"><button id="nav-home">${label}</button></main></body></html>`
}

function chunkScript(ids: readonly string[]): string {
  return ids.map(id => [
    `window.__lcoderModules['${id}'] = function () {`,
    "  var host = document.getElementById('app-view')",
    `  if (host) host.textContent = '原型测试需求 ${id}'`,
    '}',
  ].join('\n')).join('\n')
}

describe('assemblePortalModules', () => {
  const shell = shellHtml('用户端')

  it('按分片顺序内联脚本，转义 </script 并保持可执行', () => {
    const assembled = assemblePortalModules(shell, [
      { id: 'c1', content: "window.__lcoderModules['user.a'] = function () { return '<\\/script>' }" },
      { id: 'c2', content: "window.__lcoderModules['user.b'] = function () { return 'b' }" },
    ])

    const first = assembled.indexOf('data-lcoder-chunk="c1"')
    const second = assembled.indexOf('data-lcoder-chunk="c2"')
    expect(first).toBeGreaterThan(-1)
    expect(second).toBeGreaterThan(first)
    expect(assembled).not.toContain("'</script>'")
    expect(assembled.indexOf('</body>')).toBeGreaterThan(second)

    const sandbox: { window: { __lcoderModules: Record<string, () => string> } } = { window: { __lcoderModules: {} } }
    const scripts = [...assembled.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)].map(match => match[1] ?? '')
    expect(scripts).toHaveLength(2)
    for (const body of scripts) runInNewContext(body, sandbox)
    expect(Object.keys(sandbox.window.__lcoderModules).sort()).toEqual(['user.a', 'user.b'])
    expect(sandbox.window.__lcoderModules['user.a']?.()).toBe('</script>')
  })

  it('装配出的单端能过质量门禁，再与另一端装配成合法双端', () => {
    const user = assemblePortalModules(shell, [{ id: 'c1', content: chunkScript(['user.login', 'user.list', 'user.mine']) }])
    const admin = assemblePortalModules(shellHtml('管理端'), [{ id: 'c1', content: chunkScript(['admin.audit']) }])
    const single = validatePrototypeHtml(user, REQ, { requiredFeatures: BLUEPRINT.portals.user })
    expect(single.failed).toEqual([])
    const dual = assembleDualPortalHtml(user, admin)
    const report = validatePrototypeHtml(dual, REQ, {
      requireDualPortal: true,
      requiredFeatures: [...BLUEPRINT.portals.user, ...BLUEPRINT.portals.admin],
    })
    expect(report.failed).toEqual([])
    expect(dual).toContain('id="portal-user"')
    expect(dual).toContain('id="portal-admin"')
  })

  it('非法分片编号直接拒绝', () => {
    expect(() => assemblePortalModules(shell, [{ id: '../c1', content: '' }])).toThrow(/分片编号/)
  })
})

describe('prototype_blueprint', () => {
  it('校验后落盘，返回各端功能数、是否分片与建议分片清单', async () => {
    const spec = makeSpec()
    const result = await call(spec, 'prototype_blueprint', { blueprint: BLUEPRINT })
    expect(result).toMatchObject({ ok: true, path: '.spec/prototypes/__project__/blueprint.json' })
    expect(result.portals).toEqual({ user: 3, admin: 1 })
    expect(result.needs_sharding).toEqual({ user: false, admin: false })
    expect(result.chunks).toEqual({
      user: [{ chunkId: 'c1', featureIds: ['user.login', 'user.list', 'user.mine'] }],
      admin: [{ chunkId: 'c1', featureIds: ['admin.audit'] }],
    })
    expect(existsSync(join(spec, 'prototypes', '__project__', 'blueprint.json'))).toBe(true)
  })

  it('PRD 功能章节覆盖不足时拒收且不落盘，通过时回执带 coverage', async () => {
    const spec = makeSpec()
    createRequirement(spec, {
      title: '商城功能',
      content: [
        '# 商城功能',
        '',
        '## 登录',
        '邮箱与验证码登录。',
        '',
        '## 发货物流',
        '发货后展示物流轨迹。',
        '',
        '## 商品列表',
        '展示在售商品。',
        '',
        '## 变更记录',
        '| 版本 | 日期 |',
        '| --- | --- |',
        '| 1.0 | 2026-11-01 |',
      ].join('\n'),
      opened_at: '2026-11-28T00:00:01.000Z',
    })

    const incomplete = await call(spec, 'prototype_blueprint', {
      blueprint: {
        version: 1,
        generatedAt: '2026-11-28T00:00:00.000Z',
        portals: {
          user: [{ id: 'user.goods', name: '商品列表', navGroup: '商品', mustHave: ['table'], keyRules: [] }],
        },
      },
    })
    expect(incomplete).toMatchObject({ ok: false, code: 'BLUEPRINT_INCOMPLETE' })
    expect(incomplete.uncovered).toEqual(['登录', '发货物流'])
    expect(incomplete.note).toContain('遗漏了 PRD')
    expect(existsSync(join(spec, 'prototypes', '__project__', 'blueprint.json'))).toBe(false)

    const passed = await call(spec, 'prototype_blueprint', {
      blueprint: {
        version: 1,
        generatedAt: '2026-11-28T00:00:00.000Z',
        portals: {
          user: [
            { id: 'user.goods', name: '商品列表', navGroup: '商品', mustHave: ['table'], keyRules: [] },
            { id: 'user.login', name: '登录', navGroup: '账号', mustHave: ['form'], keyRules: ['邮箱必填'] },
            { id: 'user.shipping', name: '发货物流', navGroup: '订单', mustHave: ['table'], keyRules: ['展示物流轨迹'] },
          ],
        },
      },
    })
    expect(passed.ok).toBe(true)
    expect(passed.coverage).toEqual({
      totalCandidates: 3,
      coveredCount: 3,
      uncoveredItems: [],
      coverageRate: 1,
    })
    expect(existsSync(join(spec, 'prototypes', '__project__', 'blueprint.json'))).toBe(true)
  })

  it('纯文字 PRD 没有功能候选时不拦截，回执 coverage 归零', async () => {
    const spec = makeSpec()
    const result = await call(spec, 'prototype_blueprint', { blueprint: BLUEPRINT })
    expect(result.ok).toBe(true)
    expect(result.coverage).toEqual({
      totalCandidates: 0,
      coveredCount: 0,
      uncoveredItems: [],
      coverageRate: 1,
    })
  })

  it('双端蓝图落盘时清空上一轮两端残留的外壳与分片', async () => {
    const spec = makeSpec()
    const portals = join(spec, 'prototypes', '__project__', 'portals')
    mkdirSync(join(portals, 'user', 'chunks'), { recursive: true })
    mkdirSync(join(portals, 'admin', 'chunks'), { recursive: true })
    writeFileSync(join(portals, 'user', 'shell.html'), '<html>上一轮用户端</html>')
    writeFileSync(join(portals, 'user', 'chunks', 'c1.js'), '上一轮用户分片')
    writeFileSync(join(portals, 'admin', 'shell.html'), '<html>上一轮管理端</html>')
    writeFileSync(join(portals, 'admin', 'chunks', 'c1.js'), '上一轮管理分片')
    writeFileSync(join(portals, 'admin.html'), '<html>上一轮管理端产物</html>')

    await call(spec, 'prototype_blueprint', { blueprint: BLUEPRINT })

    expect(existsSync(join(portals, 'user'))).toBe(false)
    expect(existsSync(join(portals, 'admin'))).toBe(false)
    expect(existsSync(join(portals, 'admin.html'))).toBe(false)
  })

  it('显式 supplement_portal 只清待补端，保留另一端现行产物', async () => {
    const spec = makeSpec()
    const portals = join(spec, 'prototypes', '__project__', 'portals')
    mkdirSync(join(portals, 'user', 'chunks'), { recursive: true })
    mkdirSync(join(portals, 'admin', 'chunks'), { recursive: true })
    writeFileSync(join(portals, 'user', 'shell.html'), '<html>已有用户端</html>')
    writeFileSync(join(portals, 'admin', 'shell.html'), '<html>旧管理端</html>')

    await call(spec, 'prototype_blueprint', { blueprint: BLUEPRINT, supplement_portal: 'admin' })

    expect(existsSync(join(portals, 'user', 'shell.html'))).toBe(true)
    expect(existsSync(join(portals, 'admin'))).toBe(false)
  })

  it('16 个功能给出 4 片每片 4 个；非法蓝图拒收且不落盘', async () => {
    const spec = makeSpec()
    const features = Array.from({ length: 16 }, (_unused, index) => ({
      id: `user.f${String(index)}`,
      name: `功能${String(index)}`,
      navGroup: ['账号', '商品', '订单', '会员'][index % 4] ?? '账号',
      mustHave: ['form'],
      keyRules: ['必填校验'],
    }))
    const result = await call(spec, 'prototype_blueprint', {
      blueprint: { version: 1, generatedAt: '2026-11-28T00:00:00.000Z', portals: { user: features } },
    })
    expect(result.needs_sharding).toEqual({ user: true, admin: false })
    const chunks = result.chunks as { user: { chunkId: string; featureIds: string[] }[] }
    expect(chunks.user.map(chunk => chunk.chunkId)).toEqual(['c1', 'c2', 'c3', 'c4'])
    expect(chunks.user.map(chunk => chunk.featureIds.length)).toEqual([4, 4, 4, 4])

    const broken = await call(spec, 'prototype_blueprint', {
      blueprint: { version: 1, generatedAt: '2026-11-28T00:00:00.000Z', portals: { user: [] } },
    }).catch((cause: unknown) => cause)
    expect(String(broken)).toContain('至少要包含 1 个功能')
  })
})

describe('prototype_stage_chunk', () => {
  async function stageBlueprint(spec: string): Promise<void> {
    await call(spec, 'prototype_blueprint', { blueprint: BLUEPRINT })
  }

  it('外壳先落盘；分片覆盖不全时返回缺失点名，齐全后自动装配并暂存单端', async () => {
    const spec = makeSpec()
    await stageBlueprint(spec)

    const shell = await call(spec, 'prototype_stage_chunk', {
      portal: 'user',
      kind: 'shell',
      content: shellHtml('用户端'),
      summary: ['用户端骨架'],
    })
    expect(shell).toMatchObject({ ok: true, complete: false, assembled: false, chunk_count: 0, partial_staged: true })
    expect(shell.coverage).toEqual({
      required: ['user.login', 'user.list', 'user.mine'],
      covered: [],
      missing: ['user.login', 'user.list', 'user.mine'],
    })
    // 外壳一出就先给一份可预览的暂存，但不写正式端产物。
    expect(readStagedPrototype(spec, '__project__')?.html).toContain('用户端')

    const first = await call(spec, 'prototype_stage_chunk', {
      portal: 'user',
      kind: 'chunk',
      chunkId: 'c1',
      content: chunkScript(['user.login', 'user.list']),
      featureIds: ['user.login', 'user.list'],
      summary: ['登录与订单列表'],
    })
    expect(first).toMatchObject({ ok: true, complete: false, assembled: false, partial_staged: true })
    expect((first.coverage as { readonly missing: readonly string[] }).missing).toEqual(['user.mine'])
    expect(existsSync(join(spec, 'prototypes', '__project__', 'portals', 'user', 'chunks', 'c1.js'))).toBe(true)
    expect(readPrototypePortalHtml(spec, 'user')).toBeUndefined()
    const partial = readStagedPrototype(spec, '__project__')
    expect(partial?.html).toContain('data-lcoder-chunk="c1"')
    expect(partial?.html).not.toContain('data-lcoder-chunk="c2"')

    const second = await call(spec, 'prototype_stage_chunk', {
      portal: 'user',
      kind: 'chunk',
      chunkId: 'c2',
      content: chunkScript(['user.mine']),
      featureIds: ['user.mine'],
      summary: ['我的页面'],
    })
    expect(second).toMatchObject({ ok: true, complete: true, assembled: true, staged: true })
    expect(second.coverage).toEqual({
      required: ['user.login', 'user.list', 'user.mine'],
      covered: ['user.login', 'user.list', 'user.mine'],
      missing: [],
    })
    const portalHtml = readPrototypePortalHtml(spec, 'user') ?? ''
    expect(portalHtml).toContain('data-lcoder-chunk="c1"')
    expect(portalHtml).toContain('data-lcoder-chunk="c2"')
    const staged = readStagedPrototype(spec, '__project__')
    expect(staged?.html).toBe(injectPrototypeRuntimeShell(portalHtml))
    expect(staged?.html).not.toContain('id="portal-admin"')
  })

  it('两端齐全后装配双端并写入暂存，双端覆盖全部功能', async () => {
    const spec = makeSpec()
    await stageBlueprint(spec)
    await call(spec, 'prototype_stage_chunk', { portal: 'user', kind: 'shell', content: shellHtml('用户端'), summary: ['用户端骨架'] })
    await call(spec, 'prototype_stage_chunk', {
      portal: 'user',
      kind: 'chunk',
      chunkId: 'c1',
      content: chunkScript(['user.login', 'user.list', 'user.mine']),
      featureIds: ['user.login', 'user.list', 'user.mine'],
      summary: ['用户端功能'],
    })
    const adminShell = await call(spec, 'prototype_stage_chunk', {
      portal: 'admin',
      kind: 'shell',
      content: shellHtml('管理端'),
      summary: ['管理端骨架'],
    })
    expect(adminShell).toMatchObject({ ok: true, complete: false })
    const adminChunk = await call(spec, 'prototype_stage_chunk', {
      portal: 'admin',
      kind: 'chunk',
      chunkId: 'c1',
      content: chunkScript(['admin.audit']),
      featureIds: ['admin.audit'],
      summary: ['审核列表'],
    })
    expect(adminChunk).toMatchObject({ ok: true, complete: true, assembled: true, staged: true, dual: true })

    const staged = readStagedPrototype(spec, '__project__')
    const html = staged?.html ?? ''
    expect(html).toContain('id="portal-user"')
    expect(html).toContain('id="portal-admin"')
    const report = validatePrototypeHtml(html, REQ, {
      requireDualPortal: true,
      requiredFeatures: [...BLUEPRINT.portals.user, ...BLUEPRINT.portals.admin],
    })
    expect(report.failed).toEqual([])
  })

  it('重新提交外壳会清空旧轮次分片，旧分片不会混进新原型', async () => {
    const spec = makeSpec()
    await stageBlueprint(spec)
    await call(spec, 'prototype_stage_chunk', { portal: 'user', kind: 'shell', content: shellHtml('用户端'), summary: ['用户端骨架'] })
    for (const id of ['c1', 'c2', 'c3', 'c4']) {
      await call(spec, 'prototype_stage_chunk', {
        portal: 'user',
        kind: 'chunk',
        chunkId: id,
        content: chunkScript(['user.login']),
        featureIds: ['user.login'],
        summary: [id],
      })
    }
    const dir = join(spec, 'prototypes', '__project__', 'portals', 'user', 'chunks')
    expect(readdirSync(dir).sort()).toEqual(['c1.js', 'c2.js', 'c3.js', 'c4.js'])

    await call(spec, 'prototype_stage_chunk', { portal: 'user', kind: 'shell', content: shellHtml('用户端新版'), summary: ['重写外壳'] })
    expect(readdirSync(dir)).toEqual([])
    expect(readStagedPrototype(spec, '__project__')?.html ?? '').not.toContain('data-lcoder-chunk="c4"')
  })

  it('蓝图从双端切回单端时清掉另一端的端产物', async () => {
    const spec = makeSpec()
    await stageBlueprint(spec)
    await call(spec, 'prototype_stage_chunk', { portal: 'admin', kind: 'shell', content: shellHtml('管理端'), summary: ['管理端骨架'] })
    await call(spec, 'prototype_stage_chunk', {
      portal: 'admin',
      kind: 'chunk',
      chunkId: 'c1',
      content: chunkScript(['admin.audit']),
      featureIds: ['admin.audit'],
      summary: ['审核列表'],
    })
    expect(readPrototypePortalHtml(spec, 'admin')).toBeDefined()

    // 新蓝图只保留用户端：管理端历史产物必须清掉，避免单端被强行拼成双端。
    await call(spec, 'prototype_blueprint', {
      blueprint: {
        version: 1,
        generatedAt: '2026-11-29T00:00:00.000Z',
        portals: { user: BLUEPRINT.portals.user },
      },
    })
    expect(readPrototypePortalHtml(spec, 'admin')).toBeUndefined()
    expect(existsSync(join(spec, 'prototypes', '__project__', 'portals', 'admin', 'shell.html'))).toBe(false)
  })

  it('另一端已装配时，半成品也自动组成可预览的双端暂存', async () => {    const spec = makeSpec()
    await stageBlueprint(spec)
    // 管理端先跑完，形成完整端产物。
    await call(spec, 'prototype_stage_chunk', { portal: 'admin', kind: 'shell', content: shellHtml('管理端'), summary: ['管理端骨架'] })
    await call(spec, 'prototype_stage_chunk', {
      portal: 'admin',
      kind: 'chunk',
      chunkId: 'c1',
      content: chunkScript(['admin.audit']),
      featureIds: ['admin.audit'],
      summary: ['审核列表'],
    })
    // 用户端只到外壳：半成品暂存应与已完成的另一端一起可见。
    const userShell = await call(spec, 'prototype_stage_chunk', {
      portal: 'user',
      kind: 'shell',
      content: shellHtml('用户端'),
      summary: ['用户端骨架'],
    })
    expect(userShell).toMatchObject({ ok: true, complete: false, partial_staged: true })
    const partial = readStagedPrototype(spec, '__project__')?.html ?? ''
    expect(partial).toContain('id="portal-user"')
    expect(partial).toContain('id="portal-admin"')
    expect(partial).toContain("__lcoderModules['admin.audit']")
    // 半成品不提前写用户端的正式端产物。
    expect(readPrototypePortalHtml(spec, 'user')).toBeUndefined()
  })

  it('脚本语法、外链、iframe、原生 alert 与空壳占位都拒收且不落盘', async () => {
    const spec = makeSpec()
    await stageBlueprint(spec)
    const base = { portal: 'user', kind: 'chunk', chunkId: 'c1', featureIds: ['user.login'], summary: ['登录'] }

    await expect(call(spec, 'prototype_stage_chunk', { ...base, content: 'function (' })).rejects.toThrow(/不是合法的 JavaScript/)
    await expect(call(spec, 'prototype_stage_chunk', {
      ...base,
      content: `${chunkScript(['user.login'])}\n// https://example.com/a.css`,
    })).rejects.toThrow(/http\(s\) 外链/)
    await expect(call(spec, 'prototype_stage_chunk', {
      ...base,
      content: `${chunkScript(['user.login'])}\ndocument.body.innerHTML = '<iframe src="x"></iframe>'`,
    })).rejects.toThrow(/<iframe>/)
    await expect(call(spec, 'prototype_stage_chunk', {
      ...base,
      content: `${chunkScript(['user.login'])}\nalert('x')`,
    })).rejects.toThrow(/原生 alert/)
    await expect(call(spec, 'prototype_stage_chunk', {
      ...base,
      content: `${chunkScript(['user.login'])}\nvar tip = '敬请期待'`,
    })).rejects.toThrow(/空壳占位文案「敬请期待」/)
    expect(existsSync(join(spec, 'prototypes', '__project__', 'portals', 'user', 'chunks'))).toBe(false)
  })

  it('featureIds 缺模块时点名；外壳预写 data-feature 与非法分片号也拒收', async () => {
    const spec = makeSpec()
    await stageBlueprint(spec)
    await expect(call(spec, 'prototype_stage_chunk', {
      portal: 'user',
      kind: 'chunk',
      chunkId: 'c1',
      content: chunkScript(['user.login']),
      featureIds: ['user.login', 'user.zzz'],
      summary: ['缺模块'],
    })).rejects.toThrow(/找不到功能模块「user.zzz」/)

    await expect(call(spec, 'prototype_stage_chunk', {
      portal: 'user',
      kind: 'shell',
      content: shellHtml('用户端').replace('<main class="view" id="app-view">', '<main class="view" id="app-view"><div data-feature="user.login"></div>'),
      summary: ['预写模块'],
    })).rejects.toThrow(/不要写 data-feature/)

    await expect(call(spec, 'prototype_stage_chunk', {
      portal: 'user',
      kind: 'chunk',
      chunkId: '../c1',
      content: chunkScript(['user.login']),
      summary: ['越界编号'],
    })).rejects.toThrow(/分片编号/)
    expect(existsSync(join(spec, 'prototypes', '__project__', 'portals', 'user', 'shell.html'))).toBe(false)
  })

  it('没有蓝图时外壳即可预览，分片齐全后才正式装配', async () => {
    const spec = makeSpec()
    const shell = await call(spec, 'prototype_stage_chunk', {
      portal: 'user',
      kind: 'shell',
      content: shellHtml('用户端'),
      summary: ['用户端骨架'],
    })
    expect(shell).toMatchObject({ ok: true, complete: false, assembled: false, shell_present: true, partial_staged: true })
    expect(shell.coverage).toEqual({ required: [], covered: [], missing: [] })
    expect(readStagedPrototype(spec, '__project__')).not.toBeNull()
    expect(readPrototypePortalHtml(spec, 'user')).toBeUndefined()
    const chunk = await call(spec, 'prototype_stage_chunk', {
      portal: 'user',
      kind: 'chunk',
      chunkId: 'c1',
      content: chunkScript(['user.login']),
      summary: ['登录'],
    })
    expect(chunk).toMatchObject({ ok: true, complete: true, assembled: true, staged: true })
    expect(readStagedPrototype(spec, '__project__')).not.toBeNull()
    expect(readFileSync(join(spec, 'prototypes', '__project__', 'portals', 'user.html'), 'utf8')).toContain('data-lcoder-chunk="c1"')
  })
})
