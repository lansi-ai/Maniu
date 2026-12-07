/**
 * 三入口共用的手机扫码预览轻弹窗：入口只传 HTML 与当前页，状态和订阅都收在 store。
 *
 * 组件不引入 useEffect/useRef：桥绑定、登录态探测、云端上传与 AI 热同步都通过
 * useSyncExternalStore 的订阅回调驱动，跨窗状态只有一份权威源。
 */

import { createPortal } from 'react-dom'
import {
  useCallback, useMemo, useState, useSyncExternalStore,
  type CSSProperties, type JSX, type MouseEvent as ReactMouseEvent,
} from 'react'
import { Smartphone } from 'lucide-react'
import { toString } from 'qrcode'
import type { Translate } from '../locale.ts'
import { mobilePreviewBridge, type MobilePreviewBridge } from '../prototype-studio/bridge.ts'
import { defaultMobilePreviewStore, type MobilePreviewStoreState } from '../state/mobile-preview-store.ts'

/** 网卡下拉项的服务端展示字段。 */
type PreviewAddress = {
  readonly address: string
  readonly name: string
  readonly recommended: boolean
  readonly virtual: boolean
}

/** 紧凑入口按钮的属性。 */
export interface MobilePreviewButtonProps {
  readonly t: Translate
  /** 当前展示的原型 HTML；未加载时返回 null。 */
  readonly getHtml: () => string | null
  /** 仅当前页模式要预选的页面标识；有值时才显示范围切换。 */
  readonly currentPageId?: string | null
  /** 当前页的可读名称，只用于无障碍标签。 */
  readonly currentPageName?: string | null
  /** AI 每轮改完原型后变化的标识；变化时自动推送最新 HTML。 */
  readonly syncKey?: string | number
  /** 宿主桥；缺省从 `window.lcoder` 读取。 */
  readonly bridge?: MobilePreviewBridge
  /** 追加到触发按钮的类名，供同排图标按钮复用统一样式。 */
  readonly className?: string | undefined
}

/**
 * 订阅权威状态，并在订阅建立时绑定桥、开启当前模式、推送一次当前 HTML。
 * 订阅回调在 React 的提交阶段执行，不在渲染期写外部状态。
 */
function useBridgeStatus(
  bridge: MobilePreviewBridge | undefined,
  getHtml: () => string | null,
  syncKey: string | number | undefined,
): MobilePreviewStoreState {
  const subscribe = useCallback((notify: () => void): (() => void) => {
    const store = defaultMobilePreviewStore
    const offStore = store.subscribe(notify)
    const offBridge = bridge === undefined ? undefined : store.getState().bindBridge(bridge)
    const html = getHtml()
    void store.getState().ensureActive(html ?? '', syncKey)
    store.getState().syncHtml(html, syncKey)
    return () => {
      offBridge?.()
      offStore()
    }
  }, [bridge, getHtml, syncKey])
  const snapshot = useCallback(() => defaultMobilePreviewStore.getState(), [])
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}

/** 二维码 SVG 缓存；同一 URL 只编码一次，订阅者在新 SVG 到达时收到通知。 */
const qrCache = new Map<string, string>()
const qrPending = new Set<string>()
const qrFailed = new Set<string>()
const qrListeners = new Set<() => void>()

/** 异步生成一张固定像素宽度的二维码并通知所有订阅者。 */
function requestQr(url: string): void {
  qrPending.add(url)
  qrFailed.delete(url)
  void toString(url, { type: 'svg', margin: 1, width: 168 })
    .then((svg) => {
      qrCache.set(url, svg)
      qrPending.delete(url)
      for (const listener of qrListeners) listener()
    })
    .catch(() => {
      qrPending.delete(url)
      qrFailed.add(url)
      for (const listener of qrListeners) listener()
    })
}

/**
 * 订阅指定 URL 的二维码 SVG；URL 变化时重新订阅。
 * @param url - 当前预览地址，空串表示服务未就绪。
 * @returns SVG 字符串；编码失败返回 null，等待或空地址返回空串。
 */
function useQrSvg(url: string): string | null {
  const subscribe = useCallback((notify: () => void): (() => void) => {
    qrListeners.add(notify)
    if (url !== '' && !qrCache.has(url) && !qrPending.has(url)) requestQr(url)
    return () => { qrListeners.delete(notify) }
  }, [url])
  const snapshot = useCallback(
    () => (qrFailed.has(url) ? null : qrCache.get(url) ?? ''),
    [url],
  )
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}

const entryStyle: CSSProperties = {
  position: 'relative',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  overflow: 'visible',
}
const buttonStyle: CSSProperties = {
  width: 28,
  height: 28,
  padding: 0,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
  overflow: 'visible',
}
const scrimStyle: CSSProperties = {
  position: 'fixed',
  inset: 0,
  zIndex: 80,
  background: 'transparent',
}
const popoverStyle: CSSProperties = {
  position: 'fixed',
  zIndex: 81,
  width: 328,
  maxHeight: 'calc(100vh - 24px)',
  padding: 16,
  borderRadius: 14,
  background: 'var(--surface, #ffffff)',
  border: '1px solid var(--border)',
  boxShadow: '0 18px 44px rgba(15, 23, 42, 0.18)',
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
  overflowY: 'auto',
}
const segmentGroupStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '1fr 1fr',
  gap: 4,
  background: 'var(--surface-secondary, var(--default))',
  padding: 3,
  borderRadius: 8,
}
const segmentButtonStyle: CSSProperties = {
  border: 0,
  borderRadius: 6,
  padding: '5px 8px',
  fontSize: 12,
  cursor: 'pointer',
}
const qrBoxStyle: CSSProperties = {
  width: 168,
  height: 168,
  display: 'block',
}
const qrPlaceholderStyle: CSSProperties = {
  width: '100%',
  height: '100%',
  display: 'grid',
  placeItems: 'center',
  padding: 10,
  borderRadius: 8,
  background: 'var(--surface-secondary, var(--default))',
  color: 'var(--muted)',
  fontSize: 12,
  textAlign: 'center',
  lineHeight: 1.5,
}
const mutedStyle: CSSProperties = { color: 'var(--muted)', fontSize: 11.5 }
const noticeStyle: CSSProperties = {
  color: 'var(--muted)',
  fontSize: 11.5,
  lineHeight: 1.5,
  background: 'var(--surface-secondary, var(--default))',
  borderRadius: 8,
  padding: '8px 10px',
  margin: 0,
}

/**
 * 顶栏紧凑 Smartphone 按钮与手机扫码预览轻弹窗。
 * @param props - 词典、HTML 读取器、当前页与可选宿主桥。
 */
export function MobilePreviewButton(props: MobilePreviewButtonProps): JSX.Element {
  const { t, getHtml, currentPageId, currentPageName, syncKey } = props
  const [open, setOpen] = useState(false)
  const [scope, setScope] = useState<'all' | 'current'>('all')
  const [selectedIp, setSelectedIp] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [popoverPosition, setPopoverPosition] = useState({ left: 12, top: 34 })
  const bridge = useMemo(() => props.bridge ?? mobilePreviewBridge(), [props.bridge])
  const status = useBridgeStatus(bridge, getHtml, syncKey)
  const addresses = status.state.addresses
  const inCloud = status.mode === 'cloud'
  const running = inCloud ? status.cloud !== null : status.state.running

  const address = selectedIp !== null && addresses.some((item: PreviewAddress) => item.address === selectedIp)
    ? selectedIp
    : addresses.find((item: PreviewAddress) => item.recommended)?.address ?? addresses[0]?.address ?? ''
  const pageQuery = scope === 'current' && currentPageId !== null && currentPageId !== undefined
    ? `?page=${encodeURIComponent(currentPageId)}`
    : ''
  const lanUrl = !inCloud && status.state.running && status.state.token !== null
    && status.state.port !== null && address !== ''
    ? `http://${address}:${String(status.state.port)}/p/${status.state.token}${pageQuery}`
    : ''
  const url = inCloud
    ? (status.cloud === null ? '' : `${status.cloud.url}${pageQuery}`)
    : lanUrl
  const qrSvg = useQrSvg(url)

  /** 按当前模式开启；未运行时才发请求，避免重复占用端口或重复建链。 */
  const startPreview = (): void => {
    const html = getHtml()
    if (html === null || html === '') return
    void defaultMobilePreviewStore.getState().ensureActive(html, syncKey)
  }

  /** 顶栏按钮：按触发按钮位置定位弹窗，首次点开时顺带开启服务。 */
  const togglePopover = (event: ReactMouseEvent<HTMLButtonElement>): void => {
    const next = !open
    if (next) {
      const rect = event.currentTarget.getBoundingClientRect()
      setPopoverPosition({
        left: Math.max(12, Math.min(rect.right - 328, window.innerWidth - 340)),
        top: Math.min(rect.bottom + 6, window.innerHeight - 12),
      })
      startPreview()
    }
    setOpen(next)
  }

  /** 复制当前短链；剪贴板不可用时只保留按钮反馈。 */
  const copyUrl = (): void => {
    if (url === '') return
    void navigator.clipboard?.writeText(url).catch(() => undefined)
    setCopied(true)
    setTimeout(() => { setCopied(false) }, 1200)
  }

  /** 有效期按云端回执换算；回执缺失时按默认 24 小时展示。 */
  const expiryHours = status.cloud === null ? 24 : (() => {
    const parsed = Date.parse(status.cloud.expiresAt)
    return Number.isFinite(parsed) ? Math.max(1, Math.ceil((parsed - Date.now()) / 3_600_000)) : 24
  })()
  const statusLabel = running ? t('mobilePreview.running') : t('mobilePreview.stopped')
  const title = currentPageName === null || currentPageName === undefined
    ? t('mobilePreview.title')
    : `${t('mobilePreview.title')} · ${currentPageName}`

  return (
    <span className="lcoder-mobile-preview" style={entryStyle}>
      <button
        type="button"
        className={`lcoder-mobile-preview-button ${props.className ?? ''}`.trim()}
        data-testid="mobile-preview-button"
        aria-label={title}
        data-tip={title}
        style={buttonStyle}
        onClick={togglePopover}
      >
        <Smartphone size={16} aria-hidden="true" />
        {running && (
          <span
            data-testid="mobile-preview-live-dot"
            aria-hidden="true"
            style={{
              position: 'absolute', top: 3, right: 3, width: 6, height: 6, borderRadius: 6,
              background: '#16a34a', boxShadow: '0 0 0 2px var(--surface, #ffffff)',
            }}
          />
        )}
      </button>
      {open && createPortal(
        <>
          <div className="lcoder-mobile-preview-scrim" data-testid="mobile-preview-scrim" style={scrimStyle} onClick={() => { setOpen(false) }} aria-hidden="true" />
          <div
            className="lcoder-mobile-preview-popover"
            data-testid="mobile-preview-popover"
            style={{ ...popoverStyle, left: popoverPosition.left, top: popoverPosition.top }}
            tabIndex={-1}
            autoFocus
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.stopPropagation()
                setOpen(false)
              }
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                <strong style={{ fontSize: 14 }}>{t('mobilePreview.title')}</strong>
                <span
                  data-testid="mobile-preview-status"
                  style={{
                    display: 'inline-flex', alignItems: 'center', gap: 5, padding: '2px 8px',
                    borderRadius: 999, fontSize: 11, fontWeight: 600,
                    background: running ? 'rgba(22, 163, 74, 0.12)' : 'var(--surface-secondary, var(--default))',
                    color: running ? '#16a34a' : 'var(--muted)',
                  }}
                >
                  <span aria-hidden="true" style={{ width: 6, height: 6, borderRadius: 6, background: 'currentColor' }} />
                  {statusLabel}
                </span>
              </div>
              <button
                type="button"
                data-testid="mobile-preview-close"
                aria-label={t('mobilePreview.close')}
                title={t('mobilePreview.close')}
                onClick={() => { setOpen(false) }}
                style={{ border: 0, background: 'transparent', color: 'var(--muted)', cursor: 'pointer', fontSize: 16, padding: 2 }}
              >
                ×
              </button>
            </div>

            <div style={segmentGroupStyle} role="group" aria-label={t('mobilePreview.modeLabel')}>
              {(['cloud', 'lan'] as const).map(mode => (
                <button
                  key={mode}
                  type="button"
                  data-testid={`mobile-preview-mode-${mode}`}
                  aria-pressed={status.mode === mode}
                  onClick={() => {
                    const html = getHtml()
                    if (html === null || html === '') return
                    void defaultMobilePreviewStore.getState().switchMode(mode, html)
                  }}
                  style={{
                    ...segmentButtonStyle,
                    background: status.mode === mode ? 'var(--surface)' : 'transparent',
                    color: status.mode === mode ? 'inherit' : 'var(--muted)',
                    fontWeight: status.mode === mode ? 600 : 500,
                  }}
                >
                  {mode === 'cloud' ? t('mobilePreview.modeCloud') : t('mobilePreview.modeLan')}
                </button>
              ))}
            </div>

            {currentPageId !== null && currentPageId !== undefined && (
              <div style={segmentGroupStyle} role="group" aria-label={t('mobilePreview.scopeLabel')}>
                {(['all', 'current'] as const).map(item => (
                  <button
                    key={item}
                    type="button"
                    data-testid={`mobile-preview-scope-${item}`}
                    aria-pressed={scope === item}
                    onClick={() => { setScope(item) }}
                    style={{
                      ...segmentButtonStyle,
                      background: scope === item ? 'var(--surface)' : 'transparent',
                      color: scope === item ? 'inherit' : 'var(--muted)',
                      fontWeight: scope === item ? 600 : 500,
                    }}
                  >
                    {item === 'all' ? t('mobilePreview.scopeAll') : t('mobilePreview.scopeCurrent')}
                  </button>
                ))}
              </div>
            )}

            <div style={{ background: '#ffffff', border: '1px solid rgba(15, 23, 42, 0.10)', borderRadius: 12, padding: 14, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
              <div
                className="lcoder-mobile-preview-qr"
                data-testid="mobile-preview-qr"
                style={qrBoxStyle}
              >
                {qrSvg === null || url === ''
                  ? (
                    <div role="status" data-testid="mobile-preview-qr-placeholder" style={qrPlaceholderStyle}>
                      {qrSvg === null
                        ? `${t('mobilePreview.stopped')} · ${t('mobilePreview.restart')}`
                        : t('mobilePreview.released')}
                    </div>
                  )
                  : <div dangerouslySetInnerHTML={{ __html: qrSvg }} />}
              </div>
              <span style={{ fontSize: 11.5, color: '#52525b', textAlign: 'center' }}>{t('mobilePreview.qrCaption')}</span>
            </div>

            {!inCloud && addresses.length > 1 && (
              <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                <span style={{ ...mutedStyle, display: 'flex', justifyContent: 'space-between' }}>
                  <span>{t('mobilePreview.nicLabel')}</span>
                  <span data-testid="mobile-preview-port">{t('mobilePreview.port', { port: status.state.port ?? 0 })}</span>
                </span>
                <select
                  data-testid="mobile-preview-nic"
                  value={address}
                  onChange={(event) => { setSelectedIp(event.target.value) }}
                  style={{ width: '100%', height: 32, borderRadius: 8, padding: '0 8px', border: '1px solid var(--border)', background: 'var(--surface-secondary, var(--default))', color: 'inherit', fontSize: 12, cursor: 'pointer' }}
                >
                  {addresses.map((item: PreviewAddress) => (
                    <option key={item.address} value={item.address}>
                      {`${item.name}${item.virtual ? ` · ${t('mobilePreview.virtual')}` : ''} · ${item.address}${item.recommended ? ` · ${t('mobilePreview.recommended')}` : ''}`}
                    </option>
                  ))}
                </select>
              </label>
            )}

            <div style={{ display: 'flex', alignItems: 'center', gap: 6, background: 'var(--surface-secondary, var(--default))', border: '1px solid var(--border)', borderRadius: 8, padding: '4px 4px 4px 10px' }}>
              <span data-testid="mobile-preview-url" style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 11.5 }}>
                {url}
              </span>
              <button
                type="button"
                data-testid="mobile-preview-copy"
                onClick={copyUrl}
                style={{ border: '1px solid var(--border)', borderRadius: 6, padding: '4px 10px', fontSize: 11.5, fontWeight: 600, background: 'var(--surface, #ffffff)', color: 'inherit', cursor: 'pointer' }}
              >
                {copied ? t('mobilePreview.copied') : t('mobilePreview.copy')}
              </button>
            </div>

            {status.cloudError === 'login' && (
              <p style={noticeStyle}>{t('mobilePreview.cloudLoginRequired')}</p>
            )}
            {status.cloudError === 'failed' && (
              <p style={noticeStyle}>{t('mobilePreview.cloudFailed')}</p>
            )}
            {inCloud && status.cloudError === null && (
              <>
                <p style={noticeStyle}>{t('mobilePreview.cloudExpiry', { hours: expiryHours })}</p>
                <p style={noticeStyle}>{t('mobilePreview.cloudHotSync')}</p>
              </>
            )}
            {!inCloud && (
              <p style={noticeStyle}>{t('mobilePreview.hint')}</p>
            )}

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <span data-testid="mobile-preview-devices" style={mutedStyle}>
                {inCloud
                  ? (running ? t('mobilePreview.cloudSynced') : t('mobilePreview.released'))
                  : (status.state.running
                    ? t('mobilePreview.devices', { count: status.state.connectedCount })
                    : t('mobilePreview.released'))}
              </span>
              <button
                type="button"
                data-testid="mobile-preview-toggle"
                onClick={() => {
                  if (running) void defaultMobilePreviewStore.getState().stop()
                  else startPreview()
                }}
                style={{
                  border: '1px solid transparent', borderRadius: 7, padding: '5px 12px', fontSize: 12, fontWeight: 600,
                  cursor: 'pointer',
                  background: running ? 'rgba(220, 38, 38, 0.10)' : 'var(--accent, #3b82f6)',
                  color: running ? '#dc2626' : '#ffffff',
                }}
              >
                {running ? t('mobilePreview.stop') : t('mobilePreview.restart')}
              </button>
            </div>
          </div>
        </>,
        document.body,
      )}
    </span>
  )
}
