/** 协作提示词的 CSS 变量白名单：只从首个 style 的 :root 提取真实变量，非空才注入。 */
import { describe, expect, it } from 'vitest'

import { buildStudioCoDesignPrompt, extractCssCustomProperties } from '../src/prototype/prompt.ts'

const BASE_INPUT = {
  requirementId: 'REQ-01',
  requirementTitle: '登录改造',
  baselineNote: '当前基准：暂存版 HTML。',
  instruction: '只调整按钮配色，不要改结构',
  anchors: [],
} as const

describe('extractCssCustomProperties', () => {
  it('从首个 style 的 :root 提取变量，去重并忽略非 :root 规则与后续 style', () => {
    const html = [
      '<html><head><style>',
      ':root{--accent:#3355ff;--bg-surface:#ffffff;--accent:#112233}',
      '.card{color:var(--muted)}',
      '</style>',
      '<style>:root{--ignored:#000000}</style>',
      '</head><body><div class="card">x</div></body></html>',
    ].join('')
    expect(extractCssCustomProperties(html)).toEqual(['--accent', '--bg-surface'])
  })

  it('没有 style 或 :root 时返回空数组', () => {
    expect(extractCssCustomProperties('<html><body>无样式</body></html>')).toEqual([])
    expect(extractCssCustomProperties('<style>body{color:#333}</style>')).toEqual([])
  })

  it('最多返回 30 个变量，超出部分截断', () => {
    const declarations = Array.from({ length: 35 }, (_, index) => `--token-${String(index)}:#000000`).join(';')
    const html = `<style>:root{${declarations}}</style>`
    const names = extractCssCustomProperties(html)
    expect(names).toHaveLength(30)
    expect(names[0]).toBe('--token-0')
    expect(names[29]).toBe('--token-29')
  })
})

describe('buildStudioCoDesignPrompt 注入真实 CSS 变量', () => {
  it('cssVariables 非空时紧跟 tokenRule 注入白名单与禁臆造说明', () => {
    const prompt = buildStudioCoDesignPrompt({
      ...BASE_INPUT,
      cssVariables: ['--accent', '--bg-surface', '--radius-card'],
    })
    const lines = prompt.split('\n')
    const tokenAt = lines.findIndex(line => line.includes('改动必须复用现有设计系统变量'))
    const cssAt = lines.findIndex(line => line.includes('当前模板可用 CSS 变量仅限'))
    expect(tokenAt).toBeGreaterThanOrEqual(0)
    expect(cssAt).toBe(tokenAt + 1)
    expect(lines[cssAt]).toContain('--accent、--bg-surface、--radius-card')
    expect(lines[cssAt]).toContain('严禁臆造未定义的变量名如 --text-primary / --text-secondary')
    expect(lines[cssAt]).toContain('颜色务必给可降级值或只用上述真实变量')
  })

  it('没有 cssVariables 时不注入变量白名单', () => {
    const prompt = buildStudioCoDesignPrompt(BASE_INPUT)
    expect(prompt).not.toContain('当前模板可用 CSS 变量仅限')
  })

  it('多页模板的速查清单改用真实变量，不再硬推未定义的变量名', () => {
    const prompt = buildStudioCoDesignPrompt({
      ...BASE_INPUT,
      requirementId: '__template__',
      cssVariables: ['--accent', '--bg-surface', '--radius-card'],
      templatePages: [
        { pageId: 'tpl-page-1', pageName: '首页', portal: 'mobile' },
        { pageId: 'tpl-page-2', pageName: '详情', portal: 'mobile' },
      ],
      activePageId: 'tpl-page-1',
    })
    expect(prompt).toContain('速查 CSS 变量（只允许这些）：--accent、--bg-surface、--radius-card')
    expect(prompt).not.toContain('速查 CSS 变量：--bg-canvas')
  })
})

describe('buildStudioCoDesignPrompt 首轮与续轮拆分', () => {
  const TEMPLATE_INPUT = {
    ...BASE_INPUT,
    requirementId: '__template__',
    templatePages: [
      { pageId: 'tpl-page-1', pageName: '首页', portal: 'mobile' as const },
      { pageId: 'tpl-page-2', pageName: '详情', portal: 'mobile' as const },
    ],
    activePageId: 'tpl-page-1',
    cssVariables: ['--accent', '--bg-surface', '--radius-card'],
    anchors: [{
      domPath: 'section[data-tpl-page-id="tpl-page-1"] > button:nth-child(1)',
      label: '主按钮',
      html: '<button class="ui-btn">去逛逛</button>',
      css: 'color: #fff',
      note: '改成主色',
      pageId: 'tpl-page-1',
      pageName: '首页',
    }],
  }

  it('首轮保留作用域、当前页映射与变量全集，交付要求收拢成 3 条约定', () => {
    const prompt = buildStudioCoDesignPrompt({ ...TEMPLATE_INPUT, isFirstTurn: true })
    expect(prompt).toContain('【模板精调作用域】')
    expect(prompt).toContain('本轮目标页：【首页】')
    expect(prompt).toContain('其余页面（本轮保持原样）：详情=tpl-page-2')
    expect(prompt.match(/--accent/g) ?? []).toHaveLength(1)
    expect(prompt).toContain('速查 CSS 变量（只允许这些）：--accent、--bg-surface、--radius-card')
    expect(prompt).toContain('【交付要求】')
    const delivery = prompt.split('【交付要求】')[1] ?? ''
    expect(delivery.match(/^\d+\. /gm) ?? []).toHaveLength(3)
  })

  it('续轮省略作用域、整页清单、变量全集与三条约定，只留当前页与基准', () => {
    const first = buildStudioCoDesignPrompt({ ...TEMPLATE_INPUT, isFirstTurn: true })
    const next = buildStudioCoDesignPrompt({ ...TEMPLATE_INPUT, isFirstTurn: false })
    expect(next.length).toBeLessThan(first.length)
    expect(next).not.toContain('【模板精调作用域】')
    expect(next).not.toContain('【模板多页结构】')
    expect(next).not.toContain('--accent')
    expect(next).not.toContain('【交付要求】')
    expect(next).toContain('【当前页】【首页】')
    expect(next).toContain('【当前基准】')
    expect(next).toContain('改成主色')
  })

  it('续轮带截图时附一句 prototype_inspect 排障指令', () => {
    const prompt = buildStudioCoDesignPrompt({
      ...TEMPLATE_INPUT,
      isFirstTurn: false,
      hasVisualSnapshots: true,
    })
    expect(prompt).toContain('本轮附带真实渲染截图：如排查显示异常，请先用 prototype_inspect 核对生效源码与命中样式，定位根因后一次修正。')
  })
})
