/**
 * 客户端状态棘轮门禁：锁住 useEffect/useRef 水位，并收口待答交互与会话广播的订阅入口。
 * 规则出处在 docs/PROJECT-RULES.md §1.1；本脚本零依赖，供快车道与单测共用。
 */

import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

/** 当前生效的水位上限；水位下降后应同步下调。 */
export const CEILINGS = Object.freeze({ useEffect: 218, useRef: 58 })

/** 允许直接调用 onPendingInteractions/getPendingInteractions 的文件。 */
export const PENDING_STORE_WHITELIST = Object.freeze([
  'packages/maniu/client/src/state/pending-store.ts',
  'packages/maniu/client/src/prototype-studio/bridge.ts',
])

/** 允许直接调用 onSessionsChanged 的文件。 */
export const SESSION_STORE_WHITELIST = Object.freeze([
  'packages/maniu/client/src/state/sessions-store.ts',
])

const HOOK_PATTERNS = {
  useEffect: /\buseEffect\s*\(/g,
  useRef: /\buseRef\s*\(/g,
}

const PENDING_BRIDGE_PATTERN = /\b(onPendingInteractions|getPendingInteractions)\s*\(/
const SESSION_CHANGE_PATTERN = /\bonSessionsChanged\s*\(/
const CATALOG_CALL = /['"`](?:session['"`]\s*,\s*['"`]modelCatalog|models['"`]\s*,\s*['"`]catalog|session\/modelCatalog|models\/catalog)['"`]/

function countMatches(text, pattern) {
  return (text.match(pattern) ?? []).length
}

/**
 * 检查一批源文件是否满足客户端状态棘轮规则。
 * @param {Iterable<{ path: string, text: string }>} files - 仓库相对 posix 路径与其源码。
 * @param {{ ceilings?: { useEffect?: number, useRef?: number } }} [options] - 可覆盖的水位上限。
 * @returns {{ ok: boolean, errors: string[], counts: { useEffect: number, useRef: number } }} 检查结果。
 */
export function checkClientStateRatchet(files, options = {}) {
  const ceilings = { ...CEILINGS, ...options.ceilings }
  const counts = { useEffect: 0, useRef: 0 }
  const errors = []

  for (const file of files) {
    if (CATALOG_CALL.test(file.text)) {
      errors.push(`${file.path}: 模型目录必须通过 engine/models.ts 的 listModels 查询`)
    }
    counts.useEffect += countMatches(file.text, HOOK_PATTERNS.useEffect)
    counts.useRef += countMatches(file.text, HOOK_PATTERNS.useRef)

    if (!PENDING_STORE_WHITELIST.includes(file.path) && PENDING_BRIDGE_PATTERN.test(file.text)) {
      errors.push(
        `${file.path}: 禁止直接调用 onPendingInteractions/getPendingInteractions，待答交互只能经由 packages/maniu/client/src/state/pending-store.ts 订阅`,
      )
    }

    if (!SESSION_STORE_WHITELIST.includes(file.path) && SESSION_CHANGE_PATTERN.test(file.text)) {
      errors.push(
        `${file.path}: 禁止直接调用 onSessionsChanged，会话广播只能收口在 packages/maniu/client/src/state/sessions-store.ts`,
      )
    }
  }

  for (const hook of ['useEffect', 'useRef']) {
    if (counts[hook] > ceilings[hook]) {
      errors.push(
        `${hook} 实测 ${counts[hook]} 次，超过上限 ${ceilings[hook]} 次；新增状态逻辑请改用 TanStack Query / Zustand / XState（见 docs/PROJECT-RULES.md §1.1）`,
      )
    }
  }

  return { ok: errors.length === 0, errors, counts }
}

/** 递归收集目录下的 .ts/.tsx 文件。 */
function collectSources(dir) {
  const sources = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      sources.push(...collectSources(full))
    } else if (entry.isFile() && (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx'))) {
      sources.push(full)
    }
  }
  return sources
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href

if (isMain) {
  const repoRoot = fileURLToPath(new URL('../../', import.meta.url))
  const srcDir = join(repoRoot, 'packages', 'maniu', 'client', 'src')
  const files = collectSources(srcDir).map(full => ({
    path: relative(repoRoot, full).split(sep).join('/'),
    text: readFileSync(full, 'utf8'),
  }))

  const result = checkClientStateRatchet(files)
  if (!result.ok) {
    for (const error of result.errors) {
      console.error(error)
    }
    process.exit(1)
  }

  console.log(
    `客户端状态棘轮：useEffect ${result.counts.useEffect}/${CEILINGS.useEffect}、useRef ${result.counts.useRef}/${CEILINGS.useRef}`,
  )
  if (result.counts.useEffect < CEILINGS.useEffect || result.counts.useRef < CEILINGS.useRef) {
    console.log(
      `水位已下降，建议把 CEILINGS 下调到 ${result.counts.useEffect}/${result.counts.useRef} 收紧门禁`,
    )
  }
}
