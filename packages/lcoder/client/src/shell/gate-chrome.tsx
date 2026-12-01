/** 门禁态的窗口控制：一条透明拖拽区，窗口按钮由 Electron 原生覆盖层提供。 */

import type { JSX } from 'react'

/**
 * 登录、欢迎、启动中与云端不可用时的窗口拖拽区。
 * @returns 顶部透明拖拽区；右侧 138px 留给原生窗口按钮，双击切换最大化。
 */
export function GateChrome(): JSX.Element {
  const toggleMaximize = (): void => { void window.lcoder.window('toggle-maximize') }
  return (
    <div className="gate-drag" data-testid="gate-drag" aria-hidden="true" onDoubleClick={toggleMaximize} />
  )
}
