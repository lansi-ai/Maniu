/** T-353：设计系统包的三种门户路径、四文件原子落盘与 `syncDesignSystem` 裸值回执。 */
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { afterAll, describe, expect, it } from 'vitest'

import { designSystemDir, type DesignSystemPortal } from '../src/prototype/paths.js'
import { PrototypeController } from '../src/prototype/controller.js'
import { writeDesignSystemPack } from '../src/prototype/store.js'
import { rejectsWithCode } from './prototype-remote-assert.js'

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

const FILES = {
  'tokens.css': ':root { --accent: #006fee; }\n[data-theme="dark"] { --accent: #338ef7; }\n',
  'base.css': '* { box-sizing: border-box; }\n.ui-card { backdrop-filter: blur(14px); }\n',
  'DESIGN.md': '# 现代微光\n\n## 设计原则与定位\n柔和圆角。\n',
  'manifest.json': '{\n  "id": "modern-glass",\n  "version": 1\n}\n',
} as const

function makeRepo(): string {
  const repo = mkdtempSync(join(tmpdir(), 'lcoder-design-system-'))
  dirs.push(repo)
  return repo
}

describe('designSystemDir', () => {
  it('默认门户落在 design-system 根，user 与 admin 各占一层子目录', () => {
    const spec = join(makeRepo(), '.spec')
    expect(designSystemDir(spec, 'default')).toBe(join(spec, 'design-system'))
    expect(designSystemDir(spec, 'user')).toBe(join(spec, 'design-system', 'user'))
    expect(designSystemDir(spec, 'admin')).toBe(join(spec, 'design-system', 'admin'))
  })

  it('非法门户直接抛错，不拼进路径', () => {
    const spec = join(makeRepo(), '.spec')
    expect(() => designSystemDir(spec, 'shared' as DesignSystemPortal)).toThrow(/门户不合法/)
    expect(() => designSystemDir(spec, '..' as DesignSystemPortal)).toThrow(/门户不合法/)
  })
})

describe('writeDesignSystemPack', () => {
  it.each(['default', 'user', 'admin'] as const)('%s 门户原子写四份文件，内容一致且无 tmp 残留', (portal) => {
    const spec = join(makeRepo(), '.spec')
    const result = writeDesignSystemPack(spec, portal, FILES)
    expect(result).toEqual({
      dir: portal === 'default' ? 'design-system' : `design-system/${portal}`,
      files: ['tokens.css', 'base.css', 'DESIGN.md', 'manifest.json'],
    })

    const dir = designSystemDir(spec, portal)
    expect(existsSync(dir)).toBe(true)
    expect(readdirSync(dir).sort()).toEqual(['DESIGN.md', 'base.css', 'manifest.json', 'tokens.css'])
    for (const [name, content] of Object.entries(FILES)) {
      expect(readFileSync(join(dir, name), 'utf8')).toBe(content)
    }
    expect(readdirSync(dir).some(name => name.includes('.tmp-'))).toBe(false)
  })

  it('写默认门户后移除历史的 user 与 admin 子目录，只留单端四文件', () => {
    const spec = join(makeRepo(), '.spec')
    writeDesignSystemPack(spec, 'user', FILES)
    writeDesignSystemPack(spec, 'admin', FILES)
    expect(existsSync(designSystemDir(spec, 'user'))).toBe(true)
    expect(existsSync(designSystemDir(spec, 'admin'))).toBe(true)

    writeDesignSystemPack(spec, 'default', FILES)

    expect(existsSync(designSystemDir(spec, 'user'))).toBe(false)
    expect(existsSync(designSystemDir(spec, 'admin'))).toBe(false)
    expect(readdirSync(designSystemDir(spec, 'default')).sort())
      .toEqual(['DESIGN.md', 'base.css', 'manifest.json', 'tokens.css'])
  })
})

describe('prototype/syncDesignSystem', () => {
  it('经 mock 上下文落盘并返回裸目录与文件清单', async () => {
    const repo = makeRepo()
    const spec = join(repo, '.spec')
    const ctx = new Context()
    ctx.provide('sessions', { get: () => ({ header: { cwd: repo } }) } as never)
    const controller = new PrototypeController(ctx)

    const value = await controller.syncDesignSystem({
      sessionId: SessionId('s1'),
      portal: 'user',
      tokensCss: FILES['tokens.css'],
      baseCss: FILES['base.css'],
      designSpec: FILES['DESIGN.md'],
      manifestJson: FILES['manifest.json'],
    })

    expect(value).toEqual({
      dir: 'design-system/user',
      files: ['tokens.css', 'base.css', 'DESIGN.md', 'manifest.json'],
    })
    // 宿主只回裸值：没有第二层 ok/value 信封。
    expect(value).not.toHaveProperty('ok')
    expect(value).not.toHaveProperty('value')
    expect(readFileSync(join(spec, 'design-system', 'user', 'DESIGN.md'), 'utf8')).toBe(FILES['DESIGN.md'])
  })

  it('无工作区显式失败，非法门户折成 PROTOTYPE/FAILED', async () => {
    const ctx = new Context()
    ctx.provide('sessions', { get: () => undefined } as never)
    const controller = new PrototypeController(ctx)
    await rejectsWithCode(controller.syncDesignSystem({
      sessionId: SessionId('missing'),
      portal: 'default',
      tokensCss: FILES['tokens.css'],
      baseCss: FILES['base.css'],
      designSpec: FILES['DESIGN.md'],
      manifestJson: FILES['manifest.json'],
    }), 'PROTOTYPE/NO_WORKSPACE')

    const repo = makeRepo()
    const ctx2 = new Context()
    ctx2.provide('sessions', { get: () => ({ header: { cwd: repo } }) } as never)
    const controller2 = new PrototypeController(ctx2)
    const error = await rejectsWithCode(controller2.syncDesignSystem({
      sessionId: SessionId('s1'),
      portal: 'shared' as DesignSystemPortal,
      tokensCss: FILES['tokens.css'],
      baseCss: FILES['base.css'],
      designSpec: FILES['DESIGN.md'],
      manifestJson: FILES['manifest.json'],
    }), 'PROTOTYPE/FAILED')
    expect(error.message).toContain('门户不合法')
  })
})
