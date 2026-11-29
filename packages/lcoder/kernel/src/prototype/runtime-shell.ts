/**
 * 原型运行时外壳与双端装配。
 *
 * 外壳是宿主统一注入的一段样式与一段脚本：`[hidden]` 强制隐藏、横向不溢出、
 * 4px 细滚动条、嵌入态隐藏 `data-lcoder-standalone-only` 元素，并处理
 * `set-theme`、`switch-portal` 两条固定消息与 `window.__lcoderToast` 提示。
 * 生成单端或双端原型时都由这里注入，界面不再依赖模型手写消息监听与悬浮切换条。
 *
 * 脚本还带运行期自检探针：首屏记下脚本错误，收到 `lcoder-run-audit` 时检查
 * undefined/NaN 文本、横向溢出、窄屏表格竖排挤压、主题与端切换，并把结构化结果回传给父窗口。
 * 探针只在收到消息时执行，正常浏览没有轮询或定时开销。
 *
 * 分片装配（`assemblePortalModules`）把端外壳与各分片脚本按顺序内联成一份自包含单端 HTML；
 * 大项目按功能蓝图分片生成时，先由它得到单端，再走双端装配。
 *
 * 双端装配把两份独立生成的单端 HTML 合成一份自包含文件：CSS 逐条加
 * `.portal-user` / `.portal-admin` 作用域，body 节点包进对应端容器，
 * 每端脚本各包一层 IIFE。整个过程只做文本改写，不执行、不联网，
 * 产物仍是可过离线 CSP 与 `validatePrototypeHtml` 的单文件。
 */
/** 注入标记；HTML 里出现它即视为已注入。 */
const SHELL_MARKER = 'data-lcoder-runtime-shell'

/** 端容器选择器；装配与作用域前缀共用。 */
const PORTAL_SCOPES = { user: '.portal-user', admin: '.portal-admin' } as const

/** 一段端产物参与装配的三部分内容。 */
interface PortalParts {
  readonly styles: string
  readonly body: string
  readonly scripts: readonly string[]
  readonly title: string | undefined
}

const RUNTIME_SHELL_STYLE = `<style ${SHELL_MARKER}="true">
[hidden] { display: none !important; }
html, body { overflow-x: hidden; }
html { scrollbar-width: thin; scrollbar-color: transparent transparent; }
::-webkit-scrollbar { width: 4px; height: 4px; }
::-webkit-scrollbar-track { background: transparent; }
::-webkit-scrollbar-thumb { background: transparent; border-radius: 999px; }
html:hover::-webkit-scrollbar-thumb, body:hover::-webkit-scrollbar-thumb,
body:focus-within::-webkit-scrollbar-thumb, html.lcoder-scrolling::-webkit-scrollbar-thumb { background: rgba(128, 128, 128, 0.38); }
body.lcoder-embedded [data-lcoder-standalone-only] { display: none !important; }
.lcoder-toast {
  position: fixed; left: 50%; bottom: 32px; z-index: 2147483000;
  max-width: min(360px, calc(100vw - 32px)); padding: 10px 16px;
  border-radius: 999px; background: rgba(17, 24, 39, 0.92); color: #ffffff;
  font: 500 13px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif;
  box-shadow: 0 12px 32px rgba(15, 23, 42, 0.28);
  opacity: 0; pointer-events: none; transform: translate(-50%, 8px);
  transition: opacity 0.18s ease, transform 0.18s ease;
}
.lcoder-toast.lcoder-toast-visible { opacity: 1; transform: translate(-50%, 0); }
</style>`

const RUNTIME_SHELL_SCRIPT = `<script ${SHELL_MARKER}="true">
(function () {
  var root = document.documentElement
  var runtimeErrors = []
  window.__lcoderRuntimeErrors = runtimeErrors
  function recordRuntimeError(message, stack) {
    if (runtimeErrors.length >= 20) return
    var detail = String(message || '未知错误') + '\\n' + String(stack || '')
    for (var index = 0; index < runtimeErrors.length; index += 1) {
      if (runtimeErrors[index].detail === detail) return
    }
    runtimeErrors.push({ message: String(message || '未知错误'), stack: String(stack || ''), detail: detail })
  }
  window.addEventListener('error', function (event) {
    var message = event && event.message ? event.message : '脚本错误'
    var stack = event && event.error && event.error.stack ? event.error.stack : ''
    recordRuntimeError(message, stack)
  })
  window.addEventListener('unhandledrejection', function (event) {
    var reason = event ? event.reason : null
    var message = reason && reason.message ? reason.message : String(reason || '未处理的异步错误')
    var stack = reason && reason.stack ? reason.stack : ''
    recordRuntimeError(message, stack)
  })
  function portalNode(name) {
    return document.getElementById('portal-' + name)
  }
  function togglePortal(element, visible) {
    if (!element) return
    element.hidden = !visible
    if (element.style.display === 'none') element.style.removeProperty('display')
  }
  function auditSelector(element) {
    var tag = element.tagName ? String(element.tagName).toLowerCase() : 'div'
    if (element.id) return tag + '#' + element.id
    var className = typeof element.className === 'string' ? element.className.trim().split(/\\s+/)[0] : ''
    var safe = className ? className.replace(/[^A-Za-z0-9_-]/g, '') : ''
    return safe === '' ? tag : tag + '.' + safe
  }
  function runRuntimeAudit() {
    var issues = []
    for (var errorIndex = 0; errorIndex < runtimeErrors.length; errorIndex += 1) {
      var failure = runtimeErrors[errorIndex]
      issues.push({
        kind: 'js-error',
        message: '页面脚本报错：' + failure.message,
        detail: failure.stack ? failure.stack.slice(0, 400) : failure.message
      })
    }
    var undefinedHits = 0
    function scanText(text) {
      if (undefinedHits >= 3 || typeof text !== 'string' || text === '') return
      var pattern = /\\bundefined\\b|\\bNaN\\b/g
      var match
      while (undefinedHits < 3 && (match = pattern.exec(text)) !== null) {
        var start = Math.max(0, match.index - 30)
        var end = Math.min(text.length, match.index + match[0].length + 30)
        issues.push({
          kind: 'undefined-text',
          message: '页面文本出现 ' + match[0],
          context: text.slice(start, end).replace(/\\s+/g, ' ').trim()
        })
        undefinedHits += 1
      }
    }
    var bodyText = function () {
      if (document.body === null || document.body === undefined) return ''
      // innerText 只在已渲染时可信；iframe 尚未布局时它会退化成 textContent，把脚本源码误当正文。
      if (document.body.getClientRects().length === 0) return ''
      return typeof document.body.innerText === 'string' ? document.body.innerText : ''
    }
    var user = portalNode('user') || null
    var admin = portalNode('admin') || null
    if (user !== null && admin !== null) {
      var userShown = !user.hidden
      var adminShown = !admin.hidden
      togglePortal(user, true)
      togglePortal(admin, false)
      scanText(bodyText())
      togglePortal(user, false)
      togglePortal(admin, true)
      scanText(bodyText())
      togglePortal(user, userShown)
      togglePortal(admin, adminShown)
    } else {
      scanText(bodyText())
    }
    var viewport = root && typeof root.clientWidth === 'number' ? root.clientWidth : 0
    var widest = root && typeof root.scrollWidth === 'number' ? root.scrollWidth : 0
    if (document.body && typeof document.body.scrollWidth === 'number' && document.body.scrollWidth > widest) {
      // 运行时外壳给 html 与 body 设了 overflow-x: hidden，documentElement.scrollWidth 会退化成视口宽；
      // body.scrollWidth 仍能反映被裁切的真实内容宽度。
      widest = document.body.scrollWidth
    }
    if (viewport > 0 && widest > viewport + 2) {
      var selector = ''
      var widestRight = viewport
      var nodes = document.querySelectorAll ? document.querySelectorAll('*') : []
      for (var nodeIndex = 0; nodeIndex < nodes.length; nodeIndex += 1) {
        var node = nodes[nodeIndex]
        if (node === root || node === document.body) continue
        var rect = node.getBoundingClientRect ? node.getBoundingClientRect() : null
        if (rect === null || rect.width <= 0 || rect.height <= 0) continue
        // 屏外辅助节点（left: -9999px 之类）不算横向溢出。
        if (rect.left < viewport && rect.right > widestRight) {
          widestRight = rect.right
          selector = auditSelector(node)
        }
      }
      issues.push({
        kind: 'overflow',
        message: '页面宽度存在横向溢出（超出 ' + (widest - viewport) + ' 像素）',
        selector: selector,
        delta: widest - viewport
      })
    }
    // 窄列竖排挤压：窄屏表格把列宽压到几十像素后，中文被渲染成一字一行，可读性完全丧失。
    // 只检查实际占位的 td/th，最多上报 2 条；正常卡片布局没有表格单元格，天然不触发。
    var squishedCells = document.querySelectorAll ? document.querySelectorAll('td, th') : []
    var squishedCount = 0
    for (var cellIndex = 0; cellIndex < squishedCells.length && squishedCount < 2; cellIndex += 1) {
      var cell = squishedCells[cellIndex]
      var cellRect = cell.getBoundingClientRect ? cell.getBoundingClientRect() : null
      if (cellRect === null || cellRect.width <= 0 || cellRect.height <= 0) continue
      var cellText = typeof cell.innerText === 'string' ? cell.innerText.trim() : ''
      if (cellText.length < 4) continue
      if (cellRect.width >= 48 || !(cellRect.height > cellRect.width * 2.2)) continue
      issues.push({
        kind: 'squished-table',
        message: '窄屏表格列被严重挤压成竖排文字（宽 ' + Math.round(cellRect.width) + 'px）',
        selector: auditSelector(cell),
        context: cellText.slice(0, 24)
      })
      squishedCount += 1
    }
    var previousTheme = root && typeof root.getAttribute === 'function' ? root.getAttribute('data-theme') : null
    if (root) {
      try {
        root.setAttribute('data-theme', 'dark')
        if (root.getAttribute('data-theme') !== 'dark') {
          issues.push({ kind: 'theme', message: '暗夜主题切换没有生效' })
        }
      } finally {
        if (previousTheme === null) {
          if (typeof root.removeAttribute === 'function') root.removeAttribute('data-theme')
        } else {
          root.setAttribute('data-theme', previousTheme)
        }
      }
    }
    if (user !== null && admin !== null) {
      var userHidden = user.hidden
      var adminHidden = admin.hidden
      togglePortal(user, false)
      togglePortal(admin, true)
      var adminSwitched = user.hidden === true && admin.hidden === false
      togglePortal(user, true)
      togglePortal(admin, false)
      var userSwitched = user.hidden === false && admin.hidden === true
      togglePortal(user, !userHidden)
      togglePortal(admin, !adminHidden)
      if (!adminSwitched || !userSwitched) {
        issues.push({ kind: 'portal', message: '用户端与管理端切换没有生效' })
      }
    }
    return issues
  }
  function respondAudit(auditId) {
    var issues
    try {
      issues = runRuntimeAudit()
    } catch (cause) {
      issues = [{
        kind: 'js-error',
        message: '运行检查本身出错：' + String(cause && cause.message ? cause.message : cause)
      }]
    }
    var receiver = window.parent || window
    if (receiver && typeof receiver.postMessage === 'function') {
      receiver.postMessage({
        type: 'lcoder-audit-result',
        auditId: auditId,
        ok: issues.length === 0,
        issues: issues
      }, '*')
    }
  }
  function awaitLayoutAndAudit(auditId, attempt) {
    // 宿主在 iframe onLoad 后立即发起自检，此时首屏可能还没完成布局；等布局就绪再扫描，避免漏报正文问题。
    var body = document.body
    var rendered = body !== null && body !== undefined
      && (typeof body.getClientRects !== 'function' || body.getClientRects().length > 0)
      && root !== null && typeof root.clientWidth === 'number' && root.clientWidth > 0
    if (!rendered && attempt < 30) {
      window.setTimeout(function () { awaitLayoutAndAudit(auditId, attempt + 1) }, 100)
      return
    }
    respondAudit(auditId)
  }
  if (window.self !== window.top) {
    if (document.body !== null) document.body.classList.add('lcoder-embedded')
  }
  window.addEventListener('message', function (event) {
    var data = event.data
    if (data === null || typeof data !== 'object') return
    if (data.type === 'set-theme') {
      root.setAttribute('data-theme', data.theme === 'dark' ? 'dark' : 'light')
      return
    }
    if (data.type === 'switch-portal') {
      var wanted = data.portal === 'admin' ? 'admin' : 'user'
      togglePortal(portalNode('user'), wanted === 'user')
      togglePortal(portalNode('admin'), wanted === 'admin')
      return
    }
    if (data.type === 'lcoder-run-audit' && typeof data.auditId === 'string' && data.auditId !== '') {
      awaitLayoutAndAudit(data.auditId, 0)
    }
  })
  var toastNode = null
  var toastTimer = 0
  window.__lcoderToast = function (text) {
    if (document.body === null || typeof text !== 'string' || text.trim() === '') return
    if (toastNode === null) {
      toastNode = document.createElement('div')
      toastNode.className = 'lcoder-toast'
      document.body.appendChild(toastNode)
    }
    toastNode.textContent = text
    toastNode.classList.add('lcoder-toast-visible')
    window.clearTimeout(toastTimer)
    toastTimer = window.setTimeout(function () {
      toastNode.classList.remove('lcoder-toast-visible')
    }, 2400)
  }
  var scrollTimer = 0
  window.addEventListener('scroll', function () {
    root.classList.add('lcoder-scrolling')
    window.clearTimeout(scrollTimer)
    scrollTimer = window.setTimeout(function () {
      root.classList.remove('lcoder-scrolling')
    }, 700)
  }, { passive: true })
})()
</script>`

/**
 * 在闭合标签前插入一段内容。
 * @param html - 目标 HTML。
 * @param tag - 闭合标签名。
 * @param block - 待插入内容。
 * @returns 插入后的 HTML；没有该闭合标签时返回 undefined。
 */
function insertBeforeClosingTag(html: string, tag: string, block: string): string | undefined {
  const match = new RegExp(`</${tag}\\s*>`, 'i').exec(html)
  if (match === null) return undefined
  return html.slice(0, match.index) + block + html.slice(match.index)
}

/**
 * 在开标签后插入一段内容。
 * @param html - 目标 HTML。
 * @param tag - 开标签名。
 * @param block - 待插入内容。
 * @returns 插入后的 HTML；没有该开标签时返回 undefined。
 */
function insertAfterOpeningTag(html: string, tag: string, block: string): string | undefined {
  const match = new RegExp(`<${tag}\\b[^>]*>`, 'i').exec(html)
  if (match === null) return undefined
  const at = match.index + match[0].length
  return html.slice(0, at) + block + html.slice(at)
}

/**
 * 注入统一的运行时外壳；已注入过的 HTML 原样返回。
 *
 * 样式优先落在 `</head>` 前，脚本落在 `</body>` 前；缺少这两个闭合标签时
 * 退到 `<body>` 开标签后与 `</html>` 前，HTML 片段仍保持结构完整。
 * @param html - 完整单文件 HTML。
 * @returns 带外壳的 HTML；已含注入标记时与入参相同。
 */
export function injectPrototypeRuntimeShell(html: string): string {
  if (html.includes(SHELL_MARKER)) return html

  const withStyle = insertBeforeClosingTag(html, 'head', `\n${RUNTIME_SHELL_STYLE}\n`)
    ?? insertAfterOpeningTag(html, 'body', `\n${RUNTIME_SHELL_STYLE}\n`)
    ?? insertAfterOpeningTag(html, 'html', `\n${RUNTIME_SHELL_STYLE}\n`)
    ?? `${RUNTIME_SHELL_STYLE}\n${html}`

  return insertBeforeClosingTag(withStyle, 'body', `\n${RUNTIME_SHELL_SCRIPT}\n`)
    ?? insertBeforeClosingTag(withStyle, 'html', `\n${RUNTIME_SHELL_SCRIPT}\n`)
    ?? `${withStyle}\n${RUNTIME_SHELL_SCRIPT}`
}

/**
 * 去掉 CSS 注释，避免注释正文被当作选择器。
 * @param css - 原始 CSS。
 * @returns 不含注释的 CSS。
 */
function withoutCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

/**
 * 找到与左花括号配对的右花括号。
 * @param css - CSS 文本。
 * @param open - 左花括号下标。
 * @returns 右花括号下标；不配对时返回末尾。
 */
function matchingBrace(css: string, open: number): number {
  let depth = 0
  for (let index = open; index < css.length; index += 1) {
    if (css[index] === '{') depth += 1
    if (css[index] === '}') {
      depth -= 1
      if (depth === 0) return index
    }
  }
  return css.length - 1
}

/**
 * 把一条选择器限定到端容器内：根选择器映射到容器本身，暗夜祖先限定保留在容器外。
 * @param selector - 单条选择器。
 * @param scope - 端容器选择器，如 `.portal-user`。
 * @returns 已限定的选择器。
 */
function scopedSelector(selector: string, scope: string): string {
  const compact = selector.replace(/\s+/g, ' ').trim()
  if (compact === '') return scope
  if (compact === '*') return `${scope}, ${scope} *`

  if (/^\[data-theme\b/i.test(compact)) {
    const match = /^(\[[^\]]*\])\s*([\s\S]*)$/.exec(compact)
    if (match !== null) {
      const [, attribute = '', rest = ''] = match
      return rest.trim() === '' ? `${attribute} ${scope}` : `${attribute} ${scope} ${rest.trim()}`
    }
  }

  let rest = compact
  let hadRoot = false
  let compound: string | undefined
  for (;;) {
    const match = /^(?::root|html|body)(?=$|\s|[>+~.#:\[])/.exec(rest)
    if (match === null) break
    hadRoot = true
    const after = rest.slice(match[0].length)
    if (after === '') {
      rest = ''
      break
    }
    if (after.startsWith(' ')) {
      rest = after.slice(1)
      continue
    }
    if (/^[>+~]/.test(after)) {
      rest = after
      break
    }
    compound = `${scope}${after}`
    break
  }
  if (compound !== undefined) return compound
  if (!hadRoot) return `${scope} ${compact}`
  return rest === '' ? scope : `${scope} ${rest}`
}

/**
 * 把逗号分隔的选择器列表逐条限定到端容器。
 * @param prelude - 规则前导，可能含多个选择器。
 * @param scope - 端容器选择器。
 * @returns 已限定的选择器列表。
 */
function scopedSelectorList(prelude: string, scope: string): string {
  return prelude
    .split(',')
    .map(part => part.trim())
    .filter(part => part !== '')
    .map(part => scopedSelector(part, scope))
    .join(', ')
}

/**
 * 给一套端 CSS 的每个选择器加端容器前缀。
 *
 * `@media`、`@supports`、`@layer` 递归处理；`@keyframes`、`@font-face`
 * 等自带作用域的规则原样保留。
 * @param css - 一份端 HTML 的全部内联样式。
 * @param scope - 端容器选择器。
 * @returns 已限定的 CSS。
 */
function scopePortalCss(css: string, scope: string): string {
  const source = withoutCssComments(css)
  const output: string[] = []
  let index = 0
  while (index < source.length) {
    const open = source.indexOf('{', index)
    if (open === -1) {
      const tail = source.slice(index).trim()
      if (tail !== '') output.push(tail)
      break
    }
    const prelude = source.slice(index, open).trim()
    const close = matchingBrace(source, open)
    const body = source.slice(open + 1, close)
    if (prelude.startsWith('@media') || prelude.startsWith('@supports') || prelude.startsWith('@layer')) {
      output.push(`${prelude} {${scopePortalCss(body, scope)}}`)
    } else if (prelude.startsWith('@')) {
      output.push(`${prelude} {${body}}`)
    } else if (prelude !== '') {
      output.push(`${scopedSelectorList(prelude, scope)} {${body}}`)
    }
    index = close + 1
  }
  return output.join('\n')
}

/**
 * 取全部内联 `<style>` 的正文。
 * @param html - 一份端 HTML。
 * @returns 拼接后的样式正文。
 */
function inlineStyles(html: string): string {
  return [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)]
    .map(match => match[1] ?? '')
    .join('\n')
}

/**
 * 取全部非空内联 `<script>` 的正文。
 * @param html - 一份端 HTML。
 * @returns 脚本正文，按文档顺序。
 */
function inlineScripts(html: string): string[] {
  return [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)]
    .map(match => match[1] ?? '')
    .filter(body => body.trim() !== '')
}

/**
 * 取一份端 HTML 的 body 内部节点，去掉已提取的样式与脚本块。
 * @param html - 一份端 HTML。
 * @returns 可直接放进端容器的节点 HTML。
 */
function bodyInner(html: string): string {
  const match = /<body\b[^>]*>([\s\S]*?)<\/body\s*>/i.exec(html)
  if (match !== null) return match[1] ?? ''
  return html
    .replace(/<!doctype[^>]*>/gi, '')
    .replace(/<head\b[^>]*>[\s\S]*?<\/head\s*>/gi, '')
    .replace(/<\/?html\b[^>]*>/gi, '')
    .replace(/<\/?body\b[^>]*>/gi, '')
}

/**
 * 取页面标题文本。
 * @param html - 一份端 HTML。
 * @returns 标题文本；没有 `<title>` 时返回 undefined。
 */
function pageTitle(html: string): string | undefined {
  const match = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(html)
  const title = match?.[1]?.replace(/<[^>]*>/g, ' ').trim() ?? ''
  if (title === '') return undefined
  return title
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

/**
 * 抽出装配需要的三部分内容，并去掉 body 里已单独处理的样式与脚本。
 * @param html - 一份端 HTML。
 * @returns 样式、body 节点、脚本与标题。
 */
function portalParts(html: string): PortalParts {
  return {
    styles: inlineStyles(html),
    body: bodyInner(html)
      .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, '')
      .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, ''),
    scripts: inlineScripts(html),
    title: pageTitle(html),
  }
}

/**
 * 把一段端的脚本收进一个 IIFE，避免两端同名变量或函数相互覆盖。
 * @param scripts - 该端全部脚本正文。
 * @returns 包好的 `<script>` 标签；没有脚本时返回 undefined。
 */
function wrappedScripts(scripts: readonly string[]): string | undefined {
  const body = scripts
    .map(script => script.trim())
    .filter(script => script !== '')
    .join('\n\n')
  if (body === '') return undefined
  return `<script>\n(function () {\n${body}\n})()\n</script>`
}

/**
 * 一个待内联进端外壳的分片脚本。
 */
export interface PortalModuleChunk {
  /** 分片编号，用作 `data-lcoder-chunk` 标记与脚本定位。 */
  readonly id: string
  /** 分片脚本正文；运行后向 `window.__lcoderModules` 注册本片模块。 */
  readonly content: string
}

/** 分片编号允许的形态；只用于拼 `data-lcoder-chunk` 属性，不接受引号或尖括号。 */
const PORTAL_CHUNK_ID = /^[A-Za-z0-9_-]{1,40}$/

/**
 * 把各分片脚本内联进端外壳，产出一份完全自包含的单端 HTML。
 *
 * 脚本按传入顺序追加到 `</body>` 前（没有 body 时退到 `</html>` 前），
 * 每片带 `data-lcoder-chunk` 标记。正文里出现的 `</script` 会转义成 `<\/script`，
 * 避免字符串常量提前闭合脚本块。产物没有外链、没有 iframe，可直接注入运行时外壳。
 * @param shellHtml - 该端外壳 HTML，只含导航、视图容器与路由骨架。
 * @param chunks - 已按分片顺序排列的脚本。
 * @returns 内联了全部分片的单端 HTML。
 * @throws 分片编号含非法字符。
 */
export function assemblePortalModules(
  shellHtml: string,
  chunks: readonly PortalModuleChunk[],
): string {
  if (chunks.length === 0) return shellHtml
  const blocks = chunks.map((chunk) => {
    if (!PORTAL_CHUNK_ID.test(chunk.id)) {
      throw new Error(`assemblePortalModules：分片编号「${chunk.id}」不合法`)
    }
    const content = chunk.content.replace(/<\/script/gi, '<\\/script')
    return `<script data-lcoder-chunk="${chunk.id}">\n${content}\n</script>`
  })
  const block = blocks.join('\n')
  return insertBeforeClosingTag(shellHtml, 'body', `\n${block}\n`)
    ?? insertBeforeClosingTag(shellHtml, 'html', `\n${block}\n`)
    ?? `${shellHtml}\n${block}`
}

/**
 * 端内视图容器与全局命名空间的隔离规则。
 * @param body - 端 body 片段。
 * @param portal - 端名。
 * @returns 视图容器带端后缀、路由按端改名的 body。
 */
function isolatePortalBody(body: string, portal: 'user' | 'admin'): string {
  const viewId = `app-view-${portal}`
  return body
    .replace(/id=(["'])app-view\1/gi, `id="${viewId}" data-app-view="${portal}"`)
    .replace(/\b__lcoderRoute\b/gu, portal === 'user' ? '__lcoderRouteUser' : '__lcoderRouteAdmin')
}

/**
 * 端内脚本的隔离规则：视图查询按端改 ID、模块表只补空、路由按端改名。
 * @param scripts - 该端全部脚本正文。
 * @param portal - 端名。
 * @returns 已隔离的脚本正文。
 */
function isolatePortalScripts(scripts: readonly string[], portal: 'user' | 'admin'): readonly string[] {
  const viewId = `app-view-${portal}`
  const route = portal === 'user' ? '__lcoderRouteUser' : '__lcoderRouteAdmin'
  return scripts.map(script => script
    .replace(/getElementById\(\s*(['"])app-view\1\s*\)/gu, `getElementById('${viewId}')`)
    .replace(/querySelector\(\s*(['"])#app-view\1\s*\)/gu, `querySelector('#${viewId}')`)
    .replace(/window\.__lcoderModules\s*=\s*\{\s*\}/gu, 'window.__lcoderModules = window.__lcoderModules || {}')
    .replace(/window\.__lcoderStore\s*=\s*\{/gu, 'window.__lcoderStore = window.__lcoderStore || {')
    .replace(/\b__lcoderRoute\b/gu, route))
}

/**
 * 把两份独立生成的单端 HTML 装配成一份自包含双端文件。
 *
 * 用户端容器在前且默认可见，管理端带 `hidden`；指示器由 `switch-portal`
 * 消息切换。装配完成后统一注入运行时外壳，因此结果本身即可直接预览。
 * 装配层还会兜底改写视图容器 ID、模块表与端内路由，避免两端互相覆盖。
 * @param userHtml - 用户端 HTML。
 * @param adminHtml - 管理端 HTML。
 * @returns 自包含双端 HTML。
 */
export function assembleDualPortalHtml(userHtml: string, adminHtml: string): string {
  const user = portalParts(userHtml)
  const admin = portalParts(adminHtml)
  const userBody = isolatePortalBody(user.body, 'user')
  const adminBody = isolatePortalBody(admin.body, 'admin')
  const userScripts = isolatePortalScripts(user.scripts, 'user')
  const adminScripts = isolatePortalScripts(admin.scripts, 'admin')
  const title = user.title ?? admin.title ?? '原型'
  const blocks: string[] = [
    '<!doctype html>',
    '<html lang="zh-CN" data-theme="light">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${title}</title>`,
  ]
  if (user.styles.trim() !== '') blocks.push(`<style>\n${scopePortalCss(user.styles, PORTAL_SCOPES.user)}\n</style>`)
  if (admin.styles.trim() !== '') blocks.push(`<style>\n${scopePortalCss(admin.styles, PORTAL_SCOPES.admin)}\n</style>`)
  blocks.push('</head>', '<body>')
  blocks.push(`<div id="portal-user" class="portal-user">${userBody}</div>`)
  blocks.push(`<div id="portal-admin" class="portal-admin" hidden>${adminBody}</div>`)
  const userScript = wrappedScripts(userScripts)
  if (userScript !== undefined) blocks.push(userScript)
  const adminScript = wrappedScripts(adminScripts)
  if (adminScript !== undefined) blocks.push(adminScript)
  blocks.push('</body>', '</html>')
  return injectPrototypeRuntimeShell(blocks.join('\n'))
}
