/**
 * 云端官方资源：客户端调用、合并规则与维护动作。
 *
 * 资源库只消费这里的结果：云端同 slug 覆盖内置保底；接口未实现、断网或未登录时
 * 静默回退本地与内置，不把技术错误推到界面。管理员才拿到草稿与维护动作。
 */

import { useCallback, useEffect, useMemo, useState } from 'react'

import { ZH } from '../locale-zh.ts'
import type { MessageKey } from '../locale.ts'
import { translate, type Translate } from '../locale.ts'
import { cloudFace, type CloudResult } from '../account/cloud.ts'
import { DEFAULT_PROTOTYPE_LIBRARY_ID, BUILTIN_PROTOTYPE_LIBRARIES, type PrototypeLibrary } from '../prototype/libraries.ts'
import {
  mergePagePatterns,
  PATTERN_GROUP_IDS,
  PROTOTYPE_PAGE_PATTERNS,
  type PatternDevice,
  type PatternGroupId,
  type PrototypePagePattern,
} from '../prototype/patterns.ts'
import {
  ALLOWED_TEMPLATE_PATTERNS,
  BUILTIN_PROTOTYPE_TEMPLATES,
  TEMPLATE_INDUSTRY_CATEGORIES,
  type PrototypeTemplate,
  type TemplateIndustryCategory,
  type TemplatePageMapping,
  type TemplatePortalKind,
} from '../prototype/templates.ts'
import type { ProjectTemplateCategory, ProjectTemplateMeta, ProjectTemplatePortal } from '../project-templates/remote.ts'
import type { UnaryCall } from '../prototype/remote.ts'

/** 云端资源的四种类型。 */
export type CloudResourceKind =
  | 'design-system'
  | 'page-pattern'
  | 'prototype-template'
  | 'project-starter'

/** 资源生命周期。 */
export type CloudResourceStatus = 'draft' | 'published' | 'archived'

/** 可 JSON round trip 的资源元数据。 */
export type CloudJson =
  | string
  | number
  | boolean
  | null
  | readonly CloudJson[]
  | { readonly [key: string]: CloudJson }

/** 云端资源摘要。 */
export interface CloudResourceSummary {
  readonly id: string
  readonly slug: string
  readonly kind: CloudResourceKind
  readonly scope: 'official' | 'user'
  readonly status: CloudResourceStatus
  readonly name: string
  readonly category: string
  readonly summary: string
  readonly portal?: 'dual' | 'mobile' | 'desktop'
  readonly manifest: Readonly<Record<string, CloudJson>>
  readonly revision: number
  readonly minClientVersion?: string
  readonly updatedAt: string
}

/** 云端资源详情。 */
export interface CloudResourceDetail extends CloudResourceSummary {
  readonly payload?: Readonly<Record<string, CloudJson>>
  readonly payloadUrl?: string
  readonly payloadSha256?: string
  readonly payloadBytes?: number
}

/** 资源列表结果。 */
export interface CloudResourceListValue {
  readonly items: readonly CloudResourceSummary[]
  readonly fromCache: boolean
  readonly etag: string | null
  readonly updatedAt?: string
}

/** 新建资源入参。 */
export interface CloudResourceCreateInput {
  readonly slug: string
  readonly kind: CloudResourceKind
  readonly status?: CloudResourceStatus
  readonly name: string
  readonly category: string
  readonly summary: string
  readonly portal?: 'dual' | 'mobile' | 'desktop'
  readonly manifest: Readonly<Record<string, CloudJson>>
  readonly payload?: Readonly<Record<string, CloudJson>>
}

/** 更新资源入参。 */
export interface CloudResourceUpdateInput {
  readonly id: string
  readonly expectedRevision: number
  readonly name?: string
  readonly category?: string
  readonly summary?: string
  readonly portal?: 'dual' | 'mobile' | 'desktop'
  readonly manifest?: Readonly<Record<string, CloudJson>>
  readonly payload?: Readonly<Record<string, CloudJson>>
  readonly status?: CloudResourceStatus
}

/** 发布全栈项目的入参。 */
export interface PublishProjectStarterInput {
  readonly workspacePath: string
  readonly name: string
  readonly category: ProjectTemplateCategory
  readonly summary: string
  readonly portal: ProjectTemplatePortal
  readonly libraryId?: string
  readonly modules?: readonly string[]
  readonly designGuide?: string
  readonly slug?: string
  readonly id?: string
  readonly expectedRevision?: number
  readonly status?: CloudResourceStatus
}

/** 发布结果。 */
export interface PublishProjectStarterValue {
  readonly resource: CloudResourceSummary
  readonly status: CloudResourceStatus
}

/** 释放全栈项目结果。 */
export interface ReleaseProjectStarterValue {
  readonly templateId: string
  readonly targetDir: string
  readonly requirementPath: string
  readonly designSystemDir: string
  readonly files: readonly string[]
}

/** 资源库维护动作后通知所有已挂载的云端资源 hook 重拉。 */
export const CLOUD_RESOURCES_CHANGED_EVENT = 'lcoder:cloud-resources-changed'

/** 客户端可注入的一元调用。 */
export type CloudResourcesCall = UnaryCall

/** 维护动作。 */
export type CloudMaintenanceAction = 'publish' | 'archive' | 'delete' | 'update'

const zhText: Translate = (key, params) => translate('zh', key, params)

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isMessageKey(value: string): value is MessageKey {
  return Object.hasOwn(ZH, value)
}

async function call<T>(
  method: string,
  args: object,
  callImpl: CloudResourcesCall = (namespace, name, payload) => window.lcoder.call(namespace, name, payload),
): Promise<CloudResult<T>> {
  let answer
  try {
    answer = await callImpl('lcoderCloud', method, args)
  } catch (error: unknown) {
    return {
      ok: false,
      error: { code: 'cloud_unavailable', message: error instanceof Error ? error.message : String(error) },
    }
  }
  if (!answer.ok) {
    const failure = answer.error
    return {
      ok: false,
      error: {
        code: typeof failure.code === 'string' ? failure.code : 'cloud_unavailable',
        message: typeof failure.message === 'string' ? failure.message : '云端调用失败',
      },
    }
  }
  const value = answer.value
  if (!isRecord(value)) {
    return { ok: false, error: { code: 'cloud_invalid_response', message: '云端返回了无法识别的结果' } }
  }
  if (value.ok === false) {
    const failure = isRecord(value.error) ? value.error : {}
    return {
      ok: false,
      error: {
        code: typeof failure.code === 'string' ? failure.code : 'cloud_unavailable',
        message: typeof failure.message === 'string' ? failure.message : '云端调用失败',
      },
    }
  }
  return { ok: true, value: value.value as T }
}

/** 拉取官方资源目录。 */
export function listCloudResources(
  input: { readonly kind?: CloudResourceKind; readonly includeDrafts?: boolean; readonly forceRefresh?: boolean },
  callImpl?: CloudResourcesCall,
): Promise<CloudResult<CloudResourceListValue>> {
  return call<CloudResourceListValue>('resources', { input }, callImpl)
}

/** 读单条资源详情。 */
export function getCloudResource(id: string, callImpl?: CloudResourcesCall): Promise<CloudResult<CloudResourceDetail>> {
  return call<{ readonly detail: CloudResourceDetail; readonly fromCache: boolean }>(
    'resourceDetail',
    { input: { id } },
    callImpl,
  ).then(result => result.ok ? { ok: true, value: result.value.detail } : result)
}

/** 新建官方资源。 */
export function createCloudResource(
  input: CloudResourceCreateInput,
  callImpl?: CloudResourcesCall,
): Promise<CloudResult<CloudResourceDetail>> {
  return call<CloudResourceDetail>('createResource', { input }, callImpl)
}

/** 更新官方资源。 */
export function updateCloudResource(
  input: CloudResourceUpdateInput,
  callImpl?: CloudResourcesCall,
): Promise<CloudResult<CloudResourceDetail>> {
  return call<CloudResourceDetail>('updateResource', { input }, callImpl)
}

/** 删除草稿资源。 */
export function deleteCloudResource(
  id: string,
  callImpl?: CloudResourcesCall,
): Promise<CloudResult<{ readonly id: string; readonly deleted: boolean }>> {
  return call('deleteResource', { input: { id } }, callImpl)
}

/** 发布全栈项目模板。 */
export function publishCloudProjectStarter(
  input: PublishProjectStarterInput,
  callImpl?: CloudResourcesCall,
): Promise<CloudResult<PublishProjectStarterValue>> {
  return call<PublishProjectStarterValue>('publishProjectStarter', { input }, callImpl)
}

/** 从缓存释放全栈项目模板。 */
export function releaseCloudProjectStarter(
  input: { readonly id: string; readonly projectName: string; readonly targetDir: string; readonly customNote?: string },
  callImpl?: CloudResourcesCall,
): Promise<CloudResult<ReleaseProjectStarterValue>> {
  return call<ReleaseProjectStarterValue>('releaseProjectStarter', { input }, callImpl)
}

/**
 * 校验素材令牌同时包含亮色与暗色主题的主色。
 * @param tokensCss - 设计系统令牌。
 * @returns `:root` 与 `[data-theme="dark"]` 都含 `--accent` 时为 true。
 */
export function tokensHaveDualTheme(tokensCss: string): boolean {
  const root = /:root\s*\{([\s\S]*?)\}/u.exec(tokensCss)?.[1] ?? ''
  const dark = /\[data-theme=["']dark["']\]\s*\{([\s\S]*?)\}/u.exec(tokensCss)?.[1] ?? ''
  return /--accent\s*:/u.test(root) && /--accent\s*:/u.test(dark)
}

/** 发布前校验失败。 */
export interface CloudValidationIssue {
  readonly key: MessageKey
  readonly params?: Readonly<Record<string, string | number>>
}

/**
 * 校验行业原型模板能否发布到云端。
 * @param template - 待发布模板。
 * @returns 拦截原因；通过时为 undefined。
 */
export function validatePrototypeTemplateForCloud(template: PrototypeTemplate): CloudValidationIssue | undefined {
  if (template.pages.length === 0) return { key: 'cloudResources.qualityPages' }
  if (template.designGuide.trim() === '') return { key: 'cloudResources.qualityGuide' }
  for (const page of template.pages) {
    if (!ALLOWED_TEMPLATE_PATTERNS.includes(page.pattern)) {
      return { key: 'cloudResources.qualityPattern', params: { page: page.name } }
    }
    if (template.portal === 'desktop' && page.pattern.startsWith('mobile.')) {
      return { key: 'cloudResources.qualityPortal', params: { portal: 'desktop', pattern: page.pattern } }
    }
    if (template.portal === 'mobile' && page.pattern.startsWith('desktop.')) {
      return { key: 'cloudResources.qualityPortal', params: { portal: 'mobile', pattern: page.pattern } }
    }
  }
  return undefined
}

/**
 * 校验设计风格能否发布到云端。
 * @param library - 待发布风格。
 * @returns 拦截原因；通过时为 undefined。
 */
export function validateDesignLibraryForCloud(library: PrototypeLibrary): CloudValidationIssue | undefined {
  if (library.name.trim() === '') return { key: 'cloudResources.qualityName' }
  if (!tokensHaveDualTheme(library.tokensCss)) return { key: 'cloudResources.qualityTokens' }
  return undefined
}

function stringArrayOf(value: CloudJson | undefined): readonly string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
    : []
}

function paletteOf(summary: CloudResourceSummary, fallback: readonly string[]): readonly string[] {
  const palette = stringArrayOf(summary.manifest['palette'])
  return palette.length === 0 ? fallback : palette
}

function densityOf(summary: CloudResourceSummary, fallback: MessageKey): MessageKey {
  const raw = summary.manifest['densityLabel']
  return typeof raw === 'string' && isMessageKey(raw) ? raw : fallback
}

function baseLibraryOf(id: string): PrototypeLibrary {
  return BUILTIN_PROTOTYPE_LIBRARIES.find(library => library.id === id)
    ?? BUILTIN_PROTOTYPE_LIBRARIES.find(library => library.id === DEFAULT_PROTOTYPE_LIBRARY_ID)
    ?? BUILTIN_PROTOTYPE_LIBRARIES[0]
    ?? (() => { throw new Error('缺少内置设计系统') })()
}

function payloadText(detail: CloudResourceDetail | undefined, key: string): string | undefined {
  const raw = detail?.payload?.[key]
  return typeof raw === 'string' && raw.trim() !== '' ? raw : undefined
}

/**
 * 把云端设计系统转成资源库模型；详情缺失时沿用同 slug 的内置令牌。
 * @param summary - 云端资源摘要。
 * @param detail - 已拉取的详情。
 * @returns 可直接渲染与选择的设计风格。
 */
export function libraryOfCloudResource(
  summary: CloudResourceSummary,
  detail?: CloudResourceDetail,
): PrototypeLibrary {
  const id = summary.slug === '' ? summary.id : summary.slug
  const base = baseLibraryOf(id)
  const tokensCss = payloadText(detail, 'tokensCss') ?? base.tokensCss
  const baseCss = payloadText(detail, 'baseCss') ?? base.baseCss
  const designSpec = payloadText(detail, 'designSpec') ?? base.designSpec
  return {
    id,
    name: summary.name,
    summary: summary.summary,
    tags: stringArrayOf(summary.manifest['tags']),
    builtin: true,
    palette: paletteOf(summary, base.palette),
    tokensCss,
    baseCss,
    designSpec,
    densityLabel: densityOf(summary, base.densityLabel),
    suitability: base.suitability,
    designTokens: tokensCss,
    componentGuidelines: designSpec,
    previewHtml: base.previewHtml,
    updatedAt: summary.updatedAt,
    cloudId: summary.id,
    cloudStatus: summary.status,
    cloudRevision: summary.revision,
  }
}

function categoryOfProject(value: string): ProjectTemplateCategory {
  if (value === 'retail' || value === 'booking' || value === 'crm'
    || value === 'community' || value === 'kanban' || value === 'custom') return value
  return 'custom'
}

function categoryOfTemplate(value: string): TemplateIndustryCategory {
  const found = TEMPLATE_INDUSTRY_CATEGORIES.find(category => category.id === value)
  return found === undefined ? 'custom' : found.id
}

function portalOfTemplate(value: CloudJson | undefined): TemplatePortalKind {
  return value === 'mobile' || value === 'desktop' || value === 'dual' ? value : 'dual'
}

function pagesOf(summary: CloudResourceSummary): readonly TemplatePageMapping[] {
  const raw = summary.manifest['pages']
  if (!Array.isArray(raw)) return []
  const pages: TemplatePageMapping[] = []
  for (const item of raw) {
    if (!isRecord(item)) continue
    const name = typeof item['name'] === 'string' ? item['name'] : ''
    const pattern = typeof item['pattern'] === 'string' ? item['pattern'] : ''
    const portal = item['portal'] === 'user' || item['portal'] === 'admin' || item['portal'] === 'single'
      ? item['portal']
      : 'single'
    if (name === '' || pattern === '') continue
    const layoutNote = typeof item['layoutNote'] === 'string' ? item['layoutNote'].trim() : ''
    pages.push({
      name,
      pattern,
      portal,
      ...(layoutNote === '' ? {} : { layoutNote }),
    })
  }
  return pages
}

/**
 * 把云端单页模板转成母版元数据。
 * @param summary - 云端资源摘要。
 * @param detail - 已拉取的详情；缺省时骨架为空，按占位卡渲染。
 * @returns 可直接并入母版清单的条目。
 */
export function pagePatternOfCloudResource(
  summary: CloudResourceSummary,
  detail?: CloudResourceDetail,
): PrototypePagePattern {
  const rawGroup = summary.manifest['group']
  const group: PatternGroupId = PATTERN_GROUP_IDS.find(item => item === rawGroup && item !== 'free') ?? 'browse'
  const rawDevice = summary.manifest['device']
  const device: PatternDevice = rawDevice === 'desktop' || summary.portal === 'desktop' ? 'desktop' : 'mobile'
  const html = payloadText(detail, 'html')
  return {
    id: summary.slug === '' ? summary.id : summary.slug,
    device,
    name: summary.name,
    description: summary.summary,
    group,
    keywords: stringArrayOf(summary.manifest['keywords']),
    ...(html === undefined ? {} : { html }),
    cloudId: summary.id,
    cloudStatus: summary.status,
    cloudRevision: summary.revision,
  }
}

/**
 * 把云端原型模板转成资源库模板。
 * @param summary - 云端资源摘要。
 * @returns 模板模型；页面列表不合法时为空页面模板。
 */
export function templateOfCloudResource(summary: CloudResourceSummary): PrototypeTemplate {
  const libraryId = summary.manifest['libraryId']
  const designGuide = summary.manifest['designGuide']
  const requirementOutline = stringArrayOf(summary.manifest['requirementOutline'])
  return {
    id: summary.slug === '' ? summary.id : summary.slug,
    name: summary.name,
    category: categoryOfTemplate(summary.category),
    builtin: true,
    portal: portalOfTemplate(summary.portal),
    libraryId: typeof libraryId === 'string' && libraryId !== '' ? libraryId : DEFAULT_PROTOTYPE_LIBRARY_ID,
    summary: summary.summary,
    pages: pagesOf(summary),
    ...(requirementOutline.length === 0 ? {} : { requirementOutline }),
    designGuide: typeof designGuide === 'string' ? designGuide : '',
    ...(summary.category === 'custom' ? { customCategoryLabel: summary.category } : {}),
    updatedAt: summary.updatedAt,
    cloudId: summary.id,
    cloudStatus: summary.status,
    cloudRevision: summary.revision,
  }
}

/**
 * 把云端全栈项目转成项目模板卡片模型。
 * @param summary - 云端资源摘要。
 * @returns 项目模板元数据；使用时要走云端释放。
 */
export function projectOfCloudResource(summary: CloudResourceSummary): ProjectTemplateMeta {
  const libraryId = summary.manifest['libraryId']
  return {
    id: summary.slug === '' ? `cloud:${summary.id}` : summary.slug,
    name: summary.name,
    category: categoryOfProject(summary.category),
    portal: portalOfTemplate(summary.portal),
    libraryId: typeof libraryId === 'string' && libraryId !== '' ? libraryId : DEFAULT_PROTOTYPE_LIBRARY_ID,
    summary: summary.summary,
    modules: stringArrayOf(summary.manifest['modules']),
    builtin: true,
    updatedAt: summary.updatedAt,
    cloudId: summary.id,
    cloudStatus: summary.status,
    cloudRevision: summary.revision,
  }
}

/** 云端资源 hook 的返回。 */
export interface CloudResourcesView {
  /** 设计风格：内置保底 + 云端覆盖。 */
  readonly builtin: readonly PrototypeLibrary[]
  /** 行业原型模板：内置保底 + 云端覆盖。 */
  readonly templates: readonly PrototypeTemplate[]
  /** 全栈项目模板：只含云端。 */
  readonly projects: readonly ProjectTemplateMeta[]
  /** 原始云端列表，维护动作与草稿判断使用。 */
  readonly resources: readonly CloudResourceSummary[]
  readonly maintenance: boolean
  readonly draftsVisible: boolean
  readonly setDraftsVisible: (value: boolean) => void
  readonly refresh: (manual?: boolean) => Promise<void>
  readonly loading: boolean
  readonly error: string | null
}

/** hook 选项。 */
export interface UseCloudResourcesOptions {
  readonly t?: Translate
  readonly call?: CloudResourcesCall | undefined
  /** 显式注入管理员状态；缺省读 `cloudFace.state()`。 */
  readonly canManage?: boolean | undefined
  /** 初次是否自动加载；测试可关。 */
  readonly auto?: boolean | undefined
}

/**
 * 加载并合并云端官方资源。
 * @param options - 取词、传输注入与管理员状态。
 * @returns 资源库可直接消费的合并结果。
 */
export function useCloudResources(options: UseCloudResourcesOptions = {}): CloudResourcesView {
  const t = options.t ?? zhText
  const [items, setItems] = useState<readonly CloudResourceSummary[]>([])
  const [details, setDetails] = useState<Readonly<Record<string, CloudResourceDetail>>>({})
  const [maintenance, setMaintenance] = useState(options.canManage === true)
  const [draftsVisible, setDraftsVisibleState] = useState(false)
  const [loading, setLoading] = useState(options.auto !== false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (options.canManage !== undefined) {
      setMaintenance(options.canManage)
      return
    }
    let active = true
    void cloudFace.state().then((result) => {
      if (!active) return
      const value: unknown = result.ok ? result.value : undefined
      const user = isRecord(value) && isRecord(value.user) ? value.user : undefined
      setMaintenance(user?.canManageOfficialResources === true)
    }).catch(() => {
      if (active) setMaintenance(false)
    })
    return () => { active = false }
  }, [options.canManage])

  const refresh = useCallback(async (manual = false): Promise<void> => {
    if (manual) setLoading(true)
    setError(null)
    const listed = await listCloudResources(
      { includeDrafts: maintenance && draftsVisible },
      options.call,
    )
    if (!listed.ok || !isRecord(listed.value) || !Array.isArray(listed.value.items)) {
      if (manual) {
        setError(t('cloudResources.refreshFailed', {
          detail: listed.ok ? '云端资源列表不完整' : listed.error.message,
        }))
      }
      setLoading(false)
      return
    }
    const listedItems = listed.value.items.filter((item): item is CloudResourceSummary => (
      isRecord(item) && typeof item.id === 'string' && typeof item.kind === 'string'
    ))
    setItems(listedItems)
    const designSystems = listedItems.filter(item => item.kind === 'design-system')
    const fetched = await Promise.all(designSystems.map(async (item) => {
      const detail = await getCloudResource(item.id, options.call)
      return detail.ok && isRecord(detail.value) ? [item.id, detail.value] as const : null
    }))
    const nextDetails: Record<string, CloudResourceDetail> = {}
    for (const entry of fetched) {
      if (entry !== null) nextDetails[entry[0]] = entry[1]
    }
    setDetails(nextDetails)
    setLoading(false)
  }, [draftsVisible, maintenance, options.call, t])

  useEffect(() => {
    if (options.auto === false) return
    void refresh(false)
  }, [options.auto, refresh])

  useEffect(() => {
    const changed = (): void => { void refresh(false) }
    window.addEventListener(CLOUD_RESOURCES_CHANGED_EVENT, changed)
    return () => { window.removeEventListener(CLOUD_RESOURCES_CHANGED_EVENT, changed) }
  }, [refresh])

  const setDraftsVisible = useCallback((value: boolean): void => {
    if (!maintenance) return
    setDraftsVisibleState(value)
  }, [maintenance])

  const libraries = useMemo(() => {
    const merged = new Map(BUILTIN_PROTOTYPE_LIBRARIES.map(library => [library.id, library] as const))
    for (const item of items) {
      if (item.kind !== 'design-system') continue
      const library = libraryOfCloudResource(item, details[item.id])
      merged.set(library.id, library)
    }
    return [...merged.values()]
  }, [details, items])

  const templates = useMemo(() => {
    const merged = new Map(BUILTIN_PROTOTYPE_TEMPLATES.map(template => [template.id, template] as const))
    for (const item of items) {
      if (item.kind !== 'prototype-template') continue
      const template = templateOfCloudResource(item)
      merged.set(template.id, template)
    }
    return [...merged.values()]
  }, [items])

  const projects = useMemo(
    () => items.filter(item => item.kind === 'project-starter').map(projectOfCloudResource),
    [items],
  )

  return {
    builtin: libraries,
    templates,
    projects,
    resources: items,
    maintenance,
    draftsVisible,
    setDraftsVisible,
    refresh,
    loading,
    error,
  }
}

/**
 * 上线或下架一条云端资源。
 * @param resource - 当前资源。
 * @param status - 目标状态。
 * @param call - 可选一元调用。
 * @returns 更新结果。
 */
export function setCloudResourceStatus(
  resource: CloudResourceSummary,
  status: CloudResourceStatus,
  callImpl?: CloudResourcesCall,
): Promise<CloudResult<CloudResourceDetail>> {
  return updateCloudResource({
    id: resource.id,
    expectedRevision: resource.revision,
    status,
  }, callImpl)
}

/**
 * 把云端写失败折成中文提示，并给出是否建议导出本机备份。
 *
 * 版本冲突给出当前版本号，权限与断网给出可执行的下一步；其余失败保留原始消息。
 * @param t - 取词函数。
 * @param error - 云端返回的失败。
 * @param revision - 提交前看到的云端版本；缺省按 1 处理。
 * @returns 展示文案与备份建议。
 */
export function cloudWriteFailure(
  t: Translate,
  error: { readonly code: string; readonly message: string },
  revision?: number,
): { readonly text: string; readonly backup: boolean } {
  if (error.code === 'conflict' || error.code === 'idempotency_conflict') {
    return { text: t('cloudEditor.errorConflict', { version: revision ?? 1 }), backup: true }
  }
  if (error.code === 'forbidden' || error.code === 'unauthorized') {
    return { text: t('cloudEditor.errorForbidden'), backup: true }
  }
  if (error.code === 'cloud_unavailable' || error.code === 'offline' || error.code === 'network_error') {
    return { text: t('cloudEditor.errorNetwork'), backup: true }
  }
  return { text: t('cloudEditor.errorGeneric', { detail: error.message }), backup: true }
}

/** 单类云端资源列表的 hook 选项。 */export interface UseCloudResourceListOptions {
  /** 只取某一类资源；缺省取全部。 */
  readonly kind?: CloudResourceKind | undefined
  /** 管理员是否连草稿一起列出。 */
  readonly includeDrafts?: boolean | undefined
  /** 是否立即拉取；编辑器按需打开时可先置 false。 */
  readonly enabled?: boolean | undefined
  readonly call?: CloudResourcesCall | undefined
}

/** 单类云端资源列表的 hook 返回。 */
export interface CloudResourceListView {
  readonly items: readonly CloudResourceSummary[]
  readonly loading: boolean
}

/**
 * 拉取某一类云端资源摘要，供编辑器选覆盖目标。
 *
 * 接口未实现、断网或未登录时返回空列表，界面按「没有可覆盖目标」降级。
 * 维护动作发布成功后 `CLOUD_RESOURCES_CHANGED_EVENT` 会触发重新拉取。
 * @param options - 资源类型、草稿开关与传输注入。
 * @returns 资源摘要列表与加载状态。
 */
export function useCloudResourceList(options: UseCloudResourceListOptions = {}): CloudResourceListView {
  const enabled = options.enabled !== false
  const [items, setItems] = useState<readonly CloudResourceSummary[]>([])
  const [loading, setLoading] = useState(enabled)

  const refresh = useCallback(async (): Promise<void> => {
    const listed = await listCloudResources({
      ...(options.kind === undefined ? {} : { kind: options.kind }),
      includeDrafts: options.includeDrafts === true,
    }, options.call)
    if (!listed.ok || !isRecord(listed.value) || !Array.isArray(listed.value.items)) {
      setItems([])
      setLoading(false)
      return
    }
    setItems(listed.value.items.filter((item): item is CloudResourceSummary => (
      isRecord(item) && typeof item.id === 'string' && typeof item.kind === 'string'
    )))
    setLoading(false)
  }, [options.call, options.includeDrafts, options.kind])

  useEffect(() => {
    if (!enabled) {
      setLoading(false)
      return
    }
    setLoading(true)
    void refresh()
  }, [enabled, refresh])

  useEffect(() => {
    if (!enabled) return
    const changed = (): void => { void refresh() }
    window.addEventListener(CLOUD_RESOURCES_CHANGED_EVENT, changed)
    return () => { window.removeEventListener(CLOUD_RESOURCES_CHANGED_EVENT, changed) }
  }, [enabled, refresh])

  return { items, loading }
}

/** 官方单页模板 hook 选项。 */
export interface UseCloudPagePatternsOptions {
  /** 管理员是否连草稿一起列出。 */
  readonly includeDrafts?: boolean | undefined
  /** 是否立即拉取；面板未打开时可先置 false。 */
  readonly enabled?: boolean | undefined
  readonly call?: CloudResourcesCall | undefined
}

/** 官方单页模板 hook 返回。 */
export interface CloudPagePatternsView {
  /** 内置 10 套在前，云端同 id 覆盖、新 id 追加。 */
  readonly patterns: readonly PrototypePagePattern[]
  readonly loading: boolean
}

/**
 * 加载官方单页模板并与内置母版合并。
 *
 * 合并结果同时供资源库「单页模板」与规划工作台的母版图选面板使用：
 * 同 id 覆盖内置母版，新 id 追加到末尾；骨架取自资源 `payload.html`。
 * @param options - 草稿开关、启用条件与传输注入。
 * @returns 合并后的母版清单与加载状态。
 */
export function useCloudPagePatterns(options: UseCloudPagePatternsOptions = {}): CloudPagePatternsView {
  const listed = useCloudResourceList({
    kind: 'page-pattern',
    includeDrafts: options.includeDrafts === true,
    ...(options.enabled === undefined ? {} : { enabled: options.enabled }),
    ...(options.call === undefined ? {} : { call: options.call }),
  })
  const [cloudPatterns, setCloudPatterns] = useState<readonly PrototypePagePattern[]>([])
  const [detailsLoading, setDetailsLoading] = useState(false)
  const cloudItems = listed.items

  useEffect(() => {
    if (cloudItems.length === 0) {
      setCloudPatterns([])
      return
    }
    let active = true
    setDetailsLoading(true)
    void Promise.all(cloudItems.map(async (item) => {
      const detail = await getCloudResource(item.id, options.call)
      return pagePatternOfCloudResource(item, detail.ok ? detail.value : undefined)
    })).then((patterns) => {
      if (!active) return
      setCloudPatterns(patterns)
      setDetailsLoading(false)
    }).catch(() => {
      if (!active) return
      setCloudPatterns(cloudItems.map(item => pagePatternOfCloudResource(item)))
      setDetailsLoading(false)
    })
    return () => { active = false }
  }, [cloudItems, options.call])

  const patterns = useMemo(
    () => mergePagePatterns(PROTOTYPE_PAGE_PATTERNS, cloudPatterns),
    [cloudPatterns],
  )
  return { patterns, loading: listed.loading || detailsLoading }
}
