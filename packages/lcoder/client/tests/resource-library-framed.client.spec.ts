// @vitest-environment jsdom
/**
 * 资源库嵌入画布：画框缩放比例、手机尺寸与 `framed: false` 的模板文档口径。
 */
import { describe, expect, it } from 'vitest'

import { translate, type Translate } from '../src/locale.ts'
import { patternFrameScale } from '../src/pages/scaled-pattern-frame.tsx'
import { resolvePrototypeLibrary } from '../src/prototype/libraries.ts'
import {
  buildTemplateStudioDocument,
  buildTemplateStudioHtml,
} from '../src/prototype/studio-entry.ts'
import { BUILTIN_PROTOTYPE_TEMPLATES } from '../src/prototype/templates.ts'

const t: Translate = (key, params) => translate('zh', key, params)

function retailInput(): Parameters<typeof buildTemplateStudioHtml>[0] {
  const template = BUILTIN_PROTOTYPE_TEMPLATES[0]
  if (template === undefined) throw new Error('缺少内置零售模板')
  return {
    template,
    activePageIndex: 0,
    library: resolvePrototypeLibrary(template.libraryId),
    theme: 'light',
    t,
  }
}

describe('等比画框缩放', () => {
  it('宽度或高度任一放不下时取更小的比例', () => {
    expect(patternFrameScale(1280, 635, 390, 844)).toBeCloseTo(635 / 844, 4)
    expect(patternFrameScale(766, 635, 390, 844)).toBeCloseTo(635 / 844, 4)
    expect(patternFrameScale(195, 0, 390, 844)).toBe(0.5)
    expect(patternFrameScale(780, 844, 390, 844)).toBe(1)
  })

  it('未布局或低于下限时按 1 / 0.5 收敛', () => {
    expect(patternFrameScale(0, 0, 390, 844)).toBe(1)
    expect(patternFrameScale(120, 200, 1280, 800)).toBe(0.5)
    expect(patternFrameScale(430, 466, 430, 932)).toBe(0.5)
  })
})

describe('模板画布文档', () => {
  it('framed: false 去掉灰底留白与手机外描边，并保留宿主切页协议', () => {
    const framed = buildTemplateStudioHtml({ ...retailInput(), framed: true })
    const embedded = buildTemplateStudioHtml({ ...retailInput(), framed: false })

    expect(framed).toContain('border: 8px solid #18181b')
    expect(framed).toContain('.lcoder-canvas-mobile {')
    expect(framed).not.toContain('.lcoder-canvas-mobile { min-height: 100vh; padding: 0;')

    // 嵌入模式在基础样式之后覆写：手机壳与桌面外框都交给宿主画框。
    expect(embedded).toContain('.lcoder-phone {')
    expect(embedded).toContain('border: 0; border-radius: 0; box-shadow: none;')
    expect(embedded.indexOf('.lcoder-canvas-mobile { min-height: 100vh; padding: 0;'))
      .toBeGreaterThan(embedded.indexOf('border: 8px solid #18181b'))
    expect(embedded).toContain('lcoder-template-page-changed')
    expect(embedded).toContain('window.parent === window')
    // 宿主已有的消息通道不被破坏：切页、主题与主色仍按原协议命中。
    expect(embedded).toContain("data.type === 'lcoder-switch-page'")
  })

  it('轻量构造器同时给出 HTML 与按文档顺序排列的 pageId', () => {
    const input = retailInput()
    const document = buildTemplateStudioDocument(input)
    const pageCount = input.template.pages.length

    expect(document.pages).toHaveLength(pageCount)
    expect(document.pages[0]).toMatchObject({ pageId: 'tpl-page-1', portal: 'mobile' })
    expect(document.pages.at(-1)?.pageId).toBe(`tpl-page-${String(pageCount)}`)
    expect(document.pages.at(-1)?.portal).toBe('desktop')
    for (const page of document.pages) {
      expect(document.html).toContain(`data-tpl-page-id="${page.pageId}"`)
    }
    expect(document.html).toBe(buildTemplateStudioHtml(input))
  })
})
