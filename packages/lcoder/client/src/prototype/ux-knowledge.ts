/**
 * 原生离线 UX 知识库：核心原则、行业设计配方与组件模式。
 *
 * 全部是静态数据与轻量分词打分，不读网络、不读磁盘；同一输入必然得到同一结果。
 * 提示词只按需注入一小段参考，避免整份规范挤占上下文；简单改字改色不命中任何条目。
 */

import type { PrototypeDevice, PrototypeSceneId } from './recommend.ts'

/** 一条通用 UX 原则。 */
export interface UxCorePrinciple {
  readonly id: string
  readonly name: string
  /** 一句可直接执行的约束，注入提示词时保持精简。 */
  readonly detail: string
}

/** 6 条全局 UX 原则；与具体行业无关，所有原型都应满足。 */
export const UX_CORE_PRINCIPLES: readonly UxCorePrinciple[] = [
  {
    id: 'contrast',
    name: '高对比与亮暗自适应',
    detail: '亮暗两套主题共用同一套令牌，正文对比度不低于 4.5:1，不用浅灰字压白底。',
  },
  {
    id: 'hit-area',
    name: '可点热区不小于 44px',
    detail: '按钮、图标与列表整行的可点热区不小于 44×44px，小图标补透明内边距。',
  },
  {
    id: 'icons',
    name: '内联 SVG 图标纪律',
    detail: '图标一律用内联 SVG 加 currentColor，随文字变色，不用 emoji 或外链图标。',
  },
  {
    id: 'states',
    name: '完整交互态与校验',
    detail: '交互补齐 hover、active、disabled、loading 与行内校验，空数据给空态而不是空白表格。',
  },
  {
    id: 'layout',
    name: '移动单列与桌面三段式',
    detail: '移动端单列卡片流，桌面端左侧筛选加数据表加右侧详情，禁止把宽表压成竖排字。',
  },
  {
    id: 'offline',
    name: '零外链自包含',
    detail: '不引外部字体、图片与脚本，用渐变、内联 SVG 与文字排版撑起视觉。',
  },
]

/** 一条行业设计配方，`recommendedScene` 复用现有原型场景。 */
export interface IndustryDesignRecipe {
  readonly id: string
  readonly name: string
  readonly keywords: readonly string[]
  readonly recommendedScene: PrototypeSceneId
  readonly layoutGuidance: string
  readonly chartGuidance: string
  readonly antiPatterns: readonly string[]
}

/** 12 个高频行业的设计配方。 */
export const INDUSTRY_DESIGN_RECIPES: readonly IndustryDesignRecipe[] = [
  {
    id: 'ecommerce',
    name: '电商零售',
    keywords: ['商城', '电商', '零售', '购物', '商品', '订单', '支付', '促销', '优惠券', '购物车'],
    recommendedScene: 'mall',
    layoutGuidance: '移动两列商品卡加底部 Tab；桌面左侧筛选栏加商品表加右侧详情抽屉。',
    chartGuidance: 'GMV 趋势、下单转化漏斗与品类占比环图。',
    antiPatterns: ['首屏堆三段运营规则', '商品表压成竖排字', '裸色块代替商品封面'],
  },
  {
    id: 'o2o',
    name: '门店预约 O2O',
    keywords: ['门店', '预约', '到店', '核销', '团购', '外卖', '排班', '时段', '桌台'],
    recommendedScene: 'mall',
    layoutGuidance: '先选门店与日期再选时段，时段用宫格；桌面门店列表加预约日历加详情。',
    chartGuidance: '预约量热力、到店核销率与时段饱和度。',
    antiPatterns: ['预约与支付步骤割裂', '时段按钮小于 44px', '切换门店清空已填信息'],
  },
  {
    id: 'crm-erp',
    name: 'CRM / ERP',
    keywords: ['CRM', 'ERP', '客户', '销售', '采购', '合同', '审批', '台账', '员工', '权限'],
    recommendedScene: 'admin',
    layoutGuidance: '左侧分组导航加顶部搜索筛选加宽表，详情与表单统一走右侧抽屉。',
    chartGuidance: '客户漏斗、回款趋势与任务完成率。',
    antiPatterns: ['表格列挤成竖排', '表单与列表混在一屏', '弹窗套弹窗'],
  },
  {
    id: 'saas',
    name: 'SaaS 工作台',
    keywords: ['SaaS', '工作台', '协作', '效率', '文档', '项目', '任务', '团队', '模板'],
    recommendedScene: 'tool',
    layoutGuidance: '左侧工作区导航加顶部面包屑加主区工作台卡片，设置与成员独立成页。',
    chartGuidance: '活跃趋势、任务分布与用量进度条。',
    antiPatterns: ['工作台做成营销落地页', '卡片堆满没有主操作', '导航两层套娃'],
  },
  {
    id: 'bi',
    name: 'BI 看板',
    keywords: ['BI', '看板', '报表', '指标', '图表', '数据', '统计', '分析', '大屏'],
    recommendedScene: 'dashboard',
    layoutGuidance: '顶部时间与维度筛选，KPI 卡一行，主图表区加可下钻明细表。',
    chartGuidance: '趋势折线、同比环比、分布柱图与转化漏斗。',
    antiPatterns: ['无筛选的静态大屏', '饼图超过 6 类', '坐标轴缺单位'],
  },
  {
    id: 'community',
    name: '内容社区',
    keywords: ['社区', '内容', '帖子', '动态', '关注', '评论', '资讯', '直播', '发布', '粉丝'],
    recommendedScene: 'community',
    layoutGuidance: '移动信息流单列卡片加底部发布；桌面左导航加中列表加右详情。',
    chartGuidance: '互动趋势、内容转化与作者贡献排行。',
    antiPatterns: ['PRD 说明贴进首屏', '评论区没有空态', '点赞没有即时反馈'],
  },
  {
    id: 'healthcare',
    name: '医疗健康',
    keywords: ['医疗', '医院', '挂号', '就诊', '科室', '医生', '病历', '处方', '体检', '健康'],
    recommendedScene: 'admin',
    layoutGuidance: '挂号先选科室再选医生与时段；桌面科室树加医生表加排班详情。',
    chartGuidance: '号源余量、就诊量趋势与科室占比。',
    antiPatterns: ['时段可点却没有余量标识', '病历信息裸露在列表', '取消预约没有确认'],
  },
  {
    id: 'finance',
    name: '金融账务',
    keywords: ['金融', '账务', '会计', '记账', '对账', '资金', '流水', '余额', '发票', '贷款', '理财', '报表'],
    recommendedScene: 'dashboard',
    layoutGuidance: '账户总览 KPI 加流水表加对账详情抽屉，金额右对齐并使用等宽数字。',
    chartGuidance: '收支趋势、账龄分布与对账差异柱图。',
    antiPatterns: ['金额没有千分位与币种', '借贷方向只用颜色区分', '删除流水没有二次确认'],
  },
  {
    id: 'education',
    name: '教育培训',
    keywords: ['教育', '课程', '学员', '教学', '课堂', '考试', '题库', '作业', '培训', '学习'],
    recommendedScene: 'tool',
    layoutGuidance: '课程卡带章节进度与作业提交；桌面课程表加学员表格加成绩详情。',
    chartGuidance: '完课率、成绩分布与学习时长趋势。',
    antiPatterns: ['课程卡只有封面没有进度', '作业提交没有校验', '考试倒计时不可见'],
  },
  {
    id: 'logistics',
    name: '物流仓储',
    keywords: ['物流', '仓储', '库存', '仓库', '配送', '运单', '入库', '出库', '拣货', '发货'],
    recommendedScene: 'admin',
    layoutGuidance: '运单列表加状态时间轴加仓库分区；桌面筛选表加详情抽屉与批量操作。',
    chartGuidance: '履约时效、库存周转与异常运单趋势。',
    antiPatterns: ['状态时间轴缺当前节点', '库存不足没有预警', '批量操作没有确认'],
  },
  {
    id: 'iot',
    name: 'IoT 监控',
    keywords: ['IoT', '物联网', '设备', '传感器', '告警', '采集', '网关', '监控', '实时'],
    recommendedScene: 'dashboard',
    layoutGuidance: '设备卡网格加实时指标加告警列表；桌面设备树加主监控图加右告警栏。',
    chartGuidance: '实时曲线、告警趋势与设备在线率。',
    antiPatterns: ['数值刷新导致整页闪烁', '告警只用颜色区分', '无数据显示 0 而不是空态'],
  },
  {
    id: 'ai',
    name: 'AI 应用',
    keywords: ['AI', '大模型', '智能体', '对话', '聊天', '提示词', '推理', '生成', '知识库', '助手'],
    recommendedScene: 'tool',
    layoutGuidance: '对话主区加会话侧栏加输入区；流式输出带停止与重试，历史会话可切换。',
    chartGuidance: '调用量趋势、Token 用量与请求成功率。',
    antiPatterns: ['生成中没有 loading 与停止', '报错直接抛堆栈', '切换会话丢失上下文'],
  },
]

/** 一条组件级 UX 模式。 */
export interface ComponentUxPattern {
  readonly id: string
  readonly name: string
  readonly keywords: readonly string[]
  readonly structure: string
  readonly interaction: string
  readonly tokenTips: string
}

/** 10 条高频组件模式，全部落到现有设计令牌。 */
export const COMPONENT_UX_PATTERNS: readonly ComponentUxPattern[] = [
  {
    id: 'carousel',
    name: '轮播 Banner',
    keywords: ['轮播', '轮播图', 'Banner', '横幅', '首屏轮播', 'Swiper', 'Carousel'],
    structure: '全宽 16:9 卡放 3 到 5 帧，圆点指示器加左右箭头。',
    interaction: '自动轮播 4 到 5 秒，悬停或触摸暂停，可左右滑动，点击整帧进入详情。',
    tokenTips: '圆角用 --radius-card，背景用 --bg-surface，指示器选中态用 --accent。',
  },
  {
    id: 'icon-grid',
    name: '金刚区',
    keywords: ['金刚区', '图标宫格', '快捷入口', '功能入口', '九宫格', 'Icon Grid'],
    structure: '移动 4 列、桌面 6 到 8 列等分，每项一个图标加 2 到 5 字单行名称。',
    interaction: '整格可点，按下有缩放反馈，超过一屏可横向滑动。',
    tokenTips: '图标用 currentColor，间距走 --space-*，不写死像素。',
  },
  {
    id: 'card-grid',
    name: '双列卡片',
    keywords: ['双列', '双列卡', '商品卡', '卡片网格', '网格', 'Card Grid'],
    structure: '移动两列等宽卡：封面、两行标题、价格与状态、独立操作按钮。',
    interaction: '卡片与按钮分别可点，收藏与加购即时切换并给轻提示。',
    tokenTips: '封面用渐变或内联 SVG，圆角用 --radius-card，价格用 --text-primary。',
  },
  {
    id: 'filter-sort',
    name: '筛选排序',
    keywords: ['筛选', '排序', '过滤', '搜索排序', 'Filter', 'Sort'],
    structure: '顶部搜索框加筛选芯片加排序下拉，桌面收进左侧筛选栏。',
    interaction: '选项即点即筛，展示已选条件与清空，无结果时给空态。',
    tokenTips: '芯片选中态用 --accent 弱底，触控热区不小于 44px。',
  },
  {
    id: 'sticky-bar',
    name: '吸底操作栏',
    keywords: ['吸底', '底部操作', '操作栏', '结算栏', 'Sticky', '底部按钮'],
    structure: '移动底部固定操作栏：左侧合计或状态，右侧主按钮，预留安全区内边距。',
    interaction: '主按钮带 loading 与禁用态，滚动时不遮挡最后一条内容。',
    tokenTips: '背景用 --bg-surface，上边线用 --border-subtle，主按钮用 --accent。',
  },
  {
    id: 'stepper',
    name: '步骤向导',
    keywords: ['步骤', '向导', '步骤条', '分步', 'Stepper', 'Wizard'],
    structure: '顶部 3 到 4 步进度条加当前步表单，上一步与下一步在底部。',
    interaction: '校验通过才可下一步，回退保留已填值，提交后展示结果页。',
    tokenTips: '当前步用 --accent，完成步用对勾内联 SVG，禁用态降低对比。',
  },
  {
    id: 'kpi',
    name: 'KPI 卡',
    keywords: ['KPI', '指标卡', '统计卡', '数据卡', 'Metric'],
    structure: '一行 3 到 4 张卡：指标名、主数值、同比与迷你趋势。',
    interaction: '卡可点进明细，切换时间范围即时重算并显示加载骨架。',
    tokenTips: '数值用等宽数字，涨跌用文字加色彩双编码，圆角用 --radius-card。',
  },
  {
    id: 'search-table',
    name: '可搜索表格',
    keywords: ['表格', '可搜索表格', '数据表', '列表页', 'Table'],
    structure: '顶部搜索加筛选加批量操作，表头固定，操作列在最右侧。',
    interaction: '搜索防抖即时过滤，行可点开详情抽屉，勾选后批量操作才可用。',
    tokenTips: '行高不小于 44px，斑马纹用 --bg-surface 变体，不写裸色值。',
  },
  {
    id: 'sheet',
    name: '弹窗与底部抽屉',
    keywords: ['弹窗', '抽屉', '底部抽屉', 'Modal', 'Drawer', 'Sheet'],
    structure: '移动用底部抽屉，桌面用居中弹窗；标题、内容、主次按钮三段式。',
    interaction: '点遮罩或关闭可退出，Esc 关闭，危险操作二次确认并给反馈。',
    tokenTips: '优先调宿主 openSheet 或 openModal，圆角用 --radius-card，分隔线用 --border-subtle，阴影只用令牌。',
  },
  {
    id: 'empty-skeleton',
    name: '空状态与骨架',
    keywords: ['空状态', '空态', '骨架', '加载', '占位', 'Skeleton', 'Empty'],
    structure: '空态用内联 SVG 插图加一句说明加主操作；骨架按真实布局占位。',
    interaction: '加载先出骨架，失败给重试，空数据不显示 0 或空白表格。',
    tokenTips: '骨架用 --bg-surface 与 --border-subtle，避免闪烁与布局跳动。',
  },
]

/** 检索输入；`device` 决定原则条数，`portal` 只用于缺省设备推断。 */
export interface UxGuidanceQuery {
  readonly query: string
  readonly device?: PrototypeDevice | undefined
  readonly portal?: 'single' | 'user' | 'admin' | undefined
  /** 最多返回几条组件模式；缺省 2 条。 */
  readonly maxComponents?: number | undefined
}

/** 一次检索的结果；行业未达阈值时为 undefined。 */
export interface UxGuidanceBundle {
  readonly industry: IndustryDesignRecipe | undefined
  readonly components: readonly ComponentUxPattern[]
  readonly principles: readonly UxCorePrinciple[]
}

/** 命中阈值：一个双字中文关键词或两个短英文词即可入选。 */
const MIN_MATCH_SCORE = 4

/** 组件模式默认返回条数。 */
const DEFAULT_MAX_COMPONENTS = 2

/** 注入块总长上限，避免挤占提示词预算。 */
const MAX_BLOCK_CHARS = 600

/** 协作流单条组件要点上限。 */
const MAX_COMPONENT_TIP_CHARS = 180

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

/**
 * 单个关键词得分：中文走子串命中，英文与数字走词边界命中，避免 ai 命中 detail。
 * @param haystack - 已转小写的检索文本。
 * @param keyword - 原始关键词。
 * @returns 命中时返回 2 到 6 分，未命中为 0。
 */
function keywordScore(haystack: string, keyword: string): number {
  const needle = keyword.trim().toLowerCase()
  if (needle === '') return 0
  if (/^[a-z0-9][a-z0-9 .+-]*$/u.test(needle)) {
    const pattern = new RegExp(`(^|[^a-z0-9])${escapeRegExp(needle)}([^a-z0-9]|$)`, 'u')
    if (!pattern.test(haystack)) return 0
  } else if (!haystack.includes(needle)) {
    return 0
  }
  return 2 + Math.min(needle.length, 4)
}

function keywordsScore(haystack: string, keywords: readonly string[]): number {
  return keywords.reduce((total, keyword) => total + keywordScore(haystack, keyword), 0)
}

interface Scored<T> {
  readonly item: T
  readonly score: number
  readonly index: number
}

function rankByKeywords<T extends { readonly keywords: readonly string[] }>(
  items: readonly T[],
  haystack: string,
): readonly Scored<T>[] {
  return items
    .map((item, index) => ({ item, index, score: keywordsScore(haystack, item.keywords) }))
    .filter(entry => entry.score >= MIN_MATCH_SCORE)
    .sort((left, right) => right.score - left.score || left.index - right.index)
}

function principleOf(id: string): UxCorePrinciple {
  const found = UX_CORE_PRINCIPLES.find(item => item.id === id)
  if (found === undefined) throw new Error(`未知的 UX 原则：${id}`)
  return found
}

/**
 * 按设备挑 4 条原则并调整顺序：移动端先讲热区，桌面端先讲三段式布局。
 * @param device - 设备形态；缺省时管理端按桌面、其余按手机。
 * @param portal - 端标识，仅在设备缺省时参与推断。
 * @returns 4 条原则。
 */
function principlesForDevice(
  device: PrototypeDevice | undefined,
  portal: UxGuidanceQuery['portal'],
): readonly UxCorePrinciple[] {
  const resolved = device ?? (portal === 'admin' ? 'desktop' : 'mobile')
  if (resolved === 'desktop') {
    return ['contrast', 'layout', 'states', 'hit-area'].map(principleOf)
  }
  if (resolved === 'responsive') {
    return ['contrast', 'hit-area', 'layout', 'states'].map(principleOf)
  }
  return ['contrast', 'hit-area', 'states', 'layout'].map(principleOf)
}

/**
 * 按需求文本检索行业配方、组件模式与设备原则。
 *
 * 中文子串与英文词元分别加权，并列时按数据声明顺序稳定取第一条，
 * 因此同样的输入永远得到同样的结果；普通改字改色不会命中任何条目。
 * @param input - 检索文本、设备、端与组件条数上限。
 * @returns 最多 1 条行业、N 条组件与 3 到 4 条原则。
 */
export function retrieveUxGuidance(input: UxGuidanceQuery): UxGuidanceBundle {
  const haystack = input.query.trim().toLowerCase()
  const requested = Math.floor(input.maxComponents ?? DEFAULT_MAX_COMPONENTS)
  const maxComponents = Number.isFinite(requested) ? Math.max(0, requested) : DEFAULT_MAX_COMPONENTS
  const industry = rankByKeywords(INDUSTRY_DESIGN_RECIPES, haystack)[0]?.item
  const components = rankByKeywords(COMPONENT_UX_PATTERNS, haystack)
    .slice(0, maxComponents)
    .map(entry => entry.item)
  return {
    industry,
    components,
    principles: principlesForDevice(input.device, input.portal),
  }
}

/**
 * 把检索结果压成紧凑 Markdown；没有行业也没有组件时返回空串。
 * 输出总长严格不超过 600 字符，且不包含任何外链。
 * @param bundle - 检索结果。
 * @returns 可直接追加到提示词的块；无命中为空串。
 */
export function formatUxGuidanceBlock(bundle: UxGuidanceBundle): string {
  if (bundle.industry === undefined && bundle.components.length === 0) return ''
  const lines: string[] = []
  if (bundle.industry !== undefined) {
    const industry = bundle.industry
    lines.push(`行业·${industry.name}：布局 ${industry.layoutGuidance} 图表 ${industry.chartGuidance} 避免 ${industry.antiPatterns.slice(0, 3).join('、')}`)
  }
  for (const component of bundle.components) {
    lines.push(`组件·${component.name}：${component.structure}${component.interaction}${component.tokenTips}`)
  }
  if (bundle.principles.length > 0) {
    lines.push(`原则：${bundle.principles.map(item => item.detail).join(' ')}`)
  }
  let end = lines.length
  while (end > 1 && lines.slice(0, end).join('\n').length > MAX_BLOCK_CHARS) end -= 1
  return lines.slice(0, end).join('\n').slice(0, MAX_BLOCK_CHARS)
}

/**
 * 协作流只看组件模式：命中时给 1 条不超过 180 字的要点，否则返回空串。
 * @param bundle - 检索结果。
 * @returns 单条组件要点；未命中组件为空串。
 */
export function formatUxComponentTip(bundle: UxGuidanceBundle): string {
  const component = bundle.components[0]
  if (component === undefined) return ''
  const tip = `${component.name}：${component.structure}${component.interaction}${component.tokenTips}`
  if (tip.length <= MAX_COMPONENT_TIP_CHARS) return tip
  return `${tip.slice(0, MAX_COMPONENT_TIP_CHARS - 1)}…`
}
