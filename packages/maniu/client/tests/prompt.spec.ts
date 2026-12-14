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

  it('首轮给出多文件工作区读写路径与三条交付约定，变量白名单只出现一次', () => {
    const prompt = buildStudioCoDesignPrompt({ ...TEMPLATE_INPUT, isFirstTurn: true })
    expect(prompt).toContain('【模板精调作用域】')
    expect(prompt).toContain('【模板多页工作区】')
    expect(prompt).toContain('.spec/prototypes/__template__/staged/tpl-page-1.html')
    expect(prompt).toContain('.spec/prototypes/__template__/pages/tpl-page-1.html')
    expect(prompt).toContain('（已全部列出，无需再 file_read tokens.css）')
    expect(prompt).not.toContain('可读变量源')
    expect(prompt).toContain('本轮目标页：【首页】')
    expect(prompt).toContain('其余页面（本轮保持原样）：详情=tpl-page-2')
    // 变量白名单只在工作区块出现一次，交付约定里不再重复变量名。
    expect(prompt.match(/--accent/g) ?? []).toHaveLength(1)
    expect(prompt).toContain('速查 CSS 变量（只允许这些）：--accent、--bg-surface、--radius-card')
    expect(prompt).toContain('【交付要求】')
    const delivery = prompt.split('【交付要求】')[1] ?? ''
    expect(delivery.match(/^\d+\. /gm) ?? []).toHaveLength(3)
    expect(delivery).toContain('极简修改流')
    expect(delivery).toContain('局部小改优先用 pageId + pageEdits（精确替换 oldText→newText，不必重抄整页）')
    expect(delivery).toContain('整页大改再用 pageId + pageHtml 提交完整正文')
    expect(delivery).toContain('视觉与组件自由度')
    expect(delivery).toContain('data-go-page')
    expect(delivery).toContain('看图排障与交付')
    expect(prompt).not.toContain('不要为查样式反复 file_search')
    expect(prompt).not.toContain('.ui-carousel')
  })

  it('常识可补全的直接出图，仅歧义、扩范围或页面定位冲突时用确认卡拍板', () => {
    const single = buildStudioCoDesignPrompt({ ...BASE_INPUT, isFirstTurn: true })
    const multi = buildStudioCoDesignPrompt({ ...TEMPLATE_INPUT, isFirstTurn: true })
    for (const prompt of [single, multi]) {
      expect(prompt).toContain('能按常识补全的修改仍直接')
      expect(prompt).toContain('用户想新增或改造的功能在模板里已有专门页面')
      expect(prompt).toContain('涉及扩大改动范围')
      expect(prompt).toContain('需要用户拍板')
      expect(prompt).toContain('直接调用 ask_user_question 弹 1 个精简的选项确认卡')
      expect(prompt).toContain('推荐方案放第一个选项')
      expect(prompt).toContain('不要只在纯文本末尾口头询问')
      expect(prompt).toContain('不要硬猜覆盖当前页')
      // 不再禁止确认卡，也不再只靠纯文本口头反问。
      expect(prompt).not.toContain('不要调用 ask_user_question')
      expect(prompt).not.toContain('不调用 ask_user_question')
    }
  })

  it('续轮省略作用域、整页清单、变量全集与三条约定，只留基准与目标页路径', () => {
    const first = buildStudioCoDesignPrompt({ ...TEMPLATE_INPUT, isFirstTurn: true })
    const next = buildStudioCoDesignPrompt({ ...TEMPLATE_INPUT, isFirstTurn: false })
    expect(next.length).toBeLessThan(first.length)
    expect(next).not.toContain('【模板精调作用域】')
    expect(next).not.toContain('【模板多页工作区】')
    expect(next).not.toContain('涉及页面清单')
    expect(next).not.toContain('其余页面（本轮保持原样）')
    expect(next).not.toContain('--accent')
    expect(next).not.toContain('【交付要求】')
    expect(next).toContain('【当前页】【首页】')
    expect(next).toContain('.spec/prototypes/__template__/staged/tpl-page-1.html')
    expect(next).toContain('【当前基准】')
    expect(next).toContain('改成主色')
  })

  it('续轮不重复 14 页清单，长度显著缩减', () => {
    const pages = Array.from({ length: 14 }, (_, index) => ({
      pageId: `tpl-page-${String(index + 1)}`,
      pageName: `页面${String(index + 1)}`,
      portal: 'mobile' as const,
    }))
    const input = { ...TEMPLATE_INPUT, anchors: [], templatePages: pages }
    const first = buildStudioCoDesignPrompt({ ...input, isFirstTurn: true })
    const next = buildStudioCoDesignPrompt({ ...input, isFirstTurn: false })
    expect(first).toContain('tpl-page-14')
    expect(next).not.toContain('tpl-page-14')
    expect(next.length).toBeLessThan(first.length / 2)
  })

  it('续轮带截图时附一句 file_read 对照截图定位根因的指令', () => {
    const prompt = buildStudioCoDesignPrompt({
      ...TEMPLATE_INPUT,
      isFirstTurn: false,
      hasVisualSnapshots: true,
    })
    expect(prompt).toContain('本轮附带真实渲染截图：请先 file_read 当前页代码对照截图定位根因，再用 prototype_stage(pageId, pageHtml) 一次修正。')
  })

  const MULTI_PAGE_PAGES = [
    { pageId: 'tpl-page-1', pageName: '首页', portal: 'mobile' as const },
    { pageId: 'tpl-page-2', pageName: '详情', portal: 'mobile' as const },
    { pageId: 'tpl-page-8', pageName: '我的', portal: 'mobile' as const },
  ]
  const anchorOn = (pageId: string, pageName: string, domPath = `section[data-tpl-page-id="${pageId}"] > button`) => ({
    ...TEMPLATE_INPUT.anchors[0]!,
    pageId,
    pageName,
    domPath,
  })

  it('跨页多锚点首轮与续轮都列出全部目标页，不再锁死单页', () => {
    const anchors = [
      anchorOn('tpl-page-1', '首页'),
      anchorOn('tpl-page-2', '详情'),
      anchorOn('tpl-page-8', '我的'),
    ]
    for (const isFirstTurn of [true, false]) {
      const prompt = buildStudioCoDesignPrompt({
        ...TEMPLATE_INPUT,
        anchors,
        activePageId: 'tpl-page-8',
        templatePages: MULTI_PAGE_PAGES,
        hasStaged: true,
        isFirstTurn,
      })
      for (const pageId of ['tpl-page-1', 'tpl-page-2', 'tpl-page-8']) {
        expect(prompt).toContain(`.spec/prototypes/__template__/staged/${pageId}.html`)
      }
      expect(prompt).toContain('本轮目标页路径（共 3 页，需逐页 file_read 并分别调用 prototype_stage 提交）：')
      expect(prompt).not.toContain('本轮唯一目标页')
      expect(prompt).not.toContain('本轮只改下面这一份目标页文件')
      expect(prompt).not.toContain('【当前页】')
    }
  })

  it('单页多锚点仍保留唯一目标页精准聚焦', () => {
    const anchors = [
      anchorOn('tpl-page-8', '我的'),
      anchorOn('tpl-page-8', '我的', 'section[data-tpl-page-id="tpl-page-8"] > a'),
    ]
    for (const isFirstTurn of [true, false]) {
      const prompt = buildStudioCoDesignPrompt({
        ...TEMPLATE_INPUT,
        anchors,
        activePageId: 'tpl-page-8',
        templatePages: MULTI_PAGE_PAGES,
        hasStaged: true,
        isFirstTurn,
      })
      expect(prompt).toContain('.spec/prototypes/__template__/staged/tpl-page-8.html')
      expect(prompt).toContain('本轮唯一目标页')
    }
  })

  it('无锚点时当前查看页只作默认参考，不锁死单页', () => {
    for (const isFirstTurn of [true, false]) {
      const prompt = buildStudioCoDesignPrompt({
        ...TEMPLATE_INPUT,
        anchors: [],
        activePageId: 'tpl-page-8',
        templatePages: MULTI_PAGE_PAGES,
        hasStaged: true,
        isFirstTurn,
      })
      expect(prompt).toContain('当前查看页路径：`.spec/prototypes/__template__/staged/tpl-page-8.html`')
      expect(prompt).not.toContain('本轮唯一目标页')
      expect(prompt).not.toContain('本轮只改下面这一份目标页文件')
    }
  })
})

describe('buildStudioCoDesignPrompt 唯一目标页路径与变量清单', () => {
  const MULTI_INPUT = {
    requirementId: '__template__',
    requirementTitle: '__template__',
    baselineNote: '当前基准：暂存版 HTML。',
    instruction: '把按钮改成主色',
    anchors: [],
    templatePages: [
      { pageId: 'tpl-page-1', pageName: '首页', portal: 'mobile' as const },
      { pageId: 'tpl-page-2', pageName: '详情', portal: 'mobile' as const },
    ],
    activePageId: 'tpl-page-1',
  }

  it('hasStaged:false 首轮与续轮都只给 pages 路径，不再出现 staged/', () => {
    for (const isFirstTurn of [true, false]) {
      const prompt = buildStudioCoDesignPrompt({ ...MULTI_INPUT, hasStaged: false, isFirstTurn })
      expect(prompt).toContain('目标页路径：`.spec/prototypes/__template__/pages/tpl-page-1.html`')
      expect(prompt).not.toContain('staged/')
    }
  })

  it('hasStaged:true 首轮与续轮都只给 staged 路径，不再出现 pages/', () => {
    for (const isFirstTurn of [true, false]) {
      const prompt = buildStudioCoDesignPrompt({ ...MULTI_INPUT, hasStaged: true, isFirstTurn })
      expect(prompt).toContain('目标页路径：`.spec/prototypes/__template__/staged/tpl-page-1.html`')
      expect(prompt).not.toContain('/pages/')
    }
  })

  it('未传 hasStaged 时保留 staged 优先的回退文案兼容旧调用', () => {
    const prompt = buildStudioCoDesignPrompt(MULTI_INPUT)
    expect(prompt).toContain('（有暂存优先），否则 `.spec/prototypes/__template__/pages/tpl-page-1.html`（正式版）')
  })

  it('变量清单已列全时声明无需再读 tokens.css，也不再引导读取', () => {
    const prompt = buildStudioCoDesignPrompt({
      ...MULTI_INPUT,
      cssVariables: ['--accent', '--bg-surface'],
    })
    expect(prompt).toContain('（已全部列出，无需再 file_read tokens.css）')
    expect(prompt).not.toContain('可读变量源')
    expect(prompt).not.toContain('tokens.css 的 :root 变量')
  })

  it('变量清单为空时才把 tokens.css 作为可读变量源', () => {
    const prompt = buildStudioCoDesignPrompt(MULTI_INPUT)
    expect(prompt).toContain('可读变量源：`.spec/prototypes/__template__/tokens.css` 的 `:root`')
  })

  it('非模板分支不再提示 prototype_inspect，模板分支保留读页核对', () => {
    const nonTemplate = buildStudioCoDesignPrompt({
      ...BASE_INPUT,
      hasVisualSnapshots: true,
      isFirstTurn: false,
    })
    expect(nonTemplate).not.toContain('prototype_inspect')
    expect(nonTemplate).toContain('请先核对锚点 HTML 与计算样式，定位根因后一次修正')
    const template = buildStudioCoDesignPrompt({
      ...MULTI_INPUT,
      hasStaged: true,
      hasVisualSnapshots: true,
      isFirstTurn: false,
    })
    expect(template).toContain('请先 file_read 当前页代码对照截图定位根因')
  })
})

describe('buildStudioCoDesignPrompt 任务清单引导', () => {
  /** 两个锚点的多步骤修改；首轮与续轮都该带上清单引导。 */
  const TWO_ANCHORS = [
    { domPath: 'section > button#primary', html: '<button id="primary" />', css: 'color: #333', label: '主按钮', note: '改成主色' },
    { domPath: 'section > div.card', html: '<div class="card" />', css: 'gap: 8px', label: '商品卡', note: '加大间距' },
  ] as const

  it('多锚点多步骤修改要求先用 todo_write 写用户可读清单并整表更新', () => {
    for (const isFirstTurn of [true, false]) {
      const prompt = buildStudioCoDesignPrompt({
        ...BASE_INPUT,
        anchors: TWO_ANCHORS,
        isFirstTurn,
      })
      expect(prompt).toContain('【本轮任务清单】')
      expect(prompt).toContain('`todo_write`')
      expect(prompt).toContain('每项一句话')
      expect(prompt).toContain('整表提交更新')
    }
  })

  it('单锚点修改与无锚点问答不写清单引导', () => {
    const single = buildStudioCoDesignPrompt({
      ...BASE_INPUT,
      anchors: [TWO_ANCHORS[0]],
      isFirstTurn: true,
    })
    const chat = buildStudioCoDesignPrompt({
      ...BASE_INPUT,
      instruction: '这个页面现在用的是什么字体？',
      anchors: [],
      isFirstTurn: false,
    })
    for (const prompt of [single, chat]) {
      expect(prompt).not.toContain('【本轮任务清单】')
      expect(prompt).not.toContain('todo_write')
    }
  })
})
