import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { afterAll, describe, expect, it, vi } from 'vitest'

import { createEditTools, SENSITIVE_READ_FILES, safeEvidenceName } from '../src/tools/edit-tools.js'

const dirs: string[] = []
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})

const ENV = `repo:
  url: https://example.com/r.git
  branch: main
  push_mode: branch
commands:
  - id: build
    cmd: echo build
    exec: ai-auto
  - id: test
    cmd: echo test
    exec: ai-confirm
  - id: deploy-prod
    cmd: echo deploy
    exec: human
`

function makeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'lcoder-edit-'))
  dirs.push(root)
  writeFileSync(join(root, 'env.yaml'), ENV, 'utf8')
  return root
}

/** 一个真实的「仓库 + 规格根」布局；文件工具以 repo 为根，规格根是 repo/.spec。 */
function makeRepo(): { repo: string; spec: string } {
  const repo = mkdtempSync(join(tmpdir(), 'lcoder-spec-'))
  dirs.push(repo)
  const spec = join(repo, '.spec')
  mkdirSync(spec, { recursive: true })
  writeFileSync(join(spec, 'env.yaml'), ENV, 'utf8')
  return { repo, spec }
}

/** 在临时仓库里按仓库相对路径落一个文件，返回绝对路径。 */
function seed(repo: string, relPath: string, content: string): string {
  const abs = join(repo, ...relPath.split('/'))
  mkdirSync(dirname(abs), { recursive: true })
  writeFileSync(abs, content, 'utf8')
  return abs
}

/** 大小写不敏感的平台（Windows / macOS 默认）；Linux 上 `.SPEC` 是另一个目录。 */
const CASE_INSENSITIVE_FS = process.platform === 'win32' || process.platform === 'darwin'

type Runner = (c: unknown) => Promise<{ code: number; stdout: string; stderr: string }>

function call(
  toolName: string,
  root: string,
  args: Record<string, unknown>,
  run?: Runner,
  repoRoot?: string,
  scope?: () => readonly string[] | null,
  exec: unknown = {},
) {
  const tools = createEditTools(root, {
    ...(run === undefined ? {} : { run }),
    ...(repoRoot === undefined ? {} : { repoRoot }),
    ...(scope === undefined ? {} : { scope }),
  })
  const tool = tools.find(t => t.name === toolName)
  if (!tool) throw new Error(`没有这个工具：${toolName}`)
  const execute = (tool as unknown as { execute: (a: unknown, e: unknown) => Promise<unknown> })
    .execute
  return execute(args, exec) as Promise<Record<string, unknown>>
}

describe('签约态工具集', () => {
  it('提供七个工具（列目录 + 读取 + 大纲 + 检索 + 写入 + 命令 + 证据）', () => {
    expect(createEditTools(makeRoot()).map(t => t.name)).toEqual([
      'file_read',
      'file_outline',
      'file_search',
      'file_list',
      'file_edit',
      'cmd_run',
      'evidence_attach',
    ])
  })

  it('file_list 默认列仓库根一层，目录在前按名称排序', async () => {
    const root = makeRoot()
    mkdirSync(join(root, 'guides'))
    writeFileSync(join(root, 'guides', 'note.txt'), '# note', 'utf8')
    mkdirSync(join(root, 'src'))

    const r = await call('file_list', root, {})

    expect(r.path).toBe('.')
    expect(r.entries).toEqual([
      { path: 'guides', name: 'guides', type: 'directory' },
      { path: 'src', name: 'src', type: 'directory' },
      { path: 'env.yaml', name: 'env.yaml', type: 'file' },
    ])
    expect(r.truncated).toBe(false)
  })

  it('file_list 的 depth 展开子目录，路径相对仓库根', async () => {
    const root = makeRoot()
    mkdirSync(join(root, 'guides', 'deep'), { recursive: true })
    writeFileSync(join(root, 'guides', 'note.txt'), '# note', 'utf8')
    writeFileSync(join(root, 'guides', 'deep', 'api.txt'), '# api', 'utf8')

    const r = await call('file_list', root, { path: 'guides', depth: 2 })

    expect(r.entries).toEqual([
      { path: 'guides/deep', name: 'deep', type: 'directory' },
      { path: 'guides/note.txt', name: 'note.txt', type: 'file' },
      { path: 'guides/deep/api.txt', name: 'api.txt', type: 'file' },
    ])
  })

  it('file_list 对不存在的路径给可行动错误，不抛裸 ENOENT', async () => {
    const err = await call('file_list', makeRoot(), { path: 'missing' }).then(
      () => null,
      (e: unknown) => e,
    )

    expect(String((err as Error | null)?.message)).toContain('路径不存在：missing')
    expect(String((err as Error | null)?.message)).toContain('file_list')
  })

  it('file_list 拒绝文件路径与越界路径', async () => {
    const root = makeRoot()
    await expect(call('file_list', root, { path: 'env.yaml' })).rejects.toThrow(/只接受目录/)
    await expect(call('file_list', root, { path: '../' })).rejects.toThrow(/越出仓库范围/)
    await expect(call('file_list', root, { path: 'C:/Windows' })).rejects.toThrow(/绝对路径/)
  })

  it('file_list 的 depth 只接受 1 到 3', async () => {
    const root = makeRoot()
    await expect(call('file_list', root, { depth: 0 })).rejects.toThrow(/1 到 3/)
    await expect(call('file_list', root, { depth: 4 })).rejects.toThrow(/1 到 3/)
  })

  it('file_list 超过上限截断并标记', async () => {
    const root = makeRoot()
    for (let index = 0; index < 501; index++) {
      writeFileSync(join(root, `f${String(index).padStart(3, '0')}.txt`), '', 'utf8')
    }

    const r = await call('file_list', root, {}) as { entries: unknown[]; truncated: boolean }

    expect(r.entries).toHaveLength(500)
    expect(r.truncated).toBe(true)
  })

  it('file_edit 写入文件，自动建父目录', async () => {
    const { repo, spec } = makeRepo()
    const r = await call('file_edit', spec, { path: 'src/deep/order.ts', content: 'export {};' }, undefined, repo)

    expect(r.written).toBe(true)
    expect(readFileSync(join(repo, 'src/deep/order.ts'), 'utf8')).toBe('export {};')
  })

  it('repoRoot 与规格根分离：文件落仓库根，证据落规格根', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'lcoder-repo-'))
    dirs.push(repo)
    const spec = join(repo, '.spec')
    mkdirSync(spec, { recursive: true })
    writeFileSync(join(spec, 'env.yaml'), ENV, 'utf8')

    const written = await call('file_edit', spec, { path: 'src/order.ts', content: 'export {};' }, undefined, repo)
    expect(written.written).toBe(true)
    expect(readFileSync(join(repo, 'src/order.ts'), 'utf8')).toBe('export {};')
    expect(existsSync(join(spec, 'src/order.ts'))).toBe(false)

    await call('evidence_attach', spec, { task_id: 'T-01', kind: 'test', content: 'ok' }, undefined, repo)
    const evidence = readFileSync(join(spec, 'evidence/T-01/test.log'), 'utf8')
    expect(evidence.startsWith('# attached_at: ')).toBe(true)
    expect(evidence.endsWith('\n\nok')).toBe(true)
  })

  it('file_edit 拒绝越界路径与绝对路径', async () => {
    const root = makeRoot()
    await expect(call('file_edit', root, { path: '../escape.ts', content: 'x' })).rejects.toThrow(
      /越出仓库范围/,
    )
    await expect(
      call('file_edit', root, { path: 'C:/Windows/evil.ts', content: 'x' }),
    ).rejects.toThrow(/绝对路径/)
    expect(existsSync(join(root, '..', 'escape.ts'))).toBe(false)
  })

  it('任务声明了 allowed_paths 就是硬闸：范围外拒绝，范围内放行', async () => {
    const { repo, spec } = makeRepo()
    const scope = () => ['src/', 'deploy']

    const inside = await call('file_edit', spec, { path: 'src/order.ts', content: 'export {};' }, undefined, repo, scope)
    expect(inside).toMatchObject({ written: true })
    // 前缀不带斜杠也认，且反斜杠路径按同一口径比。
    const deploy = await call('file_edit', spec, { path: 'deploy\\run.cmd', content: 'echo x' }, undefined, repo, scope)
    expect(deploy).toMatchObject({ written: true })

    await expect(call('file_edit', spec, { path: 'notes/a.md', content: 'x' }, undefined, repo, scope))
      .rejects.toThrow(/这条任务的范围只允许改：src\/、deploy。要改 notes\/a\.md/)
    expect(existsSync(join(repo, 'notes', 'a.md'))).toBe(false)
  })

  it('没声明范围就不设限：null 与空数组都放行（现状语义）', async () => {
    const { repo, spec } = makeRepo()

    await expect(call('file_edit', spec, { path: 'anywhere.ts', content: 'x' }, undefined, repo, () => null))
      .resolves.toMatchObject({ written: true })
    await expect(call('file_edit', spec, { path: 'anywhere2.ts', content: 'x' }, undefined, repo, () => []))
      .resolves.toMatchObject({ written: true })
  })

  it('file_read 把 CRLF 归一化成 LF，行号在 Windows 上也稳定', async () => {
    const root = makeRoot()
    mkdirSync(join(root, 'src'), { recursive: true })
    writeFileSync(join(root, 'src/crlf.ts'), '第一行\r\n第二行\r\n第三行', 'utf8')

    const r = await call('file_read', root, { path: 'src/crlf.ts' })

    expect(r.total_lines).toBe(3)
    expect(r.content).toBe('第一行\n第二行\n第三行')
  })

  it('file_read 未传 limit 时默认只返回 2000 行，并给 next_offset 与中文续读提示', async () => {
    const root = makeRoot()
    const lines = Array.from({ length: 2600 }, (_unused, index) => `第 ${String(index + 1)} 行`)
    writeFileSync(join(root, 'long.md'), lines.join('\n'), 'utf8')

    const first = await call('file_read', root, { path: 'long.md' })
    expect(first.total_lines).toBe(2600)
    expect(first.offset).toBe(1)
    expect(String(first.content).split('\n')).toHaveLength(2000)
    expect(first.truncated).toBe(true)
    expect(first.next_offset).toBe(2001)
    expect(String(first.hint)).toContain('文件共 2600 行，本次返回 1–2000 行')
    expect(String(first.hint)).toContain('file_read(offset: 2001)')
    expect(String(first.hint)).toContain('file_outline')
    expect(String(first.hint)).toContain('file_search')

    const second = await call('file_read', root, { path: 'long.md', offset: 2001 })
    expect(second.offset).toBe(2001)
    expect(String(second.content).split('\n')[0]).toBe('第 2001 行')
    expect(second.truncated).toBe(false)
  })

  it('file_read 显式 limit 再大也不越过 128KB，按完整行截断', async () => {
    const root = makeRoot()
    const line = 'a'.repeat(200)
    writeFileSync(join(root, 'wide.txt'), Array.from({ length: 800 }, () => line).join('\n'), 'utf8')

    const r = await call('file_read', root, { path: 'wide.txt', limit: 2000 })
    expect(Buffer.byteLength(String(r.content), 'utf8')).toBeLessThanOrEqual(128 * 1024)
    expect(r.truncated).toBe(true)
    for (const entry of String(r.content).split('\n')) expect(entry).toBe(line)
  })

  it('file_read 的超长单行按 8192 字符截断并标记，不撑爆上下文', async () => {
    const root = makeRoot()
    const line = 'b'.repeat(40 * 1024)
    writeFileSync(join(root, 'huge.txt'), line, 'utf8')

    const r = await call('file_read', root, { path: 'huge.txt' })
    expect(String(r.content)).toBe(`${'b'.repeat(8192)}…[行过长已截断]`)
    expect(r.truncated).toBe(false)
  })

  it('file_outline 返回标题层级、起止行与字数，并跳过围栏代码块里的 #', async () => {
    const root = makeRoot()
    const document = [
      '# 需求',
      '',
      '概述一句。',
      '',
      '```md',
      '# 这不是标题',
      '```',
      '',
      '## 背景与目标',
      '第一段。',
      '',
      '### 子项',
      '细节。',
      '',
      '## 验收标准',
      '- AC-1',
    ].join('\n')
    writeFileSync(join(root, 'guide.md'), document, 'utf8')

    const r = await call('file_outline', root, { path: 'guide.md' })
    expect(r.path).toBe('guide.md')
    expect(r.total_lines).toBe(16)
    expect(r.total_chars).toBe(document.length)
    const sections = r.sections as Array<Record<string, unknown>>
    expect(sections.map(section => [section.level, section.title, section.start_line, section.end_line])).toEqual([
      [1, '需求', 1, 16],
      [2, '背景与目标', 9, 14],
      [3, '子项', 12, 14],
      [2, '验收标准', 15, 16],
    ])
    expect(sections[0]?.chars).toBe(document.length)
    expect(Number(sections[2]?.chars)).toBeGreaterThan(0)
  })

  it('file_outline 与 file_read 同口径拒读敏感文件', async () => {
    const { repo, spec } = makeRepo()
    seed(repo, '.spec/local.yaml', 'token: secret')
    seed(repo, '.env', 'KEY=1')

    await expect(call('file_outline', spec, { path: '.spec/local.yaml' }, undefined, repo)).rejects.toThrow(/一律拒绝/)
    await expect(call('file_outline', spec, { path: '.env' }, undefined, repo)).rejects.toThrow(/一律拒绝/)
  })

  it('file_search 大小写不敏感地返回命中行号、命中行与上下文', async () => {
    const root = makeRoot()
    const document = [
      '# 引言',
      '',
      '当订单金额超过 100 元时，系统应提示。',
      '第二段。',
      'OTHER CASE',
    ].join('\n')
    writeFileSync(join(root, 'guide.md'), document, 'utf8')

    const r = await call('file_search', root, { path: 'guide.md', query: '订单金额' })
    expect(r.path).toBe('guide.md')
    expect(r.total_matches).toBe(1)
    expect(r.truncated).toBe(false)
    const matches = r.matches as Array<Record<string, unknown>>
    expect(matches[0]).toMatchObject({ line: 3, text: '当订单金额超过 100 元时，系统应提示。' })
    expect(String(matches[0]?.context)).toContain('# 引言')
    expect(String(matches[0]?.context)).toContain('第二段。')

    const insensitive = await call('file_search', root, { path: 'guide.md', query: 'other case' })
    expect(insensitive.total_matches).toBe(1)
    expect((insensitive.matches as Array<Record<string, unknown>>)[0]?.line).toBe(5)
  })

  it('file_search 的 max_matches 截断并标记，context_lines 控制上下文范围', async () => {
    const root = makeRoot()
    const lines = Array.from({ length: 10 }, (_unused, index) => `命中 ${String(index + 1)}`)
    writeFileSync(join(root, 'many.txt'), lines.join('\n'), 'utf8')

    const r = await call('file_search', root, {
      path: 'many.txt',
      query: '命中',
      max_matches: 3,
      context_lines: 0,
    })
    expect(r.total_matches).toBe(10)
    expect(r.matches).toHaveLength(3)
    expect(r.truncated).toBe(true)
    expect((r.matches as Array<Record<string, unknown>>)[0]?.context).toBe('命中 1')
  })

  it('file_search 与 file_read 同口径拒读敏感文件', async () => {
    const { repo, spec } = makeRepo()
    seed(repo, '.spec/local.yaml', 'token: secret')
    seed(repo, '.env', 'KEY=1')

    await expect(call('file_search', spec, { path: '.spec/local.yaml', query: 'token' }, undefined, repo))
      .rejects.toThrow(/一律拒绝/)
    await expect(call('file_search', spec, { path: '.env', query: 'KEY' }, undefined, repo))
      .rejects.toThrow(/一律拒绝/)
  })

  it('cmd_run 拒绝未登记的命令，并列出可用命令', async () => {
    await expect(call('cmd_run', makeRoot(), { command_id: 'rm -rf /' })).rejects.toThrow(
      /未登记的命令.*build\(ai-auto\)/s,
    )
  })

  it('cmd_run 不让模型执行 human / ai-confirm 的命令', async () => {
    const root = makeRoot()
    await expect(call('cmd_run', root, { command_id: 'deploy-prod' })).rejects.toThrow(
      /只能由人执行/,
    )
    await expect(call('cmd_run', root, { command_id: 'test' })).rejects.toThrow(/需要人确认/)
  })

  it('cmd_run 对 ai-auto 命令执行并把结果摘要返回', async () => {
    const run = vi.fn().mockResolvedValue({ code: 0, stdout: 'all good', stderr: '' })
    const r = await call('cmd_run', makeRoot(), { command_id: 'build' }, run)

    expect(run).toHaveBeenCalledTimes(1)
    expect(r).toMatchObject({ command_id: 'build', ok: true, code: 0, stdout: 'all good' })
  })

  it('cmd_run 失败时 ok 为 false，不抛错（失败是正常结果）', async () => {
    const run = vi.fn().mockResolvedValue({ code: 2, stdout: '', stderr: 'boom' })
    const r = await call('cmd_run', makeRoot(), { command_id: 'build' }, run)
    expect(r.ok).toBe(false)
    expect(r.code).toBe(2)
  })

  it('evidence_attach 落到 evidence/<task>/<kind>.log 并清洗文件名', async () => {
    const root = makeRoot()
    const r = await call('evidence_attach', root, {
      task_id: 'T-014',
      kind: 'Build Output',
      content: 'ok',
    })

    expect(r.path).toBe('evidence/T-014/build-output.log')
    const log = readFileSync(join(root, 'evidence/T-014/build-output.log'), 'utf8')
    expect(log.startsWith('# attached_at: ')).toBe(true)
    expect(log.endsWith('\n\nok')).toBe(true)
    expect(Buffer.byteLength(log, 'utf8')).toBe(r.bytes)
    expect(safeEvidenceName('../../etc/passwd')).toBe('------etc-passwd')
  })

  it('evidence_attach 的 task_id 非法直接拒绝（join 会吃掉 ../，必须在原始输入上校验）', async () => {
    const err = await call('evidence_attach', makeRoot(), {
      task_id: '../x',
      kind: 'build',
      content: 'x',
    }).then(
      () => null,
      (e: unknown) => e,
    )

    expect(err).not.toBeNull()
    expect(String((err as Error | null)?.message)).toContain('任务编号')
  })

  it('evidence 目录不存在时自动创建', async () => {
    const root = makeRoot()
    mkdirSync(join(root, 'evidence'), { recursive: true })
    const r = await call('evidence_attach', root, { task_id: 'T-01', kind: 'test', content: 'x' })
    const log = readFileSync(join(root, 'evidence/T-01/test.log'), 'utf8')
    expect(r.bytes).toBe(Buffer.byteLength(log, 'utf8'))
    expect(log.endsWith('\n\nx')).toBe(true)
  })

  it('evidence_attach 写入可溯源元数据：挂载时间、会话、命令、退出码与提交短哈希', async () => {
    const root = makeRoot()
    const exec = { agent: { session: { header: { id: 'session-evidence-1' } } } }

    const r = await call('evidence_attach', root, {
      task_id: 'T-01',
      kind: 'build',
      content: 'BUILD OK',
      command_id: 'build',
      exit_code: 0,
      commit: 'abc1234',
    }, undefined, undefined, undefined, exec)

    expect(r.path).toBe('evidence/T-01/build.log')
    expect(r.metadata).toMatchObject({
      session: 'session-evidence-1',
      command_id: 'build',
      exit_code: 0,
      commit: 'abc1234',
    })

    const log = readFileSync(join(root, 'evidence/T-01/build.log'), 'utf8')
    const [header, body] = log.split('\n\n')
    const lines = String(header).split('\n')
    expect(lines[0]).toMatch(/^# attached_at: \d{4}-\d{2}-\d{2}T/)
    expect(lines).toContain('# session: session-evidence-1')
    expect(lines).toContain('# command_id: build')
    expect(lines).toContain('# exit_code: 0')
    expect(lines).toContain('# commit: abc1234')
    expect(body).toBe('BUILD OK')
    expect(r.bytes).toBe(Buffer.byteLength(log, 'utf8'))
  })

  it('evidence_attach 省略可选参数时只写挂载时间，正文仍在原路径', async () => {
    const root = makeRoot()
    const r = await call('evidence_attach', root, { task_id: 'T-01', kind: 'test', content: 'ok' })

    expect(r.path).toBe('evidence/T-01/test.log')
    const metadata = r.metadata as Record<string, unknown>
    expect(Object.keys(metadata)).toEqual(['attached_at'])
    expect(typeof metadata.attached_at).toBe('string')
    const log = readFileSync(join(root, 'evidence/T-01/test.log'), 'utf8')
    expect(log.split('\n\n')[0]).toMatch(/^# attached_at: /)
    expect(log).not.toContain('# exit_code:')
    expect(log).not.toContain('# commit:')
    expect(log).not.toContain('# session:')
  })

  it('evidence_attach 拒绝非零退出码：不写文件，也不覆盖已有证据', async () => {
    const root = makeRoot()
    const target = join(root, 'evidence/T-01/test.log')

    await expect(call('evidence_attach', root, {
      task_id: 'T-01',
      kind: 'test',
      content: 'FAILED',
      exit_code: 1,
    })).rejects.toThrow(/先修绿再挂证据/)
    expect(existsSync(target)).toBe(false)

    await call('evidence_attach', root, { task_id: 'T-01', kind: 'test', content: 'GREEN' })
    const before = readFileSync(target, 'utf8')
    await expect(call('evidence_attach', root, {
      task_id: 'T-01',
      kind: 'test',
      content: 'FAILED',
      exit_code: 2,
    })).rejects.toThrow(/先修绿再挂证据/)
    expect(readFileSync(target, 'utf8')).toBe(before)
  })
})

describe('规格根写入闸', () => {
  const SPEC_FILES: readonly string[] = [
    '.spec/tasks/T-01.yaml',
    '.spec/requirements/REQ-01.md',
    '.spec/contracts/T-01.contract.yaml',
    '.spec/automation.yaml',
    '.spec/roles.yaml',
    '.spec/flow.yaml',
  ]

  it.each(SPEC_FILES)('file_edit 拒绝写 %s', async (relPath) => {
    const { repo, spec } = makeRepo()
    const abs = seed(repo, relPath, 'original')

    await expect(call('file_edit', spec, { path: relPath, content: 'rewritten' }, undefined, repo))
      .rejects.toThrow(/规格库只能通过专用工具修改/)
    expect(readFileSync(abs, 'utf8')).toBe('original')
  })

  it('拒绝 ./ 与 .. 绕行', async () => {
    const { repo, spec } = makeRepo()
    seed(repo, '.spec/tasks/T-01.yaml', 'original')

    for (const path of [
      './.spec/tasks/T-01.yaml',
      'src/../.spec/tasks/T-01.yaml',
      '.spec/./tasks/./T-01.yaml',
    ]) {
      await expect(call('file_edit', spec, { path, content: 'x' }, undefined, repo))
        .rejects.toThrow(/规格库只能通过专用工具修改/)
    }
    expect(readFileSync(join(repo, '.spec/tasks/T-01.yaml'), 'utf8')).toBe('original')
  })

  it.runIf(process.platform === 'win32')('Windows 反斜杠路径同样拒绝', async () => {
    const { repo, spec } = makeRepo()
    seed(repo, '.spec/tasks/T-01.yaml', 'original')

    await expect(call('file_edit', spec, { path: '.spec\\tasks\\T-01.yaml', content: 'x' }, undefined, repo))
      .rejects.toThrow(/规格库只能通过专用工具修改/)
    expect(readFileSync(join(repo, '.spec/tasks/T-01.yaml'), 'utf8')).toBe('original')
  })

  it.runIf(CASE_INSENSITIVE_FS)('大小写变体 .SPEC 同样拒绝', async () => {
    const { repo, spec } = makeRepo()
    seed(repo, '.spec/tasks/T-01.yaml', 'original')

    await expect(call('file_edit', spec, { path: '.SPEC/tasks/T-01.yaml', content: 'x' }, undefined, repo))
      .rejects.toThrow(/规格库只能通过专用工具修改/)
  })

  it.runIf(!CASE_INSENSITIVE_FS)('大小写敏感的平台把 .SPEC 当成另一个目录', async () => {
    const { repo, spec } = makeRepo()

    await expect(call('file_edit', spec, { path: '.SPEC/tasks/T-01.yaml', content: 'x' }, undefined, repo))
      .resolves.toMatchObject({ written: true })
  })

  it('符号链接或目录联接指回规格根同样拒绝', async (ctx) => {
    const { repo, spec } = makeRepo()
    seed(repo, '.spec/tasks/T-01.yaml', 'original')
    try {
      symlinkSync(spec, join(repo, 'speclink'), process.platform === 'win32' ? 'junction' : 'dir')
    } catch {
      ctx.skip()
      return
    }

    await expect(call('file_edit', spec, { path: 'speclink/tasks/T-01.yaml', content: 'x' }, undefined, repo))
      .rejects.toThrow(/规格库只能通过专用工具修改/)
    expect(readFileSync(join(repo, '.spec/tasks/T-01.yaml'), 'utf8')).toBe('original')
  })

  it('新文件按最近的已存在父目录判定：规格根下新建目录也拒绝', async () => {
    const { repo, spec } = makeRepo()

    await expect(call('file_edit', spec, { path: '.spec/tasks/new/T-09.yaml', content: 'x' }, undefined, repo))
      .rejects.toThrow(/规格库只能通过专用工具修改/)
    expect(existsSync(join(repo, '.spec/tasks/new'))).toBe(false)
  })

  it('仓库内其他路径仍可写，规格根内容不动', async () => {
    const { repo, spec } = makeRepo()
    const before = readFileSync(join(spec, 'env.yaml'), 'utf8')

    await call('file_edit', spec, { path: 'src/order.ts', content: 'ok' }, undefined, repo)
    await call('file_edit', spec, { path: '.specx/tasks/T-01.yaml', content: 'ok' }, undefined, repo)

    expect(readFileSync(join(repo, 'src/order.ts'), 'utf8')).toBe('ok')
    expect(existsSync(join(repo, '.specx/tasks/T-01.yaml'))).toBe(true)
    expect(readFileSync(join(spec, 'env.yaml'), 'utf8')).toBe(before)
  })

  it('allowed_paths 放行规格根也不解锁：写入闸先于范围判定', async () => {
    const { repo, spec } = makeRepo()

    await expect(
      call('file_edit', spec, { path: '.spec/tasks/T-01.yaml', content: 'x' }, undefined, repo, () => ['.spec']),
    ).rejects.toThrow(/规格库只能通过专用工具修改/)
  })

  it('没有 repoRoot 时 file_edit 不写规格根自身', async () => {
    const root = makeRoot()

    await expect(call('file_edit', root, { path: 'src/a.ts', content: 'x' }))
      .rejects.toThrow(/规格库只能通过专用工具修改/)
  })
})

describe('file_read 敏感文件', () => {
  it('敏感清单是常量且覆盖规格根凭据与仓库根环境变量', () => {
    expect(SENSITIVE_READ_FILES.spec).toContain('local.yaml')
    expect(SENSITIVE_READ_FILES.repo).toEqual(['.env', '.env.*'])
  })

  it('拒绝规格根 local.yaml 与仓库根 .env / .env.*', async () => {
    const { repo, spec } = makeRepo()
    seed(repo, '.spec/local.yaml', 'token: secret')
    seed(repo, '.env', 'KEY=1')
    seed(repo, '.env.local', 'KEY=2')
    seed(repo, '.env.production', 'KEY=3')

    for (const path of ['.spec/local.yaml', '.env', '.env.local', '.env.production']) {
      await expect(call('file_read', spec, { path }, undefined, repo)).rejects.toThrow(/一律拒绝/)
    }
  })

  it('普通文件与 .spec/env.yaml 照常可读', async () => {
    const { repo, spec } = makeRepo()
    seed(repo, 'src/a.ts', 'export {}')

    const source = await call('file_read', spec, { path: 'src/a.ts' }, undefined, repo)
    expect(source.content).toBe('export {}')

    const env = await call('file_read', spec, { path: '.spec/env.yaml' }, undefined, repo)
    expect(String(env.content)).toContain('commands:')
  })

  it('只拦仓库根：子目录里的 .env 仍可读', async () => {
    const { repo, spec } = makeRepo()
    seed(repo, 'src/.env', 'LOCAL=1')

    const r = await call('file_read', spec, { path: 'src/.env' }, undefined, repo)
    expect(r.content).toBe('LOCAL=1')
  })

  it('大小写变体同样拒绝', async () => {
    const { repo, spec } = makeRepo()
    seed(repo, '.ENV', 'KEY=1')
    seed(repo, '.spec/LOCAL.YAML', 'token: secret')

    await expect(call('file_read', spec, { path: '.ENV' }, undefined, repo)).rejects.toThrow(/一律拒绝/)
    await expect(call('file_read', spec, { path: '.spec/LOCAL.YAML' }, undefined, repo))
      .rejects.toThrow(/一律拒绝/)
  })

  it('指向 .env 的链接同样拒绝', async (ctx) => {
    const { repo, spec } = makeRepo()
    seed(repo, '.env', 'KEY=1')
    mkdirSync(join(repo, 'src'), { recursive: true })
    try {
      symlinkSync(join(repo, '.env'), join(repo, 'src', 'leak.txt'), 'file')
    } catch {
      ctx.skip()
      return
    }

    await expect(call('file_read', spec, { path: 'src/leak.txt' }, undefined, repo)).rejects.toThrow(/一律拒绝/)
  })
})
