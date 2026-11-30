/**
 * 客户端侧的功能蓝图读取与分片规划。
 *
 * 蓝图由模型经 `prototype_blueprint` 落盘到 `.spec/prototypes/__project__/blueprint.json`；
 * 页面在生成前经宿主文件通道读回它，按端功能数决定「整端生成」还是「外壳 + 分片」；
 * 每个功能可带推荐母版 `pattern`，提示词据此指向对应的标准页型。
 * 这里的校验只做降级判定：任何字段不合法都返回 null，让页面退回现有的整端生成，
 * 并把严格校验留给内核工具与质量门禁。
 */

import type { PrototypePortal } from './recommend.ts'

/** 蓝图文件在 `.spec` 下的相对路径。 */
export const BLUEPRINT_RELATIVE_PATH = '.spec/prototypes/__project__/blueprint.json'

/** 超过这个功能数就拆成外壳 + 分片。 */
export const BLUEPRINT_SHARD_THRESHOLD = 6

/** 每片的目标功能数。 */
export const BLUEPRINT_CHUNK_SIZE = 4

/** 功能允许要求的交互形态。 */
export type BlueprintMustHave = 'form' | 'table' | 'modal' | 'filter' | 'action'

/** 交互形态的提示词文案。 */
export const BLUEPRINT_MUST_HAVE_LABELS: Readonly<Record<BlueprintMustHave, string>> = {
  form: '表单',
  table: '表格 / 列表',
  modal: '弹窗 / 抽屉',
  filter: '筛选',
  action: '操作按钮',
}

/** 一个功能模块。 */
export interface PrototypeBlueprintFeature {
  readonly id: string
  readonly name: string
  readonly navGroup: string
  readonly mustHave: readonly BlueprintMustHave[]
  readonly keyRules: readonly string[]
  /** 推荐母版标识，如 `mobile.card-grid` / `desktop.crud-table` / `custom`；缺省表示未指定。 */
  readonly pattern?: string
}

/** 一个分片：稳定编号与按顺序排列的功能。 */
export interface PrototypeBlueprintChunk {
  readonly chunkId: string
  readonly features: readonly PrototypeBlueprintFeature[]
}

/** 一份按端拆好的蓝图。 */
export interface PrototypeBlueprint {
  readonly user: readonly PrototypeBlueprintFeature[]
  readonly admin: readonly PrototypeBlueprintFeature[]
}

const MUST_HAVE: readonly BlueprintMustHave[] = ['form', 'table', 'modal', 'filter', 'action']

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 校验一条功能模块；字段不全时返回 null。
 * @param value - 蓝图里的一项。
 * @returns 已归一的模块或 null。
 */
function featureOf(value: unknown): PrototypeBlueprintFeature | null {
  if (!isRecord(value)) return null
  const { id, name, navGroup } = value
  if (typeof id !== 'string' || id.trim() === '') return null
  if (typeof name !== 'string' || name.trim() === '') return null
  if (typeof navGroup !== 'string' || navGroup.trim() === '') return null
  const rawMustHave = Array.isArray(value.mustHave) ? value.mustHave : []
  const mustHave = [...new Set(rawMustHave.filter((item): item is BlueprintMustHave => MUST_HAVE.some(kind => kind === item)))]
  const rawKeyRules = Array.isArray(value.keyRules) ? value.keyRules : []
  const keyRules = rawKeyRules.filter((rule): rule is string => typeof rule === 'string' && rule.trim() !== '')
    .map(rule => rule.trim())
  const pattern = typeof value.pattern === 'string' ? value.pattern.trim() : ''
  return {
    id: id.trim(),
    name: name.trim(),
    navGroup: navGroup.trim(),
    mustHave,
    keyRules,
    ...(pattern === '' ? {} : { pattern }),
  }
}

/**
 * 解析蓝图文件正文。
 * @param text - `blueprint.json` 原文。
 * @returns 两端功能；版本不对、结构缺失或两端都没有功能时返回 null。
 */
export function parseBlueprintText(text: string): PrototypeBlueprint | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    // 文件不是合法 JSON：页面降级为整端生成，不把半份蓝图当依据。
    return null
  }
  if (!isRecord(parsed) || parsed.version !== 1 || !isRecord(parsed.portals)) return null
  const portals = parsed.portals
  const read = (portal: PrototypePortal): PrototypeBlueprintFeature[] => {
    const raw = portals[portal]
    if (!Array.isArray(raw)) return []
    return raw.map(featureOf).filter((feature): feature is PrototypeBlueprintFeature => feature !== null)
  }
  const user = read('user')
  const admin = read('admin')
  if (user.length + admin.length === 0) return null
  return { user, admin }
}

/**
 * 判定一端是否需要分片生成。
 * @param features - 该端的功能。
 * @returns 超过 {@link BLUEPRINT_SHARD_THRESHOLD} 个时为 true。
 */
export function needsBlueprintSharding(features: readonly PrototypeBlueprintFeature[]): boolean {
  return features.length > BLUEPRINT_SHARD_THRESHOLD
}

/**
 * 把总数摊成尽量均匀的片长；保证每片都不小于 3 个（总数 6 以上时）。
 * @param total - 功能总数。
 * @param chunkSize - 每片的目标上限。
 * @returns 每片的功能数。
 */
function balancedSizes(total: number, chunkSize: number): number[] {
  const count = Math.ceil(total / chunkSize)
  const base = Math.floor(total / count)
  const extra = total % count
  return Array.from({ length: count }, (_unused, index) => base + (index < extra ? 1 : 0))
}

/**
 * 按导航分组尽量聚合功能，同时保持原始顺序。
 * @param features - 原始顺序的功能。
 * @returns 分组聚合后的功能。
 */
function aggregateByNavGroup(features: readonly PrototypeBlueprintFeature[]): PrototypeBlueprintFeature[] {
  const order: string[] = []
  const buckets = new Map<string, PrototypeBlueprintFeature[]>()
  for (const feature of features) {
    const bucket = buckets.get(feature.navGroup)
    if (bucket === undefined) {
      buckets.set(feature.navGroup, [feature])
      order.push(feature.navGroup)
    } else {
      bucket.push(feature)
    }
  }
  const ordered: PrototypeBlueprintFeature[] = []
  for (const group of order) ordered.push(...(buckets.get(group) ?? []))
  return ordered
}

/**
 * 把一端的功能切成分片；规则与内核 `partitionFeatures` 一致。
 * @param features - 该端的功能，顺序即生成顺序。
 * @returns 分片列表；不超过阈值时只有 `c1` 一片。
 */
export function partitionBlueprintFeatures(
  features: readonly PrototypeBlueprintFeature[],
): readonly PrototypeBlueprintChunk[] {
  if (!needsBlueprintSharding(features)) {
    return [{ chunkId: 'c1', features: [...features] }]
  }
  const ordered = aggregateByNavGroup(features)
  const chunks: PrototypeBlueprintFeature[][] = []
  for (let index = 0; index < ordered.length; index += BLUEPRINT_CHUNK_SIZE) {
    chunks.push(ordered.slice(index, index + BLUEPRINT_CHUNK_SIZE))
  }
  while (chunks.length > 1 && (chunks[chunks.length - 1]?.length ?? 0) < 3) {
    const tail = chunks.pop() ?? []
    let block = [...(chunks.pop() ?? []), ...tail]
    while (block.length < 6 && chunks.length > 0) block = [...(chunks.pop() ?? []), ...block]
    let cursor = 0
    for (const size of balancedSizes(block.length, BLUEPRINT_CHUNK_SIZE)) {
      chunks.push(block.slice(cursor, cursor + size))
      cursor += size
    }
  }
  return chunks.map((chunk, index) => ({ chunkId: `c${String(index + 1)}`, features: chunk }))
}

/**
 * 把一个功能写成提示词里的一行，含标识、分组、交互形态、推荐母版与关键规则。
 * @param feature - 功能模块。
 * @returns 单行功能说明。
 */
export function describeBlueprintFeature(feature: PrototypeBlueprintFeature): string {
  const mustHave = feature.mustHave.length === 0
    ? '无额外交互要求'
    : feature.mustHave.map(kind => BLUEPRINT_MUST_HAVE_LABELS[kind]).join('、')
  const rules = feature.keyRules.length === 0 ? '按业务常识补全' : feature.keyRules.join('；')
  const pattern = feature.pattern === undefined || feature.pattern.trim() === ''
    ? ''
    : `；推荐母版：${feature.pattern.trim()}`
  return `- ${feature.id} ${feature.name}（导航分组：${feature.navGroup}；必须包含：${mustHave}${pattern}）规则：${rules}`
}
