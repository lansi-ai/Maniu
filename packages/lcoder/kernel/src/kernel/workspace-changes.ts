/**
 * 工作区实际改动采集：从 `git status` 读当前改动触及的文件，供 S 级修补护栏核验。
 *
 * 模型自报的 `affected_files` 只是声明；实际改了多少文件以工作区为准。采集失败
 * （不是 git 仓库、没装 git、命令非零退出、超时）一律降级为「没有工作区改动」，
 * 护栏退回只按自报判定——读不到工作区不该阻断一次修补。
 *
 * 规格库自身的改动（`.spec/` 下）不计入：需求与台账的更新是修补的落点，不是
 * 被开发的代码范围。
 */
import { spawnSync } from 'node:child_process'
import { relative } from 'node:path'

/** git 调用的超时上限；卡住的 git 不该挂住一次修补。 */
const GIT_TIMEOUT_MS = 5_000

/** 规格根目录名：`.spec` 的上一级就是被开发的仓库根。 */
const SPEC_DIR = '.spec'

/** Windows 的 `path.relative` 可能给出反斜杠；git 输出用 `/`，统一后同口径比较。 */
function slash(path: string): string {
  return path.split('\\').join('/')
}

/** 一次 git 调用的退出码与标准输出；启动失败或非零退出返回 undefined。 */
function runGit(repoRoot: string, args: readonly string[]): { readonly stdout: string } | undefined {
  const result = spawnSync('git', [...args], {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: GIT_TIMEOUT_MS,
    windowsHide: true,
  })
  // git 不存在、无法启动或超时被杀时 status 为 null，与「非 git 目录」一起按采集失败处理。
  if (result.status !== 0) return undefined
  return { stdout: result.stdout }
}

/**
 * 解析 `git status --porcelain=v1 -z` 的输出为仓库相对路径。
 *
 * `-z` 关闭路径引号与转义，中文路径按 UTF-8 原样输出。重命名与复制条目把新路径
 * 放在首字段、原路径放在下一个 NUL 字段，取新路径并跳过原路径。
 * @param stdout - `git status --porcelain=v1 -z` 的原始输出。
 * @returns 去重后的仓库相对路径（`/` 分隔）。
 */
export function parsePorcelainStatus(stdout: string): string[] {
  const paths: string[] = []
  let skipNext = false
  for (const entry of stdout.split('\0')) {
    // 重命名/复制的原路径字段紧跟在条目后，它不是本次改动的新位置。
    if (skipNext) {
      skipNext = false
      continue
    }
    // 每条是 `XY PATH`：两位状态、一个空格、路径；末尾的 NUL 会产生空字段。
    if (entry.length < 4) continue
    const status = entry.slice(0, 2)
    paths.push(slash(entry.slice(3)))
    skipNext = status.includes('R') || status.includes('C')
  }
  return [...new Set(paths)]
}

/** 是否落在规格根 `.spec` 下。 */
function isInsideSpec(path: string): boolean {
  return path === SPEC_DIR || path.startsWith(`${SPEC_DIR}/`)
}

/**
 * 采集仓库根下有实际改动（含未跟踪）的文件，排除 `.spec/` 下的规格库改动。
 *
 * 未跟踪文件逐个列出（`--untracked-files=all`），新建目录不会折叠成一个路径。
 * 仓库根是更外层仓库的子目录时，`git status` 给出的是外层仓库根的相对路径；
 * 这里按 `git rev-parse --show-toplevel` 换算回仓库根，外层其它目录的改动不计入。
 * @param repoRoot - 仓库根，`.spec` 的上一级。
 * @returns 去重后的仓库相对路径；采集不可用时返回空列表。
 */
export function collectWorkspaceChangedFiles(repoRoot: string): string[] {
  const top = runGit(repoRoot, ['rev-parse', '--show-toplevel'])
  if (top === undefined) return []
  const toplevel = top.stdout.trim()
  const prefix = slash(relative(toplevel, repoRoot))

  const status = runGit(repoRoot, [
    'status', '--porcelain=v1', '-z', '--untracked-files=all',
  ])
  if (status === undefined) return []

  const scoped: string[] = []
  for (const path of parsePorcelainStatus(status.stdout)) {
    if (prefix === '') {
      scoped.push(path)
      continue
    }
    const prefixSegments = `${prefix}/`
    if (!path.startsWith(prefixSegments)) continue
    scoped.push(path.slice(prefixSegments.length))
  }
  return scoped.filter(path => !isInsideSpec(path))
}
