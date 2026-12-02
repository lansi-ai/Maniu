/**
 * 内置官方资源 → 慢牛云 CLI。
 *
 * 资源映射、往返校验、规范化比对与幂等同步编排都在
 * `packages/lcoder/client/src/cloud/sync-builtin.ts`；本文件只处理命令行参数、
 * 云端地址与令牌解析、文件读取和进程退出码。
 *
 * 用法：
 *   pnpm exec tsx lcoder/scripts/sync-builtin-to-cloud.ts [--dry-run] [--overwrite]
 *     [--kind=design-system|page-pattern|prototype-template] [--slug=<slug>]
 *     [--base-url=http://host/v1]
 *
 * 令牌只从环境变量或 `${DSH_HOME ?? '.dsh-home'}/credentials.yaml` 只读提取，
 * 任何日志都不输出令牌原文。
 */

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import {
  MANAGED_KINDS,
  SyncError,
  normalizeBaseUrl,
  runSync,
  type ManagedKind,
} from '../../packages/lcoder/client/src/cloud/sync-builtin.ts'

/** 默认云端地址；与客户端本机联调口径一致。 */
export const DEFAULT_BASE_URL = 'http://127.0.0.1:5081/v1'

/** `DSH_HOME` 缺省目录。 */
export const DEFAULT_DSH_HOME = '.dsh-home'

/** 云端访问令牌的环境变量名，也是 credentials.yaml 里的引用键。 */
export const ACCESS_TOKEN_REF = 'LCODER_CLOUD_ACCESS_TOKEN'

/** 脚本用法。 */
export const USAGE = `用法：pnpm exec tsx lcoder/scripts/sync-builtin-to-cloud.ts [选项]

选项：
  --dry-run             只比对并打印计划，不写云端
  --overwrite           内容有差异时带 expectedRevision PATCH 并发布
  --kind=<kind>         只同步指定类型（可重复）：design-system | page-pattern | prototype-template
  --slug=<slug>         只同步指定 slug（可重复）
  --base-url=<url>      覆盖云端地址（优先级最高）
  -h, --help            打印本说明

云端地址优先级：--base-url > LCODER_CLOUD_BASE_URL > ${DEFAULT_BASE_URL}
令牌优先级：LCODER_CLOUD_ACCESS_TOKEN > \${DSH_HOME ?? '.dsh-home'}/credentials.yaml
`

/** CLI 解析结果。 */
export interface SyncArgs {
  readonly dryRun: boolean
  readonly overwrite: boolean
  readonly kinds?: readonly ManagedKind[]
  readonly slugs?: readonly string[]
  readonly baseUrl?: string
  readonly help: boolean
}

function addKind(kinds: ManagedKind[], value: string): void {
  if (!MANAGED_KINDS.includes(value as ManagedKind)) {
    throw new SyncError('usage', `不支持的 --kind：${value}（仅支持 ${MANAGED_KINDS.join(' | ')}）`)
  }
  if (!kinds.includes(value as ManagedKind)) kinds.push(value as ManagedKind)
}

function nextValue(argv: readonly string[], index: number, flag: string): string {
  const value = argv[index]
  if (value === undefined || value.startsWith('--')) {
    throw new SyncError('usage', `${flag} 需要一个值。`)
  }
  return value
}

/**
 * 解析命令行；未知参数或非法取值直接报 usage 错误。
 * @param argv - 不含 node 与脚本路径的参数列表。
 * @returns 归一化后的选项。
 */
export function parseArgs(argv: readonly string[]): SyncArgs {
  let dryRun = false
  let overwrite = false
  let help = false
  let baseUrl: string | undefined
  const kinds: ManagedKind[] = []
  const slugs: string[] = []

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? ''
    if (arg === '--dry-run') {
      dryRun = true
      continue
    }
    if (arg === '--overwrite') {
      overwrite = true
      continue
    }
    if (arg === '-h' || arg === '--help') {
      help = true
      continue
    }
    if (arg.startsWith('--kind=')) {
      addKind(kinds, arg.slice('--kind='.length))
      continue
    }
    if (arg === '--kind') {
      addKind(kinds, nextValue(argv, index + 1, '--kind'))
      index += 1
      continue
    }
    if (arg.startsWith('--slug=')) {
      const slug = arg.slice('--slug='.length).trim()
      if (slug === '') throw new SyncError('usage', '--slug 不能为空。')
      if (!slugs.includes(slug)) slugs.push(slug)
      continue
    }
    if (arg === '--slug') {
      const slug = nextValue(argv, index + 1, '--slug').trim()
      if (slug === '') throw new SyncError('usage', '--slug 不能为空。')
      if (!slugs.includes(slug)) slugs.push(slug)
      index += 1
      continue
    }
    if (arg.startsWith('--base-url=')) {
      const value = arg.slice('--base-url='.length).trim()
      if (value === '') throw new SyncError('usage', '--base-url 不能为空。')
      baseUrl = value
      continue
    }
    if (arg === '--base-url') {
      baseUrl = nextValue(argv, index + 1, '--base-url').trim()
      index += 1
      continue
    }
    throw new SyncError('usage', `未知参数：${arg}`)
  }

  return {
    dryRun,
    overwrite,
    help,
    ...(kinds.length === 0 ? {} : { kinds }),
    ...(slugs.length === 0 ? {} : { slugs }),
    ...(baseUrl === undefined ? {} : { baseUrl }),
  }
}

/**
 * 按优先级解析云端地址，并去掉尾部斜杠。
 * @param args - CLI 选项。
 * @param env - 进程环境；测试可注入。
 * @returns 可直接拼接路径的云端地址。
 */
export function resolveBaseUrl(
  args: Pick<SyncArgs, 'baseUrl'>,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const raw = args.baseUrl ?? env['LCODER_CLOUD_BASE_URL'] ?? DEFAULT_BASE_URL
  return normalizeBaseUrl(raw)
}

/**
 * credentials.yaml 的缺省路径。
 * @param env - 进程环境。
 * @returns `${DSH_HOME ?? '.dsh-home'}/credentials.yaml`。
 */
export function resolveCredentialsPath(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const home = env['DSH_HOME']?.trim() || DEFAULT_DSH_HOME
  return join(home, 'credentials.yaml')
}

function yamlScalar(raw: string): string | undefined {
  const text = raw.trim()
  if (text.startsWith('"')) {
    const quoted = /^("(?:[^"\\]|\\.)*")/u.exec(text)?.[1]
    if (quoted !== undefined) {
      try {
        const parsed: unknown = JSON.parse(quoted)
        if (typeof parsed === 'string' && parsed.trim() !== '') return parsed
      } catch {
        return quoted.slice(1, -1)
      }
    }
  }
  if (text.startsWith("'")) {
    const quoted = /^'((?:[^']|'')*)'/u.exec(text)?.[1]
    if (quoted !== undefined) {
      const unescaped = quoted.replaceAll("''", "'")
      return unescaped.trim() === '' ? undefined : unescaped
    }
  }
  const plain = text.replace(/\s+#.*$/u, '').trim()
  return plain === '' ? undefined : plain
}

/**
 * 从 YAML 文本里只读提取访问令牌；支持 block 与 flow 两种 refs 写法。
 * @param text - credentials.yaml 全文。
 * @returns 令牌；没有时 undefined。
 */
export function tokenFromCredentialsText(text: string): string | undefined {
  const block = new RegExp(
    `^[ \\t]*${ACCESS_TOKEN_REF}[ \\t]*:[ \\t]*(.+?)[ \\t]*$`,
    'mu',
  ).exec(text)?.[1]
  if (block !== undefined) {
    const scalar = yamlScalar(block)
    return scalar === undefined || scalar.startsWith('#') ? undefined : scalar
  }
  const withoutComments = text
    .split(/\r?\n/u)
    .filter(line => !line.trimStart().startsWith('#'))
    .join('\n')
  const flow = new RegExp(
    `${ACCESS_TOKEN_REF}\\s*:\\s*("(?:[^"\\\\]|\\\\.)*"|'(?:[^']|'')*'|[^\\s,}]+)`,
    'u',
  ).exec(withoutComments)?.[1]
  return flow === undefined ? undefined : yamlScalar(flow)
}

/**
 * 读取 credentials.yaml 里的访问令牌；文件不存在或格式不符时返回 undefined。
 * @param path - credentials.yaml 路径。
 * @returns 令牌；不打印、不落日志。
 */
export function readTokenFromCredentials(path: string): string | undefined {
  if (!existsSync(path)) return undefined
  try {
    return tokenFromCredentialsText(readFileSync(path, 'utf8'))
  } catch {
    return undefined
  }
}

/**
 * 按优先级解析令牌：环境变量优先，其次 credentials.yaml。
 * @param env - 进程环境。
 * @returns 令牌；都没有时 undefined。
 */
export function resolveToken(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | undefined {
  const fromEnv = env[ACCESS_TOKEN_REF]?.trim()
  if (fromEnv !== undefined && fromEnv !== '') return fromEnv
  return readTokenFromCredentials(resolveCredentialsPath(env))
}

/**
 * CLI 入口：解析参数、解析令牌并调用 {@link runSync}。
 * @param argv - 不含 node 与脚本路径的参数列表。
 * @param env - 进程环境。
 * @returns 退出码；缺少令牌、前置校验失败或写失败时为 1。
 */
export async function main(
  argv: readonly string[] = process.argv.slice(2),
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<number> {
  try {
    const args = parseArgs(argv)
    if (args.help) {
      process.stdout.write(USAGE)
      return 0
    }
    const baseUrl = resolveBaseUrl(args, env)
    const token = resolveToken(env)
    if (token === undefined) {
      console.error(
        '未找到云端访问令牌：请先在 LCoder 中登录，或设置环境变量 LCODER_CLOUD_ACCESS_TOKEN。',
      )
      return 1
    }
    const report = await runSync({
      baseUrl,
      token,
      dryRun: args.dryRun,
      overwrite: args.overwrite,
      ...(args.kinds === undefined ? {} : { kinds: args.kinds }),
      ...(args.slugs === undefined ? {} : { slugs: args.slugs }),
    })
    return report.counts.failed > 0 ? 1 : 0
  } catch (error) {
    if (error instanceof Error && error.message.trim() !== '') {
      console.error(`同步中止：${error.message}`)
    } else {
      console.error('同步中止：未知错误。')
    }
    return 1
  }
}

function invokedDirectly(): boolean {
  const entry = process.argv[1]
  if (entry === undefined) return false
  return /sync-builtin-to-cloud\.ts$/u.test(entry.replaceAll('\\', '/'))
}

if (invokedDirectly()) {
  void main().then((code) => { process.exitCode = code })
}
