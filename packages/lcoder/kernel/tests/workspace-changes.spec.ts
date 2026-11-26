/**
 * 工作区改动采集的行为测：解析 `git status` 的机器格式，并排除 `.spec` 下的规格库改动。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

import { collectWorkspaceChangedFiles, parsePorcelainStatus } from '../src/kernel/workspace-changes.js'
import { HAS_GIT, TMP_OUTSIDE_GIT, gitInit } from './git-fixture.js'

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'lcoder-workspace-'))
  dirs.push(dir)
  return dir
}

function makeGitRepo(): string {
  const repo = makeDir()
  gitInit(repo)
  return repo
}

describe('parsePorcelainStatus', () => {
  it('按 `XY PATH` 解析普通条目，忽略末尾空字段', () => {
    expect(parsePorcelainStatus(' M src/a.ts\0?? b.ts\0')).toEqual(['src/a.ts', 'b.ts'])
  })

  it('重命名与复制取新路径并跳过紧随的原路径字段', () => {
    expect(parsePorcelainStatus('R  b.txt\0a.txt\0C  copy.txt\0src.txt\0')).toEqual(['b.txt', 'copy.txt'])
  })

  it('未跟踪目录保留尾斜杠，重复路径去重', () => {
    expect(parsePorcelainStatus('?? .spec/\0?? c.txt\0?? c.txt\0')).toEqual(['.spec/', 'c.txt'])
  })
})

describe.skipIf(!HAS_GIT)('collectWorkspaceChangedFiles', () => {
  it('列出改动文件并排除 .spec 下的规格库改动', () => {
    const repo = makeGitRepo()
    mkdirSync(join(repo, 'src'), { recursive: true })
    mkdirSync(join(repo, '.spec', 'requirements'), { recursive: true })
    writeFileSync(join(repo, 'src', 'a.ts'), 'x', 'utf8')
    writeFileSync(join(repo, 'b.ts'), 'x', 'utf8')
    writeFileSync(join(repo, '中文文件.ts'), 'x', 'utf8')
    writeFileSync(join(repo, '.spec', 'requirements', 'REQ-01.md'), 'x', 'utf8')

    // 中文路径按 UTF-8 原样返回，不带引号与转义。
    expect(collectWorkspaceChangedFiles(repo).sort()).toEqual(['b.ts', 'src/a.ts', '中文文件.ts'])
  })

  it('仓库根是外层仓库的子目录时换算成本仓库相对路径，外层改动不计入', () => {
    const outer = makeGitRepo()
    const inner = join(outer, 'project')
    mkdirSync(inner, { recursive: true })
    writeFileSync(join(outer, 'outside.ts'), 'x', 'utf8')
    writeFileSync(join(inner, 'inside.ts'), 'x', 'utf8')

    expect(collectWorkspaceChangedFiles(inner)).toEqual(['inside.ts'])
  })
})

describe.skipIf(!TMP_OUTSIDE_GIT)('collectWorkspaceChangedFiles 的降级', () => {
  it('不是 git 仓库时返回空列表，不抛错', () => {
    expect(collectWorkspaceChangedFiles(makeDir())).toEqual([])
  })

  it('不是 git 仓库时规格库改动也不报错', () => {
    const dir = makeDir()
    mkdirSync(join(dir, '.spec'), { recursive: true })
    writeFileSync(join(dir, '.spec', 'env.yaml'), 'x', 'utf8')
    expect(collectWorkspaceChangedFiles(dir)).toEqual([])
  })
})
