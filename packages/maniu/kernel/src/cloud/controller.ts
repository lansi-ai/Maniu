/**
 * 云端的 Remote 控制器：把登录、刷新、登出、匿名领取收成带判别的结果。
 *
 * 所有返回值只含公开资料；令牌、密码与验证码不跨 Remote。业务失败也走
 * `ok: false`，界面按 `error.code` 分支。
 */
import type { Context } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { CloudApiError } from './api.ts'
import type { CloudAuthApi, CloudAuthSession, CloudModelApi, CloudPreviewApi, CloudResourceApi, CloudTalentApi } from './api.ts'
import type { CloudGuestManager } from './guest.ts'
import { applyMobileDeviceShell, cloudSyncScript } from './mobile-preview-html.ts'
import type { CloudModelRouteSync } from './model-sync.ts'
import { cloudErrorInfo, type CloudTokenManager } from './tokens.ts'
import { cloudCatalogScopeKey, packWorkspaceForCloudStarter } from './resources-cache.ts'
import type { CloudResourceCache } from './resources-cache.ts'
import { releaseCloudProjectStarter } from '../project-templates/store.ts'
import type { CreateProjectFromTemplateValue } from '../project-templates/types.ts'
import type {
  CloudAuthValue, CloudCreateTalentInput, CloudDeleteMobilePreviewInput, CloudDeleteTalentInput, CloudErrorInfo,
  CloudGuestClaimInput, CloudGuestView, CloudLoginPasswordInput, CloudLoginSmsInput, CloudMobilePreviewInput,
  CloudMobilePreviewValue, CloudModels, CloudOkValue,
  CloudPublishProjectStarterInput, CloudPublishProjectStarterValue, CloudQuota, CloudRegisterInput,
  CloudResourceCreateInput, CloudResourceDeleteInput, CloudResourceDeleteValue, CloudResourceDetail,
  CloudResourceDetailInput, CloudResourceDetailValue, CloudResourceListInput, CloudResourceListValue,
  CloudReleaseProjectStarterInput, CloudResourceSummary, CloudResourceUpdateInput, CloudResult,
  CloudSendSmsInput, CloudSmsValue, CloudState, CloudTalent, CloudTalents, CloudTalentsQuery,
  CloudUpdateTalentInput, CloudUsagePage, CloudUsageQuery, CloudUser,
} from './types.ts'

/** 把归档字节 PUT 到预签名地址。 */
export type CloudObjectPut = (url: string, body: Buffer, contentType: string) => Promise<void>

/**
 * 默认 PUT 实现：只发一次请求，非 2xx 折成上传失败。
 * @param url - 预签名地址。
 * @param body - 归档字节。
 * @param contentType - 对象类型。
 */
async function putObject(url: string, body: Buffer, contentType: string): Promise<void> {
  let response: Response
  try {
    response = await fetch(url, {
      method: 'PUT',
      headers: { 'content-type': contentType },
      body: new Uint8Array(body),
    })
  } catch {
    throw new CloudApiError({ code: 'upload_failed', message: '上传全栈项目包失败，请检查网络。' })
  }
  if (!response.ok) {
    throw new CloudApiError({
      code: 'upload_failed',
      message: `上传全栈项目包失败（${String(response.status)}）。`,
      status: response.status,
    })
  }
}

/** 控制器依赖；由插件入口装配。 */
export interface CloudControllerDeps {
  readonly api: CloudAuthApi & CloudTalentApi & CloudModelApi & CloudResourceApi & CloudPreviewApi
  readonly tokens: CloudTokenManager
  readonly guest: CloudGuestManager
  readonly fingerprint: () => string | Promise<string>
  /** 官方资源缓存；测试传临时根目录。 */
  readonly cache: CloudResourceCache
  /** 预签名 PUT；缺省用全局 fetch。 */
  readonly putObject?: CloudObjectPut | undefined
  /** 把云端清单同步进宿主模型目录；headless 与测试可缺省。 */
  readonly syncModels?: CloudModelRouteSync | undefined
}

/** 把登录会话折成公开结果。 */
function authOf(session: CloudAuthSession): CloudAuthValue {
  return {
    user: {
      ...session.user,
      canManageOfficialResources: session.user.canManageOfficialResources === true,
    },
    quota: session.user.quota,
    expiresIn: session.expiresIn,
  }
}

/** 把一次失败折成界面可直接分支的结果。 */
function failureOf(error: unknown): { readonly ok: false; readonly error: CloudErrorInfo } {
  return { ok: false, error: cloudErrorInfo(error) }
}

/** 这些失败说明网络或登录态不可用，读取类接口可以回退本地缓存。 */
function canFallbackToCache(code: string): boolean {
  return code === 'offline'
    || code === 'needs_login'
    || code === 'token_expired'
    || code === 'unauthorized'
    || code === 'guest_missing'
    || code === 'guest_expired'
}

/** 只有服务端判定的版本冲突（409 `conflict`）允许强制覆盖重试。 */
function isVersionConflict(error: unknown): boolean {
  return error instanceof CloudApiError && error.info.code === 'conflict'
}

/** 从名称生成稳定 slug；全中文名回退时间戳。 */
function starterSlug(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '')
  return slug === '' ? `starter-${Date.now().toString(36)}` : slug
}

/** 云端 Remote 服务。 */
export class CloudController extends TypertRemoteService {
  /**
   * @param ctx - 宿主上下文。
   * @param deps - HTTP 面、令牌管理与匿名授权。
   */
  constructor(ctx: Context, private readonly deps: CloudControllerDeps) {
    super(ctx, 'lcoderCloud', { namespace: 'lcoderCloud' })
  }

  /**
   * 读完整登录状态：用户、额度、匿名剩余量与最近错误。
   * @returns 顶栏与门禁需要的状态。
   */
  @Remote
  async state(): Promise<CloudResult<CloudState>> {
    const auth = await this.deps.tokens.state()
    const guest = await this.deps.guest.snapshot()
    return {
      ok: true,
      value: {
        ...auth,
        guest: guest.guest,
        guestExpired: guest.expired,
        lastError: auth.lastError ?? guest.lastError,
      },
    }
  }

  /**
   * 发送短信验证码。
   * @param input - 手机号与用途。
   * @returns 重发倒计时与有效期。
   */
  @Remote
  async sendSms(input: CloudSendSmsInput): Promise<CloudResult<CloudSmsValue>> {
    try {
      return { ok: true, value: await this.deps.api.sendSms(input) }
    } catch (error: unknown) {
      return failureOf(error)
    }
  }

  /**
   * 注册并登录。
   * @param input - 手机号、验证码、密码与展示名。
   * @returns 登录资料。
   */
  @Remote
  async register(input: CloudRegisterInput): Promise<CloudResult<CloudAuthValue>> {
    return this.loginWith(token => this.deps.api.register(input, token))
  }

  /**
   * 验证码登录。
   * @param input - 手机号与验证码。
   * @returns 登录资料。
   */
  @Remote
  async loginSms(input: CloudLoginSmsInput): Promise<CloudResult<CloudAuthValue>> {
    return this.loginWith(token => this.deps.api.loginSms(input, token))
  }

  /**
   * 密码登录。
   * @param input - 手机号与密码。
   * @returns 登录资料。
   */
  @Remote
  async loginPassword(input: CloudLoginPasswordInput): Promise<CloudResult<CloudAuthValue>> {
    return this.loginWith(token => this.deps.api.loginPassword(input, token))
  }

  /**
   * 强制刷新访问令牌；每次成功都会轮换刷新令牌。
   * @returns 刷新后的登录资料。
   */
  @Remote
  async refresh(): Promise<CloudResult<CloudAuthValue>> {
    try {
      return { ok: true, value: await this.deps.tokens.refreshNow() }
    } catch (error: unknown) {
      return failureOf(error)
    }
  }

  /**
   * 重新读当前用户与额度。
   * @returns 登录资料。
   */
  @Remote
  async me(): Promise<CloudResult<CloudAuthValue>> {
    try {
      return { ok: true, value: await this.deps.tokens.me() }
    } catch (error: unknown) {
      return failureOf(error)
    }
  }

  /**
   * 读云端已发布且启用的模型列表；整份列表按云端顺序返回。
   *
   * 拿到非空清单后先同步宿主 `llm-pi-ai` 的 `lcoder-cloud` 目录，再返回：
   * 设置页刚看见的新模型，本次会话就能选中。同步失败不影响本结果。
   * @returns 可选模型；空数组表示云端暂无可用模型。
   */
  @Remote
  async models(): Promise<CloudResult<CloudModels>> {
    try {
      const value = await this.deps.tokens.authenticated(token => this.deps.api.models(token))
      if (value.models.length > 0 && this.deps.syncModels !== undefined) {
        try {
          await this.deps.syncModels.sync(value.models)
        } catch (error: unknown) {
          // 目录同步是旁路：写不进去也不能让界面失去模型列表。
          this.ctx.logger.warn('lcoder-cloud: 模型目录同步失败（%s）', cloudErrorInfo(error).message)
        }
      }
      return { ok: true, value }
    } catch (error: unknown) {
      return failureOf(error)
    }
  }

  /**
   * 读一页用量流水；下一页游标原样交给界面。
   * @param query - 分页与筛选参数。
   * @returns 流水与下一页游标。
   */
  @Remote
  async usage(query: CloudUsageQuery): Promise<CloudResult<CloudUsagePage>> {
    try {
      return { ok: true, value: await this.deps.tokens.usage(query) }
    } catch (error: unknown) {
      return failureOf(error)
    }
  }

  /**
   * 上传手机预览：先套真机外壳并注入轮询脚本，再按同一 id 原地覆盖。
   * @param input - HTML、可选预览 id、标题与有效期。
   * @returns 公网短链与递增后的版本。
   */
  @Remote
  async upsertMobilePreview(input: CloudMobilePreviewInput): Promise<CloudResult<CloudMobilePreviewValue>> {
    try {
      const html = applyMobileDeviceShell(input.html, { syncScript: cloudSyncScript() })
      const value = await this.deps.tokens.authenticated(token =>
        this.deps.api.upsertMobilePreview(token, { ...input, html }))
      return { ok: true, value }
    } catch (error: unknown) {
      return failureOf(error)
    }
  }

  /**
   * 删除临时预览，短链立即失效。
   * @param input - 预览 id。
   * @returns 删除回执。
   */
  @Remote
  async deleteMobilePreview(input: CloudDeleteMobilePreviewInput): Promise<CloudResult<CloudOkValue>> {
    try {
      await this.deps.tokens.authenticated(token => this.deps.api.deleteMobilePreview(token, input))
      return { ok: true, value: { ok: true } }
    } catch (error: unknown) {
      return failureOf(error)
    }
  }

  /**
   * 读人才列表；全局与项目分两次查询。
   * @param query - scope 与可选 projectId。
   * @returns 人才列表。
   */
  @Remote
  async talents(query: CloudTalentsQuery): Promise<CloudResult<CloudTalents>> {
    try {
      return { ok: true, value: await this.deps.tokens.authenticated(token => this.deps.api.talents(token, query)) }
    } catch (error: unknown) {
      return failureOf(error)
    }
  }

  /**
   * 新建人才。
   * @param input - 作用域、名称与版本化配置。
   * @returns 云端落库后的人才。
   */
  @Remote
  async createTalent(input: CloudCreateTalentInput): Promise<CloudResult<CloudTalent>> {
    try {
      return { ok: true, value: await this.deps.tokens.authenticated(token => this.deps.api.createTalent(token, input)) }
    } catch (error: unknown) {
      return failureOf(error)
    }
  }

  /**
   * 更新人才；`expectedRevision` 与云端不一致时返回 conflict。
   * @param input - 人才 id 与要改的字段。
   * @returns 更新后的人才。
   */
  @Remote
  async updateTalent(input: CloudUpdateTalentInput): Promise<CloudResult<CloudTalent>> {
    try {
      return { ok: true, value: await this.deps.tokens.authenticated(token => this.deps.api.updateTalent(token, input)) }
    } catch (error: unknown) {
      return failureOf(error)
    }
  }

  /**
   * 删除人才；权限由云端判定。
   * @param input - 人才 id。
   * @returns 成功标记。
   */
  @Remote
  async deleteTalent(input: CloudDeleteTalentInput): Promise<CloudResult<CloudOkValue>> {
    try {
      await this.deps.tokens.authenticated(token => this.deps.api.deleteTalent(token, input.id))
      return { ok: true, value: { ok: true } }
    } catch (error: unknown) {
      return failureOf(error)
    }
  }

  /**
   * 拉取官方资源目录；只比对轻量目录版本，不下载正文。
   *
   * 304 与离线都回退同口径的缓存桶。返回前给每条资源补本机已安装版本
   * `installedRevision`，云端 `revision` 原样保留。
   * @param input - kind、草稿开关与强制刷新。
   * @returns 资源列表与来源标记。
   */
  @Remote
  async resources(input: CloudResourceListInput): Promise<CloudResult<CloudResourceListValue>> {
    const scopeKey = cloudCatalogScopeKey(input)
    const cached = this.deps.cache.readCatalog(scopeKey)
    try {
      const token = await this.resourceToken()
      const etag = input.forceRefresh === true ? undefined : cached?.etag ?? undefined
      let response = await this.deps.api.listResources(token, input, etag)
      if (response.notModified) {
        if (cached === null) response = await this.deps.api.listResources(token, input)
        else {
          return {
            ok: true,
            value: {
              items: this.withInstalledRevision(cached.items),
              fromCache: true,
              etag: response.etag ?? cached.etag,
              updatedAt: cached.updatedAt,
            },
          }
        }
      }
      const next = this.deps.cache.writeCatalog(scopeKey, response.etag, response.items)
      return {
        ok: true,
        value: {
          items: this.withInstalledRevision(response.items),
          fromCache: false,
          etag: response.etag,
          updatedAt: next.updatedAt,
        },
      }
    } catch (error: unknown) {
      const code = cloudErrorInfo(error).code
      if (cached !== null && canFallbackToCache(code)) {
        return {
          ok: true,
          value: {
            items: this.withInstalledRevision(cached.items),
            fromCache: true,
            etag: cached.etag,
            updatedAt: cached.updatedAt,
          },
        }
      }
      return failureOf(error)
    }
  }

  /**
   * 给列表项补本机已安装版本；云端 revision 不变。
   * @param items - 云端或缓存的资源摘要。
   * @returns 带 `installedRevision` 的新数组。
   */
  private withInstalledRevision(items: readonly CloudResourceSummary[]): readonly CloudResourceSummary[] {
    return items.map(item => ({
      ...item,
      installedRevision: this.deps.cache.installedRevisionOf(item.id, item.kind),
    }))
  }

  /**
   * 读单条资源详情。
   *
   * 缺省只读本机缓存，0 次网络请求；只有 `forceRefresh` 为 true（用户点「升级 / 获取」）
   * 才请求云端正文并覆盖本机已安装版本，`project-starter` 同时下载并校验归档。
   * 下载失败时不改动本机已有版本；云端缺归档字段时按 `missing_package` 失败。
   * @param input - 资源 id 与是否联网下载。
   * @returns 详情与来源标记；本机没有副本时返回 `not_installed`。
   */
  @Remote
  async resourceDetail(input: CloudResourceDetailInput): Promise<CloudResult<CloudResourceDetailValue>> {
    if (input.forceRefresh !== true) {
      const cached = this.deps.cache.readDetail(input.id)
      if (cached === null) {
        return failureOf(new CloudApiError({ code: 'not_installed', message: '本机尚未下载此云端资源' }))
      }
      return { ok: true, value: { detail: cached, fromCache: true } }
    }
    try {
      const detail = await this.deps.api.getResource(await this.resourceToken(), input.id)
      if (detail.kind === 'project-starter') {
        if (detail.payloadUrl === undefined || detail.payloadSha256 === undefined
          || detail.payloadBytes === undefined) {
          // 云端建了模板却没传归档：不能静默当成功，否则本机只有正文没有包。
          throw new CloudApiError({
            code: 'missing_package',
            message: '云端项目模板尚未上传归档包，无法下载安装。',
          })
        }
        // 先落归档再写正文：下载失败时 writeDetail 的清理不会波及本机已有版本。
        await this.deps.cache.downloadPackage(detail)
      }
      this.deps.cache.writeDetail(detail)
      return { ok: true, value: { detail, fromCache: false } }
    } catch (error: unknown) {
      return failureOf(error)
    }
  }

  /**
   * 新建官方资源。
   * @param input - 资源字段。
   * @returns 落库后的详情。
   */
  @Remote
  async createResource(input: CloudResourceCreateInput): Promise<CloudResult<CloudResourceDetail>> {
    try {
      const detail = await this.deps.tokens.authenticated(token => this.deps.api.createResource(token, input))
      this.remember(detail)
      return { ok: true, value: detail }
    } catch (error: unknown) {
      return failureOf(error)
    }
  }

  /**
   * 更新官方资源；`expectedRevision` 不一致时返回 conflict。
   *
   * `forceOverwrite` 为 true 时，仅对版本冲突取云端最新 revision 重试一次，
   * 其余字段保持不变；其它失败原样返回。
   * @param input - 资源 id、期望版本与要改的字段。
   * @returns 更新后的详情。
   */
  @Remote
  async updateResource(input: CloudResourceUpdateInput): Promise<CloudResult<CloudResourceDetail>> {
    try {
      const detail = await this.deps.tokens.authenticated(token => this.deps.api.updateResource(token, input))
      this.remember(detail)
      return { ok: true, value: detail }
    } catch (error: unknown) {
      if (input.forceOverwrite !== true || !isVersionConflict(error)) return failureOf(error)
      try {
        const detail = await this.deps.tokens.authenticated(async (token) => {
          const latest = await this.deps.api.getResource(token, input.id)
          return this.deps.api.updateResource(token, { ...input, expectedRevision: latest.revision })
        })
        this.remember(detail)
        return { ok: true, value: detail }
      } catch (retryError: unknown) {
        return failureOf(retryError)
      }
    }
  }

  /**
   * 删除草稿资源。
   * @param input - 资源 id。
   * @returns 删除标记。
   */
  @Remote
  async deleteResource(input: CloudResourceDeleteInput): Promise<CloudResult<CloudResourceDeleteValue>> {
    try {
      await this.deps.tokens.authenticated(token => this.deps.api.deleteResource(token, input.id))
      this.deps.cache.removeResource(input.id)
      this.deps.cache.removeCatalogItem(input.id)
      return { ok: true, value: { id: input.id, deleted: true } }
    } catch (error: unknown) {
      return failureOf(error)
    }
  }

  /**
   * 从本地缓存释放云端全栈项目模板到空目标目录。
   *
   * 只接受已下载并通过 SHA-256 校验的归档；缓存缺失时提示先刷新云端资源。
   * @param input - 资源 id、项目名与目标目录。
   * @returns 已写入文件与关键路径。
   */
  @Remote
  async releaseProjectStarter(input: CloudReleaseProjectStarterInput): Promise<CloudResult<CreateProjectFromTemplateValue>> {
    try {
      const detail = this.deps.cache.readDetail(input.id)
      if (detail === null || detail.kind !== 'project-starter') {
        throw new CloudApiError({ code: 'not_cached', message: '云端项目模板还没有下载到本机，请先刷新云端资源。' })
      }
      const starter = this.deps.cache.readPackage(input.id)
        ?? (detail.payloadUrl === undefined
          ? null
          : await this.deps.cache.downloadPackage(detail))
      if (starter === null) {
        throw new CloudApiError({ code: 'not_cached', message: '云端项目模板安装包缺失或不完整，请重新下载。' })
      }
      const libraryId = detail.manifest['libraryId']
      return {
        ok: true,
        value: await releaseCloudProjectStarter({
          archivePath: starter.path,
          archiveSha256: starter.sha256,
          starterId: detail.slug,
          starterName: detail.name,
          projectName: input.projectName,
          targetDir: input.targetDir,
          ...(typeof libraryId === 'string' ? { libraryId } : {}),
          ...(input.customNote === undefined ? {} : { customNote: input.customNote }),
        }),
      }
    } catch (error: unknown) {
      if (error instanceof CloudApiError) return failureOf(error)
      return failureOf(new CloudApiError({
        code: 'release_failed',
        message: error instanceof Error ? error.message : String(error),
      }))
    }
  }

  /**
   * 脱敏打包本机项目并发布为官方 project-starter。
   *
   * 未提供 id 时先建草稿；拿到 id 后申请直传地址、PUT 归档，再按
   * `expectedRevision` 绑定 `objectKey`、SHA-256 与字节数，并把状态切到目标状态。
   *
   * 带 id 且 `forceOverwrite` 为 true 时，更新遇版本冲突会取最新 revision 重试一次；
   * 上传地址只按 id、长度与摘要签发，不绑定 revision，因此不需要重新申请或重传。
   * @param input - 工作区、展示元数据与可选已有资源 id。
   * @returns 资源摘要与最终状态。
   */
  @Remote
  async publishProjectStarter(
    input: CloudPublishProjectStarterInput,
  ): Promise<CloudResult<CloudPublishProjectStarterValue>> {
    try {
      const packageValue = await packWorkspaceForCloudStarter(input.workspacePath)
      const token = await this.deps.tokens.ensureFresh()
      let detail: CloudResourceDetail
      if (input.id === undefined) {
        detail = await this.deps.api.createResource(token, {
          slug: input.slug ?? starterSlug(input.name),
          kind: 'project-starter',
          status: 'draft',
          name: input.name,
          category: input.category,
          summary: input.summary,
          portal: input.portal,
          manifest: {
            ...(input.libraryId === undefined ? {} : { libraryId: input.libraryId }),
            modules: [...(input.modules ?? [])],
            ...(input.designGuide === undefined ? {} : { designGuide: input.designGuide }),
          },
          payload: {},
        })
      } else {
        detail = await this.deps.api.getResource(token, input.id)
      }
      const upload = await this.deps.api.requestResourceUploadUrl(token, {
        id: detail.id,
        contentType: 'application/gzip',
        contentLength: packageValue.byteLength,
        sha256: packageValue.sha256,
      })
      await (this.deps.putObject ?? putObject)(upload.uploadUrl, packageValue.bytes, 'application/gzip')
      const targetStatus = input.status ?? 'published'
      const update: CloudResourceUpdateInput = {
        id: detail.id,
        expectedRevision: input.expectedRevision ?? detail.revision,
        payloadObjectKey: upload.objectKey,
        payloadSha256: packageValue.sha256,
        payloadBytes: packageValue.byteLength,
        status: targetStatus,
      }
      let updated: CloudResourceDetail
      try {
        updated = await this.deps.api.updateResource(token, update)
      } catch (error: unknown) {
        if (input.id === undefined || input.forceOverwrite !== true || !isVersionConflict(error)) throw error
        const latest = await this.deps.api.getResource(token, detail.id)
        updated = await this.deps.api.updateResource(token, { ...update, expectedRevision: latest.revision })
      }
      this.remember(updated)
      return { ok: true, value: { resource: updated, status: updated.status } }
    } catch (error: unknown) {
      return failureOf(error)
    }
  }

  /** 用用户令牌优先、匿名令牌兜底地读公开资源。 */
  private async resourceToken(): Promise<string | undefined> {
    if (this.deps.tokens.hasRefreshToken()) {
      try {
        return await this.deps.tokens.ensureFresh()
      } catch {
        // 登录态失效时公开资源仍可用匿名令牌读取；真正无权限的请求会返回 401/403。
      }
    }
    return this.deps.guest.currentToken()
  }

  /** 写详情，并更新所有已存在且收得下它的列表桶。 */
  private remember(detail: CloudResourceDetail): void {
    this.deps.cache.writeDetail(detail)
    this.deps.cache.upsertCatalogItem(detail)
  }

  /**
   * 登出并清除本机两个令牌；服务端撤销失败也清本地。
   * @returns 成功标记。
   */
  @Remote
  async logout(): Promise<CloudResult<CloudOkValue>> {
    try {
      await this.deps.tokens.logout()
      return { ok: true, value: { ok: true } }
    } catch (error: unknown) {
      return failureOf(error)
    }
  }

  /**
   * 领取或复用今日匿名立项授权。
   * @param input - 可选客户端版本与人机验证令牌。
   * @returns 服务端承认的授权状态。
   */
  @Remote
  async claimGuest(input: CloudGuestClaimInput): Promise<CloudResult<CloudGuestView>> {
    try {
      return { ok: true, value: await this.deps.guest.claim(input) }
    } catch (error: unknown) {
      return failureOf(error)
    }
  }

  private async loginWith(
    operation: (deviceFingerprint: string) => Promise<CloudAuthSession>,
  ): Promise<CloudResult<CloudAuthValue>> {
    try {
      const session = await operation(await this.deps.fingerprint())
      await this.deps.tokens.login(session)
      return { ok: true, value: authOf(session) }
    } catch (error: unknown) {
      if (error instanceof CloudApiError) return failureOf(error)
      return { ok: false, error: { code: 'internal_error', message: error instanceof Error ? error.message : String(error) } }
    }
  }
}

/** 公开类型只用于生成 Remote 描述；不额外导出令牌形状。 */
export type { CloudQuota, CloudUser }
