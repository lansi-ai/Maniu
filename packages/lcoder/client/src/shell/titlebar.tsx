/** 自绘标题栏：页面标题与左右控件；右上角窗口按钮交给 Electron 原生覆盖层。 */

import type { JSX, ReactNode } from 'react'
import type { WindowStateInfo } from '@maniu/desktop/contract'

/** 标题栏属性。 */
export interface TitlebarProps {
  readonly windowState: WindowStateInfo
  readonly leading?: ReactNode | undefined
  /** 右侧常驻入口；挂在拖拽区之后、原生窗口按钮安全区之前。 */
  readonly trailing?: ReactNode | undefined
  /** 当前页面名；由 App 传入本地化标题，空串不渲染。 */
  readonly pageTitle?: string | undefined
}

/**
 * 判断当前是否 macOS：Windows 需要给原生窗口按钮留安全边距，macOS 的交通灯在左侧。
 * @returns 用户代理带 Mac 时返回 true。
 */
function isMacPlatform(): boolean {
  return typeof navigator !== 'undefined' && /Mac/i.test(navigator.userAgent)
}

/**
 * 标题栏。
 * @param props - 窗口状态、左右控件与页面名。
 * @returns 官方背景色静态命中条；左右控件显式 no-drag，中段空白负责拖拽与双击最大化。
 */
export function Titlebar({ windowState, leading, trailing, pageTitle }: TitlebarProps): JSX.Element {
  const toggleMaximize = (): void => { void window.lcoder.window('toggle-maximize') }
  return (
    <header
      className="titlebar"
      data-testid="titlebar"
      data-maximized={windowState.maximized ? 'true' : 'false'}
      data-platform={isMacPlatform() ? 'mac' : 'win'}
    >
      {leading !== undefined && (
        <div className="titlebar-leading window-no-drag">
          {leading}
        </div>
      )}
      <div
        className="titlebar-drag"
        onDoubleClick={toggleMaximize}
      >
        {pageTitle !== undefined && pageTitle !== '' && (
          <span className="titlebar-page-title" data-testid="titlebar-page-title">{pageTitle}</span>
        )}
      </div>
      {trailing !== undefined && (
        <div className="titlebar-trailing window-no-drag" data-testid="titlebar-trailing">
          {trailing}
        </div>
      )}
    </header>
  )
}
