/**
 * 手机预览尺寸：标题行机型图标 + 原地弹层（预设、宽度滑块与宽高读数）。
 *
 * 行业模板与单页模板的右栏复用同一套控件，画布尺寸状态由调用方持有，
 * 这里只做受控输入，保证两处行为一致。
 */

import type { JSX } from 'react'
import { Button, Popover } from '@heroui/react'
import { Smartphone } from 'lucide-react'

import type { Translate } from '../locale.ts'
import type { PatternFrameSize } from './scaled-pattern-frame.tsx'

/** 常见手机机型预设；高度随预设一起切换，宽度滑块在此基础上微调。 */
export const PHONE_SIZE_PRESETS = [
  { id: '375x667', labelKey: 'protoTpl.phonePreset375', width: 375, height: 667 },
  { id: '390x844', labelKey: 'protoTpl.phonePreset390', width: 390, height: 844 },
  { id: '430x932', labelKey: 'protoTpl.phonePreset430', width: 430, height: 932 },
] as const

/** 宽度滑块的像素范围；与机型预设共用同一状态。 */
export const PHONE_WIDTH_MIN = 320
export const PHONE_WIDTH_MAX = 480
export const PHONE_WIDTH_STEP = 2

/** 手机尺寸控件属性。 */
export interface PhoneSizeControlsProps {
  readonly t: Translate
  /** 当前手机机身尺寸。 */
  readonly size: PatternFrameSize
  readonly onSizeChange: (size: PatternFrameSize) => void
  /** 测试标识前缀；默认 `proto-phone`。 */
  readonly testIdPrefix?: string | undefined
}

/**
 * 手机尺寸图标与弹层。
 * @param props - 取词、当前尺寸与变更回调。
 * @returns 标题行机型图标，点开后是预设胶囊、宽度滑块与尺寸读数。
 */
export function PhoneSizeControls(props: PhoneSizeControlsProps): JSX.Element {
  const t = props.t
  const prefix = props.testIdPrefix ?? 'proto-phone'
  const { width, height } = props.size
  return (
    <span className="proto-tpl-icon-wrap">
      <Popover>
        <Button
          isIconOnly
          variant="ghost"
          className="proto-tpl-icon-btn"
          data-testid={`${prefix}-size`}
          aria-label={t('protoTpl.phoneSizeAria')}
          data-tip={t('protoTpl.phoneSizeAria')}
        >
          <Smartphone size={14} aria-hidden="true" />
        </Button>
        <Popover.Content placement="bottom right" offset={6} containerPadding={12}>
          <Popover.Dialog className="proto-phone-pop" aria-label={t('protoTpl.phonePresetLabel')}>
            <Popover.Heading className="proto-phone-pop-title">
              {t('protoTpl.phonePresetLabel')}
            </Popover.Heading>
            <div className="proto-phone-size-presets" role="group" aria-label={t('protoTpl.phonePresetLabel')}>
              {PHONE_SIZE_PRESETS.map((preset) => {
                const active = width === preset.width && height === preset.height
                return (
                  <button
                    key={preset.id}
                    type="button"
                    className={active ? 'proto-phone-size-preset active' : 'proto-phone-size-preset'}
                    data-testid={`${prefix}-preset-${preset.id}`}
                    aria-pressed={active}
                    title={`${String(preset.width)}×${String(preset.height)}`}
                    onClick={() => { props.onSizeChange({ width: preset.width, height: preset.height }) }}
                  >
                    {t(preset.labelKey)}
                  </button>
                )
              })}
            </div>
            <div className="proto-phone-size-readout-row">
              <span className="proto-phone-size-label">{t('protoTpl.phoneWidth')}</span>
              <span
                className="proto-phone-size-readout"
                data-testid={`${prefix}-size-readout`}
                aria-live="polite"
              >
                {t('protoTpl.phoneSizeReadout', { width, height })}
              </span>
            </div>
            <input
              type="range"
              className="proto-phone-size-slider"
              data-testid={`${prefix}-width`}
              aria-label={t('protoTpl.phoneWidthAria')}
              min={PHONE_WIDTH_MIN}
              max={PHONE_WIDTH_MAX}
              step={PHONE_WIDTH_STEP}
              value={width}
              onChange={(event) => {
                props.onSizeChange({ width: Number(event.target.value), height })
              }}
            />
          </Popover.Dialog>
        </Popover.Content>
      </Popover>
    </span>
  )
}
