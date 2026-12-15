/** 用本次构建的 DSH profile 在空白目录创建会话，重启后重新读取。 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { engine, verifyEngine } from '../../packages/maniu/desktop/lib/types/engine.js'
import { HostSupervisor } from '../../packages/maniu/desktop/lib/types/host-supervisor.js'
import { HostLink } from '../../packages/maniu/desktop/lib/types/link.js'

const root = resolve(import.meta.dirname, '../..')
const scratch = join(root, 'tmp')
mkdirSync(scratch, { recursive: true })
const home = mkdtempSync(join(scratch, 'maniu-engine-'))
const workspace = join(home, 'project')
mkdirSync(workspace)
for (const key of Object.keys(process.env)) {
  if (!/^(?:PATH|PATHEXT|SYSTEMROOT|COMSPEC|TEMP|TMP|WINDIR|LANG|OS|PROCESSOR_ARCHITECTURE)$/iu.test(key)) delete process.env[key]
}
Object.assign(process.env, { HOME: home, USERPROFILE: home, LOCALAPPDATA: home, APPDATA: home,
  DSH_HOME: home, MANIU_CLOUD_ACCESS_TOKEN: 'local-smoke-only', MANIU_CLOUD_BASE_URL: 'http://127.0.0.1:1/v1' })

async function withHost(run) {
  const host = new HostSupervisor()
  const link = new HostLink()
  let timer
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('隔离宿主验证超时')), 45000)
  })
  async function call(namespace, method, args) {
    const result = await link.call(namespace, method, args)
    if (!result.ok) throw new Error(namespace + '/' + method + ' ' + result.error.code + ' ' + result.error.message)
    return result.value
  }
  try {
    const launch = { nodeModules: join(root, 'packages/maniu/desktop/node_modules') }
    const url = await Promise.race([host.start(home, join(root, 'maniu'), undefined, launch), deadline])
    const noop = () => {}
    await Promise.race([link.connect(url, { onEvent: noop, onWaterfall: noop, onWaterfallCancel: noop, onStreamFrame: noop }), deadline])
    return await Promise.race([run(call), deadline])
  } finally {
    clearTimeout(timer)
    link.close()
    await host.stop()
  }
}

try {
  verifyEngine(undefined)
  const sessionId = await withHost(async call => {
    const catalog = await call('maniuModels', 'list', {})
    assert.ok(Array.isArray(catalog.groups) && Array.isArray(catalog.failures))
    const created = await call('workspace', 'create', { request: { path: workspace } })
    const request = { workspaceId: created.workspace.workspaceId, agentPreset: 'maniu-workbench' }
    const session = await call('session', 'create', { request })
    assert.ok(session.sessionId)
    const provider = catalog.groups.find(group => group.id === 'lcoder-cloud')
    assert.ok(provider?.models.length, '隔离云端服务商未返回模型')
    await call('session', 'selectModel', { request: {
      sessionId: session.sessionId, provider: provider.id, model: provider.models[0].id,
    } })
    console.log('DSH', engine.version, '目录组', catalog.groups.length, '服务商失败', catalog.failures.length, '已创建空白会话')
    return session.sessionId
  })
  await withHost(async call => {
    const list = await call('session', 'list', { _request: {} })
    assert.ok(list.items.some(item => item.sessionId === sessionId))
    const { records } = await call('session', 'events', {
      request: { address: { kind: 'session', sessionId }, maxMessages: 10 },
    })
    assert.ok(Array.isArray(records))
    console.log('重启后会话可见、事件可读')
  })
} finally {
  rmSync(home, { recursive: true, force: true, maxRetries: 3 })
}
