/**
 * 省心工作台：项目就绪后的三卡首页，以及 `easy | pro` 体验模式的本地持久化。
 *
 * 省心模式只收敛入口，不改变项目数据：改需求跳对话、看原型跳原型页、运行系统
 * 直连宿主 `projectTemplates/devServer`。模式偏好存在 localStorage，切换后立即可逆。
 */

import { useCallback, useEffect, useState } from 'react'
import type { JSX } from 'react'
import { Button, Card, Chip, Switch } from '@heroui/react'
import { FileText, Frame, Zap } from 'lucide-react'

import type { Translate } from '../locale.ts'
import { browserStorage, type PreferenceStorage } from '../prefs.ts'
import {
  projectDevServer,
  type DevServerStatus,
  type ProjectTemplatesCall,
} from '../project-templates/remote.ts'
import { resolveLibraryCopy, usePrototypeLibraryState } from '../prototype/libraries.ts'
import type { RequirementDocRow } from '../spec/rows.ts'
import type { ProjectScope } from '../workspace/use-workspaces.ts'

/** 体验模式：省心只保留三张主卡，专业模式沿用原工作台。 */
export type ExperienceMode = 'easy' | 'pro'

/** 体验模式 localStorage 键。 */
export const EXPERIENCE_MODE_KEY = 'lcoder.ui.experienceMode'

/**
 * 读取体验模式；缺失或损坏时回到专业模式，避免老用户被静默切走。
 * @param storage - 可选本地存储。
 * @returns 当前模式。
 */
export function readExperienceMode(storage: PreferenceStorage | undefined = browserStorage()): ExperienceMode {
  if (storage === undefined) return 'pro'
  try {
    return storage.getItem(EXPERIENCE_MODE_KEY) === 'easy' ? 'easy' : 'pro'
  } catch {
    // 存储不可用时按专业模式渲染，不阻止应用启动。
    return 'pro'
  }
}

/**
 * 写入体验模式。
 * @param mode - 目标模式。
 * @param storage - 可选本地存储。
 */
export function writeExperienceMode(
  mode: ExperienceMode,
  storage: PreferenceStorage | undefined = browserStorage(),
): void {
  if (storage === undefined) return
  try {
    storage.setItem(EXPERIENCE_MODE_KEY, mode)
  } catch {
    // 配额满或被禁用时本次内存切换仍然生效。
  }
}

/**
 * 订阅并持久化体验模式。
 * @returns 当前模式与写入口。
 */
export function useExperienceMode(): {
  readonly mode: ExperienceMode
  readonly setMode: (mode: ExperienceMode) => void
} {
  const [mode, setModeState] = useState<ExperienceMode>(readExperienceMode)
  useEffect(() => {
    const onStorage = (event: StorageEvent): void => {
      if (event.key === null || event.key === EXPERIENCE_MODE_KEY) setModeState(readExperienceMode())
    }
    window.addEventListener('storage', onStorage)
    return () => { window.removeEventListener('storage', onStorage) }
  }, [])
  const setMode = useCallback((next: ExperienceMode) => {
    writeExperienceMode(next)
    setModeState(next)
  }, [])
  return { mode, setMode }
}

/** 省心工作台属性。 */
export interface EasyWorkbenchProps {
  readonly t: Translate
  readonly project: ProjectScope
  readonly requirements: readonly RequirementDocRow[]
  readonly mode: ExperienceMode
  readonly onModeChange: (mode: ExperienceMode) => void
  /** 跳对话页并把引导文案放进输入框。 */
  readonly onOpenChat: (guide: string) => void
  readonly onOpenPrototype: () => void
  readonly onSaveTemplate: () => void
  /** 可选一元调用；测试注入假传输。 */
  readonly call?: ProjectTemplatesCall | undefined
}

function portalKeyOf(projectPath: string): 'easy.portalDual' | 'easy.portalMobile' | 'easy.portalDesktop' {
  const storage = browserStorage()
  if (storage === undefined) return 'easy.portalDual'
  try {
    const raw = storage.getItem(`lcoder.prototype.portal-devices.${projectPath}`)
    if (raw === null) return 'easy.portalDual'
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return 'easy.portalDual'
    const record = parsed as Record<string, unknown>
    if (record.admin !== undefined) return 'easy.portalDual'
    if (record.user === 'desktop') return 'easy.portalDesktop'
    return 'easy.portalMobile'
  } catch {
    // 坏缓存只影响展示标签，不影响入口。
    return 'easy.portalDual'
  }
}

/**
 * 省心工作台。
 * @param props - 项目、需求、模式与三张卡的回调。
 * @returns 三卡首页。
 */
export function EasyWorkbench(props: EasyWorkbenchProps): JSX.Element {
  const t = props.t
  const libraryState = usePrototypeLibraryState()
  const library = libraryState.libraries.find(item => item.id === libraryState.defaultLibraryId)
  const [status, setStatus] = useState<DevServerStatus | null>(null)
  const [busy, setBusy] = useState<'start' | 'stop' | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    void projectDevServer(props.project.path, 'status', props.call).then((result) => {
      if (!active) return
      if (result.ok) {
        setStatus(result.value)
        return
      }
      setError(t('easy.runStatusFailed', { detail: `${result.error.code}: ${result.error.message}` }))
    })
    return () => { active = false }
  }, [props.call, props.project.path, t])

  const toggleRun = async (): Promise<void> => {
    if (busy !== null) return
    const action = status?.running === true ? 'stop' : 'start'
    setBusy(action)
    setError(null)
    const result = await projectDevServer(props.project.path, action, props.call)
    setBusy(null)
    if (!result.ok) {
      setError(t('easy.runFailed', { detail: `${result.error.code}: ${result.error.message}` }))
      return
    }
    setStatus(result.value)
  }

  const guide = t('easy.chatGuide')
  const modules = props.requirements.slice(0, 4)

  return (
    <section className="page easy-workbench" data-testid="page-easy-workbench">
      <Card className="easy-hero" data-testid="easy-hero">
        <div className="easy-hero-main">
          <span className="easy-hero-icon" aria-hidden="true">LC</span>
          <div>
            <div className="easy-hero-title-row">
              <h3>{props.project.title}</h3>
              <Chip size="sm" variant="soft" color="success">{t('easy.badgeReady')}</Chip>
            </div>
            <p>{props.project.path}</p>
          </div>
        </div>
        <div className="easy-hero-actions">
          <Switch
            isSelected={props.mode === 'easy'}
            data-testid="easy-mode-switch"
            onChange={(selected) => { props.onModeChange(selected ? 'easy' : 'pro') }}
          >
            <Switch.Control><Switch.Thumb /></Switch.Control>
            <Switch.Content>{t(props.mode === 'easy' ? 'easy.modeEasy' : 'easy.modePro')}</Switch.Content>
          </Switch>
          <Button size="sm" variant="secondary" data-testid="easy-save-template" onPress={props.onSaveTemplate}>
            {t('easy.saveTemplate')}
          </Button>
        </div>
      </Card>

      <div className="easy-cards">
        <Card className="easy-card" data-testid="easy-card-requirements">
          <span className="easy-card-icon accent" aria-hidden="true"><FileText size={22} /></span>
          <h3>{t('easy.cardRequirements')}</h3>
          <div className="easy-card-chips">
            {modules.length === 0
              ? <Chip size="sm" variant="soft">{t('easy.requirementsEmpty')}</Chip>
              : modules.map(row => <Chip key={row.id} size="sm" variant="soft">{row.title ?? row.id}</Chip>)}
          </div>
          <Button
            variant="secondary"
            className="easy-card-action"
            data-testid="easy-open-chat"
            onPress={() => { props.onOpenChat(guide) }}
          >
            {t('easy.cardRequirementsAction')}
          </Button>
        </Card>

        <Card className="easy-card" data-testid="easy-card-prototype">
          <span className="easy-card-icon design" aria-hidden="true"><Frame size={22} /></span>
          <h3>{t('easy.cardPrototype')}</h3>
          <div className="easy-status">
            <div><span>{t('easy.skinLabel')}</span><strong>{library === undefined ? libraryState.defaultLibraryId : resolveLibraryCopy(library, t).name}</strong></div>
            <div><span>{t('easy.portalLabel')}</span><strong>{t(portalKeyOf(props.project.path))}</strong></div>
          </div>
          <Button
            variant="secondary"
            className="easy-card-action"
            data-testid="easy-open-prototype"
            onPress={props.onOpenPrototype}
          >
            {t('easy.cardPrototypeAction')}
          </Button>
        </Card>

        <Card className="easy-card" data-testid="easy-card-run">
          <span className="easy-card-icon success" aria-hidden="true"><Zap size={22} /></span>
          <h3>{t('easy.cardRun')}</h3>
          <div className="easy-status">
            <div>
              <span>{t('easy.runState')}</span>
              <strong className={status?.running === true ? 'easy-running' : undefined}>
                {status?.running === true ? t('easy.runRunning') : t('easy.runStopped')}
              </strong>
            </div>
            <div>
              <span>{t('easy.runAddress')}</span>
              {status?.running === true && status.url !== undefined
                ? (
                  <button
                    type="button"
                    className="easy-address"
                    data-testid="easy-run-address"
                    onClick={() => { window.open(status.url ?? '', '_blank', 'noopener,noreferrer') }}
                  >
                    {status.url}
                  </button>
                )
                : <strong>—</strong>}
            </div>
          </div>
          {error !== null && <p className="problem easy-error" data-testid="easy-run-error">{error}</p>}
          <Button
            variant={status?.running === true ? 'secondary' : 'primary'}
            className="easy-card-action"
            data-testid="easy-run-toggle"
            isDisabled={busy !== null}
            onPress={() => { void toggleRun() }}
          >
            {busy === 'start'
              ? t('easy.runStarting')
              : busy === 'stop'
                ? t('easy.runStopping')
                : status?.running === true ? t('easy.runStop') : t('easy.runStart')}
          </Button>
        </Card>
      </div>
    </section>
  )
}
