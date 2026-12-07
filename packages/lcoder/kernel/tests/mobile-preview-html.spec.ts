/**
 * 手机预览 HTML 改写的字符串行为：视口补齐、画布拆框、脚本注入与云端轮询基线。
 *
 * 全部是纯函数断言；这里不启动局域网或云端服务，也不访问网络。
 */
import { describe, expect, it } from 'vitest'
import { applyMobileDeviceShell, cloudSyncScript } from '../src/cloud/mobile-preview-html.ts'

const VIEWPORT = 'width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover'

const SYNC_SCRIPT = '<script>/* sync */</script>'

/** 标签被截断到字面量后残留的多余 `>`：它们会作为正文文本出现在手机页面顶部。 */
const RESIDUE = ['<head>>', '</head>>', '<body>>', '</body>>']

/**
 * 断言改写结果没有把原标签的 `>` 留成正文。
 * @param html - `applyMobileDeviceShell` 的输出。
 */
function expectNoTagResidue(html: string): void {
  for (const fragment of RESIDUE) expect(html).not.toContain(fragment)
}

describe('applyMobileDeviceShell', () => {
  it('补 viewport 时保留 head 属性，且不残留多余的 >', () => {
    const raw = '<!doctype html><html><head lang="zh"><title>t</title></head><body class="page"><p>hi</p></body></html>'
    const html = applyMobileDeviceShell(raw, { syncScript: SYNC_SCRIPT })
    expect(html).toContain(`<head lang="zh">\n<meta name="viewport" content="${VIEWPORT}">`)
    expect(html).toContain('<body class="page">')
    expect(html).toContain(`${SYNC_SCRIPT}</body>`)
    expectNoTagResidue(html)
  })

  it('画布文档补 data 属性时保留 body 原有属性与 head 样式注入', () => {
    const raw = '<html><head lang="zh"></head><body class="page"><div class="lcoder-inf-stage"></div></body></html>'
    const html = applyMobileDeviceShell(raw, { syncScript: SYNC_SCRIPT, pageId: 'tpl-page-2' })
    expect(html).toContain('data-canvas-layout="single"')
    expect(html).toContain('data-active-page="tpl-page-2"')
    expect(html).toContain('class="page"')
    expect(html).toContain('<style>')
    expect(html).toContain(`${SYNC_SCRIPT}</body>`)
    expectNoTagResidue(html)
  })

  it('没有 head/body 的片段仍包成完整文档', () => {
    const html = applyMobileDeviceShell('<p>hi</p>', { syncScript: SYNC_SCRIPT })
    expect(html).toContain(`<meta name="viewport" content="${VIEWPORT}">`)
    expect(html).toContain(`${SYNC_SCRIPT}</body>`)
    expectNoTagResidue(html)
  })
})

describe('cloudSyncScript', () => {
  it('首次版本回包只记基线，reload 只发生在版本变大之后', () => {
    const script = cloudSyncScript()
    expect(script).toContain('var version = null')
    expect(script).not.toContain('version = 0')
    const baseline = script.indexOf('if (version === null)')
    const gate = script.indexOf('data.version > version')
    const reload = script.indexOf('location.reload()')
    expect(baseline).toBeGreaterThan(-1)
    expect(gate).toBeGreaterThan(baseline)
    expect(reload).toBeGreaterThan(gate)
  })
})
