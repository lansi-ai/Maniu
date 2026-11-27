/** 原型 HTML 的双端标识检测：只认 id/class 里的独立 token。 */
import { describe, expect, it } from 'vitest'

import { detectHtmlPortals } from '../src/prototype/portals.ts'

describe('detectHtmlPortals', () => {
  it('同时含用户端与管理端视图时两端都为 true', () => {
    expect(detectHtmlPortals(
      '<div id="portal-user" class="portal-user">A</div><div id="portal-admin" class="portal-admin">B</div>',
    )).toEqual({ user: true, admin: true })
  })

  it('只含 id="portal-user" 时判定为仅用户端', () => {
    expect(detectHtmlPortals('<main><section id="portal-user">用户端</section></main>'))
      .toEqual({ user: true, admin: false })
  })

  it('只含 class 列表里的 portal-admin token 时判定为仅管理端', () => {
    expect(detectHtmlPortals('<div class="shell portal-admin shell--wide">管理端</div>'))
      .toEqual({ user: false, admin: true })
  })

  it('历史老原型没有端标识时两端都为 false', () => {
    expect(detectHtmlPortals('<!doctype html><html><body><nav>导航</nav><h1>旧原型</h1></body></html>'))
      .toEqual({ user: false, admin: false })
    expect(detectHtmlPortals('')).toEqual({ user: false, admin: false })
  })

  it('相似但不独立的字符串不会被误判', () => {
    const html = [
      '<div id="portal-user-note" class="ds-portal-user portal-user-note">说明</div>',
      '<div data-portal="portal-user">属性值不算</div>',
      '<p>正文里提到 portal-user 与 portal-admin 也不算</p>',
      "<div id='portal-admin-panel'>面板</div>",
    ].join('')
    expect(detectHtmlPortals(html)).toEqual({ user: false, admin: false })
  })

  it('支持无引号属性值与 className 写法', () => {
    expect(detectHtmlPortals('<div className="portal-user" id="portal-admin">双端</div>'))
      .toEqual({ user: true, admin: true })
    expect(detectHtmlPortals('<div id=portal-user>用户端</div>'))
      .toEqual({ user: true, admin: false })
  })
})
