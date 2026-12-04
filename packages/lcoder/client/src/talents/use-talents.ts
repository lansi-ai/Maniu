/** 人才库运行面：读云端两库、维护本机清单、按摘要下发/撤回，并把失败逐条留下。 */

import { QueryClientContext, useQuery, type QueryClient } from '@tanstack/react-query'
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { createAppQueryClient } from '../state/query-client.tsx'
import { queryKeys } from '../state/query-keys.ts'
import {
  applyRowOf, attemptOf, needsProjectIdFix, planSync, presetIdOf, type BuiltinPresetView, type PresetPluginView,
  type TalentApplyFailure, type TalentCatalogView, type TalentProjectView, type TalentRow, type TalentToolView,
} from './model.ts'
import {
  applyTalent, createTalent as createCloudTalent, deleteTalent as deleteCloudTalent, ensureProjectIdentity,
  listTalents, loadBuiltinPresets, loadCatalog, loadPresetDocument, loadPresetTools, loadProjectIdentity,
  removeTalent, talentSessionRefs, updateTalent as updateCloudTalent,
  type CreateTalentInput, type UpdateTalentInput,
} from './api.ts'

/** 挂载人才库运行面的输入。 */
export interface TalentsOptions {
  /** 云端是否已登录；未登录时不下发也不读取云端人才。 */
  readonly signedIn: boolean
  /** 当前项目根目录；没有项目时只有全局库。 */
  readonly projectPath: string | null
  /** 宿主是否已就绪；未就绪时挂起所有宿主/云端读取，就绪后自动加载。缺省为 true。 */
  readonly hostReady?: boolean
}

/** 一个内置角色的详情：人设、插件组合与工具面各自留下失败原因。 */
export interface BuiltinDetailState {
  readonly loading: boolean
  /** 人设与插件组合读不到时的原因。 */
  readonly error: string | null
  readonly persona: string | null
  readonly plugins: readonly PresetPluginView[]
  readonly tools: readonly TalentToolView[]
  /** 工具面读不到或 preset 不可用时的原因。 */
  readonly toolsError: string | null
}

/** 页面拿到的运行面。 */
export interface TalentsHandle {
  readonly catalog: TalentCatalogView | null
  readonly catalogError: string | null
  readonly project: TalentProjectView | null
  readonly projectError: string | null
  readonly global: readonly TalentRow[]
  readonly projectTalents: readonly TalentRow[]
  readonly builtins: readonly BuiltinPresetView[]
  readonly builtinsLoading: boolean
  readonly builtinsError: string | null
  /** 已按需读过的内置角色详情；按 preset id 分组。 */
  readonly builtinDetails: Readonly<Record<string, BuiltinDetailState>>
  readonly loading: boolean
  readonly error: string | null
  /** 单条人才的下发或撤回失败；按人才 id 分组。 */
  readonly applyErrors: Readonly<Record<string, string>>
  /** 已成功下发、可以发起会话的人才 id。 */
  readonly applied: ReadonlySet<string>
  readonly busy: boolean
  /** 人才 preset id → 显示名；会话列表用它标注归属。 */
  readonly presetNames: Readonly<Record<string, string>>
  reload(): void
  create(input: CreateTalentInput): Promise<string | null>
  update(input: UpdateTalentInput): Promise<string | null>
  remove(id: string): Promise<string | null>
  checkRefs(id: string): Promise<TalentSessionRefs>
  /** 第一次打开某个内置角色时读它的详情；已读过的不再重复调用。 */
  inspectBuiltin(presetId: string): void
  /** 为当前项目生成最小档案并绑定 projectId；成功后刷新两库。 */
  initProject(): Promise<string | null>
}

/** 删除前查引用的结果。 */
export type TalentSessionRefs =
  | { readonly ok: true; readonly sessionIds: readonly string[] }
  | { readonly ok: false; readonly message: string }

/** 本机插件清单与内置名册的快照：两者各自保留失败原因。 */
interface TalentRosterSnapshot {
  readonly catalog: TalentCatalogView | null
  readonly catalogError: string | null
  readonly builtins: readonly BuiltinPresetView[]
  readonly builtinsError: string | null
}

/** 全局与项目两库的快照；项目读取失败只记在一处。 */
interface TalentRowsSnapshot {
  readonly global: readonly TalentRow[]
  readonly projectTalents: readonly TalentRow[]
  readonly error: string | null
}

const EMPTY_TALENT_ROWS: readonly TalentRow[] = []
const EMPTY_BUILTINS: readonly BuiltinPresetView[] = []

/**
 * 取人才库 hook 使用的查询客户端。
 * 入口已提供上下文时复用同一份缓存；直接渲染 hook 的单测退回本实例的客户端。
 * @returns 可用的查询客户端。
 */
function useTalentQueryClient(): QueryClient {
  const existing = useContext(QueryClientContext)
  return useMemo(() => existing ?? createAppQueryClient(), [existing])
}

/**
 * 订阅云端人才并按摘要下发到宿主。
 *
 * 摘要不变的人才不会重复下发；单条人才用单独一次调用，任何一条失败都只
 * 记在这条人才上。退出登录时尝试撤回全部已下发人才，仍有会话引用的由宿主
 * 拒绝，保留到下个会话结束后再清。
 * @param options - 登录态、项目路径与宿主就绪态。
 * @returns 页面使用的数据与动作。
 */
export function useTalents(options: TalentsOptions): TalentsHandle {
  const { signedIn, projectPath } = options
  const ready = options.hostReady ?? true
  const queryClient = useTalentQueryClient()
  const [project, setProject] = useState<TalentProjectView | null>(null)
  const [projectError, setProjectError] = useState<string | null>(null)
  const [builtinDetails, setBuiltinDetails] = useState<Readonly<Record<string, BuiltinDetailState>>>({})
  const [applyErrors, setApplyErrors] = useState<Readonly<Record<string, string>>>({})
  const [applied, setApplied] = useState<ReadonlySet<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [reloadSeq, setReloadSeq] = useState(0)
  const appliedRef = useRef(new Map<string, string>())
  const failedRef = useRef(new Map<string, TalentApplyFailure>())
  const syncingRef = useRef(false)
  const queuedRef = useRef<readonly TalentRow[] | null>(null)
  const signedInRef = useRef(signedIn)
  const fixedPathsRef = useRef(new Set<string>())
  const inspectedRef = useRef(new Set<string>())

  /** 手动刷新与增删改后重读：身份类 effect 仍靠序号，目录类查询走缓存失效。 */
  const reload = useCallback(() => {
    setReloadSeq(current => current + 1)
    void queryClient.invalidateQueries({ queryKey: ['talents'] })
  }, [queryClient])

  const rosterQuery = useQuery({
    queryKey: queryKeys.talentCatalog(projectPath ?? '', signedIn),
    enabled: ready,
    staleTime: 0,
    queryFn: async (): Promise<TalentRosterSnapshot> => {
      const [catalogAnswer, builtinsAnswer] = await Promise.all([loadCatalog(), loadBuiltinPresets()])
      return {
        catalog: catalogAnswer.ok ? catalogAnswer.value : null,
        catalogError: catalogAnswer.ok ? null : `${catalogAnswer.code}: ${catalogAnswer.message}`,
        builtins: builtinsAnswer.ok ? builtinsAnswer.value : [],
        builtinsError: builtinsAnswer.ok ? null : `${builtinsAnswer.code}: ${builtinsAnswer.message}`,
      }
    },
  }, queryClient)
  const catalog = rosterQuery.data?.catalog ?? null
  const catalogError = rosterQuery.data?.catalogError ?? null
  const builtins = rosterQuery.data?.builtins ?? EMPTY_BUILTINS
  const builtinsError = rosterQuery.data?.builtinsError ?? null
  // 宿主未就绪时名册保持加载态：与迁移前的初值一致，避免页面先闪一下空名册。
  const builtinsLoading = !ready || rosterQuery.isPending

  useEffect(() => {
    if (!ready) return
    if (!signedIn || projectPath === null) {
      setProject(null)
      setProjectError(null)
      return
    }
    let disposed = false
    const isDisposed = (): boolean => disposed
    void loadProjectIdentity(projectPath).then(async (answer) => {
      if (isDisposed()) return
      if (!answer.ok) {
        setProject(null)
        setProjectError(`${answer.code}: ${answer.message}`)
        return
      }
      if (needsProjectIdFix(answer.value, fixedPathsRef.current)) {
        // 老项目缺字段：读到即补一次，同一路径在本进程内不重复尝试；缺文件仍由只读结果报错。
        fixedPathsRef.current.add(projectPath)
        const fixed = await ensureProjectIdentity(projectPath)
        if (isDisposed()) return
        if (!fixed.ok) {
          setProject(answer.value)
          setProjectError(`${fixed.code}: ${fixed.message}`)
          return
        }
        setProject(fixed.value)
        setProjectError(null)
        return
      }
      setProject(answer.value)
      setProjectError(null)
    })
    return () => { disposed = true }
  }, [ready, signedIn, projectPath, reloadSeq])

  const identityPending = projectPath !== null && (project === null || project.path !== projectPath)
  const rowsEnabled = ready && signedIn && !identityPending
  const rowsQuery = useQuery({
    // 项目身份（projectId/state）是目录的一部分：身份补齐后换键自动重读。
    queryKey: [
      ...queryKeys.talentCatalog(projectPath ?? '', signedIn),
      'rows',
      project?.projectId ?? null,
      project?.state ?? null,
    ],
    enabled: rowsEnabled,
    staleTime: 0,
    queryFn: async (): Promise<TalentRowsSnapshot> => {
      const globalAnswer = await listTalents('global')
      if (!globalAnswer.ok) {
        return { global: [], projectTalents: [], error: `${globalAnswer.code}: ${globalAnswer.message}` }
      }
      let projectRows: readonly TalentRow[] = []
      let projectFailure: string | null = null
      if (project !== null && project.state === 'ready' && project.projectId !== null) {
        const projectAnswer = await listTalents('project', project.projectId)
        if (projectAnswer.ok) projectRows = projectAnswer.value
        else projectFailure = `${projectAnswer.code}: ${projectAnswer.message}`
      }
      return { global: globalAnswer.value, projectTalents: projectRows, error: projectFailure }
    },
  }, queryClient)
  const global = rowsQuery.data?.global ?? EMPTY_TALENT_ROWS
  const projectTalents = rowsQuery.data?.projectTalents ?? EMPTY_TALENT_ROWS
  const error = rowsQuery.data?.error ?? null
  const loading = rowsEnabled && rowsQuery.isPending

  const reconcile = useCallback(async (rows: readonly TalentRow[]): Promise<void> => {
    const plan = planSync(appliedRef.current, rows)
    const nextErrors: Record<string, string> = {}
    const nextApplied = new Set<string>(plan.unchanged)
    for (const row of plan.apply) {
      const attempt = attemptOf(row, failedRef.current)
      if (attempt.kind === 'skip') {
        // 同一份配置已经失败过：保留可读原因，不每轮重试同一份定义。
        nextErrors[row.id] = attempt.message
        continue
      }
      const answer = await applyTalent(applyRowOf(row))
      if (answer.ok) {
        appliedRef.current.set(row.id, attempt.digest)
        failedRef.current.delete(row.id)
        nextApplied.add(row.id)
      } else {
        const message = `${answer.code}: ${answer.message}`
        failedRef.current.set(row.id, { digest: attempt.digest, message })
        nextErrors[row.id] = message
      }
    }
    for (const id of plan.remove) {
      const answer = await removeTalent(id)
      if (answer.ok || answer.code === 'agent-talent/not-found') {
        appliedRef.current.delete(id)
        failedRef.current.delete(id)
      } else {
        // 仍有本机会话引用时宿主拒绝撤回；保留登记，等会话结束后的下一次同步再试。
        nextErrors[id] = `${answer.code}: ${answer.message}`
      }
    }
    setApplied(nextApplied)
    setApplyErrors(nextErrors)
  }, [])

  const runSync = useCallback(async (rows: readonly TalentRow[]): Promise<void> => {
    if (syncingRef.current) {
      queuedRef.current = rows
      return
    }
    syncingRef.current = true
    try {
      let current = rows
      for (;;) {
        await reconcile(current)
        const queued = queuedRef.current
        if (queued === null) break
        queuedRef.current = null
        current = queued
      }
    } finally {
      syncingRef.current = false
    }
  }, [reconcile])

  useEffect(() => {
    if (!ready) return
    if (!signedIn || loading || error !== null) return
    void runSync([...global, ...projectTalents])
  }, [ready, signedIn, loading, error, global, projectTalents, runSync])

  useEffect(() => {
    const was = signedInRef.current
    signedInRef.current = signedIn
    // 登录态切换后两库与名册都可能换账号：整片失效，由 key 变化或失效重取。
    void queryClient.invalidateQueries({ queryKey: ['talents'] })
    if (!was || signedIn) return
    const ids = [...appliedRef.current.keys()]
    appliedRef.current.clear()
    failedRef.current.clear()
    setApplied(new Set())
    setApplyErrors({})
    for (const id of ids) void removeTalent(id)
  }, [queryClient, signedIn])

  const finishMutation = useCallback((answer: { ok: boolean; code?: string; message?: string }): string | null => {
    if (answer.ok) {
      reload()
      return null
    }
    return `${answer.code ?? 'error'}: ${answer.message ?? ''}`
  }, [reload])

  const create = useCallback(async (input: CreateTalentInput): Promise<string | null> => {
    setBusy(true)
    try {
      return finishMutation(await createCloudTalent(input))
    } finally {
      setBusy(false)
    }
  }, [finishMutation])

  const update = useCallback(async (input: UpdateTalentInput): Promise<string | null> => {
    setBusy(true)
    try {
      return finishMutation(await updateCloudTalent(input))
    } finally {
      setBusy(false)
    }
  }, [finishMutation])

  const remove = useCallback(async (id: string): Promise<string | null> => {
    setBusy(true)
    try {
      return finishMutation(await deleteCloudTalent(id))
    } finally {
      setBusy(false)
    }
  }, [finishMutation])

  const checkRefs = useCallback(async (id: string): Promise<TalentSessionRefs> => {
    const answer = await talentSessionRefs(id)
    return answer.ok ? { ok: true, sessionIds: answer.value } : { ok: false, message: `${answer.code}: ${answer.message}` }
  }, [])

  const initProject = useCallback(async (): Promise<string | null> => {
    if (projectPath === null) return 'talents/project-missing'
    setBusy(true)
    try {
      const answer = await ensureProjectIdentity(projectPath, { initIfMissing: true })
      if (!answer.ok) {
        const message = `${answer.code}: ${answer.message}`
        setProjectError(message)
        return message
      }
      // 档案已生成或补全：记下路径，读身份时不再重复尝试补写。
      fixedPathsRef.current.add(projectPath)
      setProject(answer.value)
      setProjectError(null)
      reload()
      return null
    } finally {
      setBusy(false)
    }
  }, [projectPath, reload])

  const inspectBuiltin = useCallback((presetId: string): void => {
    if (inspectedRef.current.has(presetId)) return
    inspectedRef.current.add(presetId)
    setBuiltinDetails(current => ({
      ...current,
      [presetId]: { loading: true, error: null, persona: null, plugins: [], tools: [], toolsError: null },
    }))
    // 详情按 preset id 进查询缓存：同一角色重复打开只读一次，失败的不缓存。
    void queryClient.query({
      queryKey: queryKeys.talentBuiltinDetail(presetId),
      staleTime: 0,
      queryFn: async (): Promise<{ readonly state: BuiltinDetailState; readonly failed: boolean }> => {
        const [document, tools] = await Promise.all([loadPresetDocument(presetId), loadPresetTools(presetId)])
        const failure = document.ok ? null : `${document.code}: ${document.message}`
        const toolsFailure = tools.ok ? null : `${tools.code}: ${tools.message}`
        return {
          failed: failure !== null || toolsFailure !== null,
          state: {
            loading: false,
            error: failure,
            persona: document.ok ? document.value.persona ?? null : null,
            plugins: document.ok ? document.value.plugins : [],
            tools: tools.ok ? tools.value.tools : [],
            toolsError: toolsFailure ?? (tools.ok ? tools.value.broken ?? null : null),
          },
        }
      },
    }).then((result) => {
      // 读失败的不算读过，下次打开详情重试。
      if (result.failed) inspectedRef.current.delete(presetId)
      setBuiltinDetails(current => ({ ...current, [presetId]: result.state }))
    }).catch(() => {
      inspectedRef.current.delete(presetId)
    })
  }, [queryClient])

  const presetNames = useMemo(() => {
    const names: Record<string, string> = {}
    for (const row of [...global, ...projectTalents]) names[presetIdOf(row.id)] = row.name
    return names
  }, [global, projectTalents])

  return {
    catalog, catalogError, project, projectError, global, projectTalents, builtins, builtinsLoading, builtinsError,
    builtinDetails, loading, error, applyErrors, applied, busy, presetNames, reload, create, update, remove,
    checkRefs, inspectBuiltin, initProject,
  }
}
