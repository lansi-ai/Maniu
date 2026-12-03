/** 模板多文件工作区：拆分、页级样式作用域、拼回与按页暂存落盘。 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { afterAll, describe, expect, it } from 'vitest'

import { PrototypeController } from '../src/prototype/controller.js'
import {
  assertTemplatePageId, TEMPLATE_SCOPE_DIR, templateManifestPath, templatePagePath, templatePagesDir,
  templateStagedDir, templateStagedPagePath, templateTokensPath,
} from '../src/prototype/paths.js'
import { readStagedPrototype, writeStagedTemplatePage } from '../src/prototype/store.js'
import {
  assembleTemplateHtmlFromWorkspace, parseTemplateWorkspaceManifest, scopePageStyles,
  splitTemplateHtmlToWorkspace,
} from '../src/prototype/template-workspace.js'

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

const TOKENS_CSS = ':root { --accent: #2568ac; --bg: #ffffff; }'

/** 纯模板多页源码：两页平铺 section，页面显隐规则与设计令牌都在 head。 */
function multiPageHtml(): string {
  return `<!doctype html>
<html lang="zh-CN" data-theme="light">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>运营模板</title>
<style>
${TOKENS_CSS}
body[data-active-page] .lcoder-tpl-page { display: none; }
.lcoder-tpl-page { min-height: 100vh; }
body[data-active-page="tpl-page-1"] .lcoder-tpl-page[data-tpl-page-id="tpl-page-1"] { display: block; }
body[data-active-page="tpl-page-2"] .lcoder-tpl-page[data-tpl-page-id="tpl-page-2"] { display: block; }
</style>
</head>
<body data-active-page="tpl-page-1">
<section class="lcoder-tpl-page" data-tpl-page-id="tpl-page-1" data-tpl-page-name="首页" data-tpl-portal="mobile">
<div class="lcoder-phone-body"><h1>首页</h1><p>欢迎回来</p></div>
</section>
<section class="lcoder-tpl-page" data-tpl-page-id="tpl-page-2" data-tpl-page-name="订单" data-tpl-portal="desktop">
<div class="lcoder-desktop-body"><h1>订单</h1><style>.order-row { color: #f00; }</style><div class="order-row">占位</div></div>
</section>
</body>
</html>`
}

/** 建一个带规格根与会话的控制器；返回控制器与规格根。 */
function make() {
  const repo = mkdtempSync(join(tmpdir(), 'lcoder-template-workspace-'))
  dirs.push(repo)
  const spec = join(repo, '.spec')
  const ctx = new Context()
  ctx.provide('sessions', { get: () => ({ header: { cwd: repo } }) } as never)
  return { controller: new PrototypeController(ctx), spec }
}

describe('模板工作区拆分与拼回', () => {
  it('按 section 拆出清单、基础样式与逐页正文，页级 style/script 留在本页', () => {
    const withScript = multiPageHtml().replace('<div class="order-row">占位</div>', '<div class="order-row">占位</div><script>window.hits = 1</script>')
    const workspace = splitTemplateHtmlToWorkspace(withScript)
    if (workspace === null) throw new Error('多页模板应当拆分成功')

    expect(workspace.manifest.activePageId).toBe('tpl-page-1')
    expect(workspace.manifest.title).toBe('运营模板')
    expect(workspace.manifest.theme).toBe('light')
    expect(workspace.manifest.pages).toEqual([
      { pageId: 'tpl-page-1', pageName: '首页', portal: 'mobile' },
      { pageId: 'tpl-page-2', pageName: '订单', portal: 'desktop' },
    ])
    expect(workspace.pages['tpl-page-1']).toContain('<h1>首页</h1>')
    expect(workspace.pages['tpl-page-2']).toContain('<style>.order-row { color: #f00; }</style>')
    expect(workspace.pages['tpl-page-2']).toContain('<script>window.hits = 1</script>')
    // 基础样式只收页外样式：设计令牌在，页级 .order-row 不进 tokens。
    expect(workspace.tokensCss).toContain(TOKENS_CSS)
    expect(workspace.tokensCss).not.toContain('.order-row')
    expect(workspace.tokensCss).not.toContain('data-lcoder-runtime-shell')
  })

  it('单页 HTML 不是多文件工作区，拆分返回 null', () => {
    expect(splitTemplateHtmlToWorkspace('<html><body><h1>单页</h1></body></html>')).toBeNull()
  })

  it('裸 style 自动包 @scope，已含 @scope 时不重复嵌套', () => {
    const scoped = scopePageStyles('<div><style>.card { color: red; }</style></div>', 'tpl-page-2')
    expect(scoped).toContain('@scope (section[data-tpl-page-id="tpl-page-2"]) {')
    expect(scoped).toContain('.card { color: red; }')
    expect(scopePageStyles(scoped, 'tpl-page-2')).toBe(scoped)
  })

  it('改一页后拼回：暂存页带作用域，其余页字节不变且无外壳', () => {
    const workspace = splitTemplateHtmlToWorkspace(multiPageHtml())
    if (workspace === null) throw new Error('多页模板应当拆分成功')
    const stagedPage2 = '<div class="lcoder-desktop-body"><h1>订单</h1><style>.order-row { color: #0a0; }</style><div class="order-row">新</div></div>'
    const assembled = assembleTemplateHtmlFromWorkspace({
      manifest: workspace.manifest,
      tokensCss: workspace.tokensCss,
      basePages: workspace.pages,
      stagedPages: { 'tpl-page-2': stagedPage2 },
    })

    expect(assembled).toContain('<body data-active-page="tpl-page-1">')
    expect(assembled).toContain('data-tpl-page-id="tpl-page-2" data-tpl-page-name="订单" data-tpl-portal="desktop"')
    expect(assembled).toContain('@scope (section[data-tpl-page-id="tpl-page-2"]) {')
    expect(assembled).toContain('新')
    expect(assembled).not.toContain('data-lcoder-runtime-shell')
    expect(assembled).not.toContain('color: #f00')

    const rebuilt = splitTemplateHtmlToWorkspace(assembled)
    if (rebuilt === null) throw new Error('拼回结果应当可再次拆分')
    expect(rebuilt.pages['tpl-page-1']).toBe(workspace.pages['tpl-page-1'])
    expect(rebuilt.pages['tpl-page-2']).toContain('@scope (section[data-tpl-page-id="tpl-page-2"]) {')
    // 重复拼装不再追加显隐规则。
    const again = assembleTemplateHtmlFromWorkspace({
      manifest: workspace.manifest,
      tokensCss: workspace.tokensCss,
      basePages: workspace.pages,
      stagedPages: { 'tpl-page-2': stagedPage2 },
    })
    expect(again).toBe(assembled)
  })
})

describe('模板工作区路径与按页暂存', () => {
  it('路径拒绝越界页面 id，合法 id 落在 __template__ 内', () => {
    expect(() => assertTemplatePageId('../escape')).toThrow(/模板页 id/u)
    expect(() => assertTemplatePageId('a/b')).toThrow(/模板页 id/u)
    expect(templatePagePath('C:/spec', 'tpl-page-1')).toContain(join(TEMPLATE_SCOPE_DIR, 'pages', 'tpl-page-1.html'))
    expect(templateStagedPagePath('C:/spec', 'tpl-page-1')).toContain(join(TEMPLATE_SCOPE_DIR, 'staged', 'tpl-page-1.html'))
  })

  it('播种写 manifest/tokens/pages 与 render 用 index.html，并按页暂存且不丢其它页', async () => {
    const { controller, spec } = make()
    const result = await controller.seedTemplateStage({ sessionId: SessionId('s1'), html: multiPageHtml() })
    expect(result).toEqual({ ok: true })

    expect(existsSync(templateManifestPath(spec))).toBe(true)
    expect(existsSync(templateTokensPath(spec))).toBe(true)
    expect(existsSync(join(templatePagesDir(spec), 'tpl-page-2.html'))).toBe(true)
    const manifest = parseTemplateWorkspaceManifest(readFileSync(templateManifestPath(spec), 'utf8'))
    expect(manifest.activePageId).toBe('tpl-page-1')
    expect(readFileSync(templateTokensPath(spec), 'utf8')).toContain(TOKENS_CSS)

    const indexPath = join(spec, 'prototypes', TEMPLATE_SCOPE_DIR, 'index.html')
    expect(readFileSync(indexPath, 'utf8')).toContain('data-lcoder-runtime-shell')

    const staged = writeStagedTemplatePage(spec, {
      pageId: 'tpl-page-2',
      pageHtml: '<div class="lcoder-desktop-body"><h1>订单</h1><style>.order-row { color: #0a0; }</style><div class="order-row">新</div></div>',
      changeKind: 'visual',
      summary: ['订单页改版'],
      changedDomPaths: ['section[data-tpl-page-id="tpl-page-2"] > div'],
    })
    expect(existsSync(join(templateStagedDir(spec), 'tpl-page-2.html'))).toBe(true)
    expect(staged.html).toContain('data-lcoder-runtime-shell')
    expect(staged.html).toContain('@scope (section[data-tpl-page-id="tpl-page-2"]) {')
    expect(staged.changedDomPaths).toContain('section[data-tpl-page-id="tpl-page-2"]')
    expect(readStagedPrototype(spec, TEMPLATE_SCOPE_DIR)?.html).toBe(staged.html)

    // 再改另一页：第一页的暂存不能被覆盖，未改页仍是播种原样。
    writeStagedTemplatePage(spec, {
      pageId: 'tpl-page-1',
      pageHtml: '<div class="lcoder-phone-body"><h1>首页</h1><p>改过的欢迎语</p></div>',
      changeKind: 'business',
      summary: ['首页文案调整'],
      changedDomPaths: [],
    })
    const latest = readStagedPrototype(spec, TEMPLATE_SCOPE_DIR)
    if (latest === null) throw new Error('两次按页暂存后应当有暂存原型')
    const workspace = splitTemplateHtmlToWorkspace(latest.html)
    if (workspace === null) throw new Error('暂存 HTML 应当可再次拆分')
    expect(workspace.pages['tpl-page-1']).toContain('改过的欢迎语')
    expect(workspace.pages['tpl-page-2']).toContain('.order-row { color: #0a0; }')
  })

  it('丢弃暂存同时删除 staged.json 与 staged/ 目录', async () => {
    const { controller, spec } = make()
    await controller.seedTemplateStage({ sessionId: SessionId('s1'), html: multiPageHtml() })
    writeStagedTemplatePage(spec, {
      pageId: 'tpl-page-1',
      pageHtml: '<div class="lcoder-phone-body">临时</div>',
      changeKind: 'visual',
      summary: ['临时改动'],
      changedDomPaths: [],
    })
    expect(existsSync(join(templateStagedDir(spec), 'tpl-page-1.html'))).toBe(true)

    expect(await controller.discardStaged({ sessionId: SessionId('s1'), requirementId: TEMPLATE_SCOPE_DIR }))
      .toEqual({ ok: true })
    expect(existsSync(join(spec, 'prototypes', TEMPLATE_SCOPE_DIR, 'staged.json'))).toBe(false)
    expect(existsSync(templateStagedDir(spec))).toBe(false)
  })

  it('未知页面 id 显式失败，不写暂存文件', async () => {
    const { controller, spec } = make()
    await controller.seedTemplateStage({ sessionId: SessionId('s1'), html: multiPageHtml() })
    expect(() => writeStagedTemplatePage(spec, {
      pageId: 'tpl-page-9',
      pageHtml: '<div>无主页</div>',
      changeKind: 'visual',
      summary: ['未知页'],
      changedDomPaths: [],
    })).toThrow(/tpl-page-9/u)
    expect(existsSync(join(spec, 'prototypes', TEMPLATE_SCOPE_DIR, 'staged.json'))).toBe(false)
  })
})
