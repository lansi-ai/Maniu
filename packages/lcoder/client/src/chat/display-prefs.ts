/** 对话阅读排版偏好（宽度、字号、字重、间距），统一由设置页调节并持久化到 localStorage。 */

import { useEffect, useState } from 'react'

export type ChatWidthMode = 'narrow' | 'medium' | 'wide'
export type ChatFontSize = 'sm' | 'md' | 'lg'
export type ChatFontWeight = 'light' | 'normal' | 'medium'
export type ChatSpacing = 'compact' | 'comfy' | 'relaxed'

export interface ChatDisplayPrefs {
  readonly width: ChatWidthMode
  readonly fontSize: ChatFontSize
  readonly fontWeight: ChatFontWeight
  readonly spacing: ChatSpacing
}

const STORAGE_KEY = 'lcoder.chat.display'
const CHANGE_EVENT = 'lcoder:chat-display'

export const DEFAULT_CHAT_DISPLAY_PREFS: ChatDisplayPrefs = {
  width: 'medium',
  fontSize: 'md',
  fontWeight: 'light',
  spacing: 'comfy',
}

/**
 * 读取持久化的对话排版偏好。
 * @returns 已保存的或默认的排版偏好。
 */
export function readChatDisplayPrefs(): ChatDisplayPrefs {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (raw === null) return DEFAULT_CHAT_DISPLAY_PREFS
    const parsed = JSON.parse(raw) as Partial<ChatDisplayPrefs>
    return {
      width: parsed.width === 'narrow' || parsed.width === 'medium' || parsed.width === 'wide'
        ? parsed.width
        : DEFAULT_CHAT_DISPLAY_PREFS.width,
      fontSize: parsed.fontSize === 'sm' || parsed.fontSize === 'md' || parsed.fontSize === 'lg'
        ? parsed.fontSize
        : DEFAULT_CHAT_DISPLAY_PREFS.fontSize,
      fontWeight: parsed.fontWeight === 'light' || parsed.fontWeight === 'normal' || parsed.fontWeight === 'medium'
        ? parsed.fontWeight
        : DEFAULT_CHAT_DISPLAY_PREFS.fontWeight,
      spacing: parsed.spacing === 'compact' || parsed.spacing === 'comfy' || parsed.spacing === 'relaxed'
        ? parsed.spacing
        : DEFAULT_CHAT_DISPLAY_PREFS.spacing,
    }
  } catch {
    // 无痕或受限环境忽略本地存储读取失败
    return DEFAULT_CHAT_DISPLAY_PREFS
  }
}

/**
 * 局部更新并持久化对话排版偏好，同时通知同窗口监听者。
 * @param patch - 要更新的字段。
 * @returns 更新后的完整偏好。
 */
export function writeChatDisplayPrefs(patch: Partial<ChatDisplayPrefs>): ChatDisplayPrefs {
  const next: ChatDisplayPrefs = { ...readChatDisplayPrefs(), ...patch }
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
    window.dispatchEvent(new Event(CHANGE_EVENT))
  } catch {
    // 忽略本地存储写入失败
  }
  return next
}

/**
 * 订阅对话排版偏好。
 * @returns 当前排版偏好，设置页改动后即时同步到对话页。
 */
export function useChatDisplayPrefs(): ChatDisplayPrefs {
  const [prefs, setPrefs] = useState<ChatDisplayPrefs>(readChatDisplayPrefs)

  useEffect(() => {
    const sync = (): void => { setPrefs(readChatDisplayPrefs()) }
    window.addEventListener(CHANGE_EVENT, sync)
    window.addEventListener('storage', sync)
    return () => {
      window.removeEventListener(CHANGE_EVENT, sync)
      window.removeEventListener('storage', sync)
    }
  }, [])

  return prefs
}
