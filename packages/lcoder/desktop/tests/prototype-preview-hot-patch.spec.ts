// @vitest-environment jsdom
/** 原型画布：原地热更新只扰动改动页，编辑流光覆盖层不碰目标元素样式。 */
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
    if (untouchedScaler === null) throw new Error('缺少第一页缩放层')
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
})
