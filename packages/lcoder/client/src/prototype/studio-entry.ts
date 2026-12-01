/**
 * 从模板预览直达 Prototype Studio 的共用入口。
 *
 * 模板精调走保留作用域 `__template__`：先把当前页的母版预览 HTML 种进该作用域的
 * 正式版，再用同一份 HTML 打开 Studio。这样打磨模板不会覆盖任何项目需求或项目级
 * 正式原型，Studio 首帧读到的也就是刚种下的模板页。
 *
 * 唯一的前置条件是打开过任意项目工作区（拿到作用域会话号）；缺少会话号、宿主没有
 * Studio 窗口或开窗失败时返回一句可直接展示的原因，由调用方决定提示位置。
 */

import type { Translate } from '../locale.ts'
import type { PrototypeLibrary } from './libraries.ts'
import { causeText, lcoderBridge, openStudio } from './open.ts'
import { buildPatternPreviewHtml, type PrototypePagePattern } from './patterns.ts'
import { seedTemplateStage, TEMPLATE_SCOPE_ID } from './remote.ts'

/** 本机工程档键；与主窗保存的工作区作用域一致。 */
const PROJECT_KEY = 'lcoder.m2.project'

/** preload 是否提供 Studio 开窗能力；只按性质判断，不调用。 */
interface StudioHostCapability {
  readonly openPrototypeStudio?: unknown
}

/** 在 Studio 中精调一页模板的输入。 */
export interface OpenPatternStudioInput {
  /** 工作区作用域会话号；缺省时从本机工程档里取。 */
  readonly scopeSessionId?: string | null | undefined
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

/** 判定任意值是普通对象。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 本机工程档里的作用域会话号；存储缺失或损坏时按没有工作区处理。 */
function storedScopeSessionId(): string | null {
  try {
    const raw = localStorage.getItem(PROJECT_KEY)
    if (raw === null) return null
    const value: unknown = JSON.parse(raw)
    if (!isRecord(value)) return null
    const id = value['scopeSessionId']
    return typeof id === 'string' && id !== '' ? id : null
  } catch {
    // 工程档损坏时不猜会话号：Remote 缺会话号会显式报错，比拿错会话号安全。
    return null
  }
}

/**
 * 取 Studio 作用域会话号：显式传入优先，其次本机工程档里的 `scopeSessionId`。
 * @param explicit - 调用方显式给出的作用域会话号。
 * @returns 会话号，或 null 表示还没有打开任何项目工作区。
 */
export function resolveTemplateScopeSessionId(explicit?: string | null): string | null {
  const given = explicit?.trim() ?? ''
  if (given !== '') return given
  return storedScopeSessionId()
}

/**
 * 用当前页的母版预览 HTML 打开 Prototype Studio 的模板精调模式。
 * @param input - 作用域会话号、设计风格、当前页母版、亮暗与母版清单。
 * @returns 打开结果；失败时带可展示原因。
 */
export async function openPatternInStudio(input: OpenPatternStudioInput): Promise<OpenPatternStudioResult> {
  const sessionId = resolveTemplateScopeSessionId(input.scopeSessionId)
  if (sessionId === null) return { ok: false, reason: input.t('protoTpl.studioNeedsProject') }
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
    await seedTemplateStage(sessionId, html)
    await openStudio({ requirementId: TEMPLATE_SCOPE_ID, sessionId, html, beforeHtml: html })
    return { ok: true }
  } catch (cause: unknown) {
    return { ok: false, reason: input.t('prototypePage.openFailed', { detail: causeText(cause) }) }
  }
}
