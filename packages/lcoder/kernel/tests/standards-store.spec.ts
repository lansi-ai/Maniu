/**
 * 规范文档库：只在规格根已存在时补缺，不建 `.spec`、不覆盖人改过的文档。
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

import { STANDARD_DOCS, ensureStandardDocs } from '../src/kernel/standards-store.js'

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'lcoder-standards-'))
  dirs.push(dir)
  return dir
}

function readDoc(spec: string, path: string): string {
  return readFileSync(join(spec, ...path.split('/')), 'utf8')
}

describe('规范文档库', () => {
  it('固定七份规范文档，路径与顺序稳定', () => {
    expect(STANDARD_DOCS.map(doc => doc.path)).toEqual([
      'standards/prd-standard.md',
      'standards/review-standard.md',
      'standards/task-design-standard.md',
      'standards/prototype-standard.md',
      'standards/visual-sync-standard.md',
      'standards/ui-patterns-mobile.md',
      'standards/ui-patterns-desktop.md',
    ])
  })

  it('.spec 不存在时直接返回，绝不提前创建规格根', () => {
    const repo = makeDir()
    const spec = join(repo, '.spec')

    ensureStandardDocs(spec)

    expect(existsSync(spec)).toBe(false)
    expect(existsSync(join(repo, 'standards'))).toBe(false)
  })

  it('规格根存在时补齐五份文档，默认正文保留原有规则', () => {
    const repo = makeDir()
    const spec = join(repo, '.spec')
    mkdirSync(spec)

    ensureStandardDocs(spec)

    for (const doc of STANDARD_DOCS) expect(existsSync(join(spec, ...doc.path.split('/')))).toBe(true)

    const prd = readDoc(spec, 'standards/prd-standard.md')
    for (const section of [
      '## 背景与目标',
      '## 适用角色与范围边界',
      '## 核心用户流程',
      '## 功能与业务规则',
      '## 权限、空态与异常边界',
      '## 验收标准',
    ]) expect(prd).toContain(section)
    expect(prd).toContain('EARS')
    expect(prd).toContain('AC-1')
    expect(prd).toContain('正文纯净')
    expect(prd).toContain('零模糊词')
    expect(prd).toContain('What ≠ How')
    expect(prd).toContain('每条约 40 字以内')
    expect(prd).toContain('字段 / 含义 / 取值与限制')

    const review = readDoc(spec, 'standards/review-standard.md')
    expect(review).toContain('文档完备性')
    expect(review).toContain('合理性')
    expect(review).toContain('需求角度')
    expect(review).toContain('技术实现角度')
    expect(review).toContain('可以确认')
    expect(review).toContain('dismissed')

    const task = readDoc(spec, 'standards/task-design-standard.md')
    expect(task).toContain('## 详细设计')
    expect(task).toContain('800 字')
    expect(task).toContain('严禁出现文件路径、函数名或类名、接口地址、数据库表字段')
    expect(task).toContain('## 技术实施细节')
    expect(task).toContain('交付轨')

    const prototype = readDoc(spec, 'standards/prototype-standard.md')
    expect(prototype).toContain('零外链')
    expect(prototype).toContain('单文件 SPA')
    expect(prototype).toContain('4 到 5 个等分 Tab')
    expect(prototype).toContain('window.__lcoderStore')
    expect(prototype).toContain('window.__lcoderModules')
    expect(prototype).toContain('严禁空壳')

    const visual = readDoc(spec, 'standards/visual-sync-standard.md')
    expect(visual).toContain('tokens.css')
    expect(visual).toContain('DESIGN.md')
    expect(visual).toContain('跨框架')
    expect(visual).toContain('视觉一致性检查（4 项）')

    const mobilePatterns = readDoc(spec, 'standards/ui-patterns-mobile.md')
    for (const pattern of [
      'mobile.home',
      'mobile.card-grid',
      'mobile.record-list',
      'mobile.profile-grid',
      'mobile.detail',
      'mobile.form-step',
    ]) expect(mobilePatterns).toContain(`## ${pattern}`)
    expect(mobilePatterns).toContain('## custom')
    expect(mobilePatterns).toContain('.ui-icon-grid')
    expect(mobilePatterns).toContain('.ui-record-card')
    expect(mobilePatterns).toContain('window.__lcoderOpenSheet')

    const desktopPatterns = readDoc(spec, 'standards/ui-patterns-desktop.md')
    for (const pattern of [
      'desktop.dashboard',
      'desktop.crud-table',
      'desktop.master-detail',
      'desktop.settings',
    ]) expect(desktopPatterns).toContain(`## ${pattern}`)
    expect(desktopPatterns).toContain('## custom')
    expect(desktopPatterns).toContain('.ui-table')
    expect(desktopPatterns).toContain('window.__lcoderOpenModal')
  })

  it('已存在的自定义文档不覆盖，只补缺失的', () => {
    const repo = makeDir()
    const spec = join(repo, '.spec')
    mkdirSync(join(spec, 'standards'), { recursive: true })
    const custom = '# 团队自己的 PRD 标准\n\n只写四段。\n'
    writeFileSync(join(spec, 'standards', 'prd-standard.md'), custom, 'utf8')

    ensureStandardDocs(spec)

    expect(readDoc(spec, 'standards/prd-standard.md')).toBe(custom)
    expect(existsSync(join(spec, 'standards', 'review-standard.md'))).toBe(true)
    expect(existsSync(join(spec, 'standards', 'task-design-standard.md'))).toBe(true)
    expect(existsSync(join(spec, 'standards', 'prototype-standard.md'))).toBe(true)
    expect(existsSync(join(spec, 'standards', 'visual-sync-standard.md'))).toBe(true)
  })

  it('重复调用是幂等的，不改动已补好的内容', () => {
    const repo = makeDir()
    const spec = join(repo, '.spec')
    mkdirSync(spec)

    ensureStandardDocs(spec)
    const before = readDoc(spec, 'standards/prd-standard.md')
    ensureStandardDocs(spec)

    expect(readDoc(spec, 'standards/prd-standard.md')).toBe(before)
  })
})
