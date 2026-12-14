/**
 * 资源库 AI 沉淀的全局任务缓存：计时、步骤流转与重试快照都收在 vanilla store 内。
 * 组件只读快照并派发意图，不持有计时器或重试状态。
 */

import { createStore, useStore } from 'zustand'
import type { StoreApi } from 'zustand'
import type {
  DistillBridge, ResourceDistillEvent, ResourceDistillRequest, ResourceDistillResult,
  ResourceDistillResume, ResourceDistillStepId,
} from '../prototype/resource-distill.ts'

/** 步骤状态。 */
export type DistillStepStatus = 'pending' | 'running' | 'done' | 'error'

/** 一条清单步骤。 */
export interface DistillStep {
  readonly id: ResourceDistillStepId
  readonly status: DistillStepStatus
  readonly detail: string
}

/** 已入库结果；任一类型未完成时保留 null。 */
export interface DistillSavedResult {
  readonly libraryId: string | null
  readonly templateId: string | null
}

/** 引擎事件之外，界面自己产生的明细事件。 */
export type DistillDetailEvent =
  | ResourceDistillEvent
  | { readonly type: 'pending' | 'cancel' | 'retry'; readonly step: ResourceDistillStepId }
  | { readonly type: 'started'; readonly label: string }

/** 单轮执行的参数；运行器由调用方注入，便于测试替身。 */
export interface DistillStepRunArgs {
  readonly request: ResourceDistillRequest
  readonly sourceLabel: string
  readonly signal: AbortSignal
  readonly resume?: ResourceDistillResume
  readonly bridge?: DistillBridge
  readonly onEvent: (event: ResourceDistillEvent) => void
}

/** 单轮执行器。 */
export type DistillStepRunner = (args: DistillStepRunArgs) => Promise<ResourceDistillResult & {
  readonly sessionId: string
}>

/** 发起一次沉淀所需的全部输入。 */
export interface ResourceDistillStartInput {
  readonly sourceLabel: string
  readonly request: ResourceDistillRequest
  readonly run: DistillStepRunner
  readonly bridge?: DistillBridge
  readonly onSaved?: (result: ResourceDistillResult) => void
  readonly describe: (event: DistillDetailEvent) => string
}

/** 给「活动会话」中心与资源库按钮用的只读任务视图。 */
export interface ResourceDistillJobView {
  readonly active: boolean
  readonly sourceLabel: string
  readonly sessionId: string | null
  readonly running: boolean
  readonly failed: boolean
  readonly doneCount: number
  readonly total: number
  readonly detail: string
  readonly unreadFailure: boolean
}

/** 沉淀弹窗的全局状态与操作。 */
export interface ResourceDistillStoreState {
  readonly modalOpen: boolean
  readonly mode: 'form' | 'progress'
  readonly sourceLabel: string
  readonly sessionId: string | null
  readonly elapsedSeconds: number
  readonly steps: readonly DistillStep[]
  readonly savedResult: DistillSavedResult | null
  readonly unreadFailure: boolean
  /**
   * 打开输入态；可同时登记保存后的资源库选中回调。
   * @param onSaved - 入库成功后由 store 调用一次。
   */
  openForm(onSaved?: (result: ResourceDistillResult) => void): void
  /** 原地弹回进度态；没有任务时留在输入态。 */
  openProgress(): void
  /** 收起弹窗；运行中的任务继续在后台跑。 */
  closeModal(): void
  /**
   * 开始一次新任务，重置计时与步骤。
   * @param input - 来源名、材料、执行器与本地化回调。
   */
  start(input: ResourceDistillStartInput): Promise<void>
  /** 在同一会话里只续跑未完成步骤。 */
  retryFailed(): Promise<void>
  /** 取消当前运行并交给引擎停流。 */
  abort(): void
  /** 收尾并清空任务状态。 */
  finishAndReset(): void
  /** 清除失败未读提醒。 */
  markFailureRead(): void
}

/** 沉淀任务 store 句柄。 */
export type ResourceDistillStore = StoreApi<ResourceDistillStoreState>

/** 空闲状态；每次 reset 都取新对象，避免订阅者拿到旧引用。 */
function idleState(): Pick<ResourceDistillStoreState,
  'modalOpen' | 'mode' | 'sourceLabel' | 'sessionId' | 'elapsedSeconds' | 'steps' | 'savedResult' | 'unreadFailure'> {
  return {
    modalOpen: false,
    mode: 'form',
    sourceLabel: '',
    sessionId: null,
    elapsedSeconds: 0,
    steps: [],
    savedResult: null,
    unreadFailure: false,
  }
}

/**
 * 按沉淀目标生成清单；扫描与入库始终在两端。
 * @param targets - 本次选择的沉淀目标。
 * @param describe - 明细文案回调。
 * @returns 初始步骤清单。
 */
function initialSteps(
  targets: ResourceDistillRequest['targets'],
  describe: (event: DistillDetailEvent) => string,
): DistillStep[] {
  const ids: ResourceDistillStepId[] = [
    'scan',
    ...(targets.style ? ['style' as const] : []),
    ...(targets.template ? ['template' as const] : []),
    'save',
  ]
  return ids.map(id => ({
    id,
    status: id === 'scan' ? 'running' : 'pending',
    detail: describe({ type: 'pending', step: id }),
  }))
}

/**
 * 建一份独立的沉淀任务缓存；测试之间不共享计时器与订阅。
 * @returns 新的 store 句柄。
 */
export function createResourceDistillStore(): ResourceDistillStore {
  return createStore<ResourceDistillStoreState>()((set, get) => {
    let timer: ReturnType<typeof setInterval> | undefined
    let controller: AbortController | undefined
    let token = 0
    let lastStart: ResourceDistillStartInput | undefined
    let formSavedHandler: ((result: ResourceDistillResult) => void) | undefined

    const stopTimer = (): void => {
      if (timer === undefined) return
      clearInterval(timer)
      timer = undefined
    }
    const startTimer = (): void => {
      stopTimer()
      timer = setInterval(() => { set(state => ({ elapsedSeconds: state.elapsedSeconds + 1 })) }, 1000)
    }
    const updateStep = (
      id: ResourceDistillStepId,
      status: DistillStepStatus,
      detail?: string,
    ): void => {
      set(state => ({
        steps: state.steps.map(step => step.id === id
          ? { ...step, status, ...(detail === undefined ? {} : { detail }) }
          : step),
      }))
    }

    /**
     * 触发一次执行；计时、事件分发与收尾都由这里统一维护。
     * @param input - 本次输入。
     * @param resume - 断点信息；新任务不传。
     */
    const invoke = (input: ResourceDistillStartInput, resume?: ResourceDistillResume): void => {
      const mine = ++token
      controller?.abort()
      controller = new AbortController()
      const signal = controller.signal
      startTimer()

      const onEvent = (event: ResourceDistillEvent): void => {
        if (mine !== token) return
        switch (event.type) {
          case 'session':
            set({ sessionId: event.sessionId })
            break
          case 'step':
            updateStep(event.step, event.status, input.describe(event))
            break
          case 'stream':
            updateStep(event.step, 'running', input.describe(event))
            break
          case 'saved':
            set({ savedResult: { libraryId: event.libraryId, templateId: event.templateId } })
            break
          case 'failure':
            updateStep(event.step, 'error', input.describe(event))
            set({ unreadFailure: true })
            break
        }
      }
      const settle = (result: ResourceDistillResult & { readonly sessionId?: string }): void => {
        if (mine !== token) return
        stopTimer()
        set(state => ({
          steps: state.steps.map(step => step.status === 'running' ? { ...step, status: 'done' as const } : step),
          sessionId: result.sessionId !== undefined && result.sessionId !== '' ? result.sessionId : state.sessionId,
          savedResult: { libraryId: result.libraryId, templateId: result.templateId },
        }))
        input.onSaved?.({ libraryId: result.libraryId, templateId: result.templateId })
        formSavedHandler?.({ libraryId: result.libraryId, templateId: result.templateId })
      }
      const fail = (cause: unknown): void => {
        if (mine !== token) return
        const message = cause instanceof Error ? cause.message : String(cause)
        set(state => ({
          steps: state.steps.map(step => step.status === 'running'
            ? {
              ...step,
              status: 'error' as const,
              detail: input.describe({ type: 'failure', step: step.id, message }),
            }
            : step),
          unreadFailure: true,
        }))
      }

      void input.run({
        request: input.request,
        sourceLabel: input.sourceLabel,
        signal,
        ...(resume === undefined ? {} : { resume }),
        ...(input.bridge === undefined ? {} : { bridge: input.bridge }),
        onEvent,
      }).then(settle, fail)
    }

    return {
      ...idleState(),
      openForm: (onSaved) => {
        if (onSaved !== undefined) formSavedHandler = onSaved
        set({ modalOpen: true, mode: 'form' })
      },
      openProgress: () => {
        if (get().steps.length === 0) return
        set({ modalOpen: true, mode: 'progress' })
      },
      closeModal: () => { set({ modalOpen: false }) },
      start: async (input) => {
        lastStart = input
        set({
          ...idleState(),
          modalOpen: true,
          mode: 'progress',
          sourceLabel: input.sourceLabel,
          steps: initialSteps(input.request.targets, input.describe),
        })
        invoke(input)
      },
      retryFailed: async () => {
        const pending = lastStart
        if (pending === undefined || get().steps.length === 0) return
        const state = get()
        const completed = state.steps.filter(step => step.status === 'done').map(step => step.id)
        set({
          modalOpen: true,
          mode: 'progress',
          unreadFailure: false,
          steps: state.steps.map(step => step.status === 'done'
            ? step
            : { ...step, status: 'pending' as const, detail: pending.describe({ type: 'retry', step: step.id }) }),
        })
        const resume: ResourceDistillResume = {
          sessionId: state.sessionId ?? '',
          ...(state.savedResult === null ? {} : {
            ...(state.savedResult.libraryId === null ? {} : { libraryId: state.savedResult.libraryId }),
            ...(state.savedResult.templateId === null ? {} : { templateId: state.savedResult.templateId }),
          }),
          completed,
        }
        invoke(pending, resume)
      },
      abort: () => {
        controller?.abort()
        stopTimer()
        token += 1
        const current = lastStart
        set(state => ({
          steps: state.steps.map(step => step.status === 'running'
            ? {
              ...step,
              status: 'error' as const,
              detail: current?.describe({ type: 'cancel', step: step.id }) ?? '',
            }
            : step),
          unreadFailure: true,
          mode: 'form',
          modalOpen: false,
        }))
      },
      finishAndReset: () => {
        controller?.abort()
        stopTimer()
        token += 1
        lastStart = undefined
        formSavedHandler = undefined
        set(idleState())
      },
      markFailureRead: () => { set({ unreadFailure: false }) },
    }
  })
}

/** 进程级默认缓存；主窗壳层与各入口共用这一份。 */
export const defaultResourceDistillStore: ResourceDistillStore = createResourceDistillStore()

/**
 * 从 store 取出活动会话中心与资源库按钮需要的任务视图。
 * @param store - 目标缓存；缺省用进程级默认实例。
 * @returns 只读视图。
 */
export function useResourceDistillJob(
  store: ResourceDistillStore = defaultResourceDistillStore,
): ResourceDistillJobView {
  const state = useStore(store, current => current)
  const running = state.steps.some(step => step.status === 'running')
  const failed = state.steps.some(step => step.status === 'error')
  const active = state.steps.find(step => step.status === 'running')
    ?? state.steps.find(step => step.status === 'error')
  return {
    active: state.steps.length > 0,
    sourceLabel: state.sourceLabel,
    sessionId: state.sessionId,
    running,
    failed,
    doneCount: state.steps.filter(step => step.status === 'done').length,
    total: state.steps.length,
    detail: active?.detail ?? '',
    unreadFailure: state.unreadFailure,
  }
}
