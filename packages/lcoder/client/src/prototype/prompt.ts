/** 原型生成提示词：把需求正文、设计系统基础样式块与参考图拼成给原型设计师的指令。 */

import type { StudioAnchorDraft } from '../prototype-studio/anchor-composer.tsx'
import { DEFAULT_PROTOTYPE_LIBRARY, SHARED_SPECIMEN_BASE_CSS, type PrototypeLibrary } from './libraries.ts'
import type { PrototypeDevice } from './recommend.ts'
import type { PrototypeStyleSummary } from './remote.ts'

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
      '【需求正文】',
      input.requirementText.trim(),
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
    '【需求正文】',
    input.requirementText.trim(),
    '',
    ...styleBlocks(resolved),
    '',
    ...designSystemRules(resolved),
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
  }

function formatRequirementBlock(item: ProjectPrototypeRequirementInput): string {
  const title = item.title.trim() === '' ? item.id : `${item.id}「${item.title.trim()}」`
  return [
    `### ${title}（状态：${item.state}）`,
    item.text.trim(),
  ].join('\n')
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
    '**真实多页面应用架构（单文件 SPA，严禁把所有功能堆在一个长页面里）**：提供清晰的侧边栏或顶部导航，按真实信息架构拆分独立页面视图，同一时刻只展示当前激活的一个视图；表单与列表分离，新建/编辑放在独立视图、居中弹窗或右侧抽屉里，点击「+ 新建」或「编辑」才打开；不把大表单、大表格与统计卡片全堆在一屏上下滚动。',
    '**严禁把「需求要点 / 验收口径 / 背景与目标 / 状态机说明」等 PRD 文档文字画成软件界面卡片**，只呈现真实终端用户会看到的界面；业务应用不硬塞官网式 Hero 广告横幅与营销页脚。',
    ...behaviorRules(resolved),
    '手机端底部导航严格使用 4 到 5 个等分 Tab（`grid-template-columns: repeat(N, 1fr)`），禁止横向溢出滚动，严禁渲染出 `undefined` 文本占位。',
    '需求包含登录、找回密码或账号认证（以及带权限管理的后台端）时，必须完整实现登录页与关键子流程：首屏默认进入已登录态，顶部或个人中心提供「退出登录 / 查看登录页」入口，登录页支持一键体验登录并返回主界面。',
    '脚本防错红线：所有 `getElementById`/`querySelector` 结果读写属性前必须先判空（如 `if (el) el.textContent = ...`）；严禁在表单 `reset` 事件监听里再次调用 `form.reset()` 引发死循环；确保脚本引用的每个 `id` 在 HTML 中都存在；表单提交使用 `event.preventDefault()` 避免整页刷新。',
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
        '【目标需求正文】',
        formatRequirementBlock(input.requirement),
      ]
      : [
        `请在现有项目原型基础上，增量补充融入需求 ${input.requirement.id}「${input.requirement.title}」的功能与界面。`,
        '保留现有原型已有的导航、页面模块、数据结构与样式风格，不要推倒重做或删除既有功能；按需求正文新增或扩展对应的导航入口、视图、表单或列表交互。',
        '',
        '【待融入需求正文】',
        formatRequirementBlock(input.requirement),
        '',
        '【当前正式版原型 HTML（增量基线）】',
        input.currentHtml,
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
  const stageRule = focused === undefined
    ? `${String(stageRuleIndex)}. 调用 prototype_stage 暂存结果：**不要传 requirementId**（留空即暂存为项目级统一活原型），html 填完整单文件 HTML，changeKind 填 'visual'，summary 填 1 到 4 条人话摘要（例如「${stageSummaryHint}」）。`
    : `${String(stageRuleIndex)}. 调用 prototype_stage 暂存结果：**不要传 requirementId**（留空即暂存为项目级统一活原型），portal 填 '${focused}'，html 只填${focused === 'admin' ? '管理端' : '用户端'}的完整页面，changeKind 填 'visual'，summary 填 1 到 4 条人话摘要（例如「${stageSummaryHint}」）。`

  return [
    ...headerAndScope,
    ...extraBlock,
    ...supplementBlock,
    '',
    '【生成范围】',
    scopeLine,
    ...styleBlocks(resolved),
    '',
    ...designSystemRules(resolved),
    ...focusedRules(resolved),
    '',
    '【交付要求】',
    ...rules.map((line, index) => `${String(index + 1)}. ${line}`),
    stageRule,
    `${String(retryRuleIndex)}. 若 prototype_stage 返回失败项，按失败项修正后重试 1 到 2 次；仍失败就如实报告，不留半成品。`,
    `${String(reportRuleIndex)}. 最后用 1 到 2 句人话总结本次生成或补充了哪些页面/模块，不复述内部工具细节或文件路径。`,
  ].join('\n')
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
}

/**
 * 把协作流的一轮修改意见拼成给 maniu-prototype 的暂存指令。
 * 只要求模型调用 prototype_stage，不直接改正式版或需求正文；需求正文变更必须显式提案。
 * 无锚点的一轮可能是闲聊：提示词要求这种输入直接回话，不调用任何工具。
 * @param input - 需求、基准说明、修改意见与点选锚点。
 * @returns 发给 maniu-prototype 会话的提示词。
 */
export function buildStudioCoDesignPrompt(input: StudioCoDesignInput): string {
  const anchorLines = input.anchors.length === 0
    ? '（没有点选锚点，按修改意见自行定位 DOM 区域）'
    : input.anchors.map((anchor, index) => [
      `${index + 1}. DOM 路径：${anchor.domPath}`,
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
      .map(item => `#${String(item.index + 1)} ${item.anchor.label ?? item.anchor.domPath}：${item.note}`)
      .join('\n')
  const instructionBlock = collected === '' ? '（未填写整体修改意见，按点选锚点与各自要求处理）' : collected

  const patchRule = '不要直接覆盖正式版 HTML，也不要自行改动需求正文；优先用 prototype_stage 的 patches 做局部修改：每条 patch 给 domPath 与 action——remove 删除该元素，replace 同时给 newHtml 换成新片段，style 同时给 newCss 只改它的内联样式；这类改动不用重吐整份 HTML。'
  const wholePageRule = '只有大范围跨区块改版（大多数区块都要变）才把完整 html 传给 prototype_stage。'
  const summaryRule = `暂存条目 requirement 填 ${input.requirementId}；summary 给 1 到 4 条人话要点，让人不看代码就知道改了什么。`
  const kindRule = "只动表现时 changeKind 填 'visual'；涉及业务规则、口径或字段增删时 changeKind 填 'business'，并同时给出 requirementProposedContent（提案后的需求正文全文），由人确认后才会同步。"
  const retryRule = 'prototype_stage 返回失败项时按失败项修正后重试 1 到 2 次；仍失败就如实报告，不留半成品。'
  const removeRule = '用户对某个选中元素填写「不需要 / 不要 / 去掉 / 删掉」等简短否定词时，代表「将该元素从界面上移除」，请直接删除该元素并暂存，切勿误解为「保持不变」。'
  const reportRule = '最后汇报只用 1 到 2 句人话说清最终改成了什么样；不复述工具调用与内部重试过程，也不要提 .spec/prototypes/ 这类内部文件路径。'
  const noAskRule = '暂存预览不会覆盖正式文件，因此除非指令完全空白，否则直接按最合理的界面设计调用 prototype_stage 产出暂存结果供用户看图确认，严禁调用 ask_user_question 反问打断。'
  const tokenRule = '改动必须复用现有设计系统变量与 `.ui-*` 基础类，不新增裸色值、不改主色与圆角体系。'

  const requirementLines = input.anchors.length === 0
    ? [
      '1. 先判断这一轮要不要动原型：用户若只是打招呼、询问现状或闲聊，没有提出任何修改要求，就不调用任何工具、也不改原型，用 1 到 2 句自然简短的话直接回复（例如请他按住 Alt 点选想改的元素，或直接说出想改哪里）。',
      `2. 确实要改时${patchRule}`,
      `3. ${wholePageRule}`,
      `4. ${summaryRule}`,
      '5. changedDomPaths 填本轮实际改动区域的 DOM 路径；只改样式也要填。',
      `6. ${kindRule}`,
      `7. ${tokenRule}`,
      `8. ${retryRule}`,
      `9. ${removeRule}`,
      `10. ${noAskRule}`,
      `11. ${reportRule}`,
    ]
    : [
      `1. 这一轮有明确的点选元素，按修改意见改这些元素：${patchRule}`,
      `2. ${wholePageRule}`,
      `3. ${summaryRule}`,
      '4. changedDomPaths 填本轮实际改动区域的 DOM 路径，优先取上面点选锚点的 domPath；只改样式也要填。',
      `5. ${kindRule}`,
      `6. ${tokenRule}`,
      `7. ${retryRule}`,
      `8. ${removeRule}`,
      `9. ${noAskRule}`,
      `10. ${reportRule}`,
    ]

  return [
    `请回应需求 ${input.requirementId}「${input.requirementTitle}」的这一轮原型意见：可能只是闲聊或询问现状，也可能是具体修改要求。`,
    '',
    '【当前基准】',
    input.baselineNote.trim(),
    '',
    '【点选锚点】',
    anchorLines,
    '',
    '【修改意见】',
    instructionBlock,
    '',
    '【交付要求】',
    ...requirementLines,
  ].join('\n')
}
