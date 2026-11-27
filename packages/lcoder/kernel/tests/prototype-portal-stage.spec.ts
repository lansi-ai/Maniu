/** 分端暂存：单端先落盘、另一端就绪后自动装配、只更新一端不动另一端、越界拒绝。 */
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterAll, describe, expect, it } from 'vitest'

import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { createRequirement } from '../src/kernel/requirement-store.js'
import { prototypePortalPath } from '../src/prototype/paths.js'
import { validatePrototypeHtml } from '../src/prototype/quality.js'
import { assembleDualPortalHtml, injectPrototypeRuntimeShell } from '../src/prototype/runtime-shell.js'
import { readPrototypePortalHtml, readStagedPrototype } from '../src/prototype/store.js'
import { createPrototypeTools } from '../src/tools/prototype-tools.js'

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

const DEMO = fileURLToPath(new URL('../fixtures/demo', import.meta.url))
const REQ = '# 原型测试需求\n\n一段正文。\n'

const USER_HTML = '<!doctype html><html><head><meta charset="utf-8"><title>原型测试需求</title><style>:root{--accent:#e1251b}body{color:var(--accent)}</style></head><body><nav>原型测试需求 用户导航</nav><main class="view"><h1>商城购买</h1><ul><li>一段正文</li></ul><button id="buy">购买</button></main></body></html>'
const ADMIN_HTML = USER_HTML
  .replace('<title>原型测试需求</title>', '<title>原型测试需求 管理端</title>')
  .replace('用户导航', '管理导航')
  .replace('商城购买', '商城管理')
  .replace('id="buy">购买', 'id="approve">审核')

/** 复制 demo 规格库并起草一条需求。 */
function makeSpec(): { readonly spec: string; readonly id: string } {
  const repo = mkdtempSync(join(tmpdir(), 'lcoder-proto-portal-'))
  dirs.push(repo)
  cpSync(DEMO, repo, { recursive: true })
  const spec = join(repo, '.spec')
  const draft = createRequirement(spec, { title: '原型测试需求', content: REQ, opened_at: '2026-11-20T00:00:00.000Z' })
  return { spec, id: draft.requirement.id }
}

function stageTool(spec: string): ToolDefinition {
  const tool = createPrototypeTools(spec).find(item => item.name === 'prototype_stage')
  if (tool === undefined) throw new Error('没有 prototype_stage')
  return tool
}

async function callStage(spec: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  return stageTool(spec).execute(args, {} as Parameters<ToolDefinition['execute']>[1]) as Promise<Record<string, unknown>>
}

function portalFile(spec: string, portal: 'user' | 'admin'): string {
  return join(spec, 'prototypes', '__project__', 'portals', `${portal}.html`)
}

function hashOf(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

describe('prototype_stage 分端生成', () => {
  it('只提交用户端时写 portals/user.html，暂存单端外壳并等另一端口', async () => {
    const { spec } = makeSpec()
    const result = await callStage(spec, {
      portal: 'user',
      html: USER_HTML,
      changeKind: 'visual',
      summary: ['生成用户端'],
    })

    expect(result).toMatchObject({ ok: true, portal: 'user', assembled: false, scope: 'project' })
    expect(result.portal_path).toBe('.spec/prototypes/__project__/portals/user.html')
    expect(readFileSync(portalFile(spec, 'user'), 'utf8')).toBe(USER_HTML)
    expect(existsSync(portalFile(spec, 'admin'))).toBe(false)
    const staged = readStagedPrototype(spec, '__project__')
    expect(staged?.html).toBe(injectPrototypeRuntimeShell(USER_HTML))
    expect(staged?.html).not.toContain('id="portal-admin"')
  })

  it('管理端随后落盘时自动装配双端并过双端校验', async () => {
    const { spec } = makeSpec()
    await callStage(spec, { portal: 'user', html: USER_HTML, changeKind: 'visual', summary: ['生成用户端'] })
    const result = await callStage(spec, {
      portal: 'admin',
      html: ADMIN_HTML,
      changeKind: 'visual',
      summary: ['生成管理端'],
    })

    expect(result).toMatchObject({ ok: true, portal: 'admin', assembled: true })
    expect(readFileSync(portalFile(spec, 'admin'), 'utf8')).toBe(ADMIN_HTML)
    const staged = readStagedPrototype(spec, '__project__')
    expect(staged?.html).toBe(assembleDualPortalHtml(USER_HTML, ADMIN_HTML))
    expect(staged?.html).toContain('id="portal-user"')
    expect(staged?.html).toContain('id="portal-admin"')
    expect(staged?.html?.match(/data-lcoder-runtime-shell="true"/g)).toHaveLength(2)
    const report = validatePrototypeHtml(staged?.html ?? '', REQ, {
      designSystemRequired: false,
      requireDualPortal: true,
    })
    expect(report.failed).toEqual([])
  })

  it('只更新管理端时 user.html 字节不变，staged 重新装配', async () => {
    const { spec } = makeSpec()
    await callStage(spec, { portal: 'user', html: USER_HTML, changeKind: 'visual', summary: ['生成用户端'] })
    await callStage(spec, { portal: 'admin', html: ADMIN_HTML, changeKind: 'visual', summary: ['生成管理端'] })
    const userHashBefore = hashOf(readFileSync(portalFile(spec, 'user'), 'utf8'))

    const nextAdmin = ADMIN_HTML.replace('商城管理', '商城管理中心')
    const result = await callStage(spec, {
      portal: 'admin',
      html: nextAdmin,
      changeKind: 'business',
      summary: ['管理端增加中心页'],
    })

    expect(result).toMatchObject({ ok: true, assembled: true })
    expect(hashOf(readFileSync(portalFile(spec, 'user'), 'utf8'))).toBe(userHashBefore)
    const staged = readStagedPrototype(spec, '__project__')
    expect(staged?.html).toContain('商城管理中心')
    expect(staged?.html).toContain('商城购买')
    expect(staged?.html).toBe(assembleDualPortalHtml(USER_HTML, nextAdmin))
  })

  it('不传 portal 的旧调用照旧：注入运行时外壳后写 staged，不产生分端文件', async () => {
    const { spec } = makeSpec()
    const result = await callStage(spec, {
      html: USER_HTML,
      changeKind: 'visual',
      summary: ['历史单端暂存'],
    })

    expect(result.ok).toBe(true)
    expect(readStagedPrototype(spec, '__project__')?.html).toBe(injectPrototypeRuntimeShell(USER_HTML))
    expect(existsSync(join(spec, 'prototypes', '__project__', 'portals'))).toBe(false)
  })

  it('传 portal 时拒绝 requirementId、patches 与缺 html，且不写任何文件', async () => {
    const { spec, id } = makeSpec()
    await expect(callStage(spec, {
      requirementId: id,
      portal: 'user',
      html: USER_HTML,
      changeKind: 'visual',
      summary: ['越界组合'],
    })).rejects.toThrow(/不要传 requirementId/)

    await expect(callStage(spec, {
      portal: 'admin',
      changeKind: 'visual',
      summary: ['只有 patch'],
      patches: [{ domPath: 'body > h1:nth-child(1)', action: 'remove' }],
    })).rejects.toThrow(/只提交该端完整 html/)

    expect(existsSync(join(spec, 'prototypes', '__project__', 'portals'))).toBe(false)
    expect(readStagedPrototype(spec, '__project__')).toBeNull()
  })

  it('分端质量门禁失败时 portals 与 staged 都不落盘', async () => {
    const { spec } = makeSpec()
    const broken = USER_HTML.replace('<main class="view">', '<iframe src="https://example.com"></iframe><main class="view">')
    const result = await callStage(spec, {
      portal: 'user',
      html: broken,
      changeKind: 'visual',
      summary: ['外链原型'],
    })

    expect(result.ok).toBe(false)
    expect(existsSync(portalFile(spec, 'user'))).toBe(false)
    expect(readStagedPrototype(spec, '__project__')).toBeNull()
  })

  it('分端路径只认 user 与 admin，越界值直接拒绝', () => {
    const { spec } = makeSpec()
    expect(() => prototypePortalPath(spec, 'owner' as never)).toThrow(/user 与 admin/)
    expect(prototypePortalPath(spec, 'user')).toContain(join('prototypes', '__project__', 'portals', 'user.html'))
    expect(readPrototypePortalHtml(spec, 'user')).toBeUndefined()
  })
})
