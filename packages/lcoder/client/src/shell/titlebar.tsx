/** 自绘标题栏：品牌、项目、宿主状态、账号入口与窗口按钮。 */

import type { JSX, ReactNode } from 'react'
import { Minus, Square, X } from 'lucide-react'
import type { HostState, WindowStateInfo } from '@maniu/desktop/contract'
import type { Translate } from '../locale.ts'
import type { CloudState } from '../account/cloud.ts'
import { AccountMenu } from '../account/account-menu.tsx'
import type { ProjectScope } from '../workspace/use-workspaces.ts'

/** 标题栏属性。 */
export interface TitlebarProps {
  readonly t: Translate
  readonly host: HostState
  readonly project: ProjectScope | null
  readonly windowState: WindowStateInfo
  readonly cloud: CloudState | null
  readonly leading?: ReactNode | undefined
  /** 当前页面名；由 App 传入本地化标题，空串不渲染。 */
  readonly pageTitle?: string | undefined
  readonly onPersonalCenter: () => void
  readonly onCloudChanged: () => void | Promise<void>
}

/**
 * 标题栏。
 * @param props - 词典、宿主态、项目、窗口状态、页面名与账号回调。
 * @returns 官方背景色静态命中条；控件区显式 no-drag，窗口按钮带图标与配色。
 */
export function Titlebar({
  t, windowState, cloud, leading, pageTitle, onPersonalCenter, onCloudChanged,
}: TitlebarProps): JSX.Element {
  const toggleMaximize = (): void => { void window.lcoder.window('toggle-maximize') }
  return (
    <header className="titlebar" data-testid="titlebar" data-maximized={windowState.maximized ? 'true' : 'false'}>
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
      <div className="titlebar-tools window-no-drag">
        {cloud?.signedIn === true
          ? <AccountMenu state={cloud} t={t} onPersonalCenter={onPersonalCenter} onChanged={onCloudChanged} />
          : null}
        <div className="window-buttons">
          <button
            type="button"
            data-action="minimize"
            aria-label={t('titlebar.minimize')}
            data-testid="window-minimize"
            onClick={() => { void window.lcoder.window('minimize') }}
          >
            <Minus aria-hidden="true" />
          </button>
          <button
            type="button"
            data-action="maximize"
            aria-label={windowState.maximized ? t('titlebar.restore') : t('titlebar.maximize')}
            data-testid="window-maximize"
            data-maximized={windowState.maximized ? 'true' : 'false'}
            onClick={toggleMaximize}
          >
            <Square aria-hidden="true" />
          </button>
          <button
            type="button"
            data-action="close"
            data-role="close"
            aria-label={t('titlebar.close')}
            data-testid="window-close"
            onClick={() => { void window.lcoder.window('close') }}
          >
            <X aria-hidden="true" />
          </button>
        </div>
      </div>
    </header>
  )
}
