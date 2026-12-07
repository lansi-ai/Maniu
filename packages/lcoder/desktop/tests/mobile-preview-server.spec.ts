/** 手机扫码预览服务：网卡排序、白名单 HTTP、SSE 热同步与端口释放。 */
import { get as httpGet, type IncomingMessage } from 'node:http'
import { describe, expect, it } from 'vitest'
import { applyMobileDeviceShell } from '../src/mobile-preview-html.ts'
import {
  buildMobileDeviceHtml,
  classifyLanAddresses,
  createMobilePreviewServer,
  type LanNetworkInterface,
} from '../src/mobile-preview-server.ts'

const HTML = '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><p>hi</p></body></html>'

/** 标签被截断到字面量后残留的多余 `>`：它们会作为正文文本出现在手机页面顶部。 */
const RESIDUE = ['<head>>', '</head>>', '<body>>', '</body>>']

/**
 * 断言改写结果没有把原标签的 `>` 留成正文。
 * @param html - 改写后的 HTML。
 */
function expectNoTagResidue(html: string): void {
  for (const fragment of RESIDUE) expect(html).not.toContain(fragment)
}

/**
 * 读取一次 HTTP 响应正文。
 * @param url - 请求地址。
 * @returns 状态码、响应头与正文。
 */
async function fetchText(url: string): Promise<{ status: number; body: string; headers: IncomingMessage['headers'] }> {
  const response = await fetch(url)
  return { status: response.status, body: await response.text(), headers: Object.fromEntries(response.headers) }
}

/**
 * 建立一条 SSE 连接并把收到的数据帧收集起来。
 * @param url - SSE 地址。
 * @returns 响应对象、已收文本与关闭函数。
 */
async function openSse(url: string): Promise<{
  response: IncomingMessage
  frames: string
  close: () => void
}> {
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    const request = httpGet(url, resolve)
    request.once('error', reject)
  })
  let frames = ''
  response.setEncoding('utf8')
  response.on('data', (chunk: string) => { frames += chunk })
  return {
    response,
    get frames() { return frames },
    close: () => { response.destroy() },
  }
}

describe('classifyLanAddresses', () => {
  it('过滤回环、IPv6 与虚拟网卡，只返回真实可访问的物理网卡', () => {
    const items: LanNetworkInterface[] = [
      { name: 'lo', address: '127.0.0.1', family: 'IPv4', internal: true },
      { name: '以太网', address: '192.168.110.36', family: 'IPv4', internal: false },
      { name: 'vEthernet (Default Switch)', address: '172.19.192.1', family: 'IPv4', internal: false },
      { name: 'VMware VMnet8', address: '192.168.137.1', family: 'IPv4', internal: false },
      { name: 'Meta (198.18.0.1)', address: '198.18.0.1', family: 'IPv4', internal: false },
    ]
    const result = classifyLanAddresses(items)
    expect(result.map(item => `${item.name} · ${item.address}`)).toEqual(['以太网 · 192.168.110.36'])
    expect(result[0]?.recommended).toBe(true)
  })

  it('多块物理网卡按 Wi-Fi 在前排序，只推荐第一块', () => {
    const items: LanNetworkInterface[] = [
      { name: '以太网', address: '10.0.0.24', family: 'IPv4', internal: false },
      { name: 'WLAN', address: '192.168.31.108', family: 'IPv4', internal: false },
      { name: 'WLAN', address: 'fe80::1', family: 'IPv6', internal: false },
    ]
    const result = classifyLanAddresses(items)
    expect(result.map(item => `${item.name} · ${item.address}`)).toEqual(['WLAN · 192.168.31.108', '以太网 · 10.0.0.24'])
    expect(result.map(item => item.recommended)).toEqual([true, false])
  })

  it('全是虚拟网卡时才兜底返回虚拟网卡，且不标推荐', () => {
    const items: LanNetworkInterface[] = [
      { name: 'vEthernet (WSL)', address: '172.24.16.1', family: 'IPv4', internal: false },
      { name: 'Tailscale', address: '100.96.1.2', family: 'IPv4', internal: false },
    ]
    const result = classifyLanAddresses(items)
    expect(result).toHaveLength(2)
    expect(result.every(item => item.virtual && !item.recommended)).toBe(true)
  })
})

describe('buildMobileDeviceHtml', () => {
  it('补全 viewport 并注入 SSE 脚本', () => {
    const html = buildMobileDeviceHtml(HTML, 'abc123', 'tpl-page-3')
    expect(html).toContain('width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover')
    expect(html).toContain("new EventSource('/p/abc123/events')")
    expect(html).toContain('data-active-page="tpl-page-3"')
    expectNoTagResidue(html)
  })

  it('多页画布文档切成单页全屏', () => {
    const canvas = '<html><head></head><body data-canvas-layout="canvas"><div class="lcoder-inf-stage"><div class="lcoder-phone"></div></div></body></html>'
    const html = buildMobileDeviceHtml(canvas, 'abc123')
    expect(html).toContain('data-canvas-layout="single"')
    expect(html).toContain('.lcoder-inf-grid')
    expectNoTagResidue(html)
  })
})

describe('applyMobileDeviceShell', () => {
  it('head/body 带属性时不吞属性，也不残留多余的 >', () => {
    const raw = '<!doctype html><html><head lang="zh"><title>t</title></head><body class="page"><p>hi</p></body></html>'
    const html = applyMobileDeviceShell(raw, { syncScript: '<script>/* sync */</script>' })
    expect(html).toContain('<head lang="zh">\n<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover">')
    expect(html).toContain('<body class="page">')
    expect(html).toContain('<script>/* sync */</script></body>')
    expectNoTagResidue(html)
  })

  it('画布文档补 data 属性时保留 body 原有属性', () => {
    const raw = '<html><head lang="zh"></head><body class="page"><div class="lcoder-inf-stage"></div></body></html>'
    const html = applyMobileDeviceShell(raw, { syncScript: '<script>/* sync */</script>', pageId: 'tpl-page-2' })
    expect(html).toContain('data-canvas-layout="single"')
    expect(html).toContain('data-active-page="tpl-page-2"')
    expect(html).toContain('class="page"')
    expect(html).toContain('<style>')
    expectNoTagResidue(html)
  })
})

describe('createMobilePreviewServer', () => {
  it('只放行令牌页面与 SSE，其余返回 404', async () => {
    const server = createMobilePreviewServer()
    const state = await server.start(HTML)
    expect(state.running).toBe(true)
    expect(state.port).toBeGreaterThan(0)
    expect(state.token).toHaveLength(12)
    const base = `http://127.0.0.1:${String(state.port)}`
    try {
      const wrong = await fetchText(`${base}/p/wrongtoken`)
      expect(wrong.status).toBe(404)
      const page = await fetchText(`${base}/p/${state.token}`)
      expect(page.status).toBe(200)
      expect(page.body).toContain('viewport-fit=cover')
      expect(page.body).toContain(`/p/${state.token}/events`)
      expect(page.headers['content-type']).toContain('text/html')
      expect(page.headers['cache-control']).toBe('no-store')
      expect(page.headers['x-content-type-options']).toBe('nosniff')
      const missing = await fetchText(`${base}/`)
      expect(missing.status).toBe(404)
    } finally {
      server.stop()
    }
  })

  it('SSE 连接计数、热更新、断开和 stop 释放端口', async () => {
    const server = createMobilePreviewServer()
    const state = await server.start(HTML)
    const base = `http://127.0.0.1:${String(state.port)}`
    const sse = await openSse(`${base}/p/${state.token}/events`)
    // 等 connect 帧被主进程写完并反映到状态里。
    await new Promise<void>((resolve) => { setTimeout(resolve, 30) })
    expect(server.getState().connectedCount).toBe(1)
    server.updateHtml('<html><body>changed</body></html>')
    await new Promise<void>((resolve) => { setTimeout(resolve, 30) })
    expect(sse.frames).toContain('event: update')
    expect(sse.frames).toContain('"version":2')
    expect(server.getState().version).toBe(2)
    sse.close()
    await new Promise<void>((resolve) => { setTimeout(resolve, 30) })
    expect(server.getState().connectedCount).toBe(0)
    server.stop()
    expect(server.getState().running).toBe(false)
    expect(server.getState().token).toBeNull()
    await expect(fetchText(`${base}/p/${state.token}`)).rejects.toThrow()
  })
})
