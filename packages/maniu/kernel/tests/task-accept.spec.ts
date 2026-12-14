import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { createTaskAcceptCommand } from '../src/commands/task-accept.js'
import { loadTask } from '../src/kernel/task-store.js'
import { transitionLogPath } from '../src/kernel/transition-log.js'

const temps: string[] = []

function makeSpecWorkspace(): { readonly repoRoot: string; readonly specRoot: string } {
  const repoRoot = mkdtempSync(join(tmpdir(), 'lcoder-task-accept-'))
  temps.push(repoRoot)
  const specRoot = join(repoRoot, '.spec')
  mkdirSync(join(specRoot, 'tasks'), { recursive: true })
  mkdirSync(join(specRoot, 'spec'), { recursive: true })
  mkdirSync(join(specRoot, 'contracts'), { recursive: true })
  mkdirSync(join(specRoot, 'deliverables'), { recursive: true })
  mkdirSync(join(repoRoot, 'src'), { recursive: true })
  writeFileSync(join(repoRoot, 'src', 'impl.ts'), 'export function runAcceptTarget(): boolean { return true }\n', 'utf8')
  writeFileSync(
    join(specRoot, 'env.yaml'),
    'repo:\n  url: https://example.com/repo.git\n  branch: main\n  push_mode: branch\ncommands: []\n',
    'utf8',
  )
  writeFileSync(
    join(specRoot, 'spec', 'rules.yaml'),
    [
      'rules:',
      '  - id: R-01',
      '    module: core',
      '    kind: rule',
      '    text: 目标规则必须有代码落点',
      '    source:',
      '      doc: docs/prd-and-design.md',
      '    status: confirmed',
      '    found_at:',
      '      - file: src/impl.ts',
      '        symbol: runAcceptTarget',
      '    acceptance: []',
      '    blocks: []',
      '  - id: R-99',
      '    module: other',
      '    kind: rule',
      '    text: 无关任务规则即使无落点也不应阻断本任务验收',
      '    source:',
      '      doc: docs/prd-and-design.md',
      '    status: confirmed',
      '    found_at: []',
      '    acceptance: []',
      '    blocks: []',
      '',
    ].join('\n'),
    'utf8',
  )
  return { repoRoot, specRoot }
}

function writeTaskYaml(specRoot: string, id: string, overrides: Record<string, unknown> = {}): void {
  const state = typeof overrides.state === 'string' ? overrides.state : 'verifying'
  const grade = typeof overrides.grade === 'string' ? overrides.grade : 'B'
  const rules = Array.isArray(overrides.rules) ? overrides.rules : ['R-01']
  const evidenceRequired = Array.isArray(overrides.evidence_required) ? overrides.evidence_required : ['test']
  const scope = overrides.scope ?? { allowed_paths: ['src/**'], irreversible: [] }
  const yaml = [
    `id: ${id}`,
    `title: 验收任务 ${id}`,
    'description: 验证真人验收命令',
    `grade: ${grade}`,
    `state: ${state}`,
    'rules:',
    ...rules.map(r => `  - ${String(r)}`),
    'scope:',
    `  allowed_paths: ${JSON.stringify((scope as { allowed_paths: string[] }).allowed_paths)}`,
    `  irreversible: ${JSON.stringify((scope as { irreversible: string[] }).irreversible)}`,
    `evidence_required: ${JSON.stringify(evidenceRequired)}`,
    'depends_on: []',
    'opened_at: "2026-11-26T00:00:00.000Z"',
    'closed_at: null',
    '',
  ].join('\n')
  writeFileSync(join(specRoot, 'tasks', `${id}.yaml`), yaml, 'utf8')
}

function writeEvidence(specRoot: string, taskId: string, name: string, content: string): void {
  const dir = join(specRoot, 'evidence', taskId)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, `${name}.log`), content, 'utf8')
}

afterEach(() => {
  while (temps.length > 0) {
    const dir = temps.pop()
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true })
  }
})

describe('/task_accept 真人验收命令', () => {
  it('检查全部通过时将 verifying 转为 closed 并记录 human 留痕与备注', () => {
    const { specRoot } = makeSpecWorkspace()
    writeTaskYaml(specRoot, 'T-01', { rules: ['R-01'], evidence_required: ['test'] })
    writeEvidence(specRoot, 'T-01', 'test', 'ok')

    const cmd = createTaskAcceptCommand(() => specRoot, () => '2026-11-26T08:00:00.000Z')
    const result = cmd.handler({ rawInput: 'T-01 页面核对无误' })

    expect(result.kind).toBe('success')
    const updated = loadTask(specRoot, 'T-01')
    expect(updated.state).toBe('closed')
    expect(updated.closed_at).toBe('2026-11-26T08:00:00.000Z')

    const logLines = readFileSync(transitionLogPath(specRoot, 'T-01'), 'utf8').trim().split('\n')
    expect(logLines).toHaveLength(1)
    expect(JSON.parse(logLines[0] ?? '{}')).toEqual({
      task_id: 'T-01',
      from: 'verifying',
      to: 'closed',
      at: '2026-11-26T08:00:00.000Z',
      trigger: 'task_accept',
      actor: 'human',
      reason: '页面核对无误',
    })
  })

  it('非 verifying 状态拒绝并给出下一步命令提示', () => {
    const { specRoot } = makeSpecWorkspace()
    writeTaskYaml(specRoot, 'T-02', { state: 'implementing' })

    const cmd = createTaskAcceptCommand(() => specRoot)
    const result = cmd.handler({ rawInput: 'T-02' })

    expect(result.kind).toBe('error')
    expect(result.text).toContain('/task_submit')
    expect(loadTask(specRoot, 'T-02').state).toBe('implementing')
  })

  it('缺证据（P4）、未签不可逆项（P3）、本任务规则无落点（P1）或 A 级缺交付索引（D1）时拒绝收口且状态不变', () => {
    const { specRoot } = makeSpecWorkspace()
    writeTaskYaml(specRoot, 'T-03', {
      grade: 'A',
      rules: ['R-99'],
      evidence_required: ['test'],
      scope: { allowed_paths: ['src/**'], irreversible: ['db.schema'] },
    })

    const cmd = createTaskAcceptCommand(() => specRoot)
    const result = cmd.handler({ rawInput: 'T-03' })

    expect(result.kind).toBe('error')
    expect(result.text).toContain('[P1]')
    expect(result.text).toContain('[P3]')
    expect(result.text).toContain('[P4]')
    expect(result.text).toContain('[D1]')
    expect(loadTask(specRoot, 'T-03').state).toBe('verifying')
  })

  it('验收备注超过 500 字时拒绝执行', () => {
    const { specRoot } = makeSpecWorkspace()
    writeTaskYaml(specRoot, 'T-04')
    const cmd = createTaskAcceptCommand(() => specRoot)
    const result = cmd.handler({ rawInput: `T-04 ${'a'.repeat(501)}` })
    expect(result.kind).toBe('error')
    expect(result.text).toContain('500')
  })
})
