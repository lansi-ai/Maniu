/**
 * 手机真机预览的 HTML 适配纯函数。
 *
 * 局域网服务与云端临时托管共用同一份改写：补 viewport-fit=cover、拆掉桌面画布
 * 工具条与手机外框、把多页画布改成单页铺满。热更新方式由调用方以脚本注入，
 * 这一层不认识 SSE 或云端轮询，也不持有任何状态。
 */

/** 真机必需的 viewport；`viewport-fit=cover` 让刘海屏内容铺到安全区外。 */
const DEVICE_VIEWPORT = 'width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover'

/** 真机覆盖样式：拆掉桌面画框，单页全屏铺满，保留页面内导航。 */
const DEVICE_OVERRIDE_CSS = `
html, body { width: 100% !important; height: 100% !important; margin: 0 !important; padding: 0 !important; overflow: auto !important; }
.lcoder-inf-stage, .lcoder-inf-world, .lcoder-inf-board, .lcoder-tpl-page { position: static !important; width: 100% !important; height: auto !important; min-height: 100vh !important; transform: none !important; overflow: visible !important; }
.lcoder-inf-grid, [data-lcoder-canvas-chrome], [data-lcoder-overlay-node], .lcoder-inf-board-head, .lcoder-inf-float, .lcoder-inf-toolbar { display: none !important; }
.lcoder-inf-frame, .lcoder-inf-scaler, .lcoder-canvas, .lcoder-canvas-mobile, .lcoder-canvas-desktop { display: block !important; width: 100% !important; height: auto !important; min-height: 100vh !important; transform: none !important; }
.lcoder-phone, .lcoder-desktop { width: 100% !important; height: auto !important; min-height: 100vh !important; max-width: none !important; border: 0 !important; border-radius: 0 !important; box-shadow: none !important; overflow: visible !important; }
.lcoder-phone-body, .lcoder-desktop-body { width: 100% !important; height: auto !important; min-height: 100vh !important; overflow: visible !important; }
`

/**
 * 补上或替换视口声明；没有 `head` 时按片段包一层完整文档。
 * @param html - 原始原型 HTML。
 * @returns 含完整 viewport 的 HTML。
 */
function withViewport(html: string): string {
  const meta = /<meta\s+name=["']viewport["'][^>]*>/iu
  if (meta.test(html)) {
    return html.replace(meta, `<meta name="viewport" content="${DEVICE_VIEWPORT}">`)
  }
  const head = /<head\b[^>]*>/iu
  if (head.test(html)) {
    return html.replace(head, tag => `${tag}\n<meta name="viewport" content="${DEVICE_VIEWPORT}">`)
  }
  return `<!doctype html><html><head><meta name="viewport" content="${DEVICE_VIEWPORT}"></head><body>${html}</body></html>`
}

/**
 * 把一段脚本插到文档末尾；没有 `body` 时直接拼接。
 * @param html - 已改写过的 HTML。
 * @param script - 含 `<script>` 标签的脚本片段。
 * @returns 注入脚本后的 HTML。
 */
function appendScript(html: string, script: string): string {
  if (/<\/body\s*>/iu.test(html)) return html.replace(/<\/body\s*>/iu, () => `${script}</body>`)
  return `${html}${script}`
}

/** 一次改写的选项。 */
export interface MobileDeviceShellOptions {
  /** 注入文档末尾的热更新脚本；局域网传 SSE 监听，云端传轮询脚本。 */
  readonly syncScript: string
  /** 仅当前页模式预选的页面标识；省略时由运行时 `?page=` 决定。 */
  readonly pageId?: string | undefined
}

/**
 * 把桌面画布 HTML 改写成真机可直接访问的文档。
 *
 * 多页模板的 `data-active-page` 与页内 `data-go-page` 导航保留；热更新只交给
 * `syncScript`，不与原型自身的脚本抢 DOM。
 * @param rawHtml - 桌面画布使用的原型 HTML。
 * @param options - 热更新脚本与可选的预选页面。
 * @returns 注入视口、覆盖样式与脚本后的 HTML。
 */
export function applyMobileDeviceShell(rawHtml: string, options: MobileDeviceShellOptions): string {
  let html = withViewport(rawHtml)
  const isCanvasDocument = /class=["'][^"']*\blcoder-inf-stage\b/iu.test(html)
    || /class=["'][^"']*\blcoder-phone\b/iu.test(html)
  if (isCanvasDocument) {
    if (/\bdata-canvas-layout=["'][^"']*["']/iu.test(html)) {
      html = html.replace(/(data-canvas-layout=["'])[^"']*(["'])/iu, (_m, before: string, after: string) => `${before}single${after}`)
    } else if (/<body\b/iu.test(html)) {
      html = html.replace(/<body\b([^>]*)>/iu, (_m, attrs: string) => `<body data-canvas-layout="single"${attrs}>`)
    }
    html = html.replace(/<\/head\s*>/iu, () => `<style>${DEVICE_OVERRIDE_CSS}</style></head>`)
  }
  if (options.pageId !== undefined && options.pageId !== '') {
    const page = options.pageId.replaceAll('"', '&quot;')
    if (/\bdata-active-page=["'][^"']*["']/iu.test(html)) {
      html = html.replace(
        /(data-active-page=["'])[^"']*(["'])/iu,
        (_m, before: string, after: string) => `${before}${page}${after}`,
      )
    } else if (/<body\b/iu.test(html)) {
      html = html.replace(/<body\b([^>]*)>/iu, (_m, attrs: string) => `<body data-active-page="${page}"${attrs}>`)
    }
  }
  return appendScript(html, options.syncScript)
}

/**
 * 云端 `/p/{id}` 的轻量轮询脚本；版本递增即整页重载，隐藏标签页时暂停，404 停止。
 *
 * 预览 id 从当前路径读取，因此同一份 HTML 可以用任意短链打开。
 * @returns 可直接注入文档末尾的 `<script>` 片段。
 */
export function cloudSyncScript(): string {
  return `<script>
(function () {
  var page = new URLSearchParams(location.search).get('page');
  if (page) {
    var active = document.querySelector('[data-active-page]');
    if (active) active.setAttribute('data-active-page', page);
  }
  var id = location.pathname.split('/')[2];
  var version = null;
  var timer = setInterval(function () {
    if (document.hidden) return;
    fetch('/p/' + id + '/version', { cache: 'no-store' }).then(function (res) {
      if (res.status === 404) { clearInterval(timer); return null; }
      return res.ok ? res.json() : null;
    }).then(function (data) {
      if (!data || typeof data.version !== 'number') return;
      // 首次回包只记录基线：页面本来就是该版本渲染的，重载会形成 3 秒死循环。
      if (version === null) { version = data.version; return; }
      if (data.version > version) {
        version = data.version;
        location.reload();
      }
    }).catch(function () {});
  }, 3000);
})();
</script>`
}
