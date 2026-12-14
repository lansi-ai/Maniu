/**
 * 桌面宿主受控项目运行器：按工作目录管理 `.spec/env.yaml` 中登记的本地启动命令。
 *
 * 安全边界：
 *   - 只读取 `<workspacePath>/.spec/env.yaml` 中 `id` 为 `dev` / `start` / `preview` 的登记项，
 *     不接受渲染端传入的任意 shell 命令字符串；
 *   - 校验子命令 `cwd` 不逃逸出 `workspacePath`；
 *   - Windows 下通过 `taskkill /pid <pid> /T /F` 清理完整进程树，应用退出时调用 `stopAll()`，
 *     避免留下孤儿 dev server 进程。
 */
import { execFile, spawn as nodeSpawn } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import type { ProjectRunnerSnapshot, ProjectRunnerStatus } from './contract.ts'

/** 允许通过快速启动器触发的 `.spec/env.yaml` 命令标识，按默认优先级排列。 */
export const LAUNCH_COMMAND_IDS = ['dev', 'start', 'preview'] as const
export type LaunchCommandId = (typeof LAUNCH_COMMAND_IDS)[number]

const MAX_LOG_LINES = 200
const LOG_FLUSH_DELAY_MS = 150
const STARTUP_RUNNING_GRACE_MS = 1500
const KILL_TREE_TIMEOUT_MS = 3000

const ANSI_ESCAPE_RE = /[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><~]/gu
const LOCAL_URL_RE = /\b(https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):(\d{2,5})(?:\/[^\s"'<>()]*)?)/iu

export interface ResolvedLaunchCommand {
  readonly id: LaunchCommandId
  readonly label: string
  readonly cmd: string
  readonly cwd: string
}

export interface RunnerProcessLike {
  readonly pid?: number | undefined
  readonly stdout: NodeJS.ReadableStream | null
  readonly stderr: NodeJS.ReadableStream | null
  on(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): this
  on(event: 'error', listener: (error: Error) => void): this
  kill(signal?: NodeJS.Signals | number): boolean
}

export type RunnerSpawnFn = (
  command: string,
  options: { readonly cwd: string; readonly shell: boolean; readonly windowsHide: boolean },
) => RunnerProcessLike

export type RunnerKillTreeFn = (pid: number) => Promise<void>

export interface ProjectRunnerManagerOptions {
  readonly onChange?: (snapshot: ProjectRunnerSnapshot) => void
  readonly spawn?: RunnerSpawnFn
  readonly killTree?: RunnerKillTreeFn
  readonly runningGraceMs?: number
}

interface RunnerEntry {
  readonly key: string
  workspacePath: string
  status: ProjectRunnerStatus
  commandId?: string | undefined
  commandLabel?: string | undefined
  command?: string | undefined
  pid?: number | undefined
  previewUrl?: string | undefined
  exitCode?: number | null | undefined
  logs: string[]
  error?: string | undefined
  updatedAt: number
  child?: RunnerProcessLike | undefined
  stopping: boolean
  stdoutCarry: string
  stderrCarry: string
  graceTimer?: ReturnType<typeof setTimeout> | undefined
  flushTimer?: ReturnType<typeof setTimeout> | undefined
}

function normalizeWorkspaceKey(workspacePath: string): string {
  const normalized = resolve(workspacePath)
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

function isWithinBase(baseDir: string, targetDir: string): boolean {
  const rel = relative(resolve(baseDir), resolve(targetDir))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/**
 * 剥离终端 ANSI 颜色序列并提取本地开发服务器预览 URL。
 * @param line - 单行标准输出或标准错误文本。
 * @returns 规范化后的本地 URL；未命中返回 undefined。
 */
export function extractPreviewUrl(line: string): string | undefined {
  const clean = line.replace(ANSI_ESCAPE_RE, '')
  const match = LOCAL_URL_RE.exec(clean)
  if (match?.[1] === undefined) return undefined
  return match[1]
    .replace('://0.0.0.0:', '://localhost:')
    .replace('://[::1]:', '://localhost:')
    .replace(/[.,;]+$/u, '')
}

function stripYamlQuotes(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length >= 2) {
    if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
      return trimmed
        .slice(1, -1)
        .replace(/\\n/gu, '\n')
        .replace(/\\"/gu, '"')
        .replace(/\\\\/gu, '\\')
    }
    if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
      return trimmed.slice(1, -1).replace(/''/gu, "'")
    }
  }
  return trimmed
}

function decodeRunnerChunk(chunk: Buffer | string): string {
  if (typeof chunk === 'string') return chunk
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(chunk)
  } catch {
    return new TextDecoder('gb18030').decode(chunk)
  }
}

interface ParsedEnvEntry {
  readonly name?: string
  readonly cmd: string
  readonly cwd?: string
}

/**
 * 轻量解析 `.spec/env.yaml` 中的 `commands:` 列表，避免在桌面壳引入额外运行时依赖；
 * 支持长命令在双引号或普通标量下的缩进折行。
 */
function parseEnvCommands(text: string): ReadonlyMap<LaunchCommandId, ParsedEnvEntry> {
  const byId = new Map<LaunchCommandId, ParsedEnvEntry>()
  const lines = text.split(/\r?\n/u)
  let inCommands = false
  let commandsIndent = -1
  let current: Record<string, string> | null = null
  let lastKey: string | null = null
  let keyIndent = -1

  const flush = (): void => {
    if (current === null) return
    const id = stripYamlQuotes(current.id ?? '')
    const cmd = stripYamlQuotes(current.cmd ?? '')
    const name = current.name === undefined ? '' : stripYamlQuotes(current.name)
    const cwd = current.cwd === undefined ? '' : stripYamlQuotes(current.cwd)
    if ((LAUNCH_COMMAND_IDS as readonly string[]).includes(id) && cmd !== '') {
      byId.set(id as LaunchCommandId, {
        cmd,
        ...(name !== '' ? { name } : {}),
        ...(cwd !== '' ? { cwd } : {}),
      })
    }
    current = null
    lastKey = null
    keyIndent = -1
  }

  for (const rawLine of lines) {
    const withoutComment = rawLine.replace(/\s+#.*$/u, '')
    if (withoutComment.trim() === '') continue
    const indent = /^ */u.exec(withoutComment)?.[0].length ?? 0
    const trimmed = withoutComment.trim()

    if (!inCommands) {
      if (trimmed === 'commands:' || trimmed.startsWith('commands: [')) {
        if (trimmed === 'commands: []') break
        inCommands = true
        commandsIndent = indent
      }
      continue
    }

    if (indent <= commandsIndent && !trimmed.startsWith('-')) {
      flush()
      break
    }

    if (trimmed.startsWith('- ')) {
      flush()
      current = {}
      const afterDash = trimmed.slice(2).trim()
      const colon = afterDash.indexOf(':')
      if (colon > 0) {
        const key = afterDash.slice(0, colon).trim()
        current[key] = afterDash.slice(colon + 1).trim()
        lastKey = key
        keyIndent = indent + 2
      }
      continue
    }

    if (current !== null) {
      if (lastKey !== null && indent > keyIndent) {
        const prev = current[lastKey] ?? ''
        if (prev.endsWith('\\')) {
          current[lastKey] = `${prev.slice(0, -1)}${trimmed}`
        } else {
          current[lastKey] = prev === '' ? trimmed : `${prev} ${trimmed}`
        }
        continue
      }
      const colon = trimmed.indexOf(':')
      if (colon > 0) {
        const key = trimmed.slice(0, colon).trim()
        current[key] = trimmed.slice(colon + 1).trim()
        lastKey = key
        keyIndent = indent
      }
    }
  }
  flush()
  return byId
}

/**
 * 从 `<workspacePath>/.spec/env.yaml` 解析允许启动的本地预览命令。
 * @param workspacePath - 目标项目根目录或任务 worktree 目录。
 * @param requestedId - 可选的指定命令 id（必须属于 `dev` / `start` / `preview`）。
 * @returns 解析出的受控命令与校验后的工作目录；缺失或越界时抛出可读错误。
 */
export function resolveLaunchCommand(workspacePath: string, requestedId?: string): ResolvedLaunchCommand {
  const root = resolve(workspacePath)
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    throw new Error(`项目目录不存在：${root}`)
  }
  const envFile = join(root, '.spec', 'env.yaml')
  if (!existsSync(envFile)) {
    throw new Error('尚未配置启动方式：未找到 .spec/env.yaml')
  }
  const byId = parseEnvCommands(readFileSync(envFile, 'utf8'))

  let selectedId: LaunchCommandId | undefined
  if (requestedId !== undefined && requestedId.trim() !== '') {
    const trimmed = requestedId.trim()
    if (!(LAUNCH_COMMAND_IDS as readonly string[]).includes(trimmed)) {
      throw new Error(`未开放的启动命令「${trimmed}」，只允许 ${LAUNCH_COMMAND_IDS.join(' / ')}`)
    }
    if (!byId.has(trimmed as LaunchCommandId)) {
      throw new Error(`.spec/env.yaml 中未登记命令「${trimmed}」`)
    }
    selectedId = trimmed as LaunchCommandId
  } else {
    selectedId = LAUNCH_COMMAND_IDS.find(id => byId.has(id))
  }

  const entry = selectedId === undefined ? undefined : byId.get(selectedId)
  if (selectedId === undefined || entry === undefined) {
    throw new Error('尚未配置启动方式：.spec/env.yaml 中未登记 dev / start / preview 命令')
  }

  const rawCwd = entry.cwd !== undefined && entry.cwd !== '' ? entry.cwd : '.'
  const resolvedCwd = resolve(root, rawCwd)
  if (!isWithinBase(root, resolvedCwd)) {
    throw new Error(`启动命令工作目录越界：${rawCwd}`)
  }
  if (!existsSync(resolvedCwd) || !statSync(resolvedCwd).isDirectory()) {
    throw new Error(`启动命令工作目录不存在：${resolvedCwd}`)
  }

  const label = entry.name !== undefined && entry.name !== '' ? entry.name : selectedId
  return {
    id: selectedId,
    label,
    cmd: entry.cmd,
    cwd: resolvedCwd,
  }
}

function defaultSpawn(
  command: string,
  options: { readonly cwd: string; readonly shell: boolean; readonly windowsHide: boolean },
): RunnerProcessLike {
  return nodeSpawn(command, {
    cwd: options.cwd,
    shell: options.shell,
    windowsHide: options.windowsHide,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

async function defaultKillTree(pid: number): Promise<void> {
  if (process.platform === 'win32') {
    await new Promise<void>((resolveKill) => {
      execFile(
        'taskkill',
        ['/pid', String(pid), '/T', '/F'],
        { windowsHide: true, timeout: KILL_TREE_TIMEOUT_MS },
        () => { resolveKill() },
      )
    })
    return
  }
  try {
    process.kill(pid, 'SIGTERM')
  } catch {
    return
  }
}

function snapshotOf(entry: RunnerEntry): ProjectRunnerSnapshot {
  return {
    workspacePath: entry.workspacePath,
    status: entry.status,
    ...(entry.commandId === undefined ? {} : { commandId: entry.commandId }),
    ...(entry.commandLabel === undefined ? {} : { commandLabel: entry.commandLabel }),
    ...(entry.command === undefined ? {} : { command: entry.command }),
    ...(entry.pid === undefined ? {} : { pid: entry.pid }),
    ...(entry.previewUrl === undefined ? {} : { previewUrl: entry.previewUrl }),
    ...(entry.exitCode === undefined ? {} : { exitCode: entry.exitCode }),
    logs: [...entry.logs],
    ...(entry.error === undefined ? {} : { error: entry.error }),
    updatedAt: entry.updatedAt,
  }
}

/** 桌面端受控项目运行器管理器。 */
export class ProjectRunnerManager {
  private readonly entries = new Map<string, RunnerEntry>()
  private readonly onChange: ((snapshot: ProjectRunnerSnapshot) => void) | undefined
  private readonly spawnFn: RunnerSpawnFn
  private readonly killTreeFn: RunnerKillTreeFn
  private readonly runningGraceMs: number

  constructor(options: ProjectRunnerManagerOptions = {}) {
    this.onChange = options.onChange
    this.spawnFn = options.spawn ?? defaultSpawn
    this.killTreeFn = options.killTree ?? defaultKillTree
    this.runningGraceMs = options.runningGraceMs ?? STARTUP_RUNNING_GRACE_MS
  }

  /** 查询指定工作目录当前的运行状态快照。 */
  status(workspacePath: string): ProjectRunnerSnapshot {
    const normalized = resolve(workspacePath)
    const key = normalizeWorkspaceKey(normalized)
    const entry = this.entries.get(key)
    if (entry !== undefined) return snapshotOf(entry)
    return {
      workspacePath: normalized,
      status: 'idle',
      logs: [],
      updatedAt: Date.now(),
    }
  }

  /** 启动或重启指定工作目录的登记预览命令。 */
  async start(workspacePath: string, commandId?: string): Promise<ProjectRunnerSnapshot> {
    const normalized = resolve(workspacePath)
    const key = normalizeWorkspaceKey(normalized)
    const existing = this.entries.get(key)
    if (existing?.child !== undefined) {
      await this.stop(normalized)
    }

    let resolved: ResolvedLaunchCommand
    try {
      resolved = resolveLaunchCommand(normalized, commandId)
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error)
      const failed: RunnerEntry = {
        key,
        workspacePath: normalized,
        status: 'error',
        logs: existing?.logs ?? [],
        error: message,
        updatedAt: Date.now(),
        stopping: false,
        stdoutCarry: '',
        stderrCarry: '',
      }
      this.entries.set(key, failed)
      const snap = snapshotOf(failed)
      this.onChange?.(snap)
      return snap
    }

    const entry: RunnerEntry = {
      key,
      workspacePath: normalized,
      status: 'starting',
      commandId: resolved.id,
      commandLabel: resolved.label,
      command: resolved.cmd,
      logs: [],
      updatedAt: Date.now(),
      stopping: false,
      stdoutCarry: '',
      stderrCarry: '',
    }
    this.entries.set(key, entry)

    let child: RunnerProcessLike
    try {
      child = this.spawnFn(resolved.cmd, { cwd: resolved.cwd, shell: true, windowsHide: true })
    } catch (error: unknown) {
      entry.status = 'error'
      entry.error = error instanceof Error ? error.message : String(error)
      entry.updatedAt = Date.now()
      const snap = snapshotOf(entry)
      this.onChange?.(snap)
      return snap
    }

    entry.child = child
    entry.pid = child.pid
    entry.graceTimer = setTimeout(() => {
      if (entry.child !== child || entry.stopping || entry.status !== 'starting') return
      entry.status = 'running'
      this.emitImmediate(entry)
    }, this.runningGraceMs)

    const appendChunk = (stream: 'stdout' | 'stderr', raw: string): void => {
      const combined = (stream === 'stdout' ? entry.stdoutCarry : entry.stderrCarry) + raw
      const parts = combined.split(/\r?\n/u)
      const carry = parts.pop() ?? ''
      if (stream === 'stdout') entry.stdoutCarry = carry
      else entry.stderrCarry = carry

      let urlChanged = false
      for (const line of parts) {
        const clean = line.replace(ANSI_ESCAPE_RE, '').trimEnd()
        if (clean === '') continue
        entry.logs.push(clean)
        if (entry.logs.length > MAX_LOG_LINES) entry.logs.shift()
        const foundUrl = extractPreviewUrl(clean)
        if (foundUrl !== undefined && entry.previewUrl !== foundUrl) {
          entry.previewUrl = foundUrl
          urlChanged = true
        }
      }
      if (urlChanged && entry.status === 'starting') {
        entry.status = 'running'
      }
      if (urlChanged) this.emitImmediate(entry)
      else if (parts.length > 0) this.scheduleEmit(entry)
    }

    child.stdout?.on('data', (chunk: Buffer | string) => { appendChunk('stdout', decodeRunnerChunk(chunk)) })
    child.stderr?.on('data', (chunk: Buffer | string) => { appendChunk('stderr', decodeRunnerChunk(chunk)) })

    child.on('error', (error: Error) => {
      if (entry.child !== child) return
      this.clearTimers(entry)
      entry.child = undefined
      entry.pid = undefined
      entry.status = 'error'
      entry.error = error.message
      this.emitImmediate(entry)
    })

    child.on('exit', (code) => {
      if (entry.child !== child) return
      this.clearTimers(entry)
      for (const carry of [entry.stdoutCarry, entry.stderrCarry]) {
        const clean = carry.replace(ANSI_ESCAPE_RE, '').trimEnd()
        if (clean !== '') {
          entry.logs.push(clean)
          if (entry.logs.length > MAX_LOG_LINES) entry.logs.shift()
        }
      }
      entry.stdoutCarry = ''
      entry.stderrCarry = ''
      entry.child = undefined
      entry.pid = undefined
      entry.exitCode = code
      if (entry.stopping || code === 0) {
        entry.status = 'stopped'
        entry.error = undefined
      } else {
        entry.status = 'error'
        entry.error = code === null ? '进程意外退出' : `进程已退出（退出码 ${String(code)}）`
      }
      entry.stopping = false
      this.emitImmediate(entry)
    })

    this.emitImmediate(entry)
    return snapshotOf(entry)
  }

  /** 停止指定工作目录的运行器进程树。 */
  async stop(workspacePath: string): Promise<ProjectRunnerSnapshot> {
    const normalized = resolve(workspacePath)
    const key = normalizeWorkspaceKey(normalized)
    const entry = this.entries.get(key)
    if (entry === undefined) return this.status(normalized)

    this.clearTimers(entry)
    const child = entry.child
    const pid = entry.pid
    entry.stopping = true
    if (child !== undefined) {
      if (pid !== undefined) {
        await this.killTreeFn(pid)
      } else {
        try {
          child.kill('SIGTERM')
        } catch {
          // 进程已退出时忽略信号错误。
        }
      }
      entry.child = undefined
      entry.pid = undefined
    }
    entry.status = 'stopped'
    entry.stopping = false
    this.emitImmediate(entry)
    return snapshotOf(entry)
  }

  /** 停止所有活跃运行器；用于桌面端退出前兜底清理进程树。 */
  async stopAll(): Promise<void> {
    const activePaths = [...this.entries.values()]
      .filter(entry => entry.child !== undefined)
      .map(entry => entry.workspacePath)
    await Promise.all(activePaths.map(path => this.stop(path)))
  }

  private clearTimers(entry: RunnerEntry): void {
    if (entry.graceTimer !== undefined) {
      clearTimeout(entry.graceTimer)
      entry.graceTimer = undefined
    }
    if (entry.flushTimer !== undefined) {
      clearTimeout(entry.flushTimer)
      entry.flushTimer = undefined
    }
  }

  private emitImmediate(entry: RunnerEntry): void {
    if (entry.flushTimer !== undefined) {
      clearTimeout(entry.flushTimer)
      entry.flushTimer = undefined
    }
    entry.updatedAt = Date.now()
    this.onChange?.(snapshotOf(entry))
  }

  private scheduleEmit(entry: RunnerEntry): void {
    if (entry.flushTimer !== undefined) return
    entry.flushTimer = setTimeout(() => {
      entry.flushTimer = undefined
      entry.updatedAt = Date.now()
      this.onChange?.(snapshotOf(entry))
    }, LOG_FLUSH_DELAY_MS)
  }
}
