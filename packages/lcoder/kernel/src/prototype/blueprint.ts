/**
 * 项目级功能蓝图：先把需求梳理成「端 → 功能模块」清单，再按模块分片生成界面。
 *
 * 蓝图落在 `.spec/prototypes/__project__/blueprint.json`，是分片生成与 `data-feature`
 * 覆盖率门禁的唯一依据：分片工具按它判断某端是否齐全，质量门禁按它点名缺失模块。
 * 单个功能带 `id`（形如 `user.login`）、展示名、导航分组、必需交互类型、关键业务规则
 * 与可选的推荐母版 `pattern`（对应 `.spec/standards/ui-patterns-*.md` 里的页型 id）。
 *
 * 分片规则：不超过 {@link SHARD_THRESHOLD} 个功能时不拆分；超过时按导航分组聚合，
 * 每片 3 到 4 个功能，余数过小就与相邻分片重新平衡，避免出现只有一两个模块的碎片。
 *
 * 蓝图来自模型输出，是不可信输入：字段类型、取值域与 id 唯一性都在这里校验，
 * 失败给出中文原因，调用方据此拒收而不是落半份蓝图。
 */
import { existsSync, readFileSync } from 'node:fs'

import { prototypePath } from './paths.js'
import { writeAtomic } from './store.js'

/** 端标识；与分端原型、设计系统门户同名。 */
export type BlueprintPortal = 'user' | 'admin'

/** 一个功能模块允许要求实现的交互形态。 */
export type BlueprintMustHave = 'form' | 'table' | 'modal' | 'filter' | 'action'

/** 允许的交互形态；顺序即提示词里的展示顺序。 */
export const BLUEPRINT_MUST_HAVE: readonly BlueprintMustHave[] = ['form', 'table', 'modal', 'filter', 'action']

/** 蓝图文件的固定文件名。 */
export const BLUEPRINT_FILE = 'blueprint.json'

/** 蓝图格式版本；目前只有 1。 */
export const BLUEPRINT_VERSION = 1

/** 不分片的规模上限：不超过它一次生成整端，超过才拆成多片。 */
export const SHARD_THRESHOLD = 6

/** 每片的目标功能数；实际落在 3 到 4 个之间。 */
export const DEFAULT_CHUNK_SIZE = 4

/** 一个功能模块。 */
export interface BlueprintFeature {
  /** 端内唯一的功能标识，建议 `user.login` / `admin.member` 形态。 */
  readonly id: string
  /** 界面上的功能名，如「登录」。 */
  readonly name: string
  /** 导航分组，如「账号」「会员管理」；同一分组的功能尽量落在同一片。 */
  readonly navGroup: string
  /** 必须实现的交互形态；没有特殊要求时为空数组。 */
  readonly mustHave: readonly BlueprintMustHave[]
  /** 关键业务规则，逐条给出，供分片提示词要求完整实现。 */
  readonly keyRules: readonly string[]
  /** 推荐母版标识，如 `mobile.card-grid` / `desktop.crud-table` / `custom`；缺省表示未指定。 */
  readonly pattern?: string
}

/** 一份项目级功能蓝图。 */
export interface PrototypeBlueprint {
  readonly version: 1
  readonly generatedAt: string
  readonly portals: {
    readonly user?: readonly BlueprintFeature[]
    readonly admin?: readonly BlueprintFeature[]
  }
}

/** 一个分片：稳定编号与按原始顺序排列的功能。 */export interface BlueprintChunk {
  readonly chunkId: string
  readonly features: readonly BlueprintFeature[]
}

const PORTALS: readonly BlueprintPortal[] = ['user', 'admin']

/** 母版标识允许的字符与长度；与 `.spec/standards/ui-patterns-*.md` 里的 id 对齐。 */
const PATTERN_ID = /^[a-z0-9._-]+$/
const PATTERN_MAX_LENGTH = 40

/**
 * 蓝图文件的落点：`.spec/prototypes/__project__/blueprint.json`。
 * @param specRoot - 规格根。
 * @returns 蓝图文件的绝对路径。
 */
export function blueprintPath(specRoot: string): string {
  return prototypePath(specRoot, '__project__', BLUEPRINT_FILE)
}

/**
 * 判定一个值是不是普通 JSON 对象。
 * @param value - 待判定值。
 * @returns 非数组的普通对象时为 true。
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 取一个必填文本字段并去掉首尾空白。
 * @param record - 所在对象。
 * @param key - 字段名。
 * @param where - 报错时的位置描述。
 * @returns 去空白后的非空文本。
 * @throws 字段缺失、不是字符串或只有空白。
 */
function requireText(record: Record<string, unknown>, key: string, where: string): string {
  const value = record[key]
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`蓝图校验未通过：${where}的 ${key} 必须是非空文本`)
  }
  return value.trim()
}

/**
 * 校验可选的母版标识；空串或缺省视为未指定，保持旧蓝图兼容。
 * @param value - 模型给出的 pattern。
 * @param where - 报错时的位置描述。
 * @returns 去空白后的标识；未指定时返回 undefined。
 * @throws 不是文本、超过 40 字符或含非法字符。
 */
function parsePattern(value: unknown, where: string): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') {
    throw new Error(`蓝图校验未通过：${where}的 pattern 必须是文本，或省略`)
  }
  const pattern = value.trim()
  if (pattern === '') return undefined
  if (pattern.length > PATTERN_MAX_LENGTH) {
    throw new Error(`蓝图校验未通过：${where}的 pattern 不能超过 ${String(PATTERN_MAX_LENGTH)} 个字符`)
  }
  if (!PATTERN_ID.test(pattern)) {
    throw new Error(`蓝图校验未通过：${where}的 pattern「${pattern}」只能使用小写字母、数字、点、下划线与连字符`)
  }
  return pattern
}

/**
 * 校验一个功能模块。
 * @param value - 模型给出的功能项。
 * @param where - 报错时的位置描述。
 * @returns 已校验的功能模块。
 * @throws 字段缺失或取值越界。
 */
function parseFeature(value: unknown, where: string): BlueprintFeature {
  if (!isRecord(value)) throw new Error(`蓝图校验未通过：${where}必须是对象`)
  const id = requireText(value, 'id', where)
  const name = requireText(value, 'name', where)
  const navGroup = requireText(value, 'navGroup', where)
  const rawMustHave = value.mustHave ?? []
  if (!Array.isArray(rawMustHave)) {
    throw new Error(`蓝图校验未通过：${where}的 mustHave 必须是数组，只能取 form / table / modal / filter / action`)
  }
  const mustHave: BlueprintMustHave[] = []
  for (const item of rawMustHave) {
    const normalized = typeof item === 'string' ? item.trim().toLowerCase() : undefined
    const kind = normalized === undefined
      ? undefined
      : BLUEPRINT_MUST_HAVE.find(candidate => candidate === normalized)
    if (kind === undefined) {
      throw new Error(`蓝图校验未通过：${where}的 mustHave 含未知项「${String(item)}」，只能取 form / table / modal / filter / action`)
    }
    if (!mustHave.includes(kind)) mustHave.push(kind)
  }
  const rawKeyRules = value.keyRules ?? []
  if (!Array.isArray(rawKeyRules)) {
    throw new Error(`蓝图校验未通过：${where}的 keyRules 必须是字符串数组`)
  }
  const keyRules: string[] = []
  for (const rule of rawKeyRules) {
    if (typeof rule !== 'string') {
      throw new Error(`蓝图校验未通过：${where}的 keyRules 必须是字符串数组`)
    }
    const trimmed = rule.trim()
    if (trimmed !== '') keyRules.push(trimmed)
  }
  const pattern = parsePattern(value.pattern, where)
  return { id, name, navGroup, mustHave, keyRules, ...(pattern === undefined ? {} : { pattern }) }
}

/**
 * 校验一端的全部功能，并确认 id 在本端唯一。
 * @param value - 模型给出的一端功能数组。
 * @param portal - 端名，用于报错与重复检查。
 * @returns 已校验的功能列表。
 * @throws 不是数组、含非法项或 id 重复。
 */
function parsePortalFeatures(value: unknown, portal: BlueprintPortal): BlueprintFeature[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) {
    throw new Error(`蓝图校验未通过：${portal} 端的 portals.${portal} 必须是功能数组`)
  }
  const features: BlueprintFeature[] = []
  const seen = new Map<string, string>()
  for (const [index, item] of value.entries()) {
    const feature = parseFeature(item, `${portal} 端第 ${String(index + 1)} 个功能`)
    const duplicate = seen.get(feature.id)
    if (duplicate !== undefined) {
      throw new Error(`蓝图校验未通过：${portal} 端的 id「${feature.id}」重复（${duplicate} 与 ${feature.name}），每个功能在本端必须唯一`)
    }
    seen.set(feature.id, feature.name)
    features.push(feature)
  }
  return features
}

/**
 * 解包模型以 JSON 字符串传来的蓝图。
 *
 * 工具 schema 声明为 json，但实机模型常把参数整体序列化成字符串，这里统一解包。
 * @param text - 模型给出的 JSON 文本。
 * @returns 解析后的值。
 * @throws 空字符串或不是合法 JSON 时给出中文原因。
 */
function unpackBlueprintText(text: string): unknown {
  const trimmed = text.trim()
  if (trimmed === '') {
    throw new Error('蓝图校验未通过：blueprint 是空字符串，需要一份含 version 与 portals 的蓝图对象')
  }
  try {
    return JSON.parse(trimmed)
  } catch (cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause)
    throw new Error(`蓝图校验未通过：blueprint 不是合法 JSON：${detail}`)
  }
}

/**
 * 校验蓝图版本：接受数字 1、字符串 `'1'` 或缺省（自动补 1）。
 * @param value - 模型给出的 version。
 * @returns 版本可用时为 true。
 */
function isBlueprintVersion(value: unknown): boolean {
  if (value === undefined || value === BLUEPRINT_VERSION) return true
  return typeof value === 'string' && value.trim() === String(BLUEPRINT_VERSION)
}

/**
 * 校验并归一化一份蓝图。
 * @param value - 模型工具入参或磁盘上的 JSON；模型把参数序列化成 JSON 字符串时同样接受。
 * @returns 已校验的蓝图；`portals` 里两端都补齐为数组。
 * @throws 版本不为 1、没有功能、端名未知或字段越界时给出中文原因。
 */
export function parseBlueprint(value: unknown): PrototypeBlueprint {
  const source = typeof value === 'string' ? unpackBlueprintText(value) : value
  if (!isRecord(source)) throw new Error('蓝图校验未通过：需要一份蓝图对象，含 version、generatedAt 与 portals')
  if (!isBlueprintVersion(source.version)) {
    throw new Error(`蓝图校验未通过：version 必须是 ${String(BLUEPRINT_VERSION)}`)
  }
  if (!isRecord(source.portals)) {
    throw new Error('蓝图校验未通过：portals 必须是对象，键只能取 user 或 admin')
  }
  for (const key of Object.keys(source.portals)) {
    if (!PORTALS.some(portal => portal === key)) {
      throw new Error(`蓝图校验未通过：portals 含未知端「${key}」，只能取 user 或 admin`)
    }
  }
  const user = parsePortalFeatures(source.portals.user, 'user')
  const admin = parsePortalFeatures(source.portals.admin, 'admin')
  if (user.length + admin.length === 0) {
    throw new Error('蓝图校验未通过：至少要包含 1 个功能，portals.user 与 portals.admin 不能都为空')
  }
  const generatedAt = typeof source.generatedAt === 'string' && source.generatedAt.trim() !== ''
    ? source.generatedAt
    : new Date().toISOString()
  return {
    version: BLUEPRINT_VERSION,
    generatedAt,
    portals: {
      ...(user.length === 0 ? {} : { user }),
      ...(admin.length === 0 ? {} : { admin }),
    },
  }
}

/**
 * 读已落盘的蓝图。
 * @param specRoot - 规格根。
 * @returns 蓝图；文件不存在时返回 undefined。
 * @throws 文件存在但内容不是合法蓝图时给出中文原因。
 */
export function readBlueprint(specRoot: string): PrototypeBlueprint | undefined {
  const path = blueprintPath(specRoot)
  if (!existsSync(path)) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'))
  } catch (cause: unknown) {
    throw new Error(`蓝图文件不是合法 JSON：${cause instanceof Error ? cause.message : String(cause)}`)
  }
  return parseBlueprint(parsed)
}

/**
 * 原子写一份蓝图；调用方须先用 {@link parseBlueprint} 校验。
 * @param specRoot - 规格根。
 * @param blueprint - 已校验的蓝图。
 * @returns 蓝图文件的绝对路径。
 */
export function writeBlueprint(specRoot: string, blueprint: PrototypeBlueprint): string {
  const path = blueprintPath(specRoot)
  writeAtomic(path, `${JSON.stringify(blueprint, null, 2)}\n`)
  return path
}

/**
 * 取一端的功能列表；缺省端按空数组处理。
 * @param blueprint - 已校验的蓝图。
 * @param portal - 端。
 * @returns 该端的功能列表。
 */
export function blueprintFeaturesOf(
  blueprint: PrototypeBlueprint,
  portal: BlueprintPortal,
): readonly BlueprintFeature[] {
  return blueprint.portals[portal] ?? []
}

/**
 * 判定一端的功能规模是否需要分片。
 * @param features - 该端的功能列表。
 * @returns 超过 {@link SHARD_THRESHOLD} 个时为 true。
 */
export function needsSharding(features: readonly BlueprintFeature[]): boolean {
  return features.length > SHARD_THRESHOLD
}

/**
 * 把功能按最大片长切成连续分片，并把过小的尾片重新平衡。
 * @param ordered - 已排好序的功能。
 * @param chunkSize - 每片的目标上限，默认 4。
 * @returns 每片的功能；每片不小于 3 个（总数为 6 以上时）。
 */
function sliceBalanced(ordered: readonly BlueprintFeature[], chunkSize: number): BlueprintFeature[][] {
  const chunks: BlueprintFeature[][] = []
  for (let index = 0; index < ordered.length; index += chunkSize) {
    chunks.push(ordered.slice(index, index + chunkSize))
  }
  while (chunks.length > 1 && (chunks[chunks.length - 1]?.length ?? 0) < 3) {
    const tail = chunks.pop() ?? []
    let block = [...(chunks.pop() ?? []), ...tail]
    // 两片合起来仍不足 6 个时继续向前借，保证重平衡后每片都不小于 3 个。
    while (block.length < 6 && chunks.length > 0) {
      block = [...(chunks.pop() ?? []), ...block]
    }
    const sizes = balancedSizes(block.length, chunkSize)
    let cursor = 0
    for (const size of sizes) {
      chunks.push(block.slice(cursor, cursor + size))
      cursor += size
    }
  }
  return chunks
}

/**
 * 把总数摊成尽量均匀的片长。
 * @param total - 功能总数。
 * @param chunkSize - 每片的目标上限。
 * @returns 每片的功能数，和等于 `total`。
 */
function balancedSizes(total: number, chunkSize: number): number[] {
  const count = Math.ceil(total / chunkSize)
  const base = Math.floor(total / count)
  const extra = total % count
  return Array.from({ length: count }, (_unused, index) => base + (index < extra ? 1 : 0))
}

/**
 * 按导航分组尽量聚合功能，同时保持原始顺序。
 *
 * 分组顺序按分组首次出现的位置排列，组内保持原始顺序：分组交错时只做最小重排，
 * 同一导航分组的功能因此连续落进同一片。
 * @param features - 原始顺序的功能列表。
 * @returns 按分组聚合后的功能列表。
 */
function aggregateByNavGroup(features: readonly BlueprintFeature[]): BlueprintFeature[] {
  const order: string[] = []
  const buckets = new Map<string, BlueprintFeature[]>()
  for (const feature of features) {
    const bucket = buckets.get(feature.navGroup)
    if (bucket === undefined) {
      buckets.set(feature.navGroup, [feature])
      order.push(feature.navGroup)
    } else {
      bucket.push(feature)
    }
  }
  const ordered: BlueprintFeature[] = []
  for (const group of order) ordered.push(...(buckets.get(group) ?? []))
  return ordered
}

/**
 * 把一端的功能切成分片。
 *
 * 不超过 {@link SHARD_THRESHOLD} 个时返回单片，chunkId 固定为 `c1`；超过时按导航
 * 分组聚合后再切，每片 3 到 4 个功能，编号按顺序为 `c1`、`c2`……
 * @param features - 该端的功能列表，顺序即生成顺序。
 * @param chunkSize - 每片的目标上限，默认 4。
 * @returns 分片列表；功能为空时返回只有 `c1` 的单片。
 */
export function partitionFeatures(
  features: readonly BlueprintFeature[],
  chunkSize = DEFAULT_CHUNK_SIZE,
): readonly BlueprintChunk[] {
  if (chunkSize !== 3 && chunkSize !== DEFAULT_CHUNK_SIZE) {
    throw new Error('partitionFeatures：chunkSize 只能取 3 或 4')
  }
  const ordered = needsSharding(features) ? aggregateByNavGroup(features) : [...features]
  const groups = needsSharding(features) ? sliceBalanced(ordered, chunkSize) : [ordered]
  return groups.map((chunk, index) => ({ chunkId: `c${String(index + 1)}`, features: chunk }))
}
