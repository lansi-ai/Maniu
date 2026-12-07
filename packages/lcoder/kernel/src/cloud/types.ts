/**
 * LCoder 云端的数据面：跨 Host/Client 的公开形状。
 *
 * 这里只放能过 JSON round trip 的事实；访问令牌、刷新令牌、密码与验证码
 * 从不出现在任何返回值里。错误统一带 `code`，界面按码分支，不解析 `message`。
 */
import type { JsonValue } from '@deepseek-ai/dsh-util-values'

/** 用户令牌对应的 provider 路由。 */
export const CLOUD_USER_ROUTE = 'lcoder-cloud'

/** 匿名令牌对应的 provider 路由。 */
export const CLOUD_GUEST_ROUTE = 'lcoder-cloud-guest'

/**
 * 云端没有已发布模型时的旧别名。
 *
 * 只作为内核与云端旧接口的回退常量；客户端不得用它填充模型选择列表。
 */
export const CLOUD_MODEL = 'deepseek-flash'

/** 云端一条已发布且启用的模型；展示名与容量都来自嵌套的 `lcoder` 元数据。 */
export interface CloudModel {
  /** `POST /v1/chat/completions` 接受的模型 id。 */
  readonly id: string
  /** 选择器展示名；云端未配置或为空时等于 `id`。 */
  readonly displayName: string
  /**
   * 云端下发的上下文窗口（token）；未下发或不是正整数时缺省，由调用方回退默认。
   *
   * 真实契约放在 `lcoder.contextWindow`，顶层 `contextWindow` / `context_window` 只作兼容。
   */
  readonly contextWindow?: number
  /**
   * 云端下发的输出上限（token）；未下发或不是正整数时缺省，由调用方回退默认。
   *
   * 真实契约放在 `lcoder.maxOutputTokens`，顶层 `maxTokens` / `max_tokens` 只作兼容。
   */
  readonly maxTokens?: number
  /**
   * 云端声明的可选思考等级与网关拼写；结构对齐 `llm-pi-ai` 的 `reasoningEfforts`。
   *
   * 云端既可能返回等级名数组（如 `["minimal","low","high"]`，按同名映射成拼写），
   * 也可能返回 `{ low: "low" }` 形式的对象；非法等级、非字符串拼写与空串一律丢弃。
   * `off` 允许为 `null`，表示不发参数即关闭思考。
   */
  readonly reasoningEfforts?: CloudReasoningEfforts
}

/** 一个思考等级；与 `llm-pi-ai` 的 thinking level 同名。 */
export type CloudReasoningLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

/** 一个思考等级在网关里的拼写；`off` 的值可以是 `null`（不发参数）。 */
export type CloudReasoningEfforts = Readonly<Partial<Record<CloudReasoningLevel, string | null>>>

/** `GET /v1/models` 的结果；空数组表示云端没有已发布模型。 */
export interface CloudModels {
  readonly models: readonly CloudModel[]
}

/** 云端凭据存储里的四条引用名。 */
export const CLOUD_ACCESS_REF = 'LCODER_CLOUD_ACCESS_TOKEN'
export const CLOUD_REFRESH_REF = 'LCODER_CLOUD_REFRESH_TOKEN'
export const CLOUD_GUEST_REF = 'LCODER_CLOUD_GUEST_TOKEN'

/** 云端与错误映射里的错误码；新增码走默认分支，不崩。 */
export interface CloudErrorInfo {
  /** 云端 `error.code`，或客户端侧补的 `offline` / `needs_login` / `guest_missing`。 */
  readonly code: string
  /** 面向人的一句话；不含令牌、手机号明文与上游原文。 */
  readonly message: string
  /** 服务端请求号；只用于诊断展示。 */
  readonly requestId?: string
  /** 429/402 的 Retry-After 秒数。 */
  readonly retryAfterSeconds?: number
  /** HTTP 状态码；网络失败时缺省。 */
  readonly status?: number
}

/** 一次云端调用的结果：业务失败也走 `ok: false`，不抛到界面。 */
export type CloudResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: CloudErrorInfo }

/** 额度摘要（微美元）。 */
export interface CloudQuota {
  readonly grantedMicroUsd: number
  readonly reservedMicroUsd: number
  readonly spentMicroUsd: number
  readonly availableMicroUsd: number
  readonly currency: string
  readonly updatedAt?: string
}

/** 登录用户的展示资料；不含令牌。 */
export interface CloudUser {
  readonly id: string
  readonly displayName: string | null
  readonly phoneMasked: string | null
  readonly status: string
  /** 仅作界面显隐提示；写接口仍由服务端独立鉴权。 */
  readonly canManageOfficialResources?: boolean
  readonly createdAt?: string
  readonly lastLoginAt?: string | null
}

/** 官方资源种类。 */
export type CloudResourceKind =
  | 'design-system'
  | 'page-pattern'
  | 'prototype-template'
  | 'project-starter'

/** 资源作用域；本期只开放 official。 */
export type CloudResourceScope = 'official' | 'user'

/** 资源生命周期：草稿、已上线、已下架。 */
export type CloudResourceStatus = 'draft' | 'published' | 'archived'

/** 列表与详情共用的轻量元数据；值必须能 JSON round trip。 */
export type CloudResourceManifest = Readonly<Record<string, JsonValue>>

/** 小资源正文；大资源走对象存储。 */
export type CloudResourcePayload = Readonly<Record<string, JsonValue>>

/** 列表中的一条官方资源。 */
export interface CloudResourceSummary {
  readonly id: string
  readonly slug: string
  readonly kind: CloudResourceKind
  readonly scope: CloudResourceScope
  readonly status: CloudResourceStatus
  readonly name: string
  readonly category: string
  readonly summary: string
  /** 模板与全栈项目必填。 */
  readonly portal?: 'dual' | 'mobile' | 'desktop'
  readonly manifest: CloudResourceManifest
  readonly revision: number
  readonly minClientVersion?: string
  readonly updatedAt: string
  /**
   * 本机已安装（已下载并校验落盘）的 revision，不是云端字段。
   *
   * `null` 与缺省都表示本机尚未获取该资源；`revision` 仍是云端版本。
   * 由内核在列表返回前补齐，客户端不要写回云端。
   */
  readonly installedRevision?: number | null
}

/** 单条完整资源；大资源附短期下载地址与完整性字段。 */
export interface CloudResourceDetail extends CloudResourceSummary {
  readonly payload?: CloudResourcePayload
  readonly payloadUrl?: string
  readonly payloadSha256?: string
  readonly payloadBytes?: number
}

/** 新建官方资源。 */
export interface CloudResourceCreateInput {
  readonly slug: string
  readonly kind: CloudResourceKind
  /** 缺省为 draft；发布走更新。 */
  readonly status?: CloudResourceStatus
  readonly name: string
  readonly category: string
  readonly summary: string
  readonly portal?: 'dual' | 'mobile' | 'desktop'
  readonly manifest: CloudResourceManifest
  readonly payload?: CloudResourcePayload
  readonly payloadObjectKey?: string
  readonly payloadSha256?: string
  readonly payloadBytes?: number
}

/** 部分更新；`expectedRevision` 不一致时服务端返回 conflict。 */
export interface CloudResourceUpdateInput {
  readonly id: string
  readonly expectedRevision: number
  readonly name?: string
  readonly category?: string
  readonly summary?: string
  readonly portal?: 'dual' | 'mobile' | 'desktop'
  readonly manifest?: CloudResourceManifest
  readonly payload?: CloudResourcePayload
  readonly payloadObjectKey?: string
  readonly payloadSha256?: string
  readonly payloadBytes?: number
  readonly status?: CloudResourceStatus
  /**
   * 仅内核使用，不发给云端：遇 `conflict` 时取云端最新 revision，其余字段不变地重试一次。
   *
   * 只在管理员明确选择「覆盖」时为 true；缺省保持 409 原样失败。
   */
  readonly forceOverwrite?: boolean | undefined
}

/** 大资源直传申请；服务端签发短期单对象 PUT。 */
export interface CloudResourceUploadUrlInput {
  readonly id: string
  readonly contentType: 'application/gzip' | 'application/zip'
  readonly contentLength: number
  readonly sha256: string
}

/** 预签名直传结果。 */
export interface CloudResourceUploadUrlValue {
  readonly uploadUrl: string
  readonly objectKey: string
  readonly expiresInSeconds: number
}

/** 资源列表查询。 */
export interface CloudResourceListInput {
  readonly kind?: CloudResourceKind
  /** 仅管理员生效；普通账号与匿名请求由服务端强制忽略。 */
  readonly includeDrafts?: boolean
  /** 跳过本地缓存直接取云端。 */
  readonly forceRefresh?: boolean
}

/** 资源列表结果；`fromCache` 表示本次没有拿到云端新列表。 */
export interface CloudResourceListValue {
  readonly items: readonly CloudResourceSummary[]
  readonly fromCache: boolean
  readonly etag: string | null
  readonly updatedAt?: string
}

/** 单条资源查询。 */
export interface CloudResourceDetailInput {
  readonly id: string
  /**
   * 缺省只读本机已安装副本，不发任何请求。
   *
   * 用户点「升级 / 获取」时为 true：请求云端正文，`project-starter` 还会下载并校验归档。
   */
  readonly forceRefresh?: boolean | undefined
}

/** 单条资源结果；`fromCache` 为 true 表示详情来自本机已安装副本。 */
export interface CloudResourceDetailValue {
  readonly detail: CloudResourceDetail
  readonly fromCache: boolean
}

/** 删除草稿的结果。 */
export interface CloudResourceDeleteValue {
  readonly id: string
  readonly deleted: boolean
}

/** 删除资源输入。 */
export interface CloudResourceDeleteInput {
  readonly id: string
}

/** 从已缓存云端项目模板释放项目。 */
export interface CloudReleaseProjectStarterInput {
  readonly id: string
  readonly projectName: string
  readonly targetDir: string
  readonly customNote?: string
}

/** 把本机全栈项目发布为官方 starter 的输入。 */
export interface CloudPublishProjectStarterInput {
  readonly workspacePath: string
  readonly name: string
  readonly category: string
  readonly summary: string
  readonly portal: 'dual' | 'mobile' | 'desktop'
  readonly libraryId?: string
  readonly modules?: readonly string[]
  readonly designGuide?: string
  readonly slug?: string
  /** 已有资源 id 时走更新；缺省新建草稿。 */
  readonly id?: string
  readonly expectedRevision?: number
  /** 上传完成后的状态；缺省 published。 */
  readonly status?: CloudResourceStatus
  /**
   * 仅内核使用，不发给云端：带 id 的更新遇 `conflict` 时取最新 revision 重试一次。
   *
   * 新建（无 id）没有版本冲突可覆盖，该字段不生效。
   */
  readonly forceOverwrite?: boolean | undefined
}

/** 发布完成后的资源摘要与最终状态。 */
export interface CloudPublishProjectStarterValue {
  readonly resource: CloudResourceSummary
  readonly status: CloudResourceStatus
}

/** 云端判定 token 预估不可用的原因；界面按这个分支。 */
export type CloudEstimateReason =
  | 'no_effective_price'
  | 'zero_unit_price'
  | 'zero_balance'
  | 'estimate_overflow'

/** 折算用的价格快照；单位是微美元/百万 token，只读展示。 */
export interface CloudTokenPrice {
  readonly inputMicroUsdPerMtok: number
  readonly cachedInputMicroUsdPerMtok: number
  readonly outputMicroUsdPerMtok: number
}

/**
 * 云端按余额折算的 token 预估；桌面只渲染，不做任何单价换算。
 *
 * `available` 为 false 时 `lowerBoundTokens` / `upperBoundTokens` 为 0，
 * 界面必须显示「不可用」，不能把 0 显示成预估结果。
 */
export interface CloudTokenEstimate {
  readonly available: boolean
  readonly unavailableReason: CloudEstimateReason | null
  readonly model: string
  readonly availableMicroUsd: number
  readonly lowerBoundTokens: number
  readonly upperBoundTokens: number
  /** 云端固定输入输出占比，例如 `8:2`。 */
  readonly inputOutputRatio: string
  readonly price: CloudTokenPrice | null
}

/** 一条用量流水。 */
export interface CloudUsageItem {
  readonly requestId: string
  readonly source: 'user' | 'guest'
  readonly model: string
  readonly promptTokens: number
  readonly cachedTokens: number
  readonly completionTokens: number
  readonly costMicroUsd: number
  readonly absorbedMicroUsd?: number
  readonly status: 'reserved' | 'settled' | 'released' | 'failed'
  readonly createdAt: string
}

/** 一页用量流水；`nextCursor` 为空表示到底了。 */
export interface CloudUsagePage {
  readonly items: readonly CloudUsageItem[]
  readonly nextCursor: string | null
}

/** `/v1/me/usage` 的查询参数。 */
export interface CloudUsageQuery {
  /** 1–100；默认 20。 */
  readonly limit?: number
  readonly cursor?: string
  readonly from?: string
  readonly to?: string
  readonly modelId?: string
}

/** 匿名授权的上限。 */
export interface CloudGuestLimits {
  readonly maxRequests: number
  readonly maxCostMicroUsd: number
  readonly dailyGrantLimit: number
}

/** 匿名授权的当前状态；服务端是唯一事实来源。 */
export interface CloudGuestView {
  readonly grantDate: string
  readonly expiresAt: string
  readonly remainingRequests: number
  readonly remainingCostMicroUsd: number
  readonly limits: CloudGuestLimits
  readonly model: string
  readonly scope: string
  readonly revoked: boolean
  /** 匿名授权的 token 预估；服务端没给时为 null。 */
  readonly estimate: CloudTokenEstimate | null
}

/** 顶栏与门禁需要的完整登录状态。 */
export interface CloudState {
  readonly signedIn: boolean
  readonly needsLogin: boolean
  readonly user: CloudUser | null
  readonly quota: CloudQuota | null
  /** 登录账号的 token 预估；未登录或服务端没给时为 null。 */
  readonly estimate: CloudTokenEstimate | null
  readonly guest: CloudGuestView | null
  /** 本地还留着匿名令牌，但服务端已判过期。 */
  readonly guestExpired: boolean
  /** 最近一次后台刷新失败的原因；成功时清空。 */
  readonly lastError: CloudErrorInfo | null
}

/** 登录/刷新成功后的公开结果。 */
export interface CloudAuthValue {
  readonly user: CloudUser
  readonly quota: CloudQuota
  readonly expiresIn: number
}

/** 发送验证码的结果。 */
export interface CloudSmsValue {
  readonly requestId: string
  readonly resendAfterSeconds: number
  readonly expiresInSeconds: number
}

/** 无返回值操作的成功形状。 */
export interface CloudOkValue {
  readonly ok: boolean
}

/** 发送验证码的入参。 */
export interface CloudSendSmsInput {
  readonly phone: string
  readonly purpose: 'register' | 'login'
  readonly captchaToken?: string
}

/** 注册入参；密码至少 10 位，由界面与服务端共同校验。 */
export interface CloudRegisterInput {
  readonly phone: string
  readonly code: string
  readonly password: string
  readonly displayName?: string
}

/** 验证码登录入参。 */
export interface CloudLoginSmsInput {
  readonly phone: string
  readonly code: string
}

/** 密码登录入参。 */
export interface CloudLoginPasswordInput {
  readonly phone: string
  readonly password: string
}

/** 领取匿名立项的入参；设备指纹由宿主生成，界面不感知。 */
export interface CloudGuestClaimInput {
  readonly clientVersion?: string
  readonly captchaToken?: string
}

/** 切换会话模型路由的入参。 */
export interface CloudRouteInput {
  readonly sessionId: string
  readonly mode: 'user' | 'guest'
}

/** 人才库的两级作用域。 */
export type CloudTalentScope = 'global' | 'project'

/** 人才保存者：人还是项目 agent。 */
export type CloudTalentCreatedBy = 'user' | 'ai'

/** 人才引用的一行本机插件。 */
export interface CloudTalentPlugin {
  readonly name: string
  readonly config?: Readonly<Record<string, JsonValue>>
}

/** 人才默认模型。 */
export interface CloudTalentModel {
  readonly provider: string
  readonly modelId: string
}

/** 人才单会话预算，单位微美元与请求数。 */
export interface CloudTalentBudget {
  readonly maxCostMicroUsd?: number
  readonly maxRequestsPerSession?: number
}

/** 云端版本化人才配置；结构校验在云端与服务端宿主各做一次。 */
export interface CloudTalentConfig {
  readonly version: number
  readonly basePreset?: string
  readonly persona?: string
  readonly plugins?: readonly CloudTalentPlugin[]
  readonly tools?: readonly string[]
  readonly model?: CloudTalentModel
  readonly budget?: CloudTalentBudget
}

/** 一条云端人才及其当前账号的权限。 */
export interface CloudTalent {
  readonly id: string
  readonly scope: CloudTalentScope
  readonly projectId: string | null
  readonly ownerUserId: string
  readonly createdBy: CloudTalentCreatedBy
  readonly name: string
  readonly description: string
  readonly config: CloudTalentConfig
  readonly revision: number
  /** 当前账号能否改删；由云端按创建者与项目 owner 判定。 */
  readonly canManage: boolean
  readonly createdAt: string
  readonly updatedAt: string
}

/** 人才列表。 */
export interface CloudTalents {
  readonly items: readonly CloudTalent[]
}

/** 人才列表查询；全局与项目分两次读。 */
export interface CloudTalentsQuery {
  readonly scope?: CloudTalentScope
  readonly projectId?: string
}

/** 新建人才的入参。 */
export interface CloudCreateTalentInput {
  readonly scope: CloudTalentScope
  readonly projectId?: string
  readonly createdBy?: CloudTalentCreatedBy
  readonly name: string
  readonly description?: string
  readonly config: CloudTalentConfig
}

/** 更新人才的入参；`expectedRevision` 命中才写入。 */
export interface CloudUpdateTalentInput {
  readonly id: string
  readonly name?: string
  readonly description?: string
  readonly config?: CloudTalentConfig
  readonly expectedRevision?: number
}

/** 删除人才的入参。 */
export interface CloudDeleteTalentInput {
  readonly id: string
}

/** 创建或原地覆盖一个临时手机预览的入参；`id` 缺省时云端生成。 */
export interface CloudMobilePreviewInput {
  readonly id?: string
  readonly html: string
  readonly title?: string
  readonly ttlHours?: number
}

/** 临时手机预览的公网地址与当前版本；版本随每次覆盖递增。 */
export interface CloudMobilePreviewValue {
  readonly id: string
  readonly url: string
  readonly version: number
  readonly expiresAt: string
}

/** 删除临时手机预览的入参；短链随即失效。 */
export interface CloudDeleteMobilePreviewInput {
  readonly id: string
}
