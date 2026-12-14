/**
 * 手机真机预览的 HTML 改写纯函数。
 *
 * 只做字符串变换：补 viewport-fit=cover、拆掉桌面画布工具条与手机外框、
 * 把多页画布改成单页铺满。热更新脚本由调用方注入，这一层不持有服务状态。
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

/** 一次改写的选项。 */
export interface DeviceHtmlOptions {
  /** 注入文档末尾的热更新脚本片段。 */
  readonly syncScript: string
  /** 仅当前页模式预选的页面标识。 */
  readonly pageId?: string | undefined
}

/**
 * 把桌面画布 HTML 改写成真机可直接访问的文档。
 * @param rawHtml - 桌面画布使用的原型 HTML。
 * @param options - 热更新脚本与可选的预选页面。
 * @returns 注入视口、覆盖样式与脚本后的 HTML。
 */
export function applyMobileDeviceShell(rawHtml: string, options: DeviceHtmlOptions): string {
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
  if (/<\/body\s*>/iu.test(html)) return html.replace(/<\/body\s*>/iu, () => `${options.syncScript}</body>`)
  return `${html}${options.syncScript}`
}

/**
 * 局域网预览的文档：套真机外壳并注入 SSE 监听。
 * @param rawHtml - 桌面画布 HTML。
 * @param token - 本轮局域网访问令牌。
 * @param pageId - 仅当前页模式要预选的页面标识。
 * @returns 可直接交给手机的 HTML。
 */
export function buildMobileDeviceHtml(rawHtml: string, token: string, pageId?: string): string {
  const syncScript = `<script>
(function () {
  var source = new EventSource('/p/${token}/events');
  source.addEventListener('update', function () {
    // reload 天然保留当前 URL 的 hash 与 ?page= 参数，切页位置不丢。
    location.reload();
  });
})();
</script>`
  return applyMobileDeviceShell(rawHtml, { syncScript, ...pageId === undefined ? {} : { pageId } })
}
