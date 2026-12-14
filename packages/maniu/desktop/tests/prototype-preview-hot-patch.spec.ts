// @vitest-environment jsdom
/** 原型画布：原地热更新只扰动改动页；编辑覆盖层按画框与滚动区裁剪，不碰目标元素样式。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { prototypeDomPathOf } from '../src/prototype-visual-audit.ts'

const electron = vi.hoisted(() => ({
  invoke: vi.fn(),
  on: vi.fn(),
  send: vi.fn(),
  exposeInMainWorld: vi.fn(),
}))
vi.mock('electron', () => ({
  ipcRenderer: { invoke: electron.invoke, on: electron.on, send: electron.send },
  contextBridge: { exposeInMainWorld: electron.exposeInMainWorld },
}))

const { applyEditingOverlays, applyHotPatchHtml } = await import('../src/prototype-preview-preload.ts')

/** 两页模板：只改第二页文案时第一页 section 必须零扰动。 */
function twoPageHtml(secondText: string): string {
  return [
    '<!doctype html><html><head><style>.page{color:#111}</style></head>',
    '<body data-canvas-layout="single" data-stage-theme="dark">',
    '<section data-tpl-page-id="one"><p>第一页</p></section>',
    `<section data-tpl-page-id="two"><div class="scroller" style="height:80px;overflow:auto"><p class="copy">${secondText}</p></div></section>`,
    '</body></html>',
  ].join('')
}

function parse(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html')
}

/**
 * 无限画布两页画板；`runtime` 时模拟 infinite-canvas 写在 section 上的坐标与选中态，
 * 新版本 HTML 永远不带这些运行时属性。
 */
function canvasBoardHtml(secondText: string, runtime = false): string {
  const board = (pageId: string, title: string, body: string, left: string): string => {
    const shell = runtime ? ` style="left:${left};top:80px" data-selected="true"` : ''
    return [
      `<section class="lcoder-tpl-page" data-tpl-page-id="${pageId}" data-lcoder-board="true"${shell}>`,
      `<header class="lcoder-inf-board-head" data-lcoder-canvas-chrome><span class="lcoder-inf-board-title">${title}</span></header>`,
      '<div class="lcoder-inf-frame" style="width:320px;height:640px">',
      '<div class="lcoder-inf-scaler" style="width:320px;height:640px;transform:scale(1)">',
      '<div class="lcoder-canvas lcoder-canvas-mobile"><div class="lcoder-phone"><div class="lcoder-phone-body">',
      `<p class="copy">${body}</p>`,
      '</div></div></div></div></div></section>',
    ].join('')
  }
  return [
    '<!doctype html><html><head><style>.copy{color:#111}</style></head>',
    '<body data-canvas-layout="canvas" data-stage-theme="dark">',
    board('one', '首页', '第一页正文', '120px'),
    board('two', '购物车', secondText, '440px'),
    '</body></html>',
  ].join('')
}

function sectionOf(doc: Document, pageId: string): Element {
  const section = doc.querySelector(`section[data-tpl-page-id="${pageId}"]`)
  if (section === null) throw new Error(`缺少模板页 ${pageId}`)
  return section
}

/** jsdom 没有布局：给元素装一个固定屏幕矩形，覆盖层只读矩形。 */
function stubRect(element: Element, left: number, top: number, width: number, height: number): void {
  const right = left + width
  const bottom = top + height
  const rect = { left, top, width, height, right, bottom, x: left, y: top }
  element.getBoundingClientRect = () => ({ ...rect, toJSON: () => rect })
}

/** 手机画框 + 可滚动的正文：覆盖层必须按画框内盒与滚动可视区裁剪。 */
function mountPhone(content: string): void {
  document.body.innerHTML = [
    '<div class="lcoder-canvas-mobile">',
    `<div class="lcoder-phone" style="${PHONE_FRAME_STYLE}">`,
    `<div class="lcoder-phone-body" style="overflow-y:auto">${content}</div>`,
    '</div></div>',
  ].join('')
  const phone = document.querySelector('.lcoder-phone')
  const body = document.querySelector('.lcoder-phone-body')
  if (phone === null || body === null) throw new Error('缺少手机画框')
  // 画框 390×640，正文可视区只有 390×400：下方内容要按滚动区裁掉。
  stubRect(phone, 10, 20, 390, 640)
  stubRect(body, 10, 20, 390, 400)
}

/** 画框的裁剪与圆角按长写属性给出：jsdom 不展开 `overflow` / `border-radius` 简写。 */
const PHONE_FRAME_STYLE = [
  'overflow-x:hidden',
  'overflow-y:hidden',
  'border-top-left-radius:36px',
  'border-top-right-radius:36px',
  'border-bottom-right-radius:36px',
  'border-bottom-left-radius:36px',
].join(';')

/** 按 DOM 路径取覆盖块；同一路径同时只应有一块修改中的覆盖。 */
function blockOf(path: string): HTMLElement {
  const blocks = [...document.querySelectorAll<HTMLElement>(
    '[data-lcoder-overlay-block][data-lcoder-overlay-kind="editing"]',
  )].filter(block => block.getAttribute('data-dom-path') === path)
  expect(blocks).toHaveLength(1)
  const block = blocks[0]
  if (block === undefined) throw new Error(`缺少覆盖块 ${path}`)
  return block
}

/** 单页手机原型的一整份 HTML：热更新只换正文，画框外壳与运行时状态保持不动。 */
function singlePagePhoneHtml(text: string): string {
  return [
    '<!doctype html><html><head><style>.copy{color:#111}</style></head><body>',
    '<div class="lcoder-canvas-mobile">',
    `<div class="lcoder-phone" style="${PHONE_FRAME_STYLE}">`,
    `<div class="lcoder-phone-body" style="overflow-y:auto"><p id="copy">${text}</p></div>`,
    '</div></div></body></html>',
  ].join('')
}

/** 覆盖块下发的裁剪值；空串表示整块可见、没有额外裁剪。 */
function clipOf(block: HTMLElement): string {
  return block.style.getPropertyValue('--lcoder-overlay-clip')
}

/** 取按 id 定位的元素。 */
function byId(id: string): HTMLElement {
  const element = document.getElementById(id)
  if (!(element instanceof HTMLElement)) throw new Error(`缺少元素 ${id}`)
  return element
}

/** 带内联脚本的单页正文：脚本给按钮写 aria-current 并接上点击计数。 */
function scriptedPageBody(text: string): string {
  return [
    '<div class="lcoder-canvas-mobile"><div class="lcoder-phone">',
    '<div class="lcoder-phone-body">',
    `<button id="btn" type="button">${text}</button>`,
    '<script>var el = document.getElementById("btn");'
      + 'el.setAttribute("aria-current", "true");'
      + 'el.addEventListener("click", function () { el.setAttribute("data-clicks", "1") })</script>',
    '</div></div></div>',
  ].join('')
}

/** 把正文包成一份完整 HTML，供热更新按整页解析。 */
function fullPageHtml(bodyHtml: string): string {
  return `<!doctype html><html><head></head><body>${bodyHtml}</body></html>`
}

/**
 * 按浏览器口径装载首屏：正文用 innerHTML 挂上，再把页面脚本以 DOM 插入方式跑一次。
 * jsdom 不执行 innerHTML 里解析出来的脚本，但会执行插入 DOM 的新脚本节点。
 * @param text - 首屏按钮文案。
 */
function mountScriptedPage(text: string): void {
  document.body.innerHTML = scriptedPageBody(text)
  const scripts = [...document.querySelectorAll('script')]
  const script = scripts[scripts.length - 1]
  if (script === undefined) throw new Error('缺少页面脚本')
  const executable = document.createElement('script')
  executable.textContent = script.textContent
  script.replaceWith(executable)
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
})

afterEach(() => {
  applyEditingOverlays(document, [])
  vi.clearAllTimers()
  vi.useRealTimers()
  document.querySelectorAll('[data-lcoder-overlay-node="true"]').forEach((node) => { node.remove() })
  document.body.innerHTML = ''
})

describe('applyHotPatchHtml', () => {
  it('未改动页零扰动：只替换第二页，第一页 section 节点引用不变', () => {
    const doc = parse(twoPageHtml('修改前'))
    const firstSection = sectionOf(doc, 'one')

    const result = applyHotPatchHtml(doc, twoPageHtml('修改后'))

    expect(result).toEqual({ applied: true, patchedPages: 1 })
    expect(sectionOf(doc, 'one')).toBe(firstSection)
    expect(sectionOf(doc, 'two').textContent).toContain('修改后')
  })

  it('滚动保留：改动页内滚动容器的 scrollTop 在热更新后仍为 180', () => {
    const doc = parse(twoPageHtml('修改前'))
    const scroller = sectionOf(doc, 'two').querySelector('.scroller')
    if (!(scroller instanceof HTMLElement)) throw new Error('缺少滚动容器')
    scroller.scrollTop = 180

    const result = applyHotPatchHtml(doc, twoPageHtml('修改后'))

    expect(result).toEqual({ applied: true, patchedPages: 1 })
    const updated = sectionOf(doc, 'two').querySelector('.scroller')
    expect(updated).not.toBe(scroller)
    expect(updated?.scrollTop).toBe(180)
  })

  it('画布布局变化时安全回退，不触碰任何页面', () => {
    const doc = parse(twoPageHtml('修改前'))
    const firstSection = sectionOf(doc, 'one')
    const next = twoPageHtml('修改后').replace('data-canvas-layout="single"', 'data-canvas-layout="canvas"')

    expect(applyHotPatchHtml(doc, next)).toEqual({ applied: false, patchedPages: 0 })
    expect(sectionOf(doc, 'one')).toBe(firstSection)
    expect(sectionOf(doc, 'two').textContent).toContain('修改前')
  })

  it('模板页增删时安全回退，不触碰任何页面', () => {
    const doc = parse(twoPageHtml('修改前'))
    const singlePage = [
      '<!doctype html><html><head></head>',
      '<body data-canvas-layout="single" data-stage-theme="dark">',
      '<section data-tpl-page-id="one"><p>只剩一页</p></section>',
      '</body></html>',
    ].join('')

    expect(applyHotPatchHtml(doc, singlePage)).toEqual({ applied: false, patchedPages: 0 })
    expect(doc.querySelectorAll('section[data-tpl-page-id]')).toHaveLength(2)
  })

  it('无限画布热更新只换缩放层正文：画板 left/top、选中态、画板头与画框保持原节点', () => {
    const doc = parse(canvasBoardHtml('第二页修改前', true))
    const first = sectionOf(doc, 'one')
    const second = sectionOf(doc, 'two')
    const heads = [first, second].map(section => section.querySelector('.lcoder-inf-board-head'))
    const frames = [first, second].map(section => section.querySelector('.lcoder-inf-frame'))
    const scalers = [first, second].map(section => section.querySelector('.lcoder-inf-scaler'))
    const untouchedScaler = scalers[0]
    if (untouchedScaler === null || untouchedScaler === undefined) throw new Error('缺少第一页缩放层')
    const untouchedChildren = Array.from(untouchedScaler.children)

    const result = applyHotPatchHtml(doc, canvasBoardHtml('第二页修改后'))

    expect(result).toEqual({ applied: true, patchedPages: 1 })
    for (const [index, section] of [first, second].entries()) {
      if (!(section instanceof HTMLElement)) throw new Error('画板 section 不是 HTMLElement')
      // 运行时坐标与选中态由画布维护，热更新后原样保留。
      expect(section.style.left).toBe(index === 0 ? '120px' : '440px')
      expect(section.style.top).toBe('80px')
      expect(section.getAttribute('data-selected')).toBe('true')
      // 画板外壳与画框节点不重建。
      expect(section.querySelector('.lcoder-inf-board-head')).toBe(heads[index])
      expect(section.querySelector('.lcoder-inf-frame')).toBe(frames[index])
      expect(section.querySelector('.lcoder-inf-scaler')).toBe(scalers[index])
    }
    // 未改动页缩放层内容零扰动；改动页正文已更新。
    const afterChildren = Array.from(untouchedScaler.children)
    expect(afterChildren).toHaveLength(untouchedChildren.length)
    afterChildren.forEach((child, index) => { expect(child).toBe(untouchedChildren[index]) })
    expect(scalers[1]?.querySelector('.copy')?.textContent).toBe('第二页修改后')
    expect(untouchedScaler.querySelector('.copy')?.textContent).toBe('第一页正文')
  })

  it('HTML 变化但脚本文本不变时重建并重跑脚本，页内点击仍然生效', () => {
    mountScriptedPage('修改前')
    const button = byId('btn')
    expect(button.getAttribute('aria-current')).toBe('true')
    button.click()
    expect(button.getAttribute('data-clicks')).toBe('1')

    const scriptsBefore = [...document.querySelectorAll('script')]
    const result = applyHotPatchHtml(document, fullPageHtml(scriptedPageBody('修改后')))

    expect(result).toEqual({ applied: true, patchedPages: 1 })
    const after = byId('btn')
    // 正文整段重建：按钮换了新节点，脚本写下的运行态随旧节点一起消失。
    expect(after).not.toBe(button)
    expect(after.textContent).toBe('修改后')
    // 脚本正文一字未改也要换新节点重跑，运行态与点击逻辑才回到新按钮上。
    const scriptsAfter = [...document.querySelectorAll('script')]
    expect(scriptsAfter).toHaveLength(1)
    expect(scriptsAfter[0]).not.toBe(scriptsBefore[0])
    expect(scriptsAfter[0]?.textContent).toBe(scriptsBefore[0]?.textContent)
    expect(after.getAttribute('aria-current')).toBe('true')
    after.click()
    expect(after.getAttribute('data-clicks')).toBe('1')
  })

  it('连续两跳同源脚本（onStagePreview 与 refreshAfterTurn）都会重新执行并保住点击', () => {
    mountScriptedPage('修改前')

    // 第一跳：脚本不变，DOM 重建后重跑，运行态与监听器回到新按钮上。
    expect(applyHotPatchHtml(document, fullPageHtml(scriptedPageBody('第二版')))).toEqual({ applied: true, patchedPages: 1 })
    const firstHopButton = byId('btn')
    expect(firstHopButton.getAttribute('aria-current')).toBe('true')
    firstHopButton.click()
    expect(firstHopButton.getAttribute('data-clicks')).toBe('1')

    // 第二跳：同一段脚本随重建的 DOM 再重跑一次，第一跳刚接好的交互不会再次失效。
    expect(applyHotPatchHtml(document, fullPageHtml(scriptedPageBody('第三版')))).toEqual({ applied: true, patchedPages: 1 })
    const secondHopButton = byId('btn')
    expect(secondHopButton).not.toBe(firstHopButton)
    expect(secondHopButton.getAttribute('aria-current')).toBe('true')
    secondHopButton.click()
    expect(secondHopButton.getAttribute('data-clicks')).toBe('1')
  })
})

describe('applyEditingOverlays', () => {
  it('按 DOM 路径画覆盖块，目标元素样式不变；空路径淡出后清理干净', async () => {
    document.body.innerHTML = '<div id="hero" style="color:#111">核心数值卡</div>'
    const target = document.getElementById('hero')
    if (target === null) throw new Error('缺少目标元素')
    const path = prototypeDomPathOf(target)
    const styleBefore = target.getAttribute('style')

    applyEditingOverlays(document, [path, path, '  '])

    const layer = document.querySelector('[data-lcoder-overlay-node="true"]')
    expect(layer).not.toBeNull()
    expect(layer?.querySelectorAll('[data-lcoder-overlay-block]')).toHaveLength(1)
    expect(layer?.getAttribute('data-lcoder-overlay-theme')).toBe('dark')
    // 覆盖层只读矩形与计算样式，绝不改目标元素 style。
    expect(target.getAttribute('style')).toBe(styleBefore)
    expect(document.documentElement.hasAttribute('data-lcoder-editing')).toBe(true)

    applyEditingOverlays(document, [])

    expect(document.documentElement.hasAttribute('data-lcoder-editing')).toBe(false)
    await vi.advanceTimersByTimeAsync(250)
    expect(document.querySelectorAll('[data-lcoder-overlay-block]')).toHaveLength(0)
    expect(document.querySelector('[data-lcoder-overlay-node="true"]')).toBeNull()
    expect(target.getAttribute('style')).toBe(styleBefore)
  })

  it('同一轮多个目标同时覆盖：填色与描边各一层，目标样式零改动', () => {
    mountPhone('<p id="title">标题</p><button id="buy">立即购买</button>')
    const title = byId('title')
    const buy = byId('buy')
    stubRect(title, 24, 40, 200, 48)
    stubRect(buy, 24, 100, 88, 32)
    const titleStyle = title.getAttribute('style')
    const buyStyle = buy.getAttribute('style')

    applyEditingOverlays(document, [prototypeDomPathOf(title), prototypeDomPathOf(buy)])

    const titleBlock = blockOf(prototypeDomPathOf(title))
    const buyBlock = blockOf(prototypeDomPathOf(buy))
    expect(titleBlock.style.left).toBe('24px')
    expect(titleBlock.style.top).toBe('40px')
    expect(titleBlock.style.width).toBe('200px')
    expect(titleBlock.style.height).toBe('48px')
    // 小按钮同样铺满填色并带清晰描边。
    expect(buyBlock.style.top).toBe('100px')
    expect(buyBlock.style.width).toBe('88px')
    expect(buyBlock.style.height).toBe('32px')
    for (const block of [titleBlock, buyBlock]) {
      expect(block.hidden).toBe(false)
      // 内层填色与背影模糊、描边各一层；整块都在可视区内时不需要额外裁剪。
      expect(block.querySelector('[data-lcoder-overlay-surface]')).not.toBeNull()
      expect(block.querySelector('[data-lcoder-overlay-outline]')).not.toBeNull()
      expect(clipOf(block)).toBe('')
    }
    // 覆盖层只读矩形，目标元素一行内联样式都不多。
    expect(title.getAttribute('style')).toBe(titleStyle)
    expect(buy.getAttribute('style')).toBe(buyStyle)
  })

  it('滚动只覆盖可见部分，整块滚出可视区后隐藏，滚回就地恢复', () => {
    mountPhone('<div id="panel" style="height:600px">正文</div>')
    const panel = byId('panel')
    const path = prototypeDomPathOf(panel)
    // 面板从滚动可视区上方伸进来、下方伸出滚动区：只保留 200–420 这一段。
    stubRect(panel, 20, 200, 200, 600)

    applyEditingOverlays(document, [path])

    const block = blockOf(path)
    expect(block.hidden).toBe(false)
    expect(clipOf(block)).toBe('inset(0px 0px 380px 0px round 0px 0px 0px 0px)')
    // 覆盖块保留目标完整矩形，裁剪只发生在内层。
    expect(block.style.height).toBe('600px')

    // 滚到底部：面板完全离开滚动可视区，块隐藏但保留，滚回来立即恢复。
    stubRect(panel, 20, 460, 200, 600)
    window.dispatchEvent(new Event('scroll'))
    expect(blockOf(path).hidden).toBe(true)

    stubRect(panel, 20, 220, 200, 200)
    window.dispatchEvent(new Event('scroll'))
    expect(blockOf(path).hidden).toBe(false)
    expect(clipOf(blockOf(path))).toBe('')
  })

  it('整页目标贴着画框边时继承画框圆角，覆盖不伸到手机壳外', () => {
    mountPhone('<main id="page">整页正文</main>')
    const page = byId('page')
    // 目标与正文可视区完全重合：只继承画框圆角，不额外裁边。
    stubRect(page, 10, 20, 390, 400)

    applyEditingOverlays(document, [prototypeDomPathOf(page)])

    const block = blockOf(prototypeDomPathOf(page))
    expect(block.hidden).toBe(false)
    expect(clipOf(block)).toBe('inset(0px 0px 0px 0px round 36px 36px 36px 36px)')
  })

  it('热更新重建 DOM 后覆盖块按新节点重挂，覆盖层与块节点都不重建', async () => {
    mountPhone('<p id="copy">修改前</p>')
    const before = byId('copy')
    stubRect(before, 24, 40, 160, 24)
    const path = prototypeDomPathOf(before)
    applyEditingOverlays(document, [path])
    const layer = document.querySelector('[data-lcoder-overlay-node="true"]')
    const block = blockOf(path)

    const result = applyHotPatchHtml(document, singlePagePhoneHtml('修改后'))

    expect(result).toEqual({ applied: true, patchedPages: 1 })
    // 覆盖层挂在文档根上，正文整段重建也不重建它；块按同一路径继续贴着新节点。
    expect(document.querySelector('[data-lcoder-overlay-node="true"]')).toBe(layer)
    expect(blockOf(path)).toBe(block)
    expect(byId('copy')).not.toBe(before)

    // 新节点拿到矩形后，下一帧同步就地贴合，目标依旧零内联样式。
    const after = byId('copy')
    stubRect(after, 24, 48, 160, 24)
    window.dispatchEvent(new Event('scroll'))
    expect(blockOf(path).style.top).toBe('48px')
    expect(after.getAttribute('style')).toBeNull()
    await vi.advanceTimersByTimeAsync(700)
    expect(document.querySelectorAll('[data-lcoder-overlay-block]')).toHaveLength(1)
  })

  it('呼吸样式只给修改中的块，减少动态效果时改为静态填色且不模糊', () => {
    mountPhone('<button id="buy">立即购买</button>')
    stubRect(byId('buy'), 24, 100, 88, 32)

    applyEditingOverlays(document, [prototypeDomPathOf(byId('buy'))])

    const css = document.querySelector('style[data-lcoder-overlay-style]')?.textContent ?? ''
    // 关键帧沿用原型口径：0/12/90/100% 清晰，46%–60% 峰值模糊。
    expect(css).toContain('@keyframes lcoder-overlay-breathe{0%,12%,90%,100%')
    expect(css).toContain('46%,60%')
    expect(css).toContain('backdrop-filter:blur(8px)')
    expect(css).toContain('3200ms')
    // 旧斜向扫光已移除；循环只挂在修改中的覆盖块上。
    expect(css).not.toContain('lcoder-overlay-shimmer')
    expect(css).toContain('[data-lcoder-overlay-kind="editing"] [data-lcoder-overlay-surface]{animation:lcoder-overlay-breathe')
    // 减少动态效果：静态填色 + 描边，正文保持清晰。
    expect(css).toContain('prefers-reduced-motion: reduce')
    expect(css).toContain('backdrop-filter:none')
    // 覆盖层与覆盖块都不拦截指针。
    expect(css).toContain('pointer-events:none')
  })
})
