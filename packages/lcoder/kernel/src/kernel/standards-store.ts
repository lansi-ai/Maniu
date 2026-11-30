/**
 * 规范文档库：`.spec/standards/` 下七份只写一次的团队规则，
 * 其中两份是手机端与桌面端页面母版，供蓝图与提示词按路径引用。
 *
 * 提示词不再内联整段规范，只留一行路径；规范正文由这里在规格库第一次出现时补齐。
 * 已经存在的文件一律跳过：人改过的口径比默认版重要，模型任务不该把它冲回去。
 *
 * 这里只补缺，不建 `.spec`——仓库还没立项时连规范库都不该出现。
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { writeFileAtomicSync } from './atomic-fs.js'
import { hasSpecRoot } from './spec-root.js'

/** 一份规范文档：相对 `.spec` 的路径与默认正文。 */
export interface StandardDoc {
  readonly path: string
  readonly content: string
}

const PRD_STANDARD = `# 需求正文标准（6 段式 Spec-Driven PRD）

每条需求正文固定包含以下 6 个二级章节，按顺序组织。

## 背景与目标
写清业务痛点、业务目标与可衡量效果。

## 适用角色与范围边界
写清目标角色、交付颗粒度定位（如轻量可用版 / 完整生产级）、本期包含（In Scope）、本期不做（Non-Goals，把容易被评审追问但本期不做的边缘项写清楚）与关联约束。

## 核心用户流程
写清 1–3 条端到端主流程，服务原型设计与研发对齐。

## 功能与业务规则
写清字段与数据口径，并使用 EARS 触发-响应句式表述规则：「当 <触发> 时，系统应 <响应>」或「在 <状态> 下，系统应 <约束>」。

## 权限、空态与异常边界
写清数据可见性与操作权限、空态/临界态表现，以及失败/防重/非法输入兜底。

## 验收标准
使用带编号 \`AC-1\`、\`AC-2\`… 的二元可测条件，句式为「当…且…时，应…」。

## 3 条正文红线

- 正文纯净：严禁把「评审意见回应表」「本轮修改了什么」等过程流水写进需求正文。
- 零模糊词：禁止出现“合理提示、适当限制、优雅处理”等不可测试表述。
- What ≠ How：聚焦可观测业务行为与口径，不写具体代码实现或数据库 DDL。

## 排版规则

- 一条一行：并列内容用无序列表分条，不用顿号、分号串成长句。
- 范围边界三段：本期包含 / 本期不做 / 关联约束各用粗体小标题加分条，每条约 40 字以内。
- 核心用户流程：每条主流程一个三级标题，步骤用有序列表，每步一句话。
- 功能与业务规则：每条 EARS 规则单独一条列表；字段多时用表格（字段 / 含义 / 取值与限制）。
- 权限、空态与异常：按「场景 → 表现」分条列出。
- 验收标准：每条 \`AC-n\` 单独一行。
- 每章节开头最多一句概述，其余内容进入列表。
- 排版只调整组织方式，不改变业务含义，也不放宽上面的红线。
`

const REVIEW_STANDARD = `# 需求评审标准

评审只出报告，不改需求正文、不改状态、不签契约、不推进任务、不调用过审命令。

## 四个评审维度

初评必须四个角度都写到，不能合并或省略：

1. 文档完备性：对照 6 段式 PRD 标准的 6 大维度（背景与目标、适用角色与范围边界、核心用户流程、功能与业务规则、权限/空态与异常边界、验收标准）检查目标、范围、流程、规则、边界与例外是否写全，缺什么。
2. 合理性：目标与手段是否匹配，约束、代价与优先级是否成立，EARS 触发-响应规则是否自洽、无歧义。
3. 需求角度：用户价值、使用场景、与已有需求的冲突或重复，以及权限/空态/异常边界与 AC-1 验收标准是否二元可测。
4. 技术实现角度：可行性、影响面、数据与接口、依赖与风险，同时检查正文是否越界写入具体代码实现或数据库 DDL。

## 初评与复评口径

- 初评：按上面四个维度逐项核查，指出缺失章节、未用 EARS 句式、缺少编号 AC-1 二元可测验收标准、混入「评审意见回应表」/修改流水、含模糊词（如“合理提示、适当限制、优雅处理”）或越界写代码/DDL 的条目，并给出位置与可执行修改建议。
- 复评（回归核验）：只做两件事——逐条核验上一轮被采纳的待改项是否已在最新正文落实；检查本次改稿是否引入新的逻辑矛盾或破坏既有验收标准（AC）。严禁重提上一轮已被拒绝或排除的问题，严禁在复评阶段发明新的低价值吹毛求疵或扩写范围。

## 防范围蔓延

- 严禁把需求正文中「本期不做（Non-Goals）」明确列出的边缘项当作缺失或待改项提出。
- 严禁突破需求既定的初始边界与交付颗粒度定位（如把轻量可用版强行拔高为完整生产级，或追加未约定的外围功能）。
- 单轮待改项聚焦最关键的问题，一般不超过 10 条，合并同类项、不凑数；每条 problem 与 suggestion 各控制在 1–2 句内。

## 收敛门槛

- \`high\` 仅用于阻塞性缺陷、逻辑矛盾或不可测的验收标准（AC）。
- 若无 \`high\` 级硬伤，\`conclusion\` 必须为 \`'可以确认'\`；整体已可交付时鼓励直接传 \`items: []\`。

## 与用户确认

- 在调用 \`requirement_review_draft\` 落盘前，若发现候选待改项，必须先用 \`ask_user_question\` 逐条或分批向用户确认每条候选问题「是否属于本期真实缺陷，还是非本期 / 刻意不做」。
- 用户确认为本期问题的写入 \`items\`。
- 用户判定为非本期 / 刻意不做的不得写入 \`items\`，改写入 \`dismissed\`（每条传 \`{ title, reason }\`），由内核记录到 \`REQ-xx.yaml\` 元数据，后续评审自动忽略。
- 若没有任何候选待改项，跳过 \`ask_user_question\`，直接调用 \`requirement_review_draft\`（\`conclusion: '可以确认'\`，\`items: []\`）。

## 视觉一致性

需求涉及界面、交互或视觉时，按 \`standards/visual-sync-standard.md\` 逐项核对，并把「令牌遵守、反模式禁令、页面结构与交互状态、暗夜主题与活原型一致」作为独立评审维度写入报告。
`

const TASK_DESIGN_STANDARD = `# 任务拆解与详细设计标准

## 拆解要求

- 每条任务对应一个可独立验收的业务结果，不按纯技术步骤堆叠。
- 每条任务写 description、grade、rules、depends_on、scope.allowed_paths、track 与 requirement。
- 每条任务必须标一条交付轨，只能取 \`.spec/project.yaml\` 已登记的轨（内置轨加项目追加轨）。
- 空仓时第一条任务必须是「项目基础框架与脚手架」，所有功能任务在 depends_on 里依赖它；已有可运行框架只补实际缺口。
- 岗位建议只写建议：不分配岗位、不改任务状态；分配由人确认后经 \`/task_assign\` 执行。

## 待确认阶段：## 详细设计

任务描述先用 1~2 段简洁易懂的人话，说清「这条任务要做成什么业务功能、完成后用户能看到什么效果」。严禁在正文里写「按 P-03 方案 A」这类内部编号黑话（方案编号只填在 proposal 字段）。

概述后追加 \`## 详细设计\` 二级标题。详细设计回答「系统怎么运转」，读者是产品、业务与评审；严禁出现文件路径、函数名或类名、接口地址、数据库表字段、技术栈与命令——这些留给确认推进时再补的 \`## 技术实施细节\`。

详细设计按小标题 + 列表组织，依次写：

1. 业务流程：有序列表，把先后顺序与分支写清。
2. 系统规则：每条写成「当…时，系统应…」，写清状态、数值与校验；数字写明，禁止「合理」「适当」等模糊措辞。
3. 空态与异常：没数据、权限不足、重复操作、中途失败时用户各看到什么。
4. 用户能看到的结果（可选，最多 3 条）。
5. 本任务不做：明确排除项，避免范围蔓延。

限长：每个小标题最多 8 条，每条约 60 字以内，整段详细设计约 800 字以内；写不下就提示「建议拆成更小的任务」，不要硬塞；同一规则不要重复。在「待确认」阶段不需要提前写底层实现步骤、具体函数名或代码规范。

## 推进到待开发：## 技术实施细节

任务即将由人拍板进入「待开发」时，在详细设计之后**追加** \`## 技术实施细节\` 二级标题，写清精确的文件落点（并更新 \`allowed_paths\`）、接口/数据字段约定、命令以及可验证的验收标准。

- 保留简洁易懂的人话目标与已有的 \`## 详细设计\`，不得覆盖、合并或改写详细设计。
- 若详细设计与本次技术实现不一致，以详细设计为准，并在回复里明确指出不一致点。
- 页面布局、交互与视觉样式严格与对应原型保持一致。
`

const PROTOTYPE_STANDARD = `# 原型标准（单文件离线 HTML）

## 文件与依赖

- 产出完整单文件 HTML：内联 CSS 与自包含内联 \`<script>\`，零外部依赖、无 \`<script src>\`、无 http(s) 外链、不调用 \`fetch\`/\`XMLHttpRequest\`/\`WebSocket\`/\`eval\`/\`window.open\`。
- 零外链：用内联 SVG、柔和渐变卡片与文字排版代替图片；禁止灰色占位框、破图 \`<img>\` 与任何 http(s) 资源。
- 离线可交互：导航切换、弹窗与抽屉、表单提交、筛选、删除与状态切换都能直接点击生效，并给出轻量 Toast 或行内提示反馈。

## 信息架构

- 真实多页面应用架构（单文件 SPA）：提供清晰的侧边栏或顶部导航，按真实信息架构拆分独立页面视图，同一时刻只展示当前激活的一个视图。
- 表单与列表分离，新建/编辑放在独立视图、居中弹窗或右侧抽屉里，点击「+ 新建」或「编辑」才打开；不把大表单、大表格与统计卡片全堆在一屏上下滚动。
- 严禁把「需求要点 / 验收口径 / 背景与目标 / 状态机说明」等 PRD 文档元信息画成软件界面卡片，只呈现真实终端用户会看到的界面；业务应用不硬塞官网式 Hero 广告横幅与营销页脚。

## 版式与交互

- 手机端底部导航严格使用 4 到 5 个等分 Tab（\`grid-template-columns: repeat(N, 1fr)\`），禁止横向溢出滚动，严禁渲染出 \`undefined\` 文本占位。
- 点击底部任意 Tab 必须立刻把主视图切到对应真实页面，严禁拦截 Tab 弹出半屏菜单或导航抽屉；同一 Tab 下有多个子功能时，用页面顶部可横向滑动的二级 Tab / 分段标签或页内入口卡片切换。
- 手机端严禁多列 \`<table>\` 展示商品、订单或流水：mobile 或视口小于 520px 时，商品用移动端商品卡片或 2 列商品网格（封面/图标 + 右侧横排标题、价格、状态标签与独立操作按钮），订单与流水用卡片行或键值列表；严禁任何列被压成 1–2 字一行的竖排文字。
- 导航分组去套娃：按 navGroup 渲染时，若某分组下只有 1 个功能模块，直接渲染单行可点击菜单项，禁止「分组标题 + 缩进同名子项」两层结构。
- 禁止页面顶部堆大段规则说明：不得把 PRD 操作说明整段贴到首屏；规则放进表单占位提示、行内校验或确认弹窗，首屏直接呈现真实商品与核心操作。
- 覆盖需求正文里的真实产品功能点，自然融入业务术语与关键词；示例数据真实可信，至少覆盖 3 到 6 条典型记录。
- 脚本防错红线：所有 \`getElementById\`/\`querySelector\` 结果读写属性前必须先判空（如 \`if (el) el.textContent = ...\`）；严禁在表单 \`reset\` 事件监听里再次调用 \`form.reset()\` 引发死循环；确保脚本引用的每个 \`id\` 在 HTML 中都存在；表单提交使用 \`event.preventDefault()\` 避免整页刷新。

## 登录态

需求包含登录、找回密码或账号认证（以及带权限管理的后台端）时，必须完整实现登录页与关键子流程：首屏默认进入已登录态，顶部或个人中心提供「退出登录 / 查看登录页」入口，登录页支持一键体验登录并返回主界面。

## 分片契约

- 外壳先提交：导航、\`#app-view\` 视图容器、\`window.__lcoderStore\` 共享 Mock 数据与 \`window.__lcoderModules = {}\` 渲染注册表；路由用 \`window.__lcoderRoute(featureId)\`。
- 外壳绝不预先写 \`data-feature\` 模块容器，功能内容由后续分片提交。
- 每个功能用 \`window.__lcoderModules['<功能id>'] = function () { ... }\` 注册渲染函数，渲染出的模块容器必须带 \`data-feature="<功能id>"\`；不要重新定义 \`window.__lcoderModules = {}\`。
- 分片复用外壳里的 \`window.__lcoderStore\`；数据改动直接写回该对象，切到其他功能或另一端时能看到同一份数据。

## 严禁空壳

严禁「敬请期待 / 功能开发中 / 暂未实现 / TODO / coming soon」占位；每个模块都要有真实数据与可点击的交互，表单校验、筛选、弹窗与操作反馈都要真正生效。
`

const VISUAL_SYNC_STANDARD = `# 视觉同步标准

涉及 UI 的设计、实现与评审都必须遵守；唯一真相源是 \`.spec/design-system/\` 下的设计系统包与活原型。

## 开工前必读

- 先用 \`file_read\` 读取 \`.spec/design-system/tokens.css\` 与 \`.spec/design-system/DESIGN.md\`。
- 双端产品分别读取 \`.spec/design-system/user/\` 与 \`.spec/design-system/admin/\` 下的同名文件（外加 \`base.css\`、\`manifest.json\`）。
- 同时读取活原型 \`.spec/prototypes/__project__/index.html\`（需求级原型在 \`.spec/prototypes/<需求编号>/index.html\`），以它核对页面结构、交互状态与暗夜主题。

## 令牌与映射

- 页面所有颜色、圆角、边框、阴影、间距与控件高度都必须引用设计令牌，不出现裸色值与魔法数字。
- 必须原样保留并复用注入的 CSS 变量与 \`.ui-*\` 基础类，不得改名、删减或另存一份。
- 禁止覆盖主色、圆角、边框、阴影与间距体系，禁止重新发明配色或组件形态；页面自有样式只负责排布与业务内容。
- 跨框架（React / Vue / Tailwind / Flutter / 小程序 / 桌面端）时，把设计令牌映射到该框架的主题配置或 CSS 变量；禁止硬编码魔法色值与圆角，禁止私自发明与设计系统冲突的样式。
- 双端产品两端各持一整套令牌：用户端样式只能写在 \`.portal-user\` 作用域内，管理端只能写在 \`.portal-admin\` 作用域内，禁止跨作用域泄漏或相互覆盖。

## 视觉一致性检查（4 项）

1. 令牌遵守：颜色、圆角、间距全部来自设计系统，无魔法值。
2. 反模式禁令：没有与 \`DESIGN.md\` 冲突的样式、配色或组件形态。
3. 页面结构与交互状态：与活原型一致，视图拆分、弹窗/抽屉与反馈状态都能对应上。
4. 暗夜主题与活原型一致：亮暗切换实时生效，覆盖层完整。

缺少任一项核对就不能给出通过结论。
`

const UI_PATTERNS_MOBILE = `# 手机端页面母版（6 套 + 自由排版）

每个手机端功能在蓝图里用 \`pattern\` 指定母版，取值来自下面 6 个 id；没有匹配形态时填 \`custom\`。
母版只规定结构，颜色、圆角、阴影与间距全部取自设计系统令牌与注入的 \`.ui-*\` 积木，禁止另起配色。

## 通用红线

- 触控区不小于 44px；底部固定 4 到 5 个等分 Tab，点击立即切换主视图。
- 严禁多列 \`<table>\`：记录与流水一律用 \`.ui-record-list\` / \`.ui-record-card\` 或键值行。
- 弹窗、表单确认与详情抽屉一律调用宿主 \`window.__lcoderOpenSheet(options)\`；禁止手写全屏遮罩、\`position: fixed\` 浮层或 \`document.body.appendChild\`。
- 「我的 / 个人中心 / 功能入口」优先 \`.ui-icon-grid\` 四列图标宫格：每项一个图标徽章 + 2 到 5 字名称，不堆说明小字。
- 顶部二级分类用 \`.ui-subtabs\` / \`.ui-subtab\`，吸顶横滑并给当前项加 \`.is-active\`。

## mobile.home

适用场景：已登录首页、工作台聚合页、消息与快捷入口总览。
结构要点：欢迎与核心数值的 \`.ui-hero-card\` → \`.ui-kpi-strip\` 三项指标 → \`.ui-icon-grid\` 四列快捷入口 → 二级 Tab → \`.ui-card-grid-2\` 内容流。

\`\`\`html
<main class="page">
  <header class="ui-hero-card">
    <span class="ui-hero-eyebrow">欢迎回来</span>
    <strong class="ui-hero-value">核心数值</strong>
    <div class="ui-kpi-strip">
      <div class="ui-kpi"><strong class="ui-kpi-value">指标一</strong><span class="ui-kpi-label">说明</span></div>
      <div class="ui-kpi"><strong class="ui-kpi-value">指标二</strong><span class="ui-kpi-label">说明</span></div>
      <div class="ui-kpi"><strong class="ui-kpi-value">指标三</strong><span class="ui-kpi-label">说明</span></div>
    </div>
  </header>
  <section class="ui-card">
    <div class="ui-icon-grid">
      <button class="ui-icon-tile" type="button"><span class="ui-icon-badge">A</span><span class="ui-icon-label">入口一</span></button>
      <button class="ui-icon-tile" type="button"><span class="ui-icon-badge">B</span><span class="ui-icon-label">入口二</span></button>
      <button class="ui-icon-tile" type="button"><span class="ui-icon-badge">C</span><span class="ui-icon-label">入口三</span></button>
      <button class="ui-icon-tile" type="button"><span class="ui-icon-badge">D</span><span class="ui-icon-label">入口四</span></button>
    </div>
  </section>
  <nav class="ui-subtabs">
    <button class="ui-subtab is-active" type="button">全部</button>
    <button class="ui-subtab" type="button">分类一</button>
    <button class="ui-subtab" type="button">分类二</button>
  </nav>
  <section class="ui-card-grid-2">
    <article class="ui-media-card">
      <div class="ui-media-cover">A</div>
      <div class="ui-media-body">
        <strong class="ui-media-title">内容标题</strong>
        <div class="ui-media-meta"><span>补充信息</span><span class="ui-chip">状态</span></div>
      </div>
    </article>
    <article class="ui-media-card">
      <div class="ui-media-cover">B</div>
      <div class="ui-media-body">
        <strong class="ui-media-title">内容标题</strong>
        <div class="ui-media-meta"><span>补充信息</span><span class="ui-chip">状态</span></div>
      </div>
    </article>
  </section>
</main>
\`\`\`

## mobile.card-grid

适用场景：分类浏览、列表橱窗、双列卡片流与需要就地新建的记录。
结构要点：\`.ui-subtabs\` 分类 → \`.ui-card-grid-2\` 双列卡片（\`.ui-media-cover\` + 标题 + 状态），主操作放卡片内按钮，点开宿主弹窗。

\`\`\`html
<main class="page">
  <nav class="ui-subtabs">
    <button class="ui-subtab is-active" type="button">全部</button>
    <button class="ui-subtab" type="button">分类一</button>
  </nav>
  <section class="ui-card-grid-2">
    <article class="ui-media-card">
      <div class="ui-media-cover">A</div>
      <div class="ui-media-body">
        <strong class="ui-media-title">条目名称</strong>
        <div class="ui-media-meta"><span class="ui-chip ui-chip-accent">状态</span></div>
        <button class="ui-btn ui-btn-primary" type="button" data-open-sheet>办理</button>
      </div>
    </article>
  </section>
</main>
\`\`\`

## mobile.record-list

适用场景：订单、流水、审批记录、操作日志等会随条数增长的列表。
结构要点：顶部状态 \`.ui-subtabs\` → \`.ui-record-list\`；每条 \`.ui-record-card\` 用 \`.ui-record-top\` 放主信息与状态、\`.ui-record-sub\` 放时间与次要字段。

\`\`\`html
<main class="page">
  <nav class="ui-subtabs">
    <button class="ui-subtab is-active" type="button">全部</button>
    <button class="ui-subtab" type="button">状态一</button>
    <button class="ui-subtab" type="button">状态二</button>
  </nav>
  <section class="ui-record-list">
    <article class="ui-record-card">
      <div class="ui-record-top"><strong>记录标题</strong><span class="ui-chip ui-chip-success">已完成</span></div>
      <div class="ui-record-sub"><span>次要字段</span><span>时间</span></div>
    </article>
    <article class="ui-record-card">
      <div class="ui-record-top"><strong>记录标题</strong><span class="ui-chip ui-chip-warning">处理中</span></div>
      <div class="ui-record-sub"><span>次要字段</span><span>时间</span></div>
    </article>
  </section>
</main>
\`\`\`

## mobile.profile-grid

适用场景：我的、个人中心、账号与功能入口聚合。
结构要点：身份 \`.ui-hero-card\` → 三列资产 \`.ui-kpi-strip\` → 四列 \`.ui-icon-grid\` 功能入口 → \`.ui-setting-list\` 单行设置。入口名称保持 2 到 5 字单行，不加副标题小字。

\`\`\`html
<main class="page">
  <header class="ui-hero-card">
    <span class="ui-hero-eyebrow">当前账号</span>
    <strong class="ui-hero-title">用户名</strong>
    <div class="ui-kpi-strip">
      <div class="ui-kpi"><strong class="ui-kpi-value">数值一</strong><span class="ui-kpi-label">资产</span></div>
      <div class="ui-kpi"><strong class="ui-kpi-value">数值二</strong><span class="ui-kpi-label">资产</span></div>
      <div class="ui-kpi"><strong class="ui-kpi-value">数值三</strong><span class="ui-kpi-label">资产</span></div>
    </div>
  </header>
  <section class="ui-card">
    <div class="ui-icon-grid">
      <button class="ui-icon-tile" type="button"><span class="ui-icon-badge">A</span><span class="ui-icon-label">我的订单</span></button>
      <button class="ui-icon-tile" type="button"><span class="ui-icon-badge">B</span><span class="ui-icon-label">收货地址</span></button>
      <button class="ui-icon-tile" type="button"><span class="ui-icon-badge">C</span><span class="ui-icon-label">修改密码</span></button>
      <button class="ui-icon-tile" type="button"><span class="ui-icon-badge">D</span><span class="ui-icon-label">联系客服</span></button>
    </div>
  </section>
  <section class="ui-card">
    <div class="ui-setting-list">
      <button class="ui-setting-row" type="button"><span class="ui-setting-left"><span class="ui-icon-badge">E</span><span>系统设置</span></span><span class="ui-setting-value">›</span></button>
      <button class="ui-setting-row" type="button"><span class="ui-setting-left"><span class="ui-icon-badge">F</span><span>退出登录</span></span><span class="ui-setting-value">›</span></button>
    </div>
  </section>
</main>
\`\`\`

## mobile.detail

适用场景：单条记录详情、内容详情与需要在底部提交操作的对象页。
结构要点：头图或信息卡 → 标题与状态 → \`.ui-kv-row\` 键值信息 → 吸底主按钮唤起弹窗；字段多时直接滚动，不拆多列。

\`\`\`html
<main class="page">
  <div class="ui-media-cover">A</div>
  <section class="ui-card">
    <div class="ui-media-meta"><strong class="ui-media-title">详情标题</strong><span class="ui-chip ui-chip-accent">状态</span></div>
    <div class="ui-kv-row"><span>字段一</span><span>取值</span></div>
    <div class="ui-kv-row"><span>字段二</span><span>取值</span></div>
    <div class="ui-kv-row"><span>更新时间</span><span>时间</span></div>
  </section>
  <button class="ui-btn ui-btn-primary" type="button" data-open-sheet>发起操作</button>
</main>
\`\`\`

## mobile.form-step

适用场景：分步提交、信息补全与较长表单。
结构要点：顶部步骤条（\`.ui-subtabs\` 或胶囊）→ 每个步骤一组 \`.ui-form-group\` + \`.ui-form-label\` + \`.ui-input\` + \`.ui-form-hint\` → 底部主按钮；校验失败时用行内提示，保持当前步骤。

\`\`\`html
<main class="page">
  <nav class="ui-subtabs">
    <button class="ui-subtab is-active" type="button">第一步</button>
    <button class="ui-subtab" type="button">第二步</button>
  </nav>
  <form class="ui-card">
    <div class="ui-form-group">
      <label class="ui-form-label" for="field-a">字段一</label>
      <input class="ui-input" id="field-a" name="field-a" />
      <span class="ui-form-hint">填写要求</span>
    </div>
    <div class="ui-form-group">
      <label class="ui-form-label" for="field-b">字段二</label>
      <input class="ui-input" id="field-b" name="field-b" />
    </div>
    <button class="ui-btn ui-btn-primary" type="submit">下一步</button>
  </form>
</main>
\`\`\`

## custom

适用场景：强定制首页、地图、画布、时间轴等 6 套母版都装不下的形态。
要求：仍然只复用设计令牌与 \`.ui-*\` 积木；弹窗与抽屉仍走 \`window.__lcoderOpenSheet\`；不得手写全屏遮罩、\`document.body.appendChild\` 或多列 \`<table>\`。

## 宿主底部弹窗范例

\`\`\`html
<script>
document.addEventListener('click', function (event) {
  var trigger = event.target.closest('[data-open-sheet]')
  if (!trigger) return
  window.__lcoderOpenSheet({
    title: '新建记录',
    subtitle: '填写后保存',
    bodyHtml: '<div class="ui-form-group"><label class="ui-form-label">字段一</label><input class="ui-input" name="field-a" /></div>',
    primaryLabel: '保存',
    secondaryLabel: '取消',
    onPrimary: function () {
      // 校验通过返回 true（关闭）；未通过返回 false（保持打开并显示行内错误）。
      return false
    }
  })
})
</script>
\`\`\`
`

const UI_PATTERNS_DESKTOP = `# 桌面端页面母版（4 套 + 自由排版）

每个桌面端功能在蓝图里用 \`pattern\` 指定母版，取值来自下面 4 个 id；没有匹配形态时填 \`custom\`。
令牌、\`.ui-*\` 积木与设计系统作用域与手机端一致；桌面端按不小于 1280px 的宽屏排布。

## 通用红线

- 左侧固定导航 + 顶部操作栏 + 宽屏数据表格或列表；表格列宽充足，不把中文压成竖排。
- 表单与列表分离：新建/编辑放居中弹窗或右侧抽屉，一律调用宿主 \`window.__lcoderOpenModal(options)\`；禁止手写全屏遮罩与 \`document.body.appendChild\`。
- 筛选栏置于列表上方，筛选、分页与行操作都要真实可用。
- 状态用 \`.ui-chip\` 语义色，数字列使用等宽数字（\`.ui-table td\` 自带 tabular-nums 的风格令牌）。

## desktop.dashboard

适用场景：运营数据工作台、经营总览与待办聚合。
结构要点：顶部 KPI 卡片行（\`.ui-kpi-strip\` 包在 \`.ui-card\` 内或平铺四个 \`.ui-card\`）→ 主图表卡或趋势占位 → 待处理列表。

\`\`\`html
<main class="page">
  <section class="ui-card">
    <div class="ui-kpi-strip">
      <div class="ui-kpi"><span class="ui-kpi-label">指标一</span><strong class="ui-kpi-value">数值</strong></div>
      <div class="ui-kpi"><span class="ui-kpi-label">指标二</span><strong class="ui-kpi-value">数值</strong></div>
      <div class="ui-kpi"><span class="ui-kpi-label">指标三</span><strong class="ui-kpi-value">数值</strong></div>
    </div>
  </section>
  <section class="ui-card">
    <h3 class="ui-card-title"><span>待处理事项</span><span class="ui-muted">随时间更新</span></h3>
    <table class="ui-table">
      <thead><tr><th>编号</th><th>类型</th><th>申请人</th><th>状态</th><th>操作</th></tr></thead>
      <tbody>
        <tr><td>#1001</td><td>类型一</td><td>申请人</td><td><span class="ui-chip ui-chip-warning">待处理</span></td><td><button class="ui-btn ui-btn-primary" type="button" data-open-modal>审核</button></td></tr>
      </tbody>
    </table>
  </section>
</main>
\`\`\`

## desktop.crud-table

适用场景：成员、订单、内容等可筛选、可新增、可编辑的标准管理列表。
结构要点：顶部筛选与新增栏 → \`.ui-table\` 宽表 → 行内操作按钮唤起 \`.ui-card\` 表单弹窗；分页或加载更多放在表格下方。

\`\`\`html
<main class="page">
  <div class="ui-row">
    <input class="ui-input" placeholder="搜索关键字" aria-label="搜索关键字" />
    <button class="ui-btn ui-btn-secondary" type="button">筛选</button>
    <button class="ui-btn ui-btn-primary" type="button" data-open-modal>新建</button>
  </div>
  <section class="ui-card">
    <table class="ui-table">
      <thead><tr><th>编号</th><th>名称</th><th>负责人</th><th>状态</th><th>操作</th></tr></thead>
      <tbody>
        <tr><td>#1001</td><td>记录名称</td><td>负责人</td><td><span class="ui-chip ui-chip-success">正常</span></td><td><button class="ui-btn ui-btn-secondary" type="button" data-open-modal>编辑</button></td></tr>
      </tbody>
    </table>
  </section>
</main>
\`\`\`

## desktop.master-detail

适用场景：左列表右详情的审批、工单、会话与审核台。
结构要点：左侧 \`.ui-record-list\` 或窄列表选条目，右侧详情用 \`.ui-kv-row\` 分字段；主要操作放详情头部，二次确认走宿主弹窗。

\`\`\`html
<main class="page master-detail">
  <aside class="ui-record-list">
    <button class="ui-record-card" type="button"><div class="ui-record-top"><strong>记录标题</strong><span class="ui-chip">状态</span></div><div class="ui-record-sub"><span>摘要</span><span>时间</span></div></button>
  </aside>
  <section class="ui-card">
    <h3 class="ui-card-title"><span>详情标题</span><button class="ui-btn ui-btn-primary" type="button" data-open-modal>处理</button></h3>
    <div class="ui-kv-row"><span>字段一</span><span>取值</span></div>
    <div class="ui-kv-row"><span>字段二</span><span>取值</span></div>
  </section>
</main>
\`\`\`

## desktop.settings

适用场景：系统参数、业务规则与账号配置。
结构要点：按主题分组的 \`.ui-card\`，每组内用 \`.ui-form-row\` 两列字段 + \`.ui-form-label\` / \`.ui-form-hint\`；开关用 \`.ui-switch\`，底部固定保存栏。

\`\`\`html
<main class="page">
  <section class="ui-card">
    <h3 class="ui-card-title">基础参数</h3>
    <div class="ui-form-row">
      <div class="ui-form-group">
        <label class="ui-form-label" for="setting-a">参数一</label>
        <input class="ui-input" id="setting-a" name="setting-a" value="默认值" />
        <span class="ui-form-hint">取值范围与影响</span>
      </div>
      <div class="ui-form-group">
        <label class="ui-form-label" for="setting-b">参数二</label>
        <input class="ui-input" id="setting-b" name="setting-b" value="默认值" />
      </div>
    </div>
  </section>
  <footer class="ui-row">
    <button class="ui-btn ui-btn-secondary" type="button">重置</button>
    <button class="ui-btn ui-btn-primary" type="button">保存配置</button>
  </footer>
</main>
\`\`\`

## custom

适用场景：画布、看板、地图、时间轴等强定制工作区。
要求：仍然只复用设计令牌与 \`.ui-*\` 积木；弹窗与抽屉走 \`window.__lcoderOpenModal\`；不得手写全屏遮罩、\`document.body.appendChild\`，也不得退化成手机单列布局。

## 宿主居中弹窗范例

\`\`\`html
<script>
document.addEventListener('click', function (event) {
  var trigger = event.target.closest('[data-open-modal]')
  if (!trigger) return
  window.__lcoderOpenModal({
    title: '编辑记录',
    subtitle: '修改后立即生效',
    bodyHtml: '<div class="ui-form-group"><label class="ui-form-label">字段一</label><input class="ui-input" name="field-a" /></div>',
    primaryLabel: '保存',
    secondaryLabel: '取消',
    onPrimary: function () {
      // 校验通过返回 true（关闭）；未通过返回 false（保持打开）。
      return false
    }
  })
})
</script>
\`\`\`
`

/**
 * 七份规范文档的固定相对路径与默认正文，顺序即落盘顺序。
 */
export const STANDARD_DOCS: readonly StandardDoc[] = [
  { path: 'standards/prd-standard.md', content: PRD_STANDARD },
  { path: 'standards/review-standard.md', content: REVIEW_STANDARD },
  { path: 'standards/task-design-standard.md', content: TASK_DESIGN_STANDARD },
  { path: 'standards/prototype-standard.md', content: PROTOTYPE_STANDARD },
  { path: 'standards/visual-sync-standard.md', content: VISUAL_SYNC_STANDARD },
  { path: 'standards/ui-patterns-mobile.md', content: UI_PATTERNS_MOBILE },
  { path: 'standards/ui-patterns-desktop.md', content: UI_PATTERNS_DESKTOP },
]

/**
 * 补齐 `.spec/standards/` 下缺失的规范文档。
 *
 * `.spec` 还不存在时直接返回：规范库跟着立项走，不替空仓库创建规格根。
 * 已存在的文件不覆盖——人改过的口径优先于默认版。
 * @param specRoot - 会话解析出的规格根。
 */
export function ensureStandardDocs(specRoot: string): void {
  if (!hasSpecRoot(specRoot)) return
  for (const doc of STANDARD_DOCS) {
    const target = join(specRoot, ...doc.path.split('/'))
    if (existsSync(target)) continue
    writeFileAtomicSync(target, doc.content)
  }
}
