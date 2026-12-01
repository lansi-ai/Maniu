// @vitest-environment jsdom
/** 设置页账号面板：账号、额度与刷新、个人中心、退出同处一行，退出需二次确认。 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AccountPanel } from '../src/pages/account-panel.tsx'
import type { CloudState } from '../src/account/cloud.ts'
import { translate, type Translate } from '../src/locale.ts'

const t: Translate = (key, params) => translate('zh', key, params)

const SIGNED_IN: CloudState = {
  signedIn: true,
  needsLogin: false,
  user: { id: 'u1', displayName: null, phoneMasked: '+8615****2651', status: 'active' },
  quota: {
    grantedMicroUsd: 20_000_000,
    reservedMicroUsd: 0,
    spentMicroUsd: 360_000,
    availableMicroUsd: 19_640_000,
    currency: 'USD',
  },
  estimate: null,
  lastError: null,
}

let container: HTMLDivElement
let root: Root
let methods: string[]
let answer: (method: string) => unknown

beforeEach(() => {
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true })
  Object.defineProperty(globalThis, 'CSS', { configurable: true, value: { escape: (value: string) => value.replace(/[^\w-]/g, '\\$&') } })
  methods = []
  answer = () => ({ ok: true, value: { ok: true, value: {} } })
  Object.defineProperty(window, 'lcoder', {
    configurable: true,
    value: {
      call: vi.fn(async (namespace: string, method: string) => {
        expect(namespace).toBe('lcoderCloud')
        methods.push(method)
        return answer(method)
      }),
    },
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
  Reflect.deleteProperty(window, 'lcoder')
})

async function flush(): Promise<void> {
  for (let index = 0; index < 4; index += 1) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  }
}

async function press(testId: string): Promise<void> {
  const node = query(testId)
  expect(node).not.toBeNull()
  await act(async () => {
    node?.click()
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  await flush()
}

function query(testId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
}

function renderPanel(cloud: CloudState | null, onCloudChanged: () => void | Promise<void> = () => {}): {
  readonly personalCenter: ReturnType<typeof vi.fn>
} {
  const personalCenter = vi.fn()
  act(() => {
    root.render(
      <AccountPanel
        t={t}
        cloud={cloud}
        onPersonalCenter={personalCenter}
        onCloudChanged={onCloudChanged}
      />,
    )
  })
  return { personalCenter }
}

describe('AccountPanel', () => {
  it('已登录时显示首字母头像、脱敏手机号与剩余额度', () => {
    renderPanel(SIGNED_IN)
    expect(query('settings-account')?.getAttribute('aria-label')).toBe('账号与额度')
    expect(query('settings-account-name')?.textContent).toBe('8+8615****2651')
    expect(query('settings-account-quota')?.textContent).toBe('剩余额度 $19.64')
    expect(query('settings-account-refresh')?.getAttribute('aria-label')).toBe('刷新额度')
    expect(query('settings-account-personal-center')?.textContent).toBe('个人中心')
    expect(query('settings-account-logout')?.textContent).toBe('退出登录')
    expect(query('settings-account-error')).toBeNull()
  })

  it('个人中心按钮交给外壳打开账号页', async () => {
    const { personalCenter } = renderPanel(SIGNED_IN)
    await press('settings-account-personal-center')
    expect(personalCenter).toHaveBeenCalledTimes(1)
  })

  it('刷新额度后通知外壳重读状态', async () => {
    const changed = vi.fn()
    renderPanel(SIGNED_IN, changed)
    await press('settings-account-refresh')
    expect(methods).toEqual(['refresh'])
    expect(changed).toHaveBeenCalledTimes(1)
  })

  it('刷新失败在卡片内容区显示本地化错误，动作行仍是一行', async () => {
    answer = () => ({ ok: true, value: { ok: false, error: { code: 'cloud_unavailable', message: '离线' } } })
    const changed = vi.fn()
    renderPanel(SIGNED_IN, changed)
    await press('settings-account-refresh')
    expect(changed).not.toHaveBeenCalled()
    expect(query('settings-account-error')?.textContent).toBe('云端不可达，请检查网络后重试。')
    expect(query('settings-account-error')?.closest('.card__content, .settings-account-body')).not.toBeNull()
    expect(query('settings-account-logout')?.textContent).toBe('退出登录')
  })

  it('退出登录先进入二次确认，取消不发请求，确认才调用退出并通知外壳', async () => {
    const changed = vi.fn()
    renderPanel(SIGNED_IN, changed)
    await press('settings-account-logout')
    expect(methods).toEqual([])
    expect(query('settings-account-logout')).toBeNull()
    expect(query('settings-account-logout-cancel')?.textContent).toBe('取消')
    expect(query('settings-account-logout-confirm')?.textContent).toBe('确认退出')

    await press('settings-account-logout-cancel')
    expect(query('settings-account-logout')?.textContent).toBe('退出登录')

    await press('settings-account-logout')
    await press('settings-account-logout-confirm')
    expect(methods).toEqual(['logout'])
    expect(changed).toHaveBeenCalledTimes(1)
  })

  it('未登录时只留个人中心，不显示额度、刷新与退出', () => {
    renderPanel(null)
    expect(query('settings-account-name')).toBeNull()
    expect(query('settings-account-quota')).toBeNull()
    expect(query('settings-account-refresh')).toBeNull()
    expect(query('settings-account-logout')).toBeNull()
    expect(query('settings-account-personal-center')?.textContent).toBe('个人中心')
  })
})
