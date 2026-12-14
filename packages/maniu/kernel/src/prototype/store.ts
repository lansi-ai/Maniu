/**
 * 原型附件的持久化：把参考图写进 `.spec/prototypes/<编号>/refs/`，并支持清除。
 *
 * 与聊天附件不同，这些文件是需求原型的持久产物，不属于任何会话回执。
 * 文件名一律清洗成叶子名，路径仍经过 `prototypePath` 的越界校验。
 *
 * 暂存/快照也在本模块：`staged.json` 是尚未落盘的打磨，`history/<编号>.html`
 * 是每次覆盖正式版前的旧版归档。二者都不改需求正文；正文同步只在提交时按
 * 需求状态与评审处置情况受控进行。
 *
 * 作用域是需求编号或项目级统一活原型的 `__project__`。项目级读取在项目主原型
 * 尚未落盘时回退到最近一条需求的产物；写入始终落在请求的作用域目录，不会改到
 * 某条需求的独立原型。
 *
 * 设计系统包落在 `.spec/design-system/[<门户>/]`，四份文件各自原子写；
 * 门户是 `default`、`user` 或 `admin`，由 `paths.ts` 校验。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'

import { listRequirementIds, loadRequirement, patchRequirementDraft, saveRequirement } from '../kernel/requirement-store.js'
import type { RequirementPrototype } from '../schema/spec.js'
import { PrototypeError } from './summary.js'
import {
  assertTemplatePageId, designSystemDir, isProjectScopeDir, isTemplateScopeDir, MAX_SNAPSHOTS, PROJECT_SCOPE_DIR,
  prototypeHistoryDir, prototypePath,
  prototypePortalChunkPath, prototypePortalChunksDir, prototypePortalPath, prototypePortalShellPath,
  prototypeSnapshotPath, prototypeStagedPath, TEMPLATE_SCOPE_DIR,
  templateManifestPath, templatePagePath, templatePagesDir, templateStagedDir, templateStagedPagePath, templateTokensPath,
} from './paths.js'
import type { DesignSystemPortal, PrototypePortalSlot } from './paths.js'
import { injectPrototypeRuntimeShell } from './runtime-shell.js'
import {
  assembleTemplateHtmlFromWorkspace, parseTemplateWorkspaceManifest, splitTemplateHtmlToWorkspace,
} from './template-workspace.js'
import type { TemplateWorkspaceManifest, TemplateWorkspaceSplit } from './template-workspace.js'
import { StagedPrototypeSchema } from './types.js'
import type {
  PrototypeChangeKind, PrototypeCommitOptions, PrototypeCommitResult, PrototypeRestoreSnapshotValue,
  PrototypeSnapshotMeta, RequirementSyncStatus, StagedPrototype,
} from './types.js'

/** 单张参考图的体积上限（字节）。 */
export const MAX_REF_BYTES = 2 * 1024 * 1024

/** 设计系统包只允许这四个固定文件名。 */
export const DESIGN_SYSTEM_FILE_NAMES = ['tokens.css', 'base.css', 'DESIGN.md', 'manifest.json'] as const

/** 设计系统包的文件名。 */
export type DesignSystemFileName = (typeof DESIGN_SYSTEM_FILE_NAMES)[number]

/** 设计系统包的四个文件内容，缺一不可。 */
export type DesignSystemPackContents = Readonly<Record<DesignSystemFileName, string>>

/** 设计系统包的落盘回执：规格根相对目录与已写入文件名。 */
export interface DesignSystemPackWriteResult {
  readonly dir: string
  readonly files: readonly string[]
}

/** 参考附件落盘的根目录段。 */
const REFS_DIR = 'refs'

/** 快照文件名：`毫秒-序号.html`，与 `assertSnapshotId` 的形态一致。 */
const SNAPSHOT_FILE = /^\d{13}-\d{1,4}\.html$/

/**
 * 整块原子写：先写同目录临时文件再 rename，避免读方看到半截 JSON 或 HTML。
 * @param target - 目标绝对路径。
 * @param content - UTF-8 文本。
 */
export function writeAtomic(target: string, content: string): void {
  mkdirSync(dirname(target), { recursive: true })
  const temp = `${target}.tmp-${String(process.pid)}-${Date.now().toString(36)}`
  try {
    writeFileSync(temp, content, 'utf8')
    renameSync(temp, target)
  } catch (error) {
    // 临时文件残留没有读方，但要清掉，免得在原型目录里堆积垃圾。
    rmSync(temp, { force: true })
    throw error
  }
}

/**
 * 取下一个快照编号：同毫秒内按序号递增，字典序就是时间序。
 * @param dir - 已存在的快照目录。
 * @returns 形如 `001769000000000-0` 的编号。
 */
function nextSnapshotId(dir: string): string {
  const ms = String(Date.now()).padStart(13, '0')
  const existing = new Set(readdirSync(dir).filter(name => SNAPSHOT_FILE.test(name)).map(name => name.slice(0, -5)))
  let sequence = 0
  let id = `${ms}-${String(sequence)}`
  while (existing.has(id)) {
    sequence += 1
    id = `${ms}-${String(sequence)}`
  }
  return id
}

/**
 * 归档后淘汰超出上限的最旧快照。
 * @param specRoot - 规格根。
 * @param scopeDir - 作用域目录名。
 */
function pruneSnapshots(specRoot: string, scopeDir: string): void {
  const dir = prototypeHistoryDir(specRoot, scopeDir)
  if (!existsSync(dir)) return
  const files = readdirSync(dir).filter(name => SNAPSHOT_FILE.test(name)).sort()
  for (const name of files.slice(0, Math.max(0, files.length - MAX_SNAPSHOTS))) {
    rmSync(join(dir, name), { force: true })
  }
}

/** 一次按作用域回退命中的读取：命中的作用域目录与实际值。 */
interface ScopedRead<T> {
  readonly scopeDir: string
  readonly value: T
}

/**
 * 按顺序取第一份命中的读取结果。
 * @param scopes - 已排序的作用域目录。
 * @param read - 单作用域读取；没有该产物时返回 undefined。
 * @returns 命中的作用域与值；全都没有时返回 undefined。
 */
function firstScoped<T>(
  scopes: readonly string[],
  read: (scopeDir: string) => T | undefined,
): ScopedRead<T> | undefined {
  for (const scopeDir of scopes) {
    const value = read(scopeDir)
    if (value !== undefined) return { scopeDir, value }
  }
  return undefined
}

/**
 * 项目级读取的作用域顺序：项目主原型已落盘时只读它，否则先读项目级目录，再按编号
 * 从新到旧读需求目录（最近的需求原型排在最前）。需求级作用域只读它自己。
 *
 * 回退只影响读取：写入始终落在请求的作用域目录。
 * @param specRoot - 规格根。
 * @param scopeDir - 请求的作用域目录名。
 * @returns 按优先级排列的作用域目录。
 */
export function prototypeReadScopes(specRoot: string, scopeDir: string): string[] {
  if (!isProjectScopeDir(scopeDir)) return [scopeDir]
  if (existsSync(prototypePath(specRoot, PROJECT_SCOPE_DIR, 'index.html'))) return [PROJECT_SCOPE_DIR]
  return [PROJECT_SCOPE_DIR, ...listRequirementIds(specRoot).reverse()]
}

/**
 * 读一个作用域目录自己的正式版 HTML，不回溯。
 * @param specRoot - 规格根。
 * @param scopeDir - 作用域目录名。
 * @returns HTML 原文，或 undefined。
 */
function readPrototypeHtmlAt(specRoot: string, scopeDir: string): string | undefined {
  const path = prototypePath(specRoot, scopeDir, 'index.html')
  return existsSync(path) ? readFileSync(path, 'utf8') : undefined
}

/**
 * 读一个作用域目录自己的暂存原型，不回溯；文件不存在返回 undefined，形状不合按失败抛出。
 * @param specRoot - 规格根。
 * @param scopeDir - 作用域目录名。
 * @returns 暂存原型，或 undefined。
 */
function readStagedPrototypeAt(specRoot: string, scopeDir: string): StagedPrototype | undefined {
  const path = prototypeStagedPath(specRoot, scopeDir)
  if (!existsSync(path)) return undefined
  return StagedPrototypeSchema.parse(JSON.parse(readFileSync(path, 'utf8')))
}

/**
 * 删掉一个作用域目录自己的暂存文件；模板作用域连同 `staged/` 逐页暂存一起清空。
 * @param specRoot - 规格根。
 * @param scopeDir - 作用域目录名。
 */
function discardStagedAt(specRoot: string, scopeDir: string): void {
  rmSync(prototypeStagedPath(specRoot, scopeDir), { force: true })
  if (isTemplateScopeDir(scopeDir)) clearTemplateStagedPages(specRoot)
}

/**
 * 清空模板工作区的逐页暂存目录；目录不存在时是无操作。
 * @param specRoot - 规格根。
 */
function clearTemplateStagedPages(specRoot: string): void {
  rmSync(templateStagedDir(specRoot), { recursive: true, force: true })
}

/**
 * 列出单个作用域目录自己的历史快照，按时间倒序、最多 10 条。
 * @param specRoot - 规格根。
 * @param scopeDir - 作用域目录名。
 * @returns 快照元数据。
 */
function listSnapshotsAt(specRoot: string, scopeDir: string): PrototypeSnapshotMeta[] {
  const dir = prototypeHistoryDir(specRoot, scopeDir)
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter(name => SNAPSHOT_FILE.test(name))
    .map((name) => {
      const snapshotId = name.slice(0, -5)
      return {
        snapshotId,
        createdAt: new Date(Number.parseInt(snapshotId.slice(0, 13), 10)).toISOString(),
        bytes: statSync(join(dir, name)).size,
      }
    })
    .sort((left, right) => right.snapshotId.localeCompare(left.snapshotId))
    .slice(0, MAX_SNAPSHOTS)
}

/**
 * 把一份设计系统包原子写入 `.spec/design-system/[<门户>/]`。
 *
 * 默认门户是单端产品的唯一真相源：写成功后移除历史的 `user/`、`admin/` 子目录，
 * 避免旧的端目录让质量门禁继续按双端产品要求同屏两个视图。
 * @param specRoot - 规格根。
 * @param portal - 落盘门户。
 * @param files - 四个固定文件的文本内容。
 * @returns 规格根相对目录与已写入文件名。
 * @throws 门户不合法；写盘或清理旧端目录失败时抛出底层错误并清理临时文件。
 */
export function writeDesignSystemPack(
  specRoot: string,
  portal: DesignSystemPortal,
  files: DesignSystemPackContents,
): DesignSystemPackWriteResult {
  const dir = designSystemDir(specRoot, portal)
  for (const name of DESIGN_SYSTEM_FILE_NAMES) {
    writeAtomic(join(dir, name), files[name])
  }
  if (portal === 'default') {
    for (const legacy of ['user', 'admin'] as const) {
      rmSync(designSystemDir(specRoot, legacy), { recursive: true, force: true })
      // 单端产品的设计系统与原型端目录一起收敛：清掉旧双端残留，避免单端原型被强行拼回双端。
      clearPortalArtifacts(specRoot, legacy)
    }
  }
  return {
    dir: relative(specRoot, dir).replaceAll('\\', '/'),
    files: [...DESIGN_SYSTEM_FILE_NAMES],
  }
}

/**
 * 把参考图的 base64 字节写入规格库。
 * @param specRoot - 规格根。
 * @param requirementId - 需求编号。
 * @param name - 原始文件名；只取叶子名，去掉路径分隔符。
 * @param data - 规范 base64（不带 data URL 前缀）。
 * @returns 规格根相对路径与实际字节数。
 */
export function writePrototypeRef(
  specRoot: string,
  requirementId: string,
  name: string,
  data: string,
): { readonly path: string; readonly bytes: number } {
  const leaf = basename(name.trim().replaceAll('\\', '/'))
  if (leaf === '' || leaf === '.' || leaf === '..') {
    throw new Error('prototype: 参考图文件名不合法')
  }
  const bytes = Buffer.from(data, 'base64')
  if (bytes.length === 0) throw new Error('prototype: 参考图内容为空')
  if (bytes.length > MAX_REF_BYTES) throw new Error('prototype: 参考图超过 2MB 上限')
  const target = prototypePath(specRoot, requirementId, REFS_DIR, leaf)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, bytes)
  return { path: `prototypes/${requirementId}/${REFS_DIR}/${leaf}`, bytes: bytes.length }
}

/**
 * 清除一条需求的原型：先移除 YAML 的 prototype 字段，再删除原型目录。
 * 目录删除失败不会回滚字段——残留的空目录比指向已删除文件的字段危害小。
 * @param specRoot - 规格根。
 * @param requirementId - 需求编号。
 */
export function clearPrototype(specRoot: string, requirementId: string): void {
  const requirement = loadRequirement(specRoot, requirementId)
  if (requirement.prototype === undefined) return
  const { prototype: _removed, ...rest } = requirement
  saveRequirement(specRoot, rest)
  rmSync(prototypePath(specRoot, requirementId), { recursive: true, force: true })
}

/**
 * 人采纳原型：只在已有原型的登记上写采纳时刻，不改 HTML 与参考。
 * @param specRoot - 规格根。
 * @param requirementId - 需求编号。
 * @param at - 采纳时刻。
 */
export function adoptPrototype(specRoot: string, requirementId: string, at: string): void {
  const requirement = loadRequirement(specRoot, requirementId)
  if (requirement.prototype === undefined) {
    throw new Error('prototype: 这条需求还没有原型，无法采纳')
  }
  saveRequirement(specRoot, {
    ...requirement,
    prototype: { ...requirement.prototype, adoptedAt: at },
  })
}

/**
 * 读取正式版原型 HTML；没有文件时返回 undefined。
 *
 * 项目级作用域在主原型尚未落盘时回退到需求原型，避免升级后既有数据在项目视图里丢失。
 * @param specRoot - 规格根。
 * @param scopeDir - 作用域目录名；需求编号或 `__project__`。
 * @returns HTML 原文，或 undefined。
 */
export function readPrototypeHtml(specRoot: string, scopeDir: string): string | undefined {
  return firstScoped(prototypeReadScopes(specRoot, scopeDir), dir => readPrototypeHtmlAt(specRoot, dir))?.value
}

/**
 * 原子写一份暂存原型；只落 `staged.json`，不碰正式版与需求正文。
 * @param specRoot - 规格根。
 * @param scopeDir - 作用域目录名；需求编号或 `__project__`。
 * @param staged - 待暂存的完整原型。
 */
export function writeStagedPrototype(specRoot: string, scopeDir: string, staged: StagedPrototype): void {
  const parsed = StagedPrototypeSchema.parse(staged)
  writeAtomic(prototypeStagedPath(specRoot, scopeDir), JSON.stringify(parsed, null, 2))
}

/**
 * 清掉模板工作区现有的清单、基础样式与逐页正文；播种新模板前调用，避免旧页残留。
 *
 * 只处理 `__template__` 作用域；逐页暂存不在这里清，由 `discardStagedPrototype` 负责。
 * @param specRoot - 规格根。
 */
export function clearTemplateWorkspace(specRoot: string): void {
  rmSync(templateManifestPath(specRoot), { force: true })
  rmSync(templateTokensPath(specRoot), { force: true })
  rmSync(templatePagesDir(specRoot), { recursive: true, force: true })
}

/**
 * 原子写一套模板工作区：先清空旧 `pages/`，再写清单、基础样式与逐页正文。
 * @param specRoot - 规格根。
 * @param workspace - 拆分结果。
 */
export function writeTemplateWorkspace(specRoot: string, workspace: TemplateWorkspaceSplit): void {
  rmSync(templatePagesDir(specRoot), { recursive: true, force: true })
  writeAtomic(templateManifestPath(specRoot), JSON.stringify(workspace.manifest, null, 2))
  writeAtomic(templateTokensPath(specRoot), workspace.tokensCss)
  for (const [pageId, pageHtml] of Object.entries(workspace.pages)) {
    writeAtomic(templatePagePath(specRoot, pageId), pageHtml)
  }
}

/**
 * 读模板工作区清单；尚未播种成多页模板时返回 undefined。
 * @param specRoot - 规格根。
 * @returns 校验后的清单，或 undefined。
 */
export function readTemplateWorkspaceManifest(specRoot: string): TemplateWorkspaceManifest | undefined {
  const path = templateManifestPath(specRoot)
  if (!existsSync(path)) return undefined
  return parseTemplateWorkspaceManifest(readFileSync(path, 'utf8'))
}

/**
 * 读出模板工作区的逐页暂存正文。
 * @param specRoot - 规格根。
 * @returns pageId 到正文的映射；目录不存在时为空对象。
 */
function readTemplateStagedPages(specRoot: string): Record<string, string> {
  const dir = templateStagedDir(specRoot)
  if (!existsSync(dir)) return {}
  const pages: Record<string, string> = {}
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.html')) continue
    const pageId = name.slice(0, -'.html'.length)
    try {
      assertTemplatePageId(pageId)
    } catch {
      continue
    }
    pages[pageId] = readFileSync(join(dir, name), 'utf8')
  }
  return pages
}

/** 按页暂存一次模板改动的输入。 */
export interface StagedTemplatePageWriteInput {
  /** 要替换正文的模板页 id；必须已在 `manifest.json` 里登记。 */
  readonly pageId: string
  /** 该页 section 内的新正文；页级样式与脚本应一并带上。 */
  readonly pageHtml: string
  readonly changeKind: PrototypeChangeKind
  /** 1–4 条给人读的改动摘要。 */
  readonly summary: readonly string[]
  readonly changedDomPaths: readonly string[]
}

/**
 * 只改模板的一页：先原子写 `staged/<pageId>.html`，再用工作区拼回完整暂存 HTML。
 *
 * 基线取当前暂存版（没有则取播种的 `index.html`），所以连续按页修改不会丢上一页的
 * 暂存；拼装时逐页正文会自动加 `@scope`，再把运行时外壳注入 `staged.json` 的 HTML，
 * 其余页与 section 属性保持原样。正式版与需求正文不受影响。
 * @param specRoot - 规格根。
 * @param input - 页面 id、正文、改动性质、摘要与改动路径。
 * @returns 写入的暂存原型。
 * @throws 页面 id 不合法、模板工作区不存在或清单里没有该页。
 */
export function writeStagedTemplatePage(specRoot: string, input: StagedTemplatePageWriteInput): StagedPrototype {
  const pageId = assertTemplatePageId(input.pageId)
  const manifest = readTemplateWorkspaceManifest(specRoot)
  if (manifest === undefined) {
    throw new PrototypeError(
      '模板还没有多页工作区，请重新打开模板后再按页修改',
      'PROTOTYPE/FAILED',
    )
  }
  if (!manifest.pages.some(page => page.pageId === pageId)) {
    throw new PrototypeError(
      `模板工作区里没有 pageId 为「${pageId}」的页面，请先在画布确认页面后重试`,
      'PROTOTYPE/FAILED',
    )
  }
  const previous = readStagedPrototypeAt(specRoot, TEMPLATE_SCOPE_DIR)
  const baseHtml = previous?.html ?? readPrototypeHtmlAt(specRoot, TEMPLATE_SCOPE_DIR)
  const base = baseHtml === undefined ? null : splitTemplateHtmlToWorkspace(baseHtml)

  writeAtomic(templateStagedPagePath(specRoot, pageId), input.pageHtml)

  const tokensPath = templateTokensPath(specRoot)
  const tokensCss = existsSync(tokensPath) ? readFileSync(tokensPath, 'utf8') : base?.tokensCss ?? ''
  const html = injectPrototypeRuntimeShell(assembleTemplateHtmlFromWorkspace({
    manifest,
    tokensCss,
    basePages: base?.pages ?? {},
    stagedPages: readTemplateStagedPages(specRoot),
  }))
  const staged: StagedPrototype = {
    requirementId: TEMPLATE_SCOPE_DIR,
    html,
    changeKind: input.changeKind,
    summary: input.summary,
    changedDomPaths: [...new Set([`section[data-tpl-page-id="${pageId}"]`, ...input.changedDomPaths])],
    createdAt: new Date().toISOString(),
  }
  writeStagedPrototype(specRoot, TEMPLATE_SCOPE_DIR, staged)
  return staged
}

/**
 * 原子写一份分端原型到 `portals/<user|admin>.html`；不碰 `staged.json` 与正式版。
 * @param specRoot - 规格根。
 * @param portal - 端；只接受 `user` 或 `admin`。
 * @param html - 该端完整单文件 HTML。
 */
export function writePrototypePortalHtml(specRoot: string, portal: PrototypePortalSlot, html: string): void {
  writeAtomic(prototypePortalPath(specRoot, portal), html)
}

/**
 * 读一份已落盘的分端原型。
 * @param specRoot - 规格根。
 * @param portal - 端；只接受 `user` 或 `admin`。
 * @returns HTML 原文，或 undefined。
 */
export function readPrototypePortalHtml(specRoot: string, portal: PrototypePortalSlot): string | undefined {
  const path = prototypePortalPath(specRoot, portal)
  return existsSync(path) ? readFileSync(path, 'utf8') : undefined
}

/**
 * 清空一端的旧分片目录，保留外壳；新一轮外壳落盘前调用，避免旧分片混入新原型。
 * @param specRoot - 规格根。
 * @param portal - 端；只接受 `user` 或 `admin`。
 */
export function clearPortalChunks(specRoot: string, portal: PrototypePortalSlot): void {
  const dir = prototypePortalChunksDir(specRoot, portal)
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
}

/**
 * 删除一端的正式装配产物与整个端目录（外壳与分片）；单端收敛或蓝图移除该端时调用。
 * @param specRoot - 规格根。
 * @param portal - 端；只接受 `user` 或 `admin`。
 */
export function clearPortalArtifacts(specRoot: string, portal: PrototypePortalSlot): void {
  rmSync(prototypePortalPath(specRoot, portal), { force: true })
  rmSync(dirname(prototypePortalShellPath(specRoot, portal)), { recursive: true, force: true })
}

/**
 * 清空两端的全部旧产物：外壳、分片与正式装配产物一起删掉；全量重做前调用。
 * @param specRoot - 规格根。
 */
export function clearAllPortalArtifacts(specRoot: string): void {
  for (const portal of ['user', 'admin'] as const) clearPortalArtifacts(specRoot, portal)
}

/**
 * 原子写一端的外壳 `portals/<portal>/shell.html`；不碰装配产物与分片。
 * @param specRoot - 规格根。
 * @param portal - 端；只接受 `user` 或 `admin`。
 * @param html - 该端外壳 HTML。
 */
export function writePortalShell(specRoot: string, portal: PrototypePortalSlot, html: string): void {
  writeAtomic(prototypePortalShellPath(specRoot, portal), html)
}

/**
 * 读一端的外壳。
 * @param specRoot - 规格根。
 * @param portal - 端；只接受 `user` 或 `admin`。
 * @returns HTML 原文，或 undefined。
 */
export function readPortalShell(specRoot: string, portal: PrototypePortalSlot): string | undefined {
  const path = prototypePortalShellPath(specRoot, portal)
  return existsSync(path) ? readFileSync(path, 'utf8') : undefined
}

/**
 * 原子写一个分片脚本 `portals/<portal>/chunks/<chunkId>.js`。
 * @param specRoot - 规格根。
 * @param portal - 端；只接受 `user` 或 `admin`。
 * @param chunkId - 分片编号，路径规则会再校验一次。
 * @param content - 分片脚本正文；只向 `window.__lcoderModules` 注册模块。
 */
export function writePortalChunk(
  specRoot: string,
  portal: PrototypePortalSlot,
  chunkId: string,
  content: string,
): void {
  writeAtomic(prototypePortalChunkPath(specRoot, portal, chunkId), content)
}

/** 一个已落盘分片的编号与正文。 */
export interface PortalChunkFile {
  readonly id: string
  readonly content: string
}

/**
 * 按编号自然顺序列出一端的全部已落盘分片。
 * @param specRoot - 规格根。
 * @param portal - 端；只接受 `user` 或 `admin`。
 * @returns 分片列表；目录不存在时为空数组。
 */
export function listPortalChunks(specRoot: string, portal: PrototypePortalSlot): PortalChunkFile[] {
  const dir = prototypePortalChunksDir(specRoot, portal)
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter(name => name.endsWith('.js'))
    .map(name => name.slice(0, -3))
    .sort((left, right) => left.localeCompare(right, 'en', { numeric: true }))
    .map(id => ({ id, content: readFileSync(join(dir, `${id}.js`), 'utf8') }))
}

/**
 * 读暂存原型；文件不存在返回 null，形状不合按失败抛出，不静默降级。
 *
 * 项目级作用域回退顺序与正式版一致，界面因此能看到既有需求的暂存改动。
 * @param specRoot - 规格根。
 * @param scopeDir - 作用域目录名；需求编号或 `__project__`。
 * @returns 暂存原型或 null。
 */
export function readStagedPrototype(specRoot: string, scopeDir: string): StagedPrototype | null {
  return firstScoped(prototypeReadScopes(specRoot, scopeDir), dir => readStagedPrototypeAt(specRoot, dir))?.value ?? null
}

/**
 * 丢弃当前可见的暂存原型；没有暂存时是无操作。
 * @param specRoot - 规格根。
 * @param scopeDir - 作用域目录名；需求编号或 `__project__`。
 */
export function discardStagedPrototype(specRoot: string, scopeDir: string): void {
  const hit = firstScoped(prototypeReadScopes(specRoot, scopeDir), (dir) => {
    const path = prototypeStagedPath(specRoot, dir)
    return existsSync(path) ? dir : undefined
  })
  if (hit !== undefined) discardStagedAt(specRoot, hit.value)
  // 逐页暂存可能与 staged.json 不同步落盘：模板作用域无条件清目录，避免残留页混回下次拼装。
  if (isTemplateScopeDir(scopeDir)) clearTemplateStagedPages(specRoot)
}

/**
 * 把一份旧版 HTML 归档进历史；归档后保留最多 10 份。
 * @param specRoot - 规格根。
 * @param scopeDir - 作用域目录名；需求编号或 `__project__`。
 * @param html - 旧版正文；没有旧版时不归档。
 * @returns 新快照编号，或 undefined。
 */
export function saveSnapshot(specRoot: string, scopeDir: string, html: string | undefined): string | undefined {
  if (html === undefined || html === '') return undefined
  const dir = prototypeHistoryDir(specRoot, scopeDir)
  mkdirSync(dir, { recursive: true })
  const snapshotId = nextSnapshotId(dir)
  writeFileSync(prototypeSnapshotPath(specRoot, scopeDir, snapshotId), html, 'utf8')
  pruneSnapshots(specRoot, scopeDir)
  return snapshotId
}

/**
 * 列出历史快照，按时间倒序，最多 10 条。
 *
 * 项目级作用域先读自己的历史，为空时回退到需求原型的历史。
 * @param specRoot - 规格根。
 * @param scopeDir - 作用域目录名；需求编号或 `__project__`。
 * @returns 快照元数据。
 */
export function listSnapshots(specRoot: string, scopeDir: string): PrototypeSnapshotMeta[] {
  for (const candidate of prototypeReadScopes(specRoot, scopeDir)) {
    const items = listSnapshotsAt(specRoot, candidate)
    if (items.length > 0) return items
  }
  return []
}

/**
 * 只读读取一份历史快照的 HTML，不修改任何磁盘文件。
 * @param specRoot - 规格根。
 * @param scopeDir - 作用域目录名；需求编号或 `__project__`。
 * @param snapshotId - 历史列表给出的安全编号。
 * @returns 快照 HTML 原文。
 */
export function readSnapshotHtml(
  specRoot: string,
  scopeDir: string,
  snapshotId: string,
): string {
  const hit = firstScoped(prototypeReadScopes(specRoot, scopeDir), (dir) => {
    const path = prototypeSnapshotPath(specRoot, dir, snapshotId)
    return existsSync(path) ? readFileSync(path, 'utf8') : undefined
  })
  if (hit === undefined) {
    throw new PrototypeError('这份快照不存在', 'PROTOTYPE/SNAPSHOT_NOT_FOUND')
  }
  return hit.value
}

/**
 * 恢复一份历史快照：当前正式版先归档，再把快照原子写回 `index.html`；
 * 需求级作用域同步刷新 YAML 登记，项目级作用域不碰任何需求文件。
 * @param specRoot - 规格根。
 * @param scopeDir - 作用域目录名；需求编号或 `__project__`。
 * @param snapshotId - 历史列表给出的安全编号。
 * @returns 恢复时刻与恢复后的 HTML。
 */
export function restoreSnapshot(
  specRoot: string,
  scopeDir: string,
  snapshotId: string,
): PrototypeRestoreSnapshotValue {
  const html = readSnapshotHtml(specRoot, scopeDir, snapshotId)
  saveSnapshot(specRoot, scopeDir, readPrototypeHtml(specRoot, scopeDir))
  writeAtomic(prototypePath(specRoot, scopeDir, 'index.html'), html)
  const restoredAt = new Date().toISOString()
  if (!isProjectScopeDir(scopeDir)) {
    const requirement = loadRequirement(specRoot, scopeDir)
    if (requirement.prototype !== undefined) {
      saveRequirement(specRoot, {
        ...requirement,
        prototype: { ...requirement.prototype, generatedAt: restoredAt },
      })
    }
  }
  return { restoredAt, html }
}

/**
 * 提交暂存：归档旧版、原子写新版；需求级作用域再写 YAML 登记并按状态受控回写正文，
 * 项目级作用域不关联需求，只落原型本身。
 *
 * 正文基线冲突时抛结构化错误且保留 `staged.json`，原型本身已经落盘；
 * 有未决评审或已过审锁定只跳过正文同步，不阻断原型落盘。
 * @param specRoot - 规格根。
 * @param scopeDir - 作用域目录名；需求编号或 `__project__`。
 * @param options - 是否应用正文提案、提案模式（wire 契约字段）。
 * @returns 提交回执。
 */
export function commitStagedPrototype(
  specRoot: string,
  scopeDir: string,
  options: PrototypeCommitOptions = {},
): PrototypeCommitResult {
  const stagedHit = firstScoped(prototypeReadScopes(specRoot, scopeDir), dir => readStagedPrototypeAt(specRoot, dir))
  if (stagedHit === undefined) {
    throw new PrototypeError('当前作用域还没有暂存原型，无法提交', 'PROTOTYPE/NO_STAGED')
  }
  const staged = stagedHit.value
  const committedAt = new Date().toISOString()

  const snapshotId = saveSnapshot(specRoot, scopeDir, readPrototypeHtml(specRoot, scopeDir))
  writeAtomic(prototypePath(specRoot, scopeDir, 'index.html'), staged.html)

  if (isProjectScopeDir(scopeDir)) {
    discardStagedAt(specRoot, stagedHit.scopeDir)
    return {
      committedAt,
      ...(snapshotId === undefined ? {} : { snapshotId }),
      requirementSync: 'none',
      message: '项目级统一活原型不关联需求正文，本次没有改动任何需求。',
    }
  }

  const requirement = loadRequirement(specRoot, scopeDir)
  const prior = requirement.prototype
  const prototype: RequirementPrototype = {
    path: `prototypes/${scopeDir}/index.html`,
    generatedAt: committedAt,
    references: prior === undefined ? [] : [...prior.references],
    ...(prior?.referenceSummary === undefined || prior.referenceSummary === '' ? {} : { referenceSummary: prior.referenceSummary }),
    ...(prior?.quality === undefined ? {} : { quality: prior.quality }),
    ...(prior?.adoptedAt === undefined ? {} : { adoptedAt: prior.adoptedAt }),
  }
  saveRequirement(specRoot, { ...requirement, prototype })

  let requirementSync: RequirementSyncStatus = 'none'
  let message: string | undefined
  const diff = staged.requirementDiff
  if (options.applyRequirementDiff === true && diff !== undefined) {
    const hasPending = requirement.reviews.some(review =>
      review.decision === undefined || review.decision === 'pending',
    )
    if (requirement.state === 'confirmed') {
      requirementSync = 'skipped_locked'
      message = options.requirementAmendMode === 'amend'
        ? '需求已确认（签署后锁定），amend 模式也不改需求正文；原型已落盘，正文变更请走正式流程。'
        : '需求已确认（签署后锁定），原型已落盘但需求正文未改；正文变更请走正式流程。'
    } else if (hasPending) {
      requirementSync = 'skipped_pending'
      message = '这条需求有未处置的评审，原型已落盘但需求正文未改；请先处置评审再同步正文。'
    } else if (requirement.state === 'draft') {
      try {
        patchRequirementDraft(specRoot, scopeDir, diff.baseContent, diff.proposedContent)
        requirementSync = 'patched'
      } catch (error) {
        throw new PrototypeError(
          `需求正文回写失败：${error instanceof Error ? error.message : String(error)}`,
          'PROTOTYPE/REQUIREMENT_BASELINE_CONFLICT',
        )
      }
    } else {
      requirementSync = 'skipped_locked'
      message = `需求当前处于「${requirement.state}」，原型已落盘但需求正文未改。`
    }
  }

  discardStagedAt(specRoot, stagedHit.scopeDir)
  return {
    committedAt,
    ...(snapshotId === undefined ? {} : { snapshotId }),
    requirementSync,
    ...(message === undefined ? {} : { message }),
  }
}
