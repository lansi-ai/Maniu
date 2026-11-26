/**
 * 状态变更留痕：每次任务转移向任务证据目录追加一行 JSON。
 *
 * 与 `flow.jsonl` 同属事后审计，但记录的是状态机上的边而不是流程动作。留痕放在
 * `evidence/<任务>/transitions/` 子目录：`loadEvidence` 只读目录下的普通文件，
 * 子目录会被跳过，所以这份流水不会混进 `evidence_required` 的判定，也不会被
 * `hasReviewEvidence` 当成评审证据。
 *
 * 写失败由调用方处理：状态已经落盘，不因留痕失败回滚任务文件。
 */
import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'

import type { TaskState } from '../schema/spec.js'

/** 谁触发了这次转移：人机命令记为 human，模型工具记为 model。 */
export type TransitionActor = 'human' | 'model'

/** 一条状态变更留痕。 */
export interface TransitionRecord {
  readonly task_id: string
  readonly from: TaskState
  readonly to: TaskState
  readonly at: string
  /** 命令名或工具名，如 `task_submit`、`task_close`。 */
  readonly trigger: string
  readonly actor: TransitionActor
  /** 发起这次转移的会话号；人机命令或取不到会话时省略。 */
  readonly session_id?: string
  /** 退回开发等动作的可选原因。 */
  readonly reason?: string
}

/**
 * 留痕文件位置。
 * @param root - 规格根。
 * @param taskId - 任务编号。
 * @returns `.spec/evidence/<任务>/transitions/transitions.jsonl`。
 */
export function transitionLogPath(root: string, taskId: string): string {
  return join(root, 'evidence', taskId, 'transitions', 'transitions.jsonl')
}

/**
 * 追加一条状态变更留痕。
 * @param root - 规格根。
 * @param record - 本次转移的事实。
 * @returns 实际写入的文件路径。
 * @throws 目录或文件写不进去时抛出，由调用方在状态已变更后如实上报。
 */
export function appendTransition(root: string, record: TransitionRecord): string {
  const path = transitionLogPath(root, record.task_id)
  mkdirSync(dirname(path), { recursive: true })
  appendFileSync(path, `${JSON.stringify(record)}\n`, 'utf8')
  return path
}
