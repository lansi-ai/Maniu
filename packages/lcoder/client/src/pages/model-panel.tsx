/** 设置页的模型服务面板：只读展示 provider 目录、默认模型与密钥状态。 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { JSX } from 'react'
import { Button, Card, Chip, Separator } from '@heroui/react'
import { ChevronDown, Cpu, RefreshCw } from 'lucide-react'
import type { Translate } from '../locale.ts'
import { loadModelSettings, rowStatus, type ModelSnapshot, type ProviderRow } from '../settings/model-settings.ts'

/** 面板挂载期间的自动重读间隔；云端模型目录可能在面板打开后变化。 */
const REFRESH_INTERVAL_MS = 60_000

/** 面板属性。 */
export interface ModelPanelProps {
  readonly t: Translate
}

function defaultLabelOf(snapshot: ModelSnapshot): string | undefined {
  const selection = snapshot.defaultSelection
  if (selection === undefined) return undefined
  const row = snapshot.rows.find(item => item.provider === selection.provider)
  const model = row?.models.find(item => item.id === selection.model)
  return row === undefined ? `${selection.provider} · ${selection.model}` : `${row.displayName} · ${model?.name ?? selection.model}`
}

/**
 * 模型服务面板：服务列表默认折叠，展开后按官方/其他分组列出 provider 明细。
 * @param props - 词典。
 * @returns 默认模型摘要与可折叠的分组行表。
 */
export function ModelPanel({ t }: ModelPanelProps): JSX.Element {
  const [snapshot, setSnapshot] = useState<ModelSnapshot | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const inFlight = useRef(false)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  // 只替换快照与错误；展开状态与本地草稿留在组件里不受影响。
  const reload = useCallback(async (): Promise<void> => {
    if (inFlight.current) return
    inFlight.current = true
    setRefreshing(true)
    try {
      const next = await loadModelSettings()
      if (!mounted.current) return
      // 刷新失败只报错并保留上一次可用快照，列表不因一次瞬时失败被清空。
      if (next.status === 'error') {
        setLoadError(next.error)
        return
      }
      setSnapshot(next)
      setLoadError(null)
    } finally {
      inFlight.current = false
      if (mounted.current) setRefreshing(false)
    }
  }, [])

  useEffect(() => { void reload() }, [reload])

  // 回到前台或页面重新可见时重读；挂载期间每 60 秒轮询一次。
  useEffect(() => {
    const refresh = (): void => { void reload() }
    const onVisibilityChange = (): void => {
      if (document.visibilityState === 'visible') refresh()
    }
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', onVisibilityChange)
    const timer = window.setInterval(refresh, REFRESH_INTERVAL_MS)
    return () => {
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.clearInterval(timer)
    }
  }, [reload])

  // 宿主写入设置、凭据或模型目录后即时重读，不必手动刷新页面。
  useEffect(() => window.lcoder.onEvent((event) => {
    if (event.name === 'credentials/reference-updated' || event.name === 'llm/models-updated'
      || event.name === 'llm/adapters-updated' || event.name === 'settings/document-updated') {
      void reload()
    }
  }), [reload])

  const groups = snapshot === null
    ? []
    : [
      { id: 'official', title: t('settings.official'), rows: snapshot.rows.filter(row => row.group === 'official') },
      { id: 'other', title: t('settings.others'), rows: snapshot.rows.filter(row => row.group === 'other') },
      { id: 'custom', title: t('settings.custom'), rows: snapshot.rows.filter(row => row.group === 'custom') },
    ].filter(group => group.rows.length > 0)

  const currentLabel = snapshot === null ? undefined : defaultLabelOf(snapshot)
  const currentText = currentLabel === undefined ? t('settings.defaultUnset') : t('settings.defaultCurrent', { model: currentLabel })

  return (
    <Card className="bento-card bento-wide" aria-label={t('settings.models')} data-testid="settings-models">
      <Card.Header className="bento-card-head">
        <span className="bento-icon bento-icon-accent" aria-hidden="true"><Cpu /></span>
        <div className="bento-heading">
          <Card.Title>{t('settings.models')}</Card.Title>
          <Card.Description>{t('settings.modelsHintShort')}</Card.Description>
        </div>
        <div className="bento-head-actions">
          <Chip size="sm" variant="soft" color="accent" data-testid="settings-default-model-chip">{currentText}</Chip>
          <Button
            isIconOnly
            size="sm"
            variant="ghost"
            className="bento-refresh"
            data-testid="settings-models-refresh"
            aria-label={refreshing ? t('settings.modelsRefreshing') : t('settings.modelsRefresh')}
            isDisabled={refreshing}
            ref={(node) => { if (node !== null) node.title = refreshing ? t('settings.modelsRefreshing') : t('settings.modelsRefresh') }}
            onPress={() => { void reload() }}
          >
            <RefreshCw
              size={14}
              className={refreshing ? 'bento-refresh-icon spinning' : 'bento-refresh-icon'}
              aria-hidden="true"
            />
          </Button>
          <Button
            size="sm"
            variant="secondary"
            className="bento-toggle"
            data-testid="settings-models-toggle"
            aria-expanded={expanded}
            onPress={() => { setExpanded(value => !value) }}
          >
            {expanded ? t('settings.modelsCollapse') : t('settings.modelsExpand', { count: snapshot?.rows.length ?? 0 })}
            <ChevronDown className={expanded ? 'bento-chevron expanded' : 'bento-chevron'} size={14} aria-hidden="true" />
          </Button>
        </div>
      </Card.Header>
      <Separator className="bento-divider" />
      <Card.Content className="bento-card-body">
        {loadError !== null ? <p className="notice" data-testid="settings-models-error">{t('settings.loadError', { detail: loadError })}</p> : null}
        {snapshot === null && loadError === null ? <p className="settings-muted">{t('settings.loading')}</p> : null}

        {snapshot !== null && snapshot.status === 'ready' ? (
          <>
            {snapshot.credentialError !== null ? (
              <p className="settings-muted">{t('settings.credentialsError', { detail: snapshot.credentialError })}</p>
            ) : null}
            {snapshot.cloudFallback === true ? (
              <p className="settings-muted" data-testid="settings-cloud-fallback">{t('settings.cloudModelsFallback')}</p>
            ) : null}
            <p className="settings-muted" data-testid="settings-models-readonly">{t('settings.readOnly')}</p>

            <div className="model-default" data-testid="settings-default-model">
              <h4>{t('settings.defaultModel')}</h4>
              <p className="settings-muted">{currentText}</p>
            </div>

            {expanded ? (
              <>
                {groups.length === 0 ? <p className="settings-muted" data-testid="settings-no-providers">{t('settings.noProviders')}</p> : null}
                {groups.map(group => (
                  <div key={group.id} className="model-group">
                    <div className="model-group-title">{group.title}</div>
                    {group.rows.map(row => (
                      <ProviderRowView key={`${row.provider}:${row.revision}`} row={row} t={t} />
                    ))}
                  </div>
                ))}
              </>
            ) : null}
          </>
        ) : null}
      </Card.Content>
    </Card>
  )
}

/** 单行属性。 */
interface RowProps {
  readonly row: ProviderRow
  readonly t: Translate
}

/** 一行 provider：摘要按钮与展开后的账号说明与模型列表。 */
function ProviderRowView({ row, t }: RowProps): JSX.Element {
  const [open, setOpen] = useState(false)
  const status = rowStatus(row)

  return (
    <div className="model-row" data-testid="settings-provider-row" data-provider={row.provider}>
      <button type="button" className="model-row-main" aria-expanded={open} onClick={() => { setOpen(value => !value) }}>
        <span className="model-row-name">
          <span className="model-name">{row.displayName}</span>
          <span className="model-id">{row.provider}</span>
        </span>
        <span className="model-row-meta">
          {row.defaultModel === undefined ? null : (
            <span className="model-tag model-tag-ok">{t('settings.isDefault', { model: row.defaultModel })}</span>
          )}
          {row.models.length === 0 ? null : <span className="model-tag">{t('settings.modelCount', { count: row.models.length })}</span>}
          <span className={status.className}>{t(status.key)}</span>
          <span className="model-chevron" aria-hidden="true">{open ? '▾' : '▸'}</span>
        </span>
      </button>

      {open && (
        <div className="model-editor">
          {row.account ? <p className="settings-muted">{t('settings.accountNote')}</p> : null}

          {row.models.length === 0 ? <p className="settings-muted">{t('settings.modelsEmpty')}</p> : (
            <ul className="model-model-list">
              {row.models.map(model => (
                <li key={model.id} className="model-model-row">
                  <span className="model-name">{model.name}</span>
                  <span className="model-id">{model.id}</span>
                  {row.defaultModel === model.id ? (
                    <span className="model-tag model-tag-ok">{t('settings.isDefault', { model: model.name })}</span>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}
