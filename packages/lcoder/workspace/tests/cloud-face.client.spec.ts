/** 云端面按已发布列表选路由模型：没有硬编码别名，空列表明确失败。 */
import { describe, expect, it, vi } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { CLOUD_MODEL_LIST_EMPTY, cloudModelLabel, createCloudFace } from '../src/client/cloud/face.ts'
import type { CloudModelPort, CloudRemotePort } from '../src/client/cloud/face.ts'

const STATE = {
  signedIn: true, needsLogin: false, user: null, quota: null, estimate: null, guest: null, guestExpired: false,
  lastError: null,
}

/** 只会被 selectRoute 用到的替身；其余方法给出稳定的空结果。 */
function portWith(models: CloudRemotePort['models'], selectModel: CloudModelPort['selectModel']): CloudRemotePort & CloudModelPort {
  return {
    state: vi.fn().mockResolvedValue({ ok: true, value: STATE }),
    sendSms: vi.fn(),
    register: vi.fn(),
    loginSms: vi.fn(),
    loginPassword: vi.fn(),
    refresh: vi.fn(),
    me: vi.fn(),
    logout: vi.fn(),
    models,
    usage: vi.fn(),
    selectModel,
  }
}

describe('云端模型展示名', () => {
  it('空展示名回退 id', () => {
    expect(cloudModelLabel({ id: 'hy4-flash-free', displayName: '' })).toBe('hy4-flash-free')
    expect(cloudModelLabel({ id: 'hy4-flash-free', displayName: 'HY4 Flash（免费）' })).toBe('HY4 Flash（免费）')
  })
})

describe('selectRoute', () => {
  it('取列表第一条模型，不再硬编码别名', async () => {
    const selectModel = vi.fn().mockResolvedValue({ ok: true, value: {} })
    const face = createCloudFace(portWith(
      vi.fn().mockResolvedValue({ ok: true, value: { models: [{ id: 'hy4-flash-free', displayName: 'HY4 Flash（免费）' }] } }),
      selectModel,
    ))
    expect(await face.selectRoute(SessionId('s1'))).toEqual({
      ok: true,
      value: { provider: 'lcoder-cloud', model: 'hy4-flash-free' },
    })
    expect(selectModel).toHaveBeenCalledWith({ sessionId: 's1', provider: 'lcoder-cloud', model: 'hy4-flash-free' })
  })

  it('列表为空时明确失败，不写会话模型', async () => {
    const selectModel = vi.fn()
    const face = createCloudFace(portWith(
      vi.fn().mockResolvedValue({ ok: true, value: { models: [] } }),
      selectModel,
    ))
    expect(await face.selectRoute(SessionId('s1'))).toMatchObject({
      ok: false,
      error: { code: CLOUD_MODEL_LIST_EMPTY },
    })
    expect(selectModel).not.toHaveBeenCalled()
  })

  it('列表读取失败时原样交回错误', async () => {
    const face = createCloudFace(portWith(
      vi.fn().mockResolvedValue({ ok: false, error: { code: 'offline', message: 'no network' } }),
      vi.fn(),
    ))
    expect(await face.selectRoute(SessionId('s1'))).toEqual({ ok: false, error: { code: 'offline', message: 'no network' } })
  })
})
