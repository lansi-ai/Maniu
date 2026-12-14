/**
 * 文件与签约态工具集：读文件、列目录、改文件、跑登记过的命令、回填证据。
 *
 * 三个写入工具各带一道硬约束，不是提示词，是代码：
 *   1. `file_edit` 只能写仓库内部路径，且不能写规格根：`.spec` 只能经
 *      `project_draft` / `task_draft` / `requirement_*` 等专用工具落盘。
 *   2. `cmd_run` **只接受环境档案里登记过的命令 id**，且只有 `exec: ai-auto`
 *      的才允许模型调用。其余一律拒绝并说明该谁跑。
 *   3. `evidence_attach` 只写入 `.spec/evidence/<task>/`，文件名做白名单清洗。
 *
 * `file_read` 与 `file_list` 只读；没有 `file_list` 时模型只能猜路径，
 * 空仓库立项会连续吃 ENOENT（T-32）。`file_read` 另拒本机凭据与环境变量文件，
 * 其余 `.spec` 文件（含 `env.yaml`）照常可读。
 *
 * 执行器可从外部注入：测试不需要真的 spawn 进程，生产才用 child_process。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'

import type { Command } from '../schema/spec.js'
import { loadEnv } from '../kernel/env-store.js'
import { resolveRoot } from '../kernel/spec-root.js'
import type { RootInput, SpecRootContext } from '../kernel/spec-root.js'
import { assertTaskId } from '../kernel/task-store.js'

const renderJson = (_args: unknown, value: unknown): { type: 'text'; text: string }[] => [
  { type: 'text', text: JSON.stringify(value, null, 2) },
]

export interface CommandResult {
  code: number
  stdout: string
  stderr: string
}

export type CommandRunner = (command: Command) => Promise<CommandResult>

/** 默认执行器：按档案里声明的 cmd / cwd / timeout 跑一次 shell 命令。 */
export const spawnRunner: CommandRunner = command =>
  new Promise((resolvePromise) => {
    const child = spawn(command.cmd, {
      cwd: command.cwd,
      // Windows 桌面端用 cmd.exe、POSIX 用 /bin/sh；注意 Windows 上 timeout
      // 只杀 shell 本身，孙进程可能存活——需要精确清场时注入自定义 CommandRunner。
      shell: true,
      timeout: command.timeout * 1000,
    })

    let stdout = ''
    let stderr = ''
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- spawn 的 stdout/stderr 类型带 null，但 shell 模式下必然有管道。
    child.stdout?.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8') })
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- 同上。
    child.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
    child.on('error', (err) => {
      resolvePromise({ code: -1, stdout, stderr: String(err) })
    })
    child.on('close', (code) => {
      resolvePromise({ code: code ?? -1, stdout, stderr })
    })
  })

/** 把相对路径解析到仓库内部；越界直接抛。 */
export function resolveInsideRoot(root: string, relPath: string): string {
  if (isAbsolute(relPath)) {
    throw new Error(`file_edit 只接受仓库内相对路径，收到绝对路径：${relPath}`)
  }
  const abs = resolve(root, relPath)
  const rel = relative(root, abs)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`路径越出仓库范围：${relPath}`)
  }
  return abs
}

/** 证据文件名只允许小写字母、数字、下划线、短横线。 */
export function safeEvidenceName(kind: string): string {
  const cleaned = kind.toLowerCase().replace(/[^a-z0-9_-]/g, '-')
  if (cleaned === '' || cleaned === '.' || cleaned === '..') {
    throw new Error(`非法的证据类型名：${kind}`)
  }
  return cleaned
}

/** `file_list` 一次返回的条目上限；超过就截断并标记，不静默分页。 */
export const LIST_MAX_ENTRIES = 500

/** `file_list` 允许向下展开的最大层数（1 表示只看目录本身的一层）。 */
export const LIST_MAX_DEPTH = 3

/** `file_read` 未显式传 limit 时的默认行数；覆盖绝大多数 PRD，同时给误读日志留下熔断。 */
export const DEFAULT_READ_MAX_LINES = 2000

/** `file_read` 单次返回正文的字节上限；按完整行截断，至少保留 1 行。 */
export const DEFAULT_READ_MAX_BYTES = 128 * 1024

/** 单行超过这个字符数就截断并标记，防止压缩成一行的大文本撑爆上下文。 */
export const DEFAULT_READ_MAX_LINE_CHARS = 8192

/** 超长单行被截断后追加的标记。 */
const LINE_TRUNCATED_MARK = '…[行过长已截断]'

/** `file_search` 上下文行数的默认值与上限。 */
export const SEARCH_DEFAULT_CONTEXT_LINES = 2
export const SEARCH_MAX_CONTEXT_LINES = 5

/** `file_search` 命中条数的默认值与上限。 */
export const SEARCH_DEFAULT_MAX_MATCHES = 20
export const SEARCH_MAX_MAX_MATCHES = 50

/**
 * 把相对目录解析到仓库内部；空串与 `.` 表示仓库根。
 * @param root - 仓库根绝对路径。
 * @param relPath - 模型给出的仓库内相对目录。
 * @returns 目录的绝对路径。
 * @throws 绝对路径或越出仓库范围——与 `file_edit` 同口径，不靠清洗。
 */
export function resolveInsideDir(root: string, relPath: string): string {
  if (isAbsolute(relPath)) {
    throw new Error(`file_list 只接受仓库内相对路径，收到绝对路径：${relPath}`)
  }
  const abs = resolve(root, relPath === '' ? '.' : relPath)
  const rel = relative(root, abs)
  if (rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`路径越出仓库范围：${relPath}`)
  }
  return abs
}

export interface EditToolDeps {
  run?: CommandRunner
  /**
   * `file_read` / `file_edit` 的根。规格根（`rootInput`）保存 `env.yaml` 与
   * `evidence/`；文件工具必须读仓库根，默认仍是规格根以兼容独立使用。
   * 不给时 `file_edit` 连规格根自身也不能写——规格根只能经专用工具落盘。
   */
  repoRoot?: RootInput
  /**
   * 这条会话所属任务的 `scope.allowed_paths`。返回 null 或空数组表示没有声明范围，
   * 此时 `file_edit` 不额外拦；返回非空列表就是硬闸，不在前缀下的写入一律拒绝。
   */
  scope?: (context: SpecRootContext | undefined) => readonly string[] | null
}

/**
 * `file_read` 拒绝的敏感文件。
 *
 * `local.yaml` 只出现在规格根，是本机凭据；`.env` / `.env.*` 只拦仓库根，
 * 其余 `.spec` 文件（含 `env.yaml`）照常可读。名字按小写比较，链接按真实目标比较。
 */
export const SENSITIVE_READ_FILES = {
  spec: ['local.yaml'],
  repo: ['.env', '.env.*'],
} as const

/** `file_outline` 识别的一级到四级标题。 */
const OUTLINE_MAX_LEVEL = 4

/** 文档大纲里的一节。 */
export type DocumentSection = {
  readonly level: number
  readonly title: string
  /** 标题所在行号，从 1 开始。 */
  readonly start_line: number
  /** 本节最后一行（含）；下一同级或更高级标题前一行。 */
  readonly end_line: number
  /** 本节正文（含标题行）的字符数。 */
  readonly chars: number
}

/** 文档大纲：总行数、总字符数与逐节标题。 */
export type DocumentOutline = {
  readonly total_lines: number
  readonly total_chars: number
  readonly sections: DocumentSection[]
}

/**
 * 解析 Markdown 标题大纲；围栏代码块内的 `#` 不是标题。
 *
 * 一节的结束行是下一个层级不高于它的标题之前一行，所以节与节不重叠。
 * @param text - 文件原文；CRLF 会先归一化。
 * @returns 行数、字符数与标题节。
 */
export function outlineOf(text: string): DocumentOutline {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const headings: Array<{ level: number; title: string; index: number }> = []
  let fence: string | null = null
  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim()
    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      const marker = trimmed.startsWith('```') ? '```' : '~~~'
      if (fence === null) fence = marker
      else if (fence === marker) fence = null
      continue
    }
    if (fence !== null) continue
    const match = /^(#{1,4})\s+(.+?)(?:\s+#+)?\s*$/u.exec(line)
    if (match === null) continue
    const level = match[1]?.length ?? 0
    const title = match[2]?.trim() ?? ''
    if (level === 0 || level > OUTLINE_MAX_LEVEL || title === '') continue
    headings.push({ level, title, index })
  }

  const sections = headings.map((heading, position): DocumentSection => {
    const next = headings.slice(position + 1).find(candidate => candidate.level <= heading.level)
    const end = next === undefined ? lines.length : next.index
    return {
      level: heading.level,
      title: heading.title,
      start_line: heading.index + 1,
      end_line: end,
      chars: lines.slice(heading.index, end).join('\n').length,
    }
  })

  return {
    total_lines: lines.length,
    total_chars: lines.join('\n').length,
    sections,
  }
}

/** 文件系统是否大小写不敏感；Linux 上 `.SPEC` 与 `.spec` 是两个目录。 */
const CASE_INSENSITIVE_FS = process.platform === 'win32' || process.platform === 'darwin'

/** 比较路径用的折叠；只在大小写不敏感的平台折叠。 */
function foldedPath(value: string): string {
  return CASE_INSENSITIVE_FS ? value.toLowerCase() : value
}

/**
 * child 是否在 parent 内（含 parent 自身）。
 * @param parent - 已解析的父目录绝对路径。
 * @param child - 已解析的目标绝对路径。
 * @returns 目标落在父目录内部或就是父目录。
 */
function isInside(parent: string, child: string): boolean {
  const rel = relative(foldedPath(parent), foldedPath(child))
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`))
}

/**
 * 磁盘上的真实路径。目标还不存在时先解析最近存在的父目录，再拼回剩余段，
 * 所以 `./`、`..`、符号链接与目录联接都按落盘时的实际目标判定。
 * @param target - 绝对路径，文件可以尚不存在。
 * @returns 真实路径；整个路径都不存在时退回原值。
 * @throws 目标存在但无法解析（权限、链接环等）——不静默放行。
 */
function realPathOf(target: string): string {
  const missing: string[] = []
  let current = target
  for (;;) {
    try {
      const real = realpathSync.native(current)
      return missing.length === 0 ? real : join(real, ...missing.reverse())
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error
      const parent = dirname(current)
      if (parent === current) return target
      missing.push(basename(current))
      current = parent
    }
  }
}

/**
 * 规格根是专用工具的写入域，`file_edit` 一律不碰。
 * @param specRoot - 会话解析出的规格根。
 * @param target - 仓库根下解析后的目标绝对路径。
 * @param relPath - 模型给出的路径，用于错误信息。
 * @throws 目标的真实路径落在规格根内。
 */
function assertOutsideSpecRoot(specRoot: string, target: string, relPath: string): void {
  if (!isInside(realPathOf(specRoot), realPathOf(target))) return
  throw new Error(
    `规格库只能通过专用工具修改：file_edit 不能写 ${relPath}（该路径落在规格根 ${specRoot} 内）。改用 project_draft / spec_draft / task_draft / requirement_* / proposal_* / prototype_* 等登记工具；这是代码里的闸，不是提示词。`,
  )
}

/**
 * 拒读本机凭据与环境变量文件。
 * @param repoRoot - 文件工具的根（仓库根）。
 * @param specRoot - 会话解析出的规格根。
 * @param target - 仓库根下解析后的目标绝对路径。
 * @param relPath - 模型给出的路径，用于错误信息。
 * @throws 目标的真实路径是规格根 `local.yaml`，或仓库根 `.env` / `.env.*`。
 */
function assertReadable(repoRoot: string, specRoot: string, target: string, relPath: string): void {
  const real = realPathOf(target)
  const name = basename(real).toLowerCase()
  if (
    (SENSITIVE_READ_FILES.spec as readonly string[]).includes(name)
    && isInside(realPathOf(specRoot), real)
  ) {
    throw new Error(
      `不让读本机凭据：${relPath} 是规格根下的 local.yaml，file_read 一律拒绝。需要凭据值就让用户在界面里维护，命令在运行时自行解析。`,
    )
  }
  const envName = SENSITIVE_READ_FILES.repo
  // `.env.*` 清单里的 `*` 是前缀通配；前缀从清单取，匹配与清单同源。
  const envPrefix = envName[1].slice(0, -1)
  const isEnvFile = name === envName[0] || name.startsWith(envPrefix)
  if (isEnvFile && foldedPath(dirname(real)) === foldedPath(realPathOf(repoRoot))) {
    throw new Error(
      `不让读环境变量文件：${relPath} 是仓库根下的 ${name}，file_read 一律拒绝。需要变量值就让用户在 .spec/env.yaml 里登记引用名，由命令在运行时解析。`,
    )
  }
}

/** 路径分隔符归一：Windows 上 `relative` 的结果带反斜杠，前缀比较按正斜杠做。 */
function posixPath(value: string): string {
  return value.split(sep).join('/')
}

/**
 * 按任务声明的范围拦写入。
 * @param paths - 任务的 `allowed_paths`；null 与空数组都不设限。
 * @param relPath - 相对仓库根的目标路径。
 */
function assertInScope(paths: readonly string[] | null, relPath: string): void {
  if (paths === null || paths.length === 0) return
  const target = posixPath(relPath)
  const prefixes = paths.map(path => posixPath(path))
  const inside = prefixes.some(prefix =>
    target === prefix || target.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`))
  if (!inside) {
    throw new Error(
      `这条任务的范围只允许改：${prefixes.join('、')}。要改 ${target} 得先改任务的 scope.allowed_paths，或换一条任务——这是代码里的闸，不是提示词。`,
    )
  }
}

export function createEditTools(rootInput: RootInput, deps: EditToolDeps = {}): ToolDefinition[] {
  const run = deps.run ?? spawnRunner
  const fileRootInput = deps.repoRoot ?? rootInput

  return [
    defineTool({
      name: 'file_read',
      description:
        `读取仓库内的文本文件。支持按行偏移与上限分段读取。未传 limit 时默认最多 ${DEFAULT_READ_MAX_LINES} 行；无论 limit 多大，单次正文都不超过 ${DEFAULT_READ_MAX_BYTES} 字节，并按完整行截断；单行超过 ${DEFAULT_READ_MAX_LINE_CHARS} 字符会截断并标记「…[行过长已截断]」。返回 truncated 时用 next_offset 续读；超长 Markdown 可先用 file_outline 看章节行号，或用 file_search 检索关键词。只读，不改变任何文件；不读规格根的本机凭据 local.yaml 与仓库根的环境变量文件 .env / .env.*。`,
      parameters: {
        path: { type: 'string', required: true, description: '仓库内相对路径' },
        offset: { type: 'integer', description: '起始行号，从 1 开始' },
        limit: { type: 'integer', description: `最多读取的行数；默认 ${DEFAULT_READ_MAX_LINES}` },
      },
      output: { schema: { type: 'json' }, render: renderJson },
      // oxlint-disable-next-line typescript/require-await -- execute 的契约要求返回 Promise（ToolDefinition.execute），这里是同步实现。
      async execute(args, exec) {
        const root = resolveRoot(fileRootInput, exec)
        const abs = resolveInsideRoot(root, args.path)
        assertReadable(root, resolveRoot(rootInput, exec), abs, args.path)
        const raw = readFileSync(abs, 'utf8')
        // Windows 桌面端的文件多半是 CRLF，先归一化再分行，行号与内容才稳定。
        const lines = raw.replace(/\r\n/g, '\n').split('\n')
        const start = Math.min(lines.length, Math.max(0, (args.offset ?? 1) - 1))
        const limit = Math.max(1, args.limit ?? DEFAULT_READ_MAX_LINES)
        const requestedEnd = Math.min(lines.length, start + limit)

        // 单行先截断再计字节：压缩成一行的大文本不能靠字节熔断整段吞掉。
        const clippedLine = (line: string): string =>
          line.length > DEFAULT_READ_MAX_LINE_CHARS
            ? `${line.slice(0, DEFAULT_READ_MAX_LINE_CHARS)}${LINE_TRUNCATED_MARK}`
            : line

        // 字节上限按完整行累计；第一条超限行仍保留，避免大段落永远读不到。
        let end = start
        let bytes = 0
        for (let index = start; index < requestedEnd; index += 1) {
          const lineBytes = Buffer.byteLength(clippedLine(lines[index] ?? ''), 'utf8') + (index > start ? 1 : 0)
          if (end > start && bytes + lineBytes > DEFAULT_READ_MAX_BYTES) break
          bytes += lineBytes
          end = index + 1
        }

        const truncated = end < lines.length
        return {
          path: args.path,
          total_lines: lines.length,
          offset: start + 1,
          content: lines.slice(start, end).map(clippedLine).join('\n'),
          truncated,
          ...(truncated
            ? {
              next_offset: end + 1,
              hint: `文件共 ${String(lines.length)} 行，本次返回 ${String(start + 1)}–${String(end)} 行；继续阅读请调用 file_read(offset: ${String(end + 1)})，超长 Markdown 可先用 file_outline 查看章节行号或 file_search 检索关键词`,
            }
            : {}),
        }
      },
    }),

    defineTool({
      name: 'file_outline',
      description:
        '读取仓库内 Markdown 文档的章节大纲：返回总行数、总字符数与每个一至四级标题的层级、标题、起止行号与本节字符数；围栏代码块内的 # 不算标题。只读；用于长文档先看目录，再用 file_read(offset, limit) 分段精读。同样不读规格根的本机凭据 local.yaml 与仓库根的环境变量文件。',
      parameters: {
        path: { type: 'string', required: true, description: '仓库内相对路径' },
      },
      output: { schema: { type: 'json' }, render: renderJson },
      // oxlint-disable-next-line typescript/require-await -- execute 的契约要求返回 Promise（ToolDefinition.execute），这里是同步实现。
      async execute(args, exec) {
        const root = resolveRoot(fileRootInput, exec)
        const abs = resolveInsideRoot(root, args.path)
        assertReadable(root, resolveRoot(rootInput, exec), abs, args.path)
        const outline = outlineOf(readFileSync(abs, 'utf8'))
        return { path: args.path, ...outline }
      },
    }),

    defineTool({
      name: 'file_search',
      description:
        `在仓库内单个文本文件里做大小写不敏感的子串检索，返回命中行号、命中行与上下文片段。context_lines 默认 ${SEARCH_DEFAULT_CONTEXT_LINES}、上限 ${SEARCH_MAX_CONTEXT_LINES}；max_matches 默认 ${SEARCH_DEFAULT_MAX_MATCHES}、上限 ${SEARCH_MAX_MAX_MATCHES}，超出标记 truncated。只读；用于超大文档先定位条款，再用 file_read 精读。同样不读规格根的本机凭据 local.yaml 与仓库根的环境变量文件。`,
      parameters: {
        path: { type: 'string', required: true, description: '仓库内相对路径' },
        query: { type: 'string', required: true, description: '要检索的子串，大小写不敏感' },
        context_lines: { type: 'integer', description: `命中行前后各带几行上下文，0 到 ${SEARCH_MAX_CONTEXT_LINES}，默认 ${SEARCH_DEFAULT_CONTEXT_LINES}` },
        max_matches: { type: 'integer', description: `最多返回多少条命中，1 到 ${SEARCH_MAX_MAX_MATCHES}，默认 ${SEARCH_DEFAULT_MAX_MATCHES}` },
      },
      output: { schema: { type: 'json' }, render: renderJson },
      // oxlint-disable-next-line typescript/require-await -- execute 的契约要求返回 Promise（ToolDefinition.execute），这里是同步实现。
      async execute(args, exec) {
        const root = resolveRoot(fileRootInput, exec)
        const abs = resolveInsideRoot(root, args.path)
        assertReadable(root, resolveRoot(rootInput, exec), abs, args.path)
        const query = args.query
        if (query === '') throw new Error('file_search 的 query 不能为空：给一个要检索的子串')
        const contextLines = Math.min(
          SEARCH_MAX_CONTEXT_LINES,
          Math.max(0, Math.trunc(args.context_lines ?? SEARCH_DEFAULT_CONTEXT_LINES)),
        )
        const maxMatches = Math.min(
          SEARCH_MAX_MAX_MATCHES,
          Math.max(1, Math.trunc(args.max_matches ?? SEARCH_DEFAULT_MAX_MATCHES)),
        )
        const lines = readFileSync(abs, 'utf8').replace(/\r\n/g, '\n').split('\n')
        const needle = query.toLowerCase()

        const matches: Array<{ line: number; text: string; context: string }> = []
        let total = 0
        for (const [index, line] of lines.entries()) {
          if (!line.toLowerCase().includes(needle)) continue
          total += 1
          if (matches.length >= maxMatches) continue
          const from = Math.max(0, index - contextLines)
          const to = Math.min(lines.length, index + contextLines + 1)
          matches.push({
            line: index + 1,
            text: line,
            context: lines.slice(from, to).join('\n'),
          })
        }

        return {
          path: args.path,
          total_matches: total,
          truncated: total > matches.length,
          matches,
        }
      },
    }),

    defineTool({
      name: 'file_list',
      description:
        `列出仓库内某个目录下的文件与子目录。默认只列一层，depth 可取 1 到 ${LIST_MAX_DEPTH}；目录在前、同类型按名称排序，最多返回 ${LIST_MAX_ENTRIES} 条，超出标记截断。只读，不改变任何文件。`,
      parameters: {
        path: { type: 'string', description: '仓库内相对目录，默认仓库根（.）' },
        depth: { type: 'integer', description: `向下展开的层数，1 到 ${LIST_MAX_DEPTH}，默认 1` },
      },
      output: { schema: { type: 'json' }, render: renderJson },
      // oxlint-disable-next-line typescript/require-await -- execute 的契约要求返回 Promise（ToolDefinition.execute），这里是同步实现。
      async execute(args, exec) {
        const root = resolveRoot(fileRootInput, exec)
        const relPath = args.path ?? '.'
        const depth = args.depth ?? 1
        if (!Number.isInteger(depth) || depth < 1 || depth > LIST_MAX_DEPTH) {
          throw new Error(`depth 只支持 1 到 ${LIST_MAX_DEPTH}，收到 ${String(args.depth)}`)
        }
        const abs = resolveInsideDir(root, relPath)

        let isDirectory: boolean
        try {
          isDirectory = statSync(abs).isDirectory()
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            throw new Error(
              `路径不存在：${relPath}（解析为 ${abs}）。先不带 path 调一次 file_list 看仓库根，再逐层进入。`,
            )
          }
          throw error
        }
        if (!isDirectory) {
          throw new Error(`file_list 只接受目录，${relPath} 是文件；读取内容用 file_read。`)
        }

        const entries: Array<{ path: string; name: string; type: 'file' | 'directory' }> = []
        let truncated = false
        // 条目路径一律相对仓库根，模型可以直接拿去喂 file_read；`.` 时前缀为空。
        const basePrefix = relative(root, abs).split(sep).join('/')
        // 逐层广度优先：浅层条目总是先给全，截断只发生在更深处，输出顺序也就确定。
        const queue: Array<{ abs: string; prefix: string; level: number }> = [{ abs, prefix: basePrefix, level: 1 }]
        for (
          let current = queue.shift();
          current !== undefined && !truncated;
          current = queue.shift()
        ) {
          const children = readdirSync(current.abs, { withFileTypes: true })
          children.sort((left, right) => {
            const byType = Number(right.isDirectory()) - Number(left.isDirectory())
            if (byType !== 0) return byType
            return left.name < right.name ? -1 : left.name > right.name ? 1 : 0
          })
          for (const child of children) {
            if (entries.length >= LIST_MAX_ENTRIES) {
              truncated = true
              break
            }
            const childPath = current.prefix === '' ? child.name : `${current.prefix}/${child.name}`
            const childIsDirectory = child.isDirectory()
            entries.push({ path: childPath, name: child.name, type: childIsDirectory ? 'directory' : 'file' })
            if (childIsDirectory && current.level < depth) {
              queue.push({ abs: join(current.abs, child.name), prefix: childPath, level: current.level + 1 })
            }
          }
        }

        return { path: relPath, entries, truncated }
      },
    }),

    defineTool({
      name: 'file_edit',
      description:
        '把文件内容整体替换为给定文本（仓库内相对路径）。父目录不存在会自动创建。不接受绝对路径与 ../ 越界，也不能写规格库（.spec）：规格、任务、需求、方案与原型一律改用对应的专用工具登记。',
      parameters: {
        path: { type: 'string', required: true, description: '仓库内相对路径，如 src/order.ts' },
        content: { type: 'string', required: true, description: '文件的完整新内容' },
      },
      output: { schema: { type: 'json' }, render: renderJson },
      // oxlint-disable-next-line typescript/require-await -- execute 的契约要求返回 Promise（ToolDefinition.execute），这里是同步实现。
      async execute(args, exec) {
        const root = resolveRoot(fileRootInput, exec)
        const abs = resolveInsideRoot(root, args.path)
        assertOutsideSpecRoot(resolveRoot(rootInput, exec), abs, args.path)
        assertInScope(deps.scope?.(exec) ?? null, relative(root, abs))
        mkdirSync(dirname(abs), { recursive: true })
        writeFileSync(abs, args.content, 'utf8')
        return { path: args.path, bytes: Buffer.byteLength(args.content, 'utf8'), written: true }
      },
    }),

    defineTool({
      name: 'cmd_run',
      description:
        '执行环境档案里登记过的命令（按 id）。只有 exec 为 ai-auto 的命令允许模型直接执行；其余需由人执行或经审批。未登记的命令一律拒绝。',
      parameters: {
        command_id: { type: 'string', required: true, description: 'env.yaml 里 commands[].id' },
      },
      output: { schema: { type: 'json' }, render: renderJson },
      async execute(args, exec) {
        const root = resolveRoot(rootInput, exec)
        const env = loadEnv(root)
        const command = env.commands.find(c => c.id === args.command_id)

        if (!command) {
          throw new Error(
            `未登记的命令：${args.command_id}。可用命令：${
              env.commands.map(c => `${c.id}(${c.exec})`).join(', ') || '(空)'
            }`,
          )
        }

        if (command.exec !== 'ai-auto') {
          const who = command.exec === 'human' ? '只能由人执行' : '需要人确认后才能执行'
          throw new Error(`命令 ${command.id} 的权限是 ${command.exec}，${who}；模型不能直接执行`)
        }

        const result = await run(command)
        return {
          command_id: command.id,
          ok: result.code === 0,
          code: result.code,
          stdout: result.stdout.slice(-4000),
          stderr: result.stderr.slice(-4000),
        }
      },
    }),

    defineTool({
      name: 'evidence_attach',
      description:
        '把一次执行的证据写入 .spec/evidence/<task_id>/<kind>.log。收口时按证据判定，所以这里写什么，收口就认什么。文件开头写固定格式的溯源注释行（挂载时间、发起会话、可选的命令 id / 退出码 / 提交短哈希），空行后是证据正文。exit_code 非 0 一律拒绝：没跑绿的执行不能挂成通过证据。',
      parameters: {
        task_id: { type: 'string', required: true, description: '任务编号' },
        kind: { type: 'string', required: true, description: '证据类型，如 build / test' },
        content: { type: 'string', required: true, description: '证据正文（命令输出摘要等）' },
        command_id: { type: 'string', description: '产生这份证据的命令 id（env.yaml 里 commands[].id）' },
        exit_code: { type: 'integer', description: '该次执行的退出码；只有 0 能挂为通过证据，非 0 直接拒绝' },
        commit: { type: 'string', description: '证据对应的提交短哈希' },
      },
      output: { schema: { type: 'json' }, render: renderJson },
      // oxlint-disable-next-line typescript/require-await -- execute 的契约要求返回 Promise（ToolDefinition.execute），这里是同步实现。
      async execute(args, exec) {
        const root = resolveRoot(rootInput, exec)
        // 编号先校验再 join：`join('evidence', '../x')` 归一化后越界校验就形同虚设。
        const taskId = assertTaskId(args.task_id)
        const taskDir = resolveInsideRoot(root, join('evidence', taskId))
        const name = safeEvidenceName(args.kind)
        const file = join(taskDir, `${name}.log`)

        if (args.exit_code !== undefined && args.exit_code !== 0) {
          throw new Error(
            `证据的 exit_code 是 ${String(args.exit_code)}，非零说明这次执行没有通过：先修绿再挂证据，本次没有写 ${relative(root, file).split(sep).join('/')}`,
          )
        }

        const attachedAt = new Date().toISOString()
        const sessionId = exec.agent?.session.header.id
        const metadata = {
          attached_at: attachedAt,
          ...(sessionId === undefined ? {} : { session: sessionId }),
          ...(args.command_id === undefined ? {} : { command_id: args.command_id }),
          ...(args.exit_code === undefined ? {} : { exit_code: args.exit_code }),
          ...(args.commit === undefined ? {} : { commit: args.commit }),
        }
        // 元数据行统一 `# key: value`，空行分隔正文；P4 只看非空字节数，不受它影响。
        const header = Object.entries(metadata).map(([key, value]) => `# ${key}: ${String(value)}`)
        const body = `${header.join('\n')}\n\n${args.content}`

        mkdirSync(taskDir, { recursive: true })
        writeFileSync(file, body, 'utf8')

        return {
          task_id: args.task_id,
          kind: name,
          // 目标平台是 Windows 桌面端：sep 在 win32 是 '\'，与 validate/spec-store 的归一化保持同一写法。
          path: relative(root, file).split(sep).join('/'),
          bytes: Buffer.byteLength(body, 'utf8'),
          metadata,
        }
      },
    }),
  ]
}
