/** Studio 全栏图标 Tooltip 的 CSS 防回归：不被按钮裁切，方向按锚点校正，右侧保持向下右对齐。 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

const STUDIO_CSS = resolve(process.cwd(), 'packages/lcoder/client/src/prototype-studio/studio.css')

/** 取选择器所在规则的声明块；同名选择器取最后一次出现（覆盖规则在后）。 */
function declarationBlock(css: string, selector: string): string {
  const start = css.lastIndexOf(selector)
  expect(start).toBeGreaterThanOrEqual(0)
  return css.slice(start, css.indexOf('}', start))
}

describe('Studio 图标 Tooltip', () => {
  const css = readFileSync(STUDIO_CSS, 'utf8')

  it('五个 data-tip 按钮放开 overflow，气泡不再被 HeroUI .button 裁切', () => {
    const button = declarationBlock(css, '.studio-icon-button[data-tip],')
    expect(button).toContain('position: relative')
    expect(button).toContain('overflow: visible')
  })

  it('图标按钮与调色板保持向下右对齐', () => {
    const tip = declarationBlock(css, '.studio-icon-button[data-tip]:hover::after,')
    expect(tip).toContain('top: calc(100% + 6px)')
    expect(tip).toContain('right: 0')
  })

  it('标题编辑向左展开，附图按钮改为向上左对齐', () => {
    const title = declarationBlock(css, '.studio-title-edit[data-tip]:hover::after,')
    expect(title).toContain('left: 0')
    expect(title).toContain('right: auto')

    const attach = declarationBlock(css, '.studio-attach-image[data-tip]:hover::after,')
    expect(attach).toContain('top: auto')
    expect(attach).toContain('bottom: calc(100% + 6px)')
    expect(attach).toContain('left: 0')
    expect(attach).toContain('right: auto')
  })
})
