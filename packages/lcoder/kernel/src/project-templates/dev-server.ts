/**
 * 项目模板的本地预览服务：按工作区隔离管理 `node server.mjs` 子进程。
 *
 * 子进程固定 `PORT=0` 让系统分配端口，只认 stdout 的 `LCODER_READY_URL=...`
 * 作为就绪信号；10 秒内没等到就中文报错并杀掉进程。停止时先 SIGTERM，
 * 1.5 秒内没退出再兜底 SIGKILL，并等待进程真正退出，避免留下孤儿与占用端口。
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

import type { DevServerInput, DevServerStatus } from './types.js'

/** 就绪信号前缀；子进程只在监听成功后输出一次。 */
export const DEV_READY_PREFIX = 'LCODER_READY_URL='

/** 等待就绪的超时时间。 */
const READY_TIMEOUT_MS = 10_000

/** SIGTERM 之后等待优雅退出的时间。 */
const TERM_GRACE_MS = 1_500

/** SIGKILL 之后等待进程退出的时间。 */
const KILL_GRACE_MS = 2_500

interface RunningServer {
  readonly child: ChildProcess
  readonly workspacePath: string
  readonly url: string
  readonly port: number
  readonly startedAt: string
  /** 最近的 stderr 摘要，便于超时时说明原因。 */
  readonly stderr: () => string
}

interface DevScriptInfo {
  readonly command: readonly [string, readonly string[]]
  /** 只有 npm 兜底需要 shell；`server.mjs` 一律直接 exec，避免命令注入。 */
  readonly shell?: boolean
}

/**
 * 读取工作区的预览启动方式。
 * @param workspacePath - 工作区绝对路径。
 * @returns 启动命令。
 * @throws 缺少 `server.mjs` 且没有可用的 `package.json` `scripts.dev`。
 */
function devCommand(workspacePath: string): DevScriptInfo {
  const serverPath = join(workspacePath, 'server.mjs')
  if (existsSync(serverPath) && statSync(serverPath).isFile()) {
    return { command: [process.execPath, ['server.mjs']] }
  }
  const packagePath = join(workspacePath, 'package.json')
  if (!existsSync(packagePath)) {
    throw new Error('工作区缺少 server.mjs，也没有 package.json 的 scripts.dev')
  }
  let script = ''
  try {
    const parsed: unknown = JSON.parse(readFileSync(packagePath, 'utf8'))
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      const scripts = (parsed as { readonly scripts?: unknown }).scripts
      if (typeof scripts === 'object' && scripts !== null && !Array.isArray(scripts)) {
        const dev = (scripts as { readonly dev?: unknown }).dev
        if (typeof dev === 'string') script = dev.trim()
      }
    }
  } catch {
    throw new Error('package.json 不是合法 JSON，无法读取 scripts.dev')
  }
  if (script === '') {
    throw new Error('工作区缺少 server.mjs，也没有 package.json 的 scripts.dev')
  }
  return { command: ['npm', ['run', 'dev']], shell: true }
}

function waitForExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true)
  return new Promise((resolveExit) => {
    let settled = false
    const finish = (exited: boolean): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child.removeListener('exit', onExit)
      resolveExit(exited)
    }
    const onExit = (): void => { finish(true) }
    const timer = setTimeout(() => { finish(false) }, timeoutMs)
    child.once('exit', onExit)
  })
}

/**
 * 按工作区隔离的本地预览服务管理器。
 */
export class ProjectDevServers {
  private readonly servers = new Map<string, RunningServer>()

  /**
   * 启动工作区的预览服务并等待就绪 URL。
   * @param workspacePath - 工作区路径；必须包含 `server.mjs` 或 `scripts.dev`。
   * @returns 启动后的服务状态。
   * @throws 启动命令缺失、10 秒内未就绪或子进程提前退出。
   */
  async start(workspacePath: string): Promise<DevServerStatus> {
    const root = resolve(workspacePath)
    const running = this.servers.get(root)
    if (running !== undefined) return statusOf(running)

    const { command, shell } = devCommand(root)
    const child = spawn(command[0], [...command[1]], {
      cwd: root,
      env: { ...process.env, PORT: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      ...(shell === true ? { shell: true } : {}),
    })
    let stderr = ''
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = `${stderr}${chunk.toString('utf8')}`.slice(-4000)
    })

    const ready = await new Promise<{ readonly url: string; readonly port: number }>((resolveReady, rejectReady) => {
      let stdout = ''
      let settled = false
      const finish = (error?: Error): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        child.stdout.removeAllListeners()
        if (error !== undefined) {
          rejectReady(error)
          return
        }
        const match = /LCODER_READY_URL=(https?:\/\/[^\s]+)/u.exec(stdout)
        if (match === null || match[1] === undefined) {
          rejectReady(new Error('预览服务已启动但没有输出 LCODER_READY_URL'))
          return
        }
        try {
          const url = new URL(match[1])
          const port = Number(url.port)
          if (!Number.isInteger(port) || port <= 0) throw new Error('端口不合法')
          resolveReady({ url: url.href.replace(/\/$/u, ''), port })
        } catch (error: unknown) {
          rejectReady(error instanceof Error ? error : new Error(String(error)))
        }
      }
      const timer = setTimeout(() => {
        finish(new Error(`预览服务 10 秒内没有就绪${stderr === '' ? '' : `：${stderr.trim().slice(-500)}`}`))
      }, READY_TIMEOUT_MS)
      child.stdout.on('data', (chunk: Buffer) => {
        stdout = `${stdout}${chunk.toString('utf8')}`
        // 等完整一行再解析，避免端口被拆到两个 chunk 时拿到空端口。
        if (stdout.includes(DEV_READY_PREFIX) && stdout.includes('\n')) finish()
      })
      child.once('error', (error: Error) => { finish(new Error(`预览服务启动失败：${error.message}`)) })
      child.once('exit', (code, signal) => {
        if (settled) return
        finish(new Error(`预览服务在就绪前退出（code=${String(code)}, signal=${String(signal)}）${stderr === '' ? '' : `：${stderr.trim().slice(-500)}`}`))
      })
    }).catch(async (error: unknown) => {
      await terminate(child)
      throw error
    })

    const record: RunningServer = {
      child,
      workspacePath: root,
      url: ready.url,
      port: ready.port,
      startedAt: new Date().toISOString(),
      stderr: () => stderr,
    }
    this.servers.set(root, record)
    child.once('exit', () => {
      const current = this.servers.get(root)
      if (current?.child === child) this.servers.delete(root)
    })
    return statusOf(record)
  }

  /**
   * 停止工作区的预览服务；没有运行时返回未运行状态。
   * @param workspacePath - 工作区路径。
   * @returns 停止后的状态。
   */
  async stop(workspacePath: string): Promise<DevServerStatus> {
    const root = resolve(workspacePath)
    const running = this.servers.get(root)
    if (running === undefined) return { running: false, workspacePath: root }
    await terminate(running.child)
    this.servers.delete(root)
    return { running: false, workspacePath: root }
  }

  /**
   * 查询工作区的预览服务状态。
   * @param workspacePath - 工作区路径。
   * @returns 当前状态；子进程已退出时返回未运行。
   */
  status(workspacePath: string): DevServerStatus {
    const root = resolve(workspacePath)
    const running = this.servers.get(root)
    if (running === undefined) return { running: false, workspacePath: root }
    if (running.child.exitCode !== null || running.child.signalCode !== null) {
      this.servers.delete(root)
      return { running: false, workspacePath: root }
    }
    return statusOf(running)
  }

  /**
   * 停止全部预览服务；插件销毁或应用退出时调用，避免留下孤儿进程。
   * @returns 全部停止后完成。
   */
  async disposeAll(): Promise<void> {
    const roots = [...this.servers.keys()]
    await Promise.all(roots.map(root => this.stop(root)))
  }
}

function statusOf(server: RunningServer): DevServerStatus {
  return {
    running: true,
    workspacePath: server.workspacePath,
    url: server.url,
    port: server.port,
    ...(server.child.pid === undefined ? {} : { pid: server.child.pid }),
    startedAt: server.startedAt,
  }
}

async function terminate(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return
  child.kill('SIGTERM')
  if (await waitForExit(child, TERM_GRACE_MS)) return
  child.kill('SIGKILL')
  await waitForExit(child, KILL_GRACE_MS)
}

/**
 * 执行一次预览服务动作。
 * @param servers - 服务管理器。
 * @param input - 工作区与动作。
 * @returns 动作后的状态。
 */
export async function performDevServerAction(
  servers: ProjectDevServers,
  input: DevServerInput,
): Promise<DevServerStatus> {
  if (input.action === 'start') return servers.start(input.workspacePath)
  if (input.action === 'stop') return servers.stop(input.workspacePath)
  return servers.status(input.workspacePath)
}
