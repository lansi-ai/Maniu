/** 单版本引擎校验与模型目录调用。 */

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { engine, verifyEngine } from '../src/engine.ts'
import { HostLink } from '../src/link.ts'

afterEach(() => { vi.unstubAllGlobals() })

describe('桌面引擎', () => {
  it('开发态核对本包，发布态拒绝宿主入口旁的版本错配', () => {
    expect(() => { verifyEngine(undefined) }).not.toThrow()
    const home = mkdtempSync(join(tmpdir(), 'maniu-engine-'))
    try {
      const dir = join(home, 'node_modules/@deepseek-ai/dsh')
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ version: '0.0.0' }))
      expect(() => { verifyEngine(join(home, 'lib/types/host-entry.js')) }).toThrow(engine.version)
    } finally {
      rmSync(home, { recursive: true })
    }
  })

  it.each([
    { ok: true, value: { groups: [{ id: 'mock', models: [{ id: 'a' }] }], failures: [] } },
    { ok: true, value: { groups: [], failures: [] } },
    { ok: true, value: { groups: [], failures: [{ id: 'mock', message: 'offline' }] } },
    { ok: false, error: { code: 'gateway/forbidden', message: 'denied' } },
  ])('只向锁定的接口发送一次无参请求，保留结果 %j', async (result) => {
    const link = new HostLink()
    Object.defineProperty(link, 'base', { value: 'http://127.0.0.1:9' })
    Object.defineProperty(link, 'cookie', { value: 'test' })
    const send = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({ type: 'server-response', result }))
    vi.stubGlobal('fetch', send)
    for (const [namespace, method] of [['session', 'modelCatalog'], ['models', 'catalog'], ['maniuModels', 'write']] as const) {
      expect(await link.call(namespace, method, {})).toMatchObject({ ok: false, error: { code: 'lcoder/not-allowed' } })
    }
    expect(await link.call('maniuModels', 'list', { path: 'untrusted' })).toEqual(result)
    expect(send).toHaveBeenCalledTimes(1)
    const [url, init] = send.mock.calls[0]!
    expect(url).toBe(`http://127.0.0.1:9/api/${engine.catalog}`)
    if (typeof init.body !== 'string') throw new Error('缺少 JSON 请求体')
    const body: unknown = JSON.parse(init.body)
    expect(body).toEqual({ type: 'client-request', rpcId: 'lcoder-1', method: engine.catalog, payload: { args: {} } })
  })
})
