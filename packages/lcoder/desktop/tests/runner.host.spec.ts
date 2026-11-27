import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ProjectRunnerSnapshot } from '../src/contract.ts'
import { extractPreviewUrl, ProjectRunnerManager, resolveLaunchCommand, type RunnerProcessLike } from '../src/runner.ts'

class FakeProcess extends EventEmitter implements RunnerProcessLike {
  readonly pid: number
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  killed = false

  constructor(pid: number) {
    super()
    this.pid = pid
  }

  kill(): boolean {
    this.killed = true
    return true
  }
}

const temps: string[] = []

function makeProject(envYaml?: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'lcoder-runner-'))
  temps.push(dir)
  mkdirSync(join(dir, '.spec'), { recursive: true })
  if (envYaml !== undefined) {
    writeFileSync(join(dir, '.spec', 'env.yaml'), envYaml, 'utf8')
  }
  return dir
}

afterEach(() => {
  while (temps.length > 0) {
    const dir = temps.pop()
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true })
  }
})

describe('resolveLaunchCommand 与 extractPreviewUrl', () => {
  it('按 dev > start > preview 优先级读取 .spec/env.yaml 中的启动命令', () => {
    const dir = makeProject([
      'repo:',
      '  url: https://example.com/repo.git',
      '  branch: main',
      '  push_mode: branch',
      'commands:',
      '  - id: preview',
      '    cmd: pnpm preview',
      '  - id: start',
      '    cmd: pnpm start',
      '  - id: dev',
      '    name: 本地开发',
      '    cmd: pnpm dev',
      '',
    ].join('\n'))

    const resolved = resolveLaunchCommand(dir)
    expect(resolved.id).toBe('dev')
    expect(resolved.label).toBe('本地开发')
    expect(resolved.cmd).toBe('pnpm dev')
  })

  it('拒绝 cwd 逃逸出工作目录的命令配置', () => {
    const dir = makeProject([
      'repo:',
      '  url: https://example.com/repo.git',
      '  branch: main',
      '  push_mode: branch',
      'commands:',
      '  - id: dev',
      '    cmd: pnpm dev',
      '    cwd: ../../outside',
      '',
    ].join('\n'))

    expect(() => resolveLaunchCommand(dir)).toThrow(/越界/)
  })

  it('从带 ANSI 转义的输出里提取并规范化本地预览地址', () => {
    expect(extractPreviewUrl('\u001b[32m  ➜  Local:   http://0.0.0.0:5173/app\u001b[39m')).toBe(
      'http://localhost:5173/app',
    )
    expect(extractPreviewUrl('listening on http://127.0.0.1:3000.')).toBe('http://127.0.0.1:3000')
    expect(extractPreviewUrl('no url here')).toBeUndefined()
  })
})

describe('ProjectRunnerManager', () => {
  it('启动、识别预览 URL、停止并调用进程树清理', async () => {
    const dir = makeProject([
      'repo:',
      '  url: https://example.com/repo.git',
      '  branch: main',
      '  push_mode: branch',
      'commands:',
      '  - id: dev',
      '    cmd: pnpm dev',
      '',
    ].join('\n'))

    const fakeProc = new FakeProcess(4321)
    const snapshots: ProjectRunnerSnapshot[] = []
    const killTree = vi.fn(async () => {})
    const manager = new ProjectRunnerManager({
      onChange: (snap) => { snapshots.push(snap) },
      spawn: () => fakeProc,
      killTree,
      runningGraceMs: 5000,
    })

    const initial = await manager.start(dir)
    expect(initial.status).toBe('starting')
    expect(initial.pid).toBe(4321)

    fakeProc.stdout.write('ready on http://127.0.0.1:4173\n')
    await new Promise(resolveWait => setTimeout(resolveWait, 20))

    const current = manager.status(dir)
    expect(current.status).toBe('running')
    expect(current.previewUrl).toBe('http://127.0.0.1:4173')
    expect(current.logs).toContain('ready on http://127.0.0.1:4173')

    const stopped = await manager.stop(dir)
    expect(stopped.status).toBe('stopped')
    expect(killTree).toHaveBeenCalledWith(4321)
    expect(snapshots.length).toBeGreaterThanOrEqual(2)
  })

  it('非零退出码时标记为 error 并保留日志，stopAll 清理所有活跃进程', async () => {
    const dir1 = makeProject('repo:\n  url: u\n  branch: main\n  push_mode: branch\ncommands:\n  - id: start\n    cmd: node a.js\n')
    const dir2 = makeProject('repo:\n  url: u\n  branch: main\n  push_mode: branch\ncommands:\n  - id: dev\n    cmd: node b.js\n')
    const procs = [new FakeProcess(101), new FakeProcess(202)]
    let idx = 0
    const killTree = vi.fn(async () => {})
    const manager = new ProjectRunnerManager({
      spawn: () => procs[idx++]!,
      killTree,
    })

    await manager.start(dir1)
    procs[0]!.stderr.write('EADDRINUSE: port 3000\n')
    procs[0]!.emit('exit', 1, null)

    const failed = manager.status(dir1)
    expect(failed.status).toBe('error')
    expect(failed.exitCode).toBe(1)
    expect(failed.logs).toContain('EADDRINUSE: port 3000')

    await manager.start(dir2)
    await manager.stopAll()
    expect(killTree).toHaveBeenCalledWith(202)
  })

  it('支持解析 env.yaml 中折行的双引号 cmd，并兼容 GBK 编码的错误输出', async () => {
    const dir = makeProject([
      'repo:',
      '  url: https://example.com/repo.git',
      '  branch: main',
      '  push_mode: branch',
      'commands:',
      '  - id: preview',
      '    name: 原型预览服务',
      '    cmd: "node -e \\"require(\'http\').createServer((q,s)=>{let',
      '      u=q.url===\'/\'?\'/.spec/prototypes/__project__/index.html\':q.url;require(\'f\\',
      '      s\').createReadStream(\'.\'+u)}).listen(4173)\\""',
      '',
    ].join('\n'))

    const resolved = resolveLaunchCommand(dir)
    expect(resolved.id).toBe('preview')
    expect(resolved.cmd).toContain("require('fs').createReadStream")

    const fakeProc = new FakeProcess(303)
    const manager = new ProjectRunnerManager({
      spawn: () => fakeProc,
      killTree: vi.fn(async () => {}),
    })
    await manager.start(dir)
    // GBK bytes for "端口被占用\n"
    fakeProc.stderr.write(Buffer.from([0xb6, 0xcb, 0xbf, 0xda, 0xb1, 0xbb, 0xd5, 0xbc, 0xd3, 0xc3, 0x0a]))
    fakeProc.emit('exit', 1, null)

    const failed = manager.status(dir)
    expect(failed.logs).toContain('端口被占用')
  })
})
