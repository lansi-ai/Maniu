// @vitest-environment jsdom
/**
 * 资源库嵌入画布：画框缩放比例、手机尺寸与 `framed: false` 的模板文档口径。
 */
import { afterEach, describe, expect, it } from 'vitest'

import { translate, type Translate } from '../src/locale.ts'
import { patternFrameScale } from '../src/pages/scaled-pattern-frame.tsx'
import { resolvePrototypeLibrary } from '../src/prototype/libraries.ts'
import {
  buildTemplateStudioContext,
  buildTemplateStudioDocument,
  buildTemplateStudioHtml,
  extractTemplateStudioPages,
  renderTemplateSourceHtml,
  setTemplateStudioLayout,
  setTemplateStudioPreviewState,
} from '../src/prototype/studio-entry.ts'
import type { TemplatePreviewState } from '../src/prototype/infinite-canvas.ts'
import { buildPatternOverlayScript, PATTERN_PREVIEW_CSS } from '../src/prototype/patterns.ts'
import { BUILTIN_PROTOTYPE_TEMPLATES } from '../src/prototype/templates.ts'

const t: Translate = (key, params) => translate('zh', key, params)

function retailInput(): Parameters<typeof buildTemplateStudioHtml>[0] {
  const template = BUILTIN_PROTOTYPE_TEMPLATES[0]
  if (template === undefined) throw new Error('缺少内置零售模板')
  return {
    template,
    activePageIndex: 0,
    library: resolvePrototypeLibrary(template.libraryId),
    theme: 'light',
    t,
  }
}

describe('等比画框缩放', () => {
  it('宽度或高度任一放不下时取更小的比例', () => {
    expect(patternFrameScale(1280, 635, 390, 844)).toBeCloseTo(635 / 844, 4)
    expect(patternFrameScale(766, 635, 390, 844)).toBeCloseTo(635 / 844, 4)
    expect(patternFrameScale(195, 0, 390, 844)).toBe(0.5)
    expect(patternFrameScale(780, 844, 390, 844)).toBe(1)
  })

  it('未布局或低于下限时按 1 / 0.5 收敛', () => {
    expect(patternFrameScale(0, 0, 390, 844)).toBe(1)
    expect(patternFrameScale(120, 200, 1280, 800)).toBe(0.5)
    expect(patternFrameScale(430, 466, 430, 932)).toBe(0.5)
  })
})

describe('模板画布文档', () => {
  it('framed: false 去掉灰底留白与手机外描边，并保留宿主切页协议', () => {
    const framed = buildTemplateStudioHtml({ ...retailInput(), framed: true })
    const embedded = buildTemplateStudioHtml({ ...retailInput(), framed: false })

    expect(framed).toContain('border: 8px solid #18181b')
    expect(framed).toContain('.lcoder-canvas-mobile {')
    expect(framed).not.toContain('.lcoder-canvas-mobile { min-height: 100vh; padding: 0;')

    // 嵌入模式在基础样式之后覆写：手机壳与桌面外框都交给宿主画框。
    expect(embedded).toContain('.lcoder-phone {')
    expect(embedded).toContain('border: 0; border-radius: 0; box-shadow: none;')
    expect(embedded.indexOf('.lcoder-canvas-mobile { min-height: 100vh; padding: 0;'))
      .toBeGreaterThan(embedded.indexOf('border: 8px solid #18181b'))
    expect(embedded).toContain('lcoder-template-page-changed')
    expect(embedded).toContain('window.parent === window')
    // 宿主已有的消息通道不被破坏：切页、主题与主色仍按原协议命中。
    expect(embedded).toContain("data.type === 'lcoder-switch-page'")
  })

  it('纯模板源码只含设计系统与平铺页面，绝不带设备框、画布或清单', () => {
    const input = retailInput()
    const context = buildTemplateStudioContext(input)
    const html = renderTemplateSourceHtml(context, input.library)
    const parsed = new DOMParser().parseFromString(html, 'text/html')

    expect(parsed.documentElement.getAttribute('lang')).toBe('zh-CN')
    expect(parsed.documentElement.getAttribute('data-theme')).toBe(context.theme)
    expect(parsed.body.getAttribute('data-active-page')).toBe(context.activePageId)
    expect(html).toContain(input.library.tokensCss)
    expect(html).toContain('ui-')

    const sections = [...parsed.querySelectorAll('section.lcoder-tpl-page')]
    expect(sections).toHaveLength(context.pages.length)
    for (const page of context.pages) {
      const section = sections.find(node => node.getAttribute('data-tpl-page-id') === page.pageId)
      expect(section?.getAttribute('data-tpl-page-name')).toBe(page.pageName)
      expect(section?.getAttribute('data-tpl-portal')).toBe(page.portal)
      // section 内只放页面正文，不再套手机/宽屏画框。
      expect(section?.querySelector('.lcoder-phone, .lcoder-desktop, .lcoder-canvas')).toBeNull()
      expect(section?.innerHTML.trim()).toBe(page.html)
    }

    for (const forbidden of ['lcoder-inf-stage', 'lcoder-inf-world', 'lcoder-inf-manifest', 'lcoder-phone-body']) {
      expect(html).not.toContain(forbidden)
    }
  })

  it('轻量构造器同时给出 HTML 与按文档顺序排列的 pageId', () => {
    const input = retailInput()
    const document = buildTemplateStudioDocument(input)
    const pageCount = input.template.pages.length

    expect(document.pages).toHaveLength(pageCount)
    expect(document.pages[0]).toMatchObject({ pageId: 'tpl-page-1', portal: 'mobile' })
    expect(document.pages.at(-1)?.pageId).toBe(`tpl-page-${String(pageCount)}`)
    expect(document.pages.at(-1)?.portal).toBe('desktop')
    for (const page of document.pages) {
      expect(document.html).toContain(`data-tpl-page-id="${page.pageId}"`)
    }
    expect(document.html).toBe(buildTemplateStudioHtml(input))
  })
})

describe('无限画布文档', () => {
  const canvasInput = (): Parameters<typeof buildTemplateStudioHtml>[0] => ({
    ...retailInput(),
    layout: 'canvas',
    framed: false,
  })

  it('画布布局一次渲染全部页面，并带状态泳道与底部工具条', () => {
    const input = canvasInput()
    const html = buildTemplateStudioHtml(input)
    const document = new DOMParser().parseFromString(html, 'text/html')
    const pageCount = input.template.pages.length

    expect(document.body.dataset['canvasLayout']).toBe('canvas')
    expect(document.body.dataset['mobileWidth']).toBe('390')
    expect(document.body.dataset['mobileHeight']).toBe('844')
    expect(document.querySelectorAll('section[data-tpl-page-id]')).toHaveLength(pageCount)
    expect(html).toContain('lcoder-inf-stage')
    expect(html).toContain('lcoder-inf-world')
    expect(html).not.toContain('lcoder-inf-edges')
    expect(html).not.toContain('lcoder-inf-edge')
    expect(html).toContain('lcoder-inf-lane')
    // 状态规范卡：Sheet / Modal / Loading / 四态提示各一张，且不在页面正文里。
    expect(document.querySelectorAll('[data-lcoder-overlay-node]')).toHaveLength(4)
    // 右上演练条与卡片内演练按钮已移除，只留纯视觉规范展板。
    expect(html).not.toContain('lcoder-inf-simbar')
    expect(html).not.toContain('data-inf-sim=')
    expect(html).not.toContain('data-inf-drill')
    expect(html).not.toContain('data-inf-restore')
    expect(html).toContain('data-inf-zoom-action="fit"')
    expect(html).not.toContain('data-inf-zoom-action="focus"')
    expect(html).toContain('data-inf-zoom-action="restore"')
    // 顶部文字胶囊全部收成图标键，每个都带 aria-label 与向上 Tooltip。
    expect(html).toContain('class="lcoder-inf-icon" data-inf-zoom-action="out"')
    expect(html).toContain('flex-wrap: nowrap;')
    // 画板标题带 6 点拖拽把手，且拖拽提示走词典。
    expect(document.querySelectorAll('.lcoder-inf-board-head .lcoder-inf-board-grip[aria-hidden="true"]')).toHaveLength(pageCount)
    expect(document.querySelector('.lcoder-inf-board-head')?.getAttribute('title')).not.toBe('')
  })

  it('零污染：工具条、状态卡与演练浮层都不进页面正文容器', () => {
    const html = buildTemplateStudioHtml(canvasInput())
    const document = new DOMParser().parseFromString(html, 'text/html')

    for (const body of document.querySelectorAll('.lcoder-phone-body, .lcoder-desktop-body')) {
      expect(body.querySelector('[data-lcoder-canvas-chrome]')).toBeNull()
      expect(body.querySelector('[data-lcoder-overlay-node]')).toBeNull()
      expect(body.querySelector('.lcoder-inf-board-head')).toBeNull()
    }
    // chrome 自身不带页面身份；页面身份只留给 section[data-tpl-page-id]。
    for (const chrome of document.querySelectorAll('[data-lcoder-canvas-chrome], [data-lcoder-overlay-node]')) {
      expect(chrome.hasAttribute('data-tpl-page-id')).toBe(false)
    }
  })

  it('画布不再输出 SVG 连线层与正交路由脚本', () => {
    const html = buildTemplateStudioHtml(canvasInput())
    expect(html).not.toContain('lcoder-inf-edges')
    expect(html).not.toContain('lcoder-inf-edge')
    expect(html).not.toContain('data-target-glow')
  })

  it('single 布局保持单页激活与自然滚动，画布 chrome 由样式隐藏', () => {
    const html = buildTemplateStudioHtml({ ...retailInput(), layout: 'single' })
    const document = new DOMParser().parseFromString(html, 'text/html')

    expect(document.body.dataset['canvasLayout']).toBe('single')
    expect(html).toContain('body[data-canvas-layout="single"] [data-lcoder-canvas-chrome]')
    // 单页画板不再被内联宽度锁死，撑满容器后由画布容器居中。
    expect(html).toContain('width: 100% !important; height: auto !important;')
    // 暗夜单页：点阵底与深色设备壳都有专门补丁。
    expect(html).toContain('html[data-theme="dark"] body[data-canvas-layout="single"] .lcoder-phone')
    expect(html).toContain('html[data-theme="dark"] body[data-canvas-layout="single"] .lcoder-desktop')
    expect(html).toContain('data-active-page="tpl-page-1"] .lcoder-tpl-page[data-tpl-page-id="tpl-page-1"]')
    expect(document.querySelectorAll('section[data-tpl-page-id]').length).toBeGreaterThan(1)
  })

  it('两种布局都只抽取真实页正文，不夹带画布 chrome', () => {
    const template = retailInput().template
    for (const layout of ['single', 'canvas'] as const) {
      const html = buildTemplateStudioHtml({ ...retailInput(), layout })
      const pages = extractTemplateStudioPages(html)
      expect(pages).toHaveLength(template.pages.length)
      expect(pages.every(page => page.html.includes('preview-'))).toBe(true)
      for (const page of pages) {
        expect(page.html).not.toContain('lcoder-inf-board-head')
        expect(page.html).not.toContain('data-lcoder-canvas-chrome')
        expect(page.html).not.toContain('lcoder-inf-state')
      }
    }
  })

  it('程序主题与页面主题解耦：html 跟随页面，body 外壳跟随程序', () => {
    const document = buildTemplateStudioDocument({
      ...retailInput(),
      theme: 'light',
      stageTheme: 'dark',
      layout: 'canvas',
      framed: false,
    })
    const parsed = new DOMParser().parseFromString(document.html, 'text/html')
    expect(parsed.documentElement.getAttribute('data-theme')).toBe('light')
    expect(parsed.body.getAttribute('data-stage-theme')).toBe('dark')
    // 外壳暗夜样式挂在 body[data-stage-theme="dark"]，不再跟随 html 页面主题。
    for (const selector of [
      'body[data-stage-theme="dark"] .lcoder-inf-stage',
      'body[data-stage-theme="dark"] .lcoder-inf-grid',
      'body[data-stage-theme="dark"] .lcoder-inf-lane',
      'body[data-stage-theme="dark"] .lcoder-inf-board-head',
      'body[data-stage-theme="dark"] .lcoder-inf-state-body',
      'body[data-stage-theme="dark"] .lcoder-inf-float',
      'body[data-stage-theme="dark"] .lcoder-inf-zoom',
      'body[data-stage-theme="dark"][data-canvas-layout="single"] .lcoder-canvas-mobile',
    ]) {
      expect(document.html).toContain(selector)
    }
    // 画板内部的设备壳仍由 html 页面主题控制。
    expect(document.html).toContain('html[data-theme="dark"] body[data-canvas-layout="single"] .lcoder-phone')
    // 未传 stageTheme 时回退页面主题。
    for (const theme of ['light', 'dark'] as const) {
      const fallback = buildTemplateStudioDocument({ ...retailInput(), theme })
      const fallbackDoc = new DOMParser().parseFromString(fallback.html, 'text/html')
      expect(fallbackDoc.body.getAttribute('data-stage-theme')).toBe(theme)
      expect(fallbackDoc.documentElement.getAttribute('data-theme')).toBe(theme)
    }
  })

  it('预览态与布局改写覆盖全部状态，并可一键还原', () => {
    const base = buildTemplateStudioHtml(retailInput())
    const states: readonly TemplatePreviewState[] = [
      'loading', 'modal', 'sheet', 'success', 'error', 'warning', 'info',
    ]
    for (const state of states) {
      const next = setTemplateStudioPreviewState(base, state)
      expect(next).toMatch(new RegExp(`<body[^>]*data-preview-state="${state}"`, 'u'))
      expect(setTemplateStudioPreviewState(next, 'normal')).not.toMatch(/<body[^>]*data-preview-state/u)
    }

    const canvas = setTemplateStudioLayout(base, 'canvas')
    expect(canvas).toContain('data-canvas-layout="canvas"')
    expect(setTemplateStudioLayout(canvas, 'single')).toContain('data-canvas-layout="single"')
    // 反复改写不叠加属性：body 上只有一处布局标记。
    expect((canvas.match(/<body[^>]*data-canvas-layout=/gu) ?? [])).toHaveLength(1)
  })

  it('提示运行时覆盖四态语义色，缺省回落到普通提示', () => {
    for (const variant of ['success', 'error', 'warning', 'info']) {
      expect(PATTERN_PREVIEW_CSS).toContain(`[data-variant="${variant}"]`)
    }
    const script = buildPatternOverlayScript()
    expect(script).toContain("variant === 'success'")
    expect(script).toContain("'info'")
    // 旧签名保持兼容：打开抽屉/弹窗与关闭浮层仍按原名称注册。
    expect(script).toContain('window.__lcoderOpenSheet')
    expect(script).toContain('window.__lcoderOpenModal')
    expect(script).toContain('window.__lcoderCloseOverlay')
  })
})

describe('画布零污染', () => {
  it('抽取页面正文时不夹带锚点或画布节点', () => {
    const html = buildTemplateStudioHtml({ ...retailInput(), layout: 'canvas', framed: false })
    for (const page of extractTemplateStudioPages(html)) {
      expect(page.html).not.toContain('triggerSelector')
      expect(page.html).not.toContain('lcoder-inf')
      expect(page.html).not.toContain('data-target-glow')
    }
  })
})

describe('画布运行时', () => {
  /** 把画布 HTML 挂进当前文档并执行同一份内联脚本；单页模式复用同一套脚本。 */
  function mountCanvas(layout: 'canvas' | 'single' = 'canvas'): HTMLElement {
    const input = retailInput()
    const html = buildTemplateStudioHtml({ ...input, layout, framed: false })
    const parsed = new DOMParser().parseFromString(html, 'text/html')
    for (const attribute of [...parsed.body.attributes]) {
      document.body.setAttribute(attribute.name, attribute.value)
    }
    document.body.innerHTML = parsed.body.innerHTML
    for (const script of document.querySelectorAll<HTMLScriptElement>('script:not([type])')) {
      const runner = document.createElement('script')
      runner.textContent = script.textContent
      document.body.appendChild(runner)
    }
    return document.body
  }

  afterEach(() => {
    document.body.innerHTML = ''
    for (const name of ['data-canvas-layout', 'data-mobile-width', 'data-mobile-height', 'data-active-page', 'data-framed']) {
      document.body.removeAttribute(name)
    }
  })

  it('泳道排布、缩放、选中与一键还原都能实际执行', () => {
    const body = mountCanvas()
    const stage = body.querySelector<HTMLElement>('.lcoder-inf-stage')
    expect(stage).not.toBeNull()
    if (stage === null) throw new Error('缺少画布舞台')
    const boards = body.querySelectorAll<HTMLElement>('.lcoder-tpl-page[data-lcoder-board]')
    expect(boards).toHaveLength(14)
    expect(boards[0]?.style.left).not.toBe('')
    expect(body.querySelector('[data-inf-current]')?.textContent).not.toBe('')
    expect(body.querySelector('.lcoder-inf-simbar')).toBeNull()
    expect(body.querySelector('[data-inf-drill]')).toBeNull()
    // 连线层已整体移除：画布只留泳道画板。
    expect(body.querySelector('.lcoder-inf-edges, .lcoder-inf-edge')).toBeNull()

    // 顶部画板标题不会被 chrome 拦截：按住把手拖动会实时改画板坐标。
    const head = body.querySelector<HTMLElement>('.lcoder-tpl-page[data-lcoder-board] .lcoder-inf-board-head')
    expect(head?.querySelector('.lcoder-inf-board-grip')?.getAttribute('aria-hidden')).toBe('true')
    const dragged = head?.closest<HTMLElement>('.lcoder-tpl-page[data-lcoder-board]')
    if (head === null || head === undefined || dragged === null || dragged === undefined) throw new Error('缺少画板标题')
    const beforeLeft = dragged.style.left
    head.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 100, clientY: 100 }))
    stage.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 160, clientY: 140 }))
    stage.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }))
    expect(dragged.style.left).not.toBe(beforeLeft)

    const zoom = body.querySelector<HTMLElement>('[data-inf-zoom]')
    const beforeZoom = zoom?.textContent
    body.querySelector<HTMLElement>('[data-inf-zoom-action="in"]')?.click()
    expect(zoom?.textContent).not.toBe(beforeZoom)

    const target = boards[3]
    if (target === undefined) throw new Error('缺少目标画板')
    target.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(body.getAttribute('data-active-page')).toBe(target.getAttribute('data-tpl-page-id'))

    // 尺寸热更新只改画板，不重建文档。
    window.dispatchEvent(new MessageEvent('message', {
      data: { type: 'lcoder-set-mobile-size', width: 430, height: 932 },
    }))
    const mobileFrame = body.querySelector<HTMLElement>('.lcoder-tpl-page[data-portal="mobile"] .lcoder-inf-frame')
    expect(mobileFrame?.style.width).toBe('430px')
    expect(mobileFrame?.style.height).toBe('932px')

    const docBefore = body.innerHTML
    window.dispatchEvent(new MessageEvent('message', {
      data: { type: 'lcoder-preview-state', state: 'success' },
    }))
    expect(body.querySelectorAll('.lcoder-overlay-toast')).toHaveLength(1)
    window.dispatchEvent(new MessageEvent('message', {
      data: { type: 'lcoder-preview-state', state: 'normal' },
    }))
    expect(body.querySelectorAll('.lcoder-overlay-toast')).toHaveLength(0)
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'lcoder-canvas-restore' } }))
    // 还原回到自动排布；演练浮层全部清空。
    expect(body.getAttribute('data-canvas-layout')).toBe('canvas')
    expect(body.querySelectorAll('.lcoder-inf-loading, .lcoder-overlay-backdrop, .lcoder-overlay-toast')).toHaveLength(0)
    expect(body.innerHTML).not.toBe('')
    // 探针跑完清掉宿主，避免影响同文件其它用例。
    body.innerHTML = ''
    for (const name of ['data-canvas-layout', 'data-mobile-width', 'data-mobile-height', 'data-active-page', 'data-framed']) {
      body.removeAttribute(name)
    }
    expect(docBefore).not.toBe('')
  })

  it('底部工具条图标化：缩放、全览与恢复都带实时 Tooltip，连线开关已移除', () => {
    const body = mountCanvas()
    const bar = body.querySelector<HTMLElement>('.lcoder-inf-bar')
    expect(bar).not.toBeNull()

    const out = bar?.querySelector<HTMLElement>('[data-inf-zoom-action="out"]')
    const zoom = bar?.querySelector<HTMLElement>('[data-inf-zoom]')
    expect(out?.getAttribute('aria-label')).toBe('缩小')
    expect(out?.getAttribute('data-tip')).toBe('缩小')
    expect(out?.className).toContain('lcoder-inf-icon')
    const beforeZoom = zoom?.textContent
    out?.click()
    expect(zoom?.textContent).not.toBe(beforeZoom)

    const fit = bar?.querySelector<HTMLElement>('[data-inf-zoom-action="fit"]')
    expect(fit?.getAttribute('aria-label')).toBe('适应全览')
    expect(fit?.getAttribute('data-tip')).toBe('适应全览')
    const restore = bar?.querySelector<HTMLElement>('[data-inf-zoom-action="restore"]')
    expect(restore?.getAttribute('aria-label')).toBe('恢复自动排布')

    expect(bar?.querySelector('[data-inf-edge-cycle]')).toBeNull()
    expect(bar?.querySelector('[data-inf-toggle]')).toBeNull()
    // 首枚 Tooltip 贴边对齐，窄窗口向上弹出也不越界。
    expect(out?.getAttribute('data-tip-align')).toBe('start')

    body.innerHTML = ''
    for (const name of ['data-canvas-layout', 'data-mobile-width', 'data-mobile-height', 'data-active-page', 'data-framed']) {
      body.removeAttribute(name)
    }
  })

  it('画布总览里点 data-go-page 与底部导航只选中画板，不跳页', () => {
    const body = mountCanvas('canvas')
    const boards = body.querySelectorAll<HTMLElement>('.lcoder-tpl-page[data-lcoder-board]')
    const first = boards[0]
    const other = boards[3]
    if (first === undefined || other === undefined) throw new Error('缺少画板')
    const firstId = first.getAttribute('data-tpl-page-id') ?? ''
    const otherId = other.getAttribute('data-tpl-page-id') ?? ''
    const otherName = other.getAttribute('data-tpl-page-name') ?? ''
    // 初始激活页就是首块画板：跳页若生效，激活页会变成目标页。
    expect(body.getAttribute('data-active-page')).toBe(firstId)
    expect(otherId).not.toBe(firstId)
    expect(otherName).not.toBe('')

    const button = document.createElement('button')
    button.setAttribute('data-go-page', otherName)
    first.querySelector('.lcoder-phone-body')?.append(button)
    button.click()
    expect(body.getAttribute('data-active-page')).toBe(firstId)

    const tab = first.querySelectorAll<HTMLElement>('.preview-tabbar button')[2]
    tab?.click()
    expect(body.getAttribute('data-active-page')).toBe(firstId)
  })

  it('单页模式点 data-go-page 仍按页面名跳到目标页', () => {
    const body = mountCanvas('single')
    const boards = body.querySelectorAll<HTMLElement>('.lcoder-tpl-page[data-lcoder-board]')
    const first = boards[0]
    const target = boards[2]
    if (first === undefined || target === undefined) throw new Error('缺少画板')
    const firstId = first.getAttribute('data-tpl-page-id') ?? ''
    const targetId = target.getAttribute('data-tpl-page-id') ?? ''
    const targetName = target.getAttribute('data-tpl-page-name') ?? ''
    expect(body.getAttribute('data-active-page')).toBe(firstId)
    expect(targetId).not.toBe(firstId)
    expect(targetName).not.toBe('')

    const button = document.createElement('button')
    button.setAttribute('data-go-page', targetName)
    first.querySelector('.lcoder-phone-body')?.append(button)
    button.click()
    expect(body.getAttribute('data-active-page')).toBe(targetId)
  })
})

describe('工作室单页手机预览等比缩放', () => {
  /** 既定契约：四周各 24px 留白、逻辑画板恒为 390×844、上限 1.5 倍。 */
  const GUTTER = 48
  const ARTBOARD_WIDTH = 390
  const ARTBOARD_HEIGHT = 844
  const MAX_FIT = 1.5
  /** 手机画框的 8px 描边随画板一起缩放。 */
  const FRAME_BORDER = 8
  /** 缩放比按 4 位小数落进 CSS，留白断言留 0.05px 的取整余量。 */
  const ROUNDING = 0.05

  /** 按画布口径挂载工作室有框单页文档，并执行同一份内联脚本。 */
  function mountStudio(): string {
    const html = buildTemplateStudioHtml({ ...retailInput(), framed: true, layout: 'single' })
    const parsed = new DOMParser().parseFromString(html, 'text/html')
    for (const attribute of [...parsed.body.attributes]) {
      document.body.setAttribute(attribute.name, attribute.value)
    }
    document.body.innerHTML = parsed.body.innerHTML
    for (const script of document.querySelectorAll<HTMLScriptElement>('script:not([type])')) {
      const runner = document.createElement('script')
      runner.textContent = script.textContent
      document.body.appendChild(runner)
    }
    return html
  }

  /** 当前激活页的真实画布容器。 */
  function activeContainer(): HTMLElement {
    const found = document.querySelector<HTMLElement>(
      `.lcoder-tpl-page[data-tpl-page-id="${document.body.getAttribute('data-active-page') ?? ''}"] .lcoder-canvas-mobile`,
    )
    if (found === null) throw new Error('缺少当前页画布容器')
    return found
  }

  /** jsdom 不排版：给容器一份真实客户区尺寸，再触发一次测量。 */
  function resizeCanvasTo(width: number, height: number): void {
    const container = activeContainer()
    Object.defineProperty(container, 'clientWidth', { configurable: true, get: () => width })
    Object.defineProperty(container, 'clientHeight', { configurable: true, get: () => height })
    window.dispatchEvent(new Event('resize'))
  }

  function fitOf(): number {
    return Number.parseFloat(document.documentElement.style.getPropertyValue('--lcoder-mobile-fit'))
  }

  /** 屏幕上的呈现尺寸：画板与带描边的画框按同一个 fit 等比缩放，画板顶边落在 24px 留白。 */
  function presented(fit: number): {
    readonly artboardWidth: number
    readonly artboardHeight: number
    readonly frameWidth: number
    readonly frameHeight: number
    readonly frameTop: number
    readonly artboardTop: number
  } {
    return {
      artboardWidth: ARTBOARD_WIDTH * fit,
      artboardHeight: ARTBOARD_HEIGHT * fit,
      frameWidth: (ARTBOARD_WIDTH + 2 * FRAME_BORDER) * fit,
      frameHeight: (ARTBOARD_HEIGHT + 2 * FRAME_BORDER) * fit,
      frameTop: GUTTER / 2 - FRAME_BORDER * fit,
      artboardTop: GUTTER / 2,
    }
  }

  /** 等 MutationObserver 的微任务落地。 */
  async function flush(): Promise<void> {
    await new Promise<void>((resolve) => { setTimeout(resolve, 0) })
  }

  afterEach(() => {
    document.body.innerHTML = ''
    for (const attribute of [...document.body.attributes]) document.body.removeAttribute(attribute.name)
    document.documentElement.style.removeProperty('--lcoder-mobile-fit')
    document.querySelector('[data-testid="prototype-compare-badge"]')?.remove()
  })

  it('按真实画布容器等比缩放：1450×932 与 2560×1392 同右栏宽度', () => {
    mountStudio()
    // 右栏都取 640px：1450×932 → 画布 810×932；2560×1392 → 画布 1920×1392。
    resizeCanvasTo(810, 932)
    const small = fitOf()
    expect(small).toBeCloseTo(Math.min(MAX_FIT, (810 - GUTTER) / ARTBOARD_WIDTH, (932 - GUTTER) / ARTBOARD_HEIGHT), 4)

    resizeCanvasTo(1920, 1392)
    const maximized = fitOf()
    expect(maximized).toBeCloseTo(MAX_FIT, 4)
    // 最大化后手机明显变大，纵横比不变。
    const smallBox = presented(small)
    const maximizedBox = presented(maximized)
    expect(maximized).toBeGreaterThan(small)
    expect(maximizedBox.artboardHeight).toBeGreaterThan(smallBox.artboardHeight + 200)
    for (const box of [smallBox, maximizedBox]) {
      expect(box.artboardWidth / box.artboardHeight).toBeCloseTo(ARTBOARD_WIDTH / ARTBOARD_HEIGHT, 6)
    }

    // 画框（含 8px 描边）与底栏完整可见：画板四周留白不小于 24px，画框底边不出容器。
    expect(maximizedBox.artboardTop).toBe(GUTTER / 2)
    expect(maximizedBox.frameTop + maximizedBox.frameHeight).toBeLessThanOrEqual(1392)
    expect(1392 - (maximizedBox.artboardTop + maximizedBox.artboardHeight)).toBeGreaterThanOrEqual(GUTTER / 2 - ROUNDING)
    expect(maximizedBox.frameWidth).toBeLessThanOrEqual(1920 - GUTTER)
    expect(smallBox.frameTop + smallBox.frameHeight).toBeLessThanOrEqual(932)
    expect(932 - (smallBox.artboardTop + smallBox.artboardHeight)).toBeGreaterThanOrEqual(GUTTER / 2 - ROUNDING)
    expect(smallBox.frameWidth).toBeLessThanOrEqual(810 - GUTTER)

    // 缩回紧凑视口 1100×660（右栏保底 340px → 画布 760×660）仍完整可见。
    resizeCanvasTo(760, 660)
    const compact = fitOf()
    expect(compact).toBeCloseTo(Math.min(MAX_FIT, (760 - GUTTER) / ARTBOARD_WIDTH, (660 - GUTTER) / ARTBOARD_HEIGHT), 4)
    const compactBox = presented(compact)
    expect(compactBox.frameTop + compactBox.frameHeight).toBeLessThanOrEqual(660)
    expect(660 - (compactBox.artboardTop + compactBox.artboardHeight)).toBeGreaterThanOrEqual(GUTTER / 2 - ROUNDING)
    expect(compactBox.frameWidth).toBeLessThanOrEqual(760 - GUTTER)
  })

  it('只作用于工作室有框单页：嵌入预览、无限画布与 PC 页都不缩放', () => {
    for (const input of [
      { ...retailInput(), framed: false, layout: 'single' as const },
      { ...retailInput(), framed: false, layout: 'canvas' as const },
      { ...retailInput(), framed: true, layout: 'canvas' as const },
    ]) {
      const html = buildTemplateStudioHtml(input)
      expect(html).not.toContain('data-mobile-fit')
      expect(html).not.toContain('--lcoder-mobile-fit')
    }
    const studio = buildTemplateStudioHtml({ ...retailInput(), framed: true, layout: 'single' })
    expect(studio).toContain('data-mobile-fit="true"')
    // 缩放交给 transform：屏幕矩形含缩放、offsetWidth 仍是布局宽度，标尺换算才拿得到缩放比。
    expect(studio).toContain('transform: scale(var(--lcoder-mobile-fit, 1))')
    // 画框按同一比例上移，390×844 画板顶边正好落在 24px 留白上。
    expect(studio).toContain('margin-top: calc(-8px * var(--lcoder-mobile-fit, 1))')
    // 零污染：画板结构不变，正文容器里仍然只有页面正文。
    const parsed = new DOMParser().parseFromString(studio, 'text/html')
    const section = parsed.querySelector('section[data-tpl-page-id]')
    expect(section?.querySelector('.lcoder-canvas-mobile > .lcoder-phone > .lcoder-phone-body')).not.toBeNull()
    const pageBody = section?.querySelector('.lcoder-phone-body')
    expect(pageBody?.querySelector('[data-lcoder-canvas-chrome], [data-lcoder-overlay-node]')).toBeNull()
    expect(pageBody?.querySelector('.lcoder-inf-board-head, .lcoder-inf-frame, .lcoder-inf-scaler')).toBeNull()
  })

  it('切到画布布局或宿主进入并排对比时回到 1 倍', async () => {
    mountStudio()
    resizeCanvasTo(1920, 1392)
    expect(fitOf()).toBeCloseTo(MAX_FIT, 4)

    document.body.setAttribute('data-canvas-layout', 'canvas')
    await flush()
    expect(fitOf()).toBe(1)

    document.body.setAttribute('data-canvas-layout', 'single')
    await flush()
    expect(fitOf()).toBeCloseTo(MAX_FIT, 4)

    // 并排对比由宿主按视口整体缩放，画布展示层不再叠加等比缩放。
    const badge = document.createElement('div')
    badge.setAttribute('data-testid', 'prototype-compare-badge')
    document.documentElement.append(badge)
    await flush()
    expect(fitOf()).toBe(1)

    badge.remove()
    await flush()
    expect(fitOf()).toBeCloseTo(MAX_FIT, 4)
  })

  it('切页、整页重载与 HTML 热更新后缩放仍然生效', async () => {
    mountStudio()
    resizeCanvasTo(810, 932)
    const fit = fitOf()
    expect(fit).toBeCloseTo(Math.min(MAX_FIT, (810 - GUTTER) / ARTBOARD_WIDTH, (932 - GUTTER) / ARTBOARD_HEIGHT), 4)

    // 切页：激活另一张手机页后按新容器重新测量，缩放比不变。
    const mobileIds = [...document.querySelectorAll<HTMLElement>('.lcoder-tpl-page[data-tpl-portal="mobile"]')]
      .map(section => section.getAttribute('data-tpl-page-id') ?? '')
    const nextId = mobileIds[1] ?? ''
    expect(nextId).not.toBe('')
    document.body.setAttribute('data-active-page', nextId)
    await flush()
    resizeCanvasTo(810, 932)
    expect(fitOf()).toBeCloseTo(fit, 4)

    // 热更新：宿主整块换掉画板缩放层，缩放变量挂在根节点上不会丢。
    const scaler = document.querySelector<HTMLElement>(
      `.lcoder-tpl-page[data-tpl-page-id="${nextId}"] > .lcoder-inf-frame > .lcoder-inf-scaler`,
    )
    const next = new DOMParser().parseFromString(
      buildTemplateStudioHtml({ ...retailInput(), framed: true, layout: 'single' }),
      'text/html',
    )
    const nextScaler = next.querySelector<HTMLElement>(
      `.lcoder-tpl-page[data-tpl-page-id="${nextId}"] > .lcoder-inf-frame > .lcoder-inf-scaler`,
    )
    if (scaler === null || nextScaler === null) throw new Error('缺少画板缩放层')
    scaler.innerHTML = nextScaler.innerHTML
    expect(fitOf()).toBeCloseTo(fit, 4)
    resizeCanvasTo(810, 932)
    expect(fitOf()).toBeCloseTo(fit, 4)

    // 整页重载：新文档自己的运行时重新测量，不沿用上一份文档留下的缩放。
    document.documentElement.style.removeProperty('--lcoder-mobile-fit')
    mountStudio()
    expect(document.documentElement.style.getPropertyValue('--lcoder-mobile-fit')).toBe('')
    resizeCanvasTo(1920, 1392)
    expect(fitOf()).toBeCloseTo(MAX_FIT, 4)
  })
})
