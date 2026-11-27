/**
 * 原型 HTML 的双端标识检测。
 *
 * 判定口径只看 `id` / `class` / `className` 属性值里的独立 token：
 * `id="portal-user"`、`class="portal-user portal-user--active"` 视为用户端存在，
 * 而 `portal-user-note`、`data-portal="portal-user"` 或正文里出现该字样都不算。
 * 纯字符串函数，不依赖 DOM，便于单测与在渲染前判定顶栏形态。
 */

/** 一份原型 HTML 里检测到的端。 */
export interface PrototypeHtmlPortals {
  readonly user: boolean
  readonly admin: boolean
}

const MARKER_ATTRIBUTE = /\b(?:id|class|className)\s*=\s*(["'])([^"']*)\1/gi

function hasMarkerToken(html: string, portal: 'user' | 'admin'): boolean {
  const token = `portal-${portal}`
  for (const match of html.matchAll(MARKER_ATTRIBUTE)) {
    const value = match[2] ?? ''
    if (value.split(/\s+/).includes(token)) return true
  }
  const unquoted = new RegExp(`\\b(?:id|class|className)\\s*=\\s*${token}(?=[\\s>])`, 'i')
  return unquoted.test(html)
}

/**
 * 检测原型 HTML 是否包含用户端与管理端视图。
 * @param html - 当前展示的原型 HTML；空串表示没有原型。
 * @returns 两端各自的标识存在性。
 */
export function detectHtmlPortals(html: string): PrototypeHtmlPortals {
  return {
    user: hasMarkerToken(html, 'user'),
    admin: hasMarkerToken(html, 'admin'),
  }
}
