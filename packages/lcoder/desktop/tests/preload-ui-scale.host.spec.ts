/** preload 的页面缩放：因子先夹到 0.8–1.5，再同步交给 webFrame。 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LcoderApi } from '../src/contract.ts'

const electron = vi.hoisted(() => ({
  exposeInMainWorld: vi.fn(),
  invoke: vi.fn(),
  on: vi.fn(),
  removeListener: vi.fn(),
  setZoomFactor: vi.fn(),
}))
vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: electron.exposeInMainWorld },
  ipcRenderer: { invoke: electron.invoke, on: electron.on, removeListener: electron.removeListener },
  webFrame: { setZoomFactor: electron.setZoomFactor },
}))

async function api(): Promise<LcoderApi> {
  await import('../src/preload.ts')
  const entry = electron.exposeInMainWorld.mock.calls.find(call => call[0] === 'lcoder')
  expect(entry).toBeDefined()
  return entry![1] as LcoderApi
}

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
})

describe('preload setUiScale', () => {
  it('下限以下夹到 0.8', async () => {
    ;(await api()).setUiScale(0.5)
    expect(electron.setZoomFactor).toHaveBeenCalledWith(0.8)
  })

  it('上限以上夹到 1.5', async () => {
    ;(await api()).setUiScale(2)
    expect(electron.setZoomFactor).toHaveBeenCalledWith(1.5)
  })

  it('范围内的字号比例原样应用，且不经过主进程 IPC', async () => {
    ;(await api()).setUiScale(18 / 14)
    expect(electron.setZoomFactor).toHaveBeenCalledWith(18 / 14)
    expect(electron.invoke).not.toHaveBeenCalled()
  })
})
