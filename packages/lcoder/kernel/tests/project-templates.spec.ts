/** 全栈项目模板：内置释放、目录保护、脱敏保存、删除与真实预览服务生命周期。 */
import { spawnSync } from 'node:child_process'
import { createConnection } from 'node:net'
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { loadProject } from '../src/kernel/project-store.js'
import { BUILTIN_PROJECT_TEMPLATES } from '../src/project-templates/builtin.js'
import { ProjectDevServers } from '../src/project-templates/dev-server.js'
import {
  createProjectFromTemplate, deleteUserProjectTemplate, listProjectTemplates,
  saveProjectTemplateFromWorkspace,
} from '../src/project-templates/store.js'

const tempDirs: string[] = []
let servers: ProjectDevServers | null = null

afterEach(async () => {
  await servers?.disposeAll()
  servers = null
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function write(root: string, path: string, content: string): void {
  const target = join(root, ...path.split('/'))
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, content, 'utf8')
}

function listRelative(root: string, current = ''): readonly string[] {
  const dir = current === '' ? root : join(root, ...current.split('/'))
  const entries: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const child = current === '' ? entry.name : `${current}/${entry.name}`
    if (entry.isDirectory()) entries.push(...listRelative(root, child))
    else entries.push(child)
  }
  return entries
}

function readAll(root: string): string {
  return listRelative(root).map(path => readFileSync(join(root, ...path.split('/')), 'utf8')).join('\n')
}

async function portOpen(port: number): Promise<boolean> {
  return new Promise((resolveOpen) => {
    const socket = createConnection({ host: '127.0.0.1', port })
    const finish = (open: boolean): void => {
      socket.destroy()
      resolveOpen(open)
    }
    socket.once('connect', () => { finish(true) })
    socket.once('error', () => { finish(false) })
    socket.setTimeout(800, () => { finish(false) })
  })
}

interface ItemView {
  readonly id: number
  readonly title: string
  readonly status: string
  readonly note: string
}

interface ItemsBody {
  readonly items: readonly ItemView[]
}

interface ItemBody {
  readonly item: ItemView
}

describe('内置项目模板', () => {
  it('5 套模板可列出、可释放，目录含需求、设计与可运行源码', () => {
    const userDir = tempDir('lcoder-user-templates-')
    expect(BUILTIN_PROJECT_TEMPLATES.map(template => template.id)).toEqual([
      'retail',
      'booking',
      'crm',
      'community',
      'kanban',
    ])
    const listed = listProjectTemplates(userDir)
    expect(listed.filter(template => template.builtin).map(template => template.id)).toEqual([
      'retail',
      'booking',
      'crm',
      'community',
      'kanban',
    ])
    for (const template of BUILTIN_PROJECT_TEMPLATES) {
      expect(template.modules.length).toBeGreaterThanOrEqual(5)
      expect(template.files.some(file => file.path === 'server.mjs')).toBe(true)
      expect(template.files.some(file => file.path === 'public/index.html')).toBe(true)
      expect(template.files.some(file => file.path === 'data/seed.mjs')).toBe(true)
      expect(template.files.some(file => file.path === '.spec/design-system/tokens.css')).toBe(true)

      const target = tempDir(`lcoder-project-${template.id}-`)
      const result = createProjectFromTemplate({
        templateId: template.id,
        projectName: '示例项目',
        targetDir: target,
        customNote: '优先跑通主流程。',
      }, userDir)
      expect(result.targetDir).toBe(target)
      expect(result.requirementPath).toBe('.spec/requirements/REQ-01.md')
      expect(existsSync(join(target, '.spec', 'project.yaml'))).toBe(true)
      expect(loadProject(join(target, '.spec'))?.kind).toBe('web')
      expect(existsSync(join(target, '.spec', 'requirements', 'REQ-01.md'))).toBe(true)
      expect(existsSync(join(target, '.spec', 'design-system', 'tokens.css'))).toBe(true)
      expect(existsSync(join(target, 'server.mjs'))).toBe(true)
      expect(existsSync(join(target, 'public', 'index.html'))).toBe(true)
      expect(existsSync(join(target, 'data', 'seed.mjs'))).toBe(true)
      const html = readFileSync(join(target, 'public', 'index.html'), 'utf8')
      expect(html).toContain('/api/items')
      expect(html).toContain('data-theme="light"')
      expect(html).not.toContain('__TITLE__')
      expect(html).not.toContain('__STATUSES__')
      const packageJson = JSON.parse(readFileSync(join(target, 'package.json'), 'utf8')) as {
        readonly type?: string
        readonly scripts?: Record<string, string>
      }
      expect(packageJson.type).toBe('module')
      expect(packageJson.scripts?.dev).toBe('node server.mjs')
      const requirement = readFileSync(join(target, '.spec', 'requirements', 'REQ-01.md'), 'utf8')
      for (const heading of [
        '## 背景与目标',
        '## 适用角色与范围边界',
        '## 核心用户流程',
        '## 功能与业务规则',
        '## 权限、空态与异常边界',
        '## 验收标准',
      ]) expect(requirement).toContain(heading)
      expect(requirement).toContain('示例项目')
      expect(requirement).toContain('优先跑通主流程。')
    }
  })

  it('目标目录非空时拒绝覆盖', () => {
    const target = tempDir('lcoder-nonempty-')
    writeFileSync(join(target, 'keep.txt'), '用户文件', 'utf8')
    expect(() => createProjectFromTemplate({
      templateId: 'retail',
      projectName: '示例项目',
      targetDir: target,
    }, tempDir('lcoder-user-templates-'))).toThrow(/目标目录不是空的/)
  })
})

describe('自建项目模板', () => {
  it('打包时排除环境、依赖、构建产物与数据库，并删除自建模板', () => {
    const userDir = tempDir('lcoder-user-templates-')
    const workspace = tempDir('lcoder-workspace-')
    write(workspace, 'server.mjs', "console.log('ok')\n")
    write(workspace, 'public/index.html', '<!doctype html><title>demo</title>\n')
    write(workspace, 'data/seed.mjs', "console.log('seed')\n")
    write(workspace, '.env', 'TOP_SECRET_VALUE=should-not-copy\n')
    write(workspace, '.env.local', 'TOP_SECRET_VALUE=also-not-copy\n')
    write(workspace, 'src/.env', 'TOP_SECRET_VALUE=nested\n')
    write(workspace, 'node_modules/pkg/index.js', 'module.exports = 1\n')
    write(workspace, 'dist/bundle.js', 'bundle\n')
    write(workspace, 'data/app.db', 'sqlite-bytes\n')
    write(workspace, 'data/local.sqlite', 'sqlite-bytes\n')
    write(workspace, '.git/config', '[core]\n')

    const saved = saveProjectTemplateFromWorkspace({
      workspacePath: workspace,
      name: '资产台账底座',
      category: 'custom',
      portal: 'desktop',
      summary: '自建资产模板',
      modules: ['资产', '审批'],
    }, userDir)
    expect(saved.template.builtin).toBe(false)
    expect(saved.template.id).toMatch(/^[a-z0-9][a-z0-9-]{0,63}$/u)
    expect(listProjectTemplates(userDir).some(template => template.id === saved.template.id)).toBe(true)

    const templateDir = join(userDir, saved.template.id)
    const relative = listRelative(templateDir)
    expect(relative).toContain('files/server.mjs')
    expect(relative).toContain('files/public/index.html')
    expect(relative.some(path => path.includes('node_modules'))).toBe(false)
    expect(relative.some(path => path.includes('dist/'))).toBe(false)
    expect(relative.some(path => path.endsWith('.env') || path.includes('.env.'))).toBe(false)
    expect(relative.some(path => path.endsWith('.db') || path.endsWith('.sqlite'))).toBe(false)
    expect(readAll(templateDir)).not.toContain('TOP_SECRET_VALUE')

    const target = tempDir('lcoder-from-user-')
    const created = createProjectFromTemplate({
      templateId: saved.template.id,
      projectName: '新项目',
      targetDir: target,
    }, userDir)
    expect(created.files).toContain('server.mjs')
    expect(existsSync(join(target, 'server.mjs'))).toBe(true)
    expect(existsSync(join(target, '.spec', 'requirements', 'REQ-01.md'))).toBe(true)

    const deleted = deleteUserProjectTemplate(saved.template.id, userDir)
    expect(deleted.deleted).toBe(true)
    expect(existsSync(templateDir)).toBe(false)
    expect(() => deleteUserProjectTemplate('retail', userDir)).toThrow(/内置模板不能删除/)
    expect(() => deleteUserProjectTemplate('../escape', userDir)).toThrow(/id 不合法/)
  })

  it('取消勾选时只保留骨架源码，不打包需求、设计系统与种子', () => {
    const userDir = tempDir('lcoder-user-templates-')
    const workspace = tempDir('lcoder-workspace-')
    write(workspace, 'server.mjs', "console.log('ok')\n")
    write(workspace, 'public/index.html', '<!doctype html><title>demo</title>\n')
    write(workspace, 'data/seed.mjs', "console.log('seed')\n")
    write(workspace, '.spec/requirements/REQ-01.md', '# 需求\n')
    write(workspace, '.spec/design-system/tokens.css', ':root{--accent:#000}\n')
    write(workspace, '.spec/prototypes/__project__/index.html', '<!doctype html>\n')

    const saved = saveProjectTemplateFromWorkspace({
      workspacePath: workspace,
      name: '仅骨架模板',
      category: 'custom',
      includeRequirements: false,
      includeDesignSystem: false,
      includeSeedData: false,
    }, userDir)
    const relative = listRelative(join(userDir, saved.template.id))
    expect(relative).toContain('files/server.mjs')
    expect(relative).toContain('files/public/index.html')
    expect(relative.some(path => path.includes('.spec/'))).toBe(false)
    expect(relative.some(path => path.endsWith('seed.mjs'))).toBe(false)
  })

  it('超过 200 个文件时截断并提示', () => {
    const userDir = tempDir('lcoder-user-templates-')
    const workspace = tempDir('lcoder-workspace-')
    write(workspace, 'server.mjs', "console.log('ok')\n")
    mkdirSync(join(workspace, 'bulk'), { recursive: true })
    for (let index = 0; index < 205; index += 1) {
      writeFileSync(join(workspace, 'bulk', `file-${String(index).padStart(3, '0')}.txt`), 'x', 'utf8')
    }
    const saved = saveProjectTemplateFromWorkspace({
      workspacePath: workspace,
      name: 'bulk-template',
      category: 'custom',
    }, userDir)
    expect(saved.fileCount).toBe(200)
    expect(saved.skipped.some(item => item.includes('超过 200'))).toBe(true)
  })

  it('超过 512 KB 的单文件被跳过并提示', () => {
    const userDir = tempDir('lcoder-user-templates-')
    const workspace = tempDir('lcoder-workspace-')
    write(workspace, 'server.mjs', "console.log('ok')\n")
    writeFileSync(join(workspace, 'huge.txt'), 'x'.repeat(512 * 1024 + 1), 'utf8')
    const saved = saveProjectTemplateFromWorkspace({
      workspacePath: workspace,
      name: 'huge-template',
      category: 'custom',
    }, userDir)
    expect(saved.skipped.some(item => item.includes('超过 512 KB'))).toBe(true)
    expect(listRelative(join(userDir, saved.template.id)).some(path => path.endsWith('huge.txt'))).toBe(false)
  })
})

describe('项目模板预览服务', () => {
  it('真实启动 retail 模板，跑通健康检查与资源 CRUD，并在停止后释放端口', async () => {
    const userDir = tempDir('lcoder-user-templates-')
    const target = tempDir('lcoder-live-')
    createProjectFromTemplate({
      templateId: 'retail',
      projectName: '零售预览',
      targetDir: target,
    }, userDir)
    const seedRun = spawnSync(process.execPath, ['data/seed.mjs'], { cwd: target, encoding: 'utf8' })
    expect(seedRun.status, seedRun.stderr).toBe(0)
    servers = new ProjectDevServers()
    const started = await servers.start(target)
    expect(started.running).toBe(true)
    expect(started.url).toBeDefined()
    expect(started.port).toBeGreaterThan(0)
    const base = started.url ?? ''
    const port = started.port ?? 0

    const healthResponse = await fetch(`${base}/api/health`)
    const health = await healthResponse.json() as { readonly ok?: boolean; readonly template?: string }
    expect(healthResponse.status).toBe(200)
    expect(health.ok).toBe(true)
    expect(health.template).toBe('retail')

    const initialResponse = await fetch(`${base}/api/items`)
    const initial = await initialResponse.json() as ItemsBody
    expect(initialResponse.status).toBe(200)
    expect(initial.items.length).toBeGreaterThanOrEqual(6)
    expect(initial.items.length).toBeLessThanOrEqual(10)

    const createResponse = await fetch(`${base}/api/items`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '模板测试商品', status: '在售', note: '由单测创建' }),
    })
    const created = await createResponse.json() as ItemBody
    expect(createResponse.status).toBe(201)
    expect(created.item.title).toBe('模板测试商品')
    expect(created.item.id).toBeGreaterThan(0)

    const patchResponse = await fetch(`${base}/api/items/${String(created.item.id)}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status: '已售罄' }),
    })
    const patched = await patchResponse.json() as ItemBody
    expect(patchResponse.status).toBe(200)
    expect(patched.item.status).toBe('已售罄')

    const deleteResponse = await fetch(`${base}/api/items/${String(created.item.id)}`, { method: 'DELETE' })
    expect(deleteResponse.status).toBe(200)
    const afterDelete = await fetch(`${base}/api/items`)
    const final = await afterDelete.json() as ItemsBody
    expect(final.items.some(item => item.id === created.item.id)).toBe(false)

    expect(servers.status(target).running).toBe(true)
    const stopped = await servers.stop(target)
    expect(stopped.running).toBe(false)
    expect(await portOpen(port)).toBe(false)
  }, 30_000)
})
