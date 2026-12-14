/** T-299：原型 Remote 的窄调用与提示词拼装。 */
import { describe, expect, it, vi } from 'vitest'

import { buildPrototypePrompt, buildStudioCoDesignPrompt, styleSummaryText } from '../src/prototype/prompt.ts'
import {
  adoptPrototype, clearPrototype, commitStagedPrototype, discardStagedPrototype, getPrototypeSnapshot,
  getStagedPrototype, listPrototypeSnapshots, prefetchStyle, readPrototypeHtml, reassemblePrototype,
  restorePrototypeSnapshot, seedTemplateStage, syncDesignSystem, uploadPrototypeRef,
} from '../src/prototype/remote.ts'
import { WORKSPACE_READ_LINES } from '../src/spec/files.ts'
import { requirementTextToRow } from '../src/spec/rows.ts'

const YAML = [
  'id: REQ-01',
  'title: 登录改造',
  'state: draft',
  'opened_at: 2026-11-20T00:00:00.000Z',
  'prototype:',
  '  path: prototypes/REQ-01/index.html',
  '  generatedAt: 2026-11-20T01:00:00.000Z',
  '  quality:',
  '    passed:',
  '      - no-unsafe-markup',
  '    failed: []',
  '    keywordHitRate: 1',
  '    keywords:',
  '      - 登录改造',
  '    hits:',
  '      - 登录改造',
  '    misses: []',
  '  adoptedAt: 2026-11-20T02:00:00.000Z',
].join('\n')

describe('原型 Remote', () => {
  it('prefetch 只取结构化摘要字段', async () => {
    const call = vi.fn(async () => ({
      ok: true as const,
      value: {
        url: 'https://example.com', title: '示例', headings: ['标题'], text: '正文',
        colors: ['#123456'], font: 'Inter', layout: 'flex', buttonStyle: '圆角', truncated: false,
      },
    }))
    const result = await prefetchStyle('https://example.com', call)
    expect(result).toMatchObject({ title: '示例', colors: ['#123456'], font: 'Inter' })
    expect(call).toHaveBeenCalledWith('prototype', 'prefetch', { input: { url: 'https://example.com' } })
  })

  it('非法 URL 的失败回执抛带 code 的错误', async () => {
    const call = vi.fn(async () => ({ ok: false as const, error: { code: 'PROTOTYPE/INVALID_URL', message: '只允许 http 或 https' } }))
    await expect(prefetchStyle('file:///etc/passwd', call)).rejects.toMatchObject({ name: 'PROTOTYPE/INVALID_URL' })
  })

  it('上传、采纳与清除都走原型命名空间的窄方法', async () => {
    const call = vi.fn(async () => ({ ok: true as const, value: { path: 'prototypes/REQ-01/refs/a.png', bytes: 3 } }))
    expect(await uploadPrototypeRef('s1', 'REQ-01', 'a.png', 'YWJj', call)).toEqual({ path: 'prototypes/REQ-01/refs/a.png', bytes: 3 })
    expect(call).toHaveBeenCalledWith('prototype', 'uploadRef', {
      input: { sessionId: 's1', requirementId: 'REQ-01', name: 'a.png', data: 'YWJj' },
    })
    await adoptPrototype('s1', 'REQ-01', call)
    expect(call).toHaveBeenCalledWith('prototype', 'adopt', { input: { sessionId: 's1', requirementId: 'REQ-01' } })
    await clearPrototype('s1', 'REQ-01', call)
    expect(call).toHaveBeenCalledWith('prototype', 'clear', { input: { sessionId: 's1', requirementId: 'REQ-01' } })
  })

  it('模板播种只传会话号与模板 HTML，回执不是对象时显式失败', async () => {
    const call = vi.fn(async () => ({ ok: true as const, value: { ok: true } }))
    await seedTemplateStage('s1', '<html><body>模板</body></html>', call)
    expect(call).toHaveBeenCalledWith('prototype', 'seedTemplateStage', {
      input: { sessionId: 's1', html: '<html><body>模板</body></html>' },
    })

    const empty = vi.fn(async () => ({ ok: true as const, value: null }))
    await expect(seedTemplateStage('s1', '<html></html>', empty)).rejects.toThrow(/回执缺少字段/u)
  })

  it('原型 HTML 按宿主上限读取，不超过 maxLines', async () => {
    const call = vi.fn(async () => ({ ok: true as const, value: { text: '<html></html>' } }))
    const html = await readPrototypeHtml('s1', {
      path: 'prototypes/REQ-01/index.html',
      generatedAt: '2026-11-20T00:00:00.000Z',
      references: [],
    }, call)
    expect(html).toBe('<html></html>')
    expect(call).toHaveBeenCalledWith('workspaceFiles', 'read', {
      workspaceFileScopeId: 's1',
      path: '.spec/prototypes/REQ-01/index.html',
      range: { offset: 1, limit: WORKSPACE_READ_LINES },
    })
    expect(WORKSPACE_READ_LINES).toBeLessThanOrEqual(5000)
  })
})

describe('原型提示词', () => {
  it('需求正文只给路径，样式摘要与参考图仍拼进提示词', () => {
    const prompt = buildPrototypePrompt({
      requirementId: 'REQ-01',
      requirementTitle: '登录改造',
      requirementText: '# 登录改造\n\n邮箱登录与验证码入口。',
      summary: {
        url: 'https://example.com', title: '示例', headings: [], text: '正文节选',
        colors: ['#123456'], font: 'Inter', layout: 'flex', buttonStyle: '圆角', truncated: false,
      },
      refs: [{ path: 'prototypes/REQ-01/refs/a.png', name: 'a.png' }],
    })
    expect(prompt).toContain('.spec/requirements/REQ-01.md')
    expect(prompt).toContain('.spec/standards/prototype-standard.md')
    expect(prompt).not.toContain('邮箱登录与验证码入口')
    expect(prompt).toContain('prototypes/REQ-01/refs/a.png')
    expect(prompt).toContain('自包含内联 `<script>`')
    expect(prompt).toContain('prototype_draft')
    expect(styleSummaryText(undefined)).toContain('没有网页样式参考')
  })

  it('需求含轮播图时附带行业与组件要点，普通登录需求不注入知识块', () => {
    const carousel = buildPrototypePrompt({
      requirementId: 'REQ-02',
      requirementTitle: '商城首页顶部改成轮播图',
      requirementText: '商城首页顶部改成轮播图，展示促销商品。',
      summary: undefined,
      refs: [],
    })
    expect(carousel).toContain('【行业与 UX 设计参考】')
    expect(carousel).toContain('电商零售')
    expect(carousel).toContain('轮播')

    const login = buildPrototypePrompt({
      requirementId: 'REQ-01',
      requirementTitle: '登录改造',
      requirementText: '邮箱登录与验证码入口。',
      summary: undefined,
      refs: [],
    })
    expect(login).not.toContain('【行业与 UX 设计参考】')
  })

  it('超长需求文档附 file_outline 分段读取提示', () => {
    const prompt = buildPrototypePrompt({
      requirementId: 'REQ-01',
      requirementTitle: '登录改造',
      requirementText: '段落。\n'.repeat(2100),
      summary: undefined,
      refs: [],
    })
    expect(prompt).toContain('file_outline')
    expect(prompt).toContain('file_read(offset, limit)')
  })

  it('元素修改模式带 domPath、元素 HTML/CSS 与指令，要求调用 prototype_patch', () => {
    const prompt = buildPrototypePrompt({
      requirementId: 'REQ-01',
      requirementTitle: '登录改造',
      requirementText: '邮箱登录与验证码入口。',
      summary: undefined,
      refs: [],
      patch: {
        domPath: 'body:nth-child(2) > button:nth-child(3)',
        html: '<button class="submit">登录</button>',
        css: 'color: #333; font-size: 16px',
        instruction: '把按钮改成主色',
      },
    })
    expect(prompt).toContain('元素级修改')
    expect(prompt).toContain('body:nth-child(2) > button:nth-child(3)')
    expect(prompt).toContain('<button class="submit">登录</button>')
    expect(prompt).toContain('color: #333; font-size: 16px')
    expect(prompt).toContain('把按钮改成主色')
    expect(prompt).toContain('prototype_patch')
    expect(prompt).not.toContain('prototype_draft')
  })
})

describe('原型投影', () => {
  it('旧 YAML 没有 prototype 字段仍可投影；新字段读出质量与采纳时刻', () => {
    const old = requirementTextToRow('REQ-01.yaml', (YAML.split('  path:')[0] ?? '') + 'state: draft\n')
    expect(old?.prototype).toBeUndefined()
    const row = requirementTextToRow('REQ-01.yaml', YAML)
    expect(row?.prototype).toMatchObject({ path: 'prototypes/REQ-01/index.html' })
    expect(row?.prototype?.quality?.keywordHitRate).toBe(1)
    expect(row?.prototype?.quality?.hits).toEqual(['登录改造'])
    expect(row?.prototype?.adoptedAt).toBe('2026-11-20T02:00:00.000Z')
  })
})

describe('原型工作室 Remote', () => {
  it('getStaged 把入参包在 input 里并解出暂存条目、正式版与需求提案', async () => {
    const call = vi.fn(async () => ({
      ok: true as const,
      value: {
        staged: {
          requirementId: 'REQ-01',
          html: '<html>暂存版</html>',
          changeKind: 'business',
          summary: ['按钮改成主色', '新增验证码入口'],
          changedDomPaths: ['body > button'],
          requirementDiff: {
            baseContent: '旧正文',
            proposedContent: '新正文',
            summary: '新增验证码入口',
          },
          createdAt: '2026-11-23T00:00:00.000Z',
        },
        committedHtml: '<html>正式版</html>',
      },
    }))
    const view = await getStagedPrototype('s1', 'REQ-01', call)
    expect(call).toHaveBeenCalledWith('prototype', 'getStaged', { input: { sessionId: 's1', requirementId: 'REQ-01' } })
    expect(view.committedHtml).toBe('<html>正式版</html>')
    expect(view.staged).toMatchObject({
      changeKind: 'business',
      summary: ['按钮改成主色', '新增验证码入口'],
      changedDomPaths: ['body > button'],
    })
    expect(view.staged?.requirementDiff).toMatchObject({ baseContent: '旧正文', proposedContent: '新正文' })
  })

  it('commitStaged 原样透传输入并解析同步回执', async () => {
    const call = vi.fn(async () => ({
      ok: true as const,
      value: { committedAt: '2026-11-23T01:00:00.000Z', snapshotId: 'snap-1', requirementSync: 'amended' },
    }))
    const result = await commitStagedPrototype({
      sessionId: 's1', requirementId: 'REQ-01', applyRequirementDiff: true, requirementAmendMode: 'amend',
    }, call)
    expect(call).toHaveBeenCalledWith('prototype', 'commitStaged', {
      input: {
        sessionId: 's1', requirementId: 'REQ-01', applyRequirementDiff: true, requirementAmendMode: 'amend',
      },
    })
    expect(result).toMatchObject({ snapshotId: 'snap-1', requirementSync: 'amended' })
  })

  it('discardStaged 只带作用域入参', async () => {
    const call = vi.fn(async () => ({ ok: true as const, value: { ok: true } }))
    await discardStagedPrototype('s1', 'REQ-01', call)
    expect(call).toHaveBeenCalledWith('prototype', 'discardStaged', { input: { sessionId: 's1', requirementId: 'REQ-01' } })
  })

  it('listSnapshots 解出快照元数据并丢掉字段不全的条目', async () => {
    const call = vi.fn(async () => ({
      ok: true as const,
      value: {
        snapshots: [
          { snapshotId: 'a', createdAt: '2026-11-23T00:00:00.000Z', bytes: 12 },
          { snapshotId: 'b', createdAt: '2026-11-22T00:00:00.000Z' },
        ],
      },
    }))
    const snapshots = await listPrototypeSnapshots('s1', 'REQ-01', call)
    expect(call).toHaveBeenCalledWith('prototype', 'listSnapshots', { input: { sessionId: 's1', requirementId: 'REQ-01' } })
    expect(snapshots).toEqual([{ snapshotId: 'a', createdAt: '2026-11-23T00:00:00.000Z', bytes: 12 }])
  })

  it('restoreSnapshot 带快照编号并返回恢复后的 HTML', async () => {
    const call = vi.fn(async () => ({
      ok: true as const,
      value: { restoredAt: '2026-11-23T02:00:00.000Z', html: '<html>旧版</html>' },
    }))
    const value = await restorePrototypeSnapshot('s1', 'REQ-01', 'snap-1', call)
    expect(call).toHaveBeenCalledWith('prototype', 'restoreSnapshot', {
      input: { sessionId: 's1', requirementId: 'REQ-01', snapshotId: 'snap-1' },
    })
    expect(value).toEqual({ restoredAt: '2026-11-23T02:00:00.000Z', html: '<html>旧版</html>' })
  })
})

describe('原型协作提示词', () => {
  it('带多个点选锚点，并要求 prototype_stage 暂存与需求正文提案', () => {
    const prompt = buildStudioCoDesignPrompt({
      requirementId: 'REQ-01',
      requirementTitle: '登录改造',
      baselineNote: '当前基准：本轮暂存版 HTML。',
      instruction: '把登录按钮改成主色并加验证码入口',
      anchors: [
        { domPath: 'body > button:nth-child(2)', html: '<button>登录</button>', css: 'color: #333', label: '登录按钮' },
        { domPath: 'form > input', html: '<input />', css: 'width: 100%', label: '邮箱' },
      ],
    })
    expect(prompt).toContain('body > button:nth-child(2)')
    expect(prompt).toContain('form > input')
    expect(prompt).toContain('把登录按钮改成主色并加验证码入口')
    expect(prompt).toContain('prototype_stage')
    expect(prompt).toContain('patches')
    expect(prompt).toContain('remove')
    expect(prompt).toContain('1 到 4 条人话要点')
    expect(prompt).toContain('changedDomPaths')
    expect(prompt).toContain('requirementProposedContent')
    expect(prompt).not.toContain('prototype_draft')
  })

  it('没有点选锚点时按整体意见走 patches 局部暂存，不误调不存在的查看工具', () => {
    const prompt = buildStudioCoDesignPrompt({
      requirementId: 'REQ-01',
      requirementTitle: '登录改造',
      baselineNote: '当前基准：正式版 HTML。',
      instruction: '你好',
      anchors: [],
    })
    expect(prompt).toContain('patches')
    expect(prompt).toContain('只有大范围跨区块改版')
    expect(prompt).toContain('不直接覆盖正式版 HTML')
    expect(prompt).not.toContain('prototype_draft')
    // 非模板分支即使带截图也不提 prototype_inspect，只让模型核对锚点 HTML 与计算样式。
    const withShot = buildStudioCoDesignPrompt({
      requirementId: 'REQ-01',
      requirementTitle: '登录改造',
      baselineNote: '当前基准：正式版 HTML。',
      instruction: '白字看不清，修一下',
      anchors: [],
      hasVisualSnapshots: true,
      isFirstTurn: false,
    })
    expect(withShot).toContain('请先核对锚点 HTML 与计算样式，定位根因后一次修正')
    expect(withShot).not.toContain('prototype_inspect')
  })

  it('带点选截图时注入看图诊断规则：先看症状再查源码根因，禁止 !important 堆补丁', () => {
    const prompt = buildStudioCoDesignPrompt({
      requirementId: 'REQ-01',
      requirementTitle: '商城首页',
      baselineNote: '当前基准：暂存版 HTML。',
      instruction: '这啥啊，白字看不清',
      anchors: [],
      hasVisualSnapshots: true,
    })
    expect(prompt).toContain('【看图诊断与根因修复】')
    expect(prompt).toContain('先看图确认')
    expect(prompt).toContain('查源码定位根因')
    expect(prompt).toContain('禁止用 `!important` 堆补丁')
    expect(prompt).toContain('先用 1 到 2 句话说明根因与修法')
  })

  it('整页视觉复核注入资深 UI/UX 评审规则，干净时明确告知无需改动', () => {
    const prompt = buildStudioCoDesignPrompt({
      requirementId: 'REQ-01',
      requirementTitle: '商城首页',
      baselineNote: '当前基准：暂存版 HTML。',
      instruction: '整页视觉复核',
      anchors: [],
      hasVisualSnapshots: true,
      visualReviewMode: true,
    })
    expect(prompt).toContain('【视觉复核】')
    expect(prompt).toContain('资深 UI/UX 评审视角')
    expect(prompt).toContain('不做风格重设计')
    expect(prompt).toContain('无需改动')
    // 没有复核标记的普通一轮不注入评审规则。
    const plain = buildStudioCoDesignPrompt({
      requirementId: 'REQ-01',
      requirementTitle: '商城首页',
      baselineNote: '当前基准：暂存版 HTML。',
      instruction: '把按钮改成主色',
      anchors: [],
    })
    expect(plain).not.toContain('【视觉复核】')
    expect(plain).not.toContain('【看图诊断与根因修复】')
  })

  it('视觉体检问题拼成紧凑自动修复指令，只修列出的异常', () => {
    const prompt = buildStudioCoDesignPrompt({
      requirementId: 'REQ-01',
      requirementTitle: '商城首页',
      baselineNote: '当前基准：暂存版 HTML。',
      instruction: '自动修复视觉异常',
      anchors: [],
      hasVisualSnapshots: true,
      visualAuditIssues: [
        {
          kind: 'low-contrast',
          message: '文字对比度不足（1.2:1），低于 2.6:1 的可读下限',
          domPath: 'body > p.slogan',
          css: 'color: #ffffff; background-color: #ffffff',
        },
        {
          kind: 'overflow',
          message: '内容横向溢出（超出 24px）',
          domPath: 'body > div.card',
        },
      ],
    })
    expect(prompt).toContain('【自动修复视觉异常】')
    expect(prompt).toContain('[低对比度] DOM 路径：body > p.slogan')
    expect(prompt).toContain('[横向溢出] DOM 路径：body > div.card')
    expect(prompt).toContain('只修上面列出的异常')
    expect(prompt).toContain('不要重排无关区块')
  })

  it('修改意见命中轮播时附一条组件要点，普通改字改分类时不附', () => {
    const carousel = buildStudioCoDesignPrompt({
      requirementId: 'REQ-01',
      requirementTitle: '商城首页',
      baselineNote: '当前基准：暂存版 HTML。',
      instruction: '首页顶部加一个轮播图',
      anchors: [],
    })
    expect(carousel).toContain('【UX 组件要点】')
    expect(carousel).toContain('轮播')

    const plain = buildStudioCoDesignPrompt({
      requirementId: 'REQ-01',
      requirementTitle: '商城首页',
      baselineNote: '当前基准：暂存版 HTML。',
      instruction: '把浏览改成分类',
      anchors: [],
    })
    expect(plain).not.toContain('【UX 组件要点】')
  })

  it('模板精调作用域固定要求 prototype_stage 传 __template__，只动表现且不碰需求正文', () => {
    const prompt = buildStudioCoDesignPrompt({
      requirementId: '__template__',
      requirementTitle: '__template__',
      baselineNote: '当前基准：刚种下的模板页。',
      instruction: '把按钮改成主色',
      anchors: [],
    })
    expect(prompt).toContain('requirementId: "__template__"')
    expect(prompt).toContain("changeKind 必须填 'visual'")
    expect(prompt).toContain('prototype_stage')
    expect(prompt).toContain('严禁读取或改写 `.spec/requirements/`')
    expect(prompt).toContain('.spec/prototypes/__project__/')
    expect(prompt).not.toContain('requirementProposedContent（提案后的需求正文全文）')
    expect(prompt).not.toContain('prototype_draft')
  })

  it('多页模板提示词要求先读目标页再按页提交，变量与跳页用真实约定', () => {
    const prompt = buildStudioCoDesignPrompt({
      requirementId: '__template__',
      requirementTitle: '__template__',
      baselineNote: '当前基准：多页模板。',
      instruction: '首页加轮播，订单页改成抽屉',
      anchors: [],
      templatePages: [
        { pageId: 'tpl-page-1', pageName: '首页', portal: 'mobile' },
        { pageId: 'tpl-page-2', pageName: '订单', portal: 'desktop' },
      ],
      activePageId: 'tpl-page-1',
    })
    // 局部修改先读页，再按 pageId + pageEdits 提交。
    expect(prompt).toContain('【模板多页工作区】')
    expect(prompt).toContain('目标页路径：`.spec/prototypes/__template__/staged/tpl-page-1.html`（有暂存优先），否则 `.spec/prototypes/__template__/pages/tpl-page-1.html`（正式版）')
    expect(prompt).toContain('改页前先 file_read 目标页（staged 优先，没有暂存再读 pages）')
    expect(prompt).toContain('局部小改优先用 pageId + pageEdits')
    expect(prompt).toContain('整页大改再用 pageId + pageHtml 提交完整正文')
    expect(prompt).toContain('极简修改流')
    // 视觉自由度：复杂组件用自包含 HTML + CSS + 轻量 JS，跨页走 data-go-page。
    expect(prompt).toContain('自包含 HTML + CSS + 轻量 JS')
    expect(prompt).toContain('data-go-page')
    // 没有变量清单时以 tokens.css 的 :root 为唯一可读变量源。
    expect(prompt).toContain('可读变量源：`.spec/prototypes/__template__/tokens.css` 的 `:root`')
    // 不再让模型读取或搜索暂存清单，避免为了查上下文反复翻文件。
    expect(prompt).toContain('不要读取或搜索 staged.json')
    expect(prompt).not.toContain('三级修改策略')
    expect(prompt).not.toContain('①')
    // 提示词明显收敛：去掉重复策略与逐页罗列后总长度受控。
    expect(prompt.length).toBeLessThan(3600)
  })

  it('锚点全在同一页时突出目标页，其余页压成一行紧凑映射', () => {
    const pages = [
      { pageId: 'tpl-page-1', pageName: '首页', portal: 'mobile' as const },
      { pageId: 'tpl-page-2', pageName: '订单', portal: 'desktop' as const },
      { pageId: 'tpl-page-3', pageName: '我的', portal: 'mobile' as const },
    ]
    const anchor = {
      domPath: 'body > div.hero',
      html: '<div class="hero" />',
      css: 'padding: 16px',
      label: '核心数值卡',
      pageId: 'tpl-page-1',
      pageName: '首页',
      note: '改成深灰高级感卡片',
    }
    const singlePage = buildStudioCoDesignPrompt({
      requirementId: '__template__',
      requirementTitle: '__template__',
      baselineNote: '当前基准：多页模板。',
      instruction: '',
      anchors: [anchor, { ...anchor, domPath: 'body > div.kpi', label: '指标卡' }],
      templatePages: pages,
    })
    expect(singlePage).toContain('本轮目标页：【首页】data-tpl-page-id=tpl-page-1（移动端）')
    expect(singlePage).toContain('其余页面（本轮保持原样）：订单=tpl-page-2（PC 端）、我的=tpl-page-3（移动端）')
    expect(singlePage).not.toContain('涉及页面清单：')
    // 页面清单只剩两行（目标页 + 其余页映射），不再每页各占一行。
    expect(singlePage.split('\n').filter(line => line.startsWith('- 【'))).toHaveLength(0)

    // 锚点分散在多个页面时才回到逐页清单，长度随之变长。
    const spread = buildStudioCoDesignPrompt({
      requirementId: '__template__',
      requirementTitle: '__template__',
      baselineNote: '当前基准：多页模板。',
      instruction: '',
      anchors: [anchor, { ...anchor, domPath: 'body > div.order', pageId: 'tpl-page-2', pageName: '订单' }],
      templatePages: pages,
    })
    expect(spread).toContain('涉及页面清单：')
    expect(spread.split('\n').filter(line => line.startsWith('- 【'))).toHaveLength(3)
  })
})

describe('getPrototypeSnapshot', () => {
  it('把 sessionId 与 snapshotId 包在 input 里并返回只读 { html }', async () => {
    const call = vi.fn(async () => ({
      ok: true as const,
      value: { html: '<html>历史版本</html>' },
    }))
    const value = await getPrototypeSnapshot('session-1', undefined, '1769000000000-0', call)
    expect(call).toHaveBeenCalledWith('prototype', 'getSnapshot', {
      input: { sessionId: 'session-1', snapshotId: '1769000000000-0' },
    })
    expect(value).toEqual({ html: '<html>历史版本</html>' })
  })
})

describe('本地一键装配 Remote', () => {
  it('reassemble 把 sessionId 与 allowPartial 包在 input 里并解出装配结果', async () => {
    const call = vi.fn(async () => ({
      ok: true as const,
      value: {
        assembledPortals: ['user', 'admin'],
        chunkCounts: { user: 2, admin: 1 },
        warnings: [{ code: 'MISSING_FEATURES', message: '缺少 user.orders' }],
        staged: true,
        blocked: false,
        reason: 'MISSING_FEATURES: 缺少 user.orders',
      },
    }))
    const value = await reassemblePrototype({ sessionId: 'session-1', allowPartial: true }, call)
    expect(call).toHaveBeenCalledWith('prototype', 'reassemble', {
      input: { sessionId: 'session-1', allowPartial: true },
    })
    expect(value).toEqual({
      assembledPortals: ['user', 'admin'],
      chunkCounts: { user: 2, admin: 1 },
      warnings: [{ code: 'MISSING_FEATURES', message: '缺少 user.orders' }],
      staged: true,
      blocked: false,
      reason: 'MISSING_FEATURES: 缺少 user.orders',
    })
  })

  it('回执缺少装配字段或宿主失败时抛错', async () => {
    const missing = vi.fn(async () => ({ ok: true as const, value: { assembledPortals: ['user'] } }))
    await expect(reassemblePrototype({ sessionId: 's1' }, missing)).rejects.toThrow('装配回执缺少 staged 或 blocked')

    const failed = vi.fn(async () => ({
      ok: false as const,
      error: { code: 'PROTOTYPE/NOTHING_TO_ASSEMBLE', message: '本地没有可装配的原型外壳或分片文件' },
    }))
    await expect(reassemblePrototype({ sessionId: 's1' }, failed))
      .rejects.toMatchObject({ name: 'PROTOTYPE/NOTHING_TO_ASSEMBLE' })
  })

  it('getStaged 只在宿主回 true 时标记 hasPendingPortals', async () => {
    const pending = vi.fn(async () => ({
      ok: true as const,
      value: { staged: null, committedHtml: null, hasPendingPortals: true },
    }))
    expect(await getStagedPrototype('s1', undefined, pending)).toEqual({
      staged: null,
      committedHtml: null,
      hasPendingPortals: true,
    })
    const plain = vi.fn(async () => ({ ok: true as const, value: { staged: null, committedHtml: null } }))
    expect(await getStagedPrototype('s1', undefined, plain)).toEqual({ staged: null, committedHtml: null })
  })
})

describe('design system sync', () => {
  it('syncDesignSystem 把四份内容包在 input 里并解出目录与文件清单', async () => {
    const call = vi.fn(async () => ({
      ok: true as const,
      value: { dir: 'design-system/user', files: ['tokens.css', 'base.css', 'DESIGN.md', 'manifest.json'] },
    }))
    const value = await syncDesignSystem({
      sessionId: 'session-1',
      portal: 'user',
      tokensCss: ':root { --accent: #006fee; }',
      baseCss: '.ui-card { backdrop-filter: blur(14px); }',
      designSpec: '# Modern Glass\n',
      manifestJson: '{ "id": "modern-glass" }',
    }, call)
    expect(call).toHaveBeenCalledWith('prototype', 'syncDesignSystem', {
      input: {
        sessionId: 'session-1',
        portal: 'user',
        tokensCss: ':root { --accent: #006fee; }',
        baseCss: '.ui-card { backdrop-filter: blur(14px); }',
        designSpec: '# Modern Glass\n',
        manifestJson: '{ "id": "modern-glass" }',
      },
    })
    expect(value).toEqual({ dir: 'design-system/user', files: ['tokens.css', 'base.css', 'DESIGN.md', 'manifest.json'] })
  })

  it('回执缺字段或宿主失败时抛错', async () => {
    const missing = vi.fn(async () => ({ ok: true as const, value: { dir: 'design-system' } }))
    await expect(syncDesignSystem({
      sessionId: 's1', portal: 'default', tokensCss: ':root{}', baseCss: '', designSpec: '# x', manifestJson: '{}',
    }, missing)).rejects.toThrow('设计系统落盘回执缺少 files')

    const failed = vi.fn(async () => ({ ok: false as const, error: { code: 'PROTOTYPE/FAILED', message: '落盘失败' } }))
    await expect(syncDesignSystem({
      sessionId: 's1', portal: 'default', tokensCss: ':root{}', baseCss: '', designSpec: '# x', manifestJson: '{}',
    }, failed)).rejects.toMatchObject({ name: 'PROTOTYPE/FAILED' })
  })
})
