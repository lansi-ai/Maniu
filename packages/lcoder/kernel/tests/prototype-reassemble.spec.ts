/** 本地一键装配：双端齐全、仅单端、缺模块的宽松/阻断与无可装配产物。 */
import { cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { afterAll, describe, expect, it } from 'vitest'

import { createRequirement } from '../src/kernel/requirement-store.js'
import { writeBlueprint } from '../src/prototype/blueprint.js'
import { PrototypeController } from '../src/prototype/controller.js'
import { writePortalChunk, writePortalShell, readStagedPrototype } from '../src/prototype/store.js'
import { rejectsWithCode } from './prototype-remote-assert.js'

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

const DEMO = fileURLToPath(new URL('../fixtures/demo', import.meta.url))
const REQ = '# 装配测试\n\n装配测试。\n'

const USER_SHELL = '<!doctype html><html><head><meta charset="utf-8"><title>装配测试</title></head><body><nav>装配测试 用户导航</nav><main><section class="view"><h1>装配测试</h1><ul id="user-list"><li>用户入口</li></ul></section></main></body></html>'
const ADMIN_SHELL = '<!doctype html><html><head><meta charset="utf-8"><title>装配测试</title></head><body><nav>装配测试 管理导航</nav><main><section class="view"><h1>装配测试</h1><ul id="admin-list"><li>管理入口</li></ul></section></main></body></html>'

/**
 * 生成一段注册功能模块的分片脚本。
 * @param id - 功能标识。
 * @returns 分片脚本正文。
 */
function chunkOf(id: string): string {
  return `window.__lcoderModules['${id}'] = function () { return '${id}' }\n`
}

/** 复制 demo 规格库并起草一条需求，返回会话可解析的仓库根。 */
function makeSpec(): { readonly repo: string; readonly spec: string } {
  const repo = mkdtempSync(join(tmpdir(), 'lcoder-proto-reassemble-'))
  dirs.push(repo)
  cpSync(DEMO, repo, { recursive: true })
  const spec = join(repo, '.spec')
  createRequirement(spec, { title: '装配测试', content: REQ, opened_at: '2026-11-20T00:00:00.000Z' })
  return { repo, spec }
}

/**
 * 建一个能解析规格根的控制器。
 * @param repo - 会话工作区。
 * @returns 原型控制器。
 */
function controllerOf(repo: string): PrototypeController {
  const ctx = new Context()
  ctx.provide('sessions', { get: () => ({ header: { cwd: repo } }) } as never)
  return new PrototypeController(ctx)
}

const STAGED_PATH = (spec: string): string => join(spec, 'prototypes', '__project__', 'staged.json')

describe('prototype/reassemble', () => {
  it('两端外壳与分片齐全时装配成双端单文件并写入暂存', async () => {
    const { repo, spec } = makeSpec()
    writePortalShell(spec, 'user', USER_SHELL)
    writePortalChunk(spec, 'user', 'c1', chunkOf('user.a'))
    writePortalShell(spec, 'admin', ADMIN_SHELL)
    writePortalChunk(spec, 'admin', 'c1', chunkOf('admin.a'))

    const value = await controllerOf(repo).reassemble({ sessionId: SessionId('s1') })

    expect(value).toMatchObject({
      assembledPortals: ['user', 'admin'],
      chunkCounts: { user: 1, admin: 1 },
      staged: true,
      blocked: false,
      warnings: [],
    })
    const staged = readStagedPrototype(spec, '__project__')
    expect(staged?.html).toContain('id="portal-user"')
    expect(staged?.html).toContain('id="portal-admin"')
    expect(staged?.html).toContain("__lcoderModules['user.a']")
    expect(staged?.html).toContain("__lcoderModules['admin.a']")
    expect(staged?.html?.match(/data-lcoder-runtime-shell="true"/g)).toHaveLength(2)
    expect(existsSync(STAGED_PATH(spec))).toBe(true)
  })

  it('只有一端时装配单端并注入运行时外壳，缺的端不凭空出现', async () => {
    const { repo, spec } = makeSpec()
    writePortalShell(spec, 'user', USER_SHELL)
    writePortalChunk(spec, 'user', 'c1', chunkOf('user.a'))

    const value = await controllerOf(repo).reassemble({ sessionId: SessionId('s1') })

    expect(value).toMatchObject({ assembledPortals: ['user'], chunkCounts: { user: 1, admin: 0 }, staged: true })
    const html = readStagedPrototype(spec, '__project__')?.html ?? ''
    expect(html).toContain('data-lcoder-runtime-shell="true"')
    expect(html).toContain('data-lcoder-chunk="c1"')
    expect(html).not.toContain('id="portal-admin"')
  })

  it('蓝图有缺失模块时默认宽松装配并回传 warnings；allowPartial=false 阻断且不写盘', async () => {
    const { repo, spec } = makeSpec()
    writeBlueprint(spec, {
      version: 1,
      generatedAt: '2026-11-20T00:00:00.000Z',
      portals: {
        user: [
          { id: 'user.a', name: '入口', navGroup: '主页', mustHave: ['form'], keyRules: [] },
          { id: 'user.b', name: '订单', navGroup: '主业', mustHave: ['table'], keyRules: [] },
        ],
      },
    })
    writePortalShell(spec, 'user', USER_SHELL)
    writePortalChunk(spec, 'user', 'c1', chunkOf('user.a'))

    const controller = controllerOf(repo)
    const relaxed = await controller.reassemble({ sessionId: SessionId('s1'), allowPartial: true })
    expect(relaxed.staged).toBe(true)
    expect(relaxed.blocked).toBe(false)
    expect(relaxed.warnings.map(warning => warning.code)).toContain('MISSING_FEATURES')
    expect(relaxed.warnings.find(warning => warning.code === 'MISSING_FEATURES')?.message).toContain('user.b')

    rmSync(STAGED_PATH(spec), { force: true })
    const blocked = await controller.reassemble({ sessionId: SessionId('s1'), allowPartial: false })
    expect(blocked).toMatchObject({ staged: false, blocked: true })
    expect(blocked.reason).toContain('MISSING_FEATURES')
    expect(existsSync(STAGED_PATH(spec))).toBe(false)
  })

  it('没有任何外壳、分片或端产物时抛 NOTHING_TO_ASSEMBLE，getStaged 也不提示可装配', async () => {
    const { repo, spec } = makeSpec()
    const controller = controllerOf(repo)
    await rejectsWithCode(
      controller.reassemble({ sessionId: SessionId('s1') }),
      'PROTOTYPE/NOTHING_TO_ASSEMBLE',
    )
    expect((await controller.getStaged({ sessionId: SessionId('s1') })).hasPendingPortals).toBeUndefined()

    writePortalShell(spec, 'user', USER_SHELL)
    const view = await controller.getStaged({ sessionId: SessionId('s1') })
    expect(view).toMatchObject({ staged: null, committedHtml: null, hasPendingPortals: true })
  })
})
