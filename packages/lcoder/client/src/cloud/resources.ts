/**
 * 云端官方资源：客户端调用、合并规则与维护动作。
 *
 * 资源库只消费这里的结果：云端同 slug 覆盖内置保底；接口未实现、断网或未登录时
 * 静默回退本地与内置，不把技术错误推到界面。管理员才拿到维护动作。
 *
 * 版本比较与下载是两件事：目录只比对 ETag 并补 `installedRevision`；只有用户点
 * 「获取 / 升级」才会带 `forceRefresh: true` 下载正文。管理员的编辑先落本机覆盖层，
 * 再显式上传覆盖云端，中间不经过任何草稿状态。
 */

import { QueryClientContext, useQuery, type QueryClient } from '@tanstack/react-query'
import { useCallback, useContext, useEffect, useMemo, useState } from 'react'

import { createAppQueryClient } from '../state/query-client.tsx'
import { queryKeys } from '../state/query-keys.ts'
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
  TEMPLATE_ACCENT_PATTERN,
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
  /** 云端版本；与 {@link installedRevision} 比较得出同步状态。 */
  readonly revision: number
  readonly minClientVersion?: string
  readonly updatedAt: string
  /**
   * 本机已安装的 revision，由内核在列表返回前补齐；`null` 与缺省都表示尚未获取。
   *
   * 客户端只读不写：判断同步状态用 {@link cloudSyncStatusOf}。
   */
  readonly installedRevision?: number | null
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
  /**
   * 只在内核生效：遇 409 `conflict` 时取云端最新 revision 重试一次。
   *
   * 只有管理员点「强制覆盖云端」时才置 true；缺省把冲突原样交回界面。
   */
  readonly forceOverwrite?: boolean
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
  /**
   * 只在内核生效：带 `id` 的更新遇 409 `conflict` 时取最新 revision 重试一次。
   *
   * 新建（无 `id`）没有版本可冲突，该字段不生效。
   */
  readonly forceOverwrite?: boolean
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

/** 本机覆盖写入或清除后通知所有已挂载的云端资源 hook 重读覆盖层。 */
export const CLOUD_OVERRIDES_CHANGED_EVENT = 'lcoder:cloud-overrides-changed'

/** 本机待上传覆盖的存储键；内容损坏、类型不符或超配额时按「没有覆盖」降级。 */
export const CLOUD_OVERRIDES_STORAGE_KEY = 'lcoder.cloud.overrides.v1'

/** 一条云端资源相对本机的同步状态。 */
export type CloudSyncStatus = 'not_installed' | 'upgradable' | 'up_to_date'

/**
 * 判定一条云端资源相对本机的同步状态。
 *
 * 本机没有已安装版本（`installedRevision` 为 `null` 或未提供）时是未获取；
 * 本机版本低于云端版本时可升级；相等或本机更高（云端回滚过）都按已同步处理。
 * @param item - 目录里的资源摘要。
 * @returns 卡片与详情栏共用的同步状态。
 */
export function cloudSyncStatusOf(item: CloudResourceSummary): CloudSyncStatus {
  const installed = item.installedRevision ?? null
  if (installed === null) return 'not_installed'
  return installed < item.revision ? 'upgradable' : 'up_to_date'
}

/**
 * 挑出待获取与可升级的条目；顺序沿用目录顺序。
 * @param items - 目录里的资源摘要。
 * @returns 同步状态不是 `up_to_date` 的条目。
 */
export function pendingCloudResources(
  items: readonly CloudResourceSummary[],
): readonly CloudResourceSummary[] {
  return items.filter(item => cloudSyncStatusOf(item) !== 'up_to_date')
}

/** 批量升级里单条失败的原因。 */
export interface CloudUpgradeFailure {
  readonly id: string
  readonly name: string
  readonly message: string
}

/** 批量升级结果；单条失败不中断其余条目。 */
export interface CloudUpgradeReport {
  /** 成功获取或升级的条目：id → 新版本详情。 */
  readonly upgraded: Readonly<Record<string, CloudResourceDetail>>
  /** 失败条目；空数组表示全部成功。 */
  readonly failed: readonly CloudUpgradeFailure[]
}

/**
 * 本机编辑结果：先落本机，管理员确认后再上传覆盖云端。
 *
 * `revision` 是编辑所基于的云端版本；上传时用作 `expectedRevision`，
 * 冲突说明云端在此期间发过新版，界面必须保留改动并让用户决定是否强制覆盖。
 */
export interface CloudLocalOverride {
  readonly id: string
  readonly kind: CloudResourceKind
  readonly revision: number
  readonly name: string
  readonly summary: string
  readonly manifest: Readonly<Record<string, CloudJson>>
  readonly payload: Readonly<Record<string, CloudJson>>
  readonly updatedAt: string
}

/** 写入本机覆盖的入参；`updatedAt` 由存储层补。 */
export interface CloudLocalOverrideInput {
  readonly id: string
  readonly kind: CloudResourceKind
  readonly revision: number
  readonly name: string
  readonly summary: string
  readonly manifest: Readonly<Record<string, CloudJson>>
  readonly payload: Readonly<Record<string, CloudJson>>
}

/** 本机覆盖写不进去的原因；界面按这个分支给可读提示。 */
export type CloudOverrideWriteFailure =
  /** 非管理员或没有可用的本机存储。 */
  | 'forbidden'
  | 'unavailable'
  /** 配额已满；需要先清除其它覆盖。 */
  | 'quota'

/** 本机覆盖写入结果。 */
export type CloudOverrideWriteResult =
  | { readonly ok: true; readonly override: CloudLocalOverride }
  | { readonly ok: false; readonly reason: CloudOverrideWriteFailure }

/** 客户端可注入的一元调用。 */
export type CloudResourcesCall = UnaryCall

/** 维护动作。 */
export type CloudMaintenanceAction = 'publish' | 'archive' | 'delete' | 'update'

const zhText: Translate = (key, params) => translate('zh', key, params)

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 判定任意值是可 JSON round trip 的值。
 * @param value - 解析出的 JSON 片段。
 * @returns 属于 {@link CloudJson} 时为 true。
 */
function isCloudJson(value: unknown): value is CloudJson {
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return true
  }
  if (Array.isArray(value)) return value.every(isCloudJson)
  return isRecord(value) && Object.values(value).every(isCloudJson)
}

/**
 * 判定任意值是一层资源正文或清单。
 * @param value - 解析出的 JSON 片段。
 * @returns 每个值都是 {@link CloudJson} 时为 true。
 */
function isCloudRecord(value: unknown): value is Readonly<Record<string, CloudJson>> {
  return isRecord(value) && Object.values(value).every(isCloudJson)
}

function isResourceKind(value: unknown): value is CloudResourceKind {
  return value === 'design-system' || value === 'page-pattern'
    || value === 'prototype-template' || value === 'project-starter'
}

function isRevision(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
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

/** 拉取官方资源目录；`forceRefresh` 只跳过 ETag 比对，不下载正文。 */
export function listCloudResources(
  input: { readonly kind?: CloudResourceKind; readonly includeDrafts?: boolean; readonly forceRefresh?: boolean },
  callImpl?: CloudResourcesCall,
): Promise<CloudResult<CloudResourceListValue>> {
  return call<CloudResourceListValue>('resources', { input }, callImpl)
}

/** 读单条资源详情的选项。 */
export interface GetCloudResourceOptions {
  /**
   * 缺省只读本机已安装副本，0 网络；本机没有副本时失败于 `not_installed`。
   *
   * 只有用户点「获取 / 升级」才置 true：请求云端正文并落本机缓存。
   */
  readonly forceRefresh?: boolean
}

/**
 * 读单条资源详情。
 * @param id - 云端资源 id。
 * @param options - 是否联网下载。
 * @param callImpl - 可选一元调用。
 * @returns 详情；未安装且没有 `forceRefresh` 时失败于 `not_installed`。
 */
export function getCloudResource(
  id: string,
  options: GetCloudResourceOptions = {},
  callImpl?: CloudResourcesCall,
): Promise<CloudResult<CloudResourceDetail>> {
  return call<{ readonly detail: CloudResourceDetail; readonly fromCache: boolean }>(
    'resourceDetail',
    { input: { id, ...(options.forceRefresh === true ? { forceRefresh: true } : {}) } },
    callImpl,
  ).then(result => result.ok ? { ok: true, value: result.value.detail } : result)
}

/**
 * 获取或升级一条云端资源到云端最新版本。
 *
 * 只有用户显式触发才调用：下载成功后派发 {@link CLOUD_RESOURCES_CHANGED_EVENT}，
 * 让所有已挂载的资源库重新比对目录。失败时本机已有版本保持不变。
 * @param resource - 目录里的资源摘要。
 * @param callImpl - 可选一元调用。
 * @returns 新落本机的详情。
 */
export async function upgradeCloudResource(
  resource: CloudResourceSummary,
  callImpl?: CloudResourcesCall,
): Promise<CloudResult<CloudResourceDetail>> {
  const result = await getCloudResource(resource.id, { forceRefresh: true }, callImpl)
  if (result.ok) dispatchCloudResourcesChanged()
  return result
}

/**
 * 批量获取与升级；逐条串行，单条失败不中断其余条目。
 *
 * 只在至少一条成功时派发 {@link CLOUD_RESOURCES_CHANGED_EVENT}，避免空转刷新。
 * @param resources - 要升级的条目；调用方负责只传待获取与可升级的条目。
 * @param callImpl - 可选一元调用。
 * @returns 成功条目与新版本详情，以及逐条失败原因。
 */
export async function upgradeCloudResources(
  resources: readonly CloudResourceSummary[],
  callImpl?: CloudResourcesCall,
): Promise<CloudUpgradeReport> {
  const upgraded: Record<string, CloudResourceDetail> = {}
  const failed: CloudUpgradeFailure[] = []
  for (const resource of resources) {
    const result = await getCloudResource(resource.id, { forceRefresh: true }, callImpl)
    if (result.ok) {
      upgraded[resource.id] = result.value
      continue
    }
    failed.push({ id: resource.id, name: resource.name, message: result.error.message })
  }
  if (Object.keys(upgraded).length > 0) dispatchCloudResourcesChanged()
  return { upgraded, failed }
}

/** 派发目录变更事件；服务端写入是本机 hook 重拉的唯一触发点。 */
function dispatchCloudResourcesChanged(): void {
  window.dispatchEvent(new Event(CLOUD_RESOURCES_CHANGED_EVENT))
}

/** 派发本机覆盖变更事件。 */
function dispatchCloudOverridesChanged(): void {
  window.dispatchEvent(new Event(CLOUD_OVERRIDES_CHANGED_EVENT))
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
    cloudInstalledRevision: summary.installedRevision ?? null,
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
    const customHtml = typeof item['customHtml'] === 'string' ? item['customHtml'] : ''
    pages.push({
      name,
      pattern,
      portal,
      ...(layoutNote === '' ? {} : { layoutNote }),
      ...(customHtml.trim() === '' ? {} : { customHtml }),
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
    cloudInstalledRevision: summary.installedRevision ?? null,
  }
}

/**
 * 把云端原型模板转成资源库模板。
 *
 * 清单里的 `theme` 与 `accentOverride` 是模板外观：缺失或取值不合法时按「没有外观
 * 数据」处理，由资源库与 Studio 回落到当前主题和素材库默认主色，不抛错。
 * @param summary - 云端资源摘要。
 * @returns 模板模型；页面列表不合法时为空页面模板。
 */
export function templateOfCloudResource(summary: CloudResourceSummary): PrototypeTemplate {
  const libraryId = summary.manifest['libraryId']
  const designGuide = summary.manifest['designGuide']
  const requirementOutline = stringArrayOf(summary.manifest['requirementOutline'])
  const theme = summary.manifest['theme']
  const accentOverride = summary.manifest['accentOverride']
  return {
    id: summary.slug === '' ? summary.id : summary.slug,
    name: summary.name,
    category: categoryOfTemplate(summary.category),
    builtin: true,
    portal: portalOfTemplate(summary.portal),
    libraryId: typeof libraryId === 'string' && libraryId !== '' ? libraryId : DEFAULT_PROTOTYPE_LIBRARY_ID,
    ...(theme === 'light' || theme === 'dark' ? { theme } : {}),
    ...(typeof accentOverride === 'string' && TEMPLATE_ACCENT_PATTERN.test(accentOverride)
      ? { accentOverride }
      : {}),
    summary: summary.summary,
    pages: pagesOf(summary),
    ...(requirementOutline.length === 0 ? {} : { requirementOutline }),
    designGuide: typeof designGuide === 'string' ? designGuide : '',
    ...(summary.category === 'custom' ? { customCategoryLabel: summary.category } : {}),
    updatedAt: summary.updatedAt,
    cloudId: summary.id,
    cloudStatus: summary.status,
    cloudRevision: summary.revision,
    cloudInstalledRevision: summary.installedRevision ?? null,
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
    cloudInstalledRevision: summary.installedRevision ?? null,
  }
}

/** 合并后的可渲染资源：本机已安装正文或本机覆盖优先于云端摘要。 */
interface EffectiveCloudResource {
  readonly summary: CloudResourceSummary
  readonly detail?: CloudResourceDetail
}

/**
 * 把目录摘要、本机已安装详情与本机覆盖合成一份可渲染资源。
 *
 * 内容取本机已安装副本（没有则退回摘要），`revision` 保留云端版本，卡片与详情栏
 * 才能同时表达「当前用 vM、云端 vN」；管理员的本机覆盖再覆盖名称、简介、清单与正文。
 * @param item - 目录里的摘要。
 * @param detail - 本机已安装详情；未安装时为 undefined。
 * @param override - 本机待上传覆盖。
 * @returns 可渲染的摘要与正文；未安装的条目不产出正文。
 */
function effectiveCloudResource(
  item: CloudResourceSummary,
  detail: CloudResourceDetail | undefined,
  override: CloudLocalOverride | undefined,
): EffectiveCloudResource {
  const base: CloudResourceSummary = detail === undefined
    ? item
    : {
      ...detail,
      revision: item.revision,
      status: item.status,
      installedRevision: item.installedRevision ?? detail.revision,
    }
  if (override === undefined) {
    return detail === undefined ? { summary: base } : { summary: base, detail }
  }
  const edited: CloudResourceSummary = {
    ...base,
    name: override.name,
    summary: override.summary,
    manifest: override.manifest,
  }
  return detail === undefined
    ? { summary: edited }
    : { summary: edited, detail: { ...detail, payload: override.payload } }
}

/** 云端资源 hook 的返回。 */
export interface CloudResourcesView {
  /**
   * 设计风格卡片目录：内置保底 + 全部云端（含尚未获取的条目）。
   *
   * 未获取的条目只用于显示卡片与「获取」入口，选中时不得套用其令牌。
   */
  readonly builtin: readonly PrototypeLibrary[]
  /** 行业原型模板卡片目录：内置保底 + 全部云端。 */
  readonly templates: readonly PrototypeTemplate[]
  /** 全栈项目模板卡片目录：只含云端；释放前需确认已获取。 */
  readonly projects: readonly ProjectTemplateMeta[]
  /** 原始云端列表；同步状态、版本与维护动作都从这里读。 */
  readonly resources: readonly CloudResourceSummary[]
  /** 管理员才能编辑、上传与下架；普通用户只看到同一套干净界面。 */
  readonly maintenance: boolean
  /** 每条资源的同步状态；未列出的 id 由调用方按 `up_to_date` 处理。 */
  readonly syncStatusById: Readonly<Record<string, CloudSyncStatus>>
  /** 待获取与可升级的条目，顺序同目录。 */
  readonly pending: readonly CloudResourceSummary[]
  readonly pendingCount: number
  /** 本机已编辑待上传的资源 id。 */
  readonly dirtyIds: readonly string[]
  /** 读某条资源的本机覆盖；没有编辑时为 undefined。 */
  readonly dirtyOf: (id: string) => CloudLocalOverride | undefined
  /**
   * 重拉目录；`manual` 为 true 时跳过 ETag 比对（「检查更新」），仍然不下载正文。
   */
  readonly refresh: (manual?: boolean) => Promise<void>
  /** 获取或升级单条资源；成功后立即切换到新版本，无需整页刷新。 */
  readonly upgradeOne: (id: string) => Promise<CloudResult<CloudResourceDetail>>
  /** 批量获取与升级；单条失败不中断其余条目。 */
  readonly upgradeAll: () => Promise<CloudUpgradeReport>
  /** 管理员保存本机覆盖；普通用户调用返回 `forbidden`。 */
  readonly saveLocalOverride: (input: CloudLocalOverrideInput) => CloudOverrideWriteResult
  /** 清除本机覆盖；普通用户调用不生效。 */
  readonly clearLocalOverride: (id: string) => void
  /** 把本机覆盖上传覆盖云端并直接上线；成功即清除覆盖。 */
  readonly uploadLocalOverride: (
    id: string,
    options?: { readonly forceOverwrite?: boolean },
  ) => Promise<CloudResult<CloudResourceDetail>>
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

/** 云端资源目录快照：目录摘要与本机已安装正文一次取齐。 */
interface CloudResourceSnapshot {
  readonly items: readonly CloudResourceSummary[]
  readonly details: Readonly<Record<string, CloudResourceDetail>>
}

const EMPTY_CLOUD_ITEMS: readonly CloudResourceSummary[] = []
const EMPTY_CLOUD_DETAILS: Readonly<Record<string, CloudResourceDetail>> = {}

/**
 * 取云端资源 hook 使用的查询客户端。
 * 入口已提供上下文时复用同一份缓存；直接渲染 hook 的单测退回本实例的客户端。
 * @returns 可用的查询客户端。
 */
function useCloudQueryClient(): QueryClient {
  const existing = useContext(QueryClientContext)
  return useMemo(() => existing ?? createAppQueryClient(), [existing])
}

/**
 * 加载并合并云端官方资源。
 *
 * 目录请求固定 `includeDrafts: false`；拿到摘要后只对**本机已安装**的设计风格与
 * 单页模板读一次本机正文（0 网络）。任何返回路径都不会顺便下载新版本。
 * @param options - 取词、传输注入与管理员状态。
 * @returns 资源库可直接消费的合并结果与同步动作。
 */
export function useCloudResources(options: UseCloudResourcesOptions = {}): CloudResourcesView {
  const t = options.t ?? zhText
  const callImpl = options.call
  const queryClient = useCloudQueryClient()
  /** 目录固定取全部类型、不含草稿；缓存身份稳定，避免每次渲染换键。 */
  const queryKey = useMemo(() => queryKeys.cloudResources('all', false), [])
  const [overrides, setOverrides] = useState<readonly CloudLocalOverride[]>(() => readCloudOverrides())
  const [maintenance, setMaintenance] = useState(options.canManage === true)
  /** 手动刷新与批量升级期间的显式加载态；首次自动加载由查询的 pending 表达。 */
  const [pendingLoading, setPendingLoading] = useState(false)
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

  // 覆盖层与目录变更共用一个监听：本机覆盖只需重读存储，云端目录走查询失效。
  useEffect(() => {
    const changed = (): void => { setOverrides(readCloudOverrides()) }
    // Studio 在另一窗口保存覆盖后不会共享内存状态：storage 事件把覆盖层同步回来。
    const onStorage = (event: StorageEvent): void => {
      if (event.key === null || event.key === CLOUD_OVERRIDES_STORAGE_KEY) changed()
    }
    const onResourcesChanged = (): void => {
      setError(null)
      void queryClient.invalidateQueries({ queryKey: ['cloud'] })
    }
    window.addEventListener(CLOUD_OVERRIDES_CHANGED_EVENT, changed)
    window.addEventListener('storage', onStorage)
    window.addEventListener(CLOUD_RESOURCES_CHANGED_EVENT, onResourcesChanged)
    return () => {
      window.removeEventListener(CLOUD_OVERRIDES_CHANGED_EVENT, changed)
      window.removeEventListener('storage', onStorage)
      window.removeEventListener(CLOUD_RESOURCES_CHANGED_EVENT, onResourcesChanged)
    }
  }, [queryClient])

  /**
   * 读本机已安装正文；未安装的条目直接跳过，因此本函数不会产生网络请求。
   * @param list - 本次目录结果。
   * @returns 以资源 id 为键的本机详情。
   */
  const readLocalDetails = useCallback(async (
    list: readonly CloudResourceSummary[],
  ): Promise<Readonly<Record<string, CloudResourceDetail>>> => {
    const wanted = list.filter(item => (
      (item.kind === 'design-system' || item.kind === 'page-pattern')
      && (item.installedRevision ?? null) !== null
    ))
    const fetched = await Promise.all(wanted.map(async (item) => {
      const detail = await getCloudResource(item.id, {}, callImpl)
      return detail.ok ? [item.id, detail.value] as const : null
    }))
    const next: Record<string, CloudResourceDetail> = {}
    for (const entry of fetched) {
      if (entry !== null) next[entry[0]] = entry[1]
    }
    return next
  }, [callImpl])

  /**
   * 拉一次目录并补齐本机已安装正文。
   * @param forceRefresh - 是否跳过 ETag 比对（只用于「检查更新」）。
   * @returns 目录摘要与本机详情。
   */
  const load = useCallback(async (forceRefresh: boolean): Promise<CloudResourceSnapshot> => {
    const listed = await listCloudResources(
      { includeDrafts: false, ...(forceRefresh ? { forceRefresh: true } : {}) },
      callImpl,
    )
    if (!listed.ok || !isRecord(listed.value) || !Array.isArray(listed.value.items)) {
      throw new Error(listed.ok ? '云端资源列表不完整' : listed.error.message)
    }
    const listedItems = listed.value.items.filter((item): item is CloudResourceSummary => (
      isRecord(item) && typeof item.id === 'string' && typeof item.kind === 'string'
    ))
    return { items: listedItems, details: await readLocalDetails(listedItems) }
  }, [callImpl, readLocalDetails])

  const query = useQuery({
    queryKey,
    enabled: options.auto !== false,
    // 目录随时可能被另一端改写：挂载即重读，失效后立即可再取。
    staleTime: 0,
    queryFn: () => load(false),
  }, queryClient)
  const items = query.data?.items ?? EMPTY_CLOUD_ITEMS
  const details = query.data?.details ?? EMPTY_CLOUD_DETAILS

  const refresh = useCallback(async (manual = false): Promise<void> => {
    if (manual) setPendingLoading(true)
    setError(null)
    try {
      await queryClient.query({ queryKey, staleTime: 0, queryFn: () => load(manual) })
    } catch (cause: unknown) {
      // 非手动刷新失败保持静默：目录退回上一份可用结果。
      if (manual) {
        setError(t('cloudResources.refreshFailed', {
          detail: cause instanceof Error ? cause.message : String(cause),
        }))
      }
    } finally {
      if (manual) setPendingLoading(false)
    }
  }, [load, queryClient, queryKey, t])

  /**
   * 把刚落盘的版本写回查询缓存：更新 `installedRevision` 与正文，不触发整页刷新。
   * @param upgraded - 成功获取或升级的条目：id → 详情。
   */
  const applyUpgraded = useCallback((upgraded: Readonly<Record<string, CloudResourceDetail>>): void => {
    const ids = Object.keys(upgraded)
    if (ids.length === 0) return
    queryClient.setQueryData<CloudResourceSnapshot>(queryKey, (current) => {
      if (current === undefined) return current
      const nextDetails: Record<string, CloudResourceDetail> = { ...current.details }
      for (const id of ids) {
        const detail = upgraded[id]
        if (detail !== undefined) nextDetails[id] = detail
      }
      return {
        items: current.items.map((item) => {
          const detail = upgraded[item.id]
          return detail === undefined ? item : { ...item, installedRevision: detail.revision }
        }),
        details: nextDetails,
      }
    })
  }, [queryClient, queryKey])

  const pending = useMemo(() => pendingCloudResources(items), [items])

  const syncStatusById = useMemo(() => {
    const map: Record<string, CloudSyncStatus> = {}
    for (const item of items) map[item.id] = cloudSyncStatusOf(item)
    return map
  }, [items])

  const overrideById = useMemo(
    () => new Map(overrides.map(override => [override.id, override] as const)),
    [overrides],
  )

  const effective = useMemo(() => {
    const map = new Map<string, EffectiveCloudResource>()
    for (const item of items) {
      map.set(item.id, effectiveCloudResource(item, details[item.id], overrideById.get(item.id)))
    }
    return map
  }, [details, items, overrideById])

  const libraries = useMemo(() => {
    const merged = new Map(BUILTIN_PROTOTYPE_LIBRARIES.map(library => [library.id, library] as const))
    for (const item of items) {
      if (item.kind !== 'design-system') continue
      const entry = effective.get(item.id)
      if (entry === undefined) continue
      const library = libraryOfCloudResource(entry.summary, entry.detail)
      merged.set(library.id, library)
    }
    return [...merged.values()]
  }, [effective, items])

  const templates = useMemo(() => {
    const merged = new Map(BUILTIN_PROTOTYPE_TEMPLATES.map(template => [template.id, template] as const))
    for (const item of items) {
      if (item.kind !== 'prototype-template') continue
      const entry = effective.get(item.id)
      if (entry === undefined) continue
      const template = templateOfCloudResource(entry.summary)
      merged.set(template.id, template)
    }
    return [...merged.values()]
  }, [effective, items])

  const projects = useMemo(
    () => items
      .filter(item => item.kind === 'project-starter')
      .flatMap((item) => {
        const entry = effective.get(item.id)
        return entry === undefined ? [] : [projectOfCloudResource(entry.summary)]
      }),
    [effective, items],
  )

  const upgradeOne = useCallback(async (id: string): Promise<CloudResult<CloudResourceDetail>> => {
    const item = items.find(entry => entry.id === id)
    if (item === undefined) {
      return { ok: false, error: { code: 'not_found', message: '目录里没有这项云端资源' } }
    }
    const result = await upgradeCloudResource(item, callImpl)
    if (result.ok) {
      applyUpgraded({ [id]: result.value })
      void queryClient.invalidateQueries({ queryKey: ['cloud'] })
    }
    return result
  }, [applyUpgraded, callImpl, items, queryClient])

  const upgradeAll = useCallback(async (): Promise<CloudUpgradeReport> => {
    if (pending.length === 0) return { upgraded: {}, failed: [] }
    setPendingLoading(true)
    try {
      const report = await upgradeCloudResources(pending, callImpl)
      applyUpgraded(report.upgraded)
      if (Object.keys(report.upgraded).length > 0) void queryClient.invalidateQueries({ queryKey: ['cloud'] })
      return report
    } finally {
      setPendingLoading(false)
    }
  }, [applyUpgraded, callImpl, pending, queryClient])

  const saveLocalOverride = useCallback((input: CloudLocalOverrideInput): CloudOverrideWriteResult => {
    if (!maintenance) return { ok: false, reason: 'forbidden' }
    return saveCloudOverride(input)
  }, [maintenance])

  const clearLocalOverride = useCallback((id: string): void => {
    if (!maintenance) return
    clearCloudOverride(id)
  }, [maintenance])

  const uploadLocalOverride = useCallback(async (
    id: string,
    uploadOptions: { readonly forceOverwrite?: boolean } = {},
  ): Promise<CloudResult<CloudResourceDetail>> => {
    if (!maintenance) {
      return { ok: false, error: { code: 'forbidden', message: '只有官方管理员能上传覆盖云端' } }
    }
    const result = await uploadCloudOverride(id, uploadOptions, callImpl)
    if (result.ok) {
      applyUpgraded({ [id]: result.value })
      void queryClient.invalidateQueries({ queryKey: ['cloud'] })
    }
    return result
  }, [applyUpgraded, callImpl, maintenance, queryClient])

  const dirtyOf = useCallback(
    (id: string): CloudLocalOverride | undefined => overrideById.get(id),
    [overrideById],
  )

  /** 首次自动加载看查询是否 pending；手动刷新与批量升级另有显式加载态。 */
  const loading = pendingLoading || (options.auto !== false && query.isPending)

  return {
    builtin: libraries,
    templates,
    projects,
    resources: items,
    maintenance,
    syncStatusById,
    pending,
    pendingCount: pending.length,
    dirtyIds: overrides.map(override => override.id),
    dirtyOf,
    refresh,
    upgradeOne,
    upgradeAll,
    saveLocalOverride,
    clearLocalOverride,
    uploadLocalOverride,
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

/**
 * 把本机覆盖写入失败折成一句可执行提示。
 *
 * 三种原因都指向用户能做的下一步：换账号、清空间或换存储环境。
 * @param t - 取词函数。
 * @param result - 覆盖写入结果。
 * @returns 面向用户的提示；写入成功时为空串。
 */
export function overrideFailureText(t: Translate, result: CloudOverrideWriteResult): string {
  if (result.ok) return ''
  if (result.reason === 'forbidden') return t('cloudResources.overrideForbidden')
  if (result.reason === 'quota') return t('cloudResources.overrideQuota')
  return t('cloudResources.overrideUnavailable')
}

/**
 * 取本机存储；浏览器禁用或没有 `localStorage` 时返回 undefined。
 * @returns 可用的 `Storage`，或 undefined。
 */
function overrideStorage(): Storage | undefined {
  try {
    return globalThis.localStorage
  } catch {
    // 隐私模式或宿主禁用了 localStorage 时，本机覆盖层整体不可用。
    return undefined
  }
}

/**
 * 解析一条已存储的覆盖；缺字段或类型不符时返回 undefined。
 * @param value - 存储里的一项。
 * @returns 可用的覆盖。
 */
function parseCloudOverride(value: unknown): CloudLocalOverride | undefined {
  if (!isRecord(value)) return undefined
  const { id, kind, revision, name, summary, manifest, payload, updatedAt } = value
  if (typeof id !== 'string' || id === '') return undefined
  if (!isResourceKind(kind) || !isRevision(revision)) return undefined
  if (typeof name !== 'string' || typeof summary !== 'string' || typeof updatedAt !== 'string') return undefined
  if (!isCloudRecord(manifest) || !isCloudRecord(payload)) return undefined
  return { id, kind, revision, name, summary, manifest, payload, updatedAt }
}

/**
 * 读本机待上传覆盖。
 *
 * 存储缺失、JSON 损坏或某条缺字段时只保留可识别的条目，不把错误抛给界面。
 * @returns 覆盖列表；没有可用条目时为空数组。
 */
export function readCloudOverrides(): readonly CloudLocalOverride[] {
  const storage = overrideStorage()
  if (storage === undefined) return []
  let raw: string | null
  try {
    raw = storage.getItem(CLOUD_OVERRIDES_STORAGE_KEY)
  } catch {
    // 读取被宿主拒绝时按没有覆盖处理，界面退回云端已安装正文。
    return []
  }
  if (raw === null || raw === '') return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    // 手工改坏或旧格式残留：丢弃整份覆盖，不让它拖垮资源库。
    return []
  }
  if (!isRecord(parsed) || !Array.isArray(parsed['items'])) return []
  const result: CloudLocalOverride[] = []
  for (const entry of parsed['items']) {
    const override = parseCloudOverride(entry)
    if (override !== undefined) result.push(override)
  }
  return result
}

/**
 * 读一条本机覆盖。
 * @param id - 云端资源 id。
 * @returns 覆盖；没有或不可读时为 undefined。
 */
export function cloudOverrideOf(id: string): CloudLocalOverride | undefined {
  return readCloudOverrides().find(override => override.id === id)
}

/**
 * 写一份本机覆盖；同一 id 的旧覆盖被整体替换。
 *
 * 存储不可用或超出配额时返回失败原因，调用方据此提示「改动还没落盘」，
 * 绝不把编辑内容当作已保存。
 * @param input - 编辑结果。
 * @returns 写入后的覆盖，或失败原因。
 */
export function saveCloudOverride(input: CloudLocalOverrideInput): CloudOverrideWriteResult {
  const storage = overrideStorage()
  if (storage === undefined) return { ok: false, reason: 'unavailable' }
  const override: CloudLocalOverride = {
    id: input.id,
    kind: input.kind,
    revision: input.revision,
    name: input.name,
    summary: input.summary,
    manifest: input.manifest,
    payload: input.payload,
    updatedAt: new Date().toISOString(),
  }
  const next = readCloudOverrides().filter(entry => entry.id !== input.id)
  next.push(override)
  try {
    storage.setItem(CLOUD_OVERRIDES_STORAGE_KEY, JSON.stringify({ version: 1, items: next }))
  } catch {
    return { ok: false, reason: 'quota' }
  }
  dispatchCloudOverridesChanged()
  return { ok: true, override }
}

/**
 * 清除一条本机覆盖。
 * @param id - 云端资源 id。
 * @returns 确实清掉时为 true；本来没有覆盖时为 false。
 */
export function clearCloudOverride(id: string): boolean {
  const storage = overrideStorage()
  if (storage === undefined) return false
  const current = readCloudOverrides()
  const next = current.filter(entry => entry.id !== id)
  if (next.length === current.length) return false
  try {
    storage.setItem(CLOUD_OVERRIDES_STORAGE_KEY, JSON.stringify({ version: 1, items: next }))
  } catch {
    return false
  }
  dispatchCloudOverridesChanged()
  return true
}

/**
 * 把本机覆盖上传覆盖云端，并直接上线为 `published`。
 *
 * 成功时清除本机覆盖并派发目录与覆盖两个变更事件；409 冲突按 `forceOverwrite`
 * 决定是否重试，不带该选项时原样把冲突交回界面，本机覆盖保持不动。
 * @param id - 云端资源 id。
 * @param options - 是否强制覆盖云端最新版本。
 * @param callImpl - 可选一元调用。
 * @returns 上传后的云端详情。
 */
export async function uploadCloudOverride(
  id: string,
  options: { readonly forceOverwrite?: boolean } = {},
  callImpl?: CloudResourcesCall,
): Promise<CloudResult<CloudResourceDetail>> {
  const override = cloudOverrideOf(id)
  if (override === undefined) {
    return { ok: false, error: { code: 'missing_override', message: '本机没有这项编辑' } }
  }
  const result = await updateCloudResource({
    id: override.id,
    expectedRevision: override.revision,
    name: override.name,
    summary: override.summary,
    manifest: override.manifest,
    payload: override.payload,
    status: 'published',
    ...(options.forceOverwrite === true ? { forceOverwrite: true } : {}),
  }, callImpl)
  if (!result.ok) return result
  clearCloudOverride(id)
  dispatchCloudResourcesChanged()
  return result
}

/** 单类云端资源列表的 hook 选项。 */
export interface UseCloudResourceListOptions {
  /** 只取某一类资源；缺省取全部。 */
  readonly kind?: CloudResourceKind | undefined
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
 * 请求固定 `includeDrafts: false`：草稿不再是产品概念，目录里只有已上线与已下架。
 * 接口未实现、断网或未登录时返回空列表，界面按「没有可覆盖目标」降级。
 * 维护动作发布成功后 `CLOUD_RESOURCES_CHANGED_EVENT` 会触发重新拉取。
 * @param options - 资源类型、启用条件与传输注入。
 * @returns 资源摘要列表与加载状态。
 */
export function useCloudResourceList(options: UseCloudResourceListOptions = {}): CloudResourceListView {
  const enabled = options.enabled !== false
  const queryClient = useCloudQueryClient()
  const kind = options.kind ?? 'all'
  const queryKey = useMemo(() => queryKeys.cloudResourceList(kind, false), [kind])

  const listed = useCallback(async (): Promise<readonly CloudResourceSummary[]> => {
    const answer = await listCloudResources({
      ...(options.kind === undefined ? {} : { kind: options.kind }),
      includeDrafts: false,
    }, options.call)
    if (!answer.ok || !isRecord(answer.value) || !Array.isArray(answer.value.items)) return []
    return answer.value.items.filter((item): item is CloudResourceSummary => (
      isRecord(item) && typeof item.id === 'string' && typeof item.kind === 'string'
    ))
  }, [options.call, options.kind])

  const query = useQuery({
    queryKey,
    enabled,
    // 编辑器按需打开：每次启用都重读，避免沿用上一轮编辑留下的旧目录。
    staleTime: 0,
    queryFn: listed,
  }, queryClient)

  useEffect(() => {
    if (!enabled) return
    const changed = (): void => { void queryClient.invalidateQueries({ queryKey: ['cloud'] }) }
    window.addEventListener(CLOUD_RESOURCES_CHANGED_EVENT, changed)
    return () => { window.removeEventListener(CLOUD_RESOURCES_CHANGED_EVENT, changed) }
  }, [enabled, queryClient])

  return { items: query.data ?? EMPTY_CLOUD_ITEMS, loading: enabled && query.isPending }
}

/** 官方单页模板 hook 选项。 */
export interface UseCloudPagePatternsOptions {
  /** 是否立即拉取；面板未打开时可先置 false。 */
  readonly enabled?: boolean | undefined
  readonly call?: CloudResourcesCall | undefined
}

/** 官方单页模板 hook 返回。 */
export interface CloudPagePatternsView {
  /**
   * 可选用母版池：内置 10 套 + **已安装**的云端单页模板。
   *
   * 规划工作台与模板编辑器只认这一份，未获取的云端母版不会静默进入候选。
   */
  readonly patterns: readonly PrototypePagePattern[]
  /**
   * 资源库列表用母版：内置 + 全部云端单页模板。
   *
   * 未获取的条目带 `cloudInstalledRevision: null`，界面按「待获取」渲染并引导获取。
   */
  readonly libraryPatterns: readonly PrototypePagePattern[]
  readonly loading: boolean
}

/**
 * 加载官方单页模板并与内置母版合并。
 *
 * 同 id 覆盖内置母版，新 id 追加到末尾；骨架取自资源 `payload.html`。
 * 未安装的条目不发下载请求，只带摘要进入 `libraryPatterns`。
 * @param options - 启用条件与传输注入。
 * @returns 可选用母版池、资源库列表母版与加载状态。
 */
export function useCloudPagePatterns(options: UseCloudPagePatternsOptions = {}): CloudPagePatternsView {
  const listed = useCloudResourceList({
    kind: 'page-pattern',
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
      const installed = (item.installedRevision ?? null) !== null
      const detail = installed ? await getCloudResource(item.id, {}, options.call) : null
      return pagePatternOfCloudResource(item, detail !== null && detail.ok ? detail.value : undefined)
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

  const installed = useMemo(
    () => cloudPatterns.filter(pattern => (pattern.cloudInstalledRevision ?? null) !== null),
    [cloudPatterns],
  )
  const patterns = useMemo(
    () => mergePagePatterns(PROTOTYPE_PAGE_PATTERNS, installed),
    [installed],
  )
  const libraryPatterns = useMemo(
    () => mergePagePatterns(PROTOTYPE_PAGE_PATTERNS, cloudPatterns),
    [cloudPatterns],
  )
  return { patterns, libraryPatterns, loading: listed.loading || detailsLoading }
}
