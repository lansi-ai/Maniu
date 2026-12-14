/** 原型工具：落盘与登记、路径越界拒绝、体积上限、旧数据兼容。 */
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { parse as parseYaml } from 'yaml'
import { afterAll, describe, expect, it } from 'vitest'

import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { createRequirement, loadRequirement } from '../src/kernel/requirement-store.js'
import { prototypePath } from '../src/prototype/paths.js'
import { readStagedPrototype, writeAtomic, writeStagedPrototype, writeTemplateWorkspace } from '../src/prototype/store.js'
import { splitTemplateHtmlToWorkspace } from '../src/prototype/template-workspace.js'
import { createPrototypeTools } from '../src/tools/prototype-tools.js'

/** 直接调用同步工具体；执行上下文在本工具里没有被读到。 */
function callTool(tool: ToolDefinition, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  return tool.execute(args, {} as Parameters<ToolDefinition['execute']>[1]) as Promise<Record<string, unknown>>
}
import { Requirement } from '../src/schema/spec.js'

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

const DEMO = fileURLToPath(new URL('../fixtures/demo', import.meta.url))

/** 复制 demo 规格库并起草一条需求；返回规格根与需求编号。 */
function makeSpec(): { spec: string; id: string } {
  const repo = mkdtempSync(join(tmpdir(), 'lcoder-prototype-'))
  dirs.push(repo)
  cpSync(DEMO, repo, { recursive: true })
  const spec = join(repo, '.spec')
  const draft = createRequirement(spec, {
    title: '原型测试需求',
    content: '# 原型测试需求\n\n一段正文。\n',
    opened_at: '2026-11-20T00:00:00.000Z',
  })
  return { spec, id: draft.requirement.id }
}

function call(spec: string, args: Record<string, unknown>) {
  const tool = createPrototypeTools(spec).find(item => item.name === 'prototype_draft')
  if (tool === undefined) throw new Error('没有 prototype_draft')
  return callTool(tool, args)
}

/** 通过质量门禁的完整 HTML；命中需求关键词「原型测试需求」「一段正文」。 */
const HTML = '<!doctype html><html><head><meta charset="utf-8"><title>原型测试需求</title><style>body{color:#123456}</style></head><body><nav>导航</nav><h1>原型测试需求</h1><section class="features"><ul><li>一段正文</li></ul></section><footer>页脚</footer></body></html>'
const HTML2 = HTML.replace('页脚', '原型测试需求 一段正文 页脚')

describe('prototype_draft', () => {
  it('只注册这一组原型工具，落盘 HTML 并登记到需求的可选 prototype 字段', async () => {
    expect(createPrototypeTools('x').map(tool => tool.name)).toEqual([
      'prototype_draft', 'prototype_patch', 'prototype_stage', 'prototype_inspect', 'prototype_blueprint', 'prototype_stage_chunk',
    ])
    const { spec, id } = makeSpec()
    const result = await call(spec, {
      requirement: id,
      html: HTML,
      referenceSummary: '主色 #123456，无衬线',
      referenceImages: [],
    })

    expect(result).toMatchObject({ requirement_id: id, path: `prototypes/${id}/index.html`, bytes: Buffer.byteLength(HTML, 'utf8') })
    expect(readFileSync(join(spec, 'prototypes', id, 'index.html'), 'utf8')).toBe(HTML)
    const requirement = loadRequirement(spec, id)
    expect(requirement.prototype).toMatchObject({
      path: `prototypes/${id}/index.html`,
      referenceSummary: '主色 #123456，无衬线',
      references: [],
    })
    expect(typeof requirement.prototype?.generatedAt).toBe('string')
  })

  it('重复调用覆盖同一路径', async () => {
    const { spec, id } = makeSpec()
    const first = await call(spec, { requirement: id, html: HTML })
    const second = await call(spec, { requirement: id, html: HTML2 })
    expect(second.path).toBe(first.path)
    expect(readFileSync(join(spec, 'prototypes', id, 'index.html'), 'utf8')).toBe(HTML2)
  })

  it('空 HTML 与超过 512KB 的 HTML 都拒绝，且不写文件', async () => {
    const { spec, id } = makeSpec()
    await expect(call(spec, { requirement: id, html: '   ' })).rejects.toThrow(/非空/)
    await expect(call(spec, { requirement: id, html: 'x'.repeat(512 * 1024 + 1) })).rejects.toThrow(/524288|512/)
    expect(existsSync(join(spec, 'prototypes', id, 'index.html'))).toBe(false)
  })

  it('引用路径的绝对路径与 .. 越界都拒绝', async () => {
    const { spec, id } = makeSpec()
    await expect(call(spec, { requirement: id, html: HTML, referenceImages: ['/etc/passwd'] })).rejects.toThrow(/相对路径|越界/)
    await expect(call(spec, { requirement: id, html: HTML, referenceImages: [`prototypes/${id}/../../secret.txt`] })).rejects.toThrow(/越界/)
    await expect(call(spec, { requirement: id, html: HTML, referenceImages: ['prototypes/REQ-99/refs/a.png'] })).rejects.toThrow(/越界/)
    expect(existsSync(join(spec, 'prototypes', id, 'index.html'))).toBe(false)
  })

  it('引用路径必须位于本需求的原型目录内，合法路径原样保留', async () => {
    const { spec, id } = makeSpec()
    const ref = `prototypes/${id}/refs/logo.png`
    const result = await call(spec, { requirement: id, html: HTML, referenceImages: [ref] })
    expect(result.references).toEqual([ref])
  })

  it('质量不合格时返回结构化失败项且不落盘半成品', async () => {
    const { spec, id } = makeSpec()
    const bad = '<!doctype html><html><head></head><body><script src="https://evil.example/a.js"></script><h1>原型测试需求</h1><p>一段正文</p></body></html>'
    const result = await call(spec, { requirement: id, html: bad })
    expect(result.ok).toBe(false)
    const failed = result.failed as readonly { code: string }[]
    expect(failed.map(item => item.code)).toContain('UNSAFE_MARKUP')
    expect(failed.map(item => item.code)).toContain('MISSING_SECTIONS')
    expect(existsSync(join(spec, 'prototypes', id, 'index.html'))).toBe(false)
    expect(loadRequirement(spec, id).prototype).toBeUndefined()
  })

  it('质量通过时回执含关键词命中情况', async () => {
    const { spec, id } = makeSpec()
    const result = await call(spec, { requirement: id, html: HTML })
    expect(result.ok).toBe(true)
    expect(result.quality).toMatchObject({ keywordHitRate: 1 })
  })

  it('需求不存在时拒绝', async () => {
    const { spec } = makeSpec()
    await expect(call(spec, { requirement: 'REQ-99', html: HTML })).rejects.toThrow(/需求|REQ/)
  })
})

describe('Requirement.prototype 的向后兼容', () => {
  it('旧 YAML 没有 prototype 字段仍可解析，且缺省不影响其它字段', () => {
    const parsed = Requirement.parse({
      id: 'REQ-01',
      title: '旧需求',
      state: 'draft',
      options: [],
      opened_at: '2026-01-01T00:00:00.000Z',
      versions: [],
      reviews: [],
    })
    expect(parsed.prototype).toBeUndefined()

    // 写盘时也不会凭空生成 prototype 字段；磁盘上的旧 YAML 原样解析。
    const { spec, id } = makeSpec()
    const requirement = loadRequirement(spec, id)
    const text = readFileSync(join(spec, 'requirements', `${id}.yaml`), 'utf8')
    expect(text).not.toContain('prototype:')
    expect(() => Requirement.parse(parseYaml(text))).not.toThrow()
    expect(requirement.prototype).toBeUndefined()
  })

  it('带 prototype 字段的新 YAML 可解析，缺失 references 时缺省为空数组', () => {
    const parsed = Requirement.parse({
      id: 'REQ-01',
      title: '新需求',
      state: 'draft',
      options: [],
      opened_at: '2026-01-01T00:00:00.000Z',
      versions: [],
      reviews: [],
      prototype: { path: 'prototypes/REQ-01/index.html', generatedAt: '2026-01-02T00:00:00.000Z' },
    })
    expect(parsed.prototype?.references).toEqual([])
  })
})

describe('prototype_patch', () => {
  const SECTION_PATH = 'body:nth-child(2) > section.features:nth-child(3)'

  function patch(spec: string, args: Record<string, unknown>) {
    const tool = createPrototypeTools(spec).find(item => item.name === 'prototype_patch')
    if (tool === undefined) throw new Error('没有 prototype_patch')
    return callTool(tool, args)
  }

  async function seeded(): Promise<{ spec: string; id: string }> {
    const seededSpec = makeSpec()
    await call(seededSpec.spec, { requirement: seededSpec.id, html: HTML })
    return seededSpec
  }

  it('按 domPath 只替换目标元素，重新校验后落盘并刷新生成时刻', async () => {
    const { spec, id } = await seeded()
    const result = await patch(spec, {
      requirement: id,
      domPath: SECTION_PATH,
      instruction: '多加一条列表项',
      newHtml: '<section class="features"><ul><li>一段正文</li><li>原型测试需求</li></ul></section>',
    })
    expect(result.ok).toBe(true)
    const text = readFileSync(join(spec, 'prototypes', id, 'index.html'), 'utf8')
    expect(text).toContain('<li>原型测试需求</li>')
    expect(text).toContain('<nav>导航</nav>')
    expect(text).toContain('<footer>页脚</footer>')
    expect(result.domPath).toBe(SECTION_PATH)
    expect(loadRequirement(spec, id).prototype?.generatedAt).toBe(result.generated_at)
  })

  it('newCss 只改目标元素的 style，其它元素不变', async () => {
    const { spec, id } = await seeded()
    const result = await patch(spec, {
      requirement: id,
      domPath: SECTION_PATH,
      instruction: '改颜色',
      newCss: 'color: #ff0000; font-size: 18px',
    })
    expect(result.ok).toBe(true)
    const text = readFileSync(join(spec, 'prototypes', id, 'index.html'), 'utf8')
    expect(text).toContain('<section class="features" style="color: #ff0000; font-size: 18px">')
    expect(text).toContain('<nav>导航</nav>')
  })

  it('找不到 domPath、缺少原型、两个替换字段都填或都不填都拒绝且不写文件', async () => {
    const { spec, id } = await seeded()
    const before = readFileSync(join(spec, 'prototypes', id, 'index.html'), 'utf8')
    await expect(patch(spec, { requirement: id, domPath: 'body > div', instruction: 'x', newHtml: '<div>a</div>' })).rejects.toThrow(/找不到元素/)
    await expect(patch(spec, { requirement: id, domPath: SECTION_PATH, instruction: 'x', newHtml: '<div>a</div>', newCss: 'color: red' })).rejects.toThrow(/只需要/)
    await expect(patch(spec, { requirement: id, domPath: SECTION_PATH, instruction: 'x' })).rejects.toThrow(/只需要/)
    const fresh = makeSpec()
    await expect(patch(fresh.spec, { requirement: fresh.id, domPath: SECTION_PATH, instruction: 'x', newHtml: '<div>a</div>' })).rejects.toThrow(/还没有原型/)
    expect(readFileSync(join(spec, 'prototypes', id, 'index.html'), 'utf8')).toBe(before)
  })

  it('非法 newHtml 与注入式 newCss 拒绝，不写半成品', async () => {
    const { spec, id } = await seeded()
    const before = readFileSync(join(spec, 'prototypes', id, 'index.html'), 'utf8')
    await expect(patch(spec, { requirement: id, domPath: SECTION_PATH, instruction: 'x', newHtml: '<div><script>alert(1)</script></div>' })).rejects.toThrow(/脚本/)
    await expect(patch(spec, { requirement: id, domPath: SECTION_PATH, instruction: 'x', newHtml: '<div>a</div><div>b</div>' })).rejects.toThrow(/只能替换一个元素/)
    await expect(patch(spec, { requirement: id, domPath: SECTION_PATH, instruction: 'x', newCss: 'background: url(https://evil.test/x)' })).rejects.toThrow(/newCss/)
    expect(readFileSync(join(spec, 'prototypes', id, 'index.html'), 'utf8')).toBe(before)
  })

  it('patch 后质量门禁不通过时返回结构化失败且不落盘', async () => {
    const { spec, id } = await seeded()
    const result = await patch(spec, {
      requirement: id,
      domPath: SECTION_PATH,
      instruction: '改成普通段落',
      newHtml: '<p>原型测试需求</p>',
    })
    expect(result.ok).toBe(false)
    const failed = result.failed as readonly { code: string }[]
    expect(failed.map(item => item.code)).toContain('MISSING_SECTIONS')
    expect(readFileSync(join(spec, 'prototypes', id, 'index.html'), 'utf8')).toBe(HTML)
  })
})

describe('prototype_stage 附加块与内联样式去重', () => {
  const LI_PATH = 'body:nth-child(2) > section.features:nth-child(3) > ul:nth-child(1) > li:nth-child(1)'

  function stage(spec: string, args: Record<string, unknown>) {
    const tool = createPrototypeTools(spec).find(item => item.name === 'prototype_stage')
    if (tool === undefined) throw new Error('没有 prototype_stage')
    return callTool(tool, args)
  }

  it('同一 domPath 连续两次传 extraCss + extraScript，只保留最新 1 份样式与 1 份脚本', async () => {
    const { spec, id } = makeSpec()
    const firstCss = '.is-active{color:#00aa00}'
    const secondCss = '.is-active{color:#ff0000}'
    const firstScript = "document.body.dataset.firstPatch='1'"
    const secondScript = "document.body.dataset.secondPatch='1'"

    expect((await stage(spec, {
      requirementId: id,
      html: HTML,
      changeKind: 'visual',
      summary: ['第一轮加交互'],
      patches: [{ domPath: LI_PATH, action: 'style', newCss: 'cursor: pointer' }],
      extraCss: firstCss,
      extraScript: firstScript,
    })).ok).toBe(true)

    expect((await stage(spec, {
      requirementId: id,
      changeKind: 'visual',
      summary: ['第二轮调整交互'],
      patches: [{ domPath: LI_PATH, action: 'style', newCss: 'cursor: pointer' }],
      extraCss: secondCss,
      extraScript: secondScript,
    })).ok).toBe(true)

    const html = readStagedPrototype(spec, id)?.html ?? ''
    const patchKey = LI_PATH.replace(/>/g, '&gt;')
    expect(html.match(/data-lcoder-patch-style/g) ?? []).toHaveLength(1)
    expect(html.match(/data-lcoder-patch-script/g) ?? []).toHaveLength(1)
    expect(html).toContain(`<style data-lcoder-patch-style="${patchKey}">${secondCss}</style>`)
    expect(html).toContain(`<script data-lcoder-patch-script="${patchKey}">${secondScript}</script>`)
    expect(html).not.toContain(firstCss)
    expect(html).not.toContain(firstScript)
  })

  it('连续两次 action 为 style 写 aspect-ratio，内联样式里只出现 1 条声明', async () => {
    const { spec, id } = makeSpec()

    expect((await stage(spec, {
      requirementId: id,
      html: HTML,
      changeKind: 'visual',
      summary: ['先设宽高比'],
      patches: [{ domPath: LI_PATH, action: 'style', newCss: 'aspect-ratio: 16 / 9' }],
    })).ok).toBe(true)

    expect((await stage(spec, {
      requirementId: id,
      changeKind: 'visual',
      summary: ['再调宽高比'],
      patches: [{ domPath: LI_PATH, action: 'style', newCss: 'aspect-ratio: 1 / 1' }],
    })).ok).toBe(true)

    const html = readStagedPrototype(spec, id)?.html ?? ''
    const inlineStyle = /<li style="([^"]*)"/.exec(html)?.[1] ?? ''
    expect(inlineStyle).toBe('aspect-ratio: 1 / 1')
    expect(inlineStyle.match(/aspect-ratio/g) ?? []).toHaveLength(1)
  })
})

/** 模板精调页：两页各有可直接命中的列表项。 */
const INSPECT_TEMPLATE_HTML = '<!doctype html><html><head><meta charset="utf-8"><title>模板精调</title><style>body{color:#111111}</style></head><body>'
  + '<section class="lcoder-tpl-page" data-tpl-page-id="tpl-page-1" data-tpl-page-name="首页"><nav>导航</nav><ul><li>旧正文</li></ul></section>'
  + '<section class="lcoder-tpl-page" data-tpl-page-id="tpl-page-2" data-tpl-page-name="详情"><nav>详情导航</nav><ul><li>第二页正文</li></ul></section>'
  + '</body></html>'

describe('prototype_inspect', () => {
  const STAGED_HTML = '<!doctype html><html><head><style>'
    + '.ui-carousel-slide::before{content:"";display:block}'
    + '.card:hover{color:#ff0000}'
    + '.unused{color:#00ff00}'
    + '</style><style data-lcoder-patch-style="p">.ui-carousel-arrow::before{transform:scale(.96)}</style></head><body>'
    + '<section data-tpl-page-id="tpl-page-1" data-tpl-page-name="首页">'
    + '<div class="ui-carousel"><div class="ui-carousel-slide">'
    + '<button class="ui-carousel-arrow card" data-glyph="‹">‹</button>'
    + '</div></div>'
    + '<script data-lcoder-patch-script="p">document.body.dataset.patched="1"</script>'
    + '</section>'
    + '<section data-tpl-page-id="tpl-page-2"><p>另一页</p></section>'
    + '</body></html>'

  it('优先读暂存、返回命中 ::before 规则并带出目标页补丁脚本', async () => {
    const { spec } = makeSpec()
    writeStagedPrototype(spec, '__template__', {
      requirementId: '__template__',
      html: STAGED_HTML,
      changeKind: 'visual',
      summary: ['暂存一版'],
      changedDomPaths: [],
      createdAt: '2026-11-23T00:00:00.000Z',
    })
    const tool = createPrototypeTools(spec).find(item => item.name === 'prototype_inspect')
    if (tool === undefined) throw new Error('没有 prototype_inspect')

    const result = await callTool(tool, {
      requirementId: '__template__',
      pageId: 'tpl-page-1',
      domPath: 'section[data-tpl-page-id="tpl-page-1"] > div.ui-carousel:nth-child(1) > div.ui-carousel-slide:nth-child(1) > button.ui-carousel-arrow:nth-child(1)',
      keywords: ['unused'],
    })

    expect(result.source).toBe('staged')
    expect(result.pageId).toBe('tpl-page-1')
    expect(result.targetHtml).toContain('class="ui-carousel-arrow card"')
    expect(result.matchedCss).toContain('.ui-carousel-arrow::before')
    expect(result.matchedCss).toContain('::before')
    expect(result.matchedCss).toContain(':hover')
    expect(result.matchedCss).toContain('.unused')
    expect(result.patchScripts).toEqual(['document.body.dataset.patched="1"'])
  })

  it('injectStageExtras 给目标页自动包 @scope，已带 @scope 时不重复嵌套', async () => {
    const { spec } = makeSpec()
    const stage = async (args: Record<string, unknown>) => {
      const tool = createPrototypeTools(spec).find(item => item.name === 'prototype_stage')
      if (tool === undefined) throw new Error('没有 prototype_stage')
      const result = await callTool(tool, args)
      if (result === undefined) throw new Error('prototype_stage 没有返回结果')
      return result
    }
    const patch = {
      domPath: 'section[data-tpl-page-id="tpl-page-2"] > nav:nth-child(1)',
      action: 'style',
      newCss: 'font-weight: 600',
    }

    expect((await stage({
      requirementId: '__template__',
      html: INSPECT_TEMPLATE_HTML,
      changeKind: 'visual',
      summary: ['局部样式'],
      patches: [patch],
      extraCss: '.is-active{color:#00aa00}',
    })).ok).toBe(true)
    const first = readStagedPrototype(spec, '__template__')?.html ?? ''
    expect(first).toContain('@scope (section[data-tpl-page-id="tpl-page-2"]) {')
    expect(first.match(/@scope /g) ?? []).toHaveLength(1)
    expect(first).toContain('.is-active{color:#00aa00}')

    const alreadyScoped = '@scope (section[data-tpl-page-id="tpl-page-2"]) { .is-active{color:#ff0000} }'
    expect((await stage({
      requirementId: '__template__',
      changeKind: 'visual',
      summary: ['再调局部样式'],
      patches: [patch],
      extraCss: alreadyScoped,
    })).ok).toBe(true)
    const second = readStagedPrototype(spec, '__template__')?.html ?? ''
    expect(second.match(/@scope /g) ?? []).toHaveLength(1)
    expect(second).toContain(alreadyScoped)
    expect(second).not.toContain('.is-active{color:#00aa00}')
  })
})

describe('prototype_stage 模板工作区分页暂存', () => {
  /** 把多页模板播种成工作区：写清单/分页文件，并落一份供局部修改取基准的 index.html。 */
  function seedTemplateWorkspace(spec: string, html: string): void {
    const workspace = splitTemplateHtmlToWorkspace(html)
    if (workspace === null) throw new Error('多页模板应当拆分成功')
    writeTemplateWorkspace(spec, workspace)
    writeAtomic(prototypePath(spec, '__template__', 'index.html'), html)
  }

  function seedEditablePage() {
    const { spec } = makeSpec()
    const pageHtml = '<nav>浏览</nav><ul><li>同类</li><li>同类</li></ul><script>document.body.dataset.ready="1"</script>'
    seedTemplateWorkspace(spec, INSPECT_TEMPLATE_HTML.replace(
      '</body>',
      `<section class="lcoder-tpl-page" data-tpl-page-id="tpl-page-6" data-tpl-page-name="浏览">${pageHtml}</section></body>`,
    ))
    const tool = createPrototypeTools(spec).find(item => item.name === 'prototype_stage')
    if (tool === undefined) throw new Error('没有 prototype_stage')
    const stage = (args: Record<string, unknown>) => callTool(tool, {
      requirementId: '__template__',
      pageId: 'tpl-page-6',
      changeKind: 'visual',
      summary: ['更新浏览页'],
      ...args,
    })
    return { spec, stage, pageHtml }
  }

  it('pageEdits 首次使用正式分页源码，按顺序替换并同步 staged.json', async () => {
    const { spec, stage, pageHtml } = seedEditablePage()
    const workspacePath = join(spec, 'prototypes', '__template__')
    const committedPage = join(workspacePath, 'pages', 'tpl-page-6.html')
    expect(readFileSync(committedPage, 'utf8')).toBe(pageHtml)

    await expect(stage({ pageEdits: [
      { oldText: '浏览', newText: '类目' },
      { oldText: '类目', newText: '分类 $&' },
    ] })).resolves.toMatchObject({ ok: true, page_id: 'tpl-page-6' })

    const editedPage = pageHtml.replace('浏览', () => '分类 $&')
    expect(readFileSync(join(workspacePath, 'staged', 'tpl-page-6.html'), 'utf8')).toBe(editedPage)
    expect(readStagedPrototype(spec, '__template__')?.html).toContain(editedPage)
    expect(readFileSync(committedPage, 'utf8')).toBe(pageHtml)
  })

  it('连续 pageEdits 以该页最新暂存源码叠加', async () => {
    const { spec, stage, pageHtml } = seedEditablePage()

    await expect(stage({ pageEdits: [{ oldText: '浏览', newText: '类目' }] })).resolves.toMatchObject({ ok: true })
    await expect(stage({ pageEdits: [{ oldText: '类目', newText: '分类' }] })).resolves.toMatchObject({ ok: true })

    const expected = pageHtml.replace('浏览', '分类')
    expect(readFileSync(join(spec, 'prototypes', '__template__', 'staged', 'tpl-page-6.html'), 'utf8')).toBe(expected)
    expect(readStagedPrototype(spec, '__template__')?.html).toContain(expected)
  })

  it('pageEdits 匹配失败时报告条目并保留原暂存文件', async () => {
    const { spec, stage } = seedEditablePage()
    const workspacePath = join(spec, 'prototypes', '__template__')
    await expect(stage({ pageEdits: [{ oldText: '浏览', newText: '分类' }] })).resolves.toMatchObject({ ok: true })
    const stagedPaths = [join(workspacePath, 'staged', 'tpl-page-6.html'), join(workspacePath, 'staged.json')]
    const before = stagedPaths.map(path => readFileSync(path, 'utf8'))

    await expect(stage({ pageEdits: [
      { oldText: '分类', newText: '类目' },
      { oldText: '浏览', newText: '已改' },
    ] })).rejects.toThrow(/第 2 项未匹配到原文.*file_read/)
    await expect(stage({ pageEdits: [{ oldText: '同类', newText: '类目' }] })).rejects.toThrow(/第 1 项命中 2 处.*补充前后文/)
    await expect(stage({ pageEdits: [] })).rejects.toThrow(/至少需要一项替换/)
    await expect(stage({ pageEdits: [{ oldText: '', newText: '类目' }] })).rejects.toThrow(/第 1 项.*oldText 不能为空/)
    await expect(stage({ pageEdits: [], pageHtml: '' })).rejects.toThrow(/pageHtml 与 pageEdits 必须二选一/)
    await expect(stage({
      pageEdits: [{ oldText: '分类', newText: '类目' }],
      extraScript: 'document.body.dataset.ready="2"',
    })).rejects.toThrow(/不要再传 patches \/ extraCss \/ extraScript/)

    expect(stagedPaths.map(path => readFileSync(path, 'utf8'))).toEqual(before)
  })

  it('有 manifest 时 pageId + pageHtml 写 staged/<pageId>.html 并生成 staged.json', async () => {
    const { spec } = makeSpec()
    seedTemplateWorkspace(spec, INSPECT_TEMPLATE_HTML)
    const tool = createPrototypeTools(spec).find(item => item.name === 'prototype_stage')
    if (tool === undefined) throw new Error('没有 prototype_stage')

    const result = await callTool(tool, {
      requirementId: '__template__',
      pageId: 'tpl-page-2',
      pageHtml: '<nav>详情导航</nav><ul><li>第二页新正文</li></ul>',
      changeKind: 'business',
      summary: ['详情页改正文'],
      changedDomPaths: [],
    })

    expect(result.ok).toBe(true)
    expect(result.page_id).toBe('tpl-page-2')
    const pagePath = join(spec, 'prototypes', '__template__', 'staged', 'tpl-page-2.html')
    expect(existsSync(pagePath)).toBe(true)
    expect(readFileSync(pagePath, 'utf8')).toContain('第二页新正文')

    const staged = readStagedPrototype(spec, '__template__')
    if (staged === null) throw new Error('按页暂存后应当有 staged.json')
    expect(staged.html).toContain('第二页新正文')
    // 另一页与原始正文保持原样，运行时外壳仍由宿主注入。
    expect(staged.html).toContain('旧正文')
    expect(staged.html).toContain('data-lcoder-runtime-shell')
    expect(staged.changedDomPaths).toContain('section[data-tpl-page-id="tpl-page-2"]')
    expect(result.changed_dom_paths).toEqual([...staged.changedDomPaths])
  })

  it('有 manifest 时 patches/extraCss 被拒绝，pageId + pageHtml 仍正常落盘', async () => {
    const { spec } = makeSpec()
    seedTemplateWorkspace(spec, INSPECT_TEMPLATE_HTML)
    const tool = createPrototypeTools(spec).find(item => item.name === 'prototype_stage')
    if (tool === undefined) throw new Error('没有 prototype_stage')

    await expect(callTool(tool, {
      requirementId: '__template__',
      changeKind: 'visual',
      summary: ['局部改首页'],
      patches: [{
        domPath: 'section[data-tpl-page-id="tpl-page-1"] > ul:nth-child(2) > li:nth-child(1)',
        action: 'replace',
        newHtml: '<li>补丁不该落盘</li>',
      }],
      changedDomPaths: [],
    })).rejects.toThrow(/多页模板工作区已统一为按页提交/)
    await expect(callTool(tool, {
      requirementId: '__template__',
      changeKind: 'visual',
      summary: ['附加样式'],
      extraCss: '.x{color:#ff0000}',
      changedDomPaths: [],
    })).rejects.toThrow(/不要再传 patches \/ extraCss \/ extraScript/)

    // 拒绝后磁盘保持播种基线，没有半截写入。
    expect(readStagedPrototype(spec, '__template__')).toBeNull()

    // 按页提交仍是唯一合法通道，且正常落盘到 staged/<pageId>.html。
    expect((await callTool(tool, {
      requirementId: '__template__',
      pageId: 'tpl-page-1',
      pageHtml: '<nav>导航</nav><ul><li>按页新正文</li></ul>',
      changeKind: 'business',
      summary: ['首页改正文'],
      changedDomPaths: [],
    })).ok).toBe(true)
    const pagePath = join(spec, 'prototypes', '__template__', 'staged', 'tpl-page-1.html')
    expect(readFileSync(pagePath, 'utf8')).toContain('按页新正文')
    const staged = readStagedPrototype(spec, '__template__')
    if (staged === null) throw new Error('按页暂存后应当有 staged.json')
    expect(staged.html).toContain('按页新正文')
    expect(staged.html).not.toContain('补丁不该落盘')
  })
})
