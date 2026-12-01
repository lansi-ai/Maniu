/** 设置页账号面板：账号标识、剩余额度与刷新、个人中心、退出。 */

import { useState } from 'react'
import type { JSX } from 'react'
import { Button, Card, Chip } from '@heroui/react'
import { RefreshCw, UserRound } from 'lucide-react'
import type { Translate } from '../locale.ts'
import { cloudErrorKey, cloudFace, type CloudErrorInfo, type CloudState } from '../account/cloud.ts'
import { usd } from '../account/format.ts'

/** 账号面板属性。 */
export interface AccountPanelProps {
  readonly t: Translate
  /** 当前云端状态；未登录或尚未读到状态时为 null。 */
  readonly cloud: CloudState | null
  readonly onPersonalCenter: () => void
  /** 刷新或退出后通知外壳重读状态。 */
  readonly onCloudChanged: () => void | Promise<void>
}

/**
 * 账号与额度面板：标题在左，账号、额度与动作在右同处一行。
 *
 * 未登录时不显示额度、刷新与退出，只保留个人中心入口；失败信息放在卡片内容区，
 * 不把标题行撑成多行。
 * @param props - 词典、云端状态与账号动作。
 * @returns 与模型服务卡同构的单行轻卡片。
 */
export function AccountPanel({ t, cloud, onPersonalCenter, onCloudChanged }: AccountPanelProps): JSX.Element {
  const [busy, setBusy] = useState<'refresh' | 'logout' | undefined>(undefined)
  const [confirmLogout, setConfirmLogout] = useState(false)
  const [error, setError] = useState<CloudErrorInfo | null>(null)
  const signedIn = cloud?.signedIn === true
  const user = cloud?.user ?? null
  const quota = cloud?.quota ?? null
  const name = user?.displayName ?? user?.phoneMasked ?? t('account.signedIn')
  const initial = (name.replace(/^\+/, '') || 'L').slice(0, 1).toUpperCase()
  const notice = error ?? cloud?.lastError ?? null

  const refresh = async (): Promise<void> => {
    if (busy !== undefined) return
    setBusy('refresh')
    setError(null)
    const answer = await cloudFace.refresh()
    setBusy(undefined)
    if (!answer.ok) { setError(answer.error); return }
    await onCloudChanged()
  }

  const logout = async (): Promise<void> => {
    if (busy !== undefined) return
    setBusy('logout')
    setError(null)
    const answer = await cloudFace.logout()
    setBusy(undefined)
    setConfirmLogout(false)
    if (!answer.ok) { setError(answer.error); return }
    await onCloudChanged()
  }

  return (
    <Card className="settings-card" aria-label={t('settings.accountQuota')} data-testid="settings-account">
      <Card.Header className="settings-card-head">
        <span className="settings-icon settings-icon-accent" aria-hidden="true"><UserRound /></span>
        <Card.Title>{t('settings.accountQuota')}</Card.Title>
        <div className="settings-card-head-actions">
          {signedIn ? (
            <span className="settings-account-identity" data-testid="settings-account-name" title={name}>
              <span className="settings-account-avatar" aria-hidden="true">{initial}</span>
              <span className="settings-account-name">{name}</span>
            </span>
          ) : null}
          {signedIn ? (
            <Chip size="sm" variant="soft" color="accent" data-testid="settings-account-quota">
              {quota === null ? t('account.signedIn') : `${t('account.remaining')} ${usd(quota.availableMicroUsd)}`}
            </Chip>
          ) : null}
          {signedIn ? (
            <Button
              isIconOnly
              size="sm"
              variant="ghost"
              className="settings-account-refresh"
              data-testid="settings-account-refresh"
              aria-label={busy === 'refresh' ? t('account.refreshing') : t('account.refresh')}
              isDisabled={busy !== undefined}
              onPress={() => { void refresh() }}
            >
              <RefreshCw
                size={14}
                className={busy === 'refresh' ? 'settings-account-refresh-icon spinning' : 'settings-account-refresh-icon'}
                aria-hidden="true"
              />
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="secondary"
            className="settings-account-action"
            data-testid="settings-account-personal-center"
            onPress={onPersonalCenter}
          >
            {t('account.personalCenter')}
          </Button>
          {signedIn ? (
            confirmLogout ? (
              <>
                <Button
                  size="sm"
                  variant="ghost"
                  className="settings-account-action"
                  data-testid="settings-account-logout-cancel"
                  onPress={() => { setConfirmLogout(false); setError(null) }}
                >
                  {t('account.cancel')}
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  className="settings-account-action"
                  data-testid="settings-account-logout-confirm"
                  isDisabled={busy !== undefined}
                  onPress={() => { void logout() }}
                >
                  {busy === 'logout' ? t('account.loggingOut') : t('account.confirmLogout')}
                </Button>
              </>
            ) : (
              <Button
                size="sm"
                variant="danger"
                className="settings-account-action"
                data-testid="settings-account-logout"
                isDisabled={busy !== undefined}
                onPress={() => { setConfirmLogout(true); setError(null) }}
              >
                {t('account.logout')}
              </Button>
            )
          ) : null}
        </div>
      </Card.Header>
      {notice === null ? null : (
        <Card.Content className="settings-account-body">
          <p className="notice" data-testid="settings-account-error">
            {t(cloudErrorKey(notice.code), { code: notice.code })}
          </p>
        </Card.Content>
      )}
    </Card>
  )
}
