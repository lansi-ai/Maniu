import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterAll, describe, expect, it } from 'vitest'

import { createTaskTools } from '../src/tools/task-tools.js'
import { saveDeliverable } from '../src/kernel/deliverable-store.js'
import { contractHash, saveContract } from '../src/kernel/contract.js'
import { saveRequirement } from '../src/kernel/requirement-store.js'
import { Contract, Requirement } from '../src/schema/spec.js'
import type { RequirementState } from '../src/schema/spec.js'
import { Deliverable } from '../src/schema/deliverable.js'

const dirs: string[] = []
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})

/** 写一份已由人签署的契约；签名里的哈希按正文复算，与 P3 校验同源。 */
function writeHumanContract(spec: string, body: Record<string, unknown>): void {
  const contract = Contract.parse(body)
  saveContract(spec, Contract.parse({
    ...contract,
    sig: { by: 'human', at: '2026-11-02T15:00:00+08:00', hash: contractHash(contract) },
  }))
}

// 相对测试文件定位，避免依赖运行时的 cwd
const DEMO = fileURLToPath(new URL('../fixtures/demo', import.meta.url))

/** 把 fixture 复制到临时目录，避免测试改动污染仓库里的 demo。 */
function makeRepo(): { spec: string; repo: string } {
  const repo = mkdtempSync(join(tmpdir(), 'lcoder-task-tools-'))
  dirs.push(repo)
  cpSync(DEMO, repo, { recursive: true })
  return { repo, spec: join(repo, '.spec') }
}

function call(specRoot: string, toolName: string, args: Record<string, unknown>, exec: unknown = {}) {
  const tool = createTaskTools(specRoot).find(t => t.name === toolName)
  if (!tool) throw new Error(`没有这个工具：${toolName}`)
  const execute = (tool as unknown as { execute: (a: unknown, e: unknown) => Promise<unknown> })
    .execute
  return execute(args, exec) as Promise<Record<string, unknown>>
}

function setState(repo: string, state: string) {
  const path = join(repo, '.spec', 'tasks', 'T-01.yaml')
  const text = readFileSync(path, 'utf8').replace(/^state: .*$/m, `state: ${state}`)
  writeFileSync(path, text, 'utf8')
}

/** 改写任务声明的规格条目；用于验证 P1 只检查本任务范围。 */
function setTaskRules(repo: string, rules: string) {
  const path = join(repo, '.spec', 'tasks', 'T-01.yaml')
  const text = readFileSync(path, 'utf8').replace(/^rules: .*$/m, `rules: ${rules}`)
  writeFileSync(path, text, 'utf8')
}

/** 只有产品文档、还没有 `.spec` 的仓库：立项流程的起点。 */
function makeUnscopedRepo(): string {
  const repo = mkdtempSync(join(tmpdir(), 'lcoder-unscoped-'))
  dirs.push(repo)
  mkdirSync(join(repo, 'docs'), { recursive: true })
  writeFileSync(join(repo, 'docs', 'prd.md'), '# 产品文档\n佣金下限要可配置\n', 'utf8')
  return repo
}

/** 写入已定稿需求；`task_draft` 的回指要求需求已存在且已定稿。 */
function writeRequirements(spec: string, ids: readonly string[], state: RequirementState = 'confirmed'): void {
  for (const id of ids) {
    saveRequirement(spec, Requirement.parse({
      id,
      title: id,
      state,
      opened_at: '2026-11-12T09:00:00+08:00',
    }))
  }
}

/** 写一条最小方案；`task_draft` 的 proposal 回指会解析它。 */
function writeProposal(spec: string, id: string): void {
  mkdirSync(join(spec, 'proposals'), { recursive: true })
  writeFileSync(join(spec, 'proposals', `${id}.yaml`), [
    `id: ${id}`,
    'title: 方案',
    'problem: 现状有缺口',
    'options:',
    '  - name: 做法一',
    '    summary: 这么做',
    '    cost: 一天',
    'recommendation: 做法一',
    'decision: draft',
    'decided_at: null',
    'opened_at: 2026-11-12T09:00:00+08:00',
    '',
  ].join('\n'), 'utf8')
}

describe('任务工具', () => {
  it('提供 task_read、task_draft 与 task_close', () => {
    expect(createTaskTools(makeRepo().spec).map(t => t.name)).toEqual([
      'task_read',
      'task_draft',
      'task_close',
    ])
  })

  it('task_read 不传 id 时列出摘要，传 id 时给详情', async () => {
    const { spec } = makeRepo()

    const all = await call(spec, 'task_read', {})
    expect((all.tasks as { id: string }[]).map(t => t.id)).toEqual(['T-01'])

    const one = await call(spec, 'task_read', { task_id: 'T-01' })
    expect(one).toMatchObject({ id: 'T-01', state: 'drafting', rules: ['R-02'] })
  })

  it.each([
    ['drafting', '先起草契约'],
    ['contracted', '先开始实施'],
    ['implementing', '先提交验收'],
    ['closed', '已经收口'],
  ] as const)('%s 状态申请收口 → 拒绝并说明下一步，状态与留痕不动', async (state, hint) => {
    const { repo, spec } = makeRepo()
    setState(repo, state)

    await expect(call(spec, 'task_close', { task_id: 'T-01' })).rejects.toThrow(
      new RegExp(`当前处于「${state}」，不能申请收口.*${hint}`),
    )

    expect((await call(spec, 'task_read', { task_id: 'T-01' })).state).toBe(state)
    expect(existsSync(join(spec, 'evidence', 'T-01', 'transitions', 'transitions.jsonl'))).toBe(false)
  })

  it('verifying 但缺证据 → 返回违规清单，状态不变', async () => {
    const { repo, spec } = makeRepo()
    setState(repo, 'verifying')

    const r = await call(spec, 'task_close', { task_id: 'T-01' })

    expect(r.ok).toBe(false)
    expect(r.state).toBe('verifying')
    const details = (r.violations as { checker: string; detail: string }[]).map(v => v.detail)
    expect(details.join(' ')).toContain('build')
    expect(details.join(' ')).toContain('test')

    // 状态确实没被改动
    const again = await call(spec, 'task_read', { task_id: 'T-01' })
    expect(again.state).toBe('verifying')
  })

  it('本任务声明的规则断落点 → 被 P1 拦下', async () => {
    const { repo, spec } = makeRepo()
    setState(repo, 'verifying')
    setTaskRules(repo, '[R-01]')
    writeFileSync(join(repo, 'src', 'price.ts'), 'export const nothing = 1;', 'utf8')
    mkdirSync(join(spec, 'evidence', 'T-01'), { recursive: true })
    writeFileSync(join(spec, 'evidence', 'T-01', 'build.log'), 'ok', 'utf8')
    writeFileSync(join(spec, 'evidence', 'T-01', 'test.log'), 'ok', 'utf8')

    const r = await call(spec, 'task_close', { task_id: 'T-01' })
    expect(r.ok).toBe(false)
    const violations = r.violations as { checker: string; subject: string }[]
    expect(violations.filter(v => v.checker === 'P1').map(v => v.subject)).toEqual(['R-01'])
  })

  it('库内其它 confirmed 条目断落点但不在本任务规则里 → 本任务可收口', async () => {
    const { repo, spec } = makeRepo()
    setState(repo, 'verifying')
    // R-01 是 confirmed 且落点失效，但 T-01 只声明 R-02（draft），不在本任务 P1 范围。
    writeFileSync(join(repo, 'src', 'price.ts'), 'export const nothing = 1;', 'utf8')
    mkdirSync(join(spec, 'evidence', 'T-01'), { recursive: true })
    writeFileSync(join(spec, 'evidence', 'T-01', 'build.log'), 'ok', 'utf8')
    writeFileSync(join(spec, 'evidence', 'T-01', 'test.log'), 'ok', 'utf8')
    writeHumanContract(spec, {
      id: 'T-01',
      change: ['R-02 下限改为可配置'],
      not_change: [],
      acceptance: ['费率为 0 时不生成结算记录'],
      affected_tests: [],
      fail_if: [],
    })

    const r = await call(spec, 'task_close', { task_id: 'T-01' })
    expect(r.ok).toBe(true)
    expect(r.state).toBe('closed')
  })

  it('签完又改正文 → 收口被 P3 拦下，签名作废', async () => {
    const { repo, spec } = makeRepo()
    setState(repo, 'verifying')
    mkdirSync(join(spec, 'evidence', 'T-01'), { recursive: true })
    writeFileSync(join(spec, 'evidence', 'T-01', 'build.log'), 'ok', 'utf8')
    writeFileSync(join(spec, 'evidence', 'T-01', 'test.log'), 'ok', 'utf8')

    // 先按这一版正文签一次，再把正文改掉：签名里的哈希成了旧版的。
    const signed = Contract.parse({ id: 'T-01', change: ['原方案'], acceptance: ['单测'] })
    const sig = { by: 'human', at: '2026-11-02T15:00:00+08:00', hash: contractHash(signed) }
    saveContract(spec, Contract.parse({ ...signed, sig }))
    saveContract(spec, Contract.parse({ id: 'T-01', change: ['原方案', '签后又加了一条'], acceptance: ['单测'], sig }))

    const r = await call(spec, 'task_close', { task_id: 'T-01' })
    expect(r.ok).toBe(false)
    expect(r.state).toBe('verifying')
    const p3 = (r.violations as { checker: string; detail: string }[]).filter(v => v.checker === 'P3')
    expect(p3.map(v => v.detail).join(' ')).toContain('签署后正文被改过')
  })

  it('全部条件满足 → 收口成功并落盘为 closed', async () => {
    const { repo, spec } = makeRepo()
    setState(repo, 'verifying')
    mkdirSync(join(spec, 'evidence', 'T-01'), { recursive: true })
    writeFileSync(join(spec, 'evidence', 'T-01', 'build.log'), 'ok', 'utf8')
    writeFileSync(join(spec, 'evidence', 'T-01', 'test.log'), 'ok', 'utf8')
    // 触及不可逆项，必须有人签的契约
    writeHumanContract(spec, {
      id: 'T-01',
      change: ['R-02 下限改为可配置'],
      not_change: [],
      acceptance: ['费率为 0 时不生成结算记录'],
      affected_tests: [],
      fail_if: [],
    })

    const r = await call(spec, 'task_close', { task_id: 'T-01' })
    expect(r.ok).toBe(true)
    expect(r.state).toBe('closed')
    expect(r.transition_log).toMatchObject({ written: true })

    const logged = readFileSync(join(spec, 'evidence', 'T-01', 'transitions', 'transitions.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map(line => JSON.parse(line) as Record<string, unknown>)
    expect(logged).toEqual([expect.objectContaining({
      task_id: 'T-01',
      from: 'verifying',
      to: 'closed',
      trigger: 'task_close',
      actor: 'model',
    })])

    const back = await call(spec, 'task_read', { task_id: 'T-01' })
    expect(back.state).toBe('closed')

    const onDisk = readFileSync(join(spec, 'tasks', 'T-01.yaml'), 'utf8')
    expect(onDisk).toContain('state: closed')
  })

  it('收口留痕记录发起会话；旧记录没有 session_id 仍可读', async () => {
    const { repo, spec } = makeRepo()
    setState(repo, 'verifying')
    mkdirSync(join(spec, 'evidence', 'T-01'), { recursive: true })
    writeFileSync(join(spec, 'evidence', 'T-01', 'build.log'), 'ok', 'utf8')
    writeFileSync(join(spec, 'evidence', 'T-01', 'test.log'), 'ok', 'utf8')
    writeHumanContract(spec, {
      id: 'T-01',
      change: ['R-02 下限改为可配置'],
      not_change: [],
      acceptance: ['费率为 0 时不生成结算记录'],
      affected_tests: [],
      fail_if: [],
    })
    // 旧版留痕：没有 session_id 字段；新写入不应让它变得不可读。
    const logPath = join(spec, 'evidence', 'T-01', 'transitions', 'transitions.jsonl')
    mkdirSync(dirname(logPath), { recursive: true })
    writeFileSync(logPath, `${JSON.stringify({
      task_id: 'T-01',
      from: 'contracted',
      to: 'verifying',
      at: '2026-11-20T09:00:00+08:00',
      trigger: 'task_submit',
      actor: 'human',
    })}\n`, 'utf8')

    const r = await call(
      spec,
      'task_close',
      { task_id: 'T-01' },
      { agent: { session: { header: { id: 'session-close-1' } } } },
    )
    expect(r).toMatchObject({ ok: true, state: 'closed', transition_log: { written: true } })

    const records = readFileSync(logPath, 'utf8')
      .trim()
      .split('\n')
      .map(line => JSON.parse(line) as Record<string, unknown>)
    expect(records).toHaveLength(2)
    expect(records[0]).toMatchObject({ trigger: 'task_submit', actor: 'human' })
    expect(records[0]).not.toHaveProperty('session_id')
    expect(records[1]).toMatchObject({
      trigger: 'task_close',
      actor: 'model',
      session_id: 'session-close-1',
    })
  })

  it('触及不可逆项但没有契约 → P3 拦下', async () => {
    const { repo, spec } = makeRepo()
    setState(repo, 'verifying')
    mkdirSync(join(spec, 'evidence', 'T-01'), { recursive: true })
    writeFileSync(join(spec, 'evidence', 'T-01', 'build.log'), 'ok', 'utf8')
    writeFileSync(join(spec, 'evidence', 'T-01', 'test.log'), 'ok', 'utf8')

    const r = await call(spec, 'task_close', { task_id: 'T-01' })
    const checkers = (r.violations as { checker: string }[]).map(v => v.checker)
    expect(checkers).toContain('P3')
  })

  it('契约由 agent 签署也算不过', async () => {
    const { repo, spec } = makeRepo()
    setState(repo, 'verifying')
    mkdirSync(join(spec, 'evidence', 'T-01'), { recursive: true })
    writeFileSync(join(spec, 'evidence', 'T-01', 'build.log'), 'ok', 'utf8')
    writeFileSync(join(spec, 'evidence', 'T-01', 'test.log'), 'ok', 'utf8')
    mkdirSync(dirname(join(spec, 'contracts', 'T-01.contract.yaml')), { recursive: true })
    writeFileSync(
      join(spec, 'contracts', 'T-01.contract.yaml'),
      [
        'id: T-01',
        'change: [x]',
        'acceptance: [y]',
        'sig:',
        '  by: agent',
        '  at: 2026-11-02T15:00:00+08:00',
        '  hash: sha256:x',
        '  actor: maniu-flow',
        '  authorization:',
        '    policy: automation.yaml',
        '    hash: sha256:策略',
        '    at: 2026-11-02T14:00:00+08:00',
        '',
      ].join('\n'),
      'utf8',
    )

    const r = await call(spec, 'task_close', { task_id: 'T-01' })
    expect(r.ok).toBe(false)
    const details = (r.violations as { detail: string }[]).map(v => v.detail).join(' ')
    expect(details).toContain('agent')
  })
})

describe('task_draft 立项', () => {
  it('没有 .spec 的仓库也能建第一个任务，状态与时间戳由代码写定', async () => {
    const repo = makeUnscopedRepo()
    const spec = join(repo, '.spec')

    const r = await call(spec, 'task_draft', { title: '佣金下限可配置', grade: 'b' })
    expect(r).toMatchObject({ task_id: 'T-01', state: 'drafting', grade: 'B', created: true })

    const onDisk = readFileSync(join(spec, 'tasks', 'T-01.yaml'), 'utf8')
    expect(onDisk).toContain('state: drafting')
    expect(onDisk).toContain('opened_at:')
    expect(onDisk).toContain('closed_at: null')
  })

  it('同标题重复立项 → 返回既有任务，不覆盖已有文件', async () => {
    const repo = makeUnscopedRepo()
    const spec = join(repo, '.spec')
    await call(spec, 'task_draft', { title: '  佣金下限 可配置 ', grade: 'A' })

    const path = join(spec, 'tasks', 'T-01.yaml')
    const before = readFileSync(path, 'utf8')
    const again = await call(spec, 'task_draft', { title: '佣金下限可配置', grade: 'C' })

    expect(again).toMatchObject({ task_id: 'T-01', state: 'drafting', grade: 'A', created: false })
    expect(String(again.note)).toContain('无回指的任务之间')
    expect(readFileSync(path, 'utf8')).toBe(before)
  })

  it('不同需求下的同名任务各自创建，同需求同名返回既有任务', async () => {
    const { spec } = makeRepo()
    writeRequirements(spec, ['REQ-01', 'REQ-02'])

    const first = await call(spec, 'task_draft', {
      title: '同名需求项',
      grade: 'B',
      requirement: 'REQ-01',
    })
    expect(first).toMatchObject({ requirement: 'REQ-01', created: true })

    const second = await call(spec, 'task_draft', {
      title: '同名需求项',
      grade: 'B',
      requirement: 'REQ-02',
    })
    expect(second.created).toBe(true)
    expect(second.task_id).not.toBe(first.task_id)
    expect(second).toMatchObject({ requirement: 'REQ-02' })

    const again = await call(spec, 'task_draft', {
      title: '同名需求项',
      grade: 'B',
      requirement: 'REQ-01',
    })
    expect(again).toMatchObject({ task_id: first.task_id, requirement: 'REQ-01', created: false })
    expect(String(again.note)).toContain('需求 REQ-01 内')
  })

  it('回指未定稿、已关闭或已上线的需求 → 拒绝并提示先定稿', async () => {
    const { spec } = makeRepo()
    writeRequirements(spec, ['REQ-01'], 'draft')
    await expect(call(spec, 'task_draft', { title: '起草态不挂任务', grade: 'B', requirement: 'REQ-01' }))
      .rejects.toThrow(/起草态.*先完成需求评审并.*定稿/)

    writeRequirements(spec, ['REQ-02'], 'closed')
    await expect(call(spec, 'task_draft', { title: '已关闭不挂任务', grade: 'B', requirement: 'REQ-02' }))
      .rejects.toThrow(/已关闭.*不能再挂新任务/)

    writeRequirements(spec, ['REQ-03'], 'released')
    await expect(call(spec, 'task_draft', { title: '已上线不挂任务', grade: 'B', requirement: 'REQ-03' }))
      .rejects.toThrow(/已上线归档.*基于该版本新建需求/)

    expect(existsSync(join(spec, 'tasks', 'T-02.yaml'))).toBe(false)
  })

  it('回指已定稿的需求可以建任务；update_draft 未更换需求时保持兼容', async () => {
    const { spec } = makeRepo()
    writeRequirements(spec, ['REQ-01'])
    const created = await call(spec, 'task_draft', {
      title: '定稿需求任务',
      grade: 'B',
      requirement: 'REQ-01',
    })
    expect(created).toMatchObject({ requirement: 'REQ-01', created: true })

    // 回指需求在任务起草后失去定稿态时，原地更新且不更换需求仍可保存。
    writeRequirements(spec, ['REQ-01'], 'draft')
    const updated = await call(spec, 'task_draft', {
      task_id: created.task_id,
      update_draft: true,
      title: '原地改名',
      grade: 'B',
      requirement: 'REQ-01',
    })
    expect(updated).toMatchObject({ task_id: created.task_id, requirement: 'REQ-01' })

    // 更换到起草态需求仍被拒绝。
    writeRequirements(spec, ['REQ-02'], 'draft')
    await expect(call(spec, 'task_draft', {
      task_id: created.task_id,
      update_draft: true,
      title: '改挂起草态',
      grade: 'B',
      requirement: 'REQ-02',
    })).rejects.toThrow(/起草态/)
  })

  it('同一方案下的同名任务返回既有任务，回执写明方案范围', async () => {
    const { spec } = makeRepo()
    writeProposal(spec, 'P-01')

    const first = await call(spec, 'task_draft', {
      title: '方案同名项',
      grade: 'B',
      proposal: 'P-01',
    })
    const again = await call(spec, 'task_draft', {
      title: '方案同名项',
      grade: 'B',
      proposal: 'P-01',
    })

    expect(again).toMatchObject({ task_id: first.task_id, proposal: 'P-01', created: false })
    expect(String(again.note)).toContain('方案 P-01 内')
  })

  it('回指需求的任务与无回指的同名任务互不去重', async () => {
    const { spec } = makeRepo()
    writeRequirements(spec, ['REQ-01'])

    const unscoped = await call(spec, 'task_draft', { title: '同名需求项', grade: 'B' })
    const scoped = await call(spec, 'task_draft', {
      title: '同名需求项',
      grade: 'B',
      requirement: 'REQ-01',
    })

    expect(scoped.created).toBe(true)
    expect(scoped.task_id).not.toBe(unscoped.task_id)
  })

  it('编号取现有 T- 序号的最大值之后，其它前缀不挤号', async () => {
    const { spec } = makeRepo()
    const r = await call(spec, 'task_draft', { title: '结算记录支持导出', grade: 'B' })
    expect(r.task_id).toBe('T-02')
  })

  it('显式编号已被占用 → 报出被谁占用', async () => {
    const { spec } = makeRepo()
    await expect(call(spec, 'task_draft', { task_id: 'T-01', title: '另起一桩', grade: 'C' })).rejects.toThrow(
      /T-01 已被「/,
    )
  })

  it('update_draft=true 时原地更新 drafting 任务并保留 opened_at 与 role，非 drafting 拒绝', async () => {
    const { spec } = makeRepo()
    const created = await call(spec, 'task_draft', {
      title: '待调整任务',
      description: '初始描述',
      grade: 'B',
      track: 'api',
    })
    const beforeYaml = readFileSync(join(spec, 'tasks', `${created.task_id}.yaml`), 'utf8')
    const openedMatch = beforeYaml.match(/^opened_at:\s*(.+)$/m)
    const updated = await call(spec, 'task_draft', {
      task_id: created.task_id,
      update_draft: true,
      title: '调整后的任务标题',
      description: '更新后的描述',
      grade: 'A',
      track: 'h5',
    })
    expect(updated).toMatchObject({
      task_id: created.task_id,
      created: false,
      grade: 'A',
      track: 'h5',
      description: '更新后的描述',
    })
    const afterYaml = readFileSync(join(spec, 'tasks', `${created.task_id}.yaml`), 'utf8')
    expect(afterYaml).toContain('title: 调整后的任务标题')
    if (openedMatch?.[1]) {
      expect(afterYaml).toContain(`opened_at: ${openedMatch[1]}`)
    }

    writeFileSync(join(spec, 'tasks', 'T-09.yaml'), [
      'id: T-09', 'title: 已进入开发', 'grade: B', 'state: contracted', 'rules: []',
      'scope:', '  irreversible: []', '  allowed_paths: []', 'evidence_required: []',
      'opened_at: 2026-11-02T15:00:00+08:00', 'closed_at: null', '',
    ].join('\n'), 'utf8')

    await expect(
      call(spec, 'task_draft', { task_id: 'T-09', update_draft: true, title: '改不动', grade: 'B' }),
    ).rejects.toThrow(/只有待确认（drafting）状态的任务允许更新/)
  })

  it('非法编号、空标题、越界分级一律拒绝', async () => {
    const { spec } = makeRepo()
    await expect(call(spec, 'task_draft', { task_id: 't1', title: 'x', grade: 'A' })).rejects.toThrow(/非法的任务编号/)
    await expect(call(spec, 'task_draft', { title: '   ', grade: 'A' })).rejects.toThrow(/非空的 title/)
    await expect(call(spec, 'task_draft', { title: 'x', grade: 'D' })).rejects.toThrow(/grade 只能是 A、B、C/)
  })

  it('rules 只能是规格里真实存在的编号；其余字段按声明落盘', async () => {
    const { spec } = makeRepo()
    await expect(
      call(spec, 'task_draft', { title: '结算下限调整', grade: 'B', rules: ['R-99'] }),
    ).rejects.toThrow(/不存在的编号：R-99/)

    const ok = await call(spec, 'task_draft', {
      title: '自营订单佣金为 0',
      grade: 'B',
      rules: ['R-02'],
      allowed_paths: ['src/'],
      irreversible: ['settlement_formula'],
      evidence_required: ['build'],
    })
    expect(ok).toMatchObject({ rules: ['R-02'], created: true })

    const loaded = await call(spec, 'task_read', { task_id: ok.task_id })
    expect(loaded).toMatchObject({
      grade: 'B',
      rules: ['R-02'],
      evidence_required: ['build'],
      scope: { irreversible: ['settlement_formula'], allowed_paths: ['src/'] },
    })
  })

  it('还没有规格库时 rules 只能留空', async () => {
    const repo = makeUnscopedRepo()
    await expect(
      call(join(repo, '.spec'), 'task_draft', { title: 'x', grade: 'B', rules: ['R-01'] }),
    ).rejects.toThrow(/rules 只能留空/)
  })

  it('有规格库但还没有条目时，报出可用编号为空', async () => {
    const repo = makeUnscopedRepo()
    const spec = join(repo, '.spec')
    mkdirSync(join(spec, 'tasks'), { recursive: true })
    writeFileSync(join(spec, 'tasks', 'T-01.yaml'), [
      'id: T-01', 'title: 已有任务', 'grade: C', 'state: drafting', 'rules: []',
      'scope:', '  irreversible: []', '  allowed_paths: []', 'evidence_required: []',
      'opened_at: 2026-11-02T15:00:00+08:00', 'closed_at: null', '',
    ].join('\n'), 'utf8')

    await expect(
      call(spec, 'task_draft', { title: '引用不存在的条目', grade: 'B', rules: ['R-01'] }),
    ).rejects.toThrow(/可用编号：（规格库还没有条目）/)
  })

  it('task_draft 写入描述、分类、变更类型与附件，并能读回', async () => {
    const { spec } = makeRepo()
    const r = await call(spec, 'task_draft', {
      title: '自营订单佣金为 0',
      grade: 'B',
      description: '自营商品按 0% 抽佣。\n结算记录要能看出这是自营免佣。',
      category: 'data',
      change_type: 'feature',
      attachments: ['attachments/T-02/shot.png'],
    })
    expect(r).toMatchObject({
      description: '自营商品按 0% 抽佣。\n结算记录要能看出这是自营免佣。',
      category: 'data',
      change_type: 'feature',
      attachments: ['attachments/T-02/shot.png'],
    })

    const loaded = await call(spec, 'task_read', { task_id: r.task_id })
    expect(loaded).toMatchObject({
      description: '自营商品按 0% 抽佣。\n结算记录要能看出这是自营免佣。',
      category: 'data',
      change_type: 'feature',
      attachments: ['attachments/T-02/shot.png'],
    })
    expect(readFileSync(join(spec, 'tasks', `${String(r.task_id)}.yaml`), 'utf8')).toContain('change_type: feature')
  })

  it('旧任务不填四项时读回空描述与空附件，分类省略', async () => {
    const { spec } = makeRepo()
    const r = await call(spec, 'task_draft', { title: '只写标题', grade: 'C' })
    expect(r).toMatchObject({ description: '', attachments: [] })
    expect(r.category).toBeUndefined()
    expect(r.change_type).toBeUndefined()
  })

  it('内置轨与项目追加轨都能落盘；重复立项、列表与详情都带轨', async () => {
    const { spec } = makeRepo()
    writeFileSync(join(spec, 'project.yaml'), [
      'kind: web',
      'repo:',
      '  url: https://example.invalid/r.git',
      '  branch: main',
      'tracks:',
      '  - id: payment',
      '    name: 支付端',
      '',
    ].join('\n'), 'utf8')

    const builtin = await call(spec, 'task_draft', { title: '前端表单', grade: 'B', track: 'h5' })
    expect(builtin).toMatchObject({ track: 'h5', created: true })

    const custom = await call(spec, 'task_draft', { title: '支付回调', grade: 'B', track: 'payment' })
    expect(custom).toMatchObject({ track: 'payment', created: true })
    expect(readFileSync(join(spec, 'tasks', `${String(custom.task_id)}.yaml`), 'utf8')).toContain('track: payment')

    const again = await call(spec, 'task_draft', { title: '支付回调', grade: 'B' })
    expect(again).toMatchObject({ created: false, track: 'payment' })

    const list = await call(spec, 'task_read', {})
    expect((list.tasks as { id: string; track?: string }[]).map(task => [task.id, task.track]))
      .toContainEqual([custom.task_id, 'payment'])

    const detail = await call(spec, 'task_read', { task_id: custom.task_id })
    expect(detail).toMatchObject({ track: 'payment' })
  })

  it('未知轨被拒，并列出内置轨与项目追加轨', async () => {
    const { spec } = makeRepo()
    writeFileSync(join(spec, 'project.yaml'), [
      'kind: web',
      'repo:',
      '  url: https://example.invalid/r.git',
      '  branch: main',
      'tracks:',
      '  - id: payment',
      '    name: 支付端',
      '',
    ].join('\n'), 'utf8')

    await expect(call(spec, 'task_draft', { title: '未知轨任务', grade: 'B', track: 'ops' }))
      .rejects.toThrow(/轨不存在：ops；可用轨：h5（H5 前端）、admin（管理端）、api（接口）、desktop（桌面端）、host（宿主端）、general（通用）、payment（支付端）/)
    expect(() => readFileSync(join(spec, 'tasks', 'T-02.yaml'), 'utf8')).toThrow()
  })

  it('YAML 用 change_type 能读回；写驼峰 changeType 被 strict 拒', async () => {
    const { spec } = makeRepo()
    const path = join(spec, 'tasks', 'T-01.yaml')
    const original = readFileSync(path, 'utf8')

    writeFileSync(path, `${original}\nchange_type: bug\n`, 'utf8')
    const loaded = await call(spec, 'task_read', { task_id: 'T-01' })
    expect(loaded.change_type).toBe('bug')

    writeFileSync(path, `${original}\nchangeType: bug\n`, 'utf8')
    await expect(call(spec, 'task_read', { task_id: 'T-01' })).rejects.toThrow()
  })

  it('非法分类、变更类型与附件在 schema 层被拒，不落盘', async () => {
    const { spec } = makeRepo()
    const base = { title: '分类与附件校验', grade: 'B' }

    await expect(call(spec, 'task_draft', { ...base, category: 'ui' })).rejects.toThrow()
    await expect(call(spec, 'task_draft', { ...base, change_type: 'fix' })).rejects.toThrow()
    await expect(
      call(spec, 'task_draft', { ...base, attachments: ['attachments/../shot.png'] }),
    ).rejects.toThrow(/不能包含 \.\./)
    await expect(
      call(spec, 'task_draft', { ...base, attachments: ['C:/shot.png'] }),
    ).rejects.toThrow(/不能是绝对路径/)
    await expect(
      call(spec, 'task_draft', { ...base, attachments: ['attachments/T-01/notes.txt'] }),
    ).rejects.toThrow(/只允许 png/)
    await expect(
      call(spec, 'task_draft', {
        ...base,
        attachments: Array.from({ length: 9 }, (_, index) => `attachments/T-01/${String(index)}.png`),
      }),
    ).rejects.toThrow(/最多 8 张/)
  })

  it('没有 .spec 时 task_read 给空表；指定编号才报错', async () => {
    const spec = join(makeUnscopedRepo(), '.spec')
    await expect(call(spec, 'task_read', {})).resolves.toMatchObject({ tasks: [] })
    await expect(call(spec, 'task_read', { task_id: 'T-01' })).rejects.toThrow(/还没有 \.spec 规格库/)
  })
})
describe('任务依赖', () => {
  it('前置任务写进 depends_on，读回时原样在', async () => {
    const { spec } = makeRepo()

    const first = await call(spec, 'task_draft', { title: '先做登录', grade: 'B' })
    const firstId = String(first.task_id)

    const second = await call(spec, 'task_draft', { title: '再做权限', grade: 'B', depends_on: [firstId] })
    expect(second.depends_on).toEqual([firstId])
    expect(readFileSync(join(spec, 'tasks', `${String(second.task_id)}.yaml`), 'utf8')).toContain(`depends_on:
  - ${firstId}`)
  })

  it('引用不存在的任务就拒，并说清先建前置', async () => {
    const { spec } = makeRepo()

    await expect(call(spec, 'task_draft', { title: '依赖空编号', grade: 'B', depends_on: ['T-99'] }))
      .rejects.toThrow(/不存在的任务：T-99/)
  })

  it('拒绝自依赖', async () => {
    const { spec } = makeRepo()

    await expect(call(spec, 'task_draft', { title: '依赖自己', grade: 'B', task_id: 'T-77', depends_on: ['T-77'] }))
      .rejects.toThrow(/不能依赖自己：T-77/)
  })
})

describe('task_close 的交付索引闸门', () => {
  /** 把 T-01 准备到「检查器全过」：verifying、证据齐备、人签契约。 */
  function readyToClose(repo: string, spec: string): void {
    setState(repo, 'verifying')
    mkdirSync(join(spec, 'evidence', 'T-01'), { recursive: true })
    writeFileSync(join(spec, 'evidence', 'T-01', 'build.log'), 'ok', 'utf8')
    writeFileSync(join(spec, 'evidence', 'T-01', 'test.log'), 'ok', 'utf8')
    writeHumanContract(spec, { id: 'T-01', change: ['x'], acceptance: ['y'] })
  }

  /** 改任务的一个顶层字段：只用于把分级、轨与标题调整成必须交付的组合。 */
  function setField(repo: string, field: string, value: string): void {
    const path = join(repo, '.spec', 'tasks', 'T-01.yaml')
    const raw = readFileSync(path, 'utf8')
    const pattern = new RegExp(`^${field}: .*$`, 'm')
    const text = pattern.test(raw)
      ? raw.replace(pattern, `${field}: ${value}`)
      : `${raw.trimEnd()}\n${field}: ${value}\n`
    writeFileSync(path, text, 'utf8')
  }

  function writeDeliverable(spec: string, over: Record<string, unknown> = {}): void {
    saveDeliverable(spec, Deliverable.parse({
      task: 'T-01',
      summary: '补齐基础框架说明',
      docs: ['README.md'],
      commands: [],
      created_at: '2026-11-13T10:00:00.000Z',
      updated_at: '2026-11-13T10:00:00.000Z',
      ...over,
    }))
  }

  it('A 级任务缺交付索引 → D1 拦下并给出文档与索引路径', async () => {
    const { repo, spec } = makeRepo()
    readyToClose(repo, spec)
    setField(repo, 'grade', 'A')

    const r = await call(spec, 'task_close', { task_id: 'T-01' })
    expect(r.ok).toBe(false)
    expect(r.state).toBe('verifying')
    const d1 = (r.violations as { checker: string; detail: string; hint: string }[]).filter(v => v.checker === 'D1')
    expect(d1).toHaveLength(1)
    expect(d1[0]?.hint).toContain('.spec/deliverables/T-01.yaml')
    expect(d1[0]?.hint).toContain('deliverable_draft')
  })

  it('A 级任务有完整索引 → 照常收口', async () => {
    const { repo, spec } = makeRepo()
    readyToClose(repo, spec)
    setField(repo, 'grade', 'A')
    writeFileSync(join(repo, 'README.md'), '# 佣金\n', 'utf8')
    writeDeliverable(spec)

    const r = await call(spec, 'task_close', { task_id: 'T-01' })
    expect(r.ok).toBe(true)
    expect(r.state).toBe('closed')
  })

  it('通用轨与基础关键词同样触发闸门', async () => {
    const first = makeRepo()
    readyToClose(first.repo, first.spec)
    setField(first.repo, 'track', 'general')
    expect((await call(first.spec, 'task_close', { task_id: 'T-01' })).ok).toBe(false)

    const second = makeRepo()
    readyToClose(second.repo, second.spec)
    setField(second.repo, 'title', '搭建基础框架')
    expect((await call(second.spec, 'task_close', { task_id: 'T-01' })).ok).toBe(false)
  })

  it('索引读不懂（summary 为空）→ D1 拦下并带原文', async () => {
    const { repo, spec } = makeRepo()
    readyToClose(repo, spec)
    setField(repo, 'grade', 'A')
    mkdirSync(join(spec, 'deliverables'), { recursive: true })
    writeFileSync(join(spec, 'deliverables', 'T-01.yaml'), [
      'task: T-01',
      'summary: ""',
      'docs: [README.md]',
      'created_at: 2026-11-13T10:00:00.000Z',
      'updated_at: 2026-11-13T10:00:00.000Z',
      '',
    ].join('\n'), 'utf8')

    const r = await call(spec, 'task_close', { task_id: 'T-01' })
    expect(r.ok).toBe(false)
    const d1 = (r.violations as { checker: string; detail: string }[]).filter(v => v.checker === 'D1')
    expect(d1[0]?.detail).toContain('读不懂')
  })

  it('普通 B 级任务没有索引也照常收口', async () => {
    const { repo, spec } = makeRepo()
    readyToClose(repo, spec)

    const r = await call(spec, 'task_close', { task_id: 'T-01' })
    expect(r.ok).toBe(true)
    expect(r.state).toBe('closed')
  })
})
