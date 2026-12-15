/** 只读盘点慢牛的宿主依赖。候选代码只从本机 Git 对象库读取，不检出、不执行。 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'
import { engine } from '../../packages/maniu/desktop/src/engine.ts'
import { RELEASE_PROFILE_SOURCES } from '../../packages/maniu/desktop/src/profile.ts'
import { restoredRoots } from './engine-footprint.mjs'

const root = resolve(import.meta.dirname, '../..')
const read = path => readFileSync(join(root, path), 'utf8')
const digest = value => createHash('sha256').update(value).digest('hex')
const git = (...args) => execFileSync('git', args, {
  cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 30000,
}).trimEnd()
const sorted = names => [...new Set(names)].sort()

/**
 * @returns 代码基线、依赖、profile、远程白名单与被重新引入的组件。
 */
export function auditEngine() {
  const files = git('ls-files', '-z', '--cached', '--others', '--exclude-standard').split('\0').filter(Boolean)
  const imports = {}
  const manifests = {}
  for (const name of ['client', 'desktop', 'kernel']) {
    const dir = 'packages/maniu/' + name
    const pkg = JSON.parse(read(dir + '/package.json'))
    manifests[name] = sorted(Object.keys({ ...pkg.dependencies, ...pkg.peerDependencies, ...pkg.devDependencies })
      .filter(key => key.startsWith('@deepseek-ai/')))
    const paths = files.filter(path => path.startsWith(dir + '/src/') && /\.tsx?$/u.test(path))
    imports[name] = sorted(paths.flatMap(path => ts.preProcessFile(read(path)).importedFiles
      .map(file => file.fileName).filter(key => key.startsWith('@deepseek-ai/'))))
  }
  const profiles = RELEASE_PROFILE_SOURCES.map(name => {
    const source = read('maniu/' + name).replaceAll('\r\n', '\n')
    const plugins = [...source.matchAll(/^\s*(?:-\s*)?name:\s*['"]?(@(?:deepseek-ai|maniu)\/[\w./-]+)/gmu)]
    return { name, sha256: digest(source), plugins: sorted(plugins.map(match => match[1])) }
  })
  const bridge = read('packages/maniu/desktop/src/link.ts')
  const operations = {}
  for (const id of ['UNARY_ALLOWED', 'STREAM_ALLOWED', 'FORWARDED_EVENTS', 'FORWARDED_WATERFALLS']) {
    const list = bridge.split('const ' + id + ' = new Set([')[1]?.split('])')[0]
    if (!list) throw new Error('无法提取桌面白名单 ' + id)
    operations[id] = sorted([...list.matchAll(/'([^']+)'/gu)].map(match => match[1]))
  }
  const cliVersion = JSON.parse(read('apps/cli/package.json')).version
  if (cliVersion !== engine.version) throw new Error('DSH 源码与锁定版本不一致')
  const extensions = git('diff', '--name-only', '--no-renames', '--diff-filter=M', engine.upstream, '--',
    'packages', 'apps').split('\n').filter(file => file.includes('/src/'))
  return {
    fork: git('rev-parse', 'HEAD'), dirty: Boolean(git('status', '--porcelain', '--', 'packages', 'apps', 'maniu', 'pnpm-lock.yaml')),
    engine, lockSha256: digest(read('pnpm-lock.yaml').replaceAll('\r\n', '\n')),
    manifests, imports, profiles, operations, extensions, restored: restoredRoots(files),
  }
}

/**
 * @param {string[]} consumers 人才插件中直接调用 agentPresets 的源码。
 * @param {string} registry 候选版预设注册表源码。
 * @returns 找不到对应公开实例方法的调用名。签名和行为仍需构建与运行验证。
 */
export function missingPresetMethods(consumers, registry) {
  const parse = text => ts.createSourceFile('input.ts', text, ts.ScriptTarget.Latest)
  const required = new Set()
  function visit(node) {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const owner = node.expression.expression
      if (ts.isPropertyAccessExpression(owner) && owner.name.text === 'agentPresets') {
        required.add(node.expression.name.text)
      }
    }
    ts.forEachChild(node, visit)
  }
  for (const consumer of consumers) visit(parse(consumer))
  const service = parse(registry).statements.find(node =>
    ts.isClassDeclaration(node) && node.name?.text === 'AgentPresetRegistry')
  if (!service) throw new Error('未找到候选版 AgentPresetRegistry 类声明')
  const hidden = ts.ModifierFlags.Private | ts.ModifierFlags.Protected | ts.ModifierFlags.Static
  for (const member of service.members) {
    if (ts.isMethodDeclaration(member) && !(ts.getCombinedModifierFlags(member) & hidden)) {
      required.delete(member.name.text)
    }
  }
  return [...required].sort()
}

/**
 * @param {string} commit GitHub 标签指向的提交。
 * @param {ReturnType<typeof auditEngine>} audit 本地依赖盘点。
 * @returns 缓存候选的静态阻塞项。远程标签不触发源码下载。
 */
export function inspectCandidate(commit, audit) {
  if (!/^[0-9a-f]{40}$/u.test(commit)) throw new Error('候选提交无效')
  if (!git('rev-parse', '--disambiguate=' + commit)) return { status: 'uncached' }
  const source = path => git('show', commit + ':' + path)
  const names = git('grep', '-h', '-E', '"name":[[:space:]]*"@deepseek-ai/', commit, '--',
    'packages/*/*/package.json', 'vendor/*/package.json', 'apps/*/package.json')
  const available = new Set([...names.matchAll(/"name":\s*"(@deepseek-ai\/[^"]+)"/gu)].map(match => match[1]))
  const required = sorted([...Object.values(audit.manifests).flat(), ...Object.values(audit.imports).flat(),
    ...audit.profiles.flatMap(file => file.plugins)]
    .filter(name => name.startsWith('@deepseek-ai/')).map(name => name.split('/').slice(0, 2).join('/')))
  const missingPackages = required.filter(name => !available.has(name))
  const registry = source('packages/preset/agent-preset-registry/src/index.ts')
  const blockers = missingPackages.map(name => '缺少宿主包 ' + name)
  const consumers = ['service', 'policy'].map(name => read('packages/maniu/kernel/src/talents/' + name + '.ts'))
  const missing = missingPresetMethods(consumers, registry)
  if (missing.length) blockers.push('人才插件缺少公开方法 ' + missing.join('、'))
  const controller = source('packages/api/session-controller/src/index.ts')
  if (audit.engine.catalog === 'session/modelCatalog' && !controller.includes('modelCatalog(')) {
    blockers.push('模型目录需要迁移到新接口')
  }
  return { status: blockers.length ? 'blocked' : 'needs-runtime-tests', blockers }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = auditEngine()
  console.log(JSON.stringify(report, null, 2))
  if (report.restored.length) process.exitCode = 1
}
