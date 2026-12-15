/** 引擎验证会接连重启宿主，已退出的进程不能再收到上一轮定时器的信号。 */
import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HostSupervisor } from '../src/host-supervisor.ts'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('宿主关停', () => {
  it.each(['shutdown', 'SIGTERM', 'SIGKILL'])('在 %s 退出后不再升级关停信号', async (step) => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const host = new HostSupervisor()
    const child = Object.assign(new EventEmitter(), {
      exitCode: null, signalCode: null, connected: true, pid: 1,
      send: vi.fn(), kill: vi.fn(),
    })
    Object.defineProperty(host, 'child', { value: child, writable: true })
    const stopping = host.stop()
    expect(child.send).toHaveBeenCalledWith({ type: 'shutdown' })
    if (step !== 'shutdown') await vi.advanceTimersToNextTimerAsync()
    if (step === 'SIGKILL') await vi.advanceTimersToNextTimerAsync()
    child.emit('close')
    await stopping
    await vi.runAllTimersAsync()
    expect(child.kill.mock.calls).toEqual(step === 'shutdown' ? [] :
      step === 'SIGTERM' ? [['SIGTERM']] : [['SIGTERM'], ['SIGKILL']])
  })
})
