/**
 * 云端资源的共享同步视觉：卡片状态 Chip、详情状态条与管理员维护动作。
 *
 * 普通用户与管理员看同一套卡片与详情；只有管理员多出编辑、下架与上传覆盖。
 * 这里只做展示与回调转发，权限仍由服务端独立判定。
 */

import type { JSX } from 'react'
import { Button, Chip } from '@heroui/react'
import { CloudUpload, Eye, Pencil } from 'lucide-react'

import type { Translate } from '../locale.ts'
import type { CloudResourceStatus, CloudSyncStatus } from './resources.ts'

/** 资源库把云端同步状态与动作集中传给各面板，避免每个面板重复拼装。 */
export interface CloudBinding {
  readonly t: Translate
  /** 管理员才能编辑、上传与下架。 */
  readonly maintenance: boolean
  /** 某条云端资源的同步状态；不在目录里时按 `up_to_date`。 */
  readonly statusOf: (cloudId: string) => CloudSyncStatus
  /** 云端版本。 */
  readonly revisionOf: (cloudId: string) => number
  /** 本机已安装版本；未获取时为 null。 */
  readonly installedRevisionOf: (cloudId: string) => number | null
  /** 本机是否已有待上传编辑。 */
  readonly isDirty: (cloudId: string) => boolean
  /** 用户点了「获取 / 升级」。 */
  readonly upgrade: (cloudId: string) => void
  /** 用户点了「上传覆盖云端」。 */
  readonly upload: (cloudId: string) => void
  /** 用户点了「下架 / 上线」。 */
  readonly archive: (cloudId: string) => void
  /** 用户点了「放弃本地修改」：清掉本机覆盖，恢复云端版本。 */
  readonly clearOverride: (cloudId: string) => void
}

/** 卡片状态 Chip 的属性。 */
export interface CloudSyncChipProps {
  readonly t: Translate
  readonly status: CloudSyncStatus
  /** 管理员本机已编辑待上传。 */
  readonly dirty: boolean
  /** 云端版本；`upgradable` 时显示在 Chip 上。 */
  readonly revision: number
  readonly testId: string
}

/**
 * 卡片上的同步状态 Chip：待获取、可升级、已编辑待上传、已同步。
 * @param props - 取词、同步状态、云端版本与测试标识。
 * @returns 一个 soft Chip。
 */
export function CloudSyncChip(props: CloudSyncChipProps): JSX.Element {
  const { t } = props
  if (props.dirty) {
    return (
      <Chip
        className="cloud-sync-chip-edited"
        size="sm"
        variant="soft"
        color="default"
        data-testid={props.testId}
      >
        {t('cloudResources.badgeEdited')}
      </Chip>
    )
  }
  if (props.status === 'not_installed') {
    return (
      <Chip size="sm" variant="soft" color="accent" data-testid={props.testId}>
        {t('cloudResources.badgePendingGet')}
      </Chip>
    )
  }
  if (props.status === 'upgradable') {
    return (
      <Chip size="sm" variant="soft" color="warning" data-testid={props.testId}>
        {t('cloudResources.badgeUpgradable', { version: props.revision })}
      </Chip>
    )
  }
  return (
    <Chip size="sm" variant="soft" color="success" data-testid={props.testId}>
      {t('cloudResources.badgeSynced')}
    </Chip>
  )
}

/** 详情状态条的属性。 */
export interface CloudSyncBannerProps {
  readonly t: Translate
  readonly status: CloudSyncStatus
  /** 云端版本。 */
  readonly revision: number
  /** 本机已安装版本；未获取时为 null。 */
  readonly installedRevision: number | null
  /** 管理员本机已编辑待上传。 */
  readonly dirty: boolean
  readonly busy?: boolean | undefined
  /** 获取或升级；缺省不显示按钮。 */
  readonly onUpgrade?: (() => void) | undefined
  /** 上传覆盖云端；缺省不显示按钮。 */
  readonly onUpload?: (() => void) | undefined
  /** 状态条测试标识。 */
  readonly testId: string
}

/**
 * 详情栏顶部的版本状态条：未获取、可升级、已编辑待上传、已同步四态。
 *
 * 四条文案都带上双方版本号，用户不必回卡片确认当前用的是哪一版。
 * @param props - 取词、版本、同步状态与动作回调。
 * @returns 状态条。
 */
export function CloudSyncBanner(props: CloudSyncBannerProps): JSX.Element {
  const { t } = props
  const busy = props.busy === true
  if (props.dirty) {
    return (
      <div className="cloud-sync-box cloud-sync-box-edited" data-testid={props.testId} data-state="edited">
        <span className="cloud-sync-text">
          {t('cloudResources.syncEdited', { version: props.revision + 1 })}
        </span>
        {props.onUpload !== undefined && (
          <Button
            size="sm"
            variant="primary"
            isDisabled={busy}
            data-testid={`${props.testId}-upload`}
            onPress={props.onUpload}
          >
            <CloudUpload size={13} aria-hidden="true" />
            {t('cloudResources.uploadOverwrite')}
          </Button>
        )}
      </div>
    )
  }
  if (props.status === 'not_installed') {
    return (
      <div className="cloud-sync-box cloud-sync-box-pending" data-testid={props.testId} data-state="not_installed">
        <span className="cloud-sync-text">
          {t('cloudResources.syncNotInstalled', { version: props.revision })}
        </span>
        {props.onUpgrade !== undefined && (
          <Button
            size="sm"
            variant="primary"
            isDisabled={busy}
            data-testid={`${props.testId}-upgrade`}
            onPress={props.onUpgrade}
          >
            {t('cloudResources.fetchLocal')}
          </Button>
        )}
      </div>
    )
  }
  if (props.status === 'upgradable') {
    return (
      <div className="cloud-sync-box cloud-sync-box-upgrade" data-testid={props.testId} data-state="upgradable">
        <span className="cloud-sync-text">
          {t('cloudResources.syncUpgradable', {
            installed: props.installedRevision ?? 0,
            version: props.revision,
          })}
        </span>
        {props.onUpgrade !== undefined && (
          <Button
            size="sm"
            variant="primary"
            isDisabled={busy}
            data-testid={`${props.testId}-upgrade`}
            onPress={props.onUpgrade}
          >
            {t('cloudResources.upgradeTo', { version: props.revision })}
          </Button>
        )}
      </div>
    )
  }
  return (
    <div className="cloud-sync-box cloud-sync-box-fresh" data-testid={props.testId} data-state="up_to_date">
      <span className="cloud-sync-text">
        {t('cloudResources.syncUpToDate', { version: props.installedRevision ?? props.revision })}
      </span>
      <Chip size="sm" variant="soft" color="success">{t('cloudResources.syncLatest')}</Chip>
    </div>
  )
}

/** 详情栏底部管理员动作的属性。 */
export interface CloudAdminActionsProps {
  readonly t: Translate
  readonly status: CloudResourceStatus
  /** 已安装才允许编辑官方正文。 */
  readonly canEdit: boolean
  /** 有本机编辑才允许上传覆盖。 */
  readonly canUpload: boolean
  readonly busy?: boolean | undefined
  readonly onEdit: () => void
  readonly onArchive: () => void
  readonly onUpload: () => void
  /** 测试标识前缀。 */
  readonly testId: string
}

/**
 * 详情栏底部的管理员动作：编辑、下架与上传覆盖云端。
 * @param props - 状态、可用条件与动作回调。
 * @returns 动作条。
 */
export function CloudAdminActions(props: CloudAdminActionsProps): JSX.Element {
  const { t, busy } = { t: props.t, busy: props.busy === true }
  return (
    <div className="cloud-admin-actions" data-testid={`${props.testId}-admin`}>
      <div className="cloud-admin-actions-left">
        <Button
          size="sm"
          variant="secondary"
          isDisabled={busy || !props.canEdit}
          data-testid={`${props.testId}-edit`}
          onPress={props.onEdit}
        >
          <Pencil size={13} aria-hidden="true" />
          {t('cloudResources.edit')}
        </Button>
        <Button
          size="sm"
          variant="danger-soft"
          isDisabled={busy}
          data-testid={`${props.testId}-archive`}
          onPress={props.onArchive}
        >
          <Eye size={13} aria-hidden="true" />
          {props.status === 'archived' ? t('cloudResources.publish') : t('cloudResources.archive')}
        </Button>
      </div>
      <Button
        size="sm"
        variant={props.canUpload ? 'primary' : 'secondary'}
        isDisabled={busy || !props.canUpload}
        data-testid={`${props.testId}-upload`}
        onPress={props.onUpload}
      >
        <CloudUpload size={13} aria-hidden="true" />
        {t('cloudResources.uploadOverwrite')}
      </Button>
    </div>
  )
}
