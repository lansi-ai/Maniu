/**
 * 单页母版预览：左侧页型列表、右侧手机/桌面画框，顶部切换设备、皮肤与亮暗。
 *
 * 行业模板与资源库「模板」Tab 共用同一套实时换肤预览，不复制 iframe 逻辑。
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import type { JSX } from 'react'
import { Button, Tabs } from '@heroui/react'

import type { Translate } from '../locale.ts'
import {
  librarySwatches,
  resolveLibraryCopy,
  type PrototypeLibrary,
} from '../prototype/libraries.ts'
import {
  buildPatternPreviewHtml,
  DESKTOP_PAGE_PATTERNS,
  MOBILE_PAGE_PATTERNS,
  type PatternDevice,
  type PrototypePagePattern,
} from '../prototype/patterns.ts'

/** 单页母版预览属性。 */
export interface PatternPreviewPaneProps {
  readonly t: Translate
  readonly libraries: readonly PrototypeLibrary[]
  /** 初始皮肤；缺省用第一个可用风格。 */
  readonly initialLibraryId?: string | undefined
  /** 测试标识前缀；默认 `proto-pattern`。 */
  readonly testIdPrefix?: string | undefined
}

function patternsOf(device: PatternDevice): readonly PrototypePagePattern[] {
  return device === 'mobile' ? MOBILE_PAGE_PATTERNS : DESKTOP_PAGE_PATTERNS
}

/**
 * 单页母版实时预览。
 * @param props - 取词、设计风格与初始皮肤。
 * @returns 设备切换、页型列表、画框与皮肤/主题控制。
 */
export function PatternPreviewPane(props: PatternPreviewPaneProps): JSX.Element {
  const t = props.t
  const prefix = props.testIdPrefix ?? 'proto-pattern'
  const [device, setDevice] = useState<PatternDevice>('mobile')
  const [patternId, setPatternId] = useState<string>(MOBILE_PAGE_PATTERNS[0]?.id ?? 'mobile.home')
  const [skinId, setSkinId] = useState<string>(props.initialLibraryId ?? props.libraries[0]?.id ?? '')
  const [theme, setTheme] = useState<'light' | 'dark'>('light')
  const frameRef = useRef<HTMLIFrameElement>(null)

  const patterns = patternsOf(device)
  const active = patterns.find(pattern => pattern.id === patternId) ?? patterns[0]
  const library = props.libraries.find(item => item.id === skinId) ?? props.libraries[0]

  useEffect(() => {
    if (props.initialLibraryId !== undefined) setSkinId(props.initialLibraryId)
  }, [props.initialLibraryId])

  const srcDoc = useMemo(() => (
    library === undefined || active === undefined
      ? ''
      : buildPatternPreviewHtml(library, active.id, theme, t)
  ), [active, library, t, theme])

  const switchDevice = (next: PatternDevice): void => {
    setDevice(next)
    const list = patternsOf(next)
    if (!list.some(pattern => pattern.id === patternId)) setPatternId(list[0]?.id ?? '')
  }

  const openOverlay = (): void => {
    frameRef.current?.contentWindow?.postMessage({ type: 'lcoder-demo-overlay' }, '*')
  }

  return (
    <section className="proto-pattern-pane" data-testid={`${prefix}-pane`}>
      <div className="proto-pattern-toolbar">
        <Tabs
          className="proto-pattern-tabs"
          selectedKey={device}
          onSelectionChange={(key) => {
            if (key === 'mobile' || key === 'desktop') switchDevice(key)
          }}
          aria-label={t('protoTpl.patternDevice')}
        >
          <Tabs.ListContainer>
            <Tabs.List aria-label={t('protoTpl.patternDevice')}>
              {(['mobile', 'desktop'] as const).map(item => (
                <Tabs.Tab
                  key={item}
                  id={item}
                  data-testid={`${prefix}-device-${item}`}
                  className="relative z-10 whitespace-nowrap"
                >
                  <Tabs.Indicator />
                  {t(item === 'mobile' ? 'protoTpl.patternDeviceMobile' : 'protoTpl.patternDeviceDesktop')}
                </Tabs.Tab>
              ))}
            </Tabs.List>
          </Tabs.ListContainer>
        </Tabs>

        <div className="proto-pattern-skins" role="group" aria-label={t('protoTpl.patternSkin')}>
          {props.libraries.map((item) => {
            const color = librarySwatches(item)[0] ?? '#94A3B8'
            return (
              <button
                key={item.id}
                type="button"
                className={item.id === library?.id ? 'proto-pattern-skin active' : 'proto-pattern-skin'}
                data-testid={`${prefix}-skin-${item.id}`}
                aria-pressed={item.id === library?.id}
                title={resolveLibraryCopy(item, t).name}
                onClick={() => { setSkinId(item.id) }}
              >
                <span className="proto-pattern-skin-dot" style={{ background: color }} />
                <span className="proto-pattern-skin-name">{resolveLibraryCopy(item, t).name}</span>
              </button>
            )
          })}
        </div>

        <div className="proto-pattern-actions">
          <div className="proto-lib-seg" role="group" aria-label={t('protoLib.previewThemeLabel')}>
            {(['light', 'dark'] as const).map(item => (
              <button
                key={item}
                type="button"
                className={theme === item ? 'proto-lib-seg-item proto-lib-seg-on' : 'proto-lib-seg-item'}
                aria-pressed={theme === item}
                data-testid={`${prefix}-theme-${item}`}
                onClick={() => { setTheme(item) }}
              >
                {item === 'light' ? t('protoLib.previewLight') : t('protoLib.previewDark')}
              </button>
            ))}
          </div>
          {device === 'mobile' && (
            <Button
              size="sm"
              variant="secondary"
              data-testid={`${prefix}-overlay`}
              onPress={openOverlay}
            >
              {t('protoPattern.demoOverlay')}
            </Button>
          )}
        </div>
      </div>

      <div className="proto-pattern-body">
        <nav className="proto-pattern-rail" aria-label={t('protoPattern.stageLabel')}>
          {patterns.map(pattern => (
            <button
              key={pattern.id}
              type="button"
              className={pattern.id === active?.id ? 'proto-pattern-rail-item active' : 'proto-pattern-rail-item'}
              aria-pressed={pattern.id === active?.id}
              data-testid={`${prefix}-item-${pattern.id}`}
              title={t(pattern.descriptionKey)}
              onClick={() => { setPatternId(pattern.id) }}
            >
              {t(pattern.nameKey)}
            </button>
          ))}
        </nav>
        <div className="proto-pattern-canvas">
          <div className={device === 'mobile' ? 'proto-pattern-phone-frame' : 'proto-pattern-desktop-frame'}>
            <iframe
              ref={frameRef}
              title={active === undefined ? t('protoPattern.stageLabel') : t(active.nameKey)}
              className={device === 'mobile' ? 'proto-pattern-phone-iframe' : 'proto-pattern-desktop-iframe'}
              data-testid={`${prefix}-iframe`}
              data-theme={theme}
              sandbox="allow-scripts"
              srcDoc={srcDoc}
            />
          </div>
        </div>
      </div>
    </section>
  )
}
