/** 设置页：模型服务、通用偏好、对话阅读排版与关于。 */

import { useEffect, useState } from 'react'
import type { JSX } from 'react'
import { Button, Card, Chip, Dropdown } from '@heroui/react'
import { ChevronDown, Palette, RefreshCw, Type } from 'lucide-react'
import type { LocaleId, MessageKey, Translate } from '../locale.ts'
import {
  APPEARANCES, DEFAULT_FONT_SIZE, FONT_STACKS, FONTS, MAX_FONT_SIZE, MIN_FONT_SIZE, type AppearanceId, type FontId,
  type FontWeightId, type PreferencesHandle,
} from '../prefs.ts'
import { useChatDisplayPrefs, writeChatDisplayPrefs, type ChatDisplayPrefs } from '../chat/display-prefs.ts'
import type { CloudState } from '../account/cloud.ts'
import { AccountPanel } from './account-panel.tsx'
import { ModelPanel } from './model-panel.tsx'

/** 设置页属性。 */
export interface SettingsPageProps {
  readonly t: Translate
  readonly prefs: PreferencesHandle
  readonly cloud: CloudState | null
  readonly onPersonalCenter: () => void
  /** 账号刷新或退出后通知外壳重读状态。 */
  readonly onCloudChanged: () => void | Promise<void>
}

/** 外观词典键。 */
const APPEARANCE_KEY: Readonly<Record<AppearanceId, MessageKey>> = {
  light: 'settings.appearanceLight',
  dark: 'settings.appearanceDark',
  system: 'settings.appearanceSystem',
}

/** 字体词典键。 */
const FONT_KEY: Readonly<Record<FontId, MessageKey>> = {
  system: 'settings.fontSystem',
  modern: 'settings.fontModern',
  yahei: 'settings.fontYahei',
  dengxian: 'settings.fontDengxian',
  noto: 'settings.fontNoto',
  serif: 'settings.fontSerif',
  kai: 'settings.fontKai',
  mono: 'settings.fontMono',
}

/** 界面字重词典键。 */
const WEIGHT_KEY: Readonly<Record<FontWeightId, MessageKey>> = {
  light: 'settings.weightLight',
  normal: 'settings.weightNormal',
  medium: 'settings.weightMedium',
  bold: 'settings.weightBold',
}

/** 语言词典键。 */
const LOCALE_KEY: Readonly<Record<LocaleId, MessageKey>> = {
  zh: 'settings.languageZh',
  en: 'settings.languageEn',
}

/** 对话阅读排版的实时预览尺寸；只作用于预览块，不改对话页。 */
const PREVIEW_FONT_SIZE: Readonly<Record<ChatDisplayPrefs['fontSize'], number>> = { sm: 12, md: 14, lg: 16 }
const PREVIEW_FONT_WEIGHT: Readonly<Record<ChatDisplayPrefs['fontWeight'], number>> = { light: 300, normal: 400, medium: 500 }
const PREVIEW_LINE_HEIGHT: Readonly<Record<ChatDisplayPrefs['spacing'], number>> = { compact: 1.5, comfy: 1.75, relaxed: 2 }

/**
 * 设置页。
 *
 * 单列 760 px 卡片流：账号与额度、模型服务、通用、对话阅读排版、关于与更新。
 * @param props - 词典、偏好、云端状态与账号动作。
 * @returns 直接写回 prefs 与对话排版偏好的设置卡片。
 */
export function SettingsPage({
  t, prefs, cloud, onPersonalCenter, onCloudChanged,
}: SettingsPageProps): JSX.Element {
  const [version, setVersion] = useState<string | null>(null)
  const chatDisplay = useChatDisplayPrefs()

  useEffect(() => {
    void window.lcoder.appInfo().then((info) => {
      setVersion(info.version)
    }).catch(() => undefined)
  }, [])

  const selectFont = (key: unknown): void => {
    const next = FONTS.find(font => font === String(key))
    if (next !== undefined) prefs.setFont(next)
  }

  return (
    <section className="page settings-page" data-testid="page-settings">
      <div className="settings-stack">
        <AccountPanel
          t={t}
          cloud={cloud}
          onPersonalCenter={onPersonalCenter}
          onCloudChanged={onCloudChanged}
        />

        <ModelPanel t={t} />

        <Card className="settings-card" data-testid="settings-general">
          <Card.Header className="settings-card-head">
            <span className="settings-icon settings-icon-accent" aria-hidden="true"><Palette /></span>
            <Card.Title>{t('settings.general')}</Card.Title>
          </Card.Header>
          <Card.Content className="settings-card-body">
            <div className="settings-row">
              <span className="settings-row-label">{t('settings.skin')}</span>
              <div className="settings-row-control">
                <div className="bento-segments" role="group" aria-label={t('settings.skin')}>
                  {APPEARANCES.map(appearance => (
                    <Button
                      key={appearance}
                      className={prefs.skin === appearance ? 'bento-segment active' : 'bento-segment'}
                      data-testid={`settings-appearance-${appearance}`}
                      aria-pressed={prefs.skin === appearance}
                      variant={prefs.skin === appearance ? 'primary' : 'secondary'}
                      size="sm"
                      onPress={() => { prefs.setSkin(appearance) }}
                    >
                      {t(APPEARANCE_KEY[appearance])}
                    </Button>
                  ))}
                </div>
              </div>
            </div>

            <div className="settings-row">
              <span className="settings-row-label">{t('settings.interfaceFont')}</span>
              <div className="settings-row-control">
                <Dropdown>
                  <Dropdown.Trigger
                    className="settings-font-trigger"
                    data-testid="settings-font-select"
                    aria-label={t('settings.interfaceFont')}
                  >
                    <span>{t(FONT_KEY[prefs.font])}</span>
                    <ChevronDown size={12} aria-hidden="true" />
                  </Dropdown.Trigger>
                  <Dropdown.Popover className="settings-font-popover" placement="bottom right">
                    <Dropdown.Menu
                      className="settings-font-menu"
                      aria-label={t('settings.interfaceFont')}
                      selectionMode="single"
                      selectedKeys={[prefs.font]}
                      onAction={selectFont}
                    >
                      {FONTS.map(font => (
                        <Dropdown.Item
                          key={font}
                          id={font}
                          className="settings-font-item"
                          textValue={t(FONT_KEY[font])}
                          data-testid={`settings-font-${font}`}
                        >
                          <span className="settings-font-name" style={{ fontFamily: FONT_STACKS[font] }}>
                            {t(FONT_KEY[font])}
                          </span>
                          <span className="settings-font-preview" style={{ fontFamily: FONT_STACKS[font] }}>
                            {t('settings.fontPreview')}
                          </span>
                        </Dropdown.Item>
                      ))}
                    </Dropdown.Menu>
                  </Dropdown.Popover>
                </Dropdown>
              </div>
            </div>

            <div className="settings-row">
              <span className="settings-row-label">{t('settings.fontSize')}</span>
              <div className="settings-row-control">
                <Button
                  isIconOnly
                  size="sm"
                  variant="secondary"
                  className="settings-step"
                  data-testid="settings-font-size-decrease"
                  aria-label={t('settings.fontSizeDecrease')}
                  isDisabled={prefs.fontSize <= MIN_FONT_SIZE}
                  onPress={() => { prefs.setFontSize(prefs.fontSize - 1) }}
                >
                  <span aria-hidden="true">A−</span>
                </Button>
                <Chip size="sm" variant="soft" color="default" className="settings-font-size-value" data-testid="settings-font-size-value">
                  {t('settings.fontSizeValue', { size: prefs.fontSize })}
                </Chip>
                <Button
                  isIconOnly
                  size="sm"
                  variant="secondary"
                  className="settings-step"
                  data-testid="settings-font-size-increase"
                  aria-label={t('settings.fontSizeIncrease')}
                  isDisabled={prefs.fontSize >= MAX_FONT_SIZE}
                  onPress={() => { prefs.setFontSize(prefs.fontSize + 1) }}
                >
                  <span aria-hidden="true">A+</span>
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  className="settings-reset"
                  data-testid="settings-font-size-reset"
                  onPress={() => { prefs.setFontSize(DEFAULT_FONT_SIZE) }}
                >
                  {t('settings.fontSizeReset')}
                </Button>
              </div>
            </div>

            <div className="settings-row">
              <span className="settings-row-label">{t('settings.fontWeight')}</span>
              <div className="settings-row-control">
                <div className="bento-segments" role="group" aria-label={t('settings.fontWeight')}>
                  {(['light', 'normal', 'medium', 'bold'] as const).map(weight => (
                    <Button
                      key={weight}
                      className={prefs.fontWeight === weight ? 'bento-segment active' : 'bento-segment'}
                      data-testid={`settings-font-weight-${weight}`}
                      aria-pressed={prefs.fontWeight === weight}
                      variant={prefs.fontWeight === weight ? 'primary' : 'secondary'}
                      size="sm"
                      onPress={() => { prefs.setFontWeight(weight) }}
                    >
                      {t(WEIGHT_KEY[weight])}
                    </Button>
                  ))}
                </div>
              </div>
            </div>

            <div className="settings-row">
              <span className="settings-row-label">{t('settings.language')}</span>
              <div className="settings-row-control">
                <div className="bento-segments" role="group" aria-label={t('settings.language')}>
                  {(['zh', 'en'] as const).map(locale => (
                    <Button
                      key={locale}
                      className={prefs.locale === locale ? 'bento-segment active' : 'bento-segment'}
                      data-testid={`settings-locale-${locale}`}
                      aria-pressed={prefs.locale === locale}
                      variant={prefs.locale === locale ? 'primary' : 'secondary'}
                      size="sm"
                      onPress={() => { prefs.setLocale(locale) }}
                    >
                      {t(LOCALE_KEY[locale])}
                    </Button>
                  ))}
                </div>
              </div>
            </div>
          </Card.Content>
        </Card>

        <Card className="settings-card" data-testid="settings-chat-display">
          <Card.Header className="settings-card-head">
            <span className="settings-icon settings-icon-neutral" aria-hidden="true"><Type /></span>
            <Card.Title>{t('settings.chatDisplay')}</Card.Title>
          </Card.Header>
          <Card.Content className="settings-card-body">
            <div className="settings-row">
              <span className="settings-row-label">{t('chat.widthLabel')}</span>
              <div className="settings-row-control">
                <div className="bento-segments" role="group" aria-label={t('chat.widthLabel')}>
                  {(
                    [
                      ['narrow', 'chat.widthNarrow'],
                      ['medium', 'chat.widthMedium'],
                      ['wide', 'chat.widthWide'],
                    ] as const
                  ).map(([val, key]) => (
                    <Button
                      key={val}
                      className={chatDisplay.width === val ? 'bento-segment active' : 'bento-segment'}
                      data-testid={`settings-chat-width-${val}`}
                      aria-pressed={chatDisplay.width === val}
                      variant={chatDisplay.width === val ? 'primary' : 'secondary'}
                      size="sm"
                      onPress={() => { writeChatDisplayPrefs({ width: val }) }}
                    >
                      {t(key)}
                    </Button>
                  ))}
                </div>
              </div>
            </div>
            <div className="settings-row">
              <span className="settings-row-label">{t('chat.fontSizeLabel')}</span>
              <div className="settings-row-control">
                <div className="bento-segments" role="group" aria-label={t('chat.fontSizeLabel')}>
                  {(
                    [
                      ['sm', 'chat.fontSmall'],
                      ['md', 'chat.fontMedium'],
                      ['lg', 'chat.fontLarge'],
                    ] as const
                  ).map(([val, key]) => (
                    <Button
                      key={val}
                      className={chatDisplay.fontSize === val ? 'bento-segment active' : 'bento-segment'}
                      data-testid={`settings-chat-size-${val}`}
                      aria-pressed={chatDisplay.fontSize === val}
                      variant={chatDisplay.fontSize === val ? 'primary' : 'secondary'}
                      size="sm"
                      onPress={() => { writeChatDisplayPrefs({ fontSize: val }) }}
                    >
                      {t(key)}
                    </Button>
                  ))}
                </div>
              </div>
            </div>
            <div className="settings-row">
              <span className="settings-row-label">{t('chat.fontWeightLabel')}</span>
              <div className="settings-row-control">
                <div className="bento-segments" role="group" aria-label={t('chat.fontWeightLabel')}>
                  {(
                    [
                      ['light', 'chat.weightLight'],
                      ['normal', 'chat.weightNormal'],
                      ['medium', 'chat.weightMedium'],
                    ] as const
                  ).map(([val, key]) => (
                    <Button
                      key={val}
                      className={chatDisplay.fontWeight === val ? 'bento-segment active' : 'bento-segment'}
                      data-testid={`settings-chat-weight-${val}`}
                      aria-pressed={chatDisplay.fontWeight === val}
                      variant={chatDisplay.fontWeight === val ? 'primary' : 'secondary'}
                      size="sm"
                      onPress={() => { writeChatDisplayPrefs({ fontWeight: val }) }}
                    >
                      {t(key)}
                    </Button>
                  ))}
                </div>
              </div>
            </div>
            <div className="settings-row">
              <span className="settings-row-label">{t('chat.spacingLabel')}</span>
              <div className="settings-row-control">
                <div className="bento-segments" role="group" aria-label={t('chat.spacingLabel')}>
                  {(
                    [
                      ['compact', 'chat.spacingCompact'],
                      ['comfy', 'chat.spacingComfy'],
                      ['relaxed', 'chat.spacingRelaxed'],
                    ] as const
                  ).map(([val, key]) => (
                    <Button
                      key={val}
                      className={chatDisplay.spacing === val ? 'bento-segment active' : 'bento-segment'}
                      data-testid={`settings-chat-spacing-${val}`}
                      aria-pressed={chatDisplay.spacing === val}
                      variant={chatDisplay.spacing === val ? 'primary' : 'secondary'}
                      size="sm"
                      onPress={() => { writeChatDisplayPrefs({ spacing: val }) }}
                    >
                      {t(key)}
                    </Button>
                  ))}
                </div>
              </div>
            </div>
            <p
              className="settings-chat-preview"
              data-testid="settings-chat-preview"
              style={{
                fontSize: `${PREVIEW_FONT_SIZE[chatDisplay.fontSize]}px`,
                fontWeight: PREVIEW_FONT_WEIGHT[chatDisplay.fontWeight],
                lineHeight: PREVIEW_LINE_HEIGHT[chatDisplay.spacing],
              }}
            >
              {t('settings.chatPreview')}
            </p>
          </Card.Content>
        </Card>

        <Card className="settings-card" data-testid="settings-about">
          <Card.Header className="settings-card-head">
            <span className="settings-icon settings-icon-success" aria-hidden="true"><RefreshCw /></span>
            <Card.Title>{t('settings.aboutUpdate')}</Card.Title>
          </Card.Header>
          <Card.Content className="settings-card-body">
            <div className="settings-row">
              <span className="settings-row-label">{t('app.name')}</span>
              <div className="settings-row-control">
                <Chip size="sm" variant="soft" color="accent" data-testid="settings-version">
                  {version === null ? t('settings.loading') : t('settings.version', { version })}
                </Chip>
              </div>
            </div>
          </Card.Content>
        </Card>
      </div>
    </section>
  )
}
