/**
 * 慢牛引擎独立同步脚本：从本地缓存的上游 Git 提交按最小依赖闭包同步 DSH 引擎包，
 * 拒绝恢复已裁剪工作区，不执行整仓 Git 合并。
 *
 * 用法：node maniu/scripts/engine-sync.mjs [--commit <sha>] [--dry-run]
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { engine } from '../../packages/maniu/desktop/src/engine.ts'
import removed from '../pruned-packages.json' with { type: 'json' }

const root = resolve(import.meta.dirname, '../..')
const prunedPaths = new Set(Object.keys(removed))
const prunedNames = new Set(Object.values(removed))

const git = (...args) => execFileSync('git', args, {
  cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
}).trimEnd()

const SKIP_CLI_BUNDLES = new Set([
  'packages/bundle/acp-app',
  'packages/bundle/sdk-app',
  'packages/bundle/sdk-minimal',
  'packages/bundle/sdk-preset',
  'packages/bundle/headless',
  'packages/bundle/web-app',
  'packages/connector/cli-account',
])

const EXTRA_SEEDS = [
  'packages/typert/generator',
  'vendor/hmr',
  'vendor/logger-console',
  'packages/boot/plugin-market',
  'packages/extensions/cordis-host-runner',
  'packages/experimental/exec-host',
  'packages/experimental/tool-exec-host',
  'packages/test-support/agent-loop-testkit',
  'packages/test-support/llm-mock-server',
  'packages/test-support/llm-replay',
  'packages/test-support/loader-smoke',
  'packages/test-support/session-snapshot',
  'packages/test-support/tool-testkit',
]

function readUpstreamPackages(commit) {
  const files = git('ls-tree', '-r', '--name-only', commit, 'packages', 'apps', 'vendor', 'native')
    .split('\n')
    .filter(p => /^(?:packages\/[^/]+\/[^/]+|apps\/[^/]+|vendor\/[^/]+|native\/system(?:\/packages\/[^/]+)?)\/package\.json$/u.test(p))
  const batchInput = files.map(f => `${commit}:${f}`).join('\n') + '\n'
  const out = execFileSync('git', ['cat-file', '--batch'], {
    cwd: root, input: batchInput, maxBuffer: 64 * 1024 * 1024,
  })
  const nameToDir = new Map()
  const dirToPkg = new Map()
  let offset = 0
  for (const file of files) {
    const nl = out.indexOf(10, offset)
    const size = Number.parseInt(out.subarray(offset, nl).toString('utf8').split(' ')[2], 10)
    offset = nl + 1
    const body = out.subarray(offset, offset + size).toString('utf8')
    offset += size + 1
    const dir = file.slice(0, -'/package.json'.length)
    const pkg = JSON.parse(body)
    if (pkg.name) nameToDir.set(pkg.name, dir)
    dirToPkg.set(dir, pkg)
  }
  return { nameToDir, dirToPkg }
}

function computeClosure(nameToDir, dirToPkg) {
  const seeds = [...EXTRA_SEEDS]
  for (const name of ['client', 'desktop', 'kernel']) {
    const pkg = JSON.parse(readFileSync(join(root, 'packages/maniu', name, 'package.json'), 'utf8'))
    const deps = { ...pkg.dependencies, ...pkg.peerDependencies, ...pkg.devDependencies }
    for (const [depName, ver] of Object.entries(deps)) {
      if (typeof ver === 'string' && ver.startsWith('workspace:')) {
        const dir = nameToDir.get(depName)
        if (dir) seeds.push(dir)
      }
    }
  }
  const visited = new Set(seeds.filter(dir => dirToPkg.has(dir)))
  const queue = [...visited]
  while (queue.length > 0) {
    const dir = queue.shift()
    const pkg = dirToPkg.get(dir)
    if (!pkg) continue
    const deps = { ...pkg.dependencies, ...pkg.optionalDependencies, ...pkg.peerDependencies }
    for (const [depName, ver] of Object.entries(deps)) {
      if (typeof ver !== 'string' || !ver.startsWith('workspace:')) continue
      const target = nameToDir.get(depName)
      if (!target) continue
      if (dir === 'apps/cli') {
        if (SKIP_CLI_BUNDLES.has(target)) continue
        if (target.startsWith('packages/experimental/')
          || target.startsWith('packages/computer-use/')
          || target.startsWith('packages/client/ui-')
          || target.startsWith('packages/extensions/')) continue
      }
      if (!visited.has(target)) {
        visited.add(target)
        queue.push(target)
      }
    }
  }
  // native/system/packages/entry needs native/system build scripts
  if (visited.has('native/system/packages/entry') && dirToPkg.has('native/system')) {
    visited.add('native/system')
  }
  return visited
}

function filterWorkspaceDeps(manifest, allowedNames) {
  let changed = false
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    const section = manifest[field]
    if (!section || typeof section !== 'object') continue
    for (const [depName, ver] of Object.entries(section)) {
      if (typeof ver === 'string' && ver.startsWith('workspace:') && !allowedNames.has(depName)) {
        delete section[depName]
        changed = true
      }
    }
  }
  return changed
}

function pruneTsconfigReferences(filePath) {
  if (!existsSync(filePath)) return false
  const raw = readFileSync(filePath, 'utf8')
  const dir = dirname(filePath)
  const lines = raw.split(/\r?\n/u)
  let changed = false
  const kept = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    // Single-line: { "path": "..." }
    const single = /\{\s*"path":\s*"([^"]+)"\s*\}/u.exec(line)
    if (single) {
      const refPath = resolve(dir, single[1])
      if (!existsSync(refPath) && !existsSync(join(refPath, 'tsconfig.json'))) {
        changed = true
        continue
      }
    }
    // Multi-line: { \n "path": "..." \n }
    if (line.trim() === '{' && i + 2 < lines.length) {
      const next = /^\s*"path":\s*"([^"]+)"\s*$/u.exec(lines[i + 1])
      const close = /^\s*\},?\s*$/u.test(lines[i + 2])
      if (next && close) {
        const refPath = resolve(dir, next[1])
        if (!existsSync(refPath) && !existsSync(join(refPath, 'tsconfig.json'))) {
          changed = true
          i += 2
          continue
        }
      }
    }
    kept.push(line)
  }
  if (!changed) return false
  const text = kept.join('\n').replace(/,(\s*\n\s*\])/gu, '$1')
  writeFileSync(filePath, text)
  return true
}

function pruneAllPackageTsconfigs() {
  const files = git('ls-files', '--cached', '--others', '--exclude-standard',
    'packages/*/*/tsconfig*.json', 'apps/*/tsconfig*.json', 'vendor/*/tsconfig*.json')
    .split('\n').filter(Boolean)
  let count = 0
  for (const rel of files) {
    if (pruneTsconfigReferences(join(root, rel))) count++
  }
  console.log(`已清理 ${count} 个包级 tsconfig 的闭包外项目引用`)
}

function syncTsconfigBase(commit) {
  const filePath = join(root, 'tsconfig.base.json')
  const cur = readFileSync(filePath, 'utf8')
  const maniuLines = cur.split(/\r?\n/u).filter(line => line.includes('@maniu/'))
  const up = git('show', `${commit}:tsconfig.base.json`)
  const filtered = []
  for (const line of up.split(/\r?\n/u)) {
    const m = /^\s*"([^"]+)":\s*\["(\.\/[^"]+)"\]/u.exec(line)
    if (m) {
      const target = m[2].replace(/\/\*$/u, '')
      if (!existsSync(resolve(root, target))) continue
    }
    filtered.push(line)
  }
  const beginIdx = filtered.findIndex(line => line.includes('BEGIN generated package aliases'))
  if (beginIdx < 0) throw new Error('upstream tsconfig.base.json 缺少 BEGIN 标记')
  filtered.splice(beginIdx, 0, ...maniuLines)
  writeFileSync(filePath, filtered.join('\n').replace(/,(\s*\n\s*\})/gu, '$1') + '\n')
  console.log(`已同步 tsconfig.base.json（保留 ${maniuLines.length} 条 Maniu 别名）`)
}

function main() {
  const { values } = parseArgs({
    options: {
      commit: { type: 'string', default: engine.upstream },
      'dry-run': { type: 'boolean', default: false },
      'tsconfig-only': { type: 'boolean', default: false },
      'prune-refs': { type: 'boolean', default: false },
    },
  })
  const commit = values.commit
  if (!/^[0-9a-f]{40}$/u.test(commit)) throw new Error(`无效提交号: ${commit}`)
  if (values['prune-refs']) {
    pruneAllPackageTsconfigs()
    return
  }
  if (values['tsconfig-only']) {
    pruneAllPackageTsconfigs()
  syncTsconfigBase(commit)
    return
  }
  const { nameToDir, dirToPkg } = readUpstreamPackages(commit)
  const closure = computeClosure(nameToDir, dirToPkg)

  const violations = [...closure].filter(dir => prunedPaths.has(dir) || prunedNames.has(dirToPkg.get(dir)?.name))
  if (violations.length > 0) {
    throw new Error(`最小依赖闭包包含已裁剪包，拒绝同步:\n${violations.join('\n')}`)
  }

  const currentNonManiu = git('ls-files',
    'packages/*/*/package.json', 'apps/*/package.json', 'vendor/*/package.json',
    'native/system/package.json', 'native/system/packages/*/package.json')
    .split('\n').filter(Boolean)
    .map(p => p.slice(0, -'/package.json'.length))
    .filter(d => !d.startsWith('packages/maniu/'))

  const toRemove = currentNonManiu.filter(d => !closure.has(d)).sort()
  const toSync = [...closure].sort()
  console.log(`目标提交: ${commit}`)
  console.log(`同步引擎包: ${toSync.length} 个，移除多余包: ${toRemove.length} 个，已裁剪回流: 0 个`)
  if (values['dry-run']) {
    console.log('Dry-run 结束。移除列表:', toRemove)
    return
  }

  // 1. Remove obsolete/unused upstream package directories
  for (const dir of toRemove) {
    const abs = join(root, dir)
    if (existsSync(abs)) rmSync(abs, { recursive: true, force: true })
  }

  // 2. Replace synced engine directories cleanly from commit
  // Sort so parent dirs (native/system) are handled without wiping children
  const syncRoots = toSync.filter(dir => !toSync.some(other => other !== dir && dir.startsWith(other + '/')))
  for (const dir of syncRoots) {
    const abs = join(root, dir)
    if (existsSync(abs)) rmSync(abs, { recursive: true, force: true })
  }
  for (let i = 0; i < syncRoots.length; i += 40) {
    const batch = syncRoots.slice(i, i + 40)
    execFileSync('git', ['checkout', commit, '--', ...batch], { cwd: root, stdio: 'inherit' })
  }

  // 3. Also sync patches/ from upstream commit
  const patchesDir = join(root, 'patches')
  if (existsSync(patchesDir)) rmSync(patchesDir, { recursive: true, force: true })
  execFileSync('git', ['checkout', commit, '--', 'patches'], { cwd: root, stdio: 'inherit' })

  // 4. Compute allowed workspace package names (synced engine + maniu packages)
  const allowedNames = new Set(['@maniu/client', '@maniu/desktop', '@maniu/kernel'])
  for (const dir of closure) {
    const pkg = dirToPkg.get(dir)
    if (pkg?.name) allowedNames.add(pkg.name)
  }

  // 5. Filter out-of-closure workspace deps from all synced package.json (e.g., devDeps & apps/cli optional bundles)
  let filteredCount = 0
  for (const dir of closure) {
    const pkgPath = join(root, dir, 'package.json')
    if (!existsSync(pkgPath)) continue
    const manifest = JSON.parse(readFileSync(pkgPath, 'utf8'))
    if (filterWorkspaceDeps(manifest, allowedNames)) {
      writeFileSync(pkgPath, JSON.stringify(manifest, null, 2) + '\n')
      filteredCount++
    }
  }
  console.log(`已清理 ${filteredCount} 个引擎包的闭包外工作区依赖`)

  // 6. Update root package.json version & filter out-of-closure workspace devDependencies
  const cliPkg = JSON.parse(readFileSync(join(root, 'apps/cli/package.json'), 'utf8'))
  const rootPkgPath = join(root, 'package.json')
  const rootPkg = JSON.parse(readFileSync(rootPkgPath, 'utf8'))
  rootPkg.version = cliPkg.version
  filterWorkspaceDeps(rootPkg, allowedNames)
  writeFileSync(rootPkgPath, JSON.stringify(rootPkg, null, 2) + '\n')

  // 7. Sync project references in tsconfig.host.json & tsconfig.client.json
  for (const name of ['tsconfig.host.json', 'tsconfig.client.json']) {
    const filePath = join(root, name)
    const raw = readFileSync(filePath, 'utf8')
    const lines = raw.split(/\r?\n/u)
    const existingRefs = new Set()
    const kept = lines.filter(line => {
      const m = /\{\s*"path":\s*"([^"]+)"\s*\}/u.exec(line)
      if (!m) return true
      const refPath = resolve(root, m[1])
      if (existsSync(refPath) || existsSync(join(refPath, 'tsconfig.json'))) {
        existingRefs.add(m[1])
        return true
      }
      return false
    })
    let text = kept.join('\n')
    if (name === 'tsconfig.host.json') {
      const toAdd = []
      for (const dir of [...closure].sort()) {
        if (dir === 'native/system') continue
        const hostTsconfig = join(root, dir, 'tsconfig.host.json')
        const plainTsconfig = join(root, dir, 'tsconfig.json')
        const rel = existsSync(hostTsconfig) ? `./${dir}/tsconfig.host.json` : existsSync(plainTsconfig) ? `./${dir}` : undefined
        if (rel && !existingRefs.has(rel)) toAdd.push(`    { "path": "${rel}" }`)
      }
      if (toAdd.length > 0) {
        text = text.replace(/(\s*\{\s*"path":\s*"\.\/apps\/cli"\s*\})/u, `,\n${toAdd.join(',\n')},$1`)
        text = text.replace(/,,/gu, ',')
      }
    }
    text = text.replace(/,(\s*\n\s*\])/gu, '$1')
    writeFileSync(filePath, text)
  }

  pruneAllPackageTsconfigs()
  syncTsconfigBase(commit)
  console.log('引擎同步完成。请检查 pnpm-workspace.yaml，并执行安装、gen-tsconfig-paths 与构建。')
}

main()
