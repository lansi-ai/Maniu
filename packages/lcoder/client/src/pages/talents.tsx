/** 人才库页：全局（内置角色在前）与项目两库、表单、权限分支与引用拦截。 */

import { useEffect, useState } from 'react'
import type { JSX } from 'react'
import { Button, Card, Chip, Dropdown, Header, Separator } from '@heroui/react'
import { ChevronDown } from 'lucide-react'
import type { MessageKey, Translate } from '../locale.ts'
import type { ProjectScope } from '../workspace/use-workspaces.ts'
import {
  currentPresetId,
  isBuiltinTalentPreset,
  pluginPackageOf,
  type BuiltinPresetView,
  type TalentRow,
} from '../talents/model.ts'
import { personaSummaryKeyOf, toolCopyKeyOf, toolShortKeyOf } from '../talents/detail-copy.ts'
import type { BuiltinDetailState, TalentsHandle } from '../talents/use-talents.ts'
import {
  setRoleReasoning,
  useRoleModels,
  type RoleModelBinding,
  type RoleReasoningEffort,
} from '../talents/role-models.ts'
import { loadModelSettings, type ProviderRow } from '../settings/model-settings.ts'
import { TalentForm, type TalentFormValue } from './talent-form.tsx'
import { DetailDrawer } from './detail-drawer.tsx'
import { EnsureQueryClientProvider } from '../state/query-client.tsx'

/** 「跟随全局默认」菜单项与选中键。 */
const GLOBAL_MODEL_KEY = '__global__'

/**
 * 取宿主桥；测试或极少数未注入场景下不存在。
 * @returns 宿主桥；未注入时为 undefined。
 */
function hostBridge(): typeof window.lcoder | undefined {
  const host: { readonly lcoder?: typeof window.lcoder } = window
  return host.lcoder
}

/** 人才库页属性。 */
export interface TalentsPageProps {
  readonly t: Translate
  readonly signedIn: boolean
  readonly userId: string | null
  readonly project: ProjectScope | null
  readonly talents: TalentsHandle
}

interface Editing {
  readonly scope: 'global' | 'project'
  readonly row: TalentRow | null
}

/** 去掉一条键；动态删除属性会拖慢对象，集中在这里用重建代替。 */
function without<Value>(record: Readonly<Record<string, Value>>, key: string): Record<string, Value> {
  const next: Record<string, Value> = {}
  for (const [name, value] of Object.entries(record)) {
    if (name !== key) next[name] = value
  }
  return next
}

/**
 * 人才库页。
 * 查询上下文由 {@link EnsureQueryClientProvider} 兜底，直接渲染本组件的单测无需自带 Provider。
 * @param props - 词典、当前账号、项目、会话与运行面。
 * @returns 两库列表与表单。
 */
export function TalentsPage(props: TalentsPageProps): JSX.Element {
  return <EnsureQueryClientProvider><TalentsPageBody {...props} /></EnsureQueryClientProvider>
}

/**
 * 人才库页主体；运行时要求上层已有查询上下文。
 * @param props - 词典、当前账号、项目、会话与运行面。
 * @returns 两库列表与表单。
 */
function TalentsPageBody(props: TalentsPageProps): JSX.Element {
  const { t, talents } = props
  const [editing, setEditing] = useState<Editing | null>(null)
  const [blocked, setBlocked] = useState<Readonly<Record<string, readonly string[]>>>({})
  const [confirming, setConfirming] = useState<string | null>(null)
  const [actionErrors, setActionErrors] = useState<Readonly<Record<string, string>>>({})
  const [builtinOpen, setBuiltinOpen] = useState<string | null>(null)
  const [personaOpen, setPersonaOpen] = useState(false)
  const [devOpen, setDevOpen] = useState(false)
  const roleModels = useRoleModels()
  const [modelRows, setModelRows] = useState<readonly ProviderRow[]>([])

  // 可用模型只来自已激活且确实声明了模型的 provider；目录或凭据变化后重读。
  useEffect(() => {
    let disposed = false
    const refresh = (): void => {
      void loadModelSettings().then((snapshot) => {
        if (disposed) return
        setModelRows(snapshot.status === 'ready'
          ? snapshot.rows.filter(row => row.active && row.models.length > 0)
          : [])
      })
    }
    refresh()
    // 测试或宿主未注入桥时宿主不存在，事件订阅整体跳过。
    const host = hostBridge()
    const off = host === undefined ? undefined : host.onEvent((event) => {
      if (event.name === 'llm/models-updated' || event.name === 'credentials/reference-updated') refresh()
    })
    return () => {
      disposed = true
      if (off !== undefined) off()
    }
  }, [])

  const roleModelOf = (presetId: string): RoleModelBinding | undefined =>
    roleModels.map[currentPresetId(presetId)]

  const modelLabelOf = (presetId: string): string => {
    const binding = roleModelOf(presetId)
    if (binding === undefined || binding.provider === '' || binding.model === '') return t('talents.modelGlobal')
    const provider = modelRows.find(item => item.provider === binding.provider)
    if (provider === undefined) return binding.label ?? `${binding.provider} · ${binding.model}`
    const model = provider.models.find(item => item.id === binding.model)
    return `${provider.displayName} · ${model?.name ?? binding.model}`
  }

  const chooseRoleModel = (presetId: string, key: string): void => {
    if (key === GLOBAL_MODEL_KEY) {
      roleModels.set(presetId, null)
      return
    }
    const separator = key.indexOf('\u0000')
    if (separator <= 0) return
    const provider = key.slice(0, separator)
    const model = key.slice(separator + 1)
    const row = modelRows.find(item => item.provider === provider)
    const name = row?.models.find(item => item.id === model)?.name
    roleModels.set(presetId, name === undefined || row === undefined
      ? { provider, model }
      : { provider, model, label: `${row.displayName} · ${name}` })
  }

  const roleModelPicker = (presetId: string, testId: string): JSX.Element => {
    const binding = roleModelOf(presetId)
    const label = modelLabelOf(presetId)
    const selectedKey = binding === undefined || binding.provider === '' || binding.model === ''
      ? GLOBAL_MODEL_KEY
      : `${binding.provider}\u0000${binding.model}`
    return (
      <span className="talent-model-picker" onClick={(event) => { event.stopPropagation() }}>
        <Dropdown>
          <Dropdown.Trigger
            className="talent-model-trigger"
            data-testid={testId}
            aria-label={t('talents.modelPick')}
          >
            <span className="talent-model-trigger-label" title={label}>{label}</span>
            <ChevronDown size={12} aria-hidden="true" />
          </Dropdown.Trigger>
          <Dropdown.Popover className="talent-model-popover" placement="bottom right">
            <Dropdown.Menu
              aria-label={t('talents.modelPick')}
              selectionMode="single"
              selectedKeys={[selectedKey]}
              onAction={(key) => { chooseRoleModel(presetId, String(key)) }}
            >
              <Dropdown.Item
                key={GLOBAL_MODEL_KEY}
                id={GLOBAL_MODEL_KEY}
                textValue={t('talents.modelGlobal')}
                data-testid={`${testId}-global`}
              >
                <span>{t('talents.modelGlobal')}</span>
                <Dropdown.ItemIndicator />
              </Dropdown.Item>
              {modelRows.length === 0 ? (
                <Dropdown.Item
                  key="__empty__"
                  id="__empty__"
                  isDisabled
                  textValue={t('talents.modelsEmpty')}
                  data-testid={`${testId}-empty`}
                >
                  <span className="talent-model-option-muted">{t('talents.modelsEmpty')}</span>
                </Dropdown.Item>
              ) : modelRows.map(provider => (
                <Dropdown.Section key={provider.provider} id={provider.provider}>
                  <Header className="talent-model-group-head">{provider.displayName}</Header>
                  {provider.models.map(model => (
                    <Dropdown.Item
                      key={`${provider.provider}\u0000${model.id}`}
                      id={`${provider.provider}\u0000${model.id}`}
                      textValue={`${provider.displayName} · ${model.name}`}
                      data-testid={`${testId}-option-${provider.provider}-${model.id}`}
                    >
                      <span className="talent-model-option">{model.name}</span>
                      <Dropdown.ItemIndicator />
                    </Dropdown.Item>
                  ))}
                </Dropdown.Section>
              ))}
            </Dropdown.Menu>
          </Dropdown.Popover>
        </Dropdown>
      </span>
    )
  }

  /** 思考等级显示名；undefined 表示跟随全局/模型默认。 */
  const effortLabel = (effort: RoleReasoningEffort | undefined): string => {
    if (effort === 'off') return t('talents.effortOff')
    if (effort === 'low') return t('talents.effortLow')
    if (effort === 'medium') return t('talents.effortMedium')
    if (effort === 'high') return t('talents.effortHigh')
    return t('talents.effortInherit')
  }

  /** 五段思考等级选择器：跟随、关、低、中、高。 */
  const effortPicker = (presetId: string): JSX.Element => {
    const binding = roleModelOf(presetId)
    const current = binding?.reasoningEffort
    const choices: readonly { readonly value: RoleReasoningEffort | undefined; readonly key: MessageKey }[] = [
      { value: undefined, key: 'talents.effortInherit' },
      { value: 'off', key: 'talents.effortOff' },
      { value: 'low', key: 'talents.effortLow' },
      { value: 'medium', key: 'talents.effortMedium' },
      { value: 'high', key: 'talents.effortHigh' },
    ]
    return (
      <div
        className="talent-effort-picker"
        data-testid="talent-effort-picker"
        role="group"
        aria-label={t('talents.effortLabel')}
      >
        {choices.map(choice => (
          <button
            key={choice.key}
            type="button"
            className={choice.value === current ? 'talent-effort-option talent-effort-option-on' : 'talent-effort-option'}
            data-testid={`talent-effort-picker-${choice.value ?? 'inherit'}`}
            aria-pressed={choice.value === current}
            onClick={(event) => {
              event.stopPropagation()
              setRoleReasoning(presetId, choice.value)
            }}
          >
            {t(choice.key)}
          </button>
        ))}
      </div>
    )
  }

  /** 卡片底部的生效思考等级胶囊。 */
  const effortPill = (presetId: string): JSX.Element => {
    const effort = roleModelOf(presetId)?.reasoningEffort
    return (
      <span
        className="talent-effort-pill"
        data-testid="talent-effort-pill"
        data-effort={effort ?? 'inherit'}
        title={t('talents.effortLabel')}
      >
        {t('talents.effortPill', { level: effortLabel(effort) })}
      </span>
    )
  }

  const creatorOf = (row: TalentRow): string => row.ownerUserId === props.userId
    ? t('talents.creatorSelf')
    : t('talents.creatorOther', { id: row.ownerUserId.slice(0, 8) })

  const openBuiltin = (presetId: string): void => {
    setBuiltinOpen(presetId)
    setPersonaOpen(false)
    setDevOpen(false)
    talents.inspectBuiltin(presetId)
  }

  const askDelete = async (row: TalentRow): Promise<void> => {
    setActionErrors(current => without(current, row.id))
    const refs = await talents.checkRefs(row.id)
    if (!refs.ok) {
      setActionErrors(current => ({ ...current, [row.id]: refs.message }))
      return
    }
    if (refs.sessionIds.length > 0) {
      setBlocked(current => ({ ...current, [row.id]: refs.sessionIds }))
      setConfirming(null)
      return
    }
    setBlocked(current => without(current, row.id))
    setConfirming(row.id)
  }

  const confirmDelete = async (row: TalentRow): Promise<void> => {
    const failure = await talents.remove(row.id)
    setConfirming(null)
    if (failure !== null) setActionErrors(current => ({ ...current, [row.id]: failure }))
  }

  const save = async (scope: 'global' | 'project', row: TalentRow | null, value: TalentFormValue): Promise<string | null> => {
    const failure = row === null
      ? await talents.create({
        scope,
        ...scope === 'project' && talents.project?.projectId !== null && talents.project?.projectId !== undefined
          ? { projectId: talents.project.projectId }
          : {},
        name: value.name,
        description: value.description,
        config: value.config,
      })
      : await talents.update({
        id: row.id,
        name: value.name,
        description: value.description,
        config: value.config,
        expectedRevision: row.revision,
      })
    if (failure === null) setEditing(null)
    return failure
  }

  const card = (row: TalentRow): JSX.Element => {
    const applyError = talents.applyErrors[row.id]
    const actionError = actionErrors[row.id]
    const refs = blocked[row.id]
    const model = row.config.model === undefined
      ? t('talents.modelFollow')
      : `${row.config.model.provider}/${row.config.model.modelId}`
    const coreRole = row.config.basePreset ?? row.config.plugins?.[0]?.name ?? t('talents.modelFollow')
    const skills = row.config.plugins?.slice(0, 3).map(plugin => plugin.name) ?? []
    return (
      <article
        key={row.id}
        className="talent-card-shell"
        data-testid="talent-card"
        data-talent-id={row.id}
        data-scope={row.scope}
      >
        <Card className="info-card talent-card talent-bento">
          <Card.Header className="talent-card-head">
            <span className="talent-avatar" aria-hidden="true">{row.name.slice(0, 1)}</span>
            <div className="talent-heading">
              <Card.Title>{row.name}</Card.Title>
              <span className="talent-role" title={coreRole}>{coreRole}</span>
            </div>
            <Chip
              className="tag"
              size="sm"
              variant="soft"
              color={row.createdBy === 'ai' ? 'accent' : 'default'}
            >
              {row.createdBy === 'ai' ? t('talents.sourceAi') : t('talents.sourceUser')}
            </Chip>
          </Card.Header>
          <Card.Content className="talent-card-content">
            {row.description === '' ? null : <p className="detail-line talent-card-desc">{row.description}</p>}
            {skills.length > 0 && (
              <div className="talent-skills">
                {skills.map(name => (
                  <Chip key={name} size="sm" variant="secondary" title={name}>{name}</Chip>
                ))}
              </div>
            )}
            <Separator className="talent-divider" />
            <dl className="talent-meta">
              <div><dt>{t('talents.creator')}</dt><dd>{creatorOf(row)}</dd></div>
              <div><dt>{t('talents.model')}</dt><dd>{model}</dd></div>
            </dl>
            {!talents.applied.has(row.id) && applyError === undefined
              ? <p className="empty">{t('talents.applying')}</p>
              : null}
            {applyError === undefined ? null : <p className="problem">{t('talents.applyFailed', { detail: applyError })}</p>}
            {actionError === undefined ? null : <p className="problem">{actionError}</p>}
            {refs === undefined ? null : (
              <p className="problem" data-testid="talent-delete-blocked">
                {t('talents.deleteReferenced', { count: refs.length, sessions: refs.slice(0, 3).join('、') })}
              </p>
            )}
          </Card.Content>
          <Card.Footer className="talent-actions">
            {confirming === row.id ? (
              <>
                <span className="detail-line">{t('talents.deleteConfirm')}</span>
                <Button size="sm" variant="secondary" data-testid="talent-delete-cancel" onPress={() => { setConfirming(null) }}>
                  {t('talents.cancel')}
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  data-testid="talent-delete-confirm"
                  isDisabled={talents.busy}
                  onPress={() => { void confirmDelete(row) }}
                >
                  {t('talents.delete')}
                </Button>
              </>
            ) : row.canManage ? (
              <>
                <Button
                  size="sm"
                  variant="secondary"
                  data-testid="talent-edit"
                  onPress={() => { setEditing({ scope: row.scope, row }) }}
                >
                  {t('talents.edit')}
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  data-testid="talent-delete"
                  isDisabled={talents.busy}
                  onPress={() => { void askDelete(row) }}
                >
                  {t('talents.delete')}
                </Button>
              </>
            ) : (
              <span className="settings-muted" data-testid="talent-cannot-manage">{t('talents.cannotManage')}</span>
            )}
          </Card.Footer>
        </Card>
      </article>
    )
  }

  const builtinCard = (row: BuiltinPresetView): JSX.Element => {
    const actionError = actionErrors[row.id]
    return (
      <article
        key={row.id}
        className="talent-card-shell"
        data-testid="builtin-card"
        data-builtin-id={row.id}
        onClick={() => { openBuiltin(row.id) }}
      >
        <Card className="info-card talent-card builtin-card talent-bento">
          <Card.Header className="talent-card-head">
            <span className="talent-avatar talent-avatar-builtin" aria-hidden="true">{(row.name ?? row.id).slice(0, 1)}</span>
            <div className="talent-heading">
              <Card.Title>{row.name ?? row.id}</Card.Title>
            </div>
            <div className="builtin-tags">
              <Chip className="tag" size="sm" variant="soft" color="accent" data-testid="builtin-source">
                {t('talents.sourceBuiltin')}
              </Chip>
              {row.isDefault ? <Chip size="sm" variant="secondary">{t('talents.defaultRole')}</Chip> : null}
            </div>
          </Card.Header>
          <Card.Content className="talent-card-content">
            {row.description === undefined || row.description === ''
              ? null
              : <p className="detail-line talent-card-desc">{row.description}</p>}
            {row.broken === undefined ? null : (
              <p className="problem" data-testid="builtin-broken">{t('talents.builtinBroken', { detail: row.broken })}</p>
            )}
            {actionError === undefined ? null : <p className="problem">{actionError}</p>}
          </Card.Content>
          <Card.Footer className="talent-actions talent-card-model">
            {roleModelPicker(row.id, `builtin-model-select-${row.id}`)}
            {effortPill(row.id)}
          </Card.Footer>
        </Card>
      </article>
    )
  }

  const builtinTags = (row: BuiltinPresetView): JSX.Element => (
    <div className="builtin-tags">
      <span className="tag">{t('talents.sourceBuiltin')}</span>
      {row.isDefault ? <span className="tag">{t('talents.defaultRole')}</span> : null}
    </div>
  )

  /** 把「身份：… / 会做：… / 不做：…」一行拆成小卡：标题取冒号前的短标签，正文是后半句。 */
  const dutyCard = (line: string): JSX.Element => {
    const match = /^([^:：\n]{1,16})[:：]\s*/u.exec(line)
    const label = match?.[1]
    const body = match === null ? line : line.slice(match[0].length)
    return (
      <div className="builtin-duty-card" key={line}>
        {label === undefined ? null : <span className="builtin-duty-label">{label}：</span>}
        <p>{body}</p>
      </div>
    )
  }

  const builtinDrawer = (row: BuiltinPresetView): JSX.Element => {
    const detail: BuiltinDetailState | undefined = talents.builtinDetails[row.id]
    const summaryKey = personaSummaryKeyOf(row.id)
    const installed: ReadonlySet<string> | null = talents.catalog === null
      ? null
      : new Set(talents.catalog.plugins.map(plugin => plugin.name))
    return (
      <DetailDrawer
        t={t}
        testId="builtin-detail"
        closeTestId="builtin-detail-close"
        backdrop
        onClose={() => { setBuiltinOpen(null) }}
        attributes={{ 'data-builtin-id': row.id }}
        head={builtinTags(row)}
      >
        <div className="builtin-detail-head">
          <span className="talent-avatar talent-avatar-builtin" aria-hidden="true">{(row.name ?? row.id).slice(0, 1)}</span>
          <div className="builtin-detail-identity">
            <h3>{row.name ?? row.id}</h3>
            {row.description === undefined || row.description === '' ? null : <p className="detail-line">{row.description}</p>}
          </div>
        </div>
        <section className="builtin-model-card" data-testid="builtin-model-binding">
          <span className="builtin-model-card-label">{t('talents.modelBindingHint')}</span>
          {roleModelPicker(row.id, `builtin-model-select-${row.id}`)}
        </section>
        <section className="builtin-model-card" data-testid="builtin-effort-binding">
          <span className="builtin-model-card-label">{t('talents.effortLabel')}</span>
          {effortPicker(row.id)}
          <p className="hint-text">{t('talents.effortHint')}</p>
        </section>
        {row.broken === undefined ? null : (
          <p className="problem" data-testid="builtin-detail-broken">{t('talents.builtinBroken', { detail: row.broken })}</p>
        )}
        {detail === undefined || detail.loading ? (
          <p className="empty" data-testid="builtin-detail-loading">{t('talents.detailLoading')}</p>
        ) : (
          <>
            {detail.error === null ? null : (
              <p className="problem" data-testid="builtin-detail-error">{t('talents.detailFailed', { detail: detail.error })}</p>
            )}
            <section className="detail-section" data-testid="builtin-persona-section">
              <h4>{t('talents.dutySection')}</h4>
              {detail.error !== null
                ? null
                : detail.persona === null
                  ? <p className="empty">{t('talents.personaEmpty')}</p>
                  : summaryKey === undefined
                    ? (
                      <p className="detail-line" data-testid="builtin-persona-fallback">
                        {row.description === undefined || row.description === ''
                          ? t('talents.personaFallback')
                          : row.description}
                      </p>
                    )
                    : (
                      <div className="builtin-persona-summary" data-testid="builtin-persona-summary">
                        {t(summaryKey).split('\n').map(dutyCard)}
                      </div>
                    )}
            </section>
            <section className="detail-section" data-testid="builtin-tools-section">
              <h4>{t('talents.capabilitiesSection')}</h4>
              {detail.toolsError !== null ? (
                <p className="problem" data-testid="builtin-tools-error">
                  {t('talents.toolsUnavailable', { detail: detail.toolsError })}
                </p>
              ) : detail.tools.length === 0
                ? <p className="empty">{t('talents.toolsEmpty')}</p>
                : (
                  <>
                    <p className="detail-line" data-testid="builtin-tools-hint">{t('talents.toolsHoverHint')}</p>
                    <ul className="builtin-tools" data-testid="builtin-tools">
                      {detail.tools.map((tool) => {
                        const copyKey = toolCopyKeyOf(tool.name)
                        const copy = copyKey === undefined ? tool.description : t(copyKey)
                        const shortKey = toolShortKeyOf(tool.name)
                        return (
                          <li key={tool.name}>
                            <span
                              className="tag builtin-tool"
                              data-testid="builtin-tool"
                              data-tool-name={tool.name}
                              title={copy === '' ? undefined : copy}
                            >
                              {shortKey === undefined ? tool.name : t(shortKey)}
                            </span>
                          </li>
                        )
                      })}
                    </ul>
                  </>
                )}
            </section>
          </>
        )}
        <section className="detail-section builtin-dev" data-testid="builtin-dev-section">
          <Button
            size="sm"
            variant="secondary"
            data-testid="builtin-dev-toggle"
            aria-expanded={devOpen}
            onPress={() => { setDevOpen(current => !current) }}
          >
            {t('talents.devInfoToggle')}
          </Button>
          {devOpen ? (
            <div className="builtin-dev-body">
              <dl className="talent-meta">
                <div><dt>{t('talents.presetId')}</dt><dd className="mono">{row.id}</dd></div>
              </dl>
              {detail === undefined || detail.loading ? null : detail.persona === null ? null : (
                <>
                  <Button
                    size="sm"
                    variant="secondary"
                    data-testid="builtin-persona-toggle"
                    aria-expanded={personaOpen}
                    onPress={() => { setPersonaOpen(current => !current) }}
                  >
                    {personaOpen ? t('talents.personaHideFull') : t('talents.personaShowFull')}
                  </Button>
                  {personaOpen ? <pre className="builtin-persona" data-testid="builtin-persona">{detail.persona}</pre> : null}
                </>
              )}
              <section className="detail-section" data-testid="builtin-plugins-section">
                <h5>{t('talents.pluginsSection')}</h5>
                {detail === undefined || detail.loading || detail.error !== null ? null : (
                  <>
                    <p className="detail-line" data-testid="builtin-plugins-note">{t('talents.pluginsNote')}</p>
                    {detail.plugins.length === 0
                      ? <p className="empty">{t('talents.compositionEmpty')}</p>
                      : (
                        <ul className="plain-list compact" data-testid="builtin-plugins">
                          {detail.plugins.map((plugin, index) => {
                            const packageName = pluginPackageOf(plugin.name)
                            const unknown = installed !== null && packageName !== undefined && !installed.has(packageName)
                            return (
                              <li key={`${plugin.id ?? plugin.name}-${String(index)}`} className="builtin-plugin">
                                <strong>{plugin.id ?? plugin.name}</strong>
                                <span className="mono">{plugin.name}</span>
                                {plugin.group ? <span className="tag">{t('talents.pluginGroup')}</span> : null}
                                {plugin.disabled === 'yes' ? <span className="tag">{t('talents.pluginDisabled')}</span> : null}
                                {plugin.disabled === 'conditional'
                                  ? <span className="tag">{t('talents.pluginConditional')}</span>
                                  : null}
                                {unknown ? (
                                  <span className="tag" data-testid="builtin-plugin-unknown">{t('talents.pluginUnknown')}</span>
                                ) : null}
                              </li>
                            )
                          })}
                        </ul>
                      )}
                    {installed === null ? <p className="empty">{t('talents.pluginsUnchecked')}</p> : null}
                  </>
                )}
              </section>
            </div>
          ) : null}
        </section>
      </DetailDrawer>
    )
  }

  const globalGroup = (): JSX.Element => {
    const rows = talents.global
    return (
      <section className="talent-group" data-testid="talent-group-global">
        <header className="talent-group-head">
          <div>
            <h3>{t('talents.global')}</h3>
          </div>
          <div className="talent-group-actions">
            {hasRoleBindings ? (
              <Button
                size="sm"
                variant="secondary"
                data-testid="builtin-models-reset-all"
                onPress={() => { roleModels.clearAll() }}
              >
                {t('talents.modelsResetAll')}
              </Button>
            ) : null}
            <Button
              variant="primary"
              data-testid="talent-create-global"
              isDisabled={!canCreate}
              onPress={() => { setEditing({ scope: 'global', row: null }) }}
            >
              {t('talents.createGlobal')}
            </Button>
          </div>
        </header>
        {talents.builtinsError === null ? null : (
          <p className="problem" data-testid="talents-builtin-error">
            {t('talents.builtinFailed', { detail: talents.builtinsError })}
          </p>
        )}
        {talents.builtinsLoading ? <p className="empty" data-testid="talents-builtin-loading">{t('talents.builtinLoading')}</p> : null}
        {!talents.builtinsLoading && talents.builtinsError === null && talents.builtins.length === 0
          ? <p className="empty" data-testid="talent-empty-builtin">{t('talents.builtinEmpty')}</p>
          : null}
        {talents.builtins.length + rows.length === 0
          ? null
          : <div className="info-grid talent-bento-grid" data-testid="talent-list-global">
            {talents.builtins.map(builtinCard)}
            {rows.map(card)}
          </div>}
        {rows.length === 0 ? <p className="empty" data-testid="talent-empty">{t('talents.emptyGlobal')}</p> : null}
      </section>
    )
  }

  const label = (key: MessageKey): string => t(key)
  const projectReady = props.project !== null
  const identity = talents.project
  const hasProjectId = identity !== null && identity.state === 'ready' && identity.projectId !== null
  const canCreate = talents.catalog !== null && props.signedIn
  const hasRoleBindings = Object.keys(roleModels.map).some(id => isBuiltinTalentPreset(id))
  const openBuiltinRow = builtinOpen === null
    ? undefined
    : talents.builtins.find(row => row.id === builtinOpen)

  return (
    <section className="page" data-testid="page-talents">
      <header className="page-head page-toolbar">
        <div className="page-actions">
          <Button variant="secondary" data-testid="talent-reload" onPress={() => { talents.reload() }}>
            {t('talents.reload')}
          </Button>
        </div>
      </header>

      {talents.error === null ? null : (
        <pre className="problem" data-testid="talents-error">{label('talents.loadFailed')} {talents.error}</pre>
      )}
      {talents.loading ? <p className="empty" data-testid="talents-loading">{t('talents.loading')}</p> : null}
      {talents.catalogError === null ? null : (
        <p className="problem" data-testid="talents-catalog-error">
          {t('talents.catalogFailed', { detail: talents.catalogError })}
        </p>
      )}

      {editing !== null && talents.catalog !== null ? (
        <TalentForm
          t={t}
          catalog={talents.catalog}
          scope={editing.scope}
          initial={editing.row}
          busy={talents.busy}
          onCancel={() => { setEditing(null) }}
          onSave={value => save(editing.scope, editing.row, value)}
        />
      ) : null}

      {globalGroup()}

      <section className="talent-group" data-testid="talent-group-project">
        <header className="talent-group-head">
          <div>
            <h3>{t('talents.project')}</h3>
          </div>
          {hasProjectId ? (
            <Button
              variant="primary"
              data-testid="talent-create-project"
              isDisabled={!canCreate}
              onPress={() => { setEditing({ scope: 'project', row: null }) }}
            >
              {t('talents.createProject')}
            </Button>
          ) : null}
        </header>
        {!projectReady ? <p className="empty" data-testid="talent-project-missing">{t('talents.projectMissing')}</p> : null}
        {projectReady && talents.projectError !== null ? (
          <p className="problem">{t('talents.projectFailed', { detail: talents.projectError })}</p>
        ) : null}
        {projectReady && talents.projectError === null && identity === null
          ? <p className="empty">{t('talents.loading')}</p> : null}
        {projectReady && identity !== null && identity.state === 'missing-project' ? (
          <div className="talent-project-empty" data-testid="talent-project-unregistered">
            <strong>{t('talents.projectInitTitle')}</strong>
            <p>{t('talents.projectInitHint', { path: identity.detail ?? props.project.path })}</p>
            <Button
              variant="primary"
              data-testid="talent-project-init"
              isDisabled={talents.busy}
              onPress={() => { void talents.initProject() }}
            >
              {t('talents.projectInitAction')}
            </Button>
          </div>
        ) : null}
        {projectReady && identity !== null && identity.state === 'invalid' ? (
          <p className="problem" data-testid="talent-project-invalid">
            {t('talents.projectInvalid', { detail: identity.detail ?? '' })}
          </p>
        ) : null}
        {projectReady && identity !== null && identity.state === 'unbound' ? (
          <p className="empty" data-testid="talent-project-pending">{t('talents.loading')}</p>
        ) : null}
        {hasProjectId ? (
          talents.projectTalents.length === 0
            ? <p className="empty" data-testid="talent-empty-project">{t('talents.emptyProject')}</p>
            : <div className="info-grid talent-bento-grid" data-testid="talent-list-project">{talents.projectTalents.map(card)}</div>
        ) : null}
      </section>

      {openBuiltinRow === undefined ? null : builtinDrawer(openBuiltinRow)}
    </section>
  )
}
