/** 内置岗位专属模型绑定：人才库按 preset 记住模型，新建该岗位会话时自动生效。 */

import { useCallback, useEffect, useState } from 'react'
import { currentPresetId } from './model.ts'

/** 岗位可选的一档思考等级；undefined 表示跟随全局/模型默认。 */
export type RoleReasoningEffort = 'off' | 'low' | 'medium' | 'high'

/** 一个岗位的模型绑定。 */
export interface RoleModelBinding {
  readonly provider: string
  readonly model: string
  /** 选择时的展示名；模型目录暂时读不到时仍能显示。 */
  readonly label?: string
  /** 该岗位新建会话时默认使用的思考等级；undefined 表示跟随全局。 */
  readonly reasoningEffort?: RoleReasoningEffort
}

/** 合法思考等级；旧数据里的未知值直接忽略。 */
const ROLE_EFFORTS: readonly RoleReasoningEffort[] = ['off', 'low', 'medium', 'high']

/** preset id → 模型绑定；键已用 {@link currentPresetId} 归一化。 */
export type RoleModelMap = Readonly<Record<string, RoleModelBinding>>

/** 本机存储键。 */
export const ROLE_MODELS_STORAGE_KEY = 'lcoder.talents.roleModels.v1'

/** 同窗口内绑定的变更事件；其它窗口靠 `storage` 事件同步。 */
export const ROLE_MODELS_CHANGED_EVENT = 'lcoder:role-models-changed'

/** 页面的岗位模型绑定状态与写入口。 */
export interface RoleModelsHandle {
  readonly map: RoleModelMap
  set(presetId: string, binding: RoleModelBinding | null): void
  clearAll(): void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 取本机存储。
 * @returns localStorage；隐私模式或宿主禁用时为 undefined。
 */
function storeOf(): Storage | undefined {
  try {
    return globalThis.localStorage
  } catch (error: unknown) {
    void error
    return undefined
  }
}

/**
 * 解析一条存储里的绑定。
 * @param value - 未知结构。
 * @returns 合法的绑定；只有一半模型字段或什么都没有时 undefined。
 */
function bindingOf(value: unknown): RoleModelBinding | undefined {
  if (!isRecord(value)) return undefined
  const provider = typeof value.provider === 'string' ? value.provider.trim() : ''
  const model = typeof value.model === 'string' ? value.model.trim() : ''
  const reasoningEffort = ROLE_EFFORTS.find(effort => effort === value.reasoningEffort)
  // 只配置了思考等级、模型仍跟随全局时，也保留这一条；模型串只写了一半则视为旧数据损坏。
  if (provider === '' && model === '') {
    return reasoningEffort === undefined ? undefined : { provider: '', model: '', reasoningEffort }
  }
  if (provider === '' || model === '') return undefined
  const label = typeof value.label === 'string' ? value.label.trim() : ''
  return {
    provider,
    model,
    ...(label === '' ? {} : { label }),
    ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
  }
}

/**
 * 读本机全部岗位模型绑定。
 *
 * 键统一归一化到当前 preset 命名，旧前缀 `lcoder-*` 的绑定仍能命中；
 * JSON 损坏或存储不可用时安全降级为空对象。
 * @returns 归一化后的绑定表。
 */
export function readRoleModels(): RoleModelMap {
  const store = storeOf()
  if (store === undefined) return {}
  let raw: string | null = null
  try {
    raw = store.getItem(ROLE_MODELS_STORAGE_KEY)
  } catch (error: unknown) {
    void error
    return {}
  }
  if (raw === null || raw.trim() === '') return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error: unknown) {
    void error
    return {}
  }
  if (!isRecord(parsed)) return {}
  const map: Record<string, RoleModelBinding> = {}
  for (const [key, value] of Object.entries(parsed)) {
    const presetId = currentPresetId(key.trim())
    const binding = bindingOf(value)
    if (presetId === '' || binding === undefined) continue
    map[presetId] = binding
  }
  return map
}

/**
 * 写回绑定表并通知同窗口的订阅者。
 * @param map - 归一化后的完整绑定表；空表时删键。
 */
function writeRoleModels(map: RoleModelMap): void {
  const store = storeOf()
  if (store !== undefined) {
    try {
      if (Object.keys(map).length === 0) store.removeItem(ROLE_MODELS_STORAGE_KEY)
      else store.setItem(ROLE_MODELS_STORAGE_KEY, JSON.stringify(map))
    } catch (error: unknown) {
      // 配额满或被禁用：绑定只在本轮事件里生效，不阻断界面。
      void error
    }
  }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(ROLE_MODELS_CHANGED_EVENT))
}

/**
 * 给一个内置岗位设置专属模型。
 * @param presetId - preset id；旧前缀会自动归一化。
 * @param binding - 新绑定；null 表示清除并回到全局默认。
 */
export function setRoleModel(presetId: string, binding: RoleModelBinding | null): void {
  const id = currentPresetId(presetId.trim())
  if (id === '') return
  const next: Record<string, RoleModelBinding> = {}
  const current = readRoleModels()[id]
  // 换模型时保留已经配置的思考等级；只有显式传了等级才覆盖。
  const effort = binding?.reasoningEffort ?? current?.reasoningEffort
  for (const [key, value] of Object.entries(readRoleModels())) {
    if (key !== id) next[key] = value
  }
  if (binding !== null) {
    next[id] = effort === undefined ? binding : { ...binding, reasoningEffort: effort }
  } else if (effort !== undefined) {
    // 模型回到跟随全局时，岗位的思考等级仍可独立生效。
    next[id] = { provider: '', model: '', reasoningEffort: effort }
  }
  writeRoleModels(next)
}

/**
 * 只改岗位的默认思考等级，保留已有模型选择。
 * @param presetId - preset id；旧前缀会自动归一化。
 * @param effort - 新等级；undefined 表示跟随全局并清除这一项。
 */
export function setRoleReasoning(presetId: string, effort: RoleReasoningEffort | undefined): void {
  const id = currentPresetId(presetId.trim())
  if (id === '') return
  const next: Record<string, RoleModelBinding> = {}
  const current = readRoleModels()[id]
  for (const [key, value] of Object.entries(readRoleModels())) {
    if (key !== id) next[key] = value
  }
  if (current === undefined) {
    if (effort !== undefined) next[id] = { provider: '', model: '', reasoningEffort: effort }
  } else {
    const modelOnly = {
      provider: current.provider,
      model: current.model,
      ...(current.label === undefined ? {} : { label: current.label }),
    }
    const hasModel = current.provider !== '' && current.model !== ''
    if (effort !== undefined) next[id] = { ...modelOnly, reasoningEffort: effort }
    else if (hasModel) next[id] = modelOnly
  }
  writeRoleModels(next)
}

/**
 * 内置岗位缺省推荐的思考等级；没有推荐时返回 undefined。
 * @param agentPreset - 会话 preset id。
 * @returns 推荐等级；原型设计师默认低，兼顾出图速度。
 */
export function recommendedReasoningEffort(agentPreset?: string): RoleReasoningEffort | undefined {
  if (agentPreset === undefined) return undefined
  return currentPresetId(agentPreset.trim()) === 'maniu-prototype' ? 'low' : undefined
}

/**
 * 清除全部岗位绑定，所有内置岗位回到全局默认。
 */
export function clearAllRoleModels(): void {
  writeRoleModels({})
}

/**
 * 查一个岗位的专属模型。
 * @param agentPreset - 会话头记录的 preset id；旧前缀会自动归一化。
 * @returns 命中的绑定；没有绑定时 null。
 */
export function resolveRoleModel(agentPreset?: string): RoleModelBinding | null {
  if (agentPreset === undefined) return null
  const id = currentPresetId(agentPreset.trim())
  if (id === '') return null
  return readRoleModels()[id] ?? null
}

/**
 * 订阅岗位模型绑定的 React Hook。
 *
 * 同窗口靠 {@link ROLE_MODELS_CHANGED_EVENT} 刷新，其它窗口靠 `storage` 事件，
 * 因此 Studio 等独立窗口始终读到最新绑定。
 * @returns 当前绑定表与写入动作。
 */
export function useRoleModels(): RoleModelsHandle {
  const [map, setMap] = useState<RoleModelMap>(() => readRoleModels())
  useEffect(() => {
    const sync = (): void => { setMap(readRoleModels()) }
    const onStorage = (event: StorageEvent): void => {
      if (event.key === null || event.key === ROLE_MODELS_STORAGE_KEY) sync()
    }
    window.addEventListener(ROLE_MODELS_CHANGED_EVENT, sync)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener(ROLE_MODELS_CHANGED_EVENT, sync)
      window.removeEventListener('storage', onStorage)
    }
  }, [])
  const set = useCallback((presetId: string, binding: RoleModelBinding | null): void => {
    setRoleModel(presetId, binding)
  }, [])
  const clearAll = useCallback((): void => { clearAllRoleModels() }, [])
  return { map, set, clearAll }
}
