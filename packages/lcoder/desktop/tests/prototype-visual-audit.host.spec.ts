// @vitest-environment jsdom
/** DOM 视觉体检：四类硬伤必须报，高对比、渐变与横向滚动等干净场景必须 0 误报。 */
import { beforeEach, describe, expect, it } from 'vitest'
import {
  clearVisualAuditRuntimeErrors,
  parseVisualAuditResult,
  prototypeDomPathOf,
  recordVisualAuditRuntimeError,
  runPrototypeVisualAudit,
} from '../src/prototype-visual-audit.ts'

interface Box {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** 给元素一个固定的视口矩形；jsdom 不做布局。 */
function layout(element: Element, box: Box): void {
  Object.defineProperty(element, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      x: box.x,
      y: box.y,
      left: box.x,
      top: box.y,
      right: box.x + box.width,
      bottom: box.y + box.height,
      width: box.width,
      height: box.height,
      toJSON: () => ({}),
    }),
  })
}

/** 按 id 取元素并给矩形。 */
function place(id: string, box: Box): HTMLElement {
  const element = document.getElementById(id)
  if (element === null) throw new Error(`缺少元素 #${id}`)
  layout(element, box)
  return element
}

beforeEach(() => {
  clearVisualAuditRuntimeErrors()
  document.body.innerHTML = ''
  document.body.removeAttribute('style')
  layout(document.body, { x: 0, y: 0, width: 1024, height: 768 })
})

describe('prototype-visual-audit', () => {
  it('低对比度：浅底白字报出实测比值，深色高对比文本不误报', () => {
    document.body.innerHTML = '<div id="bad" style="color:#ffffff">白字看不清</div>'
      + '<div id="good" style="color:#111111">清晰正文</div>'
    place('bad', { x: 10, y: 10, width: 200, height: 40 })
    place('good', { x: 10, y: 60, width: 200, height: 40 })

    const report = runPrototypeVisualAudit()
    const contrast = report.issues.filter(issue => issue.kind === 'low-contrast')
    expect(contrast).toHaveLength(1)
    expect(contrast[0]?.message).toContain('1.0:1')
    expect(contrast[0]?.domPath).toContain('div#bad')
    expect(report.unionRect).toMatchObject({ x: 0, y: 0 })
  })

  it('渐变背景不判对比度，避免把主题渐变误报成浅底白字', () => {
    document.body.innerHTML = '<div id="hero" style="color:#ffffff;background-image:linear-gradient(135deg,#b91c1c,#ef4444)">渐变白字</div>'
    place('hero', { x: 10, y: 10, width: 320, height: 120 })

    expect(runPrototypeVisualAudit().issues).toHaveLength(0)
  })

  it('遮挡：绝对定位控件压住文本时报出交集尺寸，父子关系不误报', () => {
    document.body.innerHTML = '<div id="banner" style="position:relative">'
      + '<span id="title">首单立减 30 元</span>'
      + '<button id="arrow" style="position:absolute">›</button>'
      + '</div>'
    place('banner', { x: 0, y: 0, width: 320, height: 120 })
    place('title', { x: 20, y: 20, width: 200, height: 40 })
    place('arrow', { x: 120, y: 20, width: 80, height: 40 })

    const overlaps = runPrototypeVisualAudit().issues.filter(issue => issue.kind === 'overlap')
    expect(overlaps).toHaveLength(1)
    expect(overlaps[0]?.message).toContain('80×40')
    expect(overlaps[0]?.domPath).toContain('span#title')

    // 按钮内含自己的文本属于正常结构，不算遮挡。
    document.body.innerHTML = '<button id="self" style="position:absolute"><span id="label">提交</span></button>'
    place('self', { x: 0, y: 0, width: 120, height: 40 })
    place('label', { x: 10, y: 10, width: 60, height: 20 })
    expect(runPrototypeVisualAudit().issues.filter(issue => issue.kind === 'overlap')).toHaveLength(0)
  })

  it('溢出：内容右边界超出容器时报出像素差，横向滚动容器不误报', () => {
    document.body.innerHTML = '<div id="box" style="width:100px;overflow:hidden">'
      + '<div id="wide">很宽的内容</div></div>'
      + '<div id="scroller" style="width:100px;overflow-x:auto;overflow-y:hidden">'
      + '<div id="scrolled">横向滚动内容</div></div>'
    place('box', { x: 0, y: 0, width: 100, height: 60 })
    place('wide', { x: 0, y: 0, width: 160, height: 40 })
    place('scroller', { x: 0, y: 80, width: 100, height: 60 })
    place('scrolled', { x: 0, y: 80, width: 220, height: 40 })

    const overflows = runPrototypeVisualAudit().issues.filter(issue => issue.kind === 'overflow')
    expect(overflows).toHaveLength(1)
    expect(overflows[0]?.message).toContain('60px')
    expect(overflows[0]?.domPath).toContain('div#wide')
  })

  it('运行时错误：汇总 preload 报错（上限 5 条）与独立出现的 undefined，换页清空', () => {
    document.body.innerHTML = '<div id="broken">undefined</div>'
    place('broken', { x: 10, y: 10, width: 120, height: 30 })
    for (let index = 0; index < 6; index += 1) recordVisualAuditRuntimeError(`Error ${index}`)

    const issues = runPrototypeVisualAudit().issues
    expect(issues.every(issue => issue.kind === 'runtime-error')).toBe(true)
    // 去重后最多 4 条：报错 5 条被上限截断，独立 undefined 也进不来。
    expect(issues.length).toBeLessThanOrEqual(4)
    expect(issues.every(issue => !issue.message.includes('Error 0'))).toBe(true)

    clearVisualAuditRuntimeErrors()
    document.body.innerHTML = '<div id="only">undefined</div>'
    place('only', { x: 10, y: 10, width: 120, height: 30 })
    const only = runPrototypeVisualAudit().issues
    expect(only).toHaveLength(1)
    expect(only[0]?.message).toContain('undefined')
  })

  it('干净页面 0 异常：高对比、渐变与横向滚动同时存在也不误报', () => {
    document.body.innerHTML = '<div id="card" style="color:#18181b;background:#ffffff">'
      + '<h3 id="head">本月已提交报销总额</h3>'
      + '<div id="grad" style="color:#ffffff;background-image:linear-gradient(90deg,#b91c1c,#ef4444)">渐变标题</div>'
      + '<div id="scroll" style="overflow:auto"><div id="inner">横向内容</div></div>'
      + '</div>'
    place('card', { x: 0, y: 0, width: 400, height: 240 })
    place('head', { x: 16, y: 16, width: 200, height: 40 })
    place('grad', { x: 16, y: 60, width: 320, height: 80 })
    place('scroll', { x: 16, y: 150, width: 320, height: 60 })
    place('inner', { x: 16, y: 150, width: 640, height: 40 })

    expect(runPrototypeVisualAudit().issues).toEqual([])
  })

  it('范围路径只检查该子树，非法回传结果整条丢弃', () => {
    document.body.innerHTML = '<div id="scoped"><p id="text" style="color:#ffffff">白字</p></div>'
      + '<div id="outside" style="color:#ffffff">外部白字</div>'
    place('scoped', { x: 0, y: 0, width: 300, height: 100 })
    place('text', { x: 10, y: 10, width: 180, height: 30 })
    place('outside', { x: 0, y: 200, width: 180, height: 30 })

    const scopedPath = prototypeDomPathOf(place('scoped', { x: 0, y: 0, width: 300, height: 100 }))
    const issues = runPrototypeVisualAudit([scopedPath]).issues
    expect(issues).toHaveLength(1)
    expect(issues[0]?.domPath).toContain('#text')

    expect(parseVisualAuditResult({ issues: [{ kind: 'nope', message: 'x', domPath: 'y' }] })?.issues).toEqual([])
    expect(parseVisualAuditResult({ issues: 'bad' })).toBeUndefined()
  })
})
