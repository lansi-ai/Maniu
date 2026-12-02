/** 原型质量门禁：可解析、区块、可见正文占位、安全内联脚本放行与外链/网络请求拦截、体积、关键词命中与结构化失败项。 */
import { describe, expect, it } from 'vitest'

import {
  extractKeywords, hasFeatureModule, isParseableHtml, keywordCoverage, MIN_KEYWORD_HIT_RATE, validatePrototypeHtml,
} from '../src/prototype/quality.js'
import { injectPrototypeRuntimeShell } from '../src/prototype/runtime-shell.js'

const REQ = '# 登录页改造\n\n## 功能\n用户需要邮箱登录与验证码入口，支持记住登录状态。\n'

const GOOD = `<!doctype html><html><head><meta charset="utf-8"><title>登录页改造</title>
<style>body{font-family:Inter;color:#123456}</style></head><body>
<nav>导航</nav><h1>登录页改造</h1>
<section class="features"><ul><li>邮箱登录与验证码入口</li><li>记住登录状态</li></ul></section>
<footer>页脚</footer></body></html>`

describe('isParseableHtml', () => {
  it('接受结构完整的 HTML', () => {
    expect(isParseableHtml(GOOD)).toBe(true)
  })
  it('拒绝缺少根元素或标签未闭合的 HTML', () => {
    expect(isParseableHtml('<div>no root</div>')).toBe(false)
    expect(isParseableHtml('<!doctype html><html><body><div>x</body></html>')).toBe(false)
  })
})

describe('关键词提取与命中', () => {
  it('从需求正文提取中文词块并统计命中', () => {
    const keywords = extractKeywords(REQ)
    expect(keywords.length).toBeGreaterThan(0)
    const coverage = keywordCoverage(GOOD, keywords)
    expect(coverage.hitRate).toBeGreaterThanOrEqual(MIN_KEYWORD_HIT_RATE)
    expect(coverage.hits.length + coverage.misses.length).toBe(keywords.length)
  })
  it('没有关键词时不判失败', () => {
    expect(keywordCoverage(GOOD, []).hitRate).toBe(1)
  })
})

describe('validatePrototypeHtml', () => {
  it('合格的玻璃卡片骨架通过全部校验', () => {
    const report = validatePrototypeHtml(GOOD, REQ)
    expect(report.failed).toEqual([])
    expect(report.ok).toBe(true)
    expect(report.passed).toContain('no-unsafe-markup')
    expect(report.bytes).toBe(Buffer.byteLength(GOOD, 'utf8'))
  })

  it('允许自包含内联交互脚本（含比较符与 DOM 事件），不误判 UNPARSEABLE_HTML 或 UNSAFE_MARKUP', () => {
    const interactive = GOOD.replace(
      '</body>',
      '<script>const rows=[1,2];for(let i=0;i<rows.length;i++){console.log(i)};document.addEventListener("click",()=>{});</script></body>',
    )
    const report = validatePrototypeHtml(interactive, REQ)
    expect(report.ok).toBe(true)
    expect(report.failed).toEqual([])
    expect(report.passed).toContain('parseable')
    expect(report.passed).toContain('no-unsafe-markup')
  })

  it('外部脚本、网络请求、eval、iframe 与 http(s) 外链给出 UNSAFE_MARKUP 失败项', () => {
    const withExternalScript = GOOD.replace('<nav>', '<script src="https://cdn.example.com/a.js"></script><nav>')
    const report = validatePrototypeHtml(withExternalScript, REQ)
    expect(report.ok).toBe(false)
    expect(report.failed.some(issue => issue.code === 'UNSAFE_MARKUP')).toBe(true)

    const withFetch = GOOD.replace('</body>', '<script>fetch("/api/x")</script></body>')
    expect(validatePrototypeHtml(withFetch, REQ).failed.map(issue => issue.code)).toContain('UNSAFE_MARKUP')

    const withEval = GOOD.replace('</body>', '<script>eval("1+1")</script></body>')
    expect(validatePrototypeHtml(withEval, REQ).failed.map(issue => issue.code)).toContain('UNSAFE_MARKUP')

    const withIframe = GOOD.replace('<nav>', '<iframe src="https://example.com"></iframe><nav>')
    expect(validatePrototypeHtml(withIframe, REQ).failed.map(issue => issue.code)).toContain('UNSAFE_MARKUP')

    const withLink = GOOD.replace('<nav>', '<a href="https://example.com">外链</a><nav>')
    expect(validatePrototypeHtml(withLink, REQ).failed.map(issue => issue.code)).toContain('UNSAFE_MARKUP')
  })

  it('缺应用骨架给出 MISSING_SECTIONS，含具体缺项；多页面真实应用无页脚也通过', () => {
    const bare = '<!doctype html><html><head><title>登录页改造</title></head><body><h1>登录页改造</h1><p>邮箱登录与验证码入口，记住登录状态</p></body></html>'
    const report = validatePrototypeHtml(bare, REQ)
    const issue = report.failed.find(item => item.code === 'MISSING_SECTIONS')
    expect(issue).toBeDefined()
    expect(issue?.message).toContain('导航结构')

    const spa = `<!doctype html><html><head><meta charset="utf-8"><title>登录页改造</title></head><body>
      <aside class="sidebar"><nav><button id="nav-login">邮箱登录</button><button id="nav-security">安全设置</button></nav></aside>
      <main><section data-view="login"><form><input placeholder="邮箱登录与验证码入口" /><button type="submit">记住登录状态</button></form></section></main>
      <script>document.getElementById('nav-login')?.addEventListener('click', () => {})</script>
    </body></html>`
    const spaReport = validatePrototypeHtml(spa, REQ)
    expect(spaReport.ok).toBe(true)
    expect(spaReport.failed).toEqual([])
  })

  it('超大 HTML 给出 HTML_TOO_LARGE', () => {
    const huge = GOOD.replace('</body>', `${'x'.repeat(512 * 1024)}</body>`)
    const report = validatePrototypeHtml(huge, REQ)
    expect(report.failed.map(issue => issue.code)).toContain('HTML_TOO_LARGE')
  })

  it('关键词命中过低给出 LOW_KEYWORD_COVERAGE，含未命中词', () => {
    const offTopic = GOOD.replaceAll('登录', '游戏').replaceAll('邮箱', '道具').replaceAll('验证码', '金币').replaceAll('记住登录状态', '购买装备')
    const report = validatePrototypeHtml(offTopic, REQ)
    const issue = report.failed.find(item => item.code === 'LOW_KEYWORD_COVERAGE')
    expect(issue).toBeDefined()
    expect(issue?.message).toContain('命中率')
  })

  it('内联脚本语法错误给出 SCRIPT_SYNTAX_ERROR，引用不存在的 DOM id 给出 MISSING_SCRIPT_TARGET', () => {
    const badSyntax = GOOD.replace('</body>', '<script>function broken( {</script></body>')
    const syntaxReport = validatePrototypeHtml(badSyntax, REQ)
    expect(syntaxReport.ok).toBe(false)
    expect(syntaxReport.failed.map(issue => issue.code)).toContain('SCRIPT_SYNTAX_ERROR')

    const missingTarget = GOOD.replace('</body>', '<script>document.getElementById("nonExistentBtn").click()</script></body>')
    const targetReport = validatePrototypeHtml(missingTarget, REQ)
    expect(targetReport.ok).toBe(false)
    expect(targetReport.failed.map(issue => issue.code)).toContain('MISSING_SCRIPT_TARGET')
    expect(targetReport.failed.find(issue => issue.code === 'MISSING_SCRIPT_TARGET')?.message).toContain('nonExistentBtn')

    const existingTarget = GOOD
      .replace('<nav>', '<nav><button id="loginBtn">登录</button>')
      .replace('</body>', '<script>document.getElementById("loginBtn").addEventListener("click",()=>{})</script></body>')
    expect(validatePrototypeHtml(existingTarget, REQ).ok).toBe(true)
  })
})

/** 复用设计系统令牌与双端视图的合格样例；暗夜令牌与主题消息同时存在。 */
const DESIGN_SYSTEM_HTML = `<!doctype html><html data-theme="light"><head><meta charset="utf-8"><title>登录页改造</title>
<style>:root{--bg-canvas:#f5f6f8;--bg-surface:#ffffff;--accent:#006fee;--radius-card:16px}
[data-theme="dark"]{--bg-canvas:#090b10;--bg-surface:#18181e}
.ui-card{background:var(--bg-surface);border-radius:var(--radius-card);color:var(--accent)}</style></head><body>
<div id="portal-user" class="ui-card"><nav>导航</nav><h1>登录页改造</h1>
<section class="features"><ul><li>邮箱登录与验证码入口</li><li>记住登录状态</li></ul></section></div>
<div id="portal-admin" hidden><nav>管理导航</nav><table><tr><th>账号</th></tr></table></div>
<script>window.addEventListener('message',(e)=>{if(e.data&&e.data.type==='set-theme'){document.documentElement.setAttribute('data-theme',e.data.theme)}})</script>
</body></html>`

describe('validatePrototypeHtml 设计系统附加门禁', () => {
  it('不传 options 时与历史两参调用完全一致，不产生新增失败项', () => {
    const legacy = validatePrototypeHtml(GOOD, REQ)
    const explicit = validatePrototypeHtml(GOOD, REQ, {})
    expect(explicit.failed).toEqual(legacy.failed)
    expect(explicit.passed).toEqual(legacy.passed)
    expect(legacy.failed.map(issue => issue.code)).not.toContain('DESIGN_SYSTEM_TOKENS_MISSING')
  })

  it('designSystemRequired 要求核心变量：缺失报 DESIGN_SYSTEM_TOKENS_MISSING，齐备则通过', () => {
    const missing = validatePrototypeHtml(GOOD, REQ, { designSystemRequired: true })
    const issue = missing.failed.find(item => item.code === 'DESIGN_SYSTEM_TOKENS_MISSING')
    expect(issue).toBeDefined()
    expect(issue?.message).toContain('--bg-canvas')
    expect(issue?.message).toContain('--radius-card')

    const pass = validatePrototypeHtml(DESIGN_SYSTEM_HTML, REQ, { designSystemRequired: true })
    expect(pass.failed.map(item => item.code)).not.toContain('DESIGN_SYSTEM_TOKENS_MISSING')
    expect(pass.passed).toContain('design-system-tokens')
  })

  it('requiredTokens 逐项校验指定变量，避免把变量写在行内样式里冒充', () => {
    const inlineOnly = GOOD.replace('<body>', '<body style="--accent: #006fee">')
    const report = validatePrototypeHtml(inlineOnly, REQ, { requiredTokens: ['--accent'] })
    expect(report.failed.map(item => item.code)).toContain('DESIGN_SYSTEM_TOKENS_MISSING')
  })

  it('requireDarkTheme 同时要求暗夜样式与 set-theme 消息监听，缺失报 DARK_THEME_MISSING', () => {
    const noDarkStyle = DESIGN_SYSTEM_HTML.replace('[data-theme="dark"]{--bg-canvas:#090b10;--bg-surface:#18181e}', '')
    expect(validatePrototypeHtml(noDarkStyle, REQ, { requireDarkTheme: true }).failed.map(item => item.code))
      .toContain('DARK_THEME_MISSING')

    const noListener = DESIGN_SYSTEM_HTML.replace("e.data.type==='set-theme'", "e.data.type==='other-message'")
    expect(validatePrototypeHtml(noListener, REQ, { requireDarkTheme: true }).failed.map(item => item.code))
      .toContain('DARK_THEME_MISSING')

    const pass = validatePrototypeHtml(DESIGN_SYSTEM_HTML, REQ, { requireDarkTheme: true })
    expect(pass.failed.map(item => item.code)).not.toContain('DARK_THEME_MISSING')
    expect(pass.passed).toContain('dark-theme')
  })

  it('运行时外壳自带的暗夜弹窗样式不算页面实现了暗夜主题', () => {
    const withoutDark = DESIGN_SYSTEM_HTML.replace('[data-theme="dark"]{--bg-canvas:#090b10;--bg-surface:#18181e}', '')
    const injected = injectPrototypeRuntimeShell(withoutDark)
    expect(injected).toContain('[data-theme="dark"] .lcoder-overlay-panel')
    expect(validatePrototypeHtml(injected, REQ, { requireDarkTheme: true }).failed.map(item => item.code))
      .toContain('DARK_THEME_MISSING')
  })

  it('requireDualPortal 要求 portal-user 与 portal-admin 同时存在，缺失报 DUAL_PORTAL_MISSING', () => {
    const singlePortal = DESIGN_SYSTEM_HTML.replace('<div id="portal-admin" hidden><nav>管理导航</nav><table><tr><th>账号</th></tr></table></div>', '')
    const issue = validatePrototypeHtml(singlePortal, REQ, { requireDualPortal: true })
      .failed.find(item => item.code === 'DUAL_PORTAL_MISSING')
    expect(issue?.message).toContain('portal-admin')

    const bothMissing = validatePrototypeHtml(GOOD, REQ, { requireDualPortal: true })
    expect(bothMissing.failed.find(item => item.code === 'DUAL_PORTAL_MISSING')?.message)
      .toContain('portal-user')

    const pass = validatePrototypeHtml(DESIGN_SYSTEM_HTML, REQ, { requireDualPortal: true })
    expect(pass.failed.map(item => item.code)).not.toContain('DUAL_PORTAL_MISSING')
    expect(pass.passed).toContain('dual-portal')
  })
})

describe('RENDERED_UNDEFINED 可见正文占位', () => {
  it('正文出现裸 undefined 或 NaN 时拦截并提示补齐真实数据', () => {
    const withUndefined = GOOD.replace('<li>记住登录状态</li>', '<li>undefined</li>')
    const undefinedIssue = validatePrototypeHtml(withUndefined, REQ)
      .failed.find(issue => issue.code === 'RENDERED_UNDEFINED')
    expect(undefinedIssue).toBeDefined()
    expect(undefinedIssue?.message).toContain('undefined')
    expect(undefinedIssue?.message).toContain('真实数据')

    const withNaN = GOOD.replace('<li>记住登录状态</li>', '<li>NaN</li>')
    expect(validatePrototypeHtml(withNaN, REQ).failed.map(issue => issue.code)).toContain('RENDERED_UNDEFINED')
  })

  it('脚本与样式里的 undefined 不计入可见正文', () => {
    const scripted = GOOD.replace(
      '</body>',
      '<script>const rows = undefined; if (rows === undefined) { console.log(Number.NaN) }</script></body>',
    )
    expect(validatePrototypeHtml(scripted, REQ).failed.map(issue => issue.code)).not.toContain('RENDERED_UNDEFINED')

    const styled = GOOD.replace('</style>', '.ghost { color: undefined; width: NaN; }</style>')
    expect(validatePrototypeHtml(styled, REQ).failed.map(issue => issue.code)).not.toContain('RENDERED_UNDEFINED')
  })

  it('未渲染占位的正常原型通过，标识符 undefinedValue 不误伤', () => {
    const report = validatePrototypeHtml(GOOD, REQ)
    expect(report.failed.map(issue => issue.code)).not.toContain('RENDERED_UNDEFINED')
    expect(report.passed).toContain('rendered-text')

    const identifierLike = GOOD.replace('<li>记住登录状态</li>', '<li>undefinedValue</li>')
    expect(validatePrototypeHtml(identifierLike, REQ).failed.map(issue => issue.code))
      .not.toContain('RENDERED_UNDEFINED')
  })
})

describe('requiredFeatures 功能模块覆盖', () => {
  const FEATURES = [
    { id: 'user.login', name: '登录', navGroup: '账号', mustHave: ['form'] as const, keyRules: ['邮箱必填'] },
    { id: 'user.orders', name: '订单列表', navGroup: '订单', mustHave: ['table'] as const, keyRules: ['按状态筛选'] },
  ]

  it('缺失时 MISSING_FEATURES 逐项点名 id（名称）', () => {
    const report = validatePrototypeHtml(GOOD, REQ, { requiredFeatures: FEATURES })
    const issue = report.failed.find(item => item.code === 'MISSING_FEATURES')
    expect(issue?.message).toContain('user.login（登录）')
    expect(issue?.message).toContain('user.orders（订单列表）')
    expect(issue?.message).toContain('data-feature')
  })

  it('data-feature 容器（单双引号）或 __lcoderModules 注册都算覆盖，全覆盖时通过', () => {
    const withAttribute = GOOD.replace(
      '<section class="features">',
      '<section class="features"><div data-feature="user.login">登录表单</div>',
    ).replace(
      '<li>记住登录状态</li>',
      '<li data-feature=\'user.orders\'>订单列表</li>',
    )
    const attributeReport = validatePrototypeHtml(withAttribute, REQ, { requiredFeatures: FEATURES })
    expect(attributeReport.failed.map(item => item.code)).not.toContain('MISSING_FEATURES')
    expect(attributeReport.passed).toContain('required-features')

    const scripted = GOOD.replace(
      '</body>',
      `<script>window.__lcoderModules['user.login'] = function () { return '登录' }
window.__lcoderModules["user.orders"] = function () { return '订单' }</script></body>`,
    )
    expect(validatePrototypeHtml(scripted, REQ, { requiredFeatures: FEATURES }).failed.map(item => item.code))
      .not.toContain('MISSING_FEATURES')

    const partial = validatePrototypeHtml(withAttribute.replace('user.orders', 'user.other'), REQ, { requiredFeatures: FEATURES })
    expect(partial.failed.find(item => item.code === 'MISSING_FEATURES')?.message).toContain('user.orders（订单列表）')
    expect(partial.failed.find(item => item.code === 'MISSING_FEATURES')?.message).not.toContain('user.login（登录）')
  })

  it('不传 requiredFeatures 时保持旧行为，不会凭空要求功能模块', () => {
    const report = validatePrototypeHtml(GOOD, REQ)
    expect(report.failed.map(item => item.code)).not.toContain('MISSING_FEATURES')
    expect(report.passed).not.toContain('required-features')
  })
})

describe('STUB_PLACEHOLDER_DETECTED 空壳占位', () => {
  it('可见正文出现占位词时拦截并点名', () => {
    for (const word of ['敬请期待', '功能开发中', '暂未实现', 'TODO', 'coming soon']) {
      const withStub = GOOD.replace('记住登录状态', word)
      const issue = validatePrototypeHtml(withStub, REQ).failed.find(item => item.code === 'STUB_PLACEHOLDER_DETECTED')
      expect(issue?.message).toContain(word)
    }
  })

  it('模块片段（分片脚本）里的占位同样拦截，正常脚本不误伤', () => {
    const stubScript = GOOD.replace('</body>', "<script>var tip = '功能开发中'</script></body>")
    expect(validatePrototypeHtml(stubScript, REQ).failed.map(item => item.code)).toContain('STUB_PLACEHOLDER_DETECTED')

    const realScript = GOOD.replace('</body>', "<script>document.addEventListener('click', function () {})</script></body>")
    expect(validatePrototypeHtml(realScript, REQ).failed.map(item => item.code)).not.toContain('STUB_PLACEHOLDER_DETECTED')
    expect(validatePrototypeHtml(GOOD, REQ).passed).toContain('no-stub-placeholder')
  })
})

describe('hasFeatureModule 模块声明形态', () => {
  it('setAttribute、dataset.feature、别名索引赋值与对象字面量函数属性都算声明，点号 id 按字面量匹配', () => {
    expect(hasFeatureModule(
      "<script>el.setAttribute('data-feature', 'user.login')</script>",
      'user.login',
    )).toBe(true)
    expect(hasFeatureModule(
      '<script>el.dataset.feature = "user.login"</script>',
      'user.login',
    )).toBe(true)
    expect(hasFeatureModule(
      "<script>var M = window.__lcoderModules; M['user.login'] = function () { return 'x' }</script>",
      'user.login',
    )).toBe(true)
    expect(hasFeatureModule(
      "<script>window.__lcoderModules = { 'user.login': async function () { return 'x' } }</script>",
      'user.login',
    )).toBe(true)
    expect(hasFeatureModule(
      "<script>window.__lcoderModules = { 'user.login': () => 'x' }</script>",
      'user.login',
    )).toBe(true)
    expect(hasFeatureModule(
      "<script>window.__lcoderModules = { 'admin.orders': (row) => row }</script>",
      'admin.orders',
    )).toBe(true)
  })

  it('普通文本提到 id、注释式片段或非函数属性都不放行', () => {
    expect(hasFeatureModule('本页包含 user.login 的表单', 'user.login')).toBe(false)
    expect(hasFeatureModule('// data-feature=user.login 待补', 'user.login')).toBe(false)
    expect(hasFeatureModule('<p>data-feature = "user.login"</p>', 'user.login')).toBe(false)
    expect(hasFeatureModule(
      "<script>window.__lcoderModules = { 'user.login': 1 }</script>",
      'user.login',
    )).toBe(false)
    expect(hasFeatureModule(
      "<script>var routes = { 'user.login': true }</script>",
      'user.login',
    )).toBe(false)
    // id 里的点不能被当成通配符：userXlogin 不算命中。
    expect(hasFeatureModule(
      "<script>el.setAttribute('data-feature', 'userXlogin')</script>",
      'user.login',
    )).toBe(false)
  })
})

describe('内联脚本按 type 分派校验', () => {
  /** 在合格原型尾部插入一段脚本块。 */
  const withScript = (openTag: string, body: string): string => GOOD.replace('</body>', `<script ${openTag}>${body}</script></body>`)

  it('合法 JSON、JSON-LD、importmap 与 speculationrules 按 JSON 校验并通过', () => {
    const html = GOOD.replace('</body>', '<script type="application/json">{"rows":[1,2]}</script>'
      + "<script TYPE='APPLICATION/LD+JSON'>{\"@context\":\"https://schema.org\"}</script>"
      + '<script type=importmap>{"imports":{"x":"/x.js"}}</script>'
      + '<script type="speculationrules">{"prerender":[{"source":"list","urls":["/a"]}]}</script>'
      + '</body>')
    const report = validatePrototypeHtml(html, REQ)
    expect(report.failed).toEqual([])
    expect(report.ok).toBe(true)
    expect(report.passed).toContain('json-script-valid')
  })

  it('损坏的 JSON 报 JSON_SCRIPT_SYNTAX_ERROR，并给出中文可读原因', () => {
    const report = validatePrototypeHtml(withScript('type="application/json"', '{"rows":[1,2}'), REQ)
    const issue = report.failed.find(item => item.code === 'JSON_SCRIPT_SYNTAX_ERROR')
    expect(issue).toBeDefined()
    expect(issue?.message).toContain('JSON')
    expect(issue?.message).toContain('语法错误')
    expect(report.ok).toBe(false)

    const brokenImportmap = validatePrototypeHtml(withScript("TYPE='IMPORTMAP'", '{"imports":{}}}'), REQ)
    expect(brokenImportmap.failed.map(item => item.code)).toContain('JSON_SCRIPT_SYNTAX_ERROR')
  })

  it('非执行块（text/plain、text/template）跳过 JS 语法与危险调用检查', () => {
    const textPlain = validatePrototypeHtml(withScript('type="text/plain"', 'function broken( {'), REQ)
    expect(textPlain.failed.map(item => item.code)).not.toContain('SCRIPT_SYNTAX_ERROR')
    expect(textPlain.ok).toBe(true)

    const template = validatePrototypeHtml(withScript("type='text/template'", '<div>{{ broken( }}</div>'), REQ)
    expect(template.failed.map(item => item.code)).not.toContain('SCRIPT_SYNTAX_ERROR')
    expect(template.ok).toBe(true)

    // text/plain 不会执行，里面的 fetch 也不该按网络请求拦截。
    const innocent = validatePrototypeHtml(withScript('type="text/plain"', 'fetch("/api/x")'), REQ)
    expect(innocent.failed.map(item => item.code)).not.toContain('UNSAFE_MARKUP')
    expect(innocent.ok).toBe(true)
  })

  it('可执行 JS 与 module 行为不变：合法放行、语法错误仍报 SCRIPT_SYNTAX_ERROR', () => {
    for (const openTag of ['type="text/javascript"', "TYPE='TEXT/JAVASCRIPT'", 'type=application/javascript']) {
      expect(validatePrototypeHtml(withScript(openTag, 'const answer = 1;'), REQ).ok).toBe(true)
      expect(validatePrototypeHtml(withScript(openTag, 'function broken( {'), REQ).failed.map(item => item.code))
        .toContain('SCRIPT_SYNTAX_ERROR')
    }
    expect(validatePrototypeHtml(withScript('type=module', 'const answer = 1;'), REQ).ok).toBe(true)
    expect(validatePrototypeHtml(withScript('type="module"', 'function broken( {'), REQ).failed.map(item => item.code))
      .toContain('SCRIPT_SYNTAX_ERROR')
  })
})
