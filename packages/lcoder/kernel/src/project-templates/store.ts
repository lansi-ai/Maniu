/**
 * 项目模板的本地存储与释放：内置模板只读，自建模板落在 `~/.lcoder/project-templates/<id>/`。
 *
 * 释放到目标目录时先在目标旁边写一份完整暂存，再逐项 rename 进目标目录；目标目录必须
 * 已经存在且为空（或只含 `.git` 与隐藏文件），已有同名文件一律拒收，避免覆盖用户资产。
 * 从工作区保存时会跳过依赖、构建产物、环境文件与数据库，并对单文件体积与总数量设上限。
 */

import { createHash, randomUUID } from 'node:crypto'
import {
  existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { extract, list } from 'tar'

import {
  BUILTIN_PROJECT_TEMPLATES, builtinDesignSystemFiles, builtinRequirementText,
} from './builtin.js'
import type {
  CreateFromTemplateInput,
  CreateProjectFromTemplateValue,
  DeleteUserProjectTemplateValue,
  ProjectTemplateCategory,
  ProjectTemplateDefinition,
  ProjectTemplateFile,
  ProjectTemplateMeta,
  ProjectTemplatePortal,
  ReleaseCloudProjectStarterInput,
  SaveProjectTemplateInput,
  SaveProjectTemplateValue,
} from './types.js'

/** 默认用户模板根；调用方可在测试里传临时目录覆盖。 */
export const USER_PROJECT_TEMPLATES_DIR = join(homedir(), '.lcoder', 'project-templates')

/** 用户模板 id 允许的形态；同时用于删除时的路径安全校验。 */
const TEMPLATE_ID = /^[a-z0-9][a-z0-9-]{0,63}$/u

/** 单个文件上限 512 KB。 */
const MAX_FILE_BYTES = 512 * 1024

/** 单套自建模板最多打包 200 个文件。 */
const MAX_FILES = 200

/** 打包时整目录跳过的名称。 */
const SKIP_DIRECTORIES = new Set(['.git', 'node_modules', 'dist', 'lib', 'build', 'coverage'])

/** 环境文件与数据库文件不进入模板。 */
const ENV_FILE = /^\.env(?:\..*)?$/iu
const DATABASE_FILE = /\.(?:db|sqlite|sqlite3)(?:[.-].*)?$/iu

const DEFAULT_LIBRARY_ID = 'modern-glass'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isCategory(value: unknown): value is ProjectTemplateCategory {
  return value === 'retail'
    || value === 'booking'
    || value === 'crm'
    || value === 'community'
    || value === 'kanban'
    || value === 'custom'
}

function isPortal(value: unknown): value is ProjectTemplatePortal {
  return value === 'dual' || value === 'mobile' || value === 'desktop'
}

function isSafeRelativePath(path: string): boolean {
  if (path === '' || path.includes('\0') || isAbsolute(path)) return false
  const normalized = path.replaceAll('\\', '/')
  if (normalized.startsWith('/')) return false
  const segments = normalized.split('/')
  return segments.every(segment => segment !== '' && segment !== '.' && segment !== '..')
}

function metaOf(definition: ProjectTemplateDefinition): ProjectTemplateMeta {
  return {
    id: definition.id,
    name: definition.name,
    category: definition.category,
    portal: definition.portal,
    libraryId: definition.libraryId,
    ...(definition.prototypeTemplateId === undefined
      ? {}
      : { prototypeTemplateId: definition.prototypeTemplateId }),
    summary: definition.summary,
    modules: [...definition.modules],
    builtin: definition.builtin,
    ...(definition.updatedAt === undefined ? {} : { updatedAt: definition.updatedAt }),
  }
}

/**
 * 取用户模板根目录；测试或特殊部署可显式覆盖。
 * @param userDir - 可选用户模板根。
 * @returns 绝对目录。
 */
export function userProjectTemplatesDir(userDir?: string): string {
  return resolve(userDir ?? USER_PROJECT_TEMPLATES_DIR)
}

function userTemplateDir(userDir: string, id: string): string {
  return join(userDir, id)
}

function parseMeta(value: unknown, fallbackId: string): ProjectTemplateMeta | null {
  if (!isRecord(value)) return null
  const name = typeof value.name === 'string' ? value.name.trim() : ''
  if (name === '') return null
  const category = isCategory(value.category) ? value.category : 'custom'
  const portal = isPortal(value.portal) ? value.portal : 'dual'
  const modules = Array.isArray(value.modules)
    ? value.modules.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
      .map(item => item.trim())
    : []
  const updatedAt = typeof value.updatedAt === 'string' && !Number.isNaN(Date.parse(value.updatedAt))
    ? value.updatedAt
    : undefined
  return {
    id: typeof value.id === 'string' && TEMPLATE_ID.test(value.id) ? value.id : fallbackId,
    name,
    category,
    portal,
    libraryId: typeof value.libraryId === 'string' && value.libraryId.trim() !== ''
      ? value.libraryId.trim()
      : DEFAULT_LIBRARY_ID,
    ...(typeof value.prototypeTemplateId === 'string' && value.prototypeTemplateId.trim() !== ''
      ? { prototypeTemplateId: value.prototypeTemplateId.trim() }
      : {}),
    summary: typeof value.summary === 'string' ? value.summary.trim() : '',
    modules,
    builtin: false,
    ...(updatedAt === undefined ? {} : { updatedAt }),
  }
}

interface UserTemplateRecord {
  readonly meta: ProjectTemplateMeta
  readonly dir: string
}

function readUserTemplate(dir: string, id: string): UserTemplateRecord | null {
  const metaPath = join(dir, 'template.json')
  if (!existsSync(metaPath)) return null
  try {
    const parsed: unknown = JSON.parse(readFileSync(metaPath, 'utf8'))
    const meta = parseMeta(parsed, id)
    return meta === null ? null : { meta: { ...meta, id }, dir }
  } catch {
    // 手工改坏的 template.json 不阻塞列表，整条跳过。
    return null
  }
}

function userTemplateRecords(userDir: string): readonly UserTemplateRecord[] {
  if (!existsSync(userDir)) return []
  const records: UserTemplateRecord[] = []
  let entries
  try {
    entries = readdirSync(userDir, { withFileTypes: true })
  } catch {
    return []
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || !TEMPLATE_ID.test(entry.name)) continue
    const record = readUserTemplate(join(userDir, entry.name), entry.name)
    if (record !== null) records.push(record)
  }
  return records.sort((left, right) => (right.meta.updatedAt ?? '').localeCompare(left.meta.updatedAt ?? ''))
}

function builtinMetaById(id: string): ProjectTemplateDefinition | undefined {
  return BUILTIN_PROJECT_TEMPLATES.find(template => template.id === id)
}

/**
 * 列出内置模板与本机自建模板；自建模板按更新时间倒序。
 * @param userDir - 可选用户模板根；测试传临时目录。
 * @returns 模板元数据列表。
 */
export function listProjectTemplates(userDir?: string): readonly ProjectTemplateMeta[] {
  const root = userProjectTemplatesDir(userDir)
  const builtin = BUILTIN_PROJECT_TEMPLATES.map(metaOf)
  return [...builtin, ...userTemplateRecords(root).map(record => record.meta)]
}

function walkFiles(root: string): readonly { readonly relativePath: string; readonly size: number }[] {
  const result: { readonly relativePath: string; readonly size: number }[] = []
  const queue: string[] = ['']
  while (queue.length > 0) {
    const current = queue.shift() ?? ''
    const absolute = current === '' ? root : join(root, current)
    let entries
    try {
      entries = readdirSync(absolute, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      const childRelative = current === '' ? entry.name : `${current}/${entry.name}`
      if (entry.isDirectory()) {
        if (!SKIP_DIRECTORIES.has(entry.name)) queue.push(childRelative)
        continue
      }
      if (!entry.isFile()) continue
      if (ENV_FILE.test(entry.name) || DATABASE_FILE.test(entry.name)) continue
      const stats = statSync(join(root, childRelative))
      result.push({ relativePath: childRelative, size: stats.size })
    }
  }
  return result
}

/** 云端 starter 打包沿用的单文件上限。 */
export const CLOUD_STARTER_MAX_FILE_BYTES = MAX_FILE_BYTES

/** 云端 starter 打包沿用的文件数上限。 */
export const CLOUD_STARTER_MAX_FILES = MAX_FILES

/** 一条可进入全栈 starter 包的工作区文件。 */
export interface WorkspacePackageEntry {
  readonly relativePath: string
  readonly size: number
}

/**
 * 按项目模板的脱敏黑名单遍历工作区；不跟随符号链接。
 * @param workspacePath - 工作区根目录。
 * @returns 相对路径与字节数；目录不存在时为空数组。
 */
export function listWorkspacePackageEntries(workspacePath: string): readonly WorkspacePackageEntry[] {
  const root = resolve(workspacePath)
  if (!existsSync(root) || !statSync(root).isDirectory()) return []
  return [...walkFiles(root)].sort((left, right) => left.relativePath.localeCompare(right.relativePath))
}

function readUserFiles(dir: string): readonly ProjectTemplateFile[] {
  const filesRoot = join(dir, 'files')
  if (!existsSync(filesRoot)) return []
  const files: ProjectTemplateFile[] = []
  for (const entry of walkFiles(filesRoot)) {
    try {
      files.push({ path: entry.relativePath, content: readFileSync(join(filesRoot, entry.relativePath), 'utf8') })
    } catch {
      // 读取失败的单文件跳过，不破坏整套模板。
    }
  }
  return files
}

function userDefinition(record: UserTemplateRecord): ProjectTemplateDefinition {
  const files = readUserFiles(record.dir)
  const requirementPath = '.spec/requirements/REQ-01.md'
  const storedRequirement = files.find(file => file.path === requirementPath)?.content ?? ''
  return {
    ...record.meta,
    builtin: false,
    files,
    requirementText: storedRequirement === ''
      ? genericRequirementText(record.meta, record.meta.name, undefined)
      : storedRequirement,
  }
}

function genericRequirementText(
  meta: ProjectTemplateMeta,
  projectName: string,
  customNote: string | undefined,
): string {
  const note = customNote?.trim() ?? ''
  const modules = meta.modules.length === 0 ? '（按需求补充模块）' : meta.modules.join('、')
  return `# ${projectName} · ${meta.name}

## 背景与目标
${meta.summary === '' ? '按模板快速搭建可上线的业务底座。' : meta.summary}
${note === '' ? '' : `补充说明：${note}\n`}
## 适用角色与范围边界
本期模块：${modules}。
范围以需求正文与设计系统为准，模板只提供结构起点。

## 核心用户流程
1. 用户进入首页，浏览核心数据与入口。
2. 用户完成新增、编辑、筛选或状态流转。
3. 管理端处理待办并核对结果。

## 功能与业务规则
- 每个模块都要有真实数据、空态、失败提示与重复提交保护。
- 表单字段与校验以需求正文为准，不照搬模板示例。

## 权限、空态与异常边界
- 未登录或权限不足时只展示只读信息。
- 请求失败时保留当前输入并允许重试。

## 验收标准
- AC-1：当用户完成核心流程时，系统应持久化结果并可见。
- AC-2：当输入不合法时，系统应给出就地提示并拒绝提交。
- AC-3：当空列表出现时，系统应展示空态与创建入口。
`
}

function projectYaml(templateId: string): string {
  return `kind: web
repo:
  url: https://example.com/${templateId}.git
  branch: main
docs: {}
environments: {}
`
}

function assertTargetDirectory(targetDir: string): void {
  if (!existsSync(targetDir)) throw new Error(`目标目录不存在：${targetDir}`)
  const stats = statSync(targetDir)
  if (!stats.isDirectory()) throw new Error(`目标路径不是目录：${targetDir}`)
  for (const entry of readdirSync(targetDir)) {
    if (entry === '.git' || entry.startsWith('.')) continue
    throw new Error(`目标目录不是空的：请只保留 .git 与隐藏文件，发现「${entry}」`)
  }
}

function writeStagedFiles(stageDir: string, files: ReadonlyMap<string, string>): readonly string[] {
  const written: string[] = []
  for (const [path, content] of files) {
    if (!isSafeRelativePath(path)) throw new Error(`模板文件路径不合法：${path}`)
    const target = join(stageDir, ...path.split('/'))
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, content, 'utf8')
    written.push(path)
  }
  return written
}

/**
 * 按模板释放一套全栈项目。
 *
 * 目标目录必须已存在且为空（或只含 `.git` 与隐藏文件）；源码先写入旁边暂存目录，
 * 再按顶层条目 rename 进目标。释放内容始终包含 `.spec/project.yaml`、
 * `.spec/requirements/REQ-01.md` 与 `.spec/design-system/`。
 * @param input - 模板 id、项目名、目标目录与可选补充说明。
 * @param userDir - 可选用户模板根；内置模板也用它解析自建模板。
 * @returns 目标目录、需求路径与已写入文件。
 * @throws 模板不存在、目标目录不合法或已有同名文件。
 */
export function createProjectFromTemplate(
  input: CreateFromTemplateInput,
  userDir?: string,
): CreateProjectFromTemplateValue {
  const templateId = input.templateId.trim()
  const projectName = input.projectName.trim()
  if (projectName === '') throw new Error('项目名称不能为空')
  if (!TEMPLATE_ID.test(templateId)) throw new Error(`模板 id 不合法：${templateId}`)

  const root = userProjectTemplatesDir(userDir)
  const builtin = builtinMetaById(templateId)
  const record = builtin === undefined ? readUserTemplate(userTemplateDir(root, templateId), templateId) : null
  if (builtin === undefined && record === null) throw new Error(`项目模板不存在：${templateId}`)
  const definition = builtin ?? userDefinition(record as UserTemplateRecord)

  const targetDir = resolve(input.targetDir)
  assertTargetDirectory(targetDir)

  const files = new Map<string, string>()
  for (const file of definition.files) {
    if (!isSafeRelativePath(file.path)) continue
    files.set(file.path, file.content)
  }
  files.set('.spec/project.yaml', projectYaml(definition.id))
  const requirementPath = '.spec/requirements/REQ-01.md'
  if (!files.has(requirementPath)) {
    files.set(requirementPath, builtin === undefined
      ? genericRequirementText(metaOf(definition), projectName, input.customNote)
      : builtinRequirementText(builtin, projectName, input.customNote))
  }
  for (const file of builtinDesignSystemFiles(definition.libraryId)) {
    if (!files.has(file.path)) files.set(file.path, file.content)
  }

  const topLevel = new Set([...files.keys()].map(path => path.split('/')[0] ?? path))
  for (const entry of topLevel) {
    if (existsSync(join(targetDir, entry))) {
      throw new Error(`目标目录已存在同名条目：${entry}`)
    }
  }
  for (const path of files.keys()) {
    if (existsSync(join(targetDir, ...path.split('/')))) {
      throw new Error(`目标目录已存在同名文件：${path}`)
    }
  }

  const stageDir = join(dirname(targetDir), `.${basename(targetDir)}.lcoder-stage-${randomUUID()}`)
  const moved: string[] = []
  try {
    mkdirSync(stageDir, { recursive: true })
    writeStagedFiles(stageDir, files)
    for (const entry of readdirSync(stageDir)) {
      renameSync(join(stageDir, entry), join(targetDir, entry))
      moved.push(entry)
    }
    rmSync(stageDir, { recursive: true, force: true })
  } catch (error: unknown) {
    for (const entry of moved) {
      try {
        rmSync(join(targetDir, entry), { recursive: true, force: true })
      } catch {
        // 回滚尽力而为；原始错误更重要。
      }
    }
    rmSync(stageDir, { recursive: true, force: true })
    throw error
  }

  return {
    templateId: definition.id,
    targetDir,
    requirementPath,
    designSystemDir: '.spec/design-system',
    files: [...files.keys()],
  }
}

function uniqueTemplateId(base: string, root: string): string {
  const taken = new Set([
    ...BUILTIN_PROJECT_TEMPLATES.map(template => template.id),
    ...userTemplateRecords(root).map(record => record.meta.id),
  ])
  if (!taken.has(base)) return base
  for (let index = 2; index < 1000; index += 1) {
    const candidate = `${base}-${String(index)}`
    if (!taken.has(candidate)) return candidate
  }
  return `${base}-${String(Date.now())}`
}

function slugOf(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '')
  return slug === '' ? `custom-${Date.now().toString(36)}` : slug
}

/**
 * 从一个工作区保存自建项目模板。
 *
 * 跳过 `.git`、`node_modules`、`.env*`、`*.db*`、`*.sqlite*`、`dist`、`lib`、`build`、
 * `coverage` 与符号链接；单文件超过 512 KB 或总数超过 200 个时跳过并在结果中提示。
 * @param input - 工作区、名称、分类与可选元数据。
 * @param userDir - 可选用户模板根；测试传临时目录。
 * @returns 自建模板元数据、打包文件数与跳过项。
 * @throws 工作区不存在、没有可打包文件或写入失败。
 */
export function saveProjectTemplateFromWorkspace(
  input: SaveProjectTemplateInput,
  userDir?: string,
): SaveProjectTemplateValue {
  const workspacePath = resolve(input.workspacePath)
  if (!existsSync(workspacePath) || !statSync(workspacePath).isDirectory()) {
    throw new Error(`工作区不存在或不是目录：${input.workspacePath}`)
  }
  const name = input.name.trim()
  if (name === '') throw new Error('模板名称不能为空')
  const category: ProjectTemplateCategory = isCategory(input.category) ? input.category : 'custom'
  const portal: ProjectTemplatePortal = input.portal !== undefined && isPortal(input.portal)
    ? input.portal
    : 'dual'
  const root = userProjectTemplatesDir(userDir)
  mkdirSync(root, { recursive: true })
  const id = uniqueTemplateId(slugOf(input.id ?? name), root)
  const skipped: string[] = []
  const selected: ProjectTemplateFile[] = []
  // 勾选项只影响打包范围；源码骨架始终打进去，模板才是可直接运行的项目。
  const includeRequirements = input.includeRequirements !== false
  const includeDesignSystem = input.includeDesignSystem !== false
  const includeSeedData = input.includeSeedData !== false

  const candidates = walkFiles(workspacePath)
  for (const entry of candidates) {
    if (!includeRequirements && entry.relativePath.startsWith('.spec/requirements/')) continue
    if (!includeDesignSystem && (entry.relativePath.startsWith('.spec/design-system/')
      || entry.relativePath.startsWith('.spec/prototypes/'))) continue
    if (!includeSeedData && entry.relativePath === 'data/seed.mjs') continue
    if (selected.length >= MAX_FILES) {
      skipped.push(`文件总数超过 ${String(MAX_FILES)} 个，后续文件未打包`)
      break
    }
    if (!isSafeRelativePath(entry.relativePath)) {
      skipped.push(`${entry.relativePath}：路径不合法`)
      continue
    }
    if (entry.size > MAX_FILE_BYTES) {
      skipped.push(`${entry.relativePath}：超过 512 KB`)
      continue
    }
    let buffer: Buffer
    try {
      buffer = readFileSync(join(workspacePath, entry.relativePath))
    } catch {
      skipped.push(`${entry.relativePath}：读取失败`)
      continue
    }
    if (buffer.includes(0)) {
      skipped.push(`${entry.relativePath}：二进制文件`)
      continue
    }
    selected.push({ path: entry.relativePath, content: buffer.toString('utf8') })
  }
  if (selected.length === 0) throw new Error('工作区没有可打包的文本文件')

  const updatedAt = new Date().toISOString()
  const meta: ProjectTemplateMeta = {
    id,
    name,
    category,
    portal,
    libraryId: typeof input.libraryId === 'string' && input.libraryId.trim() !== ''
      ? input.libraryId.trim()
      : DEFAULT_LIBRARY_ID,
    ...(typeof input.prototypeTemplateId === 'string' && input.prototypeTemplateId.trim() !== ''
      ? { prototypeTemplateId: input.prototypeTemplateId.trim() }
      : {}),
    summary: typeof input.summary === 'string' ? input.summary.trim() : '',
    modules: input.modules === undefined
      ? []
      : input.modules.filter(item => item.trim() !== '').map(item => item.trim()),
    builtin: false,
    updatedAt,
  }
  const templateJson = {
    version: 1,
    ...meta,
  }

  const stageDir = join(root, `.stage-${randomUUID()}`)
  try {
    mkdirSync(join(stageDir, 'files'), { recursive: true })
    for (const file of selected) {
      const target = join(stageDir, 'files', ...file.path.split('/'))
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, file.content, 'utf8')
    }
    writeFileSync(join(stageDir, 'template.json'), `${JSON.stringify(templateJson, null, 2)}\n`, 'utf8')
    renameSync(stageDir, userTemplateDir(root, id))
  } catch (error: unknown) {
    rmSync(stageDir, { recursive: true, force: true })
    throw error
  }

  return { template: meta, fileCount: selected.length, skipped }
}

/**
 * 从已校验的云端 project-starter 归档包释放一套项目。
 *
 * 解压前校验整包 SHA-256；归档条目必须是普通文件或目录，拒绝绝对路径、
 * `..` 与符号链接。释放仍沿用空目录校验、`.spec` 初始化与顶层 rename。
 * @param input - 归档路径、摘要、starter 元数据与目标目录。
 * @returns 目标目录、需求路径与已写入文件。
 * @throws 摘要不匹配、条目不安全、目标目录不合法或写盘失败。
 */
export async function releaseCloudProjectStarter(
  input: ReleaseCloudProjectStarterInput,
): Promise<CreateProjectFromTemplateValue> {
  const archivePath = resolve(input.archivePath)
  if (!existsSync(archivePath) || !statSync(archivePath).isFile()) {
    throw new Error(`归档包不存在：${input.archivePath}`)
  }
  const expectedSha = input.archiveSha256.trim().toLowerCase()
  if (!/^[0-9a-f]{64}$/u.test(expectedSha)) throw new Error('归档包 SHA-256 不合法')
  const actualSha = createHash('sha256').update(readFileSync(archivePath)).digest('hex')
  if (actualSha !== expectedSha) throw new Error('归档包 SHA-256 校验失败')

  const projectName = input.projectName.trim()
  if (projectName === '') throw new Error('项目名称不能为空')
  const starterId = input.starterId.trim()
  if (!TEMPLATE_ID.test(starterId)) throw new Error(`starter id 不合法：${input.starterId}`)
  const targetDir = resolve(input.targetDir)
  assertTargetDirectory(targetDir)

  const stageDir = join(dirname(targetDir), `.${basename(targetDir)}.lcoder-stage-${randomUUID()}`)
  const moved: string[] = []
  try {
    mkdirSync(stageDir, { recursive: true })
    const entries: { readonly path: string; readonly type: string }[] = []
    await list({
      file: archivePath,
      onReadEntry: (entry) => {
        entries.push({ path: entry.path, type: entry.type })
      },
    })
    for (const entry of entries) {
      if (entry.type !== 'File' && entry.type !== 'Directory') {
        throw new Error(`归档包包含不允许的条目类型：${entry.path}`)
      }
      const normalized = entry.path.replace(/\/+$/u, '')
      if (!isSafeRelativePath(normalized)) throw new Error(`归档包包含不安全的路径：${entry.path}`)
    }
    await extract({
      file: archivePath,
      cwd: stageDir,
      strict: true,
      preservePaths: false,
      chmod: false,
      noMtime: true,
    })

    const meta: ProjectTemplateMeta = {
      id: starterId,
      name: input.starterName,
      category: 'custom',
      portal: 'dual',
      libraryId: input.libraryId === undefined || input.libraryId.trim() === ''
        ? DEFAULT_LIBRARY_ID
        : input.libraryId.trim(),
      summary: '',
      modules: [],
      builtin: false,
    }
    const required = new Map<string, string>()
    required.set('.spec/project.yaml', projectYaml(starterId))
    const requirementPath = '.spec/requirements/REQ-01.md'
    required.set(requirementPath, genericRequirementText(meta, projectName, input.customNote))
    for (const file of builtinDesignSystemFiles(meta.libraryId)) {
      if (!required.has(file.path)) required.set(file.path, file.content)
    }
    for (const [path, content] of required) {
      const target = join(stageDir, ...path.split('/'))
      if (existsSync(target)) continue
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, content, 'utf8')
    }

    const topLevel = new Set(readdirSync(stageDir))
    for (const entry of topLevel) {
      if (existsSync(join(targetDir, entry))) {
        throw new Error(`目标目录已存在同名条目：${entry}`)
      }
    }
    for (const entry of topLevel) {
      renameSync(join(stageDir, entry), join(targetDir, entry))
      moved.push(entry)
    }
    rmSync(stageDir, { recursive: true, force: true })
    return {
      templateId: starterId,
      targetDir,
      requirementPath,
      designSystemDir: '.spec/design-system',
      files: walkFiles(targetDir).map(entry => entry.relativePath),
    }
  } catch (error: unknown) {
    for (const entry of moved) {
      try {
        rmSync(join(targetDir, entry), { recursive: true, force: true })
      } catch {
        // 回滚尽力而为；原始错误更重要。
      }
    }
    rmSync(stageDir, { recursive: true, force: true })
    throw error
  }
}

/**
 * 删除一套自建模板；内置模板与非法 id 一律拒绝。
 * @param id - 自建模板目录标识。
 * @param userDir - 可选用户模板根。
 * @returns 删除结果。
 * @throws id 形态不合法或目标是内置模板。
 */
export function deleteUserProjectTemplate(id: string, userDir?: string): DeleteUserProjectTemplateValue {
  const target = id.trim()
  if (!TEMPLATE_ID.test(target)) throw new Error(`模板 id 不合法：${id}`)
  if (builtinMetaById(target) !== undefined) throw new Error(`内置模板不能删除：${target}`)
  const root = userProjectTemplatesDir(userDir)
  const dir = userTemplateDir(root, target)
  if (!existsSync(dir)) return { id: target, deleted: false }
  rmSync(dir, { recursive: true, force: true })
  return { id: target, deleted: true }
}

/**
 * 取内置模板定义；测试与释放逻辑共用。
 * @param id - 模板 id。
 * @returns 内置模板；不存在时为 undefined。
 */
export function builtinProjectTemplate(id: string): ProjectTemplateDefinition | undefined {
  return builtinMetaById(id)
}
