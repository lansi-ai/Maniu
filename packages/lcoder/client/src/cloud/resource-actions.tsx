/**
 * 云端官方资源的维护控件：管理员状态、草稿开关与卡片级发布/下架/删除。
 *
 * 普通用户完全不渲染这些入口；维护动作只是 UI 触发器，权限仍由服务端独立判定。
 */

import { useState } from 'react'
import type { JSX } from 'react'
import { Button, Chip, Switch } from '@heroui/react'
import { CloudUpload, Eye, Trash2 } from 'lucide-react'

import type { Translate } from '../locale.ts'
import type { CloudResourceStatus, CloudResourceSummary } from './resources.ts'

/** 页面顶部的维护模式控制。 */
export interface CloudMaintenanceBarProps {
  readonly t: Translate
  readonly maintenance: boolean
  readonly draftsVisible: boolean
  readonly onDraftsChange: (value: boolean) => void
  readonly error: string | null
}

/**
 * 维护模式 Chip、草稿开关与刷新错误提示。
 * @param props - 权限、草稿状态与错误。
 * @returns 普通用户为空；管理员显示完整控制。
 */
export function CloudMaintenanceBar(props: CloudMaintenanceBarProps): JSX.Element | null {
  if (!props.maintenance) return null
  return (
    <div className="cloud-maintenance" data-testid="cloud-maintenance">
      <Chip size="sm" variant="soft" color="accent" data-testid="cloud-maintenance-badge">
        {props.t('cloudResources.maintenanceMode')}
      </Chip>
      <label className="cloud-maintenance-switch">
        <Switch
          size="sm"
          isSelected={props.draftsVisible}
          data-testid="cloud-drafts-switch"
          onChange={props.onDraftsChange}
        >
          <Switch.Control><Switch.Thumb /></Switch.Control>
          <Switch.Content>{props.t('cloudResources.showDrafts')}</Switch.Content>
        </Switch>
      </label>
      {props.error !== null && (
        <span className="cloud-maintenance-note" role="status" data-testid="cloud-refresh-error">{props.error}</span>
      )}
    </div>
  )
}

/** 单张卡片上的维护动作。 */
export interface CloudResourceActionsProps {
  readonly t: Translate
  readonly resource: Pick<CloudResourceSummary, 'id' | 'status'>
  readonly onStatus: (status: CloudResourceStatus) => void
  readonly onDelete: () => void
  readonly onUpdate?: (() => void) | undefined
}

/**
 * 草稿/上线/下架与删除草稿动作。
 * @param props - 当前资源与动作回调。
 * @returns 卡片底部动作组。
 */
export function CloudResourceActions(props: CloudResourceActionsProps): JSX.Element {
  const [confirming, setConfirming] = useState(false)
  const { resource, t } = props
  return (
    <div className="cloud-resource-actions" onClick={(event) => { event.stopPropagation() }}>
      <Chip size="sm" variant="soft" color={resource.status === 'draft' ? 'warning' : 'success'}>
        {t(resource.status === 'draft'
          ? 'cloudResources.statusDraft'
          : resource.status === 'archived' ? 'cloudResources.statusArchived' : 'cloudResources.statusPublished')}
      </Chip>
      {resource.status === 'draft' ? (
        <>
          <Button
            size="sm"
            variant="primary"
            data-testid={`cloud-resource-publish-${resource.id}`}
            onPress={() => { props.onStatus('published') }}
          >
            <CloudUpload size={13} aria-hidden="true" />
            {t('cloudResources.publish')}
          </Button>
          {confirming ? (
            <>
              <Button
                size="sm"
                variant="danger"
                data-testid={`cloud-resource-delete-confirm-${resource.id}`}
                onPress={() => {
                  setConfirming(false)
                  props.onDelete()
                }}
              >
                {t('cloudResources.deleteConfirm')}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                data-testid={`cloud-resource-delete-cancel-${resource.id}`}
                onPress={() => { setConfirming(false) }}
              >
                {t('cloudResources.deleteCancel')}
              </Button>
            </>
          ) : (
            <Button
              size="sm"
              variant="ghost"
              data-testid={`cloud-resource-delete-${resource.id}`}
              onPress={() => { setConfirming(true) }}
            >
              <Trash2 size={13} aria-hidden="true" />
              {t('cloudResources.deleteDraft')}
            </Button>
          )}
        </>
      ) : (
        <>
          {resource.status === 'published' && props.onUpdate !== undefined && (
            <Button
              size="sm"
              variant="secondary"
              data-testid={`cloud-resource-update-${resource.id}`}
              onPress={props.onUpdate}
            >
              {t('cloudResources.updateCloud')}
            </Button>
          )}
          <Button
            size="sm"
            variant="secondary"
            data-testid={`cloud-resource-archive-${resource.id}`}
            onPress={() => { props.onStatus('archived') }}
          >
            <Eye size={13} aria-hidden="true" />
            {resource.status === 'archived' ? t('cloudResources.publish') : t('cloudResources.archive')}
          </Button>
        </>
      )}
    </div>
  )
}
