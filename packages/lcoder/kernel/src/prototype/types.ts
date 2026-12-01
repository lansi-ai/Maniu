/** 原型 Remote 的线类型；只含纯 JSON 数据。 */
import type { SessionId } from '@deepseek-ai/dsh-session/types'

import { z } from 'zod'

import type { PrototypePortalSlot } from './paths.js'

/** 网页 URL 预取的输入。 */
export interface PrototypePrefetchInput {
  readonly url: string
}

/** 参考图上传的输入；字节是规范 base64。 */
export interface PrototypeUploadInput {
  readonly sessionId: SessionId
  readonly requirementId: string
  readonly name: string
  readonly data: string
}

/** 清除原型的输入。 */
export interface PrototypeClearInput {
  readonly sessionId: SessionId
  readonly requirementId: string
}

/** 采纳原型的输入。 */
export interface PrototypeAdoptInput {
  readonly sessionId: SessionId
  readonly requirementId: string
}

/** 模板精调播种的输入：把模板预览页写进 `__template__` 作用域的正式版。 */
export interface PrototypeSeedTemplateInput {
  readonly sessionId: SessionId
  readonly html: string
}

/** 参考图上传成功的回执。 */
export interface PrototypeRefValue {
  readonly path: string
  readonly bytes: number
}

/** 只表示动作成功。 */
export interface PrototypeOkValue {
  readonly ok: true
}

/** 设计系统包的落盘门户：项目默认，或按用户 / 管理员分层的覆盖。 */
export type PrototypeDesignSystemPortal = 'default' | 'user' | 'admin'

/** `syncDesignSystem` 的输入：四份内容由界面序列化后交给宿主原子写盘。 */
export interface PrototypeSyncDesignSystemInput {
  readonly sessionId: SessionId
  readonly portal: PrototypeDesignSystemPortal
  readonly tokensCss: string
  readonly baseCss: string
  readonly designSpec: string
  readonly manifestJson: string
}

/** `syncDesignSystem` 的回执：规格根相对目录与已写入文件名。 */
export interface PrototypeSyncDesignSystemValue {
  readonly dir: string
  readonly files: readonly string[]
}

/** 一次暂存改动的性质：`visual` 只动表现，`business` 涉及业务口径。 */
export type PrototypeChangeKind = 'visual' | 'business'

/** 落盘后需求正文的同步结果；`skipped_*` 都保留原正文不改。 */
export type RequirementSyncStatus = 'none' | 'patched' | 'amended' | 'skipped_pending' | 'skipped_locked'

/** 暂存原型携带的需求正文改动提案；正文基线始终由宿主读盘取得。 */
export interface PrototypeRequirementDiff {
  readonly baseContent: string
  readonly proposedContent: string
  readonly summary: string
}

/**
 * 一次尚未落盘的原型打磨：只写 `staged.json`，不碰正式版 `index.html` 与需求正文。
 */
export interface StagedPrototype {
  /** 作用域标识：需求编号（`REQ-01`）、项目级统一活原型的 `__project__`，或模板精调的 `__template__`。 */
  readonly requirementId: string
  readonly html: string
  readonly changeKind: PrototypeChangeKind
  /** 1–4 条给人读的改动摘要。 */
  readonly summary: readonly string[]
  readonly changedDomPaths: readonly string[]
  readonly requirementDiff?: PrototypeRequirementDiff | undefined
  readonly createdAt: string
}

/** 一份历史快照的展示元数据。 */
export interface PrototypeSnapshotMeta {
  readonly snapshotId: string
  readonly createdAt: string
  readonly bytes: number
}

/** `getStaged` 的回执：暂存视图与当前正式版 HTML。 */
export interface PrototypeStagedView {
  readonly staged: StagedPrototype | null
  readonly committedHtml: string | null
  /**
   * 磁盘上的 `portals/` 已有可装配的外壳、分片或端产物，而暂存与正式版都为空；
   * 界面据此提供「一键装配预览」。
   */
  readonly hasPendingPortals?: boolean
}

/** `reassemble` 的输入：会话号与是否允许带缺失项写暂存。 */
export interface PrototypeReassembleInput {
  readonly sessionId: SessionId
  /** 为 false 时有缺失项不写盘；缺省或 true 时写暂存并回传缺失项。 */
  readonly allowPartial?: boolean | undefined
}

/** 本地装配后的一条缺失项提示。 */
export interface PrototypeAssemblyWarning {
  readonly code: string
  readonly message: string
}

/** `reassemble` 的回执：装了哪些端、各端分片数、缺失项与是否写入暂存。 */
export interface PrototypeReassembleValue {
  readonly assembledPortals: readonly PrototypePortalSlot[]
  readonly chunkCounts: Readonly<Record<PrototypePortalSlot, number>>
  readonly warnings: readonly PrototypeAssemblyWarning[]
  /** 是否写入了 `staged.json`。 */
  readonly staged: boolean
  /** 有缺失项且不允许部分装配时为 true；此时没有写盘。 */
  readonly blocked: boolean
  /** 阻断或部分装配的可读说明。 */
  readonly reason?: string
}

/** `commitStaged` 的回执：落盘时刻、归档编号与需求正文同步结果。 */
export interface PrototypeCommitResult {
  readonly committedAt: string
  readonly snapshotId?: string
  readonly requirementSync: RequirementSyncStatus
  readonly message?: string
}

/** `listSnapshots` 的回执：按时间倒序、最多 10 条。 */
export interface PrototypeListSnapshotsValue {
  readonly snapshots: readonly PrototypeSnapshotMeta[]
}

/** `restoreSnapshot` 的回执。 */
export interface PrototypeRestoreSnapshotValue {
  readonly restoredAt: string
  readonly html: string
}

/** `getSnapshot` 的输入。 */
export interface PrototypeGetSnapshotInput extends PrototypeScopeInput {
  readonly snapshotId: string
}

/** `getSnapshot` 的回执：只读返回指定历史版本的 HTML。 */
export interface PrototypeGetSnapshotValue {
  readonly html: string
}

/** 暂存/快照 Remote 的输入；`requirementId` 缺省时作用于项目级统一活原型，`__template__` 表示模板精调作用域。 */
export interface PrototypeScopeInput {
  readonly sessionId: SessionId
  /** 需求编号；缺省或空白表示项目级统一活原型，`__template__` 表示模板精调作用域。 */
  readonly requirementId?: string | undefined
}

/** `commitStaged` 的输入；`applyRequirementDiff` 为真才允许改需求正文。 */
export interface PrototypeCommitStagedInput extends PrototypeScopeInput {
  readonly applyRequirementDiff?: boolean
  readonly requirementAmendMode?: 'patch' | 'amend'
}

/** `restoreSnapshot` 的输入。 */
export interface PrototypeRestoreSnapshotInput extends PrototypeScopeInput {
  readonly snapshotId: string
}

/** `commitStaged` 的存储层选项。 */
export interface PrototypeCommitOptions {
  readonly applyRequirementDiff?: boolean
  readonly requirementAmendMode?: 'patch' | 'amend'
}

/** 暂存回写提案的 wire 校验；正文基线非空才能进入受控回写。 */
export const PrototypeRequirementDiffSchema = z.object({
  baseContent: z.string(),
  proposedContent: z.string(),
  summary: z.string().min(1),
}).strict()

/** 原型作用域标识的 wire 校验：需求编号、项目级统一活原型，或模板精调作用域。 */
const PROTOTYPE_SCOPE_ID = /^(?:REQ-\d{2,}|__project__|__template__)$/

/** 暂存原型的 wire 校验；摘要必须 1–4 条。 */
export const StagedPrototypeSchema = z.object({
  requirementId: z.string().regex(PROTOTYPE_SCOPE_ID),
  html: z.string(),
  changeKind: z.enum(['visual', 'business']),
  summary: z.array(z.string().min(1)).min(1).max(4),
  changedDomPaths: z.array(z.string()),
  requirementDiff: PrototypeRequirementDiffSchema.optional(),
  createdAt: z.string().min(1),
}).strict()

/** 快照元数据的 wire 校验。 */
export const PrototypeSnapshotMetaSchema = z.object({
  snapshotId: z.string().min(1),
  createdAt: z.string().min(1),
  bytes: z.number().int().min(0),
}).strict()

/** `getStaged` / `discardStaged` / `listSnapshots` 的 wire 输入校验；缺省需求编号表示项目级。 */
export const PrototypeScopeInputSchema = z.object({
  sessionId: z.string().min(1),
  requirementId: z.string().regex(/^(?:REQ-\d{2,}|__template__)$/).optional(),
}).strict()

/** `commitStaged` 的 wire 输入校验。 */
export const PrototypeCommitStagedInputSchema = PrototypeScopeInputSchema.extend({
  applyRequirementDiff: z.boolean().optional(),
  requirementAmendMode: z.enum(['patch', 'amend']).optional(),
}).strict()

/** `restoreSnapshot` 的 wire 输入校验；快照编号必须是不含分隔符的安全形态。 */
export const PrototypeRestoreSnapshotInputSchema = PrototypeScopeInputSchema.extend({
  snapshotId: z.string().regex(/^\d{13}-\d{1,4}$/),
}).strict()

/** `getStaged` 的 wire 输出校验。 */
export const PrototypeStagedViewSchema = z.object({
  staged: StagedPrototypeSchema.nullable(),
  committedHtml: z.string().nullable(),
  hasPendingPortals: z.boolean().optional(),
}).strict()

/** `reassemble` 的 wire 输入校验；缺省 `allowPartial` 按宽松装配处理。 */
export const PrototypeReassembleInputSchema = z.object({
  sessionId: z.string().min(1),
  allowPartial: z.boolean().optional(),
}).strict()

/** 一条装配缺失项的 wire 校验。 */
export const PrototypeAssemblyWarningSchema = z.object({
  code: z.string().min(1),
  message: z.string().min(1),
}).strict()

/** `reassemble` 的 wire 输出校验。 */
export const PrototypeReassembleValueSchema = z.object({
  assembledPortals: z.array(z.enum(['user', 'admin'])),
  chunkCounts: z.object({
    user: z.number().int().min(0),
    admin: z.number().int().min(0),
  }).strict(),
  warnings: z.array(PrototypeAssemblyWarningSchema),
  staged: z.boolean(),
  blocked: z.boolean(),
  reason: z.string().optional(),
}).strict()

/** `commitStaged` 的 wire 输出校验。 */
export const PrototypeCommitResultSchema = z.object({
  committedAt: z.string().min(1),
  snapshotId: z.string().min(1).optional(),
  requirementSync: z.enum(['none', 'patched', 'amended', 'skipped_pending', 'skipped_locked']),
  message: z.string().optional(),
}).strict()

/** `listSnapshots` 的 wire 输出校验。 */
export const PrototypeListSnapshotsValueSchema = z.object({
  snapshots: z.array(PrototypeSnapshotMetaSchema),
}).strict()

/** `restoreSnapshot` 的 wire 输出校验。 */
export const PrototypeRestoreSnapshotValueSchema = z.object({
  restoredAt: z.string().min(1),
  html: z.string(),
}).strict()

/** `getSnapshot` 的 wire 输入校验；快照编号必须是不含分隔符的安全形态。 */
export const PrototypeGetSnapshotInputSchema = PrototypeRestoreSnapshotInputSchema

/** `getSnapshot` 的 wire 输出校验。 */
export const PrototypeGetSnapshotValueSchema = z.object({
  html: z.string(),
}).strict()

/** `syncDesignSystem` 的 wire 输入校验；门户只认三个固定值，四份内容都必须是非空字符串。 */
export const PrototypeSyncDesignSystemInputSchema = z.object({
  sessionId: z.string().min(1),
  portal: z.enum(['default', 'user', 'admin']),
  tokensCss: z.string().min(1),
  baseCss: z.string(),
  designSpec: z.string().min(1),
  manifestJson: z.string().min(1),
}).strict()

/** `syncDesignSystem` 的 wire 输出校验。 */
export const PrototypeSyncDesignSystemValueSchema = z.object({
  dir: z.string().min(1),
  files: z.array(z.string().min(1)),
}).strict()
