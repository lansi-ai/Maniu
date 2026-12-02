import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'

import { ensureProjectId, initMinimalProject, loadProject, projectPath, saveProject } from '../src/kernel/project-store.js'
import { ProjectInfo } from '../src/schema/spec.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const dirs: string[] = []

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

function makeSpec(): string {
  const root = mkdtempSync(join(tmpdir(), 'lcoder-project-store-'))
  dirs.push(root)
  const spec = join(root, '.spec')
  mkdirSync(spec, { recursive: true })
  return spec
}

const LEGACY = {
  kind: 'desktop',
  repo: { url: 'E:/Projects/talent-demo', branch: 'main' },
  docs: { product: 'prd.md' },
  tracks: [{ id: 'payment', name: '支付端' }],
}

describe('projectId', () => {
  it('没有 project.yaml 时不凭空生成 id', () => {
    const spec = makeSpec()

    expect(() => ensureProjectId(spec)).toThrow(/项目身份还没登记/)
  })

  it('旧文件缺 projectId → 生成 UUID 写回并保留其余字段', () => {
    const spec = makeSpec()
    writeFileSync(projectPath(spec), stringifyYaml(LEGACY), 'utf8')

    const projectId = ensureProjectId(spec)

    expect(projectId).toMatch(UUID)
    const info = ProjectInfo.parse(parseYaml(readFileSync(projectPath(spec), 'utf8')))
    expect(info.projectId).toBe(projectId)
    expect(info).toMatchObject({
      kind: 'desktop',
      repo: { url: 'E:/Projects/talent-demo', branch: 'main' },
      docs: { product: 'prd.md' },
      tracks: [{ id: 'payment', name: '支付端' }],
    })
  })

  it('已有 projectId → 只读回，不改文件', () => {
    const spec = makeSpec()
    const projectId = '3f1c2b4a-5d6e-4f70-8a9b-0c1d2e3f4a5b'
    writeFileSync(projectPath(spec), stringifyYaml({ ...LEGACY, projectId }), 'utf8')
    const before = readFileSync(projectPath(spec), 'utf8')

    expect(ensureProjectId(spec)).toBe(projectId)
    expect(readFileSync(projectPath(spec), 'utf8')).toBe(before)
  })

  it('连续调用返回同一个 id，第二次不再写文件', () => {
    const spec = makeSpec()
    writeFileSync(projectPath(spec), stringifyYaml(LEGACY), 'utf8')

    const first = ensureProjectId(spec)
    const written = readFileSync(projectPath(spec), 'utf8')
    expect(ensureProjectId(spec)).toBe(first)
    expect(readFileSync(projectPath(spec), 'utf8')).toBe(written)
    expect(loadProject(spec)?.projectId).toBe(first)
  })

  it('非法 projectId 在读取时当场拒绝', () => {
    const spec = makeSpec()
    writeFileSync(projectPath(spec), stringifyYaml({ ...LEGACY, projectId: 'not-a-uuid' }), 'utf8')

    expect(() => loadProject(spec)).toThrow(/projectId 必须是 UUID/)
    expect(() => ensureProjectId(spec)).toThrow(/projectId 必须是 UUID/)
  })

  it('重新保存仍带 projectId', () => {
    const spec = makeSpec()
    const info = ProjectInfo.parse({ ...LEGACY, projectId: '3f1c2b4a-5d6e-4f70-8a9b-0c1d2e3f4a5b' })

    saveProject(spec, info)

    expect(loadProject(spec)?.projectId).toBe(info.projectId)
  })
})

describe('initMinimalProject', () => {
  it('没有档案时按仓库路径登记一份带合法 UUID 的最小档案', () => {
    const spec = makeSpec()

    const info = initMinimalProject(spec, 'E:/Projects/demo-app')

    expect(info.projectId).toMatch(UUID)
    expect(info.kind).toBe('web')
    expect(info.repo).toEqual({ url: 'E:/Projects/demo-app', branch: 'main' })
    // 项目名由仓库路径末段承载：schema 没有独立 name 字段。
    expect(info.repo.url.split('/').at(-1)).toBe('demo-app')
    expect(loadProject(spec)).toEqual(info)
  })

  it('已有档案时只读回，内容一个字节都不改', () => {
    const spec = makeSpec()
    writeFileSync(projectPath(spec), stringifyYaml({ ...LEGACY, projectId: '3f1c2b4a-5d6e-4f70-8a9b-0c1d2e3f4a5b' }), 'utf8')
    const before = readFileSync(projectPath(spec), 'utf8')

    const info = initMinimalProject(spec, 'E:/Projects/another-repo')

    expect(info.projectId).toBe('3f1c2b4a-5d6e-4f70-8a9b-0c1d2e3f4a5b')
    expect(info.kind).toBe('desktop')
    expect(info.repo.url).toBe('E:/Projects/talent-demo')
    expect(readFileSync(projectPath(spec), 'utf8')).toBe(before)
  })

  it('已有档案缺 projectId 时只补 id，其余字段原样保留', () => {
    const spec = makeSpec()
    writeFileSync(projectPath(spec), stringifyYaml(LEGACY), 'utf8')

    const info = initMinimalProject(spec, 'E:/Projects/another-repo')

    expect(info.projectId).toMatch(UUID)
    expect(info).toMatchObject({
      kind: 'desktop',
      repo: { url: 'E:/Projects/talent-demo', branch: 'main' },
      docs: { product: 'prd.md' },
      tracks: [{ id: 'payment', name: '支付端' }],
    })
  })
})
