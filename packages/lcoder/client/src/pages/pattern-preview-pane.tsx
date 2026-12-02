/**
 * 单页母版预览：左侧纯净画框，右侧控制台持有设备、皮肤、亮暗、手机尺寸与母版清单。
 *
 * 行业模板与资源库「模板」Tab 共用同一套实时换肤预览，不复制 iframe 逻辑。
 * 左侧不放工具栏，窄窗口下也始终是「左大画布 + 右窄栏」。
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import type { JSX } from 'react'
import { Button, Chip, Tabs } from '@heroui/react'

import type { Translate } from '../locale.ts'
import { resolveAppearance, usePreferences } from '../prefs.ts'
import type { CloudBinding } from '../cloud/resource-actions.tsx'
import {
  librarySwatches,
  resolveLibraryCopy,
  type PrototypeLibrary,
} from '../prototype/libraries.ts'
import { DEFAULT_MOBILE_FRAME_SIZE, ScaledPatternFrame, type PatternFrameSize } from './scaled-pattern-frame.tsx'
import { PhoneSizeControls } from './phone-size-controls.tsx'
import {
  buildPatternPreviewHtml,
  MOBILE_PAGE_PATTERNS,
  pagePatternDescription,
  pagePatternName,
  PROTOTYPE_PAGE_PATTERNS,
  type PatternDevice,
  type PrototypePagePattern,
} from '../prototype/patterns.ts'

/** 单页母版预览属性。 */
export interface PatternPreviewPaneProps {
  readonly t: Translate
  readonly libraries: readonly PrototypeLibrary[]
  /** 初始皮肤；缺省用第一个可用风格。 */
  readonly initialLibraryId?: string | undefined
  /** 内置 10 套 + 云端单页模板；缺省只用内置。 */
  readonly patterns?: readonly PrototypePagePattern[] | undefined
  /** 测试标识前缀；默认 `proto-pattern`。 */
  readonly testIdPrefix?: string | undefined
  /** 官方维护者：新建单页模板入口。 */
  readonly onCreatePattern?: (() => void) | undefined
  /** 官方维护者：编辑当前云端单页模板入口。 */
  readonly onEditPattern?: ((pattern: PrototypePagePattern) => void) | undefined
  /** 云端同步状态与获取入口；缺省把云端母版都当已安装。 */
  readonly cloud?: CloudBinding | undefined
}

function patternsOf(device: PatternDevice, patterns: readonly PrototypePagePattern[]): readonly PrototypePagePattern[] {
  return patterns.filter(pattern => pattern.device === device)
}

/**
 * 单页母版实时预览。
 * @param props - 取词、设计风格、母版清单与维护入口。
 * @returns 左侧画框与右侧设备/皮肤/尺寸控制台。
 */
export function PatternPreviewPane(props: PatternPreviewPaneProps): JSX.Element {
  const t = props.t
  const prefix = props.testIdPrefix ?? 'proto-pattern'
  const patterns = props.patterns ?? PROTOTYPE_PAGE_PATTERNS
  const prefs = usePreferences()
  const appTheme = resolveAppearance(prefs.skin)
  const [device, setDevice] = useState<PatternDevice>('mobile')
  const [patternId, setPatternId] = useState<string>(MOBILE_PAGE_PATTERNS[0]?.id ?? 'mobile.home')
  const [skinId, setSkinId] = useState<string>(props.initialLibraryId ?? props.libraries[0]?.id ?? '')
  /** 预览亮暗临时覆写；未点过亮暗按钮时跟随程序主题。 */
  const [themeOverride, setThemeOverride] = useState<'light' | 'dark' | null>(null)
  const theme: 'light' | 'dark' = themeOverride ?? appTheme
  const [phoneSize, setPhoneSize] = useState<PatternFrameSize>(DEFAULT_MOBILE_FRAME_SIZE)
  const frameRef = useRef<HTMLIFrameElement>(null)

  const patternsForDevice = patternsOf(device, patterns)
  const active = patternsForDevice.find(pattern => pattern.id === patternId) ?? patternsForDevice[0]
  const library = props.libraries.find(item => item.id === skinId) ?? props.libraries[0]
  /**
   * 待获取母版的获取入口；没有云端上下文、或本机已有副本时为 null。
   *
   * 拿不到同步状态时按「可以预览」处理，与没有云端目录的纯内置场景一致。
   */
  const upgradeTarget = props.cloud !== undefined
    && active !== undefined
    && active.cloudId !== undefined
    && props.cloud.installedRevisionOf(active.cloudId) === null
    ? { cloud: props.cloud, cloudId: active.cloudId }
    : null
  /** 云端母版没下载时不套用骨架预览，只给获取入口。 */
  const activeMissing = upgradeTarget !== null

  useEffect(() => {
    if (props.initialLibraryId !== undefined) setSkinId(props.initialLibraryId)
  }, [props.initialLibraryId])

  const srcDoc = useMemo(() => (
    library === undefined || active === undefined || activeMissing
      ? ''
      : buildPatternPreviewHtml(library, active.id, theme, t, patterns)
  ), [active, activeMissing, library, patterns, t, theme])

  const switchDevice = (next: PatternDevice): void => {
    setDevice(next)
    const list = patternsOf(next, patterns)
    if (!list.some(pattern => pattern.id === patternId)) setPatternId(list[0]?.id ?? '')
  }

  const openOverlay = (): void => {
    frameRef.current?.contentWindow?.postMessage({ type: 'lcoder-demo-overlay' }, '*')
  }

  const resolution = device === 'desktop'
    ? t('protoTpl.canvasDesktopResolution')
    : t('protoTpl.phoneSizeReadout', { width: phoneSize.width, height: phoneSize.height })

  return (
    <section className="proto-pattern-pane" data-testid={`${prefix}-pane`}>
      <div className="proto-pattern-body">
        <section className="proto-pattern-stage">
          <div className="proto-canvas-float-bar" data-testid={`${prefix}-canvas-bar`}>
            <strong>{active === undefined ? t('protoPattern.stageLabel') : pagePatternName(active, t)}</strong>
            <span className="proto-canvas-float-sep" aria-hidden="true">·</span>
            <span>{resolution}</span>
          </div>
          <div className="proto-pattern-canvas">
            {upgradeTarget !== null ? (
              <div className="proto-pattern-pending" data-testid={`${prefix}-pending`}>
                <p>{t('cloudResources.needInstall')}</p>
                <Button
                  size="sm"
                  variant="primary"
                  data-testid={`${prefix}-pending-upgrade`}
                  onPress={() => { upgradeTarget.cloud.upgrade(upgradeTarget.cloudId) }}
                >
                  {t('cloudResources.fetchLocal')}
                </Button>
              </div>
            ) : (
              <ScaledPatternFrame
                device={device}
                title={active === undefined ? t('protoPattern.stageLabel') : pagePatternName(active, t)}
                html={srcDoc}
                theme={theme}
                testId={`${prefix}-iframe`}
                iframeRef={frameRef}
                mobileSize={phoneSize}
              />
            )}
          </div>
        </section>

        <aside className="proto-pattern-console" data-testid={`${prefix}-console`}>
          <div className="proto-pattern-control">
            <header className="proto-pattern-control-head">
              <h3 data-testid={`${prefix}-name`}>
                {active === undefined ? t('protoPattern.stageLabel') : pagePatternName(active, t)}
              </h3>
              <div className="proto-tpl-preview-actions">
                <Chip size="sm" variant="soft" color="default">
                  {t(device === 'mobile' ? 'protoTpl.pageDeviceMobile' : 'protoTpl.pageDeviceDesktop')}
                </Chip>
                {device === 'mobile' && (
                  <PhoneSizeControls
                    t={t}
                    size={phoneSize}
                    onSizeChange={setPhoneSize}
                    testIdPrefix={`${prefix}-phone`}
                  />
                )}
              </div>
            </header>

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

            {device === 'desktop' && (
              <p className="proto-tpl-desktop-note">{t('protoTpl.desktopCanvasNote')}</p>
            )}

            <div className="proto-pattern-actions">
              <div className="proto-lib-seg" role="group" aria-label={t('protoLib.previewThemeLabel')}>
                {(['light', 'dark'] as const).map(item => (
                  <button
                    key={item}
                    type="button"
                    className={theme === item ? 'proto-lib-seg-item proto-lib-seg-on' : 'proto-lib-seg-item'}
                    aria-pressed={theme === item}
                    data-testid={`${prefix}-theme-${item}`}
                    onClick={() => { setThemeOverride(item) }}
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

            {(props.onCreatePattern !== undefined || props.onEditPattern !== undefined) && (
              <div className="proto-pattern-maintain">
                {props.onCreatePattern !== undefined && (
                  <Button
                    size="sm"
                    variant="secondary"
                    data-testid={`${prefix}-create`}
                    onPress={props.onCreatePattern}
                  >
                    {t('protoTpl.newPattern')}
                  </Button>
                )}
                {props.onEditPattern !== undefined && (
                  <Button
                    size="sm"
                    variant="ghost"
                    data-testid={`${prefix}-edit`}
                    isDisabled={active?.cloudId === undefined || activeMissing}
                    onPress={() => {
                      if (active !== undefined && props.onEditPattern !== undefined) props.onEditPattern(active)
                    }}
                  >
                    {t('protoTpl.editOfficialPattern')}
                  </Button>
                )}
              </div>
            )}
          </div>

          <div className="proto-pattern-rail-head">
            {t('protoTpl.railTabPatterns', { count: patterns.length })}
          </div>
          <nav className="proto-pattern-rail" aria-label={t('protoPattern.stageLabel')}>
            {patterns.map((pattern) => {
              const pending = pattern.cloudId !== undefined
                && props.cloud !== undefined
                && props.cloud.installedRevisionOf(pattern.cloudId) === null
              return (
                <button
                  key={pattern.id}
                  type="button"
                  className={pattern.id === active?.id ? 'proto-pattern-rail-item active' : 'proto-pattern-rail-item'}
                  aria-pressed={pattern.id === active?.id}
                  data-testid={`${prefix}-item-${pattern.id}`}
                  title={pagePatternDescription(pattern, t)}
                  onClick={() => { setPatternId(pattern.id) }}
                >
                  {pagePatternName(pattern, t)}
                  {pending && (
                    <Chip size="sm" variant="soft" color="accent" data-testid={`${prefix}-pending-${pattern.id}`}>
                      {t('cloudResources.badgePendingGet')}
                    </Chip>
                  )}
                </button>
              )
            })}
          </nav>
        </aside>
      </div>
    </section>
  )
}
