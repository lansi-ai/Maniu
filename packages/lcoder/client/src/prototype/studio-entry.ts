/**
 * 从模板预览直达 Prototype Studio 的共用入口。
 *
 * 模板精调走保留作用域 `__template__`：先把整套模板页种进该作用域的正式版，
 * 再用同一份 HTML 打开 Studio。这样打磨模板不会覆盖任何项目需求或项目级正式原型，
 * Studio 首帧读到的也就是刚种下的模板页。
 *
 * 多页模板用 `section[data-tpl-page-id]` 联合组织：body 上的 `data-active-page` 只显示
 * 当前页，移动端页包 390px 手机框，桌面端页宽屏居中。单选一页模板复用同一套画布壳，
 * 只是只有一页。
 *
 * 唯一的前置条件是打开过任意项目工作区（拿到作用域会话号）；缺少会话号、宿主没有
 * Studio 窗口或开窗失败时返回一句可直接展示的原因，由调用方决定提示位置。
 */

import type { Translate } from '../locale.ts'
import { SHARED_SPECIMEN_BASE_CSS, type PrototypeLibrary } from './libraries.ts'
import { causeText, lcoderBridge, openStudio } from './open.ts'
import {
  buildPatternOverlayScript,
  buildPatternPreviewHtml,
  PATTERN_PREVIEW_CSS,
  pagePatternName,
  patternOverlayOptions,
  type PrototypePagePattern,
} from './patterns.ts'
import { seedTemplateStage, TEMPLATE_SCOPE_ID } from './remote.ts'
import {
  TEMPLATE_INDUSTRY_CATEGORIES,
  templateDesignGuide,
  templateName,
  templateOutline,
  templatePageName,
  templateSummary,
  type PrototypeTemplate,
  type TemplateIndustryCategory,
  type TemplatePortalKind,
} from './templates.ts'

/** 本机工程档键；与主窗保存的工作区作用域一致。 */
const PROJECT_KEY = 'lcoder.m2.project'

/** 模板 Studio 上下文存储键；按作用域会话号隔离，换项目不会读到上一套模板。 */
export const TEMPLATE_STUDIO_CONTEXT_KEY = 'lcoder.studio.templateContext.v1'

/** 主色覆写只接受 `#rrggbb`；非法值一律忽略，避免把任意字符串写进样式。 */
const ACCENT_HEX_PATTERN = /^#[0-9a-fA-F]{6}$/

/** 单页模板精调使用的页面 id。 */
const SINGLE_PAGE_ID = 'single-page'

/** preload 是否提供 Studio 开窗能力；只按性质判断，不调用。 */
interface StudioHostCapability {
  readonly openPrototypeStudio?: unknown
}

/** 在 Studio 中精调一页模板的输入。 */
export interface OpenPatternStudioInput {
  /** 工作区作用域会话号；缺省时从本机工程档里取。 */
  readonly scopeSessionId?: string | null | undefined
  /** 预览使用的设计风格。 */
  readonly library: PrototypeLibrary
  /** 当前页绑定的母版标识。 */
  readonly pattern: string
  /** 预览主题；带入 Studio 后与预览保持一致。 */
  readonly theme: 'light' | 'dark'
  readonly t: Translate
  /** 内置与云端母版清单；缺省为内置 10 套。 */
  readonly patterns?: readonly PrototypePagePattern[] | undefined
}

/** 在 Studio 中联合精调整套模板的输入。 */
export interface OpenTemplateStudioInput {
  /** 工作区作用域会话号；缺省时从本机工程档里取。 */
  readonly scopeSessionId?: string | null | undefined
  /** 选中的整套模板。 */
  readonly template: PrototypeTemplate
  /** 首帧激活的页；缺省为第一页。 */
  readonly activePageIndex?: number | undefined
  /** 预览使用的设计风格。 */
  readonly library: PrototypeLibrary
  /** 预览主题；带入 Studio 后与预览保持一致。 */
  readonly theme: 'light' | 'dark'
  readonly t: Translate
  /** 内置与云端母版清单；缺省为内置 10 套。 */
  readonly patterns?: readonly PrototypePagePattern[] | undefined
}

/** 打开结果：成功，或一句可直接展示的原因。 */
export type OpenPatternStudioResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string }

/** 构造多页 Studio 上下文时需要的模板与视图参数。 */
export interface BuildTemplateStudioHtmlInput {
  readonly template: PrototypeTemplate
  readonly activePageIndex?: number | undefined
  readonly library: PrototypeLibrary
  readonly theme: 'light' | 'dark'
  readonly t: Translate
  readonly patterns?: readonly PrototypePagePattern[] | undefined
  /** 写入上下文的作用域会话号；只用于本地存储隔离。 */
  readonly scopeSessionId?: string | null | undefined
  /**
   * 是否带设备画框；缺省 true，Studio 独立窗行为不变。
   * 嵌进 `ScaledPatternFrame` 时传 false，避免手机壳套手机壳。
   */
  readonly framed?: boolean | undefined
}

/** 模板里的一页：页面身份、所属端与可预览正文。 */
export interface TemplateStudioPage {
  readonly pageId: string
  readonly pageName: string
  /** 页面归属的端形态。 */
  readonly portal: 'mobile' | 'desktop'
  /** 页面在模板里的端归属。 */
  readonly portalKind: 'user' | 'admin' | 'single'
  /** 页面母版标识；精调后仍保留，用于回写模板。 */
  readonly pattern: string
  /** 页面正文 HTML，不含外层设备画框。 */
  readonly html: string
}

/** 一套模板在 Studio 里的联合精调上下文。 */
export interface TemplateStudioContext {
  readonly scopeSessionId: string
  readonly templateId: string
  readonly templateName: string
  readonly builtin: boolean
  readonly category: TemplateIndustryCategory
  readonly customCategoryLabel?: string
  readonly portal: TemplatePortalKind
  readonly libraryId: string
  readonly summary: string
  readonly designGuide: string
  readonly requirementOutline: readonly string[]
  readonly cloudId?: string
  readonly cloudRevision?: number
  readonly activePageId: string
  readonly theme: 'light' | 'dark'
  /** 精调时覆写的主色；缺省沿用素材库令牌。 */
  readonly accentOverride?: string
  readonly pages: readonly TemplateStudioPage[]
  readonly updatedAt: string
}

/** 判定任意值是普通对象。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 本机工程档里的作用域会话号；存储缺失或损坏时按没有工作区处理。 */
function storedScopeSessionId(): string | null {
  try {
    const raw = localStorage.getItem(PROJECT_KEY)
    if (raw === null) return null
    const value: unknown = JSON.parse(raw)
    if (!isRecord(value)) return null
    const id = value['scopeSessionId']
    return typeof id === 'string' && id !== '' ? id : null
  } catch {
    // 工程档损坏时不猜会话号：Remote 缺会话号会显式报错，比拿错会话号安全。
    return null
  }
}

/**
 * 取 Studio 作用域会话号：显式传入优先，其次本机工程档里的 `scopeSessionId`。
 * @param explicit - 调用方显式给出的作用域会话号。
 * @returns 会话号，或 null 表示还没有打开任何项目工作区。
 */
export function resolveTemplateScopeSessionId(explicit?: string | null): string | null {
  const given = explicit?.trim() ?? ''
  if (given !== '') return given
  return storedScopeSessionId()
}

/**
 * 判断页面属于手机端还是桌面端。
 * @param template - 所属模板。
 * @param pattern - 页面母版。
 * @returns 设备形态。
 */
function pagePortalOf(template: PrototypeTemplate, pattern: string): 'mobile' | 'desktop' {
  if (pattern.startsWith('desktop.')) return 'desktop'
  if (pattern.startsWith('mobile.')) return 'mobile'
  return template.portal === 'desktop' ? 'desktop' : 'mobile'
}

/**
 * 从一份母版预览文档里取页面正文。
 *
 * 预览文档自带 `<script>` 演示浮层，画布壳不需要它；只保留 body 内的页面结构，
 * 令牌与母版样式随后由画布文档统一内联。
 * @param html - `buildPatternPreviewHtml` 的完整文档。
 * @returns 页面正文 HTML。
 */
function previewBodyHtml(html: string): string {
  const match = /<body[^>]*>([\s\S]*?)<\/body>/iu.exec(html)
  const body = match === null ? html : match[1] ?? ''
  return body.replace(/<script[\s\S]*?<\/script>/giu, '').trim()
}

/**
 * 统一页面正文的序列化口径：上下文与抽取都过一遍 DOM，避免换行/属性顺序差异被误判成修改。
 * @param html - 页面正文或完整文档。
 * @returns 归一化后的页面正文。
 */
function normalizePageHtml(html: string): string {
  if (html.trim() === '' || typeof DOMParser === 'undefined') return html.trim()
  const document = new DOMParser().parseFromString(html, 'text/html')
  return document.body.innerHTML.trim()
}

/**
 * 取一页的正文：精调页优先，否则按当前母版即时生成。
 * @param page - 模板页映射。
 * @param input - 素材库、主题与母版清单。
 * @returns 页面正文 HTML；自由排版页没有正文时为空串。
 */
function pageHtmlOf(
  page: PrototypeTemplate['pages'][number],
  input: BuildTemplateStudioHtmlInput,
): string {
  const custom = page.customHtml?.trim() ?? ''
  if (custom !== '') return normalizePageHtml(custom)
  if (page.pattern === 'custom') return ''
  return normalizePageHtml(previewBodyHtml(buildPatternPreviewHtml(
    input.library,
    page.pattern,
    input.theme,
    input.t,
    input.patterns,
  )))
}

/** 转义 HTML 属性值。 */
function escapeAttribute(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

/** 转义 HTML 文本节点。 */
function escapeText(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

/**
 * 把整套模板折成 Studio 上下文；写入本地存储前也走同一份归一化。
 * @param input - 模板、当前页、素材库与作用域会话号。
 * @returns 可直接保存与渲染的多页上下文。
 */
export function buildTemplateStudioContext(input: BuildTemplateStudioHtmlInput): TemplateStudioContext {
  const pages: TemplateStudioPage[] = input.template.pages.map((page, index) => ({
    pageId: `tpl-page-${String(index + 1)}`,
    pageName: templatePageName(page, input.template, input.t),
    portal: pagePortalOf(input.template, page.pattern),
    portalKind: page.portal,
    pattern: page.pattern,
    html: pageHtmlOf(page, input),
  }))
  const requested = input.activePageIndex ?? 0
  const activeIndex = pages.length === 0 ? 0 : Math.min(Math.max(0, Math.trunc(requested)), pages.length - 1)
  const activePageId = pages[activeIndex]?.pageId ?? SINGLE_PAGE_ID
  return {
    scopeSessionId: input.scopeSessionId?.trim() ?? '',
    templateId: input.template.id,
    templateName: templateName(input.template, input.t),
    builtin: input.template.builtin,
    category: input.template.category,
    ...(input.template.customCategoryLabel === undefined
      ? {}
      : { customCategoryLabel: input.template.customCategoryLabel }),
    portal: input.template.portal,
    libraryId: input.template.libraryId,
    summary: templateSummary(input.template, input.t),
    designGuide: templateDesignGuide(input.template, input.t),
    requirementOutline: templateOutline(input.template, input.t),
    ...(input.template.cloudId === undefined ? {} : { cloudId: input.template.cloudId }),
    ...(input.template.cloudRevision === undefined ? {} : { cloudRevision: input.template.cloudRevision }),
    activePageId,
    theme: input.theme,
    pages,
    updatedAt: new Date().toISOString(),
  }
}

/**
 * 画布壳样式：手机框与宽屏画框都内嵌进同一份文档。
 *
 * 手机页固定 390px 宽、36px 圆角、8px 深色描边并居中，不随窗口拉伸；
 * 桌面页居中且最大 1280px 宽。单页与多页模板共用这份样式。
 */
const TEMPLATE_CANVAS_CSS = `html, body { min-height: 100%; }
body { margin: 0; padding: 0; background: #eef0f4; color: var(--fg, #18181b); }
body[data-active-page] .lcoder-tpl-page { display: none; }
.lcoder-canvas-mobile {
  display: flex; align-items: flex-start; justify-content: center;
  min-height: 100vh; padding: 24px; box-sizing: border-box;
  background:
    radial-gradient(circle at 1px 1px, rgba(15, 23, 42, 0.07) 1px, transparent 0) 0 0 / 20px 20px,
    #eef0f4;
}
.lcoder-phone {
  position: relative;
  flex: 0 0 auto; display: flex; flex-direction: column;
  width: 390px; height: 844px; max-height: calc(100vh - 48px); min-height: 640px;
  border: 8px solid #18181b; border-radius: 36px; overflow: hidden;
  background: #f8fafc;
  box-shadow: 0 24px 60px -20px rgba(15, 23, 42, 0.25), 0 0 0 1px rgba(15, 23, 42, 0.08);
}
.lcoder-phone-body { position: relative; flex: 1 1 auto; min-height: 0; overflow-y: auto; background: #f8fafc; }
.lcoder-phone-body > .preview-mobile { min-height: 100%; height: 100%; }
.lcoder-canvas-desktop {
  display: flex; justify-content: center;
  min-height: 100vh; padding: 24px; box-sizing: border-box; background: #f4f4f5;
}
.lcoder-desktop {
  position: relative;
  width: 100%; max-width: 1280px; overflow: hidden;
  border-radius: 14px; border: 1px solid rgba(15, 23, 42, 0.08); background: #ffffff;
  box-shadow: 0 12px 32px -12px rgba(15, 23, 42, 0.16);
}
.lcoder-desktop-body { position: relative; min-height: calc(100vh - 48px); }
/* 预览骨架态：保留画框与导航，正文铺一层可感知的加载骨架。 */
body[data-preview-state="loading"] .lcoder-phone-body::after,
body[data-preview-state="loading"] .lcoder-desktop-body::after {
  content: ''; position: absolute; inset: 0; z-index: 6;
  background-color: var(--bg-canvas, #f8fafc);
  background-image:
    linear-gradient(90deg, var(--bg-subtle, #e4e4e7) 25%, var(--border-subtle, #d4d4d8) 50%, var(--bg-subtle, #e4e4e7) 75%),
    linear-gradient(90deg, var(--bg-subtle, #e4e4e7) 25%, var(--border-subtle, #d4d4d8) 50%, var(--bg-subtle, #e4e4e7) 75%),
    linear-gradient(90deg, var(--bg-subtle, #e4e4e7) 25%, var(--border-subtle, #d4d4d8) 50%, var(--bg-subtle, #e4e4e7) 75%);
  background-repeat: no-repeat;
  background-size: 62% 16px, 82% 12px, 82% 12px;
  background-position: 20px 24px, 20px 56px, 20px 78px;
  animation: lcoder-shimmer 1.4s linear infinite;
}`

/**
 * 嵌入模式（`framed: false`）的画布覆写：去掉 24px 灰底留白与手机外描边/大圆角、
 * 桌面外框与留白，让宿主 `ScaledPatternFrame` 成为唯一的设备画框。
 */
const TEMPLATE_UNFRAMED_CSS = `body { background: #ffffff; }
.lcoder-canvas-mobile { min-height: 100vh; padding: 0; background: transparent; }
.lcoder-phone {
  width: 100%; height: 100vh; min-height: 0; max-height: none;
  border: 0; border-radius: 0; box-shadow: none; background: transparent;
}
.lcoder-canvas-desktop { min-height: 100vh; padding: 0; background: transparent; }
.lcoder-desktop {
  max-width: none; border: 0; border-radius: 0; box-shadow: none; background: transparent;
}
.lcoder-desktop-body { min-height: 100vh; }`

/** 把一页正文包进手机框或宽屏画框。 */
function pageSectionHtml(page: TemplateStudioPage): string {
  const attributes = [
    'class="lcoder-tpl-page"',
    `data-tpl-page-id="${escapeAttribute(page.pageId)}"`,
    `data-tpl-page-name="${escapeAttribute(page.pageName)}"`,
    `data-tpl-portal="${page.portal}"`,
  ].join(' ')
  const canvas = page.portal === 'mobile'
    ? `<div class="lcoder-canvas lcoder-canvas-mobile"><div class="lcoder-phone"><div class="lcoder-phone-body">${page.html}</div></div></div>`
    : `<div class="lcoder-canvas lcoder-canvas-desktop"><div class="lcoder-desktop"><div class="lcoder-desktop-body">${page.html}</div></div></div>`
  return `<section ${attributes}>${canvas}</section>`
}

/**
 * 页面切换脚本：body 上的激活页属性是唯一状态，消息与全局函数都走它。
 *
 * 画布内点击直接切页：带 data-go-page / data-nav-page / data-page 的元素或祖先、
 * 指向 `#tpl-page-*` 的锚点按页面 id 或页面名匹配；普通底部导航与侧栏导航没有标注时，
 * 先按文本匹配同端页面名，再按导航序号落到第 N 个同端页面。Alt 点击与选择模式放行给
 * 检查器上报元素，不在这里跳页；同一规则也保护浮层委托，Alt 点按钮不会弹抽屉。
 * @param t - 取词函数；浮层文案与页面可见文案都来自词典。
 * @returns 可直接内联进多页画布的脚本源码。
 */
function templatePageScript(t: Translate): string {
  const overlayOptions = JSON.stringify(patternOverlayOptions(t))
  return `(function () {
  var OVERLAY_OPTIONS = ${overlayOptions};
${buildPatternOverlayScript()};
  var PAGE_SELECTOR = '.lcoder-tpl-page'
  var NAV_SELECTOR = '.preview-tabbar button, .preview-side .preview-nav, .tabbar button, [role="tablist"] button, [data-sidebar-nav]'
  var GO_ATTRIBUTES = ['data-go-page', 'data-nav-page', 'data-page']
  function sections() {
    return Array.prototype.slice.call(document.querySelectorAll(PAGE_SELECTOR))
  }
  function sectionOf(target) {
    return target && target.closest ? target.closest(PAGE_SELECTOR) : null
  }
  function portalOf(section) {
    return section && section.getAttribute('data-tpl-portal') === 'desktop' ? 'desktop' : 'mobile'
  }
  function normalize(text) {
    return String(text || '').replace(/\\s+/g, '')
  }
  function scrollToTop(activeId) {
    var list = sections()
    var current = null
    for (var index = 0; index < list.length; index += 1) {
      if (list[index].getAttribute('data-tpl-page-id') === activeId) current = list[index]
    }
    var scroller = current === null ? null : current.querySelector('.lcoder-phone-body, .lcoder-desktop-body')
    if (scroller !== null) scroller.scrollTop = 0
    if (typeof window.scrollTo === 'function') window.scrollTo(0, 0)
  }
  function navItems(section) {
    if (section === null) return []
    return Array.prototype.slice.call(section.querySelectorAll('.preview-tabbar button, .preview-side .preview-nav, .tabbar button'))
  }
  function goAttributeOf(item) {
    var go = item.getAttribute('data-go-page')
    if (go === null || go === '') go = item.getAttribute('data-nav-page')
    return go === null ? '' : go
  }
  function syncNavActive(section, pageId, clickedIndex) {
    if (section === null) return
    var items = navItems(section)
    var pageName = normalize(section.getAttribute('data-tpl-page-name'))
    for (var reset = 0; reset < items.length; reset += 1) {
      items[reset].classList.remove('is-active')
      items[reset].removeAttribute('aria-current')
    }
    var matched = null
    for (var scan = 0; scan < items.length; scan += 1) {
      var go = goAttributeOf(items[scan])
      var text = normalize(items[scan].textContent)
      var byAttribute = go !== '' && (go === pageId || normalize(go) === pageName)
      var byText = text !== '' && pageName !== '' && (text === pageName || pageName.indexOf(text) >= 0 || text.indexOf(pageName) >= 0)
      if (matched === null && (byAttribute || byText)) matched = items[scan]
    }
    if (matched === null) {
      var position = typeof clickedIndex === 'number' ? clickedIndex : -1
      if (position < 0) {
        var portal = portalOf(section)
        var siblings = sections().filter(function (entry) { return portalOf(entry) === portal })
        position = siblings.indexOf(section)
      }
      if (position >= 0 && items.length > 0) matched = items[Math.min(position, items.length - 1)]
    }
    if (matched !== null) {
      matched.classList.add('is-active')
      matched.setAttribute('aria-current', 'page')
    }
  }
  // 嵌入资源库面板时把页面切换回传宿主：面板据此高亮右侧页面列表，且不重载画布。
  function notifyHostPageChanged(pageId) {
    if (window.parent === window) return
    try {
      window.parent.postMessage({ type: 'lcoder-template-page-changed', pageId: pageId }, '*')
    } catch (error) {
      // 跨域父窗拒绝消息时静默：画布自身切页仍然生效。
    }
  }
  function show(pageId, clickedIndex) {
    if (!pageId) return false
    var list = sections()
    var target = null
    for (var index = 0; index < list.length; index += 1) {
      if (list[index].getAttribute('data-tpl-page-id') === pageId) target = list[index]
    }
    if (target === null) return false
    document.body.setAttribute('data-active-page', pageId)
    syncNavActive(target, pageId, clickedIndex)
    scrollToTop(pageId)
    notifyHostPageChanged(pageId)
    return true
  }
  function showByName(name) {
    var wanted = normalize(name)
    if (wanted === '') return false
    var list = sections()
    for (var index = 0; index < list.length; index += 1) {
      if (normalize(list[index].getAttribute('data-tpl-page-name')) === wanted) {
        return show(list[index].getAttribute('data-tpl-page-id'))
      }
    }
    return false
  }
  function showTarget(value) {
    var wanted = String(value || '').trim()
    if (wanted === '') return false
    if (show(wanted)) return true
    if (showByName(wanted)) return true
    // 导航文案常是页面名的简称：先认完整页名，再认互相包含的一段。
    var list = sections()
    var name = normalize(wanted)
    for (var index = 0; index < list.length; index += 1) {
      var pageName = normalize(list[index].getAttribute('data-tpl-page-name'))
      if (pageName !== '' && (pageName.indexOf(name) >= 0 || name.indexOf(pageName) >= 0)) {
        return show(list[index].getAttribute('data-tpl-page-id'))
      }
    }
    return false
  }
  function attributeTarget(target) {
    for (var index = 0; index < GO_ATTRIBUTES.length; index += 1) {
      var holder = target.closest('[' + GO_ATTRIBUTES[index] + ']')
      if (holder !== null) return holder.getAttribute(GO_ATTRIBUTES[index])
    }
    return null
  }
  function navIndexOf(item) {
    var parent = item.parentElement
    if (parent === null) return -1
    var siblings = Array.prototype.slice.call(parent.children).filter(function (node) {
      return node.matches('button, a, .preview-nav, [data-sidebar-nav]')
    })
    return siblings.indexOf(item)
  }
  function jumpByNav(item) {
    var portal = portalOf(sectionOf(item))
    var list = sections().filter(function (entry) { return portalOf(entry) === portal })
    if (list.length === 0) return false
    var text = normalize(item.textContent)
    var matched = null
    for (var index = 0; index < list.length; index += 1) {
      if (text !== '' && normalize(list[index].getAttribute('data-tpl-page-name')) === text) matched = list[index]
    }
    if (matched === null && text !== '') {
      for (var scan = 0; scan < list.length; scan += 1) {
        var name = normalize(list[scan].getAttribute('data-tpl-page-name'))
        if (name !== '' && (name.indexOf(text) >= 0 || text.indexOf(name) >= 0)) matched = list[scan]
      }
    }
    var position = navIndexOf(item)
    if (matched !== null) return show(matched.getAttribute('data-tpl-page-id'), position)
    if (position < 0) return false
    var fallback = list[Math.min(position, list.length - 1)]
    return fallback === undefined ? false : show(fallback.getAttribute('data-tpl-page-id'), position)
  }
  function handleClick(event) {
    var target = event.target
    if (!(target instanceof Element)) return
    if (event.altKey === true) return
    var root = document.documentElement
    var selectMode = root.dataset === undefined
      ? root.getAttribute('data-lcoder-select-mode')
      : root.dataset.lcoderSelectMode
    if (selectMode === 'true') return
    var sheet = target.closest('[data-open-sheet]')
    var modal = target.closest('[data-open-modal]')
    if (sheet !== null || modal !== null) {
      event.preventDefault()
      var opener = sheet !== null ? window.__lcoderOpenSheet : window.__lcoderOpenModal
      if (typeof opener === 'function') opener(OVERLAY_OPTIONS)
      return
    }
    var go = attributeTarget(target)
    if (go !== null && showTarget(go)) {
      event.preventDefault()
      return
    }
    var link = target.closest('a[href^="#tpl-page-"]')
    if (link !== null && show(String(link.getAttribute('href') || '').slice(1))) {
      event.preventDefault()
      return
    }
    var nav = target.closest(NAV_SELECTOR)
    if (nav !== null && jumpByNav(nav)) event.preventDefault()
  }
  function setTheme(theme) {
    var next = theme === 'dark' ? 'dark' : 'light'
    document.documentElement.setAttribute('data-theme', next)
    return next
  }
  function setAccent(color) {
    var value = String(color || '').trim()
    if (!/^#[0-9a-fA-F]{6}$/.test(value)) return false
    var rootStyle = document.documentElement.style
    rootStyle.setProperty('--accent', value)
    rootStyle.setProperty('--accent-soft', 'color-mix(in srgb, ' + value + ' 14%, transparent)')
    return true
  }
  function setPreviewState(state) {
    var next = state === 'loading' ? 'loading' : 'normal'
    if (next === 'loading') document.body.setAttribute('data-preview-state', 'loading')
    else document.body.removeAttribute('data-preview-state')
    return next
  }
  window.__lcoderSwitchTemplatePage = show
  window.__lcoderSetTheme = setTheme
  window.__lcoderSetAccent = setAccent
  window.__lcoderSetPreviewState = setPreviewState
  document.addEventListener('click', handleClick)
  window.addEventListener('message', function (event) {
    var data = event && event.data
    if (!data || typeof data !== 'object') return
    if (data.type === 'lcoder-switch-page') {
      show(String(data.pageId || ''))
      return
    }
    if (data.type === 'lcoder-set-theme') {
      setTheme(data.theme)
      return
    }
    if (data.type === 'lcoder-set-accent') {
      setAccent(data.accent)
      return
    }
    if (data.type === 'lcoder-preview-state') setPreviewState(data.state)
  })
})()`
}

/**
 * 主色覆写样式：亮暗两套同步，非法值直接忽略。
 * @param accentOverride - 可选 `#rrggbb` 主色。
 * @returns 追加到画布样式后的覆写规则；没有合法主色时为空串。
 */
function accentOverrideCss(accentOverride: string | undefined): string {
  if (accentOverride === undefined || !ACCENT_HEX_PATTERN.test(accentOverride)) return ''
  return `
/* 模板精调：主色覆写（亮/暗同步） */
:root, [data-theme="dark"] {
  --accent: ${accentOverride};
  --accent-soft: color-mix(in srgb, ${accentOverride} 14%, transparent);
}`
}

/**
 * 把上下文渲染成带设备画框的多页单文件 HTML。
 * @param context - 模板页与激活页。
 * @param library - 提供令牌与基础层的设计系统。
 * @param t - 取词函数；画布浮层文案走词典。
 * @returns 可直接写进 Studio 画布的单文件 HTML。
 */
function renderTemplateStudioHtml(
  context: TemplateStudioContext,
  library: PrototypeLibrary,
  t: Translate,
  framed = true,
): string {
  const activeRules = context.pages
    .map(page => `body[data-active-page="${page.pageId}"] .lcoder-tpl-page[data-tpl-page-id="${page.pageId}"] { display: block; }`)
    .join('\n')
  return `<!doctype html>
<html lang="zh-CN" data-theme="${context.theme}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeAttribute(context.templateName)}</title>
<style>
${library.tokensCss}
${SHARED_SPECIMEN_BASE_CSS}
${library.baseCss}
${accentOverrideCss(context.accentOverride)}
${PATTERN_PREVIEW_CSS}
${TEMPLATE_CANVAS_CSS}
${framed ? '' : TEMPLATE_UNFRAMED_CSS}
${activeRules}
</style>
</head>
<body data-active-page="${escapeAttribute(context.activePageId)}" data-template-name="${escapeAttribute(context.templateName)}">
${context.pages.map(pageSectionHtml).join('\n')}
<script>
${templatePageScript(t)}
</script>
</body>
</html>`
}

/**
 * 构造多页模板的 Studio HTML。
 * @param input - 模板、当前页、素材库与作用域会话号。
 * @returns 带手机框与宽屏画框的多页单文件 HTML。
 */
export function buildTemplateStudioHtml(input: BuildTemplateStudioHtmlInput): string {
  return renderTemplateStudioHtml(
    buildTemplateStudioContext(input),
    input.library,
    input.t,
    input.framed !== false,
  )
}

/** 画布文档里的一页：面板据此反查 pageIndex 并按 pageId 发切页消息。 */
export interface TemplateStudioDocumentPage {
  readonly pageId: string
  readonly pageName: string
  readonly portal: 'mobile' | 'desktop'
}

/** 多页画布文档：一次构造同时给出 HTML 与页面顺序。 */
export interface TemplateStudioDocument {
  readonly html: string
  readonly pages: readonly TemplateStudioDocumentPage[]
}

/**
 * 构造可嵌进 `ScaledPatternFrame` 的多页画布：一次生成 HTML 与页面顺序，
 * 面板不再为了 pageId 反查单独重建一遍上下文。
 * @param input - 模板、当前页、素材库、主题与是否带设备画框。
 * @returns 画布 HTML 与按文档顺序排列的页面。
 */
export function buildTemplateStudioDocument(input: BuildTemplateStudioHtmlInput): TemplateStudioDocument {
  const context = buildTemplateStudioContext(input)
  return {
    html: renderTemplateStudioHtml(context, input.library, input.t, input.framed !== false),
    pages: context.pages.map(page => ({
      pageId: page.pageId,
      pageName: page.pageName,
      portal: page.portal,
    })),
  }
}

/**
 * 取单页模板的 Studio 上下文；只用于渲染画布，不写入本地存储。
 * @param input - 素材库、母版、主题与母版清单。
 * @returns 只有一页的上下文。
 */
function singlePageContext(input: OpenPatternStudioInput): TemplateStudioContext {
  const pattern = input.pattern.startsWith('desktop.') ? 'desktop' : 'mobile'
  const found = input.patterns?.find(item => item.id === input.pattern)
  const pageName = found === undefined ? input.pattern : pagePatternName(found, input.t)
  const page: TemplateStudioPage = {
    pageId: SINGLE_PAGE_ID,
    pageName,
    portal: pattern,
    portalKind: 'single',
    pattern: input.pattern,
    html: normalizePageHtml(previewBodyHtml(buildPatternPreviewHtml(
      input.library,
      input.pattern,
      input.theme,
      input.t,
      input.patterns,
    ))),
  }
  return {
    scopeSessionId: '',
    templateId: '',
    templateName: pageName,
    builtin: true,
    category: 'custom',
    portal: pattern,
    libraryId: input.library.id,
    summary: '',
    designGuide: '',
    requirementOutline: [],
    activePageId: SINGLE_PAGE_ID,
    theme: input.theme,
    pages: [page],
    updatedAt: new Date().toISOString(),
  }
}

/**
 * 写入或覆盖一套模板上下文；按作用域会话号隔离在同一份存储里。
 * @param context - 已归一化的多页上下文。
 */
export function saveTemplateStudioContext(context: TemplateStudioContext): void {
  const scope = context.scopeSessionId.trim()
  if (scope === '') return
  try {
    const raw = localStorage.getItem(TEMPLATE_STUDIO_CONTEXT_KEY)
    const parsed: unknown = raw === null ? null : JSON.parse(raw)
    const items = isRecord(parsed) && isRecord(parsed['items']) ? { ...parsed['items'] } : {}
    items[scope] = context
    localStorage.setItem(TEMPLATE_STUDIO_CONTEXT_KEY, JSON.stringify({ version: 1, items }))
  } catch {
    // 存储被禁用或配额不足时 Studio 仍按已生成 HTML 工作，只是无法跨刷新恢复上下文。
  }
}

/** 解析一页上下文；缺字段或类型不符时返回 undefined。 */
function parseTemplateStudioPage(value: unknown): TemplateStudioPage | undefined {
  if (!isRecord(value)) return undefined
  const pageId = typeof value.pageId === 'string' ? value.pageId.trim() : ''
  const pageName = typeof value.pageName === 'string' ? value.pageName.trim() : ''
  const pattern = typeof value.pattern === 'string' ? value.pattern.trim() : ''
  const html = typeof value.html === 'string' ? value.html : undefined
  const portal = value.portal === 'desktop' ? 'desktop' : value.portal === 'mobile' ? 'mobile' : undefined
  const portalKind = value.portalKind === 'user' || value.portalKind === 'admin' || value.portalKind === 'single'
    ? value.portalKind
    : undefined
  if (pageId === '' || pageName === '' || html === undefined || portal === undefined || portalKind === undefined) {
    return undefined
  }
  return { pageId, pageName, portal, portalKind, pattern, html }
}

/** 解析一套上下文；模板名或页面列表不可用时返回 null。 */
function parseTemplateStudioContext(value: unknown): TemplateStudioContext | null {
  if (!isRecord(value)) return null
  const templateName = typeof value.templateName === 'string' ? value.templateName.trim() : ''
  if (templateName === '') return null
  const pages = Array.isArray(value.pages)
    ? value.pages.flatMap((entry) => {
      const page = parseTemplateStudioPage(entry)
      return page === undefined ? [] : [page]
    })
    : []
  if (pages.length === 0) return null
  const category: TemplateIndustryCategory = typeof value.category === 'string'
    ? TEMPLATE_INDUSTRY_CATEGORIES.find(item => item.id === value.category)?.id ?? 'custom'
    : 'custom'
  const portal: TemplatePortalKind = value.portal === 'mobile' || value.portal === 'desktop' ? value.portal : 'dual'
  const activePageId = typeof value.activePageId === 'string'
    && pages.some(page => page.pageId === value.activePageId)
    ? value.activePageId
    : pages[0]?.pageId ?? SINGLE_PAGE_ID
  const requirementOutline = Array.isArray(value.requirementOutline)
    ? value.requirementOutline.filter((item): item is string => typeof item === 'string')
    : []
  const cloudId = typeof value.cloudId === 'string' && value.cloudId !== '' ? value.cloudId : undefined
  const cloudRevision = typeof value.cloudRevision === 'number' && Number.isInteger(value.cloudRevision)
    ? value.cloudRevision
    : undefined
  const accentOverride = typeof value.accentOverride === 'string' && ACCENT_HEX_PATTERN.test(value.accentOverride)
    ? value.accentOverride
    : undefined
  return {
    scopeSessionId: typeof value.scopeSessionId === 'string' ? value.scopeSessionId : '',
    templateId: typeof value.templateId === 'string' ? value.templateId : '',
    templateName,
    builtin: value.builtin === true,
    category,
    ...(typeof value.customCategoryLabel === 'string' && value.customCategoryLabel !== ''
      ? { customCategoryLabel: value.customCategoryLabel }
      : {}),
    portal,
    libraryId: typeof value.libraryId === 'string' && value.libraryId !== '' ? value.libraryId : '',
    summary: typeof value.summary === 'string' ? value.summary : '',
    designGuide: typeof value.designGuide === 'string' ? value.designGuide : '',
    requirementOutline,
    ...(cloudId === undefined ? {} : { cloudId }),
    ...(cloudRevision === undefined ? {} : { cloudRevision }),
    activePageId,
    theme: value.theme === 'dark' ? 'dark' : 'light',
    ...(accentOverride === undefined ? {} : { accentOverride }),
    pages,
    updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : new Date().toISOString(),
  }
}

/**
 * 读取某个作用域会话的模板上下文；没有、损坏或旧格式时返回 null。
 * @param scopeSessionId - 工作区作用域会话号。
 * @returns 多页上下文或 null。
 */
export function loadTemplateStudioContext(
  scopeSessionId: string | null | undefined,
): TemplateStudioContext | null {
  const scope = scopeSessionId?.trim() ?? ''
  if (scope === '') return null
  try {
    const raw = localStorage.getItem(TEMPLATE_STUDIO_CONTEXT_KEY)
    if (raw === null || raw === '') return null
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed) || !isRecord(parsed['items'])) return null
    return parseTemplateStudioContext(parsed['items'][scope])
  } catch {
    // 上下文损坏时按没有上下文处理：单选一页模板仍可精调，不会卡死入口。
    return null
  }
}

/**
 * 切换多页模板的激活页，只改 body 上的 `data-active-page`。
 * @param html - 多页单文件 HTML。
 * @param pageId - 目标页 id。
 * @returns 切换后的 HTML；目标页不存在时原样返回。
 */
export function switchTemplateStudioActivePage(html: string, pageId: string): string {
  if (pageId === '' || !html.includes(`data-tpl-page-id="${pageId}"`)) return html
  if (/<body[^>]*\bdata-active-page="[^"]*"/iu.test(html)) {
    return html.replace(/(<body[^>]*\bdata-active-page=")[^"]*(")/iu, (_matched, before: string, after: string) => (
      `${before}${pageId}${after}`
    ))
  }
  return html.replace(/<body\b/iu, () => `<body data-active-page="${pageId}"`)
}

/**
 * 切换画布预览态：加载骨架屏只改 body 上的 `data-preview-state`。
 * @param html - 多页单文件 HTML。
 * @param state - `loading` 铺骨架屏，其余按正常态处理。
 * @returns 切换后的 HTML。
 */
export function setTemplateStudioPreviewState(
  html: string,
  state: 'normal' | 'loading',
): string {
  const cleared = html.replace(/ data-preview-state="[^"]*"/iu, '')
  if (state !== 'loading') return cleared
  return cleared.replace(/<body\b/iu, () => '<body data-preview-state="loading"')
}

/**
 * 从多页 HTML 里抽取每一页的正文，供跨页批注与保存回写使用。
 * @param html - 多页单文件 HTML；也接受单选一页模板的 HTML。
 * @returns 按文档顺序排列的页面；没有页面 section 时为空数组。
 */
export function extractTemplateStudioPages(html: string): readonly TemplateStudioPage[] {
  if (html.trim() === '') return []
  if (typeof DOMParser === 'undefined') return []
  const document = new DOMParser().parseFromString(html, 'text/html')
  const sections = [...document.querySelectorAll('section[data-tpl-page-id]')]
  return sections.flatMap((section) => {
    const pageId = section.getAttribute('data-tpl-page-id')?.trim() ?? ''
    if (pageId === '') return []
    const portal = section.getAttribute('data-tpl-portal') === 'desktop' ? 'desktop' : 'mobile'
    const body = section.querySelector('.lcoder-phone-body, .lcoder-desktop-body')
    return [{
      pageId,
      pageName: section.getAttribute('data-tpl-page-name')?.trim() ?? pageId,
      portal,
      portalKind: portal === 'desktop' ? 'admin' : 'user',
      pattern: '',
      html: (body ?? section).innerHTML.trim(),
    }]
  })
}

/** 在 Studio 内新增一页的输入。 */
export interface CreateTemplateStudioPageInput {
  /** 新页面名称；空名时回退成「新页面 N」。 */
  readonly pageName: string
  /** 新页面所属端；跟随页面条当前分段。 */
  readonly portal: 'mobile' | 'desktop'
  /** 初始页型母版：`mobile.*` / `desktop.*`，或 `custom` 表示空白自由页。 */
  readonly pattern: string
  readonly library: PrototypeLibrary
  readonly theme: 'light' | 'dark'
  readonly t: Translate
  /** 内置与云端已装母版清单；缺省为内置 10 套。 */
  readonly patterns?: readonly PrototypePagePattern[] | undefined
  /** 现有页面 id；用于生成不冲突的新 id。 */
  readonly existingIds: readonly string[]
}

/** 空白自由页里可精调的占位正文；没有母版骨架时用它撑起一页。 */
function customPageHtml(pageName: string, t: Translate): string {
  const title = escapeText(pageName)
  const hint = escapeText(t('studio.pageCustomPlaceholder'))
  const body = escapeText(t('studio.pageCustomPlaceholderBody'))
  return `<div class="lcoder-custom-page" style="display:flex;flex-direction:column;gap:12px;padding:20px;box-sizing:border-box;min-height:100%;">
<div style="padding:16px;border:1px dashed rgba(15, 23, 42, 0.18);border-radius:12px;background:#ffffff;">
<p style="margin:0;font-size:14px;font-weight:600;color:#18181b;">${title}</p>
<p style="margin:6px 0 0;font-size:12px;line-height:1.6;color:#71717a;">${hint}</p>
</div>
<div style="display:flex;flex:1 1 auto;align-items:center;justify-content:center;min-height:120px;border:1px dashed rgba(15, 23, 42, 0.18);border-radius:12px;background:#fafafa;color:#a1a1aa;font-size:12px;">${body}</div>
</div>`
}

/**
 * 生成一个不与现有页面冲突的新页面 id。
 * @param portal - 页面所属端。
 * @param existingIds - 现有页面 id。
 * @returns 唯一 id，形如 `tpl-mobile-1`。
 */
function uniquePageId(portal: 'mobile' | 'desktop', existingIds: readonly string[]): string {
  const prefix = portal === 'mobile' ? 'tpl-mobile' : 'tpl-desktop'
  const taken = new Set(existingIds)
  let index = 1
  while (taken.has(`${prefix}-${index}`)) index += 1
  return `${prefix}-${index}`
}

/**
 * 在 Studio 内新增一页：母版页抽中性正文，空白自由页生成带占位容器的初始正文。
 * @param input - 页面名、所属端、初始母版、设计系统与现有页面 id。
 * @returns 可直接追加进上下文的页面。
 */
export function createTemplateStudioPage(input: CreateTemplateStudioPageInput): TemplateStudioPage {
  const pageId = uniquePageId(input.portal, input.existingIds)
  const pageName = input.pageName.trim() === ''
    ? input.t('studio.pageAddDefaultName', { index: input.existingIds.length + 1 })
    : input.pageName.trim()
  const html = input.pattern === 'custom'
    ? customPageHtml(pageName, input.t)
    : normalizePageHtml(previewBodyHtml(buildPatternPreviewHtml(
      input.library,
      input.pattern,
      input.theme,
      input.t,
      input.patterns,
    )))
  return {
    pageId,
    pageName,
    portal: input.portal,
    portalKind: input.portal === 'desktop' ? 'admin' : 'user',
    pattern: input.pattern,
    html,
  }
}

/** 重建整套多页 HTML 的输入。 */
export interface RebuildTemplateStudioHtmlInput {
  /** 页集合与画框来源；页顺序即画布顺序。 */
  readonly context: TemplateStudioContext
  readonly library: PrototypeLibrary
  /** 取词函数；重建画布内的浮层文案走词典。 */
  readonly t: Translate
  /** 目标激活页；缺省沿用上下文里的激活页。 */
  readonly activePageId?: string | undefined
  /** 当前已精调的各页正文（优先 staged html 抽取结果）；缺省用上下文正文。 */
  readonly currentPages?: readonly TemplateStudioPage[] | undefined
}

/**
 * 用当前已精调的各页正文重建整套多页 HTML。
 *
 * 增删页后既要保留设备画框壳与切页脚本，也要把已精调正文折叠进新基线，
 * 因此逐页优先取 `currentPages` 里的正文；`currentPages` 缺页时退回上下文正文。
 * @param input - 上下文、设计系统、目标激活页与当前页正文。
 * @returns 可直接写回 Studio 画布与模板基线的多页单文件 HTML。
 */
export function rebuildTemplateStudioHtml(input: RebuildTemplateStudioHtmlInput): string {
  const currentById = new Map((input.currentPages ?? []).map(page => [page.pageId, page] as const))
  const pages = input.context.pages.map((page) => {
    const current = currentById.get(page.pageId)
    return current === undefined || current.html.trim() === ''
      ? page
      : { ...page, html: current.html }
  })
  const requested = input.activePageId ?? ''
  const activePageId = pages.some(page => page.pageId === requested)
    ? requested
    : pages[0]?.pageId ?? input.context.activePageId
  return renderTemplateStudioHtml({ ...input.context, pages, activePageId }, input.library, input.t)
}

/**
 * 写入或覆盖一套模板上下文；按作用域会话号隔离在同一份存储里。
 *
 * 与 {@link saveTemplateStudioContext} 同一实现，供 Studio 内增删页后立即同步存储。
 * @param context - 已归一化的多页上下文。
 */
export function writeTemplateStudioContext(context: TemplateStudioContext): void {
  saveTemplateStudioContext(context)
}

/**
 * 用当前页的母版预览打开 Prototype Studio 的模板精调模式。
 *
 * 单页模板也只有一页，但同样套上设备画框壳，画布口径与多页模板一致。
 * @param input - 作用域会话号、设计风格、当前页母版、亮暗与母版清单。
 * @returns 打开结果；失败时带可展示原因。
 */
export async function openPatternInStudio(input: OpenPatternStudioInput): Promise<OpenPatternStudioResult> {
  const sessionId = resolveTemplateScopeSessionId(input.scopeSessionId)
  if (sessionId === null) return { ok: false, reason: input.t('protoTpl.studioNeedsProject') }
  const host: StudioHostCapability | undefined = lcoderBridge()
  if (typeof host?.openPrototypeStudio !== 'function') {
    return { ok: false, reason: input.t('protoTpl.studioUnavailable') }
  }
  const html = renderTemplateStudioHtml(singlePageContext(input), input.library, input.t)
  try {
    await seedTemplateStage(sessionId, html)
    await openStudio({ requirementId: TEMPLATE_SCOPE_ID, sessionId, html, beforeHtml: html })
    return { ok: true }
  } catch (cause: unknown) {
    return { ok: false, reason: input.t('prototypePage.openFailed', { detail: causeText(cause) }) }
  }
}

/**
 * 用整套模板打开 Prototype Studio，首帧定位到激活页。
 *
 * 上下文先按作用域会话号写入本机存储，Studio 才能恢复页面清单、云端 id 与保存动作；
 * 随后复用 `seedTemplateStage` 写入 `__template__` 并打开 Studio。
 * @param input - 作用域会话号、整套模板、激活页、设计风格与主题。
 * @returns 打开结果；失败时带可展示原因。
 */
export async function openTemplateInStudio(input: OpenTemplateStudioInput): Promise<OpenPatternStudioResult> {
  const sessionId = resolveTemplateScopeSessionId(input.scopeSessionId)
  if (sessionId === null) return { ok: false, reason: input.t('protoTpl.studioNeedsProject') }
  if (input.template.pages.length === 0) return { ok: false, reason: input.t('protoTpl.studioNeedsPage') }
  const host: StudioHostCapability | undefined = lcoderBridge()
  if (typeof host?.openPrototypeStudio !== 'function') {
    return { ok: false, reason: input.t('protoTpl.studioUnavailable') }
  }
  const context = buildTemplateStudioContext({
    template: input.template,
    activePageIndex: input.activePageIndex ?? 0,
    library: input.library,
    theme: input.theme,
    t: input.t,
    patterns: input.patterns,
    scopeSessionId: sessionId,
  })
  saveTemplateStudioContext(context)
  const html = renderTemplateStudioHtml(context, input.library, input.t)
  try {
    await seedTemplateStage(sessionId, html)
    await openStudio({ requirementId: TEMPLATE_SCOPE_ID, sessionId, html, beforeHtml: html })
    return { ok: true }
  } catch (cause: unknown) {
    return { ok: false, reason: input.t('prototypePage.openFailed', { detail: causeText(cause) }) }
  }
}
