/**
 * 测试用真实 git 仓库夹具：S 级修补护栏读 `git status` 的实际改动，相关用例
 * 需要真实仓库而不是替身。git 缺失或临时目录本身在仓库内时，调用方按前置条件跳过。
 */
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'

/** 测试环境是否有 git。 */
export const HAS_GIT = spawnSync('git', ['--version'], { encoding: 'utf8', windowsHide: true }).status === 0

/** 临时目录是否在任何 git 仓库之外；非 git 降级用例需要这个前提。 */
export const TMP_OUTSIDE_GIT = spawnSync('git', ['rev-parse', '--show-toplevel'], {
  cwd: tmpdir(),
  encoding: 'utf8',
  windowsHide: true,
}).status !== 0

/**
 * 在仓库里跑一条 git 命令。
 * @param cwd - 命令的工作目录。
 * @param args - git 参数。
 * @throws 命令非零退出或无法启动时抛出，避免用例在前提不成立时静默通过。
 */
export function gitIn(cwd: string, args: readonly string[]): void {
  const result = spawnSync('git', [...args], { cwd, encoding: 'utf8', windowsHide: true })
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} 失败：${result.stderr || result.stdout || String(result.error)}`)
  }
}

/**
 * 把已有目录初始化成可提交的 git 仓库。
 * @param repo - 仓库根目录。
 */
export function gitInit(repo: string): void {
  gitIn(repo, ['init', '-q'])
  gitIn(repo, ['config', 'user.email', 'test@example.com'])
  gitIn(repo, ['config', 'user.name', 'test'])
}
