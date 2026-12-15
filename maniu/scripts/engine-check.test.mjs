/** 引擎监测与裁剪门禁的可离线回归。 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { auditEngine, missingPresetMethods } from './engine-audit.mjs'
import { restoredRoots, verifyPackagedEngine } from './engine-footprint.mjs'
import { releases, transition } from './engine-watch.mjs'

const tag = version => ({ ref: 'refs/tags/dsh-v' + version, object: { type: 'commit', sha: 'a'.repeat(40) } })

test('预发布标签按语义版本排序，缺基线或缺版本信息时拒绝判定为已更新', () => {
  const refs = [tag('0.3.0-rc.2'), tag('0.3.0-rc.10'), tag('0.2.2-alpha.2')]
  const report = releases(refs, '0.2.2-alpha.2')
  assert.equal(report.ahead, 2)
  assert.equal(report.latest.version, '0.3.0-rc.10')
  assert.equal(releases([...refs, tag('0.3.0')], '0.3.0').ahead, 0)
  assert.throws(() => releases([], '0.2.2-alpha.2'))
  assert.throws(() => releases(refs, '0.1.0'))
  assert.throws(() => releases([{ ...refs[0], object: {} }], '0.3.0-rc.2'))
})

test('同一结果静默，断网不刷新成功时间，过期和恢复各提醒一次', () => {
  const ok = { status: 'blocked', blockers: ['a'] }
  const first = transition({}, ok, 0)
  assert.equal(first.changed, true)
  assert.equal(transition(first.record, ok, 1000).changed, false)
  assert.equal(transition(first.record, { ...ok, blockers: ['a', 'b'] }, 1000).changed, true)
  const failed = transition(first.record, { status: 'unknown' }, 2000)
  assert.equal(failed.changed, true)
  assert.equal(failed.record.lastSuccess, 0)
  assert.equal(transition(failed.record, { status: 'unknown', reason: 'timeout' }, 3000).changed, false)
  const late = transition(failed.record, { status: 'unknown' }, 48 * 3600000)
  assert.equal(late.changed, true)
  assert.equal(late.record.stale, true)
  assert.equal(transition(late.record, { status: 'unknown' }, 49 * 3600000).changed, false)
  assert.equal(transition(late.record, ok, 50 * 3600000).changed, true)
})

test('源码检查区分已裁剪的桌面和仍需保留的宿主目录', () => {
  assert.deepEqual(restoredRoots(['apps/desktop-host/src/index.ts', 'packages/maniu/client/src/app.tsx']), [])
  assert.deepEqual(restoredRoots(['apps/Desktop/src/main.ts', 'packages/client/ui-layout/new.ts', 'python/a.py']),
    ['apps/desktop', 'packages/client/ui-layout', 'python'])
  const audit = auditEngine()
  assert.deepEqual(audit.restored, [])
  assert.ok(audit.operations.UNARY_ALLOWED.includes('maniuModels/list'))
  assert.ok(!audit.operations.UNARY_ALLOWED.includes(audit.engine.catalog))
  assert.ok(audit.profiles.some(profile => profile.plugins.includes('@deepseek-ai/dsh-api-settings-controller')))
  assert.ok(audit.imports.desktop.includes('@deepseek-ai/dsh/profile-boot'))
})

test('人才插件按实际调用检查预设方法，排除注释、私有和静态方法', () => {
  const callers = [
    'this.owner.agentPresets.definitionPlugins(id); ctx.agentPresets.definitionScope(id)',
    'ctx.agentPresets.composedPreset(agent.ctx); // ctx.agentPresets.unused()',
  ]
  const registry = (methods) => 'class AgentPresetRegistry { composedPreset() {} ' + methods + ' }'
  assert.deepEqual(missingPresetMethods(callers, registry('/* definitionScope() */ private definitionPlugins() {}')),
    ['definitionPlugins', 'definitionScope'])
  assert.deepEqual(missingPresetMethods(callers, registry('static definitionPlugins() {} definitionScope() {}')),
    ['definitionPlugins'])
  assert.deepEqual(missingPresetMethods(callers, registry('definitionPlugins() {} definitionScope() {}')), [])
  assert.throws(() => missingPresetMethods(callers, ''), /AgentPresetRegistry/u)
})

test('检查最终复制出的运行时，能拦截嵌套作用域包及独立运行时中的 Python 和 Office', t => {
  const root = mkdtempSync(join(tmpdir(), 'maniu-pack-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const modules = join(root, 'dsh/node_modules/a/node_modules/@deepseek-ai')
  mkdirSync(join(modules, 'dsh-client-connection'), { recursive: true })
  verifyPackagedEngine(root)
  for (const name of ['dsh-client-ui-layout', 'dsh-desktop', 'dsh-office-to-pdf']) {
    const dir = join(modules, name)
    mkdirSync(dir)
    assert.throws(() => verifyPackagedEngine(root), /已裁剪组件/u)
    rmSync(dir, { recursive: true })
  }
  mkdirSync(join(root, 'runtime'))
  for (const name of ['python.exe', 'soffice.exe']) {
    const file = join(root, 'runtime', name)
    writeFileSync(file, '')
    assert.throws(() => verifyPackagedEngine(root), /已裁剪程序/u)
    rmSync(file)
  }
})
