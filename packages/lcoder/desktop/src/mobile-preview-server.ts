/**
 * 手机扫码真机预览的局域网 HTTP + SSE 服务。
 *
 * 主进程持有唯一实例；页面只是原型 HTML 的只读投影，手机端不能写文件、不能访问宿主。
 */

import { randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { networkInterfaces } from 'node:os'
import type { LanAddressOption, MobilePreviewState } from './contract.ts'

export type { LanAddressOption, MobilePreviewState } from './contract.ts'

/** 可被分类的网卡条目；与 `os.networkInterfaces()` 的 IPv4 项结构兼容。 */
export interface LanNetworkInterface {
  readonly address: string
  readonly family: string | number
  readonly internal: boolean
  readonly name?: string
  readonly friendlyName?: string
}

/** 虚拟网卡识别：WSL、Docker、VPN 与 loopback 等通常连不上真机。 */
const VIRTUAL_NIC = /vethernet|wsl|hyper-v|vmware|vmnet|virtualbox|vbox|docker|tailscale|zerotier|loopback/iu

/** 隧道与代理虚拟网卡识别：Clash、WireGuard、TUN/TAP 等。 */
const TUNNEL_NIC = /meta|clash|mihomo|sing-box|tun|tap|utun|wg\d*|wireguard/iu

/** RFC 2544 基准测试保留段，手机不会路由到这些地址。 */
const BENCHMARK_ADDRESS = /^198\.(?:18|19)\./u

/** 四档排序权重；同档内按名称与地址排序，结果稳定。 */
const WIFI_NIC = /wi-?fi|wlan|wireless|802\.11/iu
const ETHERNET_NIC = /ethernet|\beth\b|lan|en[0-9]+$/iu

/**
 * 给一次网卡分类出排序档位；数字越小越靠前。
 * @param name - 网卡名称。
 * @param virtual - 是否为虚拟网卡。
 * @returns 从 Wi-Fi 到虚拟网卡的档位。
 */
function rankOf(name: string, virtual: boolean): number {
  if (virtual) return 3
  if (WIFI_NIC.test(name)) return 0
  if (ETHERNET_NIC.test(name)) return 1
  return 2
}

/**
 * 过滤并排序可用于局域网预览的 IPv4 地址。
 *
 * 存在物理网卡时只返回物理网卡，避免用户误选 WSL/VPN 地址导致手机扫码打不开；
 * 第一块物理网卡标为推荐，全部为虚拟网卡时才返回虚拟网卡且不标推荐。
 * @param interfaces - `os.networkInterfaces()` 摊平后的网卡条目。
 * @returns 排序后的可选项；全部虚拟时没有推荐项。
 */
export function classifyLanAddresses(
  interfaces: readonly LanNetworkInterface[],
): readonly LanAddressOption[] {
  const candidates: { readonly option: LanAddressOption; readonly rank: number }[] = []
  for (const item of interfaces) {
    if (item.internal) continue
    if (item.family !== 'IPv4' && item.family !== 4) continue
    if (!/^\d{1,3}(?:\.\d{1,3}){3}$/u.test(item.address)) continue
    const name = (item.name ?? item.friendlyName ?? '').trim()
    const virtual = VIRTUAL_NIC.test(name) || TUNNEL_NIC.test(name) || BENCHMARK_ADDRESS.test(item.address)
    const kind = name === '' ? 'LAN' : name
    candidates.push({
      option: { address: item.address, name: kind, recommended: false, virtual },
      rank: rankOf(name, virtual),
    })
  }
  candidates.sort((left, right) => (
    left.rank - right.rank
    || left.option.name.localeCompare(right.option.name)
    || left.option.address.localeCompare(right.option.address)
  ))
  const physical = candidates.filter(candidate => !candidate.option.virtual)
  const visible = physical.length > 0 ? physical : candidates
  const recommended = visible.find(candidate => !candidate.option.virtual)
  if (recommended !== undefined) {
    const index = visible.indexOf(recommended)
    visible[index] = { ...recommended, option: { ...recommended.option, recommended: true } }
  }
  return visible.map(candidate => candidate.option)
}

/** 把全部网卡摊平成分类函数需要的形状，保留系统报告的网卡名称。 */
function hostLanAddresses(): readonly LanAddressOption[] {
  const byName = networkInterfaces()
  return classifyLanAddresses(Object.entries(byName).flatMap(([name, items]) => (items ?? []).map(item => ({ ...item, name }))))
}

/**
 * 补上真机预览必需的 viewport 声明。
 * @param html - 原始原型 HTML。
 * @returns 含完整 viewport 的 HTML。
 */
function withViewport(html: string): string {
  const content = 'width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover'
  const meta = /<meta\s+name=["']viewport["'][^>]*>/iu
  if (meta.test(html)) {
    return html.replace(meta, `<meta name="viewport" content="${content}">`)
  }
  if (/<head\b/iu.test(html)) {
    return html.replace(/<head\b/iu, () => `<head>\n<meta name="viewport" content="${content}">`)
  }
  return `<!doctype html><html><head><meta name="viewport" content="${content}"></head><body>${html}</body></html>`
}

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
 * 为手机端改写出可直接访问的文档。
 *
 * 多页模板保留 `data-active-page` 与页内 `data-go-page` 导航；SSE 只负责通知刷新，
 * 不改页面内容，避免和原型自身的脚本抢 DOM。
 * @param rawHtml - 桌面画布使用的原型 HTML。
 * @param token - 本轮局域网访问令牌。
 * @param pageId - 仅当前页模式下要预选的页面标识。
 * @returns 注入覆盖样式与 SSE 监听后的 HTML。
 */
export function buildMobileDeviceHtml(rawHtml: string, token: string, pageId?: string): string {
  let html = withViewport(rawHtml)
  const isCanvasDocument = /class=["'][^"']*\blcoder-inf-stage\b/iu.test(html)
    || /class=["'][^"']*\blcoder-phone\b/iu.test(html)
  if (isCanvasDocument) {
    if (/\bdata-canvas-layout=["'][^"']*["']/iu.test(html)) {
      html = html.replace(/(data-canvas-layout=["'])[^"']*(["'])/iu, (_m, before: string, after: string) => `${before}single${after}`)
    } else if (/<body\b/iu.test(html)) {
      html = html.replace(/<body\b/iu, () => '<body data-canvas-layout="single"')
    }
    html = html.replace(/<\/head\b/iu, () => `<style>${DEVICE_OVERRIDE_CSS}</style></head>`)
  }
  if (pageId !== undefined && pageId !== '') {
    if (/\bdata-active-page=["'][^"']*["']/iu.test(html)) {
      html = html.replace(
        /(data-active-page=["'])[^"']*(["'])/iu,
        (_m, before: string, after: string) => `${before}${pageId.replaceAll('"', '&quot;')}${after}`,
      )
    } else if (/<body\b/iu.test(html)) {
      html = html.replace(/<body\b/iu, () => `<body data-active-page="${pageId.replaceAll('"', '&quot;')}"`)
    }
  }
  const script = `<script>
(function () {
  var source = new EventSource('/p/${token}/events');
  source.addEventListener('update', function () {
    // reload 天然保留当前 URL 的 hash 与 ?page= 参数，切页位置不丢。
    location.reload();
  });
})();
</script>`
  if (/<\/body\b/iu.test(html)) return html.replace(/<\/body\b/iu, () => `${script}</body>`)
  return `${html}${script}`
}

/** 空闲状态：每次新建服务都从零开始。 */
function idleState(): MobilePreviewState {
  return { running: false, port: null, token: null, addresses: [], connectedCount: 0, version: 0 }
}

/** 手机预览服务的只读句柄；订阅返回取消函数。 */
export interface MobilePreviewServer {
  /** 绑定随机端口生成令牌；已运行时只更新 HTML。 */
  start(html: string): Promise<MobilePreviewState>
  /** 替换内存 HTML 并通知所有在线手机刷新。 */
  updateHtml(html: string): void
  /** 断开所有设备、释放端口并清空令牌。 */
  stop(): void
  /** 当前状态快照。 */
  getState(): MobilePreviewState
  /** 订阅状态变化；返回取消订阅函数。 */
  onState(listener: (state: MobilePreviewState) => void): () => void
}

/**
 * 建一个局域网预览服务；实例之间不共享端口、令牌或设备数。
 * @returns 服务句柄。
 */
export function createMobilePreviewServer(): MobilePreviewServer {
  let html = ''
  let state = idleState()
  let server: Server | undefined
  let ping: ReturnType<typeof setInterval> | undefined
  const clients = new Set<ServerResponse>()
  const listeners = new Set<(state: MobilePreviewState) => void>()

  /** 状态变化统一在这里发布，IPC 层只订阅一次。 */
  function publish(patch: Partial<MobilePreviewState>): void {
    state = { ...state, ...patch }
    for (const listener of listeners) listener(state)
  }

  /** 给一台手机推一次热更新通知。 */
  function broadcastUpdate(version: number): void {
    const frame = `event: update\ndata: ${JSON.stringify({ version })}\n\n`
    for (const client of clients) client.write(frame)
  }

  /**
   * 只服务两条白名单路径，其余一律 404。
   * @param request - HTTP 请求。
   * @param response - HTTP 响应。
   */
  function handle(request: IncomingMessage, response: ServerResponse): void {
    let url: URL
    try {
      url = new URL(request.url ?? '', 'http://localhost')
    } catch {
      response.writeHead(404).end()
      return
    }
    if (request.method !== 'GET' || state.token === null) {
      response.writeHead(404).end()
      return
    }
    const prefix = `/p/${state.token}`
    if (url.pathname === prefix) {
      const page = url.searchParams.get('page') ?? undefined
      const document = buildMobileDeviceHtml(html, state.token, page)
      response.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      })
      response.end(document)
      return
    }
    if (url.pathname === `${prefix}/events`) {
      response.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      })
      response.write(': connected\n\n')
      clients.add(response)
      publish({ connectedCount: clients.size })
      response.once('close', () => {
        if (!clients.delete(response)) return
        publish({ connectedCount: clients.size })
      })
      return
    }
    response.writeHead(404).end()
  }

  return {
    async start(nextHtml) {
      if (state.running) {
        html = nextHtml
        return state
      }
      html = nextHtml
      const token = randomBytes(9).toString('base64url')
      const instance = createServer(handle)
      await new Promise<void>((resolve, reject) => {
        instance.once('error', reject)
        instance.listen(0, '0.0.0.0', () => {
          instance.off('error', reject)
          resolve()
        })
      })
      const address = instance.address()
      server = instance
      ping = setInterval(() => {
        for (const client of clients) client.write(': ping\n\n')
      }, 25_000)
      publish({
        running: true,
        port: typeof address === 'object' && address !== null ? address.port : null,
        token,
        addresses: hostLanAddresses(),
        connectedCount: 0,
        version: 1,
      })
      return state
    },
    updateHtml(nextHtml) {
      html = nextHtml
      const version = state.version + 1
      publish({ version })
      broadcastUpdate(version)
    },
    stop() {
      if (ping !== undefined) {
        clearInterval(ping)
        ping = undefined
      }
      for (const client of clients) client.end()
      clients.clear()
      const closing = server
      server = undefined
      closing?.close()
      if (!state.running && state.token === null) return
      publish({ running: false, port: null, token: null, connectedCount: 0 })
    },
    getState() { return state },
    onState(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}

/** 主进程唯一实例：IPC 注册与退出清理共用同一份端口与令牌。 */
export const mobilePreviewServer: MobilePreviewServer = createMobilePreviewServer()
