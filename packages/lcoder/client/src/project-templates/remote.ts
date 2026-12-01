/**
 * 项目模板 Remote 的浏览器侧面：封装 `projectTemplates/*` 五个调用。
 *
 * 宿主返回 `{ ok, value }` / `{ ok, error }`；这里保留结构化失败，不把错误折成
 * 字符串异常，页面可以按 code 分支并用 `t()` 包装展示。所有对象回执都在客户端
 * 再做一次字段守卫，避免半份模板或坏状态直接进界面。
 */

import type { RemoteResult } from '../contract.ts'

/** 一元调用；测试可注入假传输。 */
export type ProjectTemplatesCall = (
  namespace: string,
  method: string,
  args: object,
) => Promise<RemoteResult>

/** 模板行业分类。 */
export type ProjectTemplateCategory =
  | 'retail'
  | 'booking'
  | 'crm'
  | 'community'
  | 'kanban'
  | 'custom'

/** 模板端形态。 */
export type ProjectTemplatePortal = 'dual' | 'mobile' | 'desktop'

/** 一套项目模板的元数据。 */
export interface ProjectTemplateMeta {
  readonly id: string
  readonly name: string
  readonly category: ProjectTemplateCategory
  readonly portal: ProjectTemplatePortal
  readonly libraryId: string
  readonly prototypeTemplateId?: string
  readonly summary: string
  readonly modules: readonly string[]
  readonly builtin: boolean
  readonly updatedAt?: string
  /** 来自云端时保留维护字段；本机项目模板为 undefined。 */
  readonly cloudId?: string
  readonly cloudStatus?: 'draft' | 'published' | 'archived'
  readonly cloudRevision?: number
  /** 本机已安装的云端版本；`null` 表示尚未获取。本机项目模板为 undefined。 */
  readonly cloudInstalledRevision?: number | null
}

/** 列表结果：按来源拆成内置与自建。 */
export interface ProjectTemplateList {
  readonly builtin: readonly ProjectTemplateMeta[]
  readonly user: readonly ProjectTemplateMeta[]
}

/** 从模板创建项目的输入。 */
export interface CreateProjectFromTemplateInput {
  readonly templateId: string
  readonly projectName: string
  readonly targetDir: string
  readonly customNote?: string
}

/** 创建项目回执。 */
export interface CreateProjectFromTemplateValue {
  readonly templateId: string
  readonly targetDir: string
  readonly requirementPath: string
  readonly designSystemDir: string
  readonly files: readonly string[]
}

/** 从工作区保存模板的输入；字段以 Kernel `types.ts` 为准。 */
export interface SaveProjectTemplateInput {
  readonly workspacePath: string
  readonly name: string
  readonly category: ProjectTemplateCategory
  readonly summary?: string
  readonly libraryId?: string
  readonly prototypeTemplateId?: string
  readonly modules?: readonly string[]
  readonly portal?: ProjectTemplatePortal
  readonly id?: string
  readonly includeRequirements?: boolean
  readonly includeDesignSystem?: boolean
  readonly includeSeedData?: boolean
}

/** 保存模板回执。 */
export interface SaveProjectTemplateValue {
  readonly template: ProjectTemplateMeta
  readonly fileCount: number
  readonly skipped: readonly string[]
}

/** 删除自建模板回执。 */
export interface DeleteUserProjectTemplateValue {
  readonly id: string
  readonly deleted: boolean
}

/** 预览服务状态。 */
export interface DevServerStatus {
  readonly running: boolean
  readonly workspacePath: string
  readonly url?: string
  readonly port?: number
  readonly pid?: number
  readonly startedAt?: string
  readonly error?: string
}

/** 预览服务动作。 */
export type DevServerAction = 'start' | 'stop' | 'status'

/** 结构化失败；`code` 来自宿主或客户端传输层。 */
export interface ProjectTemplatesFailure {
  readonly code: string
  readonly message: string
}

/** 客户端可分支的结果。 */
export type ProjectTemplatesResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: ProjectTemplatesFailure }

const CATEGORIES: readonly ProjectTemplateCategory[] = [
  'retail', 'booking', 'crm', 'community', 'kanban', 'custom',
]
const PORTALS: readonly ProjectTemplatePortal[] = ['dual', 'mobile', 'desktop']

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
      .map(item => item.trim())
    : []
}

function metaOf(value: unknown): ProjectTemplateMeta | undefined {
  if (!isRecord(value)) return undefined
  const id = textOf(value.id)
  const name = textOf(value.name)
  const summary = textOf(value.summary) ?? ''
  const category = CATEGORIES.find(item => item === value.category)
  const portal = PORTALS.find(item => item === value.portal)
  const libraryId = textOf(value.libraryId)
  if (id === undefined || name === undefined || category === undefined || portal === undefined || libraryId === undefined) {
    return undefined
  }
  const prototypeTemplateId = textOf(value.prototypeTemplateId)
  const updatedAt = textOf(value.updatedAt)
  return {
    id,
    name,
    category,
    portal,
    libraryId,
    ...(prototypeTemplateId === undefined ? {} : { prototypeTemplateId }),
    summary,
    modules: stringList(value.modules),
    builtin: value.builtin === true,
    ...(updatedAt === undefined ? {} : { updatedAt }),
  }
}

function failureOf(error: { readonly code?: unknown; readonly message?: unknown }): ProjectTemplatesFailure {
  return {
    code: typeof error.code === 'string' ? error.code : 'PROJECT_TEMPLATES/FAILED',
    message: typeof error.message === 'string' ? error.message : '项目模板调用失败',
  }
}

function transportFailure(cause: unknown): ProjectTemplatesResult<never> {
  return {
    ok: false,
    error: {
      code: 'PROJECT_TEMPLATES/TRANSPORT',
      message: cause instanceof Error ? cause.message : String(cause),
    },
  }
}

/**
 * 调用一个 projectTemplates 方法并把结果折成结构化成功/失败。
 * @param call - 一元调用。
 * @param method - 方法名。
 * @param args - 参数体；无参数时传空对象。
 * @returns 成功值或结构化失败。
 */
async function invoke(call: ProjectTemplatesCall, method: string, args: object): Promise<ProjectTemplatesResult<unknown>> {
  try {
    const answer = await call('projectTemplates', method, args)
    if (!answer.ok) return { ok: false, error: failureOf(answer.error) }
    return { ok: true, value: answer.value }
  } catch (cause: unknown) {
    return transportFailure(cause)
  }
}

/**
 * 列出项目模板，并按内置/自建拆分；坏条目跳过。
 * @param call - 一元调用；缺省走 preload。
 * @returns 模板列表或结构化失败。
 */
export async function listProjectTemplates(
  call: ProjectTemplatesCall = (namespace, method, args) => window.lcoder.call(namespace, method, args),
): Promise<ProjectTemplatesResult<ProjectTemplateList>> {
  const result = await invoke(call, 'list', {})
  if (!result.ok) return result
  if (!isRecord(result.value) || !Array.isArray(result.value.templates)) {
    return { ok: false, error: { code: 'PROJECT_TEMPLATES/FAILED', message: '模板列表回执缺少 templates' } }
  }
  const metas = result.value.templates.flatMap(item => metaOf(item) ?? [])
  return {
    ok: true,
    value: {
      builtin: metas.filter(meta => meta.builtin),
      user: metas.filter(meta => !meta.builtin),
    },
  }
}

/**
 * 从模板释放一套项目。
 * @param input - 模板 id、项目名、目标目录与可选定制说明。
 * @param call - 一元调用。
 * @returns 创建回执或结构化失败。
 */
export async function createProjectFromTemplate(
  input: CreateProjectFromTemplateInput,
  call: ProjectTemplatesCall = (namespace, method, args) => window.lcoder.call(namespace, method, args),
): Promise<ProjectTemplatesResult<CreateProjectFromTemplateValue>> {
  const result = await invoke(call, 'createProject', { input })
  if (!result.ok) return result
  if (!isRecord(result.value)) {
    return { ok: false, error: { code: 'PROJECT_TEMPLATES/FAILED', message: '创建回执缺少字段' } }
  }
  const targetDir = textOf(result.value.targetDir)
  const templateId = textOf(result.value.templateId)
  const requirementPath = textOf(result.value.requirementPath)
  const designSystemDir = textOf(result.value.designSystemDir)
  if (targetDir === undefined || templateId === undefined || requirementPath === undefined || designSystemDir === undefined) {
    return { ok: false, error: { code: 'PROJECT_TEMPLATES/FAILED', message: '创建回执缺少路径' } }
  }
  return {
    ok: true,
    value: {
      templateId,
      targetDir,
      requirementPath,
      designSystemDir,
      files: stringList(result.value.files),
    },
  }
}

/**
 * 把现有工作区保存为自建模板。
 * @param input - 工作区与模板元数据。
 * @param call - 一元调用。
 * @returns 保存回执或结构化失败。
 */
export async function saveProjectTemplateFromWorkspace(
  input: SaveProjectTemplateInput,
  call: ProjectTemplatesCall = (namespace, method, args) => window.lcoder.call(namespace, method, args),
): Promise<ProjectTemplatesResult<SaveProjectTemplateValue>> {
  const result = await invoke(call, 'saveFromWorkspace', { input })
  if (!result.ok) return result
  if (!isRecord(result.value)) {
    return { ok: false, error: { code: 'PROJECT_TEMPLATES/FAILED', message: '保存回执缺少字段' } }
  }
  const template = metaOf(result.value.template)
  if (template === undefined) {
    return { ok: false, error: { code: 'PROJECT_TEMPLATES/FAILED', message: '保存回执缺少模板元数据' } }
  }
  return {
    ok: true,
    value: {
      template,
      fileCount: typeof result.value.fileCount === 'number' ? result.value.fileCount : 0,
      skipped: stringList(result.value.skipped),
    },
  }
}

/**
 * 删除一套自建模板。
 * @param id - 模板 id。
 * @param call - 一元调用。
 * @returns 删除回执或结构化失败。
 */
export async function deleteUserProjectTemplate(
  id: string,
  call: ProjectTemplatesCall = (namespace, method, args) => window.lcoder.call(namespace, method, args),
): Promise<ProjectTemplatesResult<DeleteUserProjectTemplateValue>> {
  const result = await invoke(call, 'deleteUserTemplate', { input: { id } })
  if (!result.ok) return result
  if (!isRecord(result.value) || typeof result.value.deleted !== 'boolean') {
    return { ok: false, error: { code: 'PROJECT_TEMPLATES/FAILED', message: '删除回执缺少字段' } }
  }
  return {
    ok: true,
    value: {
      id: textOf(result.value.id) ?? id,
      deleted: result.value.deleted,
    },
  }
}

function statusOf(value: unknown): DevServerStatus | undefined {
  if (!isRecord(value) || typeof value.running !== 'boolean') return undefined
  const workspacePath = textOf(value.workspacePath)
  if (workspacePath === undefined) return undefined
  const url = textOf(value.url)
  const startedAt = textOf(value.startedAt)
  const error = textOf(value.error)
  return {
    running: value.running,
    workspacePath,
    ...(url === undefined ? {} : { url }),
    ...(typeof value.port === 'number' ? { port: value.port } : {}),
    ...(typeof value.pid === 'number' ? { pid: value.pid } : {}),
    ...(startedAt === undefined ? {} : { startedAt }),
    ...(error === undefined ? {} : { error }),
  }
}

/**
 * 启动、停止或查询工作区预览服务。
 * @param workspacePath - 工作区路径。
 * @param action - 动作。
 * @param call - 一元调用。
 * @returns 服务状态或结构化失败。
 */
export async function projectDevServer(
  workspacePath: string,
  action: DevServerAction,
  call: ProjectTemplatesCall = (namespace, method, args) => window.lcoder.call(namespace, method, args),
): Promise<ProjectTemplatesResult<DevServerStatus>> {
  const result = await invoke(call, 'devServer', { input: { workspacePath, action } })
  if (!result.ok) return result
  const status = statusOf(result.value)
  return status === undefined
    ? { ok: false, error: { code: 'PROJECT_TEMPLATES/FAILED', message: '预览服务回执缺少状态' } }
    : { ok: true, value: status }
}
