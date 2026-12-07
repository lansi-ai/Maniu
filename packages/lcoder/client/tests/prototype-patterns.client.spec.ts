// @vitest-environment jsdom
/** 页面母版：10 套元数据、按端清单与实时换肤预览 HTML。 */
import { describe, expect, it } from 'vitest'

import { translate, type Translate } from '../src/locale.ts'
import { DEFAULT_PROTOTYPE_LIBRARY, SHARED_SPECIMEN_BASE_CSS } from '../src/prototype/libraries.ts'
import {
  buildPatternPreviewHtml,
  DESKTOP_PAGE_PATTERNS,
  isPagePatternId,
  MOBILE_PAGE_PATTERNS,
  pagePatternsOf,
  PROTOTYPE_PAGE_PATTERNS,
} from '../src/prototype/patterns.ts'

const zh: Translate = (key, params) => translate('zh', key, params)
const en: Translate = (key, params) => translate('en', key, params)

describe('页面母版清单', () => {
  it('共 10 套，手机 6 套、桌面 4 套，id 唯一且为蓝图允许的形态', () => {
    expect(MOBILE_PAGE_PATTERNS.map(pattern => pattern.id)).toEqual([
      'mobile.home',
      'mobile.card-grid',
      'mobile.record-list',
      'mobile.profile-grid',
      'mobile.detail',
      'mobile.form-step',
    ])
    expect(DESKTOP_PAGE_PATTERNS.map(pattern => pattern.id)).toEqual([
      'desktop.dashboard',
      'desktop.crud-table',
      'desktop.master-detail',
      'desktop.settings',
    ])
    expect(PROTOTYPE_PAGE_PATTERNS).toHaveLength(10)
    expect(new Set(PROTOTYPE_PAGE_PATTERNS.map(pattern => pattern.id)).size).toBe(10)
    for (const pattern of PROTOTYPE_PAGE_PATTERNS) {
      expect(pattern.id).toMatch(/^[a-z0-9._-]+$/u)
      expect(isPagePatternId(pattern.id)).toBe(true)
      expect(pagePatternsOf(pattern.device)).toContain(pattern)
      const nameKey = pattern.nameKey
      const descriptionKey = pattern.descriptionKey
      expect(nameKey).toBeDefined()
      expect(descriptionKey).toBeDefined()
      if (nameKey === undefined || descriptionKey === undefined) continue
      expect(zh(nameKey)).not.toBe(nameKey)
      expect(zh(descriptionKey)).not.toBe(descriptionKey)
      expect(en(nameKey)).not.toBe(nameKey)
      expect(en(descriptionKey)).not.toBe(descriptionKey)
    }
    expect(pagePatternsOf('tablet')).toEqual([])
    expect(isPagePatternId('unknown.pattern')).toBe(false)
  })
})

describe('母版实时换肤预览', () => {
  it('注入令牌、共享积木与宿主弹窗脚本，零外链且不出现 undefined', () => {
    for (const pattern of PROTOTYPE_PAGE_PATTERNS) {
      const html = buildPatternPreviewHtml(DEFAULT_PROTOTYPE_LIBRARY, pattern.id, 'dark', zh)
      expect(html).toContain(DEFAULT_PROTOTYPE_LIBRARY.tokensCss)
      expect(html).toContain(SHARED_SPECIMEN_BASE_CSS)
      expect(html).toContain(DEFAULT_PROTOTYPE_LIBRARY.baseCss)
      expect(html).toContain('data-theme="dark"')
      expect(html).toContain('window.__lcoderOpenSheet')
      expect(html).toContain('window.__lcoderOpenModal')
      expect(html).not.toContain('undefined')
      expect(html).not.toMatch(/https?:\/\//iu)
    }
  })

  it('手机端使用 390px 预览中的积木与底部导航，卡片宫格可唤起底部弹窗', () => {
    const html = buildPatternPreviewHtml(DEFAULT_PROTOTYPE_LIBRARY, 'mobile.card-grid', 'light', zh)
    expect(html).toContain('preview-mobile')
    expect(html).toContain('preview-tabbar')
    expect(html).toContain('ui-card-grid-2')
    expect(html).toContain('ui-media-card')
    expect(html).toContain('data-open-sheet')
    expect(html).toContain('lcoder-overlay-panel')

    const profile = buildPatternPreviewHtml(DEFAULT_PROTOTYPE_LIBRARY, 'mobile.profile-grid', 'light', zh)
    expect(profile).toContain('ui-icon-grid')
    expect(profile).toContain('ui-icon-tile')
    expect(profile).toContain('ui-setting-list')
    expect(profile).toContain('data-open-sheet')
    expect(profile).toContain(translate('zh', 'protoPattern.mobile.profileGrid.name'))
  })

  it('移动端滚动容器隐藏滚动条，避免右侧多出透明槽宽', () => {
    const html = buildPatternPreviewHtml(DEFAULT_PROTOTYPE_LIBRARY, 'mobile.home', 'light', zh)
    const rule = html.match(/\.preview-mobile-body \{[^}]*/u)?.[0] ?? ''
    expect(rule).toContain('scrollbar-width: none')
    expect(html).toContain('.preview-mobile-body::-webkit-scrollbar { display: none; }')
    expect(html).toContain('.preview-mobile-body > * { flex-shrink: 0; }')
  })

  it('桌面端输出宽屏骨架与居中弹窗入口', () => {
    for (const pattern of DESKTOP_PAGE_PATTERNS) {
      const html = buildPatternPreviewHtml(DEFAULT_PROTOTYPE_LIBRARY, pattern.id, 'light', zh)
      expect(html).toContain('preview-desktop')
      expect(html).toContain('preview-side')
      expect(html).toContain('preview-content')
      expect(html).toContain('data-open-modal')
    }
    const crud = buildPatternPreviewHtml(DEFAULT_PROTOTYPE_LIBRARY, 'desktop.crud-table', 'light', zh)
    expect(crud).toContain('ui-table')
    expect(crud).toContain('preview-toolbar')
  })

  it('未知母版退回首套手机母版，英文文案同样可选', () => {
    const html = buildPatternPreviewHtml(DEFAULT_PROTOTYPE_LIBRARY, 'unknown.pattern', 'light', en)
    expect(html).toContain(translate('en', 'protoPattern.mobile.home.name'))
    expect(html).toContain(translate('en', 'protoPattern.sheet.primary'))
    expect(html).toContain('preview-mobile')
  })
})
