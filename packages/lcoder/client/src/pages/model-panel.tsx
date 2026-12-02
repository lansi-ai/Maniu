/** 设置页的模型服务面板：展示 provider 目录与密钥状态，并切换默认模型。 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { JSX } from 'react'
import { Button, Card, Chip } from '@heroui/react'
import { ChevronDown, Cpu, RefreshCw } from 'lucide-react'
import type { Translate } from '../locale.ts'
import { loadModelSettings, rowStatus, setDefaultModel, type ModelSnapshot, type ProviderRow } from '../settings/model-settings.ts'

/** 面板挂载期间的自动重读间隔；云端模型目录可能在面板打开后变化。 */
const REFRESH_INTERVAL_MS = 60_000

/** 乐观默认值的保留窗口：宿主超过这个时间还没写出新默认，就以宿主快照为准。 */
const PENDING_SELECTION_TTL_MS = 2_000

/** 宿主尚未写出新默认时的兜底重读延迟。 */
const PENDING_SELECTION_RETRY_MS = 350

/** 一次已提交但宿主可能还没落盘的默认模型选择。 */
interface PendingSelection {
  readonly provider: string
  readonly model: string
  readonly at: number
}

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

/** 复制一行并换成给定的默认模型；undefined 表示这行不是当前默认。 */
function withDefaultModel(row: ProviderRow, model: string | undefined): ProviderRow {
  const cleared = { ...row }
  delete cleared.defaultModel
  return model === undefined ? cleared : { ...cleared, defaultModel: model }
}

/**
 * 把一次默认模型选择合并进快照：命中行标成新默认，其余行清掉旧标记。
 * @param snapshot - 宿主快照。
 * @param provider - 目标路线。
 * @param model - 目标模型。
 * @returns 新快照；入参不被修改。
 */
export function applyDefaultSelection(snapshot: ModelSnapshot, provider: string, model: string): ModelSnapshot {
  return {
    ...snapshot,
    rows: snapshot.rows.map(row => withDefaultModel(row, row.provider === provider ? model : undefined)),
    defaultSelection: { provider, model },
  }
}

/**
 * 模型服务面板：服务列表默认折叠，展开后先给出默认模型明细，再按官方/其他分组列出 provider。
 *
 * 点选模型即把它设为默认：没有当前会话时由宿主新建一个空白会话保存选择。
 * @param props - 词典。
 * @returns 折叠时只有标题、当前模型胶囊与操作按钮；展开后追加明细与分组行表。
 */
export function ModelPanel({ t }: ModelPanelProps): JSX.Element {
  const [snapshot, setSnapshot] = useState<ModelSnapshot | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [selecting, setSelecting] = useState<string | null>(null)
  const [selectError, setSelectError] = useState<string | null>(null)
  const inFlight = useRef(false)
  const pendingReload = useRef(false)
  const pendingSelection = useRef<PendingSelection | null>(null)
  const selectionRetryTimer = useRef<number | null>(null)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (selectionRetryTimer.current !== null) {
        window.clearTimeout(selectionRetryTimer.current)
        selectionRetryTimer.current = null
      }
    }
  }, [])

  // 只替换快照与错误；展开状态与本地草稿留在组件里不受影响。
  const reload = useCallback(async (): Promise<void> => {
    // 已经在读时只挂标记：这一轮结束后立刻补读，事件不会因为撞上在途请求被丢掉。
    if (inFlight.current) {
      pendingReload.current = true
      return
    }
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
      setLoadError(null)
      const pending = pendingSelection.current
      if (pending === null) {
        setSnapshot(next)
        return
      }
      // 宿主已经写出新默认：乐观值完成使命，交回宿主快照。
      if (next.defaultSelection?.provider === pending.provider && next.defaultSelection.model === pending.model) {
        pendingSelection.current = null
        setSnapshot(next)
        return
      }
      // 宿主还在写：保留乐观值不让旧快照倒盖，并安排一次兜底重读。
      if (Date.now() - pending.at < PENDING_SELECTION_TTL_MS) {
        setSnapshot(applyDefaultSelection(next, pending.provider, pending.model))
        if (selectionRetryTimer.current === null) {
          selectionRetryTimer.current = window.setTimeout(() => {
            selectionRetryTimer.current = null
            void reload()
          }, PENDING_SELECTION_RETRY_MS)
        }
        return
      }
      // 超过保留窗口仍不一致：以宿主为准，收起乐观值。
      pendingSelection.current = null
      setSnapshot(next)
    } finally {
      inFlight.current = false
      if (mounted.current) setRefreshing(false)
      if (pendingReload.current) {
        pendingReload.current = false
        if (mounted.current) void reload()
      }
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

  const selectModel = useCallback(async (provider: string, model: string): Promise<void> => {
    if (selecting !== null) return
    if (snapshot?.defaultSelection?.provider === provider && snapshot.defaultSelection.model === model) return
    const key = `${provider}\u0000${model}`
    setSelecting(key)
    setSelectError(null)
    try {
      const error = await setDefaultModel(null, provider, model)
      if (!mounted.current) return
      if (error !== undefined) {
        setSelectError(error)
        return
      }
      // 写入成功后立刻反映到界面：紧跟的重读可能还是旧默认，不能让旧快照把选择倒盖回去。
      pendingSelection.current = { provider, model, at: Date.now() }
      setSnapshot(current => current === null ? current : applyDefaultSelection(current, provider, model))
      await reload()
    } finally {
      if (mounted.current) setSelecting(null)
    }
  }, [reload, selecting, snapshot])

  const groups = snapshot === null
    ? []
    : [
      { id: 'official', title: t('settings.official'), rows: snapshot.rows.filter(row => row.group === 'official') },
      { id: 'other', title: t('settings.others'), rows: snapshot.rows.filter(row => row.group === 'other') },
      { id: 'custom', title: t('settings.custom'), rows: snapshot.rows.filter(row => row.group === 'custom') },
    ].filter(group => group.rows.length > 0)

  const currentLabel = snapshot === null ? undefined : defaultLabelOf(snapshot)
  const chipText = snapshot === null
    ? (loadError === null ? t('settings.loading') : t('settings.broken'))
    : currentLabel ?? t('settings.defaultUnset')
  const detailText = currentLabel === undefined
    ? t('settings.defaultUnset')
    : t('settings.defaultCurrent', { model: currentLabel })

  return (
    <Card className="settings-card" aria-label={t('settings.models')} data-testid="settings-models">
      <Card.Header className="settings-card-head">
        <span className="settings-icon settings-icon-accent" aria-hidden="true"><Cpu /></span>
        <Card.Title>{t('settings.models')}</Card.Title>
        <div className="settings-card-head-actions">
          <Chip size="sm" variant="soft" color="accent" data-testid="settings-default-model-chip">{chipText}</Chip>
          <Button
            isIconOnly
            size="sm"
            variant="ghost"
            className="settings-models-refresh"
            data-testid="settings-models-refresh"
            aria-label={refreshing ? t('settings.modelsRefreshing') : t('settings.modelsRefresh')}
            isDisabled={refreshing}
            ref={(node) => { if (node !== null) node.title = refreshing ? t('settings.modelsRefreshing') : t('settings.modelsRefresh') }}
            onPress={() => { void reload() }}
          >
            <RefreshCw
              size={14}
              className={refreshing ? 'settings-models-refresh-icon spinning' : 'settings-models-refresh-icon'}
              aria-hidden="true"
            />
          </Button>
          <Button
            size="sm"
            variant="secondary"
            className="settings-models-toggle"
            data-testid="settings-models-toggle"
            aria-expanded={expanded}
            onPress={() => { setExpanded(value => !value) }}
          >
            {t('settings.modelsList', { count: snapshot?.rows.length ?? 0 })}
            <ChevronDown className={expanded ? 'settings-models-chevron expanded' : 'settings-models-chevron'} size={14} aria-hidden="true" />
          </Button>
        </div>
      </Card.Header>
      {expanded || loadError !== null || snapshot?.credentialError != null || snapshot?.cloudFallback === true ? (
        <Card.Content className="settings-models-body">
          {loadError !== null ? <p className="notice" data-testid="settings-models-error">{t('settings.loadError', { detail: loadError })}</p> : null}
          {expanded && snapshot === null && loadError === null ? <p className="settings-muted">{t('settings.loading')}</p> : null}
          {snapshot?.credentialError != null ? (
            <p className="settings-muted">{t('settings.credentialsError', { detail: snapshot.credentialError })}</p>
          ) : null}
          {snapshot?.cloudFallback === true ? (
            <p className="settings-muted" data-testid="settings-cloud-fallback">{t('settings.cloudModelsFallback')}</p>
          ) : null}

          {expanded && snapshot !== null && snapshot.status === 'ready' ? (
            <>
              {selectError !== null ? (
                <p className="notice" data-testid="settings-select-error">{t('settings.selectModelFailed', { detail: selectError })}</p>
              ) : null}

              <div className="settings-models-list">
                <div className="model-default" data-testid="settings-default-model">
                  <h4>{t('settings.defaultModel')}</h4>
                  <p className="settings-muted">{detailText}</p>
                </div>
                {groups.length === 0 ? <p className="settings-muted" data-testid="settings-no-providers">{t('settings.noProviders')}</p> : null}
                {groups.map(group => (
                  <div key={group.id} className="model-group">
                    <div className="model-group-title">{group.title}</div>
                    {group.rows.map(row => (
                      <ProviderRowView
                        key={row.provider}
                        row={row}
                        t={t}
                        busy={selecting !== null}
                        onSelect={(provider, model) => { void selectModel(provider, model) }}
                      />
                    ))}
                  </div>
                ))}
              </div>
            </>
          ) : null}
        </Card.Content>
      ) : null}
    </Card>
  )
}

/** 单行属性。 */
interface RowProps {
  readonly row: ProviderRow
  readonly t: Translate
  /** 有模型正在切换时，其余模型行不可再点。 */
  readonly busy: boolean
  readonly onSelect: (provider: string, model: string) => void
}

/** 一行 provider：摘要按钮与展开后的账号说明与模型列表。 */
function ProviderRowView({ row, t, busy, onSelect }: RowProps): JSX.Element {
  const [open, setOpen] = useState(false)
  const status = rowStatus(row)
  // 默认模型标签用目录里的展示名；目录里查不到时退回模型 id。
  const defaultName = row.defaultModel === undefined
    ? undefined
    : row.models.find(model => model.id === row.defaultModel)?.name ?? row.defaultModel

  return (
    <div className="model-row" data-testid="settings-provider-row" data-provider={row.provider}>
      <button type="button" className="model-row-main" aria-expanded={open} onClick={() => { setOpen(value => !value) }}>
        <span className="model-row-name">
          <span className="model-name">{row.displayName}</span>
          <span className="model-id">{row.provider}</span>
        </span>
        <span className="model-row-meta">
          {defaultName === undefined ? null : (
            <span className="model-tag model-tag-ok">{t('settings.isDefault', { model: defaultName })}</span>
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
                <li key={model.id}>
                  <button
                    type="button"
                    className="model-model-row"
                    data-testid={`settings-model-${row.provider}-${model.id}`}
                    aria-pressed={row.defaultModel === model.id}
                    disabled={busy}
                    onClick={() => { onSelect(row.provider, model.id) }}
                  >
                    <span className="model-name">{model.name}</span>
                    <span className="model-id">{model.id}</span>
                    {row.defaultModel === model.id ? (
                      <span className="model-tag model-tag-ok">{t('settings.modelCurrent')}</span>
                    ) : null}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}
