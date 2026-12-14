/** 原型生成提示词：把需求正文、设计系统基础样式块与参考图拼成给原型设计师的指令。 */

import { translate, type Translate } from '../locale.ts'
import type { StudioAnchorDraft } from '../prototype-studio/anchor-composer.tsx'
import { describeBlueprintFeature } from './blueprint.ts'
import type { PrototypeBlueprintFeature } from './blueprint.ts'
import type { PlannedPage } from './planner.ts'
import { DEFAULT_PROTOTYPE_LIBRARY, SHARED_SPECIMEN_BASE_CSS, type PrototypeLibrary } from './libraries.ts'
import type { PrototypeDevice } from './recommend.ts'
import type { PrototypeStyleSummary } from './remote.ts'
import { TEMPLATE_SCOPE_ID } from './remote.ts'
import type { RuntimeAuditIssue } from './runtime-audit.ts'
import type { PrototypeVisualAuditIssue } from '@maniu/desktop/contract'
import {
  templateDesignGuide,
  templateName,
  templateOutline,
  templatePageName,
  type PrototypeTemplate,
} from './templates.ts'
import { formatUxComponentTip, formatUxGuidanceBlock, retrieveUxGuidance } from './ux-knowledge.ts'

/** 一端原型生成配置：素材库、业务偏向、参考摘要、设备与主题。 */
export interface PrototypePortalPromptConfig {
  /** 单端原型，或双端里的一端。 */
  readonly portal: 'single' | 'user' | 'admin'
  readonly library: PrototypeLibrary
  /** 业务偏向标签，例如「商城零售」「企业后台」。 */
  readonly scene: string
  /** 自定义业务偏向原文；缺省时按 `scene` 注入。 */
  readonly businessStyle?: string | undefined
  /** 网页样式摘要或用户给出的参考描述；可选。 */
  readonly referenceText?: string | undefined
  readonly device: PrototypeDevice
  /** 是否同时产出暗夜主题；用户明确取消时才为 false。 */
  readonly darkTheme: boolean
}

/** 一条参考图的展示信息。 */
export interface PrototypeRefView {
  readonly path: string
  readonly name: string
  /** 上传时内存里的缩略图 data URL；重新载入后只有路径，没有字节。 */
  readonly dataUrl?: string
}

/** 元素级修改的选中上下文；来自独立预览窗口的点选上报。 */
export interface PrototypePatchContext {
  readonly domPath: string
  readonly html: string
  readonly css: string
  readonly instruction: string
}

/** 提示词输入。 */
export interface PrototypePromptInput {
  readonly requirementId: string
  readonly requirementTitle: string
  readonly requirementText: string
  readonly summary: PrototypeStyleSummary | undefined
  readonly refs: readonly PrototypeRefView[]
  /** 非空时进入元素修改模式，按选中的元素片段出 patch，而不是整页重生成。 */
  readonly patch?: PrototypePatchContext | undefined
  /** 选用的组件素材库；未传时保持向后兼容，默认使用 modern-glass 规范。 */
  readonly library?: PrototypeLibrary | undefined
  /** 单端或双端配置（1 或 2 项）；传了就忽略 `library`。 */
  readonly portals?: readonly PrototypePortalPromptConfig[] | undefined
}

/** 原型通用铁律的文档位置；提示词只引用，不重复整段规范。 */
const PROTOTYPE_STANDARD_REF = '`.spec/standards/prototype-standard.md`'

/**
 * 手机端排版铁律：窄屏禁止多列表格、导航套娃与首屏规则说明。
 * 三段提示词（整端、外壳、分片）共用同一条，避免各写一份口径。
 */
const MOBILE_LAYOUT_RULE = '手机端排版铁律（mobile 或视口 <520px 时按此渲染）：① 严禁用多列 `<table>` 展示商品、订单或流水——商品用移动端商品卡片或 2 列商品网格（封面/图标 + 右侧横排标题、价格、状态标签与独立操作按钮），订单与流水用卡片行或键值列表；严禁任何列被压成 1–2 字一行的竖排文字。② 导航分组去套娃：按 navGroup 渲染时，某分组下只有 1 个功能模块就直接渲染单行可点击菜单项，禁止「分组标题 + 缩进同名子项」两层结构。③ 禁止页面顶部堆大段规则说明：不得把 PRD 操作说明整段贴到首屏，规则放进表单占位提示、行内校验或确认弹窗，首屏直接呈现真实商品与核心操作。'

/** 模型提示词统一用中文口径解析内置模板文案。 */
const zhPromptTranslate: Translate = (key, params) => translate('zh', key, params)

/**
 * 把选中的行业/自建模板折成提示词里的结构参考与三条裁决。
 * @param template - 选中的模板。
 * @returns 提示词行；调用方按空行与现有段落拼接。
 */
function templateContextBlock(template: PrototypeTemplate): string[] {
  const portalLabel = template.portal === 'dual' ? '双端' : template.portal === 'mobile' ? '纯手机' : '纯桌面'
  const pageLines = template.pages.map((page) => {
    const pagePortal = page.portal === 'user' ? '用户端' : page.portal === 'admin' ? '管理端' : '单端'
    const note = page.layoutNote?.trim() ?? ''
    const layout = note === '' ? '' : `（本页布局说明：${note}）`
    return `- ${pagePortal}：${templatePageName(page, template, zhPromptTranslate)} → ${page.pattern}${layout}`
  })
  const lines = [
    '',
    '【参考模板结构】',
    `模板：${templateName(template, zhPromptTranslate)}（${portalLabel}）`,
    '页面与母版映射：',
    ...pageLines,
  ]
  const guide = templateDesignGuide(template, zhPromptTranslate)
  if (guide !== '') {
    lines.push('模板设计规范（仅作体验参考）：', guide)
  }
  const outline = templateOutline(template, zhPromptTranslate)
  if (outline.length > 0) {
    lines.push(`需求骨架参考：${outline.join('、')}`)
  }
  lines.push(
    '',
    '【模板裁决（三条）】',
    '1. 需求正文优先：模板只提供布局结构与视觉参考，业务字段、流程与规则一律以需求正文为准。',
    '2. 按需增删模块：需求未覆盖的模板页面一律裁掉；缺少的页面用 10 套母版或 custom 补齐，不为了凑模板硬造页面。',
    '3. 禁止业务串味：标题、字段与示例数据 100% 按需求重写，禁止把模板里的示例文案或业务对象带进新页面。',
  )
  return lines
}

/** 手机端母版规范路径；提示词只引用，不内联全文。 */
const UI_PATTERNS_MOBILE_REF = '`.spec/standards/ui-patterns-mobile.md`'

/** 桌面端母版规范路径；提示词只引用，不内联全文。 */
const UI_PATTERNS_DESKTOP_REF = '`.spec/standards/ui-patterns-desktop.md`'

/**
 * 页面母版与宿主弹窗的硬约束：按端引用对应规范，并禁止手写全屏遮罩。
 * @param resolved - 已解析的端配置。
 * @returns 提示词里的母版与弹窗约束行。
 */
function patternRules(resolved: ResolvedPortals): string[] {
  const usesMobile = resolved.configs.some(config => config.device !== 'desktop')
  const usesDesktop = resolved.configs.some(config => config.device !== 'mobile')
  const lines: string[] = []
  if (usesMobile) {
    lines.push(`手机端与自适应页面按 ${UI_PATTERNS_MOBILE_REF} 选择页面母版（mobile.home / mobile.card-grid / mobile.record-list / mobile.profile-grid / mobile.detail / mobile.form-step，特殊形态用 custom），只按路径引用该规范，不重复整段骨架。`)
  }
  if (usesDesktop) {
    lines.push(`桌面端页面按 ${UI_PATTERNS_DESKTOP_REF} 选择页面母版（desktop.dashboard / desktop.crud-table / desktop.master-detail / desktop.settings，特殊形态用 custom），只按路径引用该规范，不重复整段骨架。`)
  }
  lines.push('弹窗、表单确认与详情抽屉一律优先调用宿主 `window.__lcoderOpenSheet(options)` / `window.__lcoderOpenModal(options)`；禁止手写全屏遮罩、`position: fixed` 浮层与 `document.body.appendChild`。')
  if (usesMobile) {
    lines.push('手机端「我的 / 个人中心 / 功能入口」优先 `.ui-icon-grid` 四列图标宫格：每项一个图标徽章 + 2 到 5 字单行名称，禁止每项堆说明小字。')
  }
  return lines
}

/**
 * 按端注入的形态铁律：手机端、桌面端与自适应各有独立渲染口径，避免双端互相污染。
 * @param config - 该端的素材库、业务偏向与设备形态。
 * @returns 一段模型可读的形态约束。
 */
function deviceLayoutRule(config: PrototypePortalPromptConfig): string {
  const label = portalLabel(config)
  if (config.device === 'mobile') {
    return `【${label}形态铁律：手机端】按 390px 移动优先，只写手机 App / 小程序结构：禁止 PC 固定侧边栏；严禁用多列 \`<table>\` 展示商品、订单或账单，改用移动卡片列表、双列网格或键值列表，标题横排、价格突出、触控区不小于 44px；底部固定 4 到 5 个等分 Tab，点击任意 Tab 立刻把主视图切到对应页面，严禁拦截 Tab 弹半屏菜单或导航抽屉；同一 Tab 下有多个子功能时，用页面顶部可横向滑动的二级 Tab / 分段标签或页内入口卡片切换。已登录态的「首页」只呈现真实业务核心内容（业务概览、核心商品 / 快捷服务入口、近期动态）；「登录 / 找回密码 / 修改密码 / 账号切换 / 退出登录」等认证与账号管理入口一律收敛到「我的 / 个人中心」Tab，严禁在已登录首页首屏罗列登录与找回密码卡片。`
  }
  if (config.device === 'desktop') {
    return `【${label}形态铁律：桌面端】按不小于 1280px 的宽屏设计：左侧固定导航 + 顶部筛选与操作栏 + 宽屏数据表格（列宽充足、内容不换行成竖排）+ 右侧抽屉或居中弹窗承载表单与详情；不渲染手机底栏导航，也不退化成 390px 单列移动布局。`
  }
  return `【${label}形态：自适应（仅简单展示页）】同一份页面同时适配桌面与手机：桌面按宽屏布局，手机按 390px 单列布局，导航形态按断点切换；只用于简单展示页，不承载复杂业务操作。`
}

/**
 * 本次所有端是否包含手机或自适应形态；纯桌面端不注入手机端排版铁律。
 * @param resolved - 已解析的端配置。
 * @returns 需要手机端排版约束时为 true。
 */
function needsMobileLayout(resolved: ResolvedPortals): boolean {
  return resolved.configs.some(config => config.device !== 'desktop')
}

/** 需求文档超过这个行数或字节数就提示先看大纲、再分段精读。 */
const LARGE_DOC_LINES = 2000
const LARGE_DOC_BYTES = 128 * 1024

/**
 * 长文档提示：只依据调用方传入的正文判断长度，不额外读盘。
 * @param text - 当前需求正文。
 * @returns 需要分段精读时的提示；短文档返回空串。
 */
function largeDocHint(text: string | undefined): string {
  if (text === undefined || text.trim() === '') return ''
  const lines = text.split(/\r?\n/u).length
  if (lines <= LARGE_DOC_LINES && new TextEncoder().encode(text).length <= LARGE_DOC_BYTES) return ''
  return `\n注意：该需求文档较长（共 ${String(lines)} 行），请先调用 file_outline 或 file_search 定位章节，再按 file_read(offset, limit) 分段精读，切勿遗漏后半部分。`
}

/**
 * 需求正文的读取口径：只给路径，正文由模型按需读取。
 * @param requirementId - 需求编号。
 * @returns 路径与读取要求。
 */
function requirementDocRef(requirementId: string): string {
  return `需求正文路径：\`.spec/requirements/${requirementId}.md\`（请用 file_read 读取最新正文；请勿凭记忆猜测）`
}

/** 把样式摘要折成给模型的可读文本，不回传任何网页 HTML 原文。 */
export function styleSummaryText(summary: PrototypeStyleSummary | undefined): string {
  if (summary === undefined) return '（没有网页样式参考，按所选设计系统的令牌自行设计）'
  const lines = [
    `参考网页：${summary.url}`,
    `标题：${summary.title}`,
    `主色：${summary.colors.length === 0 ? '未识别' : summary.colors.join('、')}`,
    `字体：${summary.font === '' ? '未识别' : summary.font}`,
    `布局：${summary.layout === '' ? '未识别' : summary.layout}`,
    `按钮风格：${summary.buttonStyle === '' ? '未识别' : summary.buttonStyle}`,
    `正文节选：${summary.text}`,
  ]
  return lines.join('\n')
}

const SCOPE_ROOT_SELECTORS = new Set([':root', 'html', 'body'])

/** 去掉 CSS 注释，避免注释正文被当作选择器前缀。 */
function withoutComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

/** 找到与 `open` 处左花括号配对的右花括号。 */
function matchingBrace(css: string, open: number): number {
  let depth = 0
  for (let index = open; index < css.length; index += 1) {
    if (css[index] === '{') depth += 1
    if (css[index] === '}') {
      depth -= 1
      if (depth === 0) return index
    }
  }
  return css.length - 1
}

function scopedSelector(selector: string, scope: string): string {
  if (SCOPE_ROOT_SELECTORS.has(selector)) return scope
  if (selector === '*') return `${scope}, ${scope} *`
  if (selector.startsWith('[data-theme')) {
    const match = /^(\[[^\]]*\])\s*([\s\S]*)$/.exec(selector)
    if (match !== null) {
      const [, attribute = '', rest = ''] = match
      return rest === '' ? `${attribute} ${scope}` : `${attribute} ${scope} ${rest}`
    }
  }
  return `${scope} ${selector}`
}

function scopedSelectorList(prelude: string, scope: string): string {
  return prelude
    .split(',')
    .map(part => part.trim())
    .filter(part => part !== '')
    .map(part => scopedSelector(part, scope))
    .join(', ')
}

/**
 * 给一套设计系统 CSS 的每个选择器加上作用域前缀，让双端各自持有完整令牌。
 *
 * `:root`、`html`、`body` 映射到作用域元素本身，`*` 覆盖作用域自身与后代，
 * `[data-theme="dark"]` 变成「暗夜祖先下的作用域」；`@media` 递归处理，
 * `@keyframes` 等自带作用域的规则原样保留。
 * @param css - 一套设计系统的 `tokensCss + 基础层 + baseCss`。
 * @param scope - 作用域选择器，如 `.portal-user`。
 * @returns 全部选择器都已限定的 CSS。
 */
export function scopeDesignSystemCss(css: string, scope: string): string {
  const source = withoutComments(css)
  const output: string[] = []
  let index = 0
  while (index < source.length) {
    const open = source.indexOf('{', index)
    if (open === -1) {
      const tail = source.slice(index).trim()
      if (tail !== '') output.push(tail)
      break
    }
    const prelude = source.slice(index, open).trim()
    const close = matchingBrace(source, open)
    const body = source.slice(open + 1, close)
    if (prelude.startsWith('@media') || prelude.startsWith('@supports') || prelude.startsWith('@layer')) {
      output.push(`${prelude} {${scopeDesignSystemCss(body, scope)}}`)
    } else if (prelude.startsWith('@')) {
      output.push(`${prelude} {${body}}`)
    } else if (prelude !== '') {
      output.push(`${scopedSelectorList(prelude, scope)} {${body}}`)
    }
    index = close + 1
  }
  return output.join('\n')
}

/**
 * 拼一套设计系统的必用基础样式块：令牌源 + 统一基础层 + 风格增强。
 * @param library - 选用的设计系统。
 * @returns 可直接内联进 `<style>` 的 CSS。
 */
export function designSystemBaseCss(library: PrototypeLibrary): string {
  return [
    library.tokensCss.trim(),
    SHARED_SPECIMEN_BASE_CSS.trim(),
    library.baseCss.trim(),
  ].filter(part => part !== '').join('\n')
}

interface ResolvedPortals {
  readonly configs: readonly PrototypePortalPromptConfig[]
  readonly dual: boolean
  /** 本次只写一端时非空；此时不要求同屏双端，装配由宿主完成。 */
  readonly focused: 'user' | 'admin' | undefined
}

function singleConfig(library: PrototypeLibrary): PrototypePortalPromptConfig {
  return {
    portal: 'single',
    library,
    scene: library.summary,
    device: 'desktop',
    darkTheme: true,
  }
}

function resolvePortals(
  library: PrototypeLibrary | undefined,
  portals: readonly PrototypePortalPromptConfig[] | undefined,
  focused?: 'user' | 'admin',
): ResolvedPortals {
  const available = portals !== undefined && portals.length > 0
    ? portals.slice(0, 2)
    : [singleConfig(library ?? DEFAULT_PROTOTYPE_LIBRARY)]
  if (focused !== undefined) {
    const match = available.find(config => config.portal === focused)
    const fallback = singleConfig(library ?? DEFAULT_PROTOTYPE_LIBRARY)
    return { configs: [match ?? { ...fallback, portal: focused }], dual: false, focused }
  }
  return {
    configs: available,
    dual: available.length > 1,
    focused: undefined,
  }
}

function portalLabel(config: PrototypePortalPromptConfig): string {
  if (config.portal === 'admin') return '管理端'
  if (config.portal === 'user') return '用户端'
  return '单端'
}

/** 设备约束的模型可读文案；自适应同时覆盖桌面与手机。 */
function deviceRequirement(device: PrototypeDevice): string {
  if (device === 'mobile') return '手机端'
  if (device === 'desktop') return '桌面端'
  return '自适应（桌面与手机都要可用）'
}

function designSystemPaths(resolved: ResolvedPortals): string {
  if (resolved.focused !== undefined) {
    return `\`.spec/design-system/${resolved.focused}/\`（tokens.css、base.css、DESIGN.md、manifest.json）`
  }
  return resolved.dual
    ? '`.spec/design-system/user/` 与 `.spec/design-system/admin/`（各含 tokens.css、base.css、DESIGN.md、manifest.json）'
    : '`.spec/design-system/`（tokens.css、base.css、DESIGN.md、manifest.json）'
}

/** 本次该端的容器作用域；只写一端时由宿主装配阶段补，提示词里不加。 */
function portalScopeOf(
  config: PrototypePortalPromptConfig,
  resolved: ResolvedPortals,
): string | undefined {
  if (config.portal === 'single') return undefined
  return resolved.dual ? `.portal-${config.portal}` : undefined
}

/**
 * 必用基础样式块：单端直接内联，双端各包一层作用域类。
 * @param resolved - 已解析的端配置。
 * @returns 提示词里的样式块行。
 */
function styleBlocks(resolved: ResolvedPortals): string[] {
  const blocks: string[] = []
  for (const config of resolved.configs) {
    const base = designSystemBaseCss(config.library)
    const scope = portalScopeOf(config, resolved)
    const css = scope === undefined ? base : scopeDesignSystemCss(base, scope)
    blocks.push(
      '',
      `【必用基础样式块 · ${portalLabel(config)} · ${config.library.name}${scope === undefined ? '' : `（作用域 ${scope}）`}】`,
      `业务偏向：${config.businessStyle?.trim() ?? config.scene}`,
      `设备形态：${deviceRequirement(config.device)}`,
      '把下面这段 CSS 原样内联进 `<style>`；变量与 `.ui-*` 基础类必须保留原名并直接复用：',
      '```css',
      css,
      '```',
      '',
      `【${portalLabel(config)}组件契约（DESIGN.md 摘录）】`,
      config.library.componentGuidelines,
    )
    const reference = config.referenceText?.trim() ?? ''
    if (reference !== '') {
      blocks.push(`【${portalLabel(config)}参考样式摘要（仅摘要，不含网页原文）】`, reference)
    }
  }
  return blocks
}

/**
 * 设计系统的硬约束：原样复用、禁止改令牌、双端作用域隔离与落盘契约位置。
 * @param resolved - 已解析的端配置。
 * @returns 约束行。
 */
function designSystemRules(resolved: ResolvedPortals): string[] {
  const focused = resolved.focused
  return [
    '【设计系统硬约束】',
    '- 上面的必用基础样式块是本次唯一的配色与组件规范：必须原样保留并复用其中的 CSS 变量与 `.ui-*` 基础类，不得改名、删减或另存一份。',
    '- 禁止覆盖主色、圆角、边框、阴影与间距体系，禁止重新发明配色或组件形态；页面自有样式只负责排布与业务内容。',
    focused !== undefined
      ? `- 本次只写${focused === 'admin' ? '管理端' : '用户端'}：样式按这一端页面正常书写，宿主装配时会统一加上 \`.portal-${focused}\` 作用域；不要自己写端容器、作用域前缀或另一端样式。`
      : resolved.dual
        ? '- 两端各持一整套令牌：用户端样式只能写在 `.portal-user` 作用域内，管理端只能写在 `.portal-admin` 作用域内，禁止跨作用域泄漏或相互覆盖。'
        : '- 页面所有颜色、圆角、控件高度都必须引用注入的变量，不出现裸色值与魔法数字。',
    `- 完整契约已落盘在 ${designSystemPaths(resolved)}，可查阅其中的 DESIGN.md 确认组件语义与反模式禁令。`,
  ]
}

/** 主题与双端交互的统一规则，领域无关。 */
function behaviorRules(resolved: ResolvedPortals): string[] {
  const wantsDark = resolved.configs.some(config => config.darkTheme)
  const lines: string[] = []
  if (resolved.focused !== undefined) {
    lines.push(
      '【宿主运行时（已由宿主统一注入）】主题消息 `set-theme`、端切换消息 `switch-portal` 与 `window.__lcoderToast(text)` 轻提示都由宿主处理：不要手写消息监听，不要自建端切换条，也不要把悬浮胶囊固定在页面顶部遮挡内容。',
      `本次只专注编写${resolved.focused === 'admin' ? '管理端' : '用户端'}：不要输出 \`#portal-user\` / \`#portal-admin\` 容器，也不要写另一端的页面；宿主会把这一端包进对应端容器，并在另一端就绪后装配成一份双端单文件。`,
      '脚本交互统一用 `addEventListener` 绑定，不依赖内联 `onclick` 等全局函数名；宿主会把这一端脚本收进独立作用域。',
    )
  } else {
    lines.push('嵌入态：原型会同时被嵌进预览 iframe 与独立打开，用 `window.self !== window.top` 判断；嵌入时隐藏原型内置的「用户端 / 管理端 / 亮暗」悬浮切换条（给它加 `data-lcoder-standalone-only` 标记），严禁用 `position: fixed` 浮条遮挡页面顶部；独立打开时保留这些入口。')
  }
  if (wantsDark) {
    lines.push(
      '默认同时支持亮色与暗夜：根元素带 `data-theme="light"`，写出 `[data-theme="dark"]` 覆盖层，实时切换不刷新页面。',
    )
  }
  if (resolved.dual) {
    lines.push(
      '双端同屏：HTML 必须同时包含 `<div id="portal-user" class="portal-user">` 与 `<div id="portal-admin" class="portal-admin">` 两个完整视图，默认只显示用户端，另一侧用 `hidden` 隐藏；两端的渲染都必须使用同一份内存业务数据，用户端操作后管理端立即可见。',
    )
  }
  if (resolved.dual || (wantsDark && resolved.focused === undefined)) {
    lines.push(
      '宿主消息协议照抄下面固定模板（只保留本次需要的事件分支），不要自创新消息类型：',
      '```html',
      '<html data-theme="light">',
      '<style>[hidden] { display: none !important; }</style>',
      '<script>',
      "window.addEventListener('message', (event) => {",
      "  if (event.data?.type === 'switch-portal') {",
      "    const user = document.getElementById('portal-user')",
      "    const admin = document.getElementById('portal-admin')",
      '    if (user) user.hidden = event.data.portal !== \'user\'',
      '    if (admin) admin.hidden = event.data.portal !== \'admin\'',
      '  }',
      "  if (event.data?.type === 'set-theme') {",
      "    document.documentElement.setAttribute('data-theme', event.data.theme === 'dark' ? 'dark' : 'light')",
      '  }',
      '})',
      '</script>',
      '```',
    )
  }
  lines.push(
    '零外链：用内联 SVG、柔和渐变卡片与文字排版代替图片；禁止灰色占位框、破图 `<img>` 与任何 http(s) 资源。',
    '所有提交、保存、删除与状态切换都要即时更新界面，并给出轻量 Toast 或行内提示反馈结果。',
  )
  return lines
}

/**
 * 按需求标题与正文摘要检索离线 UX 知识，未命中时不占提示词预算。
 * @param query - 需求标题与正文摘要。
 * @param config - 首个端配置，用于设备与端推断。
 * @returns 命中时的标题与紧凑参考块；未命中为空数组。
 */
function uxGuidanceLines(
  query: string,
  config: PrototypePortalPromptConfig | undefined,
): string[] {
  const bundle = retrieveUxGuidance({
    query,
    device: config?.device,
    portal: config?.portal,
  })
  const block = formatUxGuidanceBlock(bundle)
  return block === '' ? [] : ['', '【行业与 UX 设计参考】', block]
}

/**
 * 拼一条原型提示词。带 patch 时改走元素级修改，
 * 要求模型调用 prototype_patch 做受控替换。
 * @param input - 需求、摘要、参考图、可选端配置或选中元素上下文。
 * @returns 发给 maniu-prototype 会话的提示词。
 */
export function buildPrototypePrompt(input: PrototypePromptInput): string {
  const resolved = resolvePortals(input.library, input.portals)

  if (input.patch !== undefined) {
    const config = resolved.configs[0] ?? singleConfig(DEFAULT_PROTOTYPE_LIBRARY)
    return [
      `请修改需求 ${input.requirementId}「${input.requirementTitle}」的现有 HTML 原型，只改选中的这一个元素。`,
      '',
      requirementDocRef(input.requirementId),
      largeDocHint(input.requirementText),
      '',
      `【组件素材库约束（${config.library.name}）】`,
      `风格定位：${config.library.summary}`,
      'Design Tokens：',
      config.library.designTokens,
      '组件 HTML/CSS 规范：',
      config.library.componentGuidelines,
      '',
      '【选中元素】',
      `DOM 路径：${input.patch.domPath}`,
      `元素 HTML：${input.patch.html}`,
      `关键计算样式：${input.patch.css}`,
      '',
      '【修改指令】',
      input.patch.instruction.trim(),
      '',
      '【交付要求】',
      '1. 元素级修改：只改选中的元素，其它区块的内容与结构保持不变，不要整页重生成，样式需原样复用上面注入的设计系统变量与 `.ui-*` 基础类。',
      `2. 调用 prototype_patch：requirement 填 ${input.requirementId}，domPath 填上面的 DOM 路径，instruction 填修改指令；改结构用 newHtml，只改样式用 newCss，二者只填一个。`,
      '3. newHtml 是替换该元素的单个 HTML 片段：标签成对闭合、无脚本、无外链；newCss 写 CSS 声明，如 `color: #333; font-size: 16px`。',
      '4. 若 prototype_patch 返回失败项，按失败项修正后重试 1 到 2 次；仍失败就如实报告，不留半成品。',
    ].join('\n')
  }

  const refLines = input.refs.length === 0
    ? '（没有参考图）'
    : input.refs.map(ref => `- ${ref.path}（${ref.name}）`).join('\n')
  const scopeLine = resolved.dual
    ? `请为需求 ${input.requirementId}「${input.requirementTitle}」生成双端 HTML 原型：用户端与管理端在同一份单文件里，两端风格各自独立。`
    : `请为需求 ${input.requirementId}「${input.requirementTitle}」生成 HTML 原型。`
  const rules = deliveryRules(resolved)

  return [
    scopeLine,
    '',
    requirementDocRef(input.requirementId),
    largeDocHint(input.requirementText),
    '',
    ...styleBlocks(resolved),
    '',
    ...designSystemRules(resolved),
    ...uxGuidanceLines(
      `${input.requirementTitle}\n${input.requirementText.slice(0, 800)}`,
      resolved.configs[0],
    ),
    '',
    '【网页样式摘要（仅摘要，不含网页原文）】',
    styleSummaryText(input.summary),
    '',
    '【参考图（已在规格库里）】',
    refLines,
    '',
    '【交付要求】',
    ...rules.map((line, index) => `${String(index + 1)}. ${line}`),
    `${String(rules.length + 1)}. 调用 prototype_draft：requirement 填 ${input.requirementId}，html 填完整 HTML，referenceSummary 填上面的样式摘要文本，referenceImages 填参考图相对路径数组。`,
    `${String(rules.length + 2)}. 若 prototype_draft 返回失败项，按失败项修正后重试 1 到 2 次；仍失败就如实报告，不留半成品。`,
  ].join('\n')
}

/** 项目级原型重新生成时的需求条目。 */
export interface ProjectPrototypeRequirementInput {
  readonly id: string
  readonly title: string
  readonly state: string
  readonly text: string
}

/** 补充缺失端：已存在的一端保持原样，只新增另一端并打通共享数据。 */
export interface ProjectPrototypeSupplement {
  /** 本次要补齐的端。 */
  readonly portal: 'user' | 'admin'
}

/** 项目级原型重新生成提示词的输入：支持全量有效需求、指定需求覆盖与增量补充三种模式。 */
export type ProjectPrototypeRegenerateInput =
  | {
    readonly mode: 'all'
    readonly requirements: readonly ProjectPrototypeRequirementInput[]
    readonly library?: PrototypeLibrary | undefined
    readonly portals?: readonly PrototypePortalPromptConfig[] | undefined
    readonly extraInstruction?: string | undefined
    readonly supplement?: ProjectPrototypeSupplement | undefined
    /** 只生成其中一端；装配与运行时由宿主负责。 */
    readonly targetPortal?: 'user' | 'admin' | undefined
    /** 本次必须逐项实现的功能清单；缺省时不追加模块覆盖要求。 */
    readonly featureChecklist?: readonly PrototypeBlueprintFeature[] | undefined
    /** 用户在规划工作台确认的页面清单；锁定页名与母版，并附全文防漏补齐要求。 */
    readonly plannedPages?: readonly PlannedPage[] | undefined
    /** 选中的行业或自建模板；缺省表示自由匹配。 */
    readonly template?: PrototypeTemplate | undefined
  }
  | {
    readonly mode: 'single'
    readonly requirement: ProjectPrototypeRequirementInput
    readonly library?: PrototypeLibrary | undefined
    readonly portals?: readonly PrototypePortalPromptConfig[] | undefined
    readonly extraInstruction?: string | undefined
    readonly supplement?: ProjectPrototypeSupplement | undefined
    /** 只生成其中一端；装配与运行时由宿主负责。 */
    readonly targetPortal?: 'user' | 'admin' | undefined
    /** 本次必须逐项实现的功能清单；缺省时不追加模块覆盖要求。 */
    readonly featureChecklist?: readonly PrototypeBlueprintFeature[] | undefined
    /** 用户在规划工作台确认的页面清单；锁定页名与母版，并附全文防漏补齐要求。 */
    readonly plannedPages?: readonly PlannedPage[] | undefined
    /** 选中的行业或自建模板；缺省表示自由匹配。 */
    readonly template?: PrototypeTemplate | undefined
  }
  | {
    readonly mode: 'incremental'
    readonly requirement: ProjectPrototypeRequirementInput
    readonly currentHtml: string
    readonly library?: PrototypeLibrary | undefined
    readonly portals?: readonly PrototypePortalPromptConfig[] | undefined
    readonly extraInstruction?: string | undefined
    readonly supplement?: ProjectPrototypeSupplement | undefined
    /** 只生成其中一端；装配与运行时由宿主负责。 */
    readonly targetPortal?: 'user' | 'admin' | undefined
    /** 本次必须逐项实现的功能清单；缺省时不追加模块覆盖要求。 */
    readonly featureChecklist?: readonly PrototypeBlueprintFeature[] | undefined
    /** 用户在规划工作台确认的页面清单；锁定页名与母版，并附全文防漏补齐要求。 */
    readonly plannedPages?: readonly PlannedPage[] | undefined
    /** 选中的行业或自建模板；缺省表示自由匹配。 */
    readonly template?: PrototypeTemplate | undefined
  }

function formatRequirementBlock(item: ProjectPrototypeRequirementInput): string {
  const title = item.title.trim() === '' ? item.id : `${item.id}「${item.title.trim()}」`
  return `- ${title}（状态：${item.state}）路径：\`.spec/requirements/${item.id}.md\`${largeDocHint(item.text)}`
}

/**
 * 用户确认过的页面清单与防漏页铁律。
 * @param pages - 规划工作台产出的页面。
 * @returns 提示词行；没有页面时为空数组。
 */
function plannedPagesBlock(pages: readonly PlannedPage[] | undefined): readonly string[] {
  if (pages === undefined || pages.length === 0) return []
  return [
    '',
    '【用户确认的页面清单（锁定）】',
    ...pages.map(page => `- ${page.portal === 'admin' ? '管理端' : '用户端'} ${page.name}：pattern=${page.pattern}`),
    '',
    '【防漏页铁律】',
    '1. 清单内页面 100% 保留：不得改名、合并、删除或替换母版，pattern 必须严格使用清单里的值。',
    '2. 全文防漏补齐：精读 `.spec/requirements/` 下全部需求正文；清单之外的真实业务页面必须补进 blueprint.json，并按 `ui-patterns-*` 或 `custom` 匹配母版，禁止以快速算页为由遗漏。',
  ]
}

/**
 * 领域无关的交付要求；页面组装规则只在这里维护一份。
 * @param resolved - 已解析的端配置。
 * @returns 逐条交付要求，调用方按序号渲染。
 */
function deliveryRules(resolved: ResolvedPortals): readonly string[] {
  const single = !resolved.dual
  return [
    '产出完整单文件 HTML：内联 CSS + 自包含内联 `<script>` 交互逻辑，零外部依赖、无 `<script src>`、无 http(s) 外链、不调用 `fetch`/`XMLHttpRequest`/`WebSocket`/`eval`/`window.open`。',
    `开工前先 file_read ${PROTOTYPE_STANDARD_REF}：单文件 SPA 多视图与表单/列表分离、禁止把 PRD 元信息画成界面卡片、登录态与退出入口、脚本判空、分片 \`window.__lcoderStore\` / \`window.__lcoderModules\` 契约、严禁空壳占位，全部以该标准为准；视觉令牌与作用域以 \`.spec/design-system/\` 为准。`,
    ...(needsMobileLayout(resolved) ? [MOBILE_LAYOUT_RULE] : []),
    ...resolved.configs.map(deviceLayoutRule),
    ...patternRules(resolved),
    ...behaviorRules(resolved),
    '覆盖需求正文里的真实产品功能点，自然融入业务术语与关键词；示例数据真实可信，至少覆盖 3 到 6 条典型记录。',
    resolved.focused !== undefined
      ? '保持精炼：只写本次这一端，但该端功能必须完整；篇幅按需求复杂度决定，不写冗余注释与未使用样式，确保一次输出完整落盘。'
      : single
        ? '保持精炼：篇幅按需求复杂度决定，单端聚焦核心流程与关键交互，不写冗余注释与未使用样式，确保一次输出完整落盘；不要按行数裁剪已要求的功能。'
        : '保持精炼：篇幅按需求复杂度与端数自适应，两端各自完整但共享业务数据与通用脚本，不复制粘贴两套重复逻辑，不写冗余注释与未使用样式，确保一次输出完整落盘。',
  ]
}

/**
 * 拆分生成时的一段硬约束：只写目标端、完整覆盖该端全部模块与认证子流程。
 * @param resolved - 已解析的端配置。
 * @returns 提示词里的独占端约束行；非拆分生成时为空数组。
 */
function focusedRules(resolved: ResolvedPortals): string[] {
  const focused = resolved.focused
  if (focused === undefined) return []
  const label = focused === 'admin' ? '管理端' : '用户端'
  return [
    '',
    '【本次只写一端】',
    `- 只专注编写${label}的完整页面：必须覆盖需求正文里属于该端的全部核心模块与完整业务流，不得只做首页骨架、统计卡片或省略关键流程。`,
    '- 需求涉及登录、改密、找回密码、验证码等认证子流程时，逐一实现完整页面与状态切换；后台端还要覆盖权限管理、审核与数据维护等真实操作。',
    `- 完成后调用 prototype_stage 并传 \`portal: "${focused}"\`，只提交${label}的完整 HTML；不要附带另一端，也不要手写端切换条。`,
  ]
}

/**
 * 为项目级统一活原型页构造「重新生成 / 增量补充」提示词。
 * 产出统一调用 `prototype_stage`（不传 requirementId）暂存到 `__project__`，
 * 让用户在原型页预览对比后再确认覆盖正式版，不直接改需求正文。
 * 传 `targetPortal` 时只写该端，并明确要求暂存时带 `portal`；宿主负责装配双端。
 * @param input - 生成模式（all / single / incremental）、需求正文与可选补充要求。
 * @returns 发给 maniu-prototype 会话的提示词。
 */
export function buildProjectPrototypeRegeneratePrompt(input: ProjectPrototypeRegenerateInput): string {
  const resolved = resolvePortals(input.library, input.portals, input.targetPortal)
  const extra = input.extraInstruction?.trim() ?? ''
  const extraBlock = extra === '' ? [] : ['', '【用户补充要求】', extra]
  const missingPortal = input.supplement?.portal === 'admin' ? '管理端' : '用户端'
  const existingPortal = input.supplement?.portal === 'admin' ? '用户端' : '管理端'
  const focused = resolved.focused
  const focusedLabel = focused === 'admin' ? '管理端' : '用户端'
  const supplementBlock = input.supplement === undefined
    ? []
    : focused === undefined
      ? [
        '',
        '【补充缺失端硬约束】',
        `- 现有原型只包含${existingPortal}；保留已存在端的页面、导航、交互与样式完全不变，不得重写、重排或更换风格。`,
        `- 只新增缺失的${missingPortal}视图，复用上面注入的${missingPortal}设计系统。`,
        '- 必须打通双端共享内存数据：任意一端的新增、编辑、删除或状态切换，切到另一端后都能看到同一份业务数据。',
        '- HTML 仍须同时包含 `#portal-user` 与 `#portal-admin` 两个视图，按 `switch-portal` 消息切换。',
      ]
      : [
        '',
        '【补充缺失端硬约束】',
        `- 现有原型只包含${existingPortal}；保留已存在端的页面、导航、交互与样式完全不变，不得重写、重排或更换风格。`,
        `- 只新增缺失的${missingPortal}页面，复用上面注入的${missingPortal}设计系统；本次只提交这一端。`,
        '- 宿主会把两端装配成一份双端单文件并注入运行时外壳，不要手写端容器与 `switch-portal` 切换条。',
      ]

  const headerAndScope: string[] = input.mode === 'all'
    ? [
      `请综合项目当前全部有效需求（共 ${String(input.requirements.length)} 条），重新生成项目级统一 HTML 原型的${focused === undefined ? '完整页面' : focusedLabel}。`,
      focused === undefined
        ? '请将所有需求的核心页面、导航入口与业务流程有机整合到同一套单文件 SPA 原型中，不要遗漏任何一条有效需求的主要功能。'
        : `请把属于${focusedLabel}的页面、导航入口与业务流程完整整合到这一端，不要遗漏任何一条有效需求中该端的主要功能。`,
      '',
      '【有效需求列表】',
      input.requirements.map(formatRequirementBlock).join('\n\n'),
    ]
    : input.mode === 'single'
      ? [
        `请仅依据需求 ${input.requirement.id}「${input.requirement.title}」重新生成项目级 HTML 原型的${focused === undefined ? '完整页面' : focusedLabel}。`,
        '',
        '【目标需求】',
        formatRequirementBlock(input.requirement),
      ]
      : [
        `请在现有项目原型基础上，增量补充融入需求 ${input.requirement.id}「${input.requirement.title}」的功能与界面。`,
        '保留现有原型已有的导航、页面模块、数据结构与样式风格，不要推倒重做或删除既有功能；按需求正文新增或扩展对应的导航入口、视图、表单或列表交互。',
        '现有正式版原型路径：`.spec/prototypes/__project__/index.html`（先 file_read 读取当前版本作为增量基线，不要凭记忆猜测现有结构）。',
        '',
        '【待融入需求】',
        formatRequirementBlock(input.requirement),
      ]

  const stageSummaryHint = input.mode === 'all'
    ? '综合全部有效需求重新生成项目原型'
    : input.mode === 'single'
      ? `按 ${input.requirement.id} 重新生成项目原型`
      : `在现有原型上增量补充 ${input.requirement.id}`
  const scopeLine = focused !== undefined
    ? `本次只生成${focused === 'admin' ? '管理端' : '用户端'}：这是双端产品的一端，只写这一端的完整页面，宿主会与另一端装配并注入主题与端切换运行时。`
    : resolved.dual
      ? '本次生成双端原型：用户端与管理端各有独立风格，HTML 同时包含 `#portal-user` 与 `#portal-admin` 两个视图，切换时只显示其一，两端共享同一份内存业务数据。'
      : '本次生成单端原型：一个完整视图即可，不额外拆管理端。'

  const rules = deliveryRules(resolved)
  const stageRuleIndex = rules.length + 1
  const retryRuleIndex = rules.length + 2
  const reportRuleIndex = rules.length + 3
  const featureBlock = input.featureChecklist === undefined || input.featureChecklist.length === 0
    ? []
    : [
      '',
      '【功能清单（逐项实现，缺一不可）】',
      ...input.featureChecklist.map(describeBlueprintFeature),
      '',
      '【模块标识硬约束】',
      '- 每个功能的主容器必须带 `data-feature="<功能id>"`（id 原样使用上面清单里的标识），或由 `window.__lcoderModules["<功能id>"]` 注册该功能的渲染函数；缺任一模块都会被自动校验拦下。',
      '- 严禁用「敬请期待 / 功能开发中 / 暂未实现 / TODO / coming soon」占位，每个模块都要有真实数据与可点击的交互。',
    ]
  const stageRule = focused === undefined
    ? `${String(stageRuleIndex)}. 调用 prototype_stage 暂存结果：**不要传 requirementId**（留空即暂存为项目级统一活原型），html 填完整单文件 HTML，changeKind 填 'visual'，summary 填 1 到 4 条人话摘要（例如「${stageSummaryHint}」）。`
    : `${String(stageRuleIndex)}. 调用 prototype_stage 暂存结果：**不要传 requirementId**（留空即暂存为项目级统一活原型），portal 填 '${focused}'，html 只填${focused === 'admin' ? '管理端' : '用户端'}的完整页面，changeKind 填 'visual'，summary 填 1 到 4 条人话摘要（例如「${stageSummaryHint}」）。`

  return [
    ...headerAndScope,
    ...extraBlock,
    ...supplementBlock,
    ...(input.template === undefined ? [] : templateContextBlock(input.template)),
    '',
    '【生成范围】',
    scopeLine,
    ...styleBlocks(resolved),
    '',
    ...designSystemRules(resolved),
    ...focusedRules(resolved),
    ...featureBlock,
    ...plannedPagesBlock(input.plannedPages),
    '',
    '【交付要求】',
    ...rules.map((line, index) => `${String(index + 1)}. ${line}`),
    stageRule,
    `${String(retryRuleIndex)}. 若 prototype_stage 返回失败项，按失败项修正后重试 1 到 2 次；仍失败就如实报告，不留半成品。`,
    `${String(reportRuleIndex)}. 最后用简洁 Markdown 汇报：先用 1 句话总括，再按模块用无序列表「- **模块名**：一句话说明核心功能与交互」逐条列出；涉及多个模块或变更点时禁止挤成一大段无换行流水账，不复述内部工具细节、文件路径或字节数。`,
  ].join('\n')
}

/**
 * 只梳理功能的蓝图提示词：不画界面，只把需求整理成端 → 功能模块清单。
 *
 * 分片生成的第一步用它；模型只调用 `prototype_blueprint`，5 到 10 秒内完成。
 * @param requirements - 全部有效需求。
 * @param template - 选中的行业或自建模板；缺省表示自由匹配。
 * @param plannedPages - 用户在规划工作台确认的页面；缺省表示完全由模型梳理。
 * @returns 发给原型会话的蓝图提示词。
 */
export function buildBlueprintPrompt(
  requirements: readonly ProjectPrototypeRequirementInput[],
  template?: PrototypeTemplate,
  plannedPages?: readonly PlannedPage[],
): string {
  return [
    '请把下面这些需求整理成一份功能清单（功能蓝图）。这一步只梳理功能，不画界面、不写 HTML，5 到 10 秒内完成。',
    '',
    '【有效需求列表】',
    requirements.map(formatRequirementBlock).join('\n\n'),
    ...(template === undefined ? [] : templateContextBlock(template)),
    ...plannedPagesBlock(plannedPages),
    '',
    '【页型母版（按路径引用，需要时 file_read）】',
    `- 手机端：${UI_PATTERNS_MOBILE_REF}（mobile.home、mobile.card-grid、mobile.record-list、mobile.profile-grid、mobile.detail、mobile.form-step）`,
    `- 桌面端：${UI_PATTERNS_DESKTOP_REF}（desktop.dashboard、desktop.crud-table、desktop.master-detail、desktop.settings）`,
    '- 不属于上述任一母版的特殊形态填 `custom`。',
    '',
    '【梳理要求】',
    '1. 每个功能给六项：id、name、navGroup、mustHave、keyRules、pattern。',
    '2. 按端拆分：用户端功能 id 用 `user.<英文短名>`，管理端用 `admin.<英文短名>`；同一端内 id 不能重复。',
    '3. navGroup 是导航分组（如「账号」「商品」「订单」「审核」），同类功能放在同一分组。',
    '4. mustHave 只填确实需要的交互形态：form、table、modal、filter、action。',
    '5. keyRules 写 2 到 4 条可判定的业务规则（必填项、状态流转、权限、数量限制等），分片生成时按它逐条实现。',
    '6. pattern 必须从该功能所属端的标准页型里挑一个最匹配的母版 id：手机端取 mobile.home / mobile.card-grid / mobile.record-list / mobile.profile-grid / mobile.detail / mobile.form-step，桌面端取 desktop.dashboard / desktop.crud-table / desktop.master-detail / desktop.settings；特殊形态填 custom，不要每个功能都用同一个母版。',
    '7. 每条有效需求至少落 1 个功能；只有需求包含后台管理、审核、配置或数据维护时才建管理端功能。',
    '8. 覆盖需求里的全部核心流程；登录、找回密码等认证子流程各自单独成一个功能。',
    ...(template === undefined
      ? []
      : ['9. 选中参考模板时，pattern 尽量沿用模板映射；需求不覆盖的模板页面不要强行保留，缺少的页面按母版规范补齐。']),
    '',
    '【交付要求】',
    '1. 直接调用 prototype_blueprint：blueprint 填完整功能蓝图对象（version 填 1，generatedAt 填当前时间，portals.user 与 portals.admin 放功能数组，每个功能带 pattern）。',
    '2. 只调用这一个工具，不要写 HTML、不要调用其它工具。',
    '3. 工具返回失败项时按失败项修正后重试 1 到 2 次；仍失败就如实说明，不要编造已完成的界面。',
    '4. 最后只用 1 句话说明整理出多少条功能，不复述工具名与内部字段。',
  ].join('\n')
}

/**
 * 把一端配置收成只写这一端的解析结果。
 * @param portal - 本次的端。
 * @param config - 界面选定的单端配置；缺省时用默认素材库与桌面端。
 * @returns 只含该端的解析结果。
 */
function focusedResolved(
  portal: 'user' | 'admin',
  config: PrototypePortalPromptConfig | undefined,
): ResolvedPortals {
  const base = config ?? singleConfig(DEFAULT_PROTOTYPE_LIBRARY)
  return resolvePortals(base.library, [{ ...base, portal }], portal)
}

/** 端的中文名。 */
function portalLabelOf(portal: 'user' | 'admin'): string {
  return portal === 'admin' ? '管理端' : '用户端'
}

/**
 * 分片生成的第一步：只写一端的外壳。
 *
 * 外壳负责导航、`#app-view` 视图容器、`window.__lcoderStore` Mock 种子与
 * `window.__lcoderModules = {}` 路由注册；明确禁止预先写 `data-feature` 模块容器，
 * 否则缺少分片时覆盖率门禁会被骨架蒙混过去。
 * @param portal - 本次的端。
 * @param features - 该端全部功能，用于组织导航与路由入口。
 * @param config - 界面选定的单端配置；可选。
 * @returns 发给原型会话的外壳提示词。
 */
export function buildPortalShellPrompt(
  portal: 'user' | 'admin',
  features: readonly PrototypeBlueprintFeature[],
  config?: PrototypePortalPromptConfig,
): string {
  const label = portalLabelOf(portal)
  const resolved = focusedResolved(portal, config)
  const groups = [...new Set(features.map(feature => feature.navGroup))]
  const routeName = portal === 'user' ? '__lcoderRouteUser' : '__lcoderRouteAdmin'
  const viewId = `app-view-${portal}`
  const rules = [
    '完整单文件 HTML：内联 CSS 与内联 `<script>`，零外部依赖、无 `<script src>`、无 http(s) 外链、不调用 `fetch`/`XMLHttpRequest`/`WebSocket`/`eval`/`window.open`。',
    `导航按分组组织：${groups.length === 0 ? '按功能清单分组' : groups.join('、')}；每个功能在导航里有入口，点击调用 \`window.${routeName}('<功能id>')\`。`,
    `主视图区放一个 \`#${viewId}\` 容器并带 \`data-app-view="${portal}"\`；脚本里定义 \`window.__lcoderStore = window.__lcoderStore || { ... }\`（至少 3 条 Mock 业务数据）、\`window.__lcoderModules = window.__lcoderModules || {}\` 与 \`window.${routeName} = function (featureId) { ... }\`：从 \`window.__lcoderModules\` 取渲染函数挂到 \`#${viewId}\`，取不到时显示中性的「该模块正在生成中，请先浏览已就绪的功能」提示。`,
    '模块表与共享数据只做补空初始化，严禁用 `= {}` 重新赋空覆盖另一端；视图容器、路由函数都按端命名，双端装配后互不覆盖。',
    '**绝对不要写带 `data-feature` 的模块容器，也不要实现任何功能页**：外壳只有导航、视图容器、Mock 数据与路由，功能内容由后续分片提交。',
    ...behaviorRules(resolved),
    ...(needsMobileLayout(resolved) ? [MOBILE_LAYOUT_RULE] : []),
    deviceLayoutRule(resolved.configs[0] ?? singleConfig(DEFAULT_PROTOTYPE_LIBRARY)),
    ...patternRules(resolved),
    `调用 prototype_stage_chunk：portal 填 '${portal}'，kind 填 'shell'，content 填完整 HTML，summary 填 1 到 4 条人话摘要。`,
    '工具返回失败项时按失败项修正后重试 1 到 2 次；仍失败就如实报告，不留半成品。',
  ]
  return [
    `请只编写${label}的界面骨架：这是分片生成的第 1 步，先搭导航、视图容器与路由注册，功能页由后续分片提交。`,
    '',
    '【本端功能清单（只用于导航与路由分组，这一步不实现内容）】',
    features.length === 0 ? '（本端没有功能模块）' : features.map(feature => `- ${feature.id} ${feature.name}（导航分组：${feature.navGroup}）`).join('\n'),
    '',
    ...styleBlocks(resolved),
    '',
    ...designSystemRules(resolved),
    '',
    '【交付要求】',
    ...rules.map((line, index) => `${String(index + 1)}. ${line}`),
  ].join('\n')
}

/** 分片在一端内的位置：编号、第几片、共几片。 */
export interface PrototypeBlueprintChunkPlan {
  readonly chunkId: string
  readonly index: number
  readonly total: number
}

/**
 * 分片生成的一步：只实现这一片的 3 到 4 个功能模块。
 *
 * 每片输出 15–20KB 以内，按 keyRules 逐条实现交互；模块容器必须带
 * `data-feature`，或由 `window.__lcoderModules` 注册渲染函数。
 * @param portal - 本次的端。
 * @param chunk - 分片编号与在一端内的序号。
 * @param features - 本片的功能模块。
 * @param config - 界面选定的单端配置；可选。
 * @returns 发给原型会话的分片提示词。
 */
export function buildPortalChunkPrompt(
  portal: 'user' | 'admin',
  chunk: PrototypeBlueprintChunkPlan,
  features: readonly PrototypeBlueprintFeature[],
  config?: PrototypePortalPromptConfig,
): string {
  const label = portalLabelOf(portal)
  const resolved = focusedResolved(portal, config)
  const featureIds = features.map(feature => feature.id)
  const routeName = portal === 'user' ? '__lcoderRouteUser' : '__lcoderRouteAdmin'
  const viewId = `app-view-${portal}`
  const rules = [
    '只写这一片的 JavaScript：每个功能用 `window.__lcoderModules[\'<功能id>\'] = function () { ... }` 注册渲染函数，渲染出的模块容器必须带 `data-feature="<功能id>"`。',
    '不要重新定义 `window.__lcoderModules = {}`（会覆盖其他分片），只往这个对象上加自己的功能。',
    '复用外壳里的 `window.__lcoderStore`；数据改动直接写回该对象，切到其他功能或另一端时能看到同一份数据。',
    '逐条实现上面列出的 keyRules：表单要有必填与格式校验，列表要能筛选，弹窗要能开关并回写数据，操作按钮要有结果反馈（Toast 或行内提示）。',
    ...(needsMobileLayout(resolved) ? [MOBILE_LAYOUT_RULE] : []),
    deviceLayoutRule(resolved.configs[0] ?? singleConfig(DEFAULT_PROTOTYPE_LIBRARY)),
    ...patternRules(resolved),
    'Mock 数据真实可信，每个列表至少 3 条记录；禁止在界面上渲染 `undefined` / `NaN` 文本。',
    '单次输出控制在 15–20KB 以内，只写这一片的功能，不写导航与整体样式。',
    '严禁空壳占位（敬请期待、功能开发中、暂未实现、TODO、coming soon），每个模块都要有真实内容与可点击的交互。',
    `调用 prototype_stage_chunk：portal 填 '${portal}'，kind 填 'chunk'，chunkId 填 '${chunk.chunkId}'，content 填这段脚本，featureIds 填 ${JSON.stringify(featureIds)}，summary 填 1 到 4 条人话摘要。`,
    '工具返回失败项时按失败项修正后重试 1 到 2 次；仍失败就如实报告。',
  ]
  return [
    `请只实现${label}的第 ${String(chunk.index)}/${String(chunk.total)} 片功能（分片 ${chunk.chunkId}），共 ${String(features.length)} 个模块：外壳已经提交，你只补这一片的渲染与交互。`,
    '',
    '【本片功能清单（逐项实现，缺一不可）】',
    features.map(describeBlueprintFeature).join('\n'),
    '',
    '【外壳契约（已存在，不要重写）】',
    `- \`#${viewId}\` 是本端主视图容器（带 \`data-app-view="${portal}"\`）；导航点击时由外壳调用 \`window.${routeName}(featureId)\`。`,
    '- `window.__lcoderStore` 是共享 Mock 数据；`window.__lcoderModules` 是功能渲染函数注册表。',
    `- 渲染函数负责把本功能的 DOM 写进 \`#${viewId}\`（或返回节点），事件统一用 \`addEventListener\` 绑定；不要用 \`getElementById('app-view')\` 这类无端后缀的容器。`,
    '- 整体样式与设计令牌已在外壳里：只复用 `.ui-*` 基础类与 CSS 变量，不要另起一套配色。',
    '',
    ...designSystemRules(resolved),
    '',
    '【交付要求】',
    ...rules.map((line, index) => `${String(index + 1)}. ${line}`),
  ].join('\n')
}

/** 运行期自检问题的一行模型可读描述。 */
function runtimeAuditIssueLine(issue: RuntimeAuditIssue, index: number): string {
  if (issue.kind === 'squished-table') {
    const where = issue.selector ?? issue.context ?? issue.message
    return `${String(index + 1)}. 窄屏表格列被挤压成竖排文字（${where}），请将该 \`<table>\` 改为移动端卡片列表布局，确保标题横排可读`
  }
  const label = issue.kind === 'js-error'
    ? '页面脚本报错'
    : issue.kind === 'undefined-text'
      ? '页面文本出现 undefined 或 NaN'
      : issue.kind === 'overflow'
        ? '页面存在横向溢出'
        : issue.kind === 'theme'
          ? '暗夜主题切换没有生效'
          : '用户端与管理端切换没有生效'
  const details: string[] = []
  if (issue.context !== undefined && issue.context.trim() !== '') details.push(`上下文：${issue.context.trim()}`)
  if (issue.selector !== undefined && issue.selector !== '') {
    details.push(`超宽元素：${issue.selector}${issue.delta === undefined ? '' : `（超出 ${String(issue.delta)} 像素）`}`)
  }
  if ((issue.kind === 'js-error') && issue.detail !== undefined && issue.detail.trim() !== '') {
    details.push(`报错摘要：${issue.detail.trim().split(/\r?\n/)[0] ?? ''}`)
  }
  if (issue.kind === 'theme' || issue.kind === 'portal') {
    details.push(issue.message)
  }
  return `${String(index + 1)}. ${label}${details.length === 0 ? '' : `：${details.join('；')}`}`
}

/** 视觉体检问题的一行模型可读描述。 */
function visualAuditIssueLine(issue: PrototypeVisualAuditIssue, index: number): string {
  const kind = issue.kind === 'low-contrast'
    ? '低对比度'
    : issue.kind === 'overlap'
      ? '控件遮挡'
      : issue.kind === 'overflow'
        ? '横向溢出'
        : '运行时报错'
  const css = issue.css === undefined || issue.css === '' ? '' : `；关键样式：${issue.css}`
  return `${String(index + 1)}. [${kind}] DOM 路径：${issue.domPath}；现象：${issue.message}${css}`
}

/**
 * 拼视觉体检的自动修复指令：只修列出的异常，不改其它区域。
 * @param issues - 体检发现的问题。
 * @returns 发给协作会话的紧凑修复指令。
 */
export function buildStudioVisualAutoHealPrompt(issues: readonly PrototypeVisualAuditIssue[]): string {
  if (issues.length === 0) return ''
  return [
    `【自动修复视觉异常】本轮页面体检发现 ${String(issues.length)} 处显示异常，请先看附图确认症状，再查源码定位根因后修复：`,
    ...issues.map(visualAuditIssueLine),
    '只修上面列出的异常；不要重排无关区块、不要改业务文案与导航结构，也不要为了省事用 `!important` 堆补丁。',
    '修完用 1 到 2 句话说明根因与修法，再列具体改动。',
  ].join('\n')
}

/** 运行期自动修复的输入：当前原型 HTML 与自检发现的问题。 */
export interface PrototypeRuntimeFixInput {
  readonly currentHtml: string
  readonly issues: readonly RuntimeAuditIssue[]
}

/**
 * 拼运行期自检的自动修复提示词：只修列出的几项，用 prototype_stage 暂存。
 *
 * 提示词附上当前完整 HTML 作为基线，要求模型做最小修改而不是重写整页；
 * 双端装配版必须保持 `#portal-user` / `#portal-admin` 结构与共享数据。
 * @param input - 当前原型 HTML 与结构化运行问题。
 * @returns 发给 maniu-prototype 会话的提示词。
 */
export function buildPrototypeRuntimeFixPrompt(input: PrototypeRuntimeFixInput): string {
  const issueLines = input.issues.length === 0
    ? ['（没有可修复的运行问题）']
    : input.issues.map(runtimeAuditIssueLine)
  return [
    `请修复项目级 HTML 原型的运行期问题：共 ${String(input.issues.length)} 项，只修这几项，不要重做整页。`,
    '',
    '【运行检查发现的问题】',
    ...issueLines,
    '',
    '【修复要求】',
    '- 只修上面列出的问题；不改其它页面、样式、导航与数据结构，不增删功能模块，不更换设计系统。',
    '- 页面文本出现 undefined / NaN 时补默认值与空值保护，确保字段缺失也有可读文案；脚本报错时补 `getElementById` / `querySelector` 判空，修正失效的选择器、事件绑定与表单重置逻辑。',
    '- 横向溢出时收窄超宽元素的宽度、内边距或最小宽度，修正选择器，保证内容不再超出视口。',
    '- 窄屏表格列被挤压成竖排文字时，把该 `<table>` 改为移动端卡片行或 2 列商品网格，保证标题、价格与状态标签横排可读。',
    '- 主题切换失败时补齐 `[data-theme="dark"]` 覆盖层；端切换失败时确保 `#portal-user` 与 `#portal-admin` 的 `hidden` 真正翻转且默认只显示一端。',
    '- 不要移除或改写宿主注入的 `set-theme`、`switch-portal` 消息处理；保持消息监听生效，不要自建端切换条。',
    '- 若当前是双端装配版（同时含 `#portal-user` 与 `#portal-admin`），保持双端结构与共享业务数据，不要退化成单端。',
    '- 不要重写整份页面：在当前 HTML 上做最小修改，保留已有功能与布局。',
    '',
    '【当前原型 HTML（修复基线）】',
    input.currentHtml,
    '',
    '【交付要求】',
    "1. 调用 prototype_stage 暂存修复：不要传 requirementId（留空即暂存为项目级统一活原型），html 填修复后的完整单文件 HTML，changeKind 填 'visual'（确实改了业务口径才填 'business'），summary 填 1 到 4 条人话摘要，说明修了哪几项。",
    '2. 若 prototype_stage 返回失败项，按失败项修正后重试 1 到 2 次；仍失败就如实报告，不留半成品。',
    '3. 最后用 1 到 2 句话说明修好了哪些运行问题，不复述工具名与内部文件路径。',
  ].join('\n')
}

/** 提示词最多注入的 CSS 变量数：覆盖配色与圆角体系即可，避免把提示词撑长。 */
const MAX_PROMPT_CSS_VARIABLES = 30

/**
 * 从原型 HTML 首个 `<style>` 的 `:root` 里提取自定义属性名。
 * 只认 `--xxx:` 声明，按出现顺序去重，最多 30 个；没有 `:root` 时返回空数组。
 * @param html - 当前模板或原型的单文件 HTML。
 * @returns 真实存在的 CSS 变量名列表。
 */
export function extractCssCustomProperties(html: string): readonly string[] {
  const style = /<style\b[^>]*>([\s\S]*?)<\/style\s*>/i.exec(html)
  if (style === null) return []
  const names: string[] = []
  for (const rule of (style[1] ?? '').matchAll(/:root\b[^{]*\{([^}]*)\}/gi)) {
    for (const declaration of (rule[1] ?? '').matchAll(/(--[A-Za-z0-9_-]+)\s*:/g)) {
      const name = declaration[1] ?? ''
      if (name === '' || names.includes(name)) continue
      names.push(name)
      if (names.length >= MAX_PROMPT_CSS_VARIABLES) return names
    }
  }
  return names
}

/** 协作流一轮修改的输入：多个点选锚点、人的修改意见与当前基准 HTML 的说明。 */
export interface StudioCoDesignInput {
  readonly requirementId: string
  readonly requirementTitle: string
  /** 基准说明（例如「当前暂存版」）；只传说明，不把整份 HTML 塞进提示词。 */
  readonly baselineNote: string
  readonly instruction: string
  /** 每个锚点带自己的修改要求；note 为空表示这一项见整体修改意见。 */
  readonly anchors: readonly StudioAnchorDraft[]
  /** 多页模板的全部页面；单页模板或项目原型不传。 */
  readonly templatePages?: readonly {
    readonly pageId: string
    readonly pageName: string
    readonly portal: 'mobile' | 'desktop'
  }[] | undefined
  /** 当前激活页 id；多页模板下用于说明本轮从哪一页发起。 */
  readonly activePageId?: string | undefined
  /** 本轮附带点选区域的渲染截图；提示模型先看图再定位根因。 */
  readonly hasVisualSnapshots?: boolean | undefined
  /** 本轮是整页视觉复核：以资深 UI/UX 评审视角只修明显问题。 */
  readonly visualReviewMode?: boolean | undefined
  /** 视觉体检发现的问题；有值时注入一轮自动修复指令。 */
  readonly visualAuditIssues?: readonly PrototypeVisualAuditIssue[] | undefined
  /** 当前模板 `:root` 里真实存在的 CSS 变量名；非空时注入白名单，禁止臆造变量。 */
  readonly cssVariables?: readonly string[] | undefined
  /**
   * 当前模板是否已有页级暂存；有值时目标页路径只给唯一一份（staged 或 pages）。
   * 未传时保留「staged 优先，否则 pages」的回退文案，兼容旧调用。
   */
  readonly hasStaged?: boolean | undefined
  /**
   * 是否为当前协作会话的首轮；缺省按首轮处理。
   * 首轮注入作用域、页面清单、变量白名单与三条交付约定；续轮只发当前基准、目标页路径与当前页，
   * 避免每轮都重复整份模板上下文。
   */
  readonly isFirstTurn?: boolean | undefined
}

/**
 * 从点选锚点里提取去重后的非空页面 id，保持锚点首次出现的顺序。
 * 提示词据此区分跨页多锚点、单页锚点与无锚点三种修改范围，避免只要存在 activePageId 就锁死单页。
 * @param anchors - 本轮点选的锚点列表。
 * @returns 去重后的页面 id 列表；没有锚点或锚点都没带 pageId 时为空数组。
 */
export function collectAnchorPageIds(anchors: readonly StudioAnchorDraft[]): readonly string[] {
  return [...new Set(
    anchors
      .map(anchor => anchor.pageId?.trim() ?? '')
      .filter(pageId => pageId !== ''),
  )]
}

/**
 * 把协作流的一轮修改意见拼成给 maniu-prototype 的暂存指令。
 * 只要求模型调用 prototype_stage，不直接改正式版或需求正文；需求正文变更必须显式提案。
 * 模板精调作用域（`__template__`）只打磨当前模板页，不读也不写任何业务需求正文与项目级正式原型。
 * 无锚点的一轮可能是闲聊：提示词要求这种输入直接回话，不调用任何工具。
 * @param input - 需求、基准说明、修改意见与点选锚点。
 * @returns 发给 maniu-prototype 会话的提示词。
 */
export function buildStudioCoDesignPrompt(input: StudioCoDesignInput): string {
  const isTemplate = input.requirementId === TEMPLATE_SCOPE_ID
  const templatePageList = input.templatePages ?? []
  const multiPage = isTemplate && templatePageList.length > 1
  const anchorLines = input.anchors.length === 0
    ? '（没有点选锚点，按修改意见自行定位 DOM 区域）'
    : input.anchors.map((anchor, index) => [
      `${index + 1}. ${anchor.pageName === undefined ? '' : `【${anchor.pageName}】`}DOM 路径：${anchor.domPath}`,
      ...(anchor.pageId === undefined || anchor.pageId === ''
        ? []
        : [`   所属页面：${anchor.pageName ?? ''}（data-tpl-page-id：${anchor.pageId}）`]),
      `   标签名：${anchor.label ?? '未命名'}`,
      `   用户对该元素的修改指令：${anchor.note?.trim() || '（未单独指定，见下方整体修改意见）'}`,
      `   元素 HTML：${anchor.html}`,
      `   关键样式：${anchor.css}`,
    ].join('\n')).join('\n')

  // 只填了逐锚点意见时，把各锚点要求汇总成整体修改意见，模型不必回头猜全局指令。
  const instruction = input.instruction.trim()
  const collected = instruction !== ''
    ? instruction
    : input.anchors
      .map((anchor, index) => ({ anchor, note: (anchor.note ?? '').trim(), index }))
      .filter(item => item.note !== '')
      .map(item => `#${String(item.index + 1)} ${item.anchor.pageName === undefined ? '' : `【${item.anchor.pageName}】`}${item.anchor.label ?? item.anchor.domPath}：${item.note}`)
      .join('\n')
  const instructionBlock = collected === '' ? '（未填写整体修改意见，按点选锚点与各自要求处理）' : collected
  // 只有命中具体组件模式才附一条要点；普通改字、改色与删元素不注入知识库。
  const uxTip = formatUxComponentTip(retrieveUxGuidance({ query: instructionBlock, maxComponents: 1 }))

  const patchRule = '不要直接覆盖正式版 HTML，也不要自行改动需求正文；优先用 prototype_stage 的 patches 做局部修改：每条 patch 给 domPath 与 action——remove 删除该元素，replace 同时给 newHtml 换成新片段，style 同时给 newCss 只改它的内联样式；这类改动不用重吐整份 HTML。把单个元素改成带交互的复杂组件（轮播、弹窗、抽屉、Tab、步骤条）时，优先用 patches + extraCss/extraScript 局部完成：newHtml 只放组件结构，局部样式与轻量脚本分别放 extraCss、extraScript，避免重吐整页。'
  const summaryRule = isTemplate
    ? '暂存条目 requirementId 固定填 "__template__"；summary 给 1 到 4 条人话要点，让人不看代码就知道改了什么。'
    : `暂存条目 requirementId 填 ${input.requirementId}；summary 给 1 到 4 条人话要点，让人不看代码就知道改了什么。`
  const kindRule = isTemplate
    ? "模板精调只动表现：changeKind 必须填 'visual'，禁止给 requirementProposedContent；业务需求正文与项目级正式原型都不在本次范围内。"
    : "只动表现时 changeKind 填 'visual'；涉及业务规则、口径或字段增删时 changeKind 填 'business'，并同时给出 requirementProposedContent（提案后的需求正文全文），由人确认后才会同步。"
  const retryRule = 'prototype_stage 返回失败项时按失败项修正后重试 1 到 2 次；仍失败就如实报告，不留半成品。'
  const removeRule = '用户对某个选中元素填写「不需要 / 不要 / 去掉 / 删掉」等简短否定词时，代表「将该元素从界面上移除」，请直接删除该元素并暂存，切勿误解为「保持不变」。'
  const reportRule = '最后用简洁 Markdown 汇报：先用 1 句话总括，再按模块用无序列表「- **模块名**：一句话说明核心功能与交互」逐条列出；涉及多个模块或变更点时禁止挤成一大段无换行流水账；不复述工具调用与内部重试过程，也不要提 .spec/prototypes/ 这类内部文件路径或字节数。'
  const askRule = '暂存预览不会覆盖正式文件，因此能按常识补全的修改仍直接按最合理的界面设计调用 prototype_stage 产出暂存结果供用户看图确认；仅当指令明显有歧义（例如用户想新增或改造的功能在模板里已有专门页面）、涉及扩大改动范围（例如一句「改底栏」要同步改多页底栏）、或与已有页面定位冲突需要用户拍板时，直接调用 ask_user_question 弹 1 个精简的选项确认卡：推荐方案放第一个选项，每项一句话说明取舍，不要只在纯文本末尾口头询问；用户确认后再动手，不要硬猜覆盖当前页。'
  const tokenRule = '改动必须复用现有设计系统变量与 `.ui-*` 基础类，不新增裸色值、不改主色与圆角体系；组件库里不存在的新组件（如轮播、抽屉、步骤条）允许基于现有 CSS 变量在当前页内自包含实现，但必须同时适配亮暗主题，保证文字与背景对比清晰可读。'
  // 模板自身 :root 里的真实变量；非空时同时替换多页速查清单一角，避免与白名单口径打架。
  const cssVariables = input.cssVariables ?? []
  const cssVariableListNote = '已全部列出，无需再 file_read tokens.css'
  const templateRoot = '.spec/prototypes/__template__'
  const templateScopeBlock = isTemplate
    ? [
      '',
      '【模板精调作用域】',
      multiPage
        ? '- 本次联合打磨整套官方模板的多页界面表现：严禁读取或改写 `.spec/requirements/` 下的业务需求正文，也不要读写 `.spec/prototypes/__project__/` 里的项目级正式原型。'
        : '- 本次只打磨这一页官方单页模板的界面表现：严禁读取或改写 `.spec/requirements/` 下的业务需求正文，也不要读写 `.spec/prototypes/__project__/` 里的项目级正式原型。',
      '- 每次调用 prototype_stage 都必须传 requirementId: "__template__"，不要传 portal，也不要传 requirementProposedContent。',
    ]
    : []
  // 锚点覆盖的页面决定本轮范围：跨页多锚点逐页处理，单页锚点精准聚焦，无锚点只把当前查看页当默认参考。
  const anchorPageIds = collectAnchorPageIds(input.anchors)
  const anchorsOnOnePage = anchorPageIds.length === 1
  const anchorsOnMultiplePages = anchorPageIds.length > 1
  const focusPage = anchorsOnOnePage
    ? templatePageList.find(page => page.pageId === anchorPageIds[0])
    : undefined
  const activePage = templatePageList.find(page => page.pageId === input.activePageId)
  const pageNameOf = (pageId: string): string =>
    templatePageList.find(page => page.pageId === pageId)?.pageName ?? pageId
  const pageLines = focusPage === undefined
    ? [
      '涉及页面清单：',
      ...templatePageList.map(page => `- 【${page.pageName}】data-tpl-page-id=${page.pageId}（${page.portal === 'mobile' ? '移动端' : 'PC 端'}）`),
    ]
    : [
      `本轮目标页：【${focusPage.pageName}】data-tpl-page-id=${focusPage.pageId}（${focusPage.portal === 'mobile' ? '移动端' : 'PC 端'}）`,
      ...(() => {
        const others = templatePageList.filter(page => page.pageId !== focusPage.pageId)
        return others.length === 0
          ? ['其余页面：无']
          : [`其余页面（本轮保持原样）：${others.map(page => `${page.pageName}=${page.pageId}（${page.portal === 'mobile' ? '移动端' : 'PC 端'}）`).join('、')}`]
      })(),
    ]
  // 首轮与续轮共用同一套路径解析：只按 hasStaged 选 staged / pages，未传时保留「staged 优先」回退文案。
  const targetPagePathPhrase = (pageId: string): string => {
    if (input.hasStaged === true) return `\`${templateRoot}/staged/${pageId}.html\``
    if (input.hasStaged === false) return `\`${templateRoot}/pages/${pageId}.html\``
    return `\`${templateRoot}/staged/${pageId}.html\`（有暂存优先），否则 \`${templateRoot}/pages/${pageId}.html\`（正式版）`
  }
  // 单页锚点才用「唯一目标页」措辞；无锚点的当前查看页只作默认参考，不锁死单页。
  const targetPagePathLine = (pageId: string): string => input.hasStaged === undefined
    ? `目标页路径：${targetPagePathPhrase(pageId)}。`
    : `目标页路径：${targetPagePathPhrase(pageId)}（本轮唯一目标页，直接读改这一份）。`
  const defaultPagePathLine = (pageId: string): string =>
    `目标页路径：${targetPagePathPhrase(pageId)}（默认参考页，不锁定单页）。`
  const defaultPageDirNote = input.hasStaged === undefined
    ? '`staged/<pageId>.html`（有暂存优先）或 `pages/<pageId>.html`'
    : `\`${input.hasStaged ? 'staged' : 'pages'}/<pageId>.html\``
  const currentViewPathLine = (pageId: string): string =>
    `当前查看页路径：${targetPagePathPhrase(pageId)}（意见只针对当前页时直接读改此份；若意见明确涉及多页，请按页面清单逐页读改对应的 ${defaultPageDirNote} 并分别提交）。`
  // 跨页多锚点：列出全部命中页，逐个读取并分别提交；列表缩进一层，避免与上方页面清单混在一起。
  const multiAnchorTargetPageLines = (): string[] => [
    `本轮目标页路径（共 ${String(anchorPageIds.length)} 页，需逐页 file_read 并分别调用 prototype_stage 提交）：`,
    ...anchorPageIds.map(pageId => `  - 【${pageNameOf(pageId)}】${targetPagePathPhrase(pageId)}`),
  ]
  // 变量已给全时不再引导去读 tokens.css；只有清单为空才把 tokens.css 作为可读源。
  const workspaceVariablesNote = cssVariables.length > 0
    ? '公共变量与基础样式见下方变量清单。'
    : `公共变量与基础样式在 \`${templateRoot}/tokens.css\`。`
  // 通用多文件说明也按 hasStaged 只提实际存在的那一份目录，避免已确定暂存状态时又出现另一条路径。
  const genericPagesNote = input.hasStaged === true
    ? `每页正文在 \`${templateRoot}/staged/<pageId>.html\`（以暂存为基准）`
    : input.hasStaged === false
      ? `每页正文在 \`${templateRoot}/pages/<pageId>.html\`（正式版）`
      : `每页正文在 \`${templateRoot}/pages/<pageId>.html\`，页级暂存在 \`${templateRoot}/staged/<pageId>.html\`（有暂存时以暂存为基准）`
  const workspaceIntro = anchorsOnMultiplePages
    ? `多文件工作区：本轮点选锚点涉及多个页面，请按下方目标页清单逐一读取并分别调用 prototype_stage 提交，未涉及的页面保持原样，${workspaceVariablesNote}`
    : anchorsOnOnePage && input.hasStaged !== undefined
      ? `多文件工作区：本轮只改下面这一份目标页文件，其余页保持原样，${workspaceVariablesNote}`
      : `多文件工作区：${genericPagesNote}，${workspaceVariablesNote}`
  const templatePagesBlock = multiPage
    ? [
      '',
      '【模板多页工作区】',
      workspaceIntro,
      ...pageLines,
      ...(anchorsOnMultiplePages ? ['', ...multiAnchorTargetPageLines()] : []),
      ...(anchorsOnOnePage && focusPage !== undefined
        ? [targetPagePathLine(focusPage.pageId)]
        : []),
      ...(!anchorsOnMultiplePages && !anchorsOnOnePage && activePage !== undefined
        ? [defaultPagePathLine(activePage.pageId), currentViewPathLine(activePage.pageId)]
        : []),
      '- 保留其余页面的 section 与 data-tpl-page-id / data-tpl-page-name / data-tpl-portal 原样不变；模板源码不写设备画框、无限画布节点或清单，这些由 Studio 现场套壳。',
      ...(cssVariables.length > 0
        ? [`速查 CSS 变量（只允许这些）：${cssVariables.join('、')}（${cssVariableListNote}）（严禁臆造未定义变量名，颜色、圆角、阴影与字体只用这些真实变量或给可降级值）。`]
        : ['可读变量源：`.spec/prototypes/__template__/tokens.css` 的 `:root`；禁止臆造未定义的变量名。']),
    ]
    : []

  // 看图诊断：有截图时先看现象再查源码，避免只按 DOM 路径盲改补丁。
  const visualSnapshotBlock = input.hasVisualSnapshots === true
    ? [
      '',
      '【看图诊断与根因修复】',
      '- 本轮附带了点选区域的真实渲染截图：先看图确认肉眼所见的症状（对比度、遮挡、错位、溢出等），再结合点选锚点的 DOM 路径与关键样式查源码定位根因。',
      '- 修复必须落在根因上；禁止用 `!important` 堆补丁、禁止叠一层遮罩或改一行颜色糊弄过去。',
      '- 汇报时先用 1 到 2 句话说明根因与修法，再列具体改动；不要把「已经修复」当结论而不解释原因。',
    ]
    : []
  // 一键视觉复核：只修明显可读性与对齐问题，干净就明确说无需改动。
  const visualReviewBlock = input.visualReviewMode === true
    ? [
      '',
      '【视觉复核】',
      '- 以资深 UI/UX 评审视角看整页截图：只修明显影响可读性、对比度、对齐或遮挡的问题，不做风格重设计。',
      '- 没有明显问题时不要为了凑改动而改；直接用一两句话告知「当前视觉已干净，无需改动」，不调用 prototype_stage。',
    ]
    : []
  const visualAuditBlock = input.visualAuditIssues === undefined || input.visualAuditIssues.length === 0
    ? []
    : ['', buildStudioVisualAutoHealPrompt(input.visualAuditIssues)]
  // 多锚点或整批自愈属于多步骤修改：先把用户可读的步骤写成清单，进度才有依据。
  const multiStepTurn = input.anchors.length > 1 || (input.visualAuditIssues?.length ?? 0) > 0
  const taskListBlock = multiStepTurn
    ? [
      '',
      '【本轮任务清单】',
      '本轮是多步骤修改：执行前先用 `todo_write` 写一份简短的、用户可读的任务清单（每项一句话），随实际进展整表提交更新（每完成或切换一步就重写整张清单）；单步骤、问答与闲聊不要写清单。',
    ]
    : []

  // 变量白名单只在首轮出现一次：多页模板由工作区块承载，其余场景紧跟 tokenRule。
  const cssVariableRule = multiPage || cssVariables.length === 0
    ? ''
    : `当前模板可用 CSS 变量仅限：${cssVariables.join('、')}（${cssVariableListNote}）（严禁臆造未定义的变量名如 --text-primary / --text-secondary，颜色务必给可降级值或只用上述真实变量）。`
  const isFirstTurn = input.isFirstTurn !== false
  // 已知有无暂存时目标页路径已经唯一，不再让模型二次判断「先 staged 再 pages」。
  const stagedFirstClause = input.hasStaged === undefined ? '（staged 优先，没有暂存再读 pages）' : ''
  const requirementLines = multiPage
    ? [
      `1. 极简修改流：只改界面表现，prototype_stage 固定 requirementId "__template__" 与 changeKind 'visual'；改页前先 file_read 目标页${stagedFirstClause}，改完后局部小改优先用 pageId + pageEdits（精确替换 oldText→newText，不必重抄整页），整页大改再用 pageId + pageHtml 提交完整正文（含本页局部 style/轻量 script；引擎自动 @scope 隔离），summary 给 1 到 4 条人话要点，不要读取或搜索 staged.json。`,
      `2. 视觉与组件自由度：颜色、圆角、阴影、字体只复用${cssVariables.length > 0 ? '下方变量清单里的真实变量' : 'tokens.css 的 :root 变量'}（禁止臆造），亮暗主题都要清晰可读；新建或改造轮播、弹窗、抽屉、步骤条等复杂组件时，直接用标准自包含 HTML + CSS + 轻量 JS 干净实现，不要盲套不熟悉内部结构的 .ui-* 复杂类；跨页跳转用 data-go-page，其余页保持原样。`,
      '3. 看图排障与交付：带截图或整页复核时，先对照截图与 file_read 的源码定位根因，一次改净（禁止用 !important 糊弄）；暂存不会覆盖正式版，能按常识补全的修改仍直接暂存出图，仅当指令明显有歧义（例如用户想新增或改造的功能在模板里已有专门页面）、涉及扩大改动范围（例如一句「改底栏」要同步改多页底栏）、或与已有页面定位冲突需要用户拍板时，直接调用 ask_user_question 弹 1 个精简的选项确认卡（推荐方案放第一个选项），不要只在纯文本末尾口头询问，也不要硬猜覆盖当前页；工具返回失败项时按失败项修正后重试 1 到 2 次，其余情况直接交付，用简洁人话说明根因与改动。',
    ]
    : (() => {
      const lines: string[] = []
      const add = (text: string): void => { lines.push(`${String(lines.length + 1)}. ${text}`) }
      // 首轮只给三条高杠杆约定：边界、视觉与 CSS 隔离、排障与交付。
      add(`边界：${isTemplate ? '只打磨当前模板，不读写业务需求正文与项目级正式原型；' : '不直接覆盖正式版 HTML，也不自行改动需求正文；'}${patchRule} 整页多处不相邻重排时才用 pageId + pageHtml 提交该页，并保留该页全部有效样式；只有大范围跨区块改版才把完整 html 传给 prototype_stage。`)
      add([tokenRule, ...(cssVariableRule === '' ? [] : [cssVariableRule])].join('\n'))
      add(`排障与交付：${removeRule} changedDomPaths 填本轮实际改动区域的 DOM 路径，优先取上面点选锚点的 domPath；只改样式也要填。${summaryRule}${kindRule}${askRule}${retryRule}${reportRule}`)
      return lines
    })()
  const header = isTemplate
    ? (multiPage
      ? '请联合打磨当前官方模板的多页界面意见：可能只是闲聊或询问现状，也可能是具体修改要求。'
      : '请打磨当前官方单页模板的这一轮界面意见：可能只是闲聊或询问现状，也可能是具体修改要求。')
    : `请回应需求 ${input.requirementId}「${input.requirementTitle}」的这一轮原型意见：可能只是闲聊或询问现状，也可能是具体修改要求。`
  // 续轮只给读写入口：跨页多锚点列全部目标页，单页锚点给唯一目标页，无锚点只给当前查看页作为默认参考。
  const currentPage = anchorsOnMultiplePages
    ? undefined
    : anchorsOnOnePage
      ? focusPage
      : activePage
  const currentPageBlock = currentPage === undefined
    ? []
    : [`【当前页】【${currentPage.pageName}】data-tpl-page-id=${currentPage.pageId}（${currentPage.portal === 'mobile' ? '移动端' : 'PC 端'}）`]
  const targetPagePathBlock = !multiPage
    ? []
    : anchorsOnMultiplePages
      ? multiAnchorTargetPageLines()
      : anchorsOnOnePage
        ? (focusPage === undefined ? [] : [targetPagePathLine(focusPage.pageId)])
        : (activePage === undefined
          ? []
          : [defaultPagePathLine(activePage.pageId), currentViewPathLine(activePage.pageId)])
  const inspectHint = input.hasVisualSnapshots === true || input.visualReviewMode === true
    ? ['', isTemplate
      ? '本轮附带真实渲染截图：请先 file_read 当前页代码对照截图定位根因，再用 prototype_stage(pageId, pageHtml) 一次修正。'
      : '本轮附带真实渲染截图：如排查显示异常，请先核对锚点 HTML 与计算样式，定位根因后一次修正。']
    : []

  // 续轮省略作用域、整页清单、变量全集与三条约定，只发当前基准、目标页路径、锚点与意见。
  if (!isFirstTurn) {
    return [
      header,
      ...currentPageBlock,
      ...targetPagePathBlock,
      '',
      '【当前基准】',
      input.baselineNote.trim(),
      '',
      '【点选锚点】',
      anchorLines,
      '',
      '【修改意见】',
      instructionBlock,
      ...(uxTip === '' ? [] : ['', '【UX 组件要点】', uxTip]),
      ...taskListBlock,
      ...visualReviewBlock,
      ...visualAuditBlock,
      ...inspectHint,
    ].join('\n')
  }

  return [
    header,
    ...templateScopeBlock,
    ...templatePagesBlock,
    '',
    '【当前基准】',
    input.baselineNote.trim(),
    '',
    '【点选锚点】',
    anchorLines,
    '',
    '【修改意见】',
    instructionBlock,
    ...(uxTip === '' ? [] : ['', '【UX 组件要点】', uxTip]),
    ...(multiPage ? [] : visualSnapshotBlock),
    ...visualReviewBlock,
    ...visualAuditBlock,
    ...taskListBlock,
    '',
    '【交付要求】',
    ...requirementLines,
  ].join('\n')
}
