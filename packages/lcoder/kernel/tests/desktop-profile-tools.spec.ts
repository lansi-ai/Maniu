/**
 * 模型可见的写文件/执行命令工具的配置自检。
 *
 * 事实来源有两层：
 *   - host-only profile 在宿主机面关掉 `tool-fs` / `tool-fs-search` / `tool-bash` /
 *     `tool-pwsh` / `tool-jobs` / `tool-skill` / `tool-workflow`，改由 preset 自己挂；
 *   - LCoder 的十二个 preset 只挂 persona、ask-user、compaction、kernel 与 subagent，
 *     原型角色另挂 tool-todo。
 *
 * 任何一层改了，模型就会重新拿到 `read` / `write` / `edit` / `bash` / `pwsh`，绕过
 * `file_edit` 的规格根写入闸与 `cmd_run` 的命令登记。这里把两层都钉住。
 */
import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

const PROFILE = readFileSync(new URL('../../../../lcoder/desktop-profile.patch.yml', import.meta.url), 'utf8')
const SLICE = readFileSync(new URL('../../../../lcoder/desktop-profile.slice.yml', import.meta.url), 'utf8')
const HOST_ONLY = readFileSync(new URL('../../../../lcoder/host-only-profile.patch.yml', import.meta.url), 'utf8')

/** 上游宿主机面必须关掉的行：留一行给模型，就能绕过受控写入口。 */
const HOST_PLANE_OFF_ROWS: readonly string[] = [
  'tool-bash',
  'tool-pwsh',
  'tool-fs',
  'tool-fs-search',
  'tool-jobs',
  'tool-skill',
  'tool-workflow',
]

/** 上游没法自己关、必须由 profile 关掉的角色 preset：它们会挂 tool-fs / tool-bash。 */
const UPSTREAM_PRESETS: readonly string[] = ['preset-standard', 'preset-ptc', 'preset-cordis']

/** LCoder preset 允许挂的插件：写文件与执行命令只能经 `@maniu/kernel`。 */
const PRESET_PLUGIN_ALLOWLIST: readonly string[] = [
  '@deepseek-ai/dsh-persona',
  '@deepseek-ai/dsh-tool-ask-user',
  'cordis:group',
  '@deepseek-ai/dsh-compaction-basic',
  '@maniu/kernel',
  '@deepseek-ai/dsh-tool-subagent',
]

/** 只给原型角色追加的工具插件：多步骤原型修改的清单。 */
const PROTOTYPE_ONLY_PLUGINS: readonly string[] = ['@deepseek-ai/dsh-tool-todo']
const PROTOTYPE_PRESET = 'preset-maniu-prototype'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 扁平化补丁里的行：顶层行与 `- insert:` 下的行都算，其余嵌套配置不看。 */
function rowsOf(value: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(value)) return []
  const rows: Array<Record<string, unknown>> = []
  for (const entry of value) {
    if (!isRecord(entry)) continue
    if (Array.isArray(entry.insert)) {
      for (const nested of entry.insert) if (isRecord(nested)) rows.push(nested)
      continue
    }
    if (typeof entry.id === 'string') rows.push(entry)
  }
  return rows
}

/** 收集一个子树里所有插件行的 `name`；隔离组也走同一条路。 */
function pluginNames(value: unknown, out: string[]): void {
  if (Array.isArray(value)) {
    for (const entry of value) pluginNames(entry, out)
    return
  }
  if (!isRecord(value)) return
  if (typeof value.name === 'string') out.push(value.name)
  for (const nested of Object.values(value)) pluginNames(nested, out)
}

/** 在子树里找指定包名的插件行；隔离组也走同一条路。 */
function findPlugin(value: unknown, name: string): Record<string, unknown> | undefined {
  if (Array.isArray(value)) {
    for (const entry of value) {
      const found = findPlugin(entry, name)
      if (found !== undefined) return found
    }
    return undefined
  }
  if (!isRecord(value)) return undefined
  if (value.name === name) return value
  for (const nested of Object.values(value)) {
    const found = findPlugin(nested, name)
    if (found !== undefined) return found
  }
  return undefined
}

describe('桌面 profile 的模型可见写文件与执行命令工具', () => {
  const profileRows = rowsOf(parse(PROFILE))
  const sliceRows = rowsOf(parse(SLICE))
  const presets = profileRows.filter(row => row.name === '@deepseek-ai/dsh-agent-preset')

  it('十二个 LCoder preset 各挂 kernel', () => {
    expect(presets).toHaveLength(12)
    for (const preset of presets) {
      const names: string[] = []
      pluginNames(isRecord(preset.config) ? preset.config.plugins : undefined, names)
      expect(names, `${String(preset.id)} 缺 @maniu/kernel`).toContain('@maniu/kernel')
    }
  })

  it('LCoder preset 只挂受控插件，没有上游 read / write / edit / bash / pwsh', () => {
    for (const preset of presets) {
      const names: string[] = []
      pluginNames(isRecord(preset.config) ? preset.config.plugins : undefined, names)
      const extra = [...new Set(names.filter(name => !PRESET_PLUGIN_ALLOWLIST.includes(name)
        && !(preset.id === PROTOTYPE_PRESET && PROTOTYPE_ONLY_PLUGINS.includes(name))))]
      expect(
        extra,
        `${String(preset.id)} 挂了白名单外的插件；写文件与执行命令只能经 @maniu/kernel`,
      ).toEqual([])
    }
  })

  it('只有原型角色挂 todo_write，且保持单活跃项纪律', () => {
    for (const preset of presets) {
      const plugins = isRecord(preset.config) ? preset.config.plugins : undefined
      const names: string[] = []
      pluginNames(plugins, names)
      const todoRows = names.filter(name => PROTOTYPE_ONLY_PLUGINS.includes(name))
      if (preset.id !== PROTOTYPE_PRESET) {
        // 其它内置角色的工具面保持不变：intake / architect / pm / dev / git / ops /
        // review / scheduler / flow / manager / requirement-editor 都不拿 todo_write。
        expect(todoRows, `${String(preset.id)} 不应挂 todo 工具`).toEqual([])
        continue
      }
      expect(todoRows).toEqual(['@deepseek-ai/dsh-tool-todo'])
      const todo = findPlugin(plugins, '@deepseek-ai/dsh-tool-todo')
      expect(isRecord(todo?.config) ? todo.config.allowParallelInProgress : undefined).toBe(false)
    }
  })

  it.each(HOST_PLANE_OFF_ROWS)('host-only profile 在宿主机面关掉 %s', (id) => {
    const row = rowsOf(parse(HOST_ONLY)).find(candidate => candidate.id === id)
    expect(row, `host-only profile 缺 ${id} 行`).toBeDefined()
    expect(row?.disabled).toBe(true)
  })

  it.each(UPSTREAM_PRESETS)('profile 关掉上游 %s（它会挂 file_edit / cmd_run 的等价物）', (id) => {
    const row = [...profileRows, ...sliceRows].find(candidate => candidate.id === id)
    expect(row, `profile 与 slice 都没有 ${id} 行`).toBeDefined()
    expect(row?.disabled, `${id} 没被关掉`).toBe(true)
  })

  it('slice 把默认角色改到 maniu，新会话不回落到上游 standard', () => {
    const row = sliceRows.find(candidate => candidate.id === 'agent-preset-registry')
    expect(isRecord(row?.config) ? row.config.default : undefined).toBe('maniu')
  })
})
