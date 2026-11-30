/**
 * 5 套零配置全栈项目模板。
 *
 * 每套模板都是一份可直接 `node server.mjs` 启动的最小应用：`node:http` 提供
 * `/api/health` 与通用资源接口，`node:sqlite` 的 `DatabaseSync` 落盘 `data/app.db`，
 * `public/index.html` 真实连通这些接口。模板源码不依赖任何外部包，释放后即可在
 * 桌面端受控预览服务里启动；设计系统与需求正文一并释放，后续可直接进入二开流程。
 */

import type {
  ProjectTemplateCategory,
  ProjectTemplateDefinition,
  ProjectTemplateFile,
  ProjectTemplatePortal,
} from './types.js'

interface ProjectSeed {
  readonly title: string
  readonly status: string
  readonly note: string
}

interface LibrarySkin {
  readonly name: string
  readonly accent: string
  readonly accentFg: string
  readonly canvas: string
  readonly surface: string
  readonly subtle: string
  readonly fg: string
  readonly muted: string
  readonly border: string
  readonly radius: string
  readonly controlRadius: string
  readonly darkCanvas: string
  readonly darkSurface: string
  readonly darkSubtle: string
  readonly darkFg: string
  readonly darkMuted: string
  readonly darkBorder: string
  readonly designSpec: string
}

interface BuiltinTemplateConfig {
  readonly id: string
  readonly name: string
  readonly summary: string
  readonly category: ProjectTemplateCategory
  readonly portal: ProjectTemplatePortal
  readonly libraryId: string
  readonly prototypeTemplateId: string
  readonly modules: readonly string[]
  readonly resource: string
  readonly resourcePlaceholder: string
  readonly statuses: readonly string[]
  readonly seeds: readonly ProjectSeed[]
  readonly goal: string
  readonly roles: string
  readonly flow: readonly string[]
  readonly rules: readonly string[]
  readonly boundaries: string
  readonly acceptance: readonly string[]
}

const LIBRARY_SKINS: Readonly<Record<string, LibrarySkin>> = {
  'soft-card': {
    name: '柔和卡片',
    accent: '#E1251B',
    accentFg: '#FFFFFF',
    canvas: '#F4F5F7',
    surface: '#FFFFFF',
    subtle: '#F5F5F7',
    fg: '#111827',
    muted: '#6B7280',
    border: 'rgba(17, 24, 39, 0.08)',
    radius: '18px',
    controlRadius: '999px',
    darkCanvas: '#0D0E11',
    darkSurface: '#181A20',
    darkSubtle: '#22252E',
    darkFg: '#F9FAFB',
    darkMuted: '#9CA3AF',
    darkBorder: 'rgba(255, 255, 255, 0.08)',
    designSpec: `# 柔和卡片

## 设计原则与定位
轻盈、亲和、高转化。浅灰画布托起大圆角纯白卡片，弱化硬边框，适合零售、生活服务与内容社区。

## 核心组件契约
- primary 用品牌红承载唯一主行动，secondary 用浅灰底承托并列操作。
- 卡片圆角 18px，按钮全圆角，控件高度 40px，可点击热区不低于 40px。
- 状态标签使用胶囊形 soft 底色，避免高饱和实心色块。

## 反模式禁令
- 禁止桌面页面写死 390px 窄壳。
- 禁止在内容卡片上堆叠多层阴影。`,
  },
  'modern-glass': {
    name: '现代微光',
    accent: '#006FEE',
    accentFg: '#FFFFFF',
    canvas: '#F3F6FC',
    surface: '#FFFFFF',
    subtle: 'rgba(15, 23, 42, 0.045)',
    fg: '#11181C',
    muted: '#71717A',
    border: 'rgba(17, 24, 28, 0.1)',
    radius: '16px',
    controlRadius: '11px',
    darkCanvas: '#090B10',
    darkSurface: '#141923',
    darkSubtle: '#1E2533',
    darkFg: '#ECEDEE',
    darkMuted: '#8E8E98',
    darkBorder: 'rgba(255, 255, 255, 0.12)',
    designSpec: `# 现代微光

## 设计原则与定位
意图优先于装饰。柔和圆角、轻透表面与克制阴影建立层级，适合工具、SaaS 与预约类产品。

## 核心组件契约
- primary 使用品牌蓝实色，一屏最多一个主行动。
- 卡片圆角 16px、控件圆角 11px，控件高度 36px。
- 状态标签使用低饱和 soft 底色。

## 反模式禁令
- 禁止多层嵌套重阴影与生硬直角。
- 禁止用高饱和渐变覆盖语义色。`,
  },
  'crisp-compact': {
    name: '经典规整',
    accent: '#1D4ED8',
    accentFg: '#FFFFFF',
    canvas: '#F3F6FB',
    surface: '#FFFFFF',
    subtle: '#F8FAFC',
    fg: '#0F172A',
    muted: '#64748B',
    border: '#D6DFEC',
    radius: '6px',
    controlRadius: '4px',
    darkCanvas: '#0F141E',
    darkSurface: '#161D2B',
    darkSubtle: '#1D2638',
    darkFg: '#E2E8F0',
    darkMuted: '#94A3B8',
    darkBorder: '#2B364D',
    designSpec: `# 经典规整

## 设计原则与定位
信息效率与扫描速度优先。紧凑控件、小圆角与 1px 清晰边框，适合 CRM、审批流与数据台账。

## 核心组件契约
- primary 用企业蓝实色承载提交、审批等主路径。
- 控件高度 30px、控件圆角 4px、卡片圆角 6px，数字列使用等宽数字。
- 表格状态用 4px 小圆角矩形标签表达。

## 反模式禁令
- 禁止大圆角、大模糊玻璃与重阴影。
- 禁止无意义的装饰渐变与插画式空状态。`,
  },
  'minimal-linear': {
    name: '极简线性',
    accent: '#18181B',
    accentFg: '#FFFFFF',
    canvas: '#FAFAF9',
    surface: '#FFFFFF',
    subtle: '#F4F4F5',
    fg: '#18181B',
    muted: '#71717A',
    border: '#E4E4E7',
    radius: '8px',
    controlRadius: '6px',
    darkCanvas: '#09090B',
    darkSurface: '#111113',
    darkSubtle: '#18181B',
    darkFg: '#FAFAFA',
    darkMuted: '#A1A1AA',
    darkBorder: '#27272A',
    designSpec: `# 极简线性

## 设计原则与定位
纸墨极简主义。去阴影、去装饰，只靠对比度、1px 分割线与留白建立秩序，适合内容与效率工具。

## 核心组件契约
- primary 亮色用纯黑、暗夜用纯白。
- 卡片无阴影，只用 1px 细边框与留白区隔。
- 控件高度 32px，卡片圆角 8px。

## 反模式禁令
- 禁止多色渐变、彩色卡片底纹与投影堆叠。
- 禁止斑马纹表格与大面积高饱和强调色。`,
  },
}

const BUILTIN_CONFIGS: readonly BuiltinTemplateConfig[] = [
  {
    id: 'retail',
    name: '轻零售商城',
    summary: '手机商城 + 宽屏商品订单后台，内置商品与订单台账。',
    category: 'retail',
    portal: 'dual',
    libraryId: 'soft-card',
    prototypeTemplateId: 'retail-dual',
    modules: ['商品与分类', '订单与售后', '会员与营销', '库存与补货', '经营看板'],
    resource: '商品',
    resourcePlaceholder: '例如：山野茶礼盒',
    statuses: ['在售', '待上架', '已售罄'],
    seeds: [
      { title: '山野茶礼盒', status: '在售', note: '当季限定，库存 128 件' },
      { title: '手作香薰礼盒', status: '在售', note: '节日主推款' },
      { title: '轻量旅行包', status: '待上架', note: '等待主图与详情页' },
      { title: '晨间咖啡豆', status: '在售', note: '中度烘焙，250g' },
      { title: '亚麻家居服', status: '已售罄', note: '补货中，预计 3 天到仓' },
      { title: '桌面收纳盒', status: '在售', note: '第二件半价' },
      { title: '季节果篮', status: '待上架', note: '按周更新当季水果' },
    ],
    goal: '让顾客在手机上快速浏览商品并完成下单，让运营在宽屏后台维护商品与订单。',
    roles: '顾客浏览与购买；运营维护商品、库存和订单；客服处理售后。',
    flow: ['顾客从首页进入商品区，查看详情并加入购物车。', '顾客在底部抽屉确认数量与收货信息，提交订单。', '运营在商品订单后台核对库存、发货并处理售后。'],
    rules: ['商品必须填写名称、价格、库存与状态，价格不得为负数。', '库存不足时禁止下单，并提示可购数量。', '订单提交后状态从待支付流转到已支付，发货后流转到已发货。'],
    boundaries: '本期只做单店铺、单仓库；不做多规格 SKU 与复杂营销叠券。',
    acceptance: ['AC-1：当顾客提交有效订单时，系统应生成订单并扣减库存。', 'AC-2：当库存不足时，系统应禁用下单并给出剩余数量。', 'AC-3：当运营点击发货时，订单状态应变为已发货并记录时间。'],
  },
  {
    id: 'booking',
    name: '门店预约核销',
    summary: '时段预约 + 核销码 + 排班台，适合到店服务与门店履约。',
    category: 'booking',
    portal: 'dual',
    libraryId: 'modern-glass',
    prototypeTemplateId: 'booking-dual',
    modules: ['服务项目', '时段预约', '到店核销', '排班与员工', '预约看板'],
    resource: '预约',
    resourcePlaceholder: '例如：深度清洁 · 90 分钟',
    statuses: ['已预约', '待确认', '已核销'],
    seeds: [
      { title: '深度清洁', status: '已预约', note: '今天 14:00 · 张女士' },
      { title: '家电检修', status: '待确认', note: '明天 10:30 · 李先生' },
      { title: '头皮护理', status: '已核销', note: '今天 11:00 · 已完成' },
      { title: '肩颈理疗', status: '已预约', note: '今天 16:30 · 王先生' },
      { title: '宠物洗护', status: '待确认', note: '后天 09:00 · 陈女士' },
      { title: '门窗保养', status: '已核销', note: '昨天 15:00 · 已完成' },
    ],
    goal: '让顾客按服务时长选择可约时段并拿到核销码，让门店按排班完成到店核销。',
    roles: '顾客选择服务与时段；门店员工维护排班并核销；店长查看到店履约情况。',
    flow: ['顾客选择服务项目与门店，查看可约时段。', '顾客确认就诊/到店人与联系方式，生成预约与核销码。', '门店在预约台核对核销码，完成到店核销。'],
    rules: ['同一员工同一时段不能重复预约。', '已过期或已满的时段必须禁用并说明原因。', '核销码在核销前保持有效，核销后不可重复使用。'],
    boundaries: '本期不做跨门店调班与在线支付退款；排队叫号留到后续版本。',
    acceptance: ['AC-1：当顾客选择已被占用的时段时，系统应禁用该时段。', 'AC-2：当预约提交成功时，系统应生成唯一核销码。', 'AC-3：当员工核销后再次提交同一核销码时，系统应拒绝。'],
  },
  {
    id: 'crm',
    name: '客户与工单 CRM',
    summary: '客户公海 + 跟进记录 + 审批工作台，面向桌面端销售团队。',
    category: 'crm',
    portal: 'desktop',
    libraryId: 'crisp-compact',
    prototypeTemplateId: 'crm-desktop',
    modules: ['客户公海', '跟进记录', '工单与审批', '角色权限', '业绩看板'],
    resource: '客户',
    resourcePlaceholder: '例如：星桥科技',
    statuses: ['跟进中', '新线索', '已成交'],
    seeds: [
      { title: '星桥科技', status: '跟进中', note: '负责人：林知行 · 本周回访' },
      { title: '北辰设计', status: '新线索', note: '来源：官网表单' },
      { title: '云杉贸易', status: '已成交', note: '年度合同已签署' },
      { title: '山海文创', status: '跟进中', note: '等待方案确认' },
      { title: '鹿鸣教育', status: '新线索', note: '需要产品演示' },
      { title: '澄明医疗', status: '跟进中', note: '安全评估进行中' },
      { title: '远帆物流', status: '已成交', note: '续约待排期' },
    ],
    goal: '让销售在一个工作台里管理客户、跟进与审批，减少跨表查询和口头交接。',
    roles: '销售维护客户与跟进；主管审批折扣与合同；管理员配置角色权限。',
    flow: ['销售从公海领取客户并记录首次沟通。', '销售持续补充跟进记录，推进商机阶段。', '主管在审批台处理折扣/合同并回写结果。'],
    rules: ['客户必须归属到唯一负责人，转交时保留历史跟进。', '折扣超过阈值时必须走主管审批。', '已成交客户不能退回公海，除非管理员强制释放。'],
    boundaries: '本期不做自动外呼与外部广告平台同步；只保留手工导入。',
    acceptance: ['AC-1：当销售领取客户时，系统应写入负责人并记录时间。', 'AC-2：当折扣超过阈值时，系统应生成待审批工单。', 'AC-3：当审批通过时，客户阶段应同步为已成交。'],
  },
  {
    id: 'community',
    name: '知识专栏社区',
    summary: '双列信息流 + 内容详情 + 创作者中心，适合知识沉淀与专栏运营。',
    category: 'community',
    portal: 'mobile',
    libraryId: 'minimal-linear',
    prototypeTemplateId: 'community-mobile',
    modules: ['内容与专栏', '发布与审核', '互动与收藏', '创作者中心', '内容看板'],
    resource: '内容',
    resourcePlaceholder: '例如：如何搭建个人知识库',
    statuses: ['已发布', '草稿', '已归档'],
    seeds: [
      { title: '如何搭建个人知识库', status: '已发布', note: '收藏 128 · 评论 16' },
      { title: '一周工作复盘模板', status: '已发布', note: '收藏 86 · 评论 9' },
      { title: '远程协作的五个习惯', status: '草稿', note: '等待配图' },
      { title: '从零开始做专栏', status: '已发布', note: '收藏 64 · 评论 12' },
      { title: '内容创作者的选题库', status: '已归档', note: '已合并到新专栏' },
      { title: '把阅读变成可检索的笔记', status: '已发布', note: '收藏 201 · 评论 24' },
    ],
    goal: '让创作者低成本发布结构化内容，让读者在双列信息流里发现并收藏专栏。',
    roles: '读者浏览、收藏与评论；创作者发布与维护内容；运营审核与归档。',
    flow: ['读者在发现流浏览双列内容卡片。', '读者进入详情阅读并收藏或评论。', '创作者从向导发布内容，运营审核后进入信息流。'],
    rules: ['标题 2 到 40 字，正文不得为空。', '草稿只有作者可见，发布后进入审核队列。', '被归档的内容保留链接，但不再出现在发现流。'],
    boundaries: '本期不做付费订阅与直播；评论只支持一层回复。',
    acceptance: ['AC-1：当创作者保存草稿时，内容不应出现在公开信息流。', 'AC-2：当运营审核通过时，内容应进入发现流。', 'AC-3：当读者收藏时，收藏数应即时增加。'],
  },
  {
    id: 'kanban',
    name: '任务与记账看板',
    summary: '任务看板 + 记账 + 统计，适合小团队与个人项目经营。',
    category: 'kanban',
    portal: 'desktop',
    libraryId: 'modern-glass',
    prototypeTemplateId: 'productivity-desktop',
    modules: ['项目', '任务看板', '记账', '统计', '设置'],
    resource: '任务',
    resourcePlaceholder: '例如：完成支付回调联调',
    statuses: ['待办', '进行中', '已完成'],
    seeds: [
      { title: '完成支付回调联调', status: '进行中', note: '优先级：高 · 负责人：陈默' },
      { title: '梳理九月记账分类', status: '待办', note: '优先级：中' },
      { title: '评审首页改版', status: '已完成', note: '评审通过，待开发' },
      { title: '补齐移动端骨架', status: '进行中', note: '优先级：高' },
      { title: '整理周会待办', status: '待办', note: '每周一上午' },
      { title: '核对订阅支出', status: '已完成', note: '已同步到记账' },
    ],
    goal: '让团队在同一块看板里推进任务，并把项目收支沉淀成可回看的记录。',
    roles: '成员维护任务状态；负责人安排优先级；管理员维护项目与记账分类。',
    flow: ['成员创建任务并设置优先级与负责人。', '成员在看板与列表间切换，拖动或修改状态。', '负责人核对统计与记账记录，完成周度复盘。'],
    rules: ['任务必须归属一个项目，状态只能取待办、进行中、已完成。', '已完成任务再次编辑时保留完成时间。', '记账金额必须为非零数值并选择分类。'],
    boundaries: '本期不做多人实时协同光标与外部日历双向同步。',
    acceptance: ['AC-1：当成员修改任务状态时，看板与列表应同步更新。', 'AC-2：当任务被标记完成时，系统应记录完成时间。', 'AC-3：当记账金额为零时，系统应拒绝保存。'],
  },
]

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function defaultSkin(): LibrarySkin {
  const skin = LIBRARY_SKINS['modern-glass']
  if (skin === undefined) throw new Error('内置设计系统缺少 modern-glass')
  return skin
}

function skinOf(config: BuiltinTemplateConfig): LibrarySkin {
  return LIBRARY_SKINS[config.libraryId] ?? defaultSkin()
}

function slugOf(text: string, fallback: string): string {
  const slug = text.toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '')
  return slug === '' ? fallback : slug
}

function packageJson(config: BuiltinTemplateConfig, skin: LibrarySkin): string {
  return `${JSON.stringify({
    name: slugOf(config.id, 'lcoder-app'),
    version: '0.1.0',
    private: true,
    type: 'module',
    description: `${config.name} · ${skin.name} · 由 LCoder 项目模板生成`,
    scripts: {
      dev: 'node server.mjs',
      start: 'node server.mjs',
      seed: 'node data/seed.mjs',
    },
  }, null, 2)}\n`
}

const SERVER_SOURCE = `import { createServer } from 'node:http'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { extname, join, resolve, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const ROOT = process.cwd()
const PUBLIC_DIR = join(ROOT, 'public')
const DATA_DIR = join(ROOT, 'data')
const TEMPLATE_ID = '__TEMPLATE_ID__'
const STATUSES = __STATUSES__
const SEEDS = __SEEDS__

mkdirSync(DATA_DIR, { recursive: true })
const db = new DatabaseSync(join(DATA_DIR, 'app.db'))
db.exec('CREATE TABLE IF NOT EXISTS items (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, status TEXT NOT NULL, note TEXT NOT NULL DEFAULT \\'\\', created_at TEXT NOT NULL, updated_at TEXT NOT NULL)')
const existing = db.prepare('SELECT COUNT(*) AS count FROM items').get()
if (Number(existing.count) === 0) {
  const insert = db.prepare('INSERT INTO items (title, status, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
  const stamp = new Date().toISOString()
  for (const seed of SEEDS) insert.run(seed.title, seed.status, seed.note, stamp, stamp)
}

function now() {
  return new Date().toISOString()
}

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  response.end(body)
}

function readBody(request) {
  return new Promise((resolveBody, rejectBody) => {
    const chunks = []
    let size = 0
    request.on('data', (chunk) => {
      size += chunk.length
      if (size > 65536) {
        rejectBody(new Error('请求体过大，最多 64KB'))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => {
      if (size === 0) {
        resolveBody({})
        return
      }
      try {
        resolveBody(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        rejectBody(new Error('请求体必须是合法 JSON'))
      }
    })
    request.on('error', rejectBody)
  })
}

function normalizeStatus(value) {
  return STATUSES.includes(value) ? value : STATUSES[0]
}

function itemOf(row) {
  return {
    id: Number(row.id),
    title: String(row.title),
    status: String(row.status),
    note: String(row.note),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  }
}

function serveStatic(response, pathname) {
  const target = pathname === '/' ? join(PUBLIC_DIR, 'index.html') : resolve(PUBLIC_DIR, '.' + pathname)
  const insidePublic = target === PUBLIC_DIR || target.startsWith(PUBLIC_DIR + sep)
  if (!insidePublic || !existsSync(target)) {
    sendJson(response, 404, { error: '页面不存在' })
    return
  }
  const type = extname(target) === '.html' ? 'text/html; charset=utf-8' : 'application/octet-stream'
  response.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' })
  response.end(readFileSync(target))
}

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url || '/', 'http://127.0.0.1')
    if (url.pathname === '/api/health' && request.method === 'GET') {
      sendJson(response, 200, { ok: true, template: TEMPLATE_ID, now: now() })
      return
    }

    if (url.pathname === '/api/items') {
      if (request.method === 'GET') {
        const status = url.searchParams.get('status')
        const rows = status === null
          ? db.prepare('SELECT * FROM items ORDER BY id DESC').all()
          : db.prepare('SELECT * FROM items WHERE status = ? ORDER BY id DESC').all(status)
        sendJson(response, 200, { items: rows.map(itemOf) })
        return
      }
      if (request.method === 'POST') {
        const body = await readBody(request)
        const title = typeof body.title === 'string' ? body.title.trim() : ''
        if (title === '') {
          sendJson(response, 400, { error: '标题不能为空' })
          return
        }
        const status = normalizeStatus(typeof body.status === 'string' ? body.status : '')
        const note = typeof body.note === 'string' ? body.note.trim() : ''
        const stamp = now()
        const result = db.prepare('INSERT INTO items (title, status, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(title, status, note, stamp, stamp)
        const row = db.prepare('SELECT * FROM items WHERE id = ?').get(Number(result.lastInsertRowid))
        sendJson(response, 201, { item: itemOf(row) })
        return
      }
      sendJson(response, 405, { error: '不支持的方法' })
      return
    }

    const parts = url.pathname.split('/')
    if (parts[1] === 'api' && parts[2] === 'items' && parts[3] !== undefined) {
      const id = Number(parts[3])
      if (!Number.isInteger(id) || id <= 0) {
        sendJson(response, 400, { error: '条目编号不合法' })
        return
      }
      const current = db.prepare('SELECT * FROM items WHERE id = ?').get(id)
      if (current === undefined) {
        sendJson(response, 404, { error: '条目不存在' })
        return
      }
      if (request.method === 'PATCH') {
        const body = await readBody(request)
        const title = typeof body.title === 'string' ? body.title.trim() : String(current.title)
        if (title === '') {
          sendJson(response, 400, { error: '标题不能为空' })
          return
        }
        const status = body.status === undefined ? String(current.status) : normalizeStatus(String(body.status))
        const note = body.note === undefined ? String(current.note) : String(body.note).trim()
        db.prepare('UPDATE items SET title = ?, status = ?, note = ?, updated_at = ? WHERE id = ?').run(title, status, note, now(), id)
        const row = db.prepare('SELECT * FROM items WHERE id = ?').get(id)
        sendJson(response, 200, { item: itemOf(row) })
        return
      }
      if (request.method === 'DELETE') {
        db.prepare('DELETE FROM items WHERE id = ?').run(id)
        sendJson(response, 200, { deleted: true, id })
        return
      }
      sendJson(response, 405, { error: '不支持的方法' })
      return
    }

    if (request.method === 'GET') {
      serveStatic(response, url.pathname)
      return
    }
    sendJson(response, 404, { error: '接口不存在' })
  } catch (error) {
    sendJson(response, 400, { error: error instanceof Error ? error.message : '请求失败' })
  }
})

const port = Number(process.env.PORT || '0')
server.listen(port, '127.0.0.1', () => {
  const address = server.address()
  const actualPort = typeof address === 'object' && address !== null ? address.port : port
  console.log('LCODER_READY_URL=http://127.0.0.1:' + String(actualPort))
})

let closing = false
function shutdown() {
  if (closing) return
  closing = true
  server.close(() => {
    try { db.close() } catch {}
    process.exit(0)
  })
  setTimeout(() => process.exit(0), 1200).unref()
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
`

const SEED_SOURCE = `import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const SEEDS = __SEEDS__
const dataDir = join(process.cwd(), 'data')
mkdirSync(dataDir, { recursive: true })
const db = new DatabaseSync(join(dataDir, 'app.db'))
db.exec('DROP TABLE IF EXISTS items')
db.exec('CREATE TABLE items (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, status TEXT NOT NULL, note TEXT NOT NULL DEFAULT \\'\\', created_at TEXT NOT NULL, updated_at TEXT NOT NULL)')
const insert = db.prepare('INSERT INTO items (title, status, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
const stamp = new Date().toISOString()
for (const seed of SEEDS) insert.run(seed.title, seed.status, seed.note, stamp, stamp)
console.log('已写入 ' + String(SEEDS.length) + ' 条种子数据')
db.close()
`

const INDEX_HTML = `<!doctype html>
<html lang="zh-CN" data-theme="light">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>__TITLE__</title>
<style>
:root {
  --canvas: __CANVAS__;
  --surface: __SURFACE__;
  --subtle: __SUBTLE__;
  --fg: __FG__;
  --muted: __MUTED__;
  --border: __BORDER__;
  --accent: __ACCENT__;
  --accent-fg: __ACCENT_FG__;
  --radius: __RADIUS__;
  --control-radius: __CONTROL_RADIUS__;
  --shadow: 0 12px 32px rgba(15, 23, 42, 0.08);
}
[data-theme="dark"] {
  --canvas: __DARK_CANVAS__;
  --surface: __DARK_SURFACE__;
  --subtle: __DARK_SUBTLE__;
  --fg: __DARK_FG__;
  --muted: __DARK_MUTED__;
  --border: __DARK_BORDER__;
  --shadow: 0 12px 32px rgba(0, 0, 0, 0.42);
}
* { box-sizing: border-box; }
body {
  margin: 0;
  min-height: 100vh;
  background: var(--canvas);
  color: var(--fg);
  font: 14px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  -webkit-font-smoothing: antialiased;
}
button, input, select, textarea { font: inherit; }
.top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
  padding: 26px 28px 18px;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
}
.eyebrow { margin: 0 0 4px; color: var(--accent); font-size: 12px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; }
h1 { margin: 0; font-size: 24px; line-height: 1.3; }
.tagline { margin: 6px 0 0; color: var(--muted); max-width: 720px; }
.top-actions { display: flex; align-items: center; gap: 8px; }
.chip { display: inline-flex; align-items: center; height: 28px; padding: 0 11px; border-radius: 999px; background: var(--subtle); color: var(--muted); font-size: 12px; font-weight: 600; }
.chip.ok { color: #15803D; background: rgba(22, 163, 74, 0.12); }
main { display: grid; grid-template-columns: 320px minmax(0, 1fr); gap: 16px; padding: 18px 28px 32px; max-width: 1320px; margin: 0 auto; align-items: start; }
.panel { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); box-shadow: var(--shadow); padding: 16px; }
.panel h2 { margin: 0 0 12px; font-size: 15px; }
form { display: flex; flex-direction: column; gap: 10px; }
label { display: flex; flex-direction: column; gap: 5px; color: var(--muted); font-size: 12px; font-weight: 600; }
input, select, textarea {
  width: 100%;
  min-height: 38px;
  padding: 8px 11px;
  border: 1px solid var(--border);
  border-radius: var(--control-radius);
  background: var(--subtle);
  color: var(--fg);
  outline: none;
}
input:focus, select:focus, textarea:focus { border-color: var(--accent); box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 18%, transparent); }
button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 36px;
  padding: 0 14px;
  border: 1px solid transparent;
  border-radius: var(--control-radius);
  background: var(--subtle);
  color: var(--fg);
  font-weight: 600;
  cursor: pointer;
}
button.primary { background: var(--accent); color: var(--accent-fg); }
button.ghost { background: transparent; border-color: var(--border); }
button.danger { color: #B91C1C; background: rgba(185, 28, 28, 0.08); }
button:disabled { opacity: 0.5; cursor: not-allowed; }
.toolbar { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; margin-bottom: 12px; }
.toolbar h2 { margin: 0; }
.filters { display: flex; gap: 8px; flex-wrap: wrap; }
.filters input { width: 190px; min-height: 34px; }
.filters select { width: 130px; min-height: 34px; }
.chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 12px; }
.list { display: flex; flex-direction: column; gap: 10px; }
.item { display: grid; grid-template-columns: minmax(0, 1fr) 136px auto; gap: 10px; align-items: center; padding: 12px 14px; border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); }
.item h3 { margin: 0; font-size: 14px; }
.item p { margin: 3px 0 0; color: var(--muted); font-size: 12px; }
.item select { min-height: 34px; }
.notice { min-height: 20px; margin-top: 10px; color: var(--muted); font-size: 12px; }
.notice.error { color: #B91C1C; }
@media (max-width: 860px) {
  main { grid-template-columns: 1fr; padding: 14px; }
  .top { padding: 18px 16px 14px; }
  .item { grid-template-columns: 1fr; }
  .item select, .item button { width: 100%; }
  .filters input, .filters select { width: 100%; }
}
</style>
</head>
<body>
<header class="top">
  <div>
    <p class="eyebrow">__CATEGORY__</p>
    <h1>__TITLE__</h1>
    <p class="tagline">__TAGLINE__</p>
  </div>
  <div class="top-actions">
    <span class="chip" id="health">正在连接服务…</span>
    <button type="button" class="ghost" id="theme">暗夜</button>
  </div>
</header>
<main>
  <section class="panel">
    <h2>新增__RESOURCE__</h2>
    <form id="create-form">
      <label>名称<input id="create-title" name="title" placeholder="__RESOURCE_PLACEHOLDER__" required></label>
      <label>状态<select id="create-status" name="status"></select></label>
      <label>备注<textarea id="create-note" name="note" rows="3" placeholder="选填"></textarea></label>
      <button class="primary" type="submit">保存__RESOURCE__</button>
    </form>
    <div class="notice" id="create-notice"></div>
    <div class="chips">__MODULES__</div>
  </section>
  <section class="panel">
    <div class="toolbar">
      <h2>__RESOURCE__列表</h2>
      <div class="filters">
        <input id="search" placeholder="搜索名称或备注" aria-label="搜索">
        <select id="status-filter" aria-label="状态筛选"></select>
      </div>
    </div>
    <div class="list" id="list"></div>
    <div class="notice" id="list-notice"></div>
  </section>
</main>
<script>
(function () {
  var STATUSES = __STATUSES__
  var items = []
  var createForm = document.getElementById('create-form')
  var createTitle = document.getElementById('create-title')
  var createStatus = document.getElementById('create-status')
  var createNote = document.getElementById('create-note')
  var createNotice = document.getElementById('create-notice')
  var listNode = document.getElementById('list')
  var listNotice = document.getElementById('list-notice')
  var search = document.getElementById('search')
  var statusFilter = document.getElementById('status-filter')
  var health = document.getElementById('health')
  var themeButton = document.getElementById('theme')

  function fillStatuses(select, withAll) {
    if (withAll) {
      var all = document.createElement('option')
      all.value = ''
      all.textContent = '全部状态'
      select.appendChild(all)
    }
    for (var index = 0; index < STATUSES.length; index += 1) {
      var option = document.createElement('option')
      option.value = STATUSES[index]
      option.textContent = STATUSES[index]
      select.appendChild(option)
    }
  }
  fillStatuses(createStatus, false)
  fillStatuses(statusFilter, true)

  function setNotice(node, text, isError) {
    node.textContent = text
    node.className = isError ? 'notice error' : 'notice'
  }

  function request(path, options) {
    return fetch(path, options).then(function (response) {
      return response.json().catch(function () { return {} }).then(function (body) {
        if (!response.ok) throw new Error(body.error || '请求失败')
        return body
      })
    })
  }

  function loadHealth() {
    request('/api/health').then(function (body) {
      health.textContent = body.ok ? '服务正常' : '服务异常'
      health.className = body.ok ? 'chip ok' : 'chip'
    }).catch(function (error) {
      health.textContent = '服务未连接'
      health.className = 'chip'
      setNotice(listNotice, error.message, true)
    })
  }

  function matches(item) {
    var query = search.value.trim().toLowerCase()
    var status = statusFilter.value
    if (status !== '' && item.status !== status) return false
    if (query === '') return true
    return (item.title + ' ' + item.note).toLowerCase().indexOf(query) >= 0
  }

  function render() {
    listNode.textContent = ''
    var visible = items.filter(matches)
    if (visible.length === 0) {
      var empty = document.createElement('p')
      empty.className = 'notice'
      empty.textContent = '没有符合条件的__RESOURCE__'
      listNode.appendChild(empty)
      return
    }
    visible.forEach(function (item) {
      var card = document.createElement('article')
      card.className = 'item'
      var body = document.createElement('div')
      var title = document.createElement('h3')
      title.textContent = item.title
      var note = document.createElement('p')
      note.textContent = item.note || '暂无备注'
      body.appendChild(title)
      body.appendChild(note)
      var select = document.createElement('select')
      select.setAttribute('aria-label', item.title + ' 状态')
      STATUSES.forEach(function (status) {
        var option = document.createElement('option')
        option.value = status
        option.textContent = status
        option.selected = status === item.status
        select.appendChild(option)
      })
      select.addEventListener('change', function () {
        request('/api/items/' + item.id, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ status: select.value })
        }).then(function () {
          item.status = select.value
          setNotice(listNotice, '状态已更新：' + select.value, false)
        }).catch(function (error) {
          select.value = item.status
          setNotice(listNotice, error.message, true)
        })
      })
      var remove = document.createElement('button')
      remove.type = 'button'
      remove.className = 'danger'
      remove.textContent = '删除'
      remove.addEventListener('click', function () {
        if (!window.confirm('确定删除「' + item.title + '」吗？')) return
        request('/api/items/' + item.id, { method: 'DELETE' }).then(function () {
          items = items.filter(function (current) { return current.id !== item.id })
          render()
          setNotice(listNotice, '已删除', false)
        }).catch(function (error) {
          setNotice(listNotice, error.message, true)
        })
      })
      card.appendChild(body)
      card.appendChild(select)
      card.appendChild(remove)
      listNode.appendChild(card)
    })
  }

  function loadItems() {
    request('/api/items').then(function (body) {
      items = body.items || []
      render()
    }).catch(function (error) {
      setNotice(listNotice, error.message, true)
    })
  }

  createForm.addEventListener('submit', function (event) {
    event.preventDefault()
    var title = createTitle.value.trim()
    if (title === '') {
      setNotice(createNotice, '名称不能为空', true)
      return
    }
    request('/api/items', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: title, status: createStatus.value, note: createNote.value.trim() })
    }).then(function (body) {
      items.unshift(body.item)
      createForm.reset()
      createStatus.value = STATUSES[0]
      render()
      setNotice(createNotice, '已保存', false)
    }).catch(function (error) {
      setNotice(createNotice, error.message, true)
    })
  })

  search.addEventListener('input', render)
  statusFilter.addEventListener('change', render)

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme)
    themeButton.textContent = theme === 'dark' ? '亮色' : '暗夜'
  }
  var savedTheme = 'light'
  try { savedTheme = localStorage.getItem('lcoder-template-theme') || 'light' } catch (error) { savedTheme = 'light' }
  applyTheme(savedTheme)
  themeButton.addEventListener('click', function () {
    var next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark'
    applyTheme(next)
    try { localStorage.setItem('lcoder-template-theme', next) } catch (error) {}
  })

  loadHealth()
  loadItems()
})()
</script>
</body>
</html>
`

function statusOptionsFor(config: BuiltinTemplateConfig): string {
  return JSON.stringify(config.statuses).replaceAll('<', '\\u003c')
}

function serverSource(config: BuiltinTemplateConfig): string {
  return SERVER_SOURCE
    .replaceAll('__TEMPLATE_ID__', config.id)
    .replaceAll('__STATUSES__', statusOptionsFor(config))
    .replaceAll('__SEEDS__', JSON.stringify(config.seeds).replaceAll('<', '\\u003c'))
}

function seedSource(config: BuiltinTemplateConfig): string {
  return SEED_SOURCE.replaceAll('__SEEDS__', JSON.stringify(config.seeds).replaceAll('<', '\\u003c'))
}

function indexHtml(config: BuiltinTemplateConfig, skin: LibrarySkin): string {
  const modules = config.modules
    .map(module => `<span class="chip">${escapeHtml(module)}</span>`)
    .join('')
  return INDEX_HTML
    .replaceAll('__TITLE__', escapeHtml(config.name))
    .replaceAll('__TAGLINE__', escapeHtml(config.summary))
    .replaceAll('__CATEGORY__', escapeHtml(config.category))
    .replaceAll('__RESOURCE__', escapeHtml(config.resource))
    .replaceAll('__RESOURCE_PLACEHOLDER__', escapeHtml(config.resourcePlaceholder))
    .replaceAll('__MODULES__', modules)
    .replaceAll('__STATUSES__', statusOptionsFor(config))
    .replaceAll('__ACCENT__', skin.accent)
    .replaceAll('__ACCENT_FG__', skin.accentFg)
    .replaceAll('__CANVAS__', skin.canvas)
    .replaceAll('__SURFACE__', skin.surface)
    .replaceAll('__SUBTLE__', skin.subtle)
    .replaceAll('__FG__', skin.fg)
    .replaceAll('__MUTED__', skin.muted)
    .replaceAll('__BORDER__', skin.border)
    .replaceAll('__RADIUS__', skin.radius)
    .replaceAll('__CONTROL_RADIUS__', skin.controlRadius)
    .replaceAll('__DARK_CANVAS__', skin.darkCanvas)
    .replaceAll('__DARK_SURFACE__', skin.darkSurface)
    .replaceAll('__DARK_SUBTLE__', skin.darkSubtle)
    .replaceAll('__DARK_FG__', skin.darkFg)
    .replaceAll('__DARK_MUTED__', skin.darkMuted)
    .replaceAll('__DARK_BORDER__', skin.darkBorder)
}

function requirementTextFor(
  config: BuiltinTemplateConfig,
  projectName: string,
  customNote: string | undefined,
): string {
  const note = customNote?.trim() ?? ''
  return `# ${projectName} · ${config.name}

## 背景与目标
${config.goal}
${note === '' ? '' : `补充说明：${note}\n`}
## 适用角色与范围边界
${config.roles}
本期包含：${config.modules.join('、')}。
本期不做：${config.boundaries}

## 核心用户流程
${config.flow.map((step, index) => `${String(index + 1)}. ${step}`).join('\n')}

## 功能与业务规则
${config.rules.map(rule => `- 当相关条件满足时，系统应确保：${rule}`).join('\n')}
- 所有列表与表单都要提供空态、失败提示与重复提交保护。

## 权限、空态与异常边界
- 未登录或权限不足时，只展示只读信息与申请入口。
- 空列表展示明确的空态与创建入口，不显示伪造示例。
- 请求失败时保留当前输入并允许重试，不静默吞掉错误。

## 验收标准
${config.acceptance.map(item => `- ${item}`).join('\n')}
`
}

function designSystemFiles(skin: LibrarySkin): readonly ProjectTemplateFile[] {
  const tokensCss = `:root {
  --bg-canvas: ${skin.canvas};
  --bg-surface: ${skin.surface};
  --bg-subtle: ${skin.subtle};
  --bg-input: ${skin.surface};
  --fg: ${skin.fg};
  --fg-secondary: ${skin.fg};
  --fg-muted: ${skin.muted};
  --border: ${skin.border};
  --border-subtle: ${skin.border};
  --accent: ${skin.accent};
  --accent-fg: ${skin.accentFg};
  --accent-soft: color-mix(in srgb, ${skin.accent} 14%, transparent);
  --success: #15803D;
  --success-soft: rgba(21, 128, 61, 0.12);
  --warning: #B45309;
  --warning-soft: rgba(180, 83, 9, 0.12);
  --danger: #B91C1C;
  --danger-soft: rgba(185, 28, 28, 0.12);
  --radius-card: ${skin.radius};
  --radius-control: ${skin.controlRadius};
  --radius-pill: 999px;
  --control-h: 40px;
  --shadow-card: 0 12px 32px rgba(15, 23, 42, 0.08);
  --font-ui: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif;
}

[data-theme="dark"] {
  --bg-canvas: ${skin.darkCanvas};
  --bg-surface: ${skin.darkSurface};
  --bg-subtle: ${skin.darkSubtle};
  --bg-input: ${skin.darkSurface};
  --fg: ${skin.darkFg};
  --fg-secondary: ${skin.darkFg};
  --fg-muted: ${skin.darkMuted};
  --border: ${skin.darkBorder};
  --border-subtle: ${skin.darkBorder};
  --accent-soft: color-mix(in srgb, ${skin.accent} 24%, transparent);
  --shadow-card: 0 12px 32px rgba(0, 0, 0, 0.42);
}
`
  const baseCss = `* { box-sizing: border-box; }
body { margin: 0; background: var(--bg-canvas); color: var(--fg); font-family: var(--font-ui); }
.ui-card { background: var(--bg-surface); border: 1px solid var(--border); border-radius: var(--radius-card); box-shadow: var(--shadow-card); padding: 16px; }
.ui-btn { min-height: var(--control-h); padding: 0 14px; border: 0; border-radius: var(--radius-control); font: inherit; font-weight: 600; cursor: pointer; }
.ui-btn-primary { background: var(--accent); color: var(--accent-fg); }
.ui-input { min-height: var(--control-h); padding: 0 11px; border: 1px solid var(--border); border-radius: var(--radius-control); background: var(--bg-input); color: var(--fg); }
`
  return [
    { path: '.spec/design-system/tokens.css', content: tokensCss },
    { path: '.spec/design-system/base.css', content: baseCss },
    { path: '.spec/design-system/DESIGN.md', content: `${skin.designSpec}\n` },
    {
      path: '.spec/design-system/manifest.json',
      content: `${JSON.stringify({
        name: skin.name,
        version: 1,
        files: ['tokens.css', 'base.css', 'DESIGN.md', 'manifest.json'],
      }, null, 2)}\n`,
    },
  ]
}

function filesFor(config: BuiltinTemplateConfig): readonly ProjectTemplateFile[] {
  const skin = skinOf(config)
  return [
    { path: 'package.json', content: packageJson(config, skin) },
    { path: 'server.mjs', content: serverSource(config) },
    { path: 'public/index.html', content: indexHtml(config, skin) },
    { path: 'data/seed.mjs', content: seedSource(config) },
    ...designSystemFiles(skin),
  ]
}

function definitionOf(config: BuiltinTemplateConfig): ProjectTemplateDefinition {
  return {
    id: config.id,
    name: config.name,
    category: config.category,
    portal: config.portal,
    libraryId: config.libraryId,
    prototypeTemplateId: config.prototypeTemplateId,
    summary: config.summary,
    modules: [...config.modules],
    builtin: true,
    files: filesFor(config),
    requirementText: requirementTextFor(config, config.name, undefined),
  }
}

/** 5 套官方项目模板；顺序即模板库默认顺序。 */
export const BUILTIN_PROJECT_TEMPLATES: readonly ProjectTemplateDefinition[] =
  BUILTIN_CONFIGS.map(definitionOf)

/**
 * 取某个素材库对应的设计系统种子文件。
 * @param libraryId - 素材库真实 id；未知 id 回退到 modern-glass。
 * @returns 四份设计系统文件。
 */
export function builtinDesignSystemFiles(libraryId: string): readonly ProjectTemplateFile[] {
  return designSystemFiles(LIBRARY_SKINS[libraryId] ?? defaultSkin())
}

/**
 * 按模板、项目名与补充说明生成 6 段式 MVP 需求正文。
 * @param template - 内置模板定义。
 * @param projectName - 用户输入的项目名。
 * @param customNote - 可选补充说明。
 * @returns Markdown 需求正文。
 */
export function builtinRequirementText(
  template: ProjectTemplateDefinition,
  projectName: string,
  customNote?: string,
): string {
  const config = BUILTIN_CONFIGS.find(item => item.id === template.id)
  if (config === undefined) return template.requirementText
  return requirementTextFor(config, projectName, customNote)
}
