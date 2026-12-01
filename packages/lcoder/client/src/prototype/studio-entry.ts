/**
 * 从模板预览直达 Prototype Studio 的共用入口。
 *
 * Studio 必须挂在一个真实需求下，所以这里先取当前项目的需求上下文，再合成当前页的母版预览 HTML；
 * 缺少上下文、宿主没有 Studio 窗口或开窗失败时返回一句可直接展示的原因，由调用方决定提示位置。
 */

import type { Translate } from '../locale.ts'
import type { PrototypeLibrary } from './libraries.ts'
import { causeText, lcoderBridge, openStudio } from './open.ts'
import { buildPatternPreviewHtml, type PrototypePagePattern } from './patterns.ts'

/** 当前项目里可供 Studio 挂载的需求上下文。 */
export interface StudioRequirement {
  readonly id: string
  readonly title: string
}

/** preload 是否提供 Studio 开窗能力；只按性质判断，不调用。 */
interface StudioHostCapability {
  readonly openPrototypeStudio?: unknown
}

/** 在 Studio 中精调一页模板的输入。 */
export interface OpenPatternStudioInput {
  /** 当前项目的需求；取第一条作为 Studio 上下文，缺省表示没有可用的项目上下文。 */
  readonly requirements?: readonly StudioRequirement[] | undefined
  /** 预览使用的设计风格。 */
  readonly library: PrototypeLibrary
  /** 当前页绑定的母版标识。 */
  readonly pattern: string
  /** 预览主题；带入 Studio 后与预览保持一致。 */
  readonly theme: 'light' | 'dark'
  readonly t: Translate
  /** 内置与云端母版清单；缺省为内置 10 套。 */
  readonly patterns?: readonly PrototypePagePattern[] | undefined
}

/** 打开结果：成功，或一句可直接展示的原因。 */
export type OpenPatternStudioResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string }

/**
 * 用当前页的母版预览 HTML 打开 Prototype Studio。
 * @param input - 需求上下文、设计风格、当前页母版、亮暗与母版清单。
 * @returns 打开结果；失败时带可展示原因。
 */
export async function openPatternInStudio(input: OpenPatternStudioInput): Promise<OpenPatternStudioResult> {
  const requirement = input.requirements?.[0]
  if (requirement === undefined) return { ok: false, reason: input.t('protoTpl.studioNeedsProject') }
  const host: StudioHostCapability | undefined = lcoderBridge()
  if (typeof host?.openPrototypeStudio !== 'function') {
    return { ok: false, reason: input.t('protoTpl.studioUnavailable') }
  }
  const html = buildPatternPreviewHtml(
    input.library,
    input.pattern,
    input.theme,
    input.t,
    input.patterns,
  )
  try {
    await openStudio({ requirementId: requirement.id, html, beforeHtml: html })
    return { ok: true }
  } catch (cause: unknown) {
    return { ok: false, reason: input.t('prototypePage.openFailed', { detail: causeText(cause) }) }
  }
}
