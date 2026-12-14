/**
 * 原型宿主 Remote：`prefetch` / `uploadRef` / `clear` / `adopt` / `seedTemplateStage`，
 * 暂存与快照的 `getStaged` / `commitStaged` / `discardStaged` / `listSnapshots` / `getSnapshot`
 * / `restoreSnapshot`，本地一键装配的 `reassemble`，外加设计系统包落盘的 `syncDesignSystem`。
 *
 * `prefetch` 复用宿主已启用的 `ctx.web.fetch()`（web-fetch-http 提供方），
 * 只回结构化样式摘要；其余方法把原型产物写进会话工作区的
 * `.spec/prototypes/<作用域目录>/`，作用域是需求编号、项目级统一活原型的
 * `__project__`，或模板精调的保留目录 `__template__`。模板作用域只读暂存与它
 * 种下的模板页，不能提交、采纳或清除。全部是窄口：Web/Node 不在渲染端出现，
 * 不可信网页原文不回传，也不灌进模型；暂存与快照只经模型工具写暂存，正式版与
 * 需求正文的落盘由宿主按评审状态受控执行。
 *
 * 每个方法都返回裸业务值：typert 的 wire 信封自己包一层 `{ ok, value }`，
 * 方法再包一层就成了双层，界面只剥一层会拿到 `undefined`。失败一律抛
 * `RemoteError`（见 `errors.ts`），由 typert 折成 `{ ok: false, error }`。
 * URL 校验、摘要折取与路径规则都在 `summary.ts` / `paths.ts` / `store.ts`。
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-query'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-web'
import { join } from 'node:path'

import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'

import { assertRequirementId } from '../kernel/requirement-store.js'
import { toRemoteError } from './errors.js'
import { hasAssemblablePortals, reassemblePrototype } from './reassemble.js'
import { isProjectScopeDir, isTemplateScopeDir, PROJECT_SCOPE_DIR, prototypePath, TEMPLATE_SCOPE_DIR } from './paths.js'
import { injectPrototypeRuntimeShell } from './runtime-shell.js'
import { assertFetchableUrl, isHtmlBody, PrototypeError, summarizeHtml } from './summary.js'
import type { StyleSummary } from './summary.js'
import {
  adoptPrototype, clearPrototype, clearTemplateWorkspace, commitStagedPrototype, discardStagedPrototype,
  listSnapshots as listPrototypeSnapshots, readPrototypeHtml, readSnapshotHtml, readStagedPrototype,
  restoreSnapshot as restorePrototypeSnapshot, writeAtomic, writeDesignSystemPack, writePrototypeRef,
  writeTemplateWorkspace,
} from './store.js'
import { splitTemplateHtmlToWorkspace } from './template-workspace.js'
import type {
  PrototypeAdoptInput, PrototypeClearInput, PrototypeCommitStagedInput, PrototypeCommitResult,
  PrototypeGetSnapshotInput, PrototypeGetSnapshotValue,
  PrototypeListSnapshotsValue, PrototypeOkValue, PrototypePrefetchInput, PrototypeReassembleInput,
  PrototypeReassembleValue, PrototypeRefValue,
  PrototypeRestoreSnapshotInput, PrototypeRestoreSnapshotValue, PrototypeScopeInput,
  PrototypeSeedTemplateInput,
  PrototypeStagedView, PrototypeSyncDesignSystemInput, PrototypeSyncDesignSystemValue, PrototypeUploadInput,
} from './types.js'

/** 原型宿主 Remote 服务。 */
export class PrototypeController extends TypertRemoteService {
  /**
   * @param ctx - 宿主上下文。
   */
  constructor(ctx: Context) {
    super(ctx, 'prototype', { namespace: 'prototype' })
  }

  /**
   * 抓一个网页 URL，只回样式摘要。非 HTML 正文没有样式可抽取，按失败处理。
   * @param input - 网页 URL。
   * @returns 结构化摘要。
   * @throws {RemoteError} `PROTOTYPE/INVALID_URL`、`PROTOTYPE/WEB_UNAVAILABLE`、
   * `PROTOTYPE/UNSUPPORTED_CONTENT`，或抓取本身失败折成的 `PROTOTYPE/FAILED`。
   */
  @Remote
  prefetch(input: PrototypePrefetchInput): Promise<StyleSummary> {
    return this.perform(async () => {
      const url = assertFetchableUrl(input.url)
      const web = this.ctx.get('web')
      if (web === undefined) throw new PrototypeError('宿主没有启用网页抓取服务', 'PROTOTYPE/WEB_UNAVAILABLE')
      const result = await web.fetch({ url: url.href })
      if (!isHtmlBody(result.body)) throw new PrototypeError('这个网页不是 HTML，无法抽取样式', 'PROTOTYPE/UNSUPPORTED_CONTENT')
      return summarizeHtml(url.href, result.body.content)
    })
  }

  /**
   * 把一张参考图写进会话工作区的原型 refs 目录。
   * @param input - 会话号、需求编号、文件名与 base64 字节。
   * @returns 规格根相对路径与字节数。
   * @throws {RemoteError} `PROTOTYPE/NO_WORKSPACE`，或文件名、字节不合法折成的 `PROTOTYPE/FAILED`。
   */
  @Remote
  uploadRef(input: PrototypeUploadInput): Promise<PrototypeRefValue> {
    return this.perform(async () => {
      const root = await this.specRootOf(input.sessionId)
      const id = assertRequirementId(input.requirementId.trim())
      return writePrototypeRef(root, id, input.name, input.data)
    })
  }

  /**
   * 把模板预览页种进 `.spec/prototypes/__template__/index.html`，供 Studio 从干净页面开始精调。
   *
   * 每次播种先丢弃旧暂存，保证重新打开模板时看到的就是当前选中的模板页；
   * 多页模板同时拆成 `manifest.json`、`tokens.css` 与 `pages/<pageId>.html`，
   * 之后按页修改只落一页，不必重吐整份 HTML。只写模板保留作用域，不碰任何需求或
   * 项目级正式原型。
   * @param input - 会话号与模板预览 HTML。
   * @returns 成功标记。
   * @throws {RemoteError} `PROTOTYPE/NO_WORKSPACE`，或 HTML 为空、写盘失败折成的 `PROTOTYPE/FAILED`。
   */
  @Remote
  seedTemplateStage(input: PrototypeSeedTemplateInput): Promise<PrototypeOkValue> {
    return this.perform(async () => {
      const root = await this.specRootOf(input.sessionId)
      if (input.html.trim() === '') {
        throw new PrototypeError('模板页面为空，无法在 Studio 中精调', 'PROTOTYPE/FAILED')
      }
      const workspace = splitTemplateHtmlToWorkspace(input.html)
      discardStagedPrototype(root, TEMPLATE_SCOPE_DIR)
      clearTemplateWorkspace(root)
      if (workspace !== null) writeTemplateWorkspace(root, workspace)
      writeAtomic(prototypePath(root, TEMPLATE_SCOPE_DIR, 'index.html'), injectPrototypeRuntimeShell(input.html))
      return { ok: true }
    })
  }

  /**
   * 清除一条需求的原型字段与目录。
   * @param input - 会话号与需求编号。
   * @returns 成功标记。
   * @throws {RemoteError} `PROTOTYPE/NO_WORKSPACE`、`PROTOTYPE/TEMPLATE_SCOPE_READONLY`，
   * 或清除失败折成的 `PROTOTYPE/FAILED`。
   */
  @Remote
  clear(input: PrototypeClearInput): Promise<PrototypeOkValue> {
    return this.perform(async () => {
      const root = await this.specRootOf(input.sessionId)
      this.assertNotTemplateScope(input.requirementId.trim())
      const id = assertRequirementId(input.requirementId.trim())
      clearPrototype(root, id)
      return { ok: true }
    })
  }

  /**
   * 采纳一条需求的原型：在登记上写采纳时刻。
   * @param input - 会话号与需求编号。
   * @returns 成功标记。
   * @throws {RemoteError} `PROTOTYPE/NO_WORKSPACE`、`PROTOTYPE/TEMPLATE_SCOPE_READONLY`，
   * 或登记写入失败折成的 `PROTOTYPE/FAILED`。
   */
  @Remote
  adopt(input: PrototypeAdoptInput): Promise<PrototypeOkValue> {
    return this.perform(async () => {
      const root = await this.specRootOf(input.sessionId)
      this.assertNotTemplateScope(input.requirementId.trim())
      const id = assertRequirementId(input.requirementId.trim())
      adoptPrototype(root, id, new Date().toISOString())
      return { ok: true }
    })
  }

  /**
   * 读暂存原型与当前正式版 HTML；需求编号缺省时读项目级统一活原型，需求自身尚无正式版时回退到项目级正式版。
   * 模板精调作用域只读它自己的 `__template__`，不回退项目级正式版，也不提供项目级装配入口。
   * 两者都为空但磁盘上还有可装配产物时回传 `hasPendingPortals`，供界面提供一键装配。
   * @param input - 会话号与可选需求编号。
   * @returns 暂存视图；没有暂存或没有正式版时对应字段为 null。
   * @throws {RemoteError} `PROTOTYPE/NO_WORKSPACE`，或读取失败折成的 `PROTOTYPE/FAILED`。
   */
  @Remote
  getStaged(input: PrototypeScopeInput): Promise<PrototypeStagedView> {
    return this.perform(async () => {
      const root = await this.specRootOf(input.sessionId)
      const scopeDir = this.scopeDirOf(input.requirementId)
      // 模板精调读的是种下的模板页：既不能回退项目级正式版，也不提供项目级装配入口。
      const isTemplate = isTemplateScopeDir(scopeDir)
      const committedHtml = readPrototypeHtml(root, scopeDir)
        ?? (!isProjectScopeDir(scopeDir) && !isTemplate ? readPrototypeHtml(root, PROJECT_SCOPE_DIR) : undefined)
        ?? null
      const staged = readStagedPrototype(root, scopeDir)
      return {
        staged,
        committedHtml,
        ...(!isTemplate && staged === null && committedHtml === null && hasAssemblablePortals(root)
          ? { hasPendingPortals: true }
          : {}),
      }
    })
  }

  /**
   * 纯本地重新装配已有外壳与分片，不调用模型；默认把缺失项作为提示写入暂存，
   * `allowPartial` 为 false 时缺项不写盘。
   * @param input - 会话号与是否允许部分装配。
   * @returns 参与装配的端、各端分片数、缺失项与暂存结果。
   * @throws {RemoteError} `PROTOTYPE/NOTHING_TO_ASSEMBLE`、`PROTOTYPE/NO_WORKSPACE`，
   * 或装配、校验、写盘失败折成的 `PROTOTYPE/FAILED`。
   */
  @Remote
  reassemble(input: PrototypeReassembleInput): Promise<PrototypeReassembleValue> {
    return this.perform(async () => {
      const root = await this.specRootOf(input.sessionId)
      return reassemblePrototype(root, input.allowPartial !== false)
    })
  }

  /**
   * 提交暂存：归档旧版、写回正式版，并按需求状态受控同步正文。
   * 模板精调作用域没有正式版与需求登记，提交被显式拒绝。
   * @param input - 会话号、可选需求编号与可选的正文回写开关。
   * @returns 提交时刻、归档编号与正文同步结果。
   * @throws {RemoteError} `PROTOTYPE/NO_STAGED`、`PROTOTYPE/REQUIREMENT_BASELINE_CONFLICT`、
   * `PROTOTYPE/TEMPLATE_SCOPE_READONLY`、`PROTOTYPE/NO_WORKSPACE`，或落盘失败折成的 `PROTOTYPE/FAILED`。
   */
  @Remote
  commitStaged(input: PrototypeCommitStagedInput): Promise<PrototypeCommitResult> {
    return this.perform(async () => {
      const root = await this.specRootOf(input.sessionId)
      const scopeDir = this.scopeDirOf(input.requirementId)
      this.assertNotTemplateScope(scopeDir)
      return commitStagedPrototype(root, scopeDir, input)
    })
  }

  /**
   * 丢弃暂存原型；正式版与需求正文不受影响。
   * @param input - 会话号与可选需求编号。
   * @returns 成功标记。
   * @throws {RemoteError} `PROTOTYPE/NO_WORKSPACE`，或删除失败折成的 `PROTOTYPE/FAILED`。
   */
  @Remote
  discardStaged(input: PrototypeScopeInput): Promise<PrototypeOkValue> {
    return this.perform(async () => {
      const root = await this.specRootOf(input.sessionId)
      discardStagedPrototype(root, this.scopeDirOf(input.requirementId))
      return { ok: true }
    })
  }

  /**
   * 列出历史快照，按时间倒序、最多 10 条；需求编号缺省时列项目级作用域。
   * @param input - 会话号与可选需求编号。
   * @returns 快照元数据列表。
   * @throws {RemoteError} `PROTOTYPE/NO_WORKSPACE`，或读取失败折成的 `PROTOTYPE/FAILED`。
   */
  @Remote
  listSnapshots(input: PrototypeScopeInput): Promise<PrototypeListSnapshotsValue> {
    return this.perform(async () => {
      const root = await this.specRootOf(input.sessionId)
      return { snapshots: listPrototypeSnapshots(root, this.scopeDirOf(input.requirementId)) }
    })
  }

  /**
   * 只读读取指定历史快照的 HTML，不改写正式版与任何磁盘状态。
   * @param input - 会话号、可选需求编号与快照编号。
   * @returns 快照 HTML 原文。
   * @throws {RemoteError} `PROTOTYPE/SNAPSHOT_NOT_FOUND`、`PROTOTYPE/NO_WORKSPACE`，
   * 或编号越界折成的 `PROTOTYPE/FAILED`。
   */
  @Remote
  getSnapshot(input: PrototypeGetSnapshotInput): Promise<PrototypeGetSnapshotValue> {
    return this.perform(async () => {
      const root = await this.specRootOf(input.sessionId)
      return { html: readSnapshotHtml(root, this.scopeDirOf(input.requirementId), input.snapshotId) }
    })
  }

  /**
   * 恢复一份历史快照：当前正式版先归档，再把快照写回；需求级作用域同时刷新 YAML 登记。
   * @param input - 会话号、可选需求编号与快照编号。
   * @returns 恢复时刻与恢复后的 HTML。
   * @throws {RemoteError} `PROTOTYPE/SNAPSHOT_NOT_FOUND`、`PROTOTYPE/NO_WORKSPACE`，
   * 或编号越界折成的 `PROTOTYPE/FAILED`。
   */
  @Remote
  restoreSnapshot(input: PrototypeRestoreSnapshotInput): Promise<PrototypeRestoreSnapshotValue> {
    return this.perform(async () => {
      const root = await this.specRootOf(input.sessionId)
      return restorePrototypeSnapshot(root, this.scopeDirOf(input.requirementId), input.snapshotId)
    })
  }

  /**
   * 把界面序列化好的设计系统包落盘到 `.spec/design-system/[<门户>/]`。
   * @param input - 会话号、门户与四份文件内容。
   * @returns 规格根相对目录与已写入文件名。
   * @throws {RemoteError} `PROTOTYPE/NO_WORKSPACE`，或门户不合法、写盘失败折成的 `PROTOTYPE/FAILED`。
   */
  @Remote
  syncDesignSystem(input: PrototypeSyncDesignSystemInput): Promise<PrototypeSyncDesignSystemValue> {
    return this.perform(async () => {
      const root = await this.specRootOf(input.sessionId)
      return writeDesignSystemPack(root, input.portal, {
        'tokens.css': input.tokensCss,
        'base.css': input.baseCss,
        'DESIGN.md': input.designSpec,
        'manifest.json': input.manifestJson,
      })
    })
  }

  /**
   * 跑一段业务分支并把失败统一折成 RemoteError。
   * @param operation - 同步或异步的业务分支。
   * @returns 业务值本身，不再套结果信封。
   * @throws {RemoteError} 分支里的任意抛出物经 `toRemoteError` 转换后的失败。
   */
  private async perform<T>(operation: () => T | Promise<T>): Promise<T> {
    try {
      return await operation()
    } catch (error: unknown) {
      throw toRemoteError(error)
    }
  }

  /**
   * 把可选的需求编号折成原型作用域目录：缺省或空白表示项目级统一活原型，
   * 保留目录名 `__template__` 表示模板精调作用域。
   * @param requirementId - 请求带来的需求编号。
   * @returns 需求编号、项目级目录 `__project__` 或模板目录 `__template__`。
   * @throws 需求编号形态不合法。
   */
  private scopeDirOf(requirementId: string | undefined): string {
    const id = requirementId?.trim() ?? ''
    if (id === '') return PROJECT_SCOPE_DIR
    if (isTemplateScopeDir(id)) return TEMPLATE_SCOPE_DIR
    return assertRequirementId(id)
  }

  /**
   * 模板精调作用域没有正式版、快照与需求登记，提交、采纳与清除对它没有落点。
   * @param scopeDir - 归一后的作用域目录名或原始需求编号。
   * @throws {PrototypeError} `PROTOTYPE/TEMPLATE_SCOPE_READONLY`。
   */
  private assertNotTemplateScope(scopeDir: string): void {
    if (!isTemplateScopeDir(scopeDir)) return
    throw new PrototypeError(
      '模板精调作用域只产出暂存预览，不能提交、采纳或清除；请在 Studio 里「存为官方单页」',
      'PROTOTYPE/TEMPLATE_SCOPE_READONLY',
    )
  }

  /**
   * 从会话号解析规格根；先查内存热会话，未命中时回退查询 `sessionQuery` 冷会话，仍无工作区时显式失败。
   * @param sessionId - 会话号。
   * @returns 规格根绝对路径。
   */
  private async specRootOf(sessionId: SessionId): Promise<string> {
    const hotCwd = this.ctx.get('sessions')?.get(sessionId)?.header.cwd
    if (hotCwd !== undefined && hotCwd !== '') {
      return join(hotCwd, '.spec')
    }
    const sessionQuery = this.ctx.get('sessionQuery')
    if (sessionQuery !== undefined) {
      const records = await sessionQuery.listSessions()
      const coldCwd = records.find(record => record.header.id === sessionId)?.header.cwd
      if (coldCwd !== undefined && coldCwd !== '') {
        return join(coldCwd, '.spec')
      }
    }
    throw new PrototypeError('会话不存在或没有工作区', 'PROTOTYPE/NO_WORKSPACE')
  }
}
