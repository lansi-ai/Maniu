/**
 * 原型生成的自动推荐：只读需求标题与正文、素材库适用场景，推断生成范围、
 * 各端素材库与场景风格，并给出素材库与场景错配时的温和修复建议。
 *
 * 边界是纯函数：不读 DOM、不读 localStorage、不发起 Remote，输入同样的数据
 * 必然得到同样的推荐，便于单测与在弹窗里一键复用。
 */

import type { MessageKey } from '../locale.ts'
import { DEFAULT_PROTOTYPE_LIBRARY_ID, type PrototypeLibrary } from './libraries.ts'

/** 参与原型生成的一端；`user` 是终端用户端，`admin` 是管理后台端。 */
export type PrototypePortal = 'user' | 'admin'

/** 一次生成覆盖的范围：双端或任一端。 */
export type PrototypePortalScope = 'both' | 'user' | 'admin'

/** 原型面向的设备形态；`responsive` 要求桌面与手机都可用。 */
export type PrototypeDevice = 'responsive' | 'desktop' | 'mobile'

/** 场景风格标识；素材库与页面组装规则都按场景给出默认推荐。 */
export type PrototypeSceneId = 'mall' | 'community' | 'tool' | 'dashboard' | 'admin' | 'game'

/** 可推荐的场景，顺序同时是打分并列时的优先级。 */
export const PROTOTYPE_SCENES: readonly PrototypeSceneId[] = [
  'mall',
  'admin',
  'tool',
  'dashboard',
  'community',
  'game',
]

/** 一条场景规则：关键词与各端推荐素材库。 */
export interface PrototypeSceneRule {
  readonly id: PrototypeSceneId
  readonly labelKey: MessageKey
  readonly keywords: readonly string[]
  readonly userLibraryId: string
  readonly adminLibraryId: string
}

/** 场景词表；关键词命中次数决定场景，同分按 `PROTOTYPE_SCENES` 顺序取第一个。 */
export const PROTOTYPE_SCENE_RULES: readonly PrototypeSceneRule[] = [
  {
    id: 'mall',
    labelKey: 'prototypePage.sceneMall',
    keywords: ['商城', '电商', '零售', '购物', '下单', '支付', '商品', '促销', '优惠券', '门店', '预约', '到店', '核销', '团购', '外卖', '生鲜'],
    userLibraryId: 'soft-card',
    adminLibraryId: 'crisp-compact',
  },
  {
    id: 'admin',
    labelKey: 'prototypePage.sceneAdmin',
    keywords: ['后台', '管理', '审批', '流程', '权限', '组织', '员工', '报销', '合同', '台账', 'ERP', 'CRM', '医疗', '挂号', '就诊', '科室', '病历', '处方', '体检', '物流', '仓储', '库存', '仓库', '配送', '运单', '入库', '出库', '拣货'],
    userLibraryId: 'minimal-linear',
    adminLibraryId: 'crisp-compact',
  },
  {
    id: 'tool',
    labelKey: 'prototypePage.sceneTool',
    keywords: ['工具', '工作台', '编辑器', '文档', '知识库', '协作', 'SaaS', '效率', '笔记', '项目', '教育', '课程', '学员', '教学', '课堂', '考试', '题库', '作业', '培训', '大模型', '智能体', '对话', '聊天', '提示词', '推理', 'AI 应用', 'AI应用'],
    userLibraryId: 'bento-pro',
    adminLibraryId: 'crisp-compact',
  },
  {
    id: 'dashboard',
    labelKey: 'prototypePage.sceneDashboard',
    keywords: ['看板', '报表', '数据', '统计', '指标', '图表', '分析', '监控', '增长', '金融', '账务', '会计', '记账', '对账', '资金', '流水', '余额', '发票', '贷款', '理财', 'IoT', '物联网', '设备', '传感器', '告警', '采集', '网关'],
    userLibraryId: 'cyber-dashboard',
    adminLibraryId: 'fintech-trust',
  },
  {
    id: 'community',
    labelKey: 'prototypePage.sceneCommunity',
    keywords: ['社区', '内容', '帖子', '动态', '关注', '评论', '资讯', '直播', '粉丝', '文章', '短视频', '作者'],
    userLibraryId: 'warm-editorial',
    adminLibraryId: 'crisp-compact',
  },
  {
    id: 'game',
    labelKey: 'prototypePage.sceneGame',
    keywords: ['游戏', '关卡', '角色', '战斗', '装备', '抽奖', '养成', '积分', '排行'],
    userLibraryId: 'rpg-fantasy',
    adminLibraryId: 'crisp-compact',
  },
]

/**
 * 素材库 `avoidFor` 词条到使用面的映射：命中的一端或场景即视为错配。
 * 一端是门户（用户端 / 管理端），场景是业务类型；两者都不指定时该词条不参与判定。
 */
interface AvoidTarget {
  readonly portals?: readonly PrototypePortal[]
  readonly scenes?: readonly PrototypeSceneId[]
}

const AVOID_TARGETS: Readonly<Record<string, AvoidTarget>> = {
  'protoLib.builtin.modern-glass.avoid1': { portals: ['admin'], scenes: ['dashboard'] },
  'protoLib.builtin.modern-glass.avoid2': { scenes: ['mall'] },
  'protoLib.builtin.crisp-compact.avoid1': { portals: ['user'], scenes: ['mall', 'community'] },
  'protoLib.builtin.crisp-compact.avoid2': { scenes: ['game', 'community'] },
  'protoLib.builtin.minimal-linear.avoid1': { scenes: ['mall'] },
  'protoLib.builtin.minimal-linear.avoid2': { scenes: ['game', 'community'] },
  'protoLib.builtin.soft-card.avoid1': { portals: ['admin'] },
  'protoLib.builtin.soft-card.avoid2': { portals: ['admin'] },
  'protoLib.builtin.retro-winform.avoid1': { scenes: ['mall', 'community'] },
  'protoLib.builtin.retro-winform.avoid2': { portals: ['user'], scenes: ['mall', 'community', 'game'] },
  'protoLib.builtin.pixel-8bit.avoid1': { portals: ['admin'], scenes: ['dashboard'] },
  'protoLib.builtin.pixel-8bit.avoid2': { portals: ['admin'] },
  'protoLib.builtin.rpg-fantasy.avoid1': { portals: ['admin'], scenes: ['dashboard'] },
  'protoLib.builtin.rpg-fantasy.avoid2': { scenes: ['tool', 'dashboard'] },
  'protoLib.builtin.bento-pro.avoid1': { portals: ['admin'] },
  'protoLib.builtin.bento-pro.avoid2': { scenes: ['game'] },
  'protoLib.builtin.fintech-trust.avoid1': { scenes: ['game'] },
  'protoLib.builtin.fintech-trust.avoid2': { scenes: ['mall'] },
  'protoLib.builtin.warm-editorial.avoid1': { portals: ['admin'], scenes: ['dashboard'] },
  'protoLib.builtin.warm-editorial.avoid2': { scenes: ['tool'] },
  'protoLib.builtin.cyber-dashboard.avoid1': { scenes: ['mall'] },
  'protoLib.builtin.cyber-dashboard.avoid2': { scenes: ['community'] },
}

/** 一条需求的推荐输入：标题与正文摘要。 */
export interface PrototypeRecommendationRequirement {
  readonly title: string
  readonly text: string
}

/** 推荐输入：需求列表与当前可用素材库集合。 */
export interface PrototypeRecommendationInput {
  readonly requirements: readonly PrototypeRecommendationRequirement[]
  readonly libraries: readonly PrototypeLibrary[]
}

/** 一端的具体推荐：场景、素材库、设备与暗夜主题。 */
export interface PrototypePortalPlan {
  readonly portal: PrototypePortal
  readonly sceneId: PrototypeSceneId
  readonly sceneLabelKey: MessageKey
  readonly libraryId: string
  readonly device: PrototypeDevice
  readonly darkTheme: boolean
}

/** 一次生成的完整推荐。 */
export interface PrototypeRecommendation {
  readonly scope: PrototypePortalScope
  readonly sceneId: PrototypeSceneId
  readonly portals: readonly PrototypePortalPlan[]
}

/** 素材库与场景错配时的温和提示；`fix` 是「采用推荐」直接写回的一整端配置。 */
export interface PrototypePortalMismatch {
  readonly messageKey: MessageKey
  /** 提示里用到的原始标识；调用方负责翻成展示名。 */
  readonly params: {
    readonly portal: PrototypePortal
    readonly scene: PrototypeSceneId
    readonly libraryId: string
    readonly recommendedLibraryId: string
  }
  readonly fix: PrototypePortalPlan
}

/** 管理端关键词；同时命中用户端与管理端词表时推断为双端产品。 */
const ADMIN_KEYWORDS: readonly string[] = [
  '后台', '管理', '审批', '权限', '员工', '报销', '运营', '商家', '审核', '配置', '治理',
]

/** 用户端关键词；只用来判断是否需要同时生成用户端，不参与场景打分。 */
const USER_KEYWORDS: readonly string[] = [
  '用户', '客户', '买家', '游客', '会员', '浏览', '下单', '购买', '前台', 'C 端', 'C端',
]

/**
 * 明确是桌面/PC 工具的措辞；只有命中这些词才给用户端推荐桌面形态。
 * 手机 App、商城、社区等常见需求一律按手机端优先。
 */
const DESKTOP_TOOL_KEYWORDS: readonly string[] = [
  '桌面端', '桌面版', '桌面软件', '桌面应用', '桌面客户端', '桌面工具',
  'PC 端', 'PC端', 'PC 客户端', 'PC客户端', '电脑端', 'Windows 客户端', 'Windows客户端',
  'macOS 客户端', 'macOS客户端', '单机应用', '单机软件', '.exe',
]

/**
 * 判断需求是否明确是纯桌面/PC 工具；仅这类需求把用户端默认设备设为桌面端。
 * @param text - 合并后的需求标题与正文。
 * @returns 命中桌面/PC 工具措辞时为 true。
 */
function wantsDesktopTool(text: string): boolean {
  return countKeyword(text, DESKTOP_TOOL_KEYWORDS) > 0
}

function ruleOf(sceneId: PrototypeSceneId): PrototypeSceneRule {
  const rule = PROTOTYPE_SCENE_RULES.find(item => item.id === sceneId)
  if (rule === undefined) throw new Error(`未知的原型场景：${sceneId}`)
  return rule
}

function countKeyword(text: string, keywords: readonly string[]): number {
  const haystack = text.toLowerCase()
  return keywords.reduce((total, word) => total + (haystack.includes(word.toLowerCase()) ? 1 : 0), 0)
}

/** 需求集合的合并文本；标题与正文一起参与打分。 */
function requirementsText(requirements: readonly PrototypeRecommendationRequirement[]): string {
  return requirements.map(item => `${item.title}\n${item.text}`).join('\n')
}

/**
 * 按关键词命中次数推断场景。
 * @param text - 合并后的需求标题与正文。
 * @returns 得分最高的场景；全无命中时按效率工具推荐。
 */
function inferScene(text: string): PrototypeSceneId {
  let best: PrototypeSceneId = 'tool'
  let bestScore = 0
  for (const sceneId of PROTOTYPE_SCENES) {
    const score = countKeyword(text, ruleOf(sceneId).keywords)
    if (score > bestScore) {
      best = sceneId
      bestScore = score
    }
  }
  return best
}

/**
 * 推断生成范围：两端词表都命中就生成双端，只有管理端词就只生成管理端，其余只生成用户端。
 * @param text - 合并后的需求标题与正文。
 * @returns 生成范围。
 */
function inferScope(text: string): PrototypePortalScope {
  const admin = countKeyword(text, ADMIN_KEYWORDS)
  const user = countKeyword(text, USER_KEYWORDS)
  if (admin > 0 && user > 0) return 'both'
  if (admin > 0) return 'admin'
  return 'user'
}

/**
 * 在可用素材库里找首选库；首选缺失时退回默认库，再退回第一个可用库。
 * @param preferred - 场景推荐的首选库标识。
 * @param libraries - 当前可用素材库。
 * @returns 一定存在于 `libraries` 里的库标识。
 */
function pickLibraryId(preferred: string, libraries: readonly PrototypeLibrary[]): string {
  if (libraries.some(library => library.id === preferred)) return preferred
  if (libraries.some(library => library.id === DEFAULT_PROTOTYPE_LIBRARY_ID)) {
    return DEFAULT_PROTOTYPE_LIBRARY_ID
  }
  return libraries[0]?.id ?? DEFAULT_PROTOTYPE_LIBRARY_ID
}

function planOf(
  portal: PrototypePortal,
  rule: PrototypeSceneRule,
  libraries: readonly PrototypeLibrary[],
  desktopTool = false,
): PrototypePortalPlan {
  return {
    portal,
    sceneId: rule.id,
    sceneLabelKey: rule.labelKey,
    libraryId: pickLibraryId(portal === 'user' ? rule.userLibraryId : rule.adminLibraryId, libraries),
    device: portal === 'admin' ? 'desktop' : desktopTool ? 'desktop' : 'mobile',
    darkTheme: true,
  }
}

/**
 * 按需求文本推荐某一端的生成设备：管理端固定桌面端，用户端默认手机端，
 * 只有需求明确是桌面/PC 工具时才推荐桌面端。
 * @param portal - 目标端。
 * @param requirements - 需求标题与正文。
 * @returns 该端的默认设备形态。
 */
export function recommendPortalDevice(
  portal: PrototypePortal,
  requirements: readonly PrototypeRecommendationRequirement[],
): PrototypeDevice {
  if (portal === 'admin') return 'desktop'
  return wantsDesktopTool(requirementsText(requirements)) ? 'desktop' : 'mobile'
}

/**
 * 推断一次原型生成的推荐配置。
 * @param input - 需求列表与可用素材库。
 * @returns 生成范围与各端推荐；双端时依次是用户端、管理端。
 */
export function recommendPrototype(input: PrototypeRecommendationInput): PrototypeRecommendation {
  const text = requirementsText(input.requirements)
  const sceneId = inferScene(text)
  const rule = ruleOf(sceneId)
  const scope = inferScope(text)
  const desktopTool = wantsDesktopTool(text)
  const portals: PrototypePortalPlan[] = []
  if (scope !== 'admin') portals.push(planOf('user', rule, input.libraries, desktopTool))
  if (scope !== 'user') portals.push(planOf('admin', rule, input.libraries, desktopTool))
  return { scope, sceneId, portals }
}

/**
 * 按场景给出某一端的推荐方案；推荐结果没覆盖该端时也能得到完整默认值。
 * @param sceneId - 场景标识。
 * @param portal - 目标端。
 * @param libraries - 当前可用素材库。
 * @returns 该端的完整推荐。
 */
export function portalPlanForScene(
  sceneId: PrototypeSceneId,
  portal: PrototypePortal,
  libraries: readonly PrototypeLibrary[],
): PrototypePortalPlan {
  return planOf(portal, ruleOf(sceneId), libraries)
}

/**
 * 判断某端当前素材库是否与场景错配。
 *
 * 依据素材库自己声明的 `avoidFor` 词条映射到场景：命中即错配。修复结果取推荐配置里
 * 同一端的方案，调用方可原样写回该端设置。
 * @param input - 端、场景、当前库标识、可用素材库与本次推荐。
 * @returns 错配提示；不错配时为 null。
 */
export function portalMismatch(input: {
  readonly portal: PrototypePortal
  readonly sceneId: PrototypeSceneId
  readonly libraryId: string
  readonly libraries: readonly PrototypeLibrary[]
  readonly recommendation: PrototypeRecommendation
}): PrototypePortalMismatch | null {
  const library = input.libraries.find(item => item.id === input.libraryId)
  if (library === undefined) return null
  const mismatched = library.suitability.avoidFor.some((key) => {
    const target = AVOID_TARGETS[key]
    if (target === undefined) return false
    return target.portals?.includes(input.portal) === true || target.scenes?.includes(input.sceneId) === true
  })
  if (!mismatched) return null
  const fix = input.recommendation.portals.find(plan => plan.portal === input.portal)
    ?? planOf(input.portal, ruleOf(input.sceneId), input.libraries)
  if (fix.libraryId === library.id) return null
  return {
    messageKey: 'prototypePage.recommendMismatch',
    params: {
      portal: input.portal,
      scene: input.sceneId,
      libraryId: library.id,
      recommendedLibraryId: fix.libraryId,
    },
    fix,
  }
}

/**
 * 取场景的展示词典键。
 * @param sceneId - 场景标识。
 * @returns 场景名称的词典键。
 */
export function sceneLabelKey(sceneId: PrototypeSceneId): MessageKey {
  return ruleOf(sceneId).labelKey
}

/** 业务偏向标识；两端各有自己的预设集合。 */
export type PrototypeBiasId = 'mall' | 'community' | 'tool' | 'dashboard' | 'admin'

/** 用户端的业务偏向；顺序即芯片展示顺序。 */
export const USER_BIAS_PRESETS: readonly { readonly id: PrototypeBiasId; readonly labelKey: MessageKey }[] = [
  { id: 'mall', labelKey: 'prototypePage.biasMall' },
  { id: 'community', labelKey: 'prototypePage.biasCommunity' },
  { id: 'tool', labelKey: 'prototypePage.biasTool' },
  { id: 'dashboard', labelKey: 'prototypePage.biasDashboard' },
]

/** 管理端的业务偏向；「管理工具」与用户端的「效率工具」是两条独立文案。 */
export const ADMIN_BIAS_PRESETS: readonly { readonly id: PrototypeBiasId; readonly labelKey: MessageKey }[] = [
  { id: 'admin', labelKey: 'prototypePage.biasAdmin' },
  { id: 'dashboard', labelKey: 'prototypePage.biasDashboard' },
  { id: 'tool', labelKey: 'prototypePage.biasAdminTool' },
]

/** 一端的业务偏向选择：预设，或用户输入的自定义偏向。 */
export type PrototypeBiasSelection =
  | { readonly kind: 'preset'; readonly id: PrototypeBiasId }
  | { readonly kind: 'custom'; readonly text: string }

/** 一条业务偏向对应的素材库推荐与不推荐清单。 */
export interface PrototypeBiasRule {
  readonly portal: PrototypePortal
  /** 预设标识；自定义偏向为 `custom`。 */
  readonly id: PrototypeBiasId | 'custom'
  /** 预设文案的词典键；自定义偏向为 null。 */
  readonly labelKey: MessageKey | null
  /** 自定义偏向原文；预设偏向为空串。 */
  readonly customText: string
  readonly recommendedLibraryId: string
  readonly avoidLibraryIds: readonly string[]
  /** 该偏向下的默认设备形态。 */
  readonly device: PrototypeDevice
}

interface BiasRuleDefinition {
  readonly recommendedLibraryId: string
  readonly avoidLibraryIds: readonly string[]
}

/** 业务偏向到素材库的规则表；按原型确认的搭配口径维护。 */
const BIAS_RULES: Readonly<Record<PrototypeBiasId, BiasRuleDefinition>> = {
  mall: {
    recommendedLibraryId: 'soft-card',
    avoidLibraryIds: ['crisp-compact', 'retro-winform', 'rpg-fantasy'],
  },
  community: {
    recommendedLibraryId: 'soft-card',
    avoidLibraryIds: ['crisp-compact', 'retro-winform'],
  },
  tool: {
    recommendedLibraryId: 'minimal-linear',
    avoidLibraryIds: ['soft-card', 'rpg-fantasy', 'pixel-8bit'],
  },
  dashboard: {
    recommendedLibraryId: 'modern-glass',
    avoidLibraryIds: ['soft-card', 'retro-winform', 'rpg-fantasy'],
  },
  admin: {
    recommendedLibraryId: 'crisp-compact',
    avoidLibraryIds: ['soft-card', 'pixel-8bit', 'rpg-fantasy'],
  },
}

/** 自定义偏向按端给出的兜底推荐；未列出的库都视为可接受。 */
const CUSTOM_BIAS_RULES: Readonly<Record<PrototypePortal, BiasRuleDefinition>> = {
  user: { recommendedLibraryId: 'modern-glass', avoidLibraryIds: [] },
  admin: { recommendedLibraryId: 'crisp-compact', avoidLibraryIds: ['soft-card', 'rpg-fantasy'] },
}

function presetsOf(portal: PrototypePortal): readonly { readonly id: PrototypeBiasId; readonly labelKey: MessageKey }[] {
  return portal === 'admin' ? ADMIN_BIAS_PRESETS : USER_BIAS_PRESETS
}

/**
 * 取某一端的预设偏向列表。
 * @param portal - 目标端。
 * @returns 该端可选的预设偏向。
 */
export function biasPresets(portal: PrototypePortal): readonly { readonly id: PrototypeBiasId; readonly labelKey: MessageKey }[] {
  return presetsOf(portal)
}

/**
 * 取某一端预设偏向的展示词典键。
 * @param portal - 目标端。
 * @param id - 预设偏向标识。
 * @returns 偏向名称的词典键；未知标识回落到该端第一个预设。
 */
export function biasLabelKey(portal: PrototypePortal, id: PrototypeBiasId): MessageKey {
  const presets = presetsOf(portal)
  return presets.find(preset => preset.id === id)?.labelKey ?? presets[0]?.labelKey ?? 'prototypePage.biasTool'
}

function defaultBiasId(portal: PrototypePortal): PrototypeBiasId {
  return portal === 'admin' ? 'admin' : 'tool'
}

/**
 * 把业务偏向解析成素材库规则；自定义文本为空时回落到该端默认预设。
 * @param portal - 目标端。
 * @param bias - 当前偏向选择。
 * @returns 推荐库、不推荐库与默认设备。
 */
export function biasRuleFor(portal: PrototypePortal, bias: PrototypeBiasSelection): PrototypeBiasRule {
  if (bias.kind === 'custom') {
    const text = bias.text.trim()
    if (text === '') {
      const fallback = BIAS_RULES[defaultBiasId(portal)]
      return {
        portal,
        id: defaultBiasId(portal),
        labelKey: biasLabelKey(portal, defaultBiasId(portal)),
        customText: '',
        recommendedLibraryId: fallback.recommendedLibraryId,
        avoidLibraryIds: fallback.avoidLibraryIds,
        device: portal === 'admin' ? 'desktop' : 'mobile',
      }
    }
    const custom = CUSTOM_BIAS_RULES[portal]
    return {
      portal,
      id: 'custom',
      labelKey: null,
      customText: text,
      recommendedLibraryId: custom.recommendedLibraryId,
      avoidLibraryIds: custom.avoidLibraryIds,
      device: portal === 'admin' ? 'desktop' : 'mobile',
    }
  }
  const definition = BIAS_RULES[bias.id]
  return {
    portal,
    id: bias.id,
    labelKey: biasLabelKey(portal, bias.id),
    customText: '',
    recommendedLibraryId: definition.recommendedLibraryId,
    avoidLibraryIds: definition.avoidLibraryIds,
    device: portal === 'admin' ? 'desktop' : 'mobile',
  }
}

/** 稳定排序只依赖推荐与不推荐清单，不读取当前选中项。 */
export interface PrototypeLibraryRanking {
  readonly recommendedLibraryId: string
  readonly avoidLibraryIds: readonly string[]
}

/**
 * 按「推荐 → 其余 → 不推荐」稳定排序素材库。
 *
 * 同一档内保持输入顺序，因此点击选中任何库都不会让卡片位置跳动。
 * @param libraries - 当前可用素材库。
 * @param ranking - 推荐与不推荐清单。
 * @returns 排好序的新数组。
 */
export function rankLibraries<L extends { readonly id: string }>(
  libraries: readonly L[],
  ranking: PrototypeLibraryRanking,
): readonly L[] {
  const rankOf = (id: string): number => {
    if (id === ranking.recommendedLibraryId) return 0
    if (ranking.avoidLibraryIds.includes(id)) return 2
    return 1
  }
  return libraries
    .map((library, index) => ({ library, index, rank: rankOf(library.id) }))
    .sort((left, right) => left.rank - right.rank || left.index - right.index)
    .map(entry => entry.library)
}

/** 选中不推荐素材库时的温和提示。 */
export interface PrototypeBiasMismatch {
  readonly messageKey: MessageKey
  readonly libraryId: string
  readonly recommendedLibraryId: string
  /** 预设偏向的词典键；自定义偏向为 null。 */
  readonly biasLabelKey: MessageKey | null
  /** 自定义偏向原文；预设偏向为空串。 */
  readonly biasLabelText: string
}

/**
 * 判断当前素材库是否落在业务偏向的不推荐清单里。
 * @param rule - 当前偏向规则。
 * @param libraryId - 当前选中的素材库标识。
 * @param libraries - 当前可用素材库；未知库不做判断。
 * @returns 错配提示；能搭配时返回 null。
 */
export function biasMismatch(input: {
  readonly rule: PrototypeBiasRule
  readonly libraryId: string
  readonly libraries: readonly { readonly id: string }[]
}): PrototypeBiasMismatch | null {
  const library = input.libraries.find(item => item.id === input.libraryId)
  if (library === undefined) return null
  if (!input.rule.avoidLibraryIds.includes(library.id)) return null
  return {
    messageKey: 'prototypePage.regenMismatch',
    libraryId: library.id,
    recommendedLibraryId: input.rule.recommendedLibraryId,
    biasLabelKey: input.rule.labelKey,
    biasLabelText: input.rule.customText,
  }
}

/** 场景到业务偏向的初值映射：需求文本只在首次打开弹窗时参与一次。 */
const SCENE_TO_USER_BIAS: Readonly<Record<PrototypeSceneId, PrototypeBiasId>> = {
  mall: 'mall',
  community: 'community',
  tool: 'tool',
  dashboard: 'dashboard',
  admin: 'tool',
  game: 'community',
}

const SCENE_TO_ADMIN_BIAS: Readonly<Record<PrototypeSceneId, PrototypeBiasId>> = {
  mall: 'admin',
  community: 'admin',
  tool: 'tool',
  dashboard: 'dashboard',
  admin: 'admin',
  game: 'tool',
}

/**
 * 按需求正文推断某一端的初始业务偏向；之后完全由用户在弹窗里选择。
 * @param portal - 目标端。
 * @param requirements - 需求标题与正文。
 * @returns 该端的初始偏向。
 */
export function inferBias(
  portal: PrototypePortal,
  requirements: readonly PrototypeRecommendationRequirement[],
): PrototypeBiasId {
  const scene = inferScene(requirementsText(requirements))
  return portal === 'admin' ? SCENE_TO_ADMIN_BIAS[scene] : SCENE_TO_USER_BIAS[scene]
}
