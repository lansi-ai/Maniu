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

/** 原型面向的设备形态。 */
export type PrototypeDevice = 'desktop' | 'mobile'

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

/** 一条场景规则：关键词、默认设备与各端推荐素材库。 */
export interface PrototypeSceneRule {
  readonly id: PrototypeSceneId
  readonly labelKey: MessageKey
  readonly keywords: readonly string[]
  readonly device: PrototypeDevice
  readonly userLibraryId: string
  readonly adminLibraryId: string
}

/** 场景词表；关键词命中次数决定场景，同分按 `PROTOTYPE_SCENES` 顺序取第一个。 */
export const PROTOTYPE_SCENE_RULES: readonly PrototypeSceneRule[] = [
  {
    id: 'mall',
    labelKey: 'prototypePage.sceneMall',
    keywords: ['商城', '电商', '零售', '购物', '下单', '支付', '商品', '促销', '优惠券', '门店'],
    device: 'mobile',
    userLibraryId: 'soft-card',
    adminLibraryId: 'crisp-compact',
  },
  {
    id: 'admin',
    labelKey: 'prototypePage.sceneAdmin',
    keywords: ['后台', '管理', '审批', '流程', '权限', '组织', '员工', '报销', '合同', '台账', 'ERP', 'CRM'],
    device: 'desktop',
    userLibraryId: 'minimal-linear',
    adminLibraryId: 'crisp-compact',
  },
  {
    id: 'tool',
    labelKey: 'prototypePage.sceneTool',
    keywords: ['工具', '工作台', '编辑器', '文档', '知识库', '协作', 'SaaS', '效率', '笔记', '项目'],
    device: 'desktop',
    userLibraryId: 'modern-glass',
    adminLibraryId: 'crisp-compact',
  },
  {
    id: 'dashboard',
    labelKey: 'prototypePage.sceneDashboard',
    keywords: ['看板', '报表', '数据', '统计', '指标', '图表', '分析', '监控', '增长'],
    device: 'desktop',
    userLibraryId: 'modern-glass',
    adminLibraryId: 'crisp-compact',
  },
  {
    id: 'community',
    labelKey: 'prototypePage.sceneCommunity',
    keywords: ['社区', '内容', '帖子', '动态', '关注', '评论', '资讯', '直播', '粉丝'],
    device: 'mobile',
    userLibraryId: 'soft-card',
    adminLibraryId: 'crisp-compact',
  },
  {
    id: 'game',
    labelKey: 'prototypePage.sceneGame',
    keywords: ['游戏', '关卡', '角色', '战斗', '装备', '抽奖', '养成', '积分', '排行'],
    device: 'mobile',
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
): PrototypePortalPlan {
  return {
    portal,
    sceneId: rule.id,
    sceneLabelKey: rule.labelKey,
    libraryId: pickLibraryId(portal === 'user' ? rule.userLibraryId : rule.adminLibraryId, libraries),
    device: portal === 'admin' ? 'desktop' : rule.device,
    darkTheme: true,
  }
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
  const portals: PrototypePortalPlan[] = []
  if (scope !== 'admin') portals.push(planOf('user', rule, input.libraries))
  if (scope !== 'user') portals.push(planOf('admin', rule, input.libraries))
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
