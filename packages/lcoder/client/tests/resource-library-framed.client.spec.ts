// @vitest-environment jsdom
/**
 * 资源库嵌入画布：画框缩放比例、手机尺寸与 `framed: false` 的模板文档口径。
 */
import { describe, expect, it } from 'vitest'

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
import { collectTemplateCanvasEdges } from '../src/prototype/infinite-canvas.ts'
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
    expect(document.links.length).toBeGreaterThan(0)
  })
})

describe('无限画布文档', () => {
  const canvasInput = (): Parameters<typeof buildTemplateStudioHtml>[0] => ({
    ...retailInput(),
    layout: 'canvas',
    framed: false,
  })

  it('画布布局一次渲染全部页面，并带连线层、状态泳道与底部工具条', () => {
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
    expect(html).toContain('lcoder-inf-edges')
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
    expect(html).toContain('data-inf-edge-cycle')
    expect(html).toContain('data-inf-toggle="states"')
    expect(html).toContain('data-inf-toggle="nav"')
    // 顶部文字胶囊全部收成图标键，每个都带 aria-label 与向上 Tooltip。
    expect(html).toContain('class="lcoder-inf-icon" data-inf-zoom-action="out"')
    expect(html).toContain('flex-wrap: nowrap;')
    // 画板标题带 6 点拖拽把手，且拖拽提示走词典。
    expect(document.querySelectorAll('.lcoder-inf-board-head .lcoder-inf-board-grip[aria-hidden="true"]')).toHaveLength(pageCount)
    expect(document.querySelector('.lcoder-inf-board-head')?.getAttribute('title')).not.toBe('')
  })

  it('零污染：工具条、连线、状态卡与演练浮层都不进页面正文容器', () => {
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

  it('连线渲染走走廊正交路由，标签与图元同组，overlay/nav 只跟随选中页', () => {
    const html = buildTemplateStudioHtml(canvasInput())
    expect(html).toContain('function routeCorridorEdge(')
    expect(html).toContain('function anchorPointOf(')
    expect(html).toContain("edgeGroup.setAttribute('class', 'lcoder-inf-edge kind-'")
    // 标签底衬与文字都挂在同一条 <g class="lcoder-inf-edge"> 上，再整体入层。
    const labelBg = html.indexOf('edgeGroup.appendChild(labelBg)')
    const label = html.indexOf('edgeGroup.appendChild(label)')
    const push = html.indexOf('group.appendChild(edgeGroup)')
    expect(labelBg).toBeGreaterThan(-1)
    expect(label).toBeGreaterThan(labelBg)
    expect(push).toBeGreaterThan(label)
    // 状态线/导航线只有选中页（或悬停）才出现，全览不再拉蜘蛛网。
    expect(html).toContain("if (edge.kind === 'nav') return state.showNav && edge.from === state.selected;")
    expect(html).toContain('return edge.from === state.selected || edge.id === state.hoveredEdge;')
    expect(html).toContain('data-target-glow')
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
      'body[data-stage-theme="dark"] .lcoder-inf-edge-label-bg',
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

  it('连线按语义分色，并给出面板可用的当前页跳转速览', () => {
    const document = buildTemplateStudioDocument(canvasInput())

    expect(document.html).toContain('lcoder-inf-edge kind-')
    expect(document.links.some(link => link.kind === 'overlay')).toBe(true)
    expect(document.links.some(link => link.kind === 'success')).toBe(true)
    expect(document.links.some(link => link.kind === 'error')).toBe(true)
    expect(document.links.some(link => link.kind === 'nav')).toBe(true)
    expect(document.links.filter(link => link.from === 'tpl-page-1').length).toBeGreaterThan(0)
    expect(document.links.some(link => link.targetState === 'sheet')).toBe(true)
    expect(document.links.some(link => link.targetPageId === 'tpl-page-2')).toBe(true)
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

describe('连线锚点与状态网收敛', () => {
  /** 一页最小输入：只关心触发结构与连线，不依赖内置模板文案。 */
  function pageOf(
    pageId: string,
    pageName: string,
    html: string,
    portal: 'mobile' | 'desktop' = 'mobile',
  ): Parameters<typeof collectTemplateCanvasEdges>[0][number] {
    return { pageId, pageName, portal, html }
  }

  it('单个主按钮不再生成状态卡连线，只有表单提交才演练 Loading 与提示四态', () => {
    const plain = collectTemplateCanvasEdges([
      pageOf('p1', '首页', '<section><button class="ui-btn ui-btn-primary" type="button">保存</button></section>'),
    ], t)
    expect(plain.some(edge => edge.to === 'state:loading')).toBe(false)
    expect(plain.filter(edge => edge.from === 'p1' && edge.to === 'state:toasts')).toHaveLength(0)

    const submit = collectTemplateCanvasEdges([
      pageOf('p2', '结算', '<form class="ui-card"><button class="ui-btn ui-btn-primary" type="submit">提交订单</button></form>'),
    ], t)
    const loading = submit.find(edge => edge.from === 'p2' && edge.to === 'state:loading')
    expect(loading?.triggerSelector).toBe('button.ui-btn.ui-btn-primary')
    expect(loading?.triggerIndex).toBe(0)
    expect(submit.filter(edge => edge.from === 'p2' && edge.to === 'state:toasts')).toHaveLength(2)
  })

  it('业务跳转边记录触发元素的选择器与序号，兜底连线绑定首个业务按钮', () => {
    const edges = collectTemplateCanvasEdges([
      pageOf('p1', '首页', '<section><button class="ui-btn ui-btn-secondary" type="button" data-go-page="详情">查看</button></section>'),
      pageOf('p2', '详情', '<section><div class="ui-media-card"><button class="ui-btn ui-btn-primary" type="button">加入购物车</button></div></section>'),
    ], t)

    const jump = edges.find(edge => edge.from === 'p1' && edge.to === 'p2')
    expect(jump).toMatchObject({ kind: 'flow', triggerSelector: '[data-go-page]', triggerIndex: 0 })
    // p2 没有显式跳转：按页序兜底到 p1，并钉在页内第一个业务按钮上。
    const fallback = edges.find(edge => edge.from === 'p2' && edge.to === 'p1')
    expect(fallback?.triggerSelector).toBe('button.ui-btn.ui-btn-primary')
    expect(fallback?.triggerIndex).toBe(0)
  })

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
  /** 把画布 HTML 挂进当前文档并执行同一份内联脚本。 */
  function mountCanvas(): HTMLElement {
    const input = retailInput()
    const html = buildTemplateStudioHtml({ ...input, layout: 'canvas', framed: false })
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

  it('泳道排布、SVG 连线、缩放、选中与一键还原都能实际执行', () => {
    const body = mountCanvas()
    const stage = body.querySelector<HTMLElement>('.lcoder-inf-stage')
    expect(stage).not.toBeNull()
    if (stage === null) throw new Error('缺少画布舞台')
    const boards = body.querySelectorAll<HTMLElement>('.lcoder-tpl-page[data-lcoder-board]')
    expect(boards).toHaveLength(14)
    expect(boards[0]?.style.left).not.toBe('')
    expect(body.querySelectorAll('.lcoder-inf-edge').length).toBeGreaterThan(0)
    expect(body.querySelectorAll('.lcoder-inf-edge-label').length).toBeGreaterThan(0)
    expect(body.querySelector('[data-inf-current]')?.textContent).not.toBe('')
    expect(body.querySelector('.lcoder-inf-simbar')).toBeNull()
    expect(body.querySelector('[data-inf-drill]')).toBeNull()

    // 顶部画板标题不会被 chrome 拦截：按住把手拖动会实时改画板坐标并重绘连线。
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

    const edges = body.querySelector<HTMLElement>('.lcoder-inf-edges')
    const cycle = body.querySelector<HTMLElement>('[data-inf-edge-cycle]')
    cycle?.click()
    expect(cycle?.getAttribute('data-inf-edge-mode')).toBe('all')
    expect(edges?.style.display).toBe('')
    cycle?.click()
    expect(cycle?.getAttribute('data-inf-edge-mode')).toBe('off')
    expect(edges?.style.display).toBe('none')
    cycle?.click()
    expect(cycle?.getAttribute('data-inf-edge-mode')).toBe('selected')
    expect(edges?.style.display).toBe('')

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
    // 还原回到选中页连线模式；演练浮层全部清空。
    expect(body.getAttribute('data-canvas-layout')).toBe('canvas')
    expect(body.querySelectorAll('.lcoder-inf-loading, .lcoder-overlay-backdrop, .lcoder-overlay-toast')).toHaveLength(0)
    expect(body.querySelectorAll('.lcoder-inf-edge.is-dimmed').length).toBeGreaterThan(0)
    expect(body.innerHTML).not.toBe('')
    // 探针跑完清掉宿主，避免影响同文件其它用例。
    body.innerHTML = ''
    for (const name of ['data-canvas-layout', 'data-mobile-width', 'data-mobile-height', 'data-active-page', 'data-framed']) {
      body.removeAttribute(name)
    }
    expect(docBefore).not.toBe('')
  })

  it('底部工具条图标化：缩放、全览、恢复、连线循环与两个开关都带实时 Tooltip', () => {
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

    const edges = body.querySelector<HTMLElement>('.lcoder-inf-edges')
    const cycle = bar?.querySelector<HTMLElement>('[data-inf-edge-cycle]')
    expect(cycle?.getAttribute('data-inf-edge-mode')).toBe('selected')
    expect(cycle?.className).toContain('is-on')
    expect(cycle?.getAttribute('data-tip')).toContain('仅选中页')
    cycle?.click()
    expect(cycle?.getAttribute('data-inf-edge-mode')).toBe('all')
    expect(cycle?.getAttribute('data-tip')).toContain('全部')
    cycle?.click()
    expect(cycle?.getAttribute('data-inf-edge-mode')).toBe('off')
    expect(cycle?.className).not.toContain('is-on')
    expect(cycle?.getAttribute('data-tip')).toContain('隐藏')
    expect(edges?.style.display).toBe('none')
    cycle?.click()
    expect(cycle?.getAttribute('data-inf-edge-mode')).toBe('selected')
    expect(cycle?.className).toContain('is-on')

    const states = bar?.querySelector<HTMLElement>('[data-inf-toggle="states"]')
    expect(states?.getAttribute('aria-pressed')).toBe('true')
    expect(states?.getAttribute('data-tip')).toContain('已开启')
    states?.click()
    expect(states?.getAttribute('aria-pressed')).toBe('false')
    expect(states?.getAttribute('data-tip')).toContain('已关闭')
    states?.click()
    expect(states?.getAttribute('aria-pressed')).toBe('true')

    const nav = bar?.querySelector<HTMLElement>('[data-inf-toggle="nav"]')
    expect(nav?.className).not.toContain('is-on')
    expect(nav?.getAttribute('data-tip')).toContain('已关闭')
    nav?.click()
    expect(nav?.getAttribute('aria-pressed')).toBe('true')
    expect(nav?.className).toContain('is-on')
    expect(nav?.getAttribute('data-tip')).toContain('已开启')
    // 首尾两枚 Tooltip 贴边对齐，窄窗口向上弹出也不越界。
    expect(out?.getAttribute('data-tip-align')).toBe('start')
    expect(nav?.getAttribute('data-tip-align')).toBe('end')

    body.innerHTML = ''
    for (const name of ['data-canvas-layout', 'data-mobile-width', 'data-mobile-height', 'data-active-page', 'data-framed']) {
      body.removeAttribute(name)
    }
  })
})
