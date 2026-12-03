/**
 * 把云端 `/v1/models` 动态同步进宿主 `llm-pi-ai` 的 `lcoder-cloud` 路由。
 *
 * 设置页直接读云端清单，会话选择却要经过 `llm-pi-ai` 的模型目录；两边不同步时
 * 新模型「看得见、选不了」。这里按云端清单重排目录：同 id 条目沿用本机其余字段，
 * 展示名与云端下发的 contextWindow / maxTokens 以云端为准（未下发才保留本机值）；
 * 云端新增的条目补安全默认。
 * 写目录前先把描述符里求值过的 `baseURL` 物化成字面量，否则 profile 里残留的
 * `!!js` 表达式节点会让整批 `mutate` 被 JSON 克隆拒绝。
 *
 * settings 是可选依赖：headless 或测试没有它时静默跳过。任何失败都不抛回
 * `models()`，只记一条 warn，云端清单本身照常返回。
 */
import type { CloudModel } from './types.ts'

/** `llm-pi-ai` 的配置命名空间。 */
const SETTINGS_NS = 'llm-pi-ai'

/** 慢牛云在 `providers` 里的路由键。 */
const CLOUD_PROVIDER = 'lcoder-cloud'

/** 云端新增模型的安全默认窗口；未知模型宁可从宽，避免过早截断。 */
const DEFAULT_CONTEXT_WINDOW = 128000

/** 云端新增模型的安全默认输出上限。 */
const DEFAULT_MAX_TOKENS = 32768

/** 云端新增模型的默认输入模态。 */
const DEFAULT_INPUT: readonly string[] = ['text', 'image']

/** 一次模型目录同步：由插件装配，控制器只认这个窄面。 */
export interface CloudModelRouteSync {
  sync(models: readonly CloudModel[]): Promise<void>
}

/** settings 描述符里同步需要的字段。 */
export interface CloudSettingsDescriptor {
  /** 插件条目 id（命名空间）。 */
  readonly ns: string
  /** 当前解析值。 */
  readonly value: unknown
  /** 写入时回传的版本号。 */
  readonly revision: number
}

/** 命名空间内的路径编辑；与 settings 服务的 `SettingsPathOp` 对齐。 */
export interface CloudSettingsSetOp {
  readonly op: 'set'
  readonly path: readonly string[]
  readonly value: unknown
}

/**
 * settings 服务的窄面：只声明同步用到的读与写。
 *
 * 真实 `SettingsForms` 结构上满足它（`describe()`、`mutate(ns, ops, expectedRevision)`、
 * `writable` getter）；这里不 import settings 包，避免内核多一条硬依赖。
 */
export interface CloudSettingsForms {
  /** 当前 profile 是否接受写入。 */
  readonly writable: boolean
  /** 读各命名空间的当前值与版本。 */
  describe(): readonly CloudSettingsDescriptor[]
  /** 按路径改命名空间，`expectedRevision` 不一致时由 settings 抛冲突。 */
  mutate(ns: string, ops: readonly CloudSettingsSetOp[], expectedRevision?: number): Promise<void>
}

/** 同步只需要 warn；与 cordis Logger 结构兼容。 */
export interface CloudSyncLogger {
  warn(format: string, ...args: unknown[]): void
}

/** 一条 `llm-pi-ai` 模型条目；字段原样保留，只动 `name`。 */
type ModelEntry = Record<string, unknown>

/** 判断普通数据对象（非数组、非 null、非类实例）。 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto: unknown = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/** 读一层对象成员；非对象按缺失处理。 */
function member(node: unknown, key: string): unknown {
  return isPlainObject(node) && Object.hasOwn(node, key) ? node[key] : undefined
}

/** 稳定序列化：键排序后比较，写入端字段顺序变化不算差异。 */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (isPlainObject(value)) {
    const fields = Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
    return `{${fields.join(',')}}`
  }
  return JSON.stringify(value)
}

/**
 * 按云端清单重排模型目录。
 *
 * 云端顺序优先；同 id 条目保留本机其余字段，展示名与云端下发的容量、思考等级以云端为准；
 * 云端新增条目缺容量时补安全默认。云端没列出的本机条目原样留在末尾——默认模型
 * 可能仍指向它们，静默删除会让会话当场选不到默认模型。
 * @param current - 目录里现有的模型条目。
 * @param models - 云端已发布且启用的模型。
 * @returns 新的模型条目数组；与 `current` 不同源。
 */
export function mergeCloudModels(current: readonly unknown[], models: readonly CloudModel[]): ModelEntry[] {
  const existing = new Map<string, ModelEntry>()
  for (const entry of current) {
    if (!isPlainObject(entry)) continue
    const id = entry.id
    if (typeof id !== 'string' || existing.has(id)) continue
    existing.set(id, entry)
  }
  const seen = new Set<string>()
  const next: ModelEntry[] = []
  for (const model of models) {
    if (seen.has(model.id)) continue
    seen.add(model.id)
    const entry = existing.get(model.id)
    const efforts = model.reasoningEfforts === undefined ? {} : { reasoningEfforts: { ...model.reasoningEfforts } }
    if (entry === undefined) {
      next.push({
        id: model.id,
        name: model.displayName,
        contextWindow: model.contextWindow ?? DEFAULT_CONTEXT_WINDOW,
        maxTokens: model.maxTokens ?? DEFAULT_MAX_TOKENS,
        input: [...DEFAULT_INPUT],
        ...efforts,
      })
      continue
    }
    next.push({
      ...entry,
      name: model.displayName,
      ...model.contextWindow === undefined ? {} : { contextWindow: model.contextWindow },
      ...model.maxTokens === undefined ? {} : { maxTokens: model.maxTokens },
      ...efforts,
    })
  }
  for (const [id, entry] of existing) {
    if (!seen.has(id)) next.push(entry)
  }
  return next
}

/** 把失败折成一行诊断；不打印令牌或请求体。 */
function describeFailure(error: unknown): string {
  if (error instanceof Error) {
    const code: unknown = 'code' in error ? error.code : undefined
    return typeof code === 'string' ? `${code}: ${error.message}` : error.message
  }
  return String(error)
}

/**
 * 构造一次目录同步的路径编辑：先物化基地址，再写模型目录。
 *
 * `settings.mutate` 会把整个命名空间按 JSON 克隆后落盘；profile 里
 * `baseURL: !!js ...` 留下的未求值节点会让整批写入被拒。描述符里的值经过
 * Loader 求值，所以只要它是非空字符串，就先作为字面量覆盖回同一个字段。
 * @param route - `lcoder-cloud` 路由当前值。
 * @param models - 合并后的模型条目。
 * @returns 有序的路径编辑；基地址不是字符串时只写模型目录。
 */
function syncOps(route: unknown, models: readonly ModelEntry[]): CloudSettingsSetOp[] {
  const ops: CloudSettingsSetOp[] = []
  const baseURL: unknown = member(route, 'baseURL')
  if (typeof baseURL === 'string' && baseURL.trim() !== '') {
    ops.push({ op: 'set', path: ['providers', CLOUD_PROVIDER, 'baseURL'], value: baseURL })
  }
  ops.push({ op: 'set', path: ['providers', CLOUD_PROVIDER, 'models'], value: models })
  return ops
}

/**
 * 把云端模型清单写进 `llm-pi-ai` 的 `lcoder-cloud` 目录。
 *
 * 空清单、settings 缺失或只读、命名空间或路由不存在都静默返回，绝不清空目录。
 * 目录与云端一致时不写入；冲突或写入失败只 warn，不向调用方抛错。
 * @param settings - settings 窄面；缺省表示宿主没启用设置。
 * @param models - 云端已发布且启用的模型。
 * @param logger - 失败时记一条 warn。
 */
export async function syncCloudModelsToSettings(
  settings: CloudSettingsForms | undefined,
  models: readonly CloudModel[],
  logger: CloudSyncLogger,
): Promise<void> {
  if (settings === undefined || !settings.writable || models.length === 0) return
  try {
    const descriptor = settings.describe().find(row => row.ns === SETTINGS_NS)
    if (descriptor === undefined) return
    const route = member(member(descriptor.value, 'providers'), CLOUD_PROVIDER)
    if (!isPlainObject(route)) return
    const current = Array.isArray(route.models) ? route.models : []
    const nextModels = mergeCloudModels(current, models)
    if (canonicalJson(nextModels) === canonicalJson(current)) return
    await settings.mutate(SETTINGS_NS, syncOps(route, nextModels), descriptor.revision)
  } catch (error: unknown) {
    logger.warn('lcoder-cloud: 云端模型清单同步到 %s 失败（%s）', SETTINGS_NS, describeFailure(error))
  }
}
