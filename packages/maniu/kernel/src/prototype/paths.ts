/**
 * 原型产物与设计系统包的路径规则：原型写入 `.spec/prototypes/<作用域目录>/`，
 * 设计系统包写入 `.spec/design-system/[<门户>/]`。
 *
 * 作用域目录是需求编号（`REQ-01`）、项目级统一活原型的固定目录
 * `__project__`，或模板精调的保留目录 `__template__`。路径来自模型（工具入参）
 * 或界面（上传文件名），都不可信：绝对路径、`..` 越界和空段一律拒绝。这里只判定
 * 「目标是否仍在指定作用域的原型目录内」，不创建目录，也不读取内容。
 */
import { isAbsolute, relative, resolve, sep } from 'node:path'

/** 原型目录在规格根下的固定段。 */
export const PROTOTYPES_DIR = 'prototypes'

/** 设计系统包在规格根下的固定目录段。 */
export const DESIGN_SYSTEM_DIR = 'design-system'

/** 设计系统包可落盘的门户：项目默认，或按用户 / 管理员分层的覆盖。 */
export type DesignSystemPortal = 'default' | 'user' | 'admin'

/** 门户允许值；wire 校验之外再做一次运行时拦截，防止越界段进入路径。 */
const DESIGN_SYSTEM_PORTALS: readonly DesignSystemPortal[] = ['default', 'user', 'admin']

/** 项目级统一活原型的作用域目录名；它不是需求编号，也不参与需求编号分配。 */
export const PROJECT_SCOPE_DIR = '__project__'

/**
 * 模板精调作用域目录名：官方单页模板在 Studio 里打磨时落在这里，
 * 与项目需求和项目级正式原型互不影响。
 */
export const TEMPLATE_SCOPE_DIR = '__template__'

/**
 * 模板多文件工作区的固定文件名与目录段：清单、基础样式与逐页正文。
 *
 * 模板精调只在 `__template__` 作用域落这套文件，`index.html` 仍是供渲染与
 * 云端保存识别的完整多页 HTML；工作区的分页文件只是同一份内容的可编辑拆片。
 */
export const TEMPLATE_MANIFEST_FILE = 'manifest.json'

/** 模板工作区的基础样式文件名；不含运行时外壳与页级局部样式。 */
export const TEMPLATE_TOKENS_FILE = 'tokens.css'

/** 模板工作区的逐页正文目录段。 */
export const TEMPLATE_PAGES_DIR = 'pages'

/** 模板工作区的页级暂存目录段；丢弃暂存时整目录删除。 */
export const TEMPLATE_STAGED_DIR = 'staged'

/** 模板页 id 允许的形态：它同时是文件名，不能含分隔符、点号或引号。 */
const TEMPLATE_PAGE_ID = /^[A-Za-z0-9_-]{1,64}$/

/** 分端暂存目录在项目级作用域下的固定段。 */
export const PORTALS_DIR = 'portals'

/**
 * 可独立生成并落盘的一端；双端装配只认这两个值。
 * 与设计系统门户同名，但这里指 HTML 产物，不是规范包。
 */
export type PrototypePortalSlot = 'user' | 'admin'

/** 分端目录允许的值；调用方给的值先过这里，再进路径。 */
const PORTAL_SLOTS: readonly PrototypePortalSlot[] = ['user', 'admin']

/** 分端外壳与分片的目录段：`portals/<portal>/`；与装配后的 `portals/<portal>.html` 并存。 */
export const PORTAL_SHELL_FILE = 'shell.html'

/** 分片目录段：`portals/<portal>/chunks/`。 */
export const PORTAL_CHUNKS_DIR = 'chunks'

/** 分片编号允许的形态；它同时是脚本文件名，不能含分隔符或点号。 */
const CHUNK_ID = /^[A-Za-z0-9_-]{1,40}$/

/** 单份 HTML 的体积上限（字节）。 */
export const MAX_HTML_BYTES = 512 * 1024

/** 暂存原型的固定文件名。 */
export const STAGED_FILE = 'staged.json'

/** 历史快照的固定目录段。 */
export const HISTORY_DIR = 'history'

/** 历史快照最多保留份数；归档新快照后淘汰最旧的。 */
export const MAX_SNAPSHOTS = 10

/** 快照编号：13 位毫秒时间戳 + 同毫秒内的 1~4 位序号，零填充保证字典序等于时间序。 */
const SNAPSHOT_ID = /^\d{13}-\d{1,4}$/

/**
 * 设计系统包的落点目录：默认门户是 `.spec/design-system/`，用户与管理员门户各占一层子目录。
 * @param specRoot - 规格根。
 * @param portal - 落盘门户。
 * @returns 设计系统目录的绝对路径。
 * @throws portal 不在允许集合内。
 */
export function designSystemDir(specRoot: string, portal: DesignSystemPortal): string {
  if (!DESIGN_SYSTEM_PORTALS.some(candidate => candidate === portal)) {
    throw new Error('prototype: 设计系统门户不合法')
  }
  return portal === 'default'
    ? resolve(specRoot, DESIGN_SYSTEM_DIR)
    : resolve(specRoot, DESIGN_SYSTEM_DIR, portal)
}

/**
 * 把请求里的可选需求编号折成原型作用域目录：缺省或空白表示项目级统一活原型，
 * 给出需求编号时用该编号的独立原型目录。
 * @param requirementId - 调用方给出的需求编号；`undefined` 或空白表示项目级。
 * @returns `prototypes/` 下的作用域目录名。
 */
export function prototypeScopeDir(requirementId: string | undefined): string {
  const id = requirementId?.trim() ?? ''
  return id === '' ? PROJECT_SCOPE_DIR : id
}

/**
 * 判定作用域目录名是否指向项目级统一活原型。
 * @param scopeDir - `prototypes/` 下的作用域目录名。
 * @returns 项目级作用域时为 true。
 */
export function isProjectScopeDir(scopeDir: string): boolean {
  return scopeDir === PROJECT_SCOPE_DIR
}

/**
 * 判定作用域目录名是否指向模板精调作用域。
 * @param scopeDir - `prototypes/` 下的作用域目录名。
 * @returns 模板精调作用域时为 true。
 */
export function isTemplateScopeDir(scopeDir: string): boolean {
  return scopeDir === TEMPLATE_SCOPE_DIR
}

/**
 * 解析一个原型目录下的目标路径，并确认它没有跳出该目录。
 * @param specRoot - 规格根。
 * @param scopeDir - 作用域目录名；需求编号或 `__project__`，调用方已校验需求编号。
 * @param segments - 原型目录内的相对段，如 `index.html`、`refs/logo.png`。
 * @returns 目标绝对路径。
 * @throws 绝对路径、`..` 越界或空段。
 */
export function prototypePath(specRoot: string, scopeDir: string, ...segments: readonly string[]): string {
  const base = resolve(specRoot, PROTOTYPES_DIR, scopeDir)
  const target = resolve(base, ...segments)
  const inside = relative(base, target)
  const escaped = inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside) || (segments.length > 0 && inside === '')
  if (escaped) {
    throw new Error(`prototype: 路径越界，目标必须位于 ${PROTOTYPES_DIR}/${scopeDir}/ 内`)
  }
  return target
}

/**
 * 校验一个「规格根相对路径」是否位于指定作用域的原型目录内。
 * @param specRoot - 规格根。
 * @param scopeDir - 作用域目录名；需求编号或 `__project__`。
 * @param value - 待校验的相对路径，如 `prototypes/REQ-01/refs/a.png`。
 * @returns 规格根相对路径（统一 `/` 分隔）。
 * @throws 绝对路径、`..` 越界或不在该作用域的原型目录内。
 */
export function assertPrototypeRelativePath(specRoot: string, scopeDir: string, value: string): string {
  const normalized = value.trim()
  if (normalized === '' || isAbsolute(normalized)) {
    throw new Error(`prototype: 引用路径必须是 ${PROTOTYPES_DIR}/${scopeDir}/ 下的相对路径`)
  }
  const base = resolve(specRoot, PROTOTYPES_DIR, scopeDir)
  const target = resolve(specRoot, normalized)
  const inside = relative(base, target)
  if (inside === '' || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
    throw new Error(`prototype: 引用路径越界，必须位于 ${PROTOTYPES_DIR}/${scopeDir}/ 内`)
  }
  return normalized.replaceAll('\\', '/')
}

/**
 * 暂存原型的落点：`.spec/prototypes/<作用域目录>/staged.json`。
 * @param specRoot - 规格根。
 * @param scopeDir - 作用域目录名；需求编号或 `__project__`。
 * @returns 暂存文件的绝对路径。
 */
export function prototypeStagedPath(specRoot: string, scopeDir: string): string {
  return prototypePath(specRoot, scopeDir, STAGED_FILE)
}

/**
 * 历史快照目录：`.spec/prototypes/<作用域目录>/history/`。
 * @param specRoot - 规格根。
 * @param scopeDir - 作用域目录名；需求编号或 `__project__`。
 * @returns 快照目录的绝对路径。
 */
export function prototypeHistoryDir(specRoot: string, scopeDir: string): string {
  return prototypePath(specRoot, scopeDir, HISTORY_DIR)
}

/**
 * 校验一个端名；调用方给的值先过这里，再进路径。
 * @param value - 待校验的端名。
 * @returns 原样返回校验过的端名。
 * @throws 不是 `user` 或 `admin`。
 */
export function assertPortalSlot(value: string): PrototypePortalSlot {
  if (!PORTAL_SLOTS.some(candidate => candidate === value)) {
    throw new Error('prototype: 分端原型只接受 user 与 admin 两个端')
  }
  return value as PrototypePortalSlot
}

/**
 * 分端原型的落点：`.spec/prototypes/__project__/portals/<user|admin>.html`。
 *
 * 分端产物只服务项目级统一活原型：需求级原型仍是一份完整单文件。
 * @param specRoot - 规格根。
 * @param portal - 端；只接受 `user` 或 `admin`。
 * @returns 该端 HTML 的绝对路径。
 * @throws portal 不在允许集合内。
 */
export function prototypePortalPath(specRoot: string, portal: PrototypePortalSlot): string {
  assertPortalSlot(portal)
  return prototypePath(specRoot, PROJECT_SCOPE_DIR, PORTALS_DIR, `${portal}.html`)
}

/**
 * 分端外壳的落点：`.spec/prototypes/__project__/portals/<portal>/shell.html`。
 * @param specRoot - 规格根。
 * @param portal - 端；只接受 `user` 或 `admin`。
 * @returns 该端外壳的绝对路径。
 * @throws portal 不在允许集合内。
 */
export function prototypePortalShellPath(specRoot: string, portal: PrototypePortalSlot): string {
  return prototypePath(specRoot, PROJECT_SCOPE_DIR, PORTALS_DIR, assertPortalSlot(portal), PORTAL_SHELL_FILE)
}

/**
 * 分片目录：`.spec/prototypes/__project__/portals/<portal>/chunks/`。
 * @param specRoot - 规格根。
 * @param portal - 端；只接受 `user` 或 `admin`。
 * @returns 该端分片目录的绝对路径。
 * @throws portal 不在允许集合内。
 */
export function prototypePortalChunksDir(specRoot: string, portal: PrototypePortalSlot): string {
  return prototypePath(specRoot, PROJECT_SCOPE_DIR, PORTALS_DIR, assertPortalSlot(portal), PORTAL_CHUNKS_DIR)
}

/**
 * 校验分片编号：只允许字母、数字、下划线与短横，拒绝分隔符与点号。
 * @param value - 模型给出的分片编号。
 * @returns 原样返回校验过的编号。
 * @throws 编号为空或含路径字符。
 */
export function assertChunkId(value: string): string {
  const id = value.trim()
  if (!CHUNK_ID.test(id)) {
    throw new Error('prototype: 分片编号只能由字母、数字、下划线与短横组成（1 到 40 位）')
  }
  return id
}

/**
 * 分片的落点：`.spec/prototypes/__project__/portals/<portal>/chunks/<chunkId>.js`。
 * @param specRoot - 规格根。
 * @param portal - 端；只接受 `user` 或 `admin`。
 * @param chunkId - 已通过 {@link assertChunkId} 的编号。
 * @returns 分片脚本的绝对路径。
 * @throws portal 或分片编号不合法。
 */
export function prototypePortalChunkPath(
  specRoot: string,
  portal: PrototypePortalSlot,
  chunkId: string,
): string {
  return prototypePath(
    specRoot,
    PROJECT_SCOPE_DIR,
    PORTALS_DIR,
    assertPortalSlot(portal),
    PORTAL_CHUNKS_DIR,
    `${assertChunkId(chunkId)}.js`,
  )
}

/**
 * 校验快照编号：只允许固定的「毫秒-序号」形态，拒绝 `..` 与任何路径分隔符。
 * @param value - 来自界面或历史列表的编号。
 * @returns 原样返回校验过的编号。
 * @throws 编号不是安全形态。
 */
export function assertSnapshotId(value: string): string {
  const id = value.trim()
  if (id === '' || id === '.' || id === '..' || !SNAPSHOT_ID.test(id)) {
    throw new Error('prototype: 快照编号不合法')
  }
  return id
}

/**
 * 快照的落点：`.spec/prototypes/<作用域目录>/history/<编号>.html`。
 * @param specRoot - 规格根。
 * @param scopeDir - 作用域目录名；需求编号或 `__project__`。
 * @param snapshotId - 已通过 `assertSnapshotId` 的编号。
 * @returns 快照文件的绝对路径。
 */
export function prototypeSnapshotPath(specRoot: string, scopeDir: string, snapshotId: string): string {
  return prototypePath(specRoot, scopeDir, HISTORY_DIR, `${assertSnapshotId(snapshotId)}.html`)
}

/**
 * 校验一个模板页 id：只允许字母、数字、下划线与短横，拒绝分隔符与点号。
 * @param value - 来自界面、模型或磁盘文件名的页面 id。
 * @returns 原样返回校验过的页面 id。
 * @throws 页面 id 为空或含路径字符。
 */
export function assertTemplatePageId(value: string): string {
  const id = value.trim()
  if (!TEMPLATE_PAGE_ID.test(id)) {
    throw new Error('prototype: 模板页 id 只能由字母、数字、下划线与短横组成（1 到 64 位）')
  }
  return id
}

/**
 * 解析模板工作区内的一条路径，并确认它没有跳出 `__template__` 目录。
 * @param specRoot - 规格根。
 * @param segments - 模板作用域内的相对段，如 `manifest.json`、`pages/tpl-page-1.html`。
 * @returns 目标绝对路径。
 * @throws 绝对路径、`..` 越界或空段。
 */
export function templateWorkspacePath(specRoot: string, ...segments: readonly string[]): string {
  return prototypePath(specRoot, TEMPLATE_SCOPE_DIR, ...segments)
}

/**
 * 模板工作区清单的落点：`.spec/prototypes/__template__/manifest.json`。
 * @param specRoot - 规格根。
 * @returns 清单文件的绝对路径。
 */
export function templateManifestPath(specRoot: string): string {
  return templateWorkspacePath(specRoot, TEMPLATE_MANIFEST_FILE)
}

/**
 * 模板基础样式的落点：`.spec/prototypes/__template__/tokens.css`。
 * @param specRoot - 规格根。
 * @returns 基础样式文件的绝对路径。
 */
export function templateTokensPath(specRoot: string): string {
  return templateWorkspacePath(specRoot, TEMPLATE_TOKENS_FILE)
}

/**
 * 模板逐页正文目录：`.spec/prototypes/__template__/pages/`。
 * @param specRoot - 规格根。
 * @returns 逐页正文目录的绝对路径。
 */
export function templatePagesDir(specRoot: string): string {
  return templateWorkspacePath(specRoot, TEMPLATE_PAGES_DIR)
}

/**
 * 单页正文的落点：`.spec/prototypes/__template__/pages/<pageId>.html`。
 * @param specRoot - 规格根。
 * @param pageId - 待校验的模板页 id。
 * @returns 该页正文文件的绝对路径。
 * @throws 页面 id 不合法。
 */
export function templatePagePath(specRoot: string, pageId: string): string {
  return templateWorkspacePath(specRoot, TEMPLATE_PAGES_DIR, `${assertTemplatePageId(pageId)}.html`)
}

/**
 * 模板页级暂存目录：`.spec/prototypes/__template__/staged/`。
 * @param specRoot - 规格根。
 * @returns 暂存目录的绝对路径。
 */
export function templateStagedDir(specRoot: string): string {
  return templateWorkspacePath(specRoot, TEMPLATE_STAGED_DIR)
}

/**
 * 单页暂存的落点：`.spec/prototypes/__template__/staged/<pageId>.html`。
 * @param specRoot - 规格根。
 * @param pageId - 待校验的模板页 id。
 * @returns 该页暂存文件的绝对路径。
 * @throws 页面 id 不合法。
 */
export function templateStagedPagePath(specRoot: string, pageId: string): string {
  return templateWorkspacePath(specRoot, TEMPLATE_STAGED_DIR, `${assertTemplatePageId(pageId)}.html`)
}
