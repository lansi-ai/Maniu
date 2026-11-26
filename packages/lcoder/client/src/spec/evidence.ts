/**
 * 任务证据清单的读侧：`evidence_required` 里哪些项已经有非空文件。
 *
 * 与 kernel 的 `checkP4` 同一口径：缺失和空文件都算没证据。界面只读必需项，
 * 不把整个证据目录的内容读进页面；留痕子目录也不会被当成证据文件。
 */
import { SPEC_DIR } from './files.ts'
import type { SpecFiles } from './files.ts'
import { isMissing } from './rows.ts'

/** 一条任务的证据齐备情况。 */
export interface TaskEvidenceState {
  /** 任务声明的必需证据名。 */
  readonly required: readonly string[]
  /** 已有非空文件的证据名，顺序同 `required`。 */
  readonly satisfied: readonly string[]
  /** 缺失或为空文件的证据名，顺序同 `required`。 */
  readonly missing: readonly string[]
  /** 证据目录读不到时为 false；此时不拿「缺失」当结论。 */
  readonly readable: boolean
}

/**
 * 读一条任务的证据齐备情况。
 * @param files - 规格文件面。
 * @param taskId - 任务编号。
 * @param required - 任务的 `evidence_required`。
 * @returns 已满足与缺失的证据名；目录读不到时 `readable` 为 false。
 */
export async function readTaskEvidence(
  files: SpecFiles,
  taskId: string,
  required: readonly string[],
): Promise<TaskEvidenceState> {
  if (required.length === 0) {
    return { required, satisfied: [], missing: [], readable: true }
  }

  const dir = `${SPEC_DIR}/evidence/${taskId}`
  const listed = await files.list(dir)
  if (!listed.ok && !isMissing(listed.error, dir)) {
    return { required, satisfied: [], missing: required, readable: false }
  }
  const names = new Set(
    listed.ok
      ? listed.entries.filter(entry => entry.type === 'file').map(entry => entry.name)
      : [],
  )

  const present = await Promise.all(required.map(async (name) => {
    const file = names.has(`${name}.log`) ? `${name}.log` : names.has(name) ? name : undefined
    if (file === undefined) return false
    const page = await files.readPage(`${dir}/${file}`)
    return page.ok && page.text.length > 0
  }))
  const satisfied = required.filter((_, index) => present[index] === true)
  return {
    required,
    satisfied,
    missing: required.filter((_, index) => present[index] !== true),
    readable: true,
  }
}
