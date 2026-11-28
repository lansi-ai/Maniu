/**
 * 需求工具 `requirement_draft` 的行为测：正文与元数据一起落盘，编号只增不覆盖。
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'

import { flowConfigPath } from '../src/kernel/flow-config.js'
import {
  REQUIREMENT_AMEND_CONSISTENCY_THRESHOLD,
  S_GRADE_MAX_FILES,
  amendRequirement,
  createRequirement,
  decideRequirementReview,
  requirementReviewPath,
  requirementVersionPath,
  reviewStaleReason,
  reviseRequirement,
  saveRequirement,
} from '../src/kernel/requirement-store.js'
import { Requirement } from '../src/schema/spec.js'
import { createRequirementTools } from '../src/tools/requirement-tools.js'
import { HAS_GIT, TMP_OUTSIDE_GIT, gitInit } from './git-fixture.js'

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

function makeRepo(): { repo: string; spec: string } {
  const repo = mkdtempSync(join(tmpdir(), 'lcoder-requirement-'))
  dirs.push(repo)
  return { repo, spec: join(repo, '.spec') }
}

/** 带真实 git 仓库的临时工作区：S 级护栏要读 `git status` 的实际改动。 */
function makeGitRepo(): { repo: string; spec: string } {
  const made = makeRepo()
  gitInit(made.repo)
  return made
}

function callTool(spec: string, name: string, args: Record<string, unknown>, exec: unknown = {}): Promise<Record<string, unknown>> {
  const tool = createRequirementTools(spec).find(entry => entry.name === name)
  if (tool === undefined) throw new Error(`没有 ${name}`)
  const execute = (tool as unknown as { execute: (a: unknown, e: unknown) => Promise<unknown> }).execute
  return execute(args, exec) as Promise<Record<string, unknown>>
}

function call(spec: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  return callTool(spec, 'requirement_draft', args)
}

function read(spec: string, id: string): Requirement {
  return Requirement.parse(parseYaml(readFileSync(join(spec, 'requirements', `${id}.yaml`), 'utf8')))
}

/** 写一份 review 节点按给定岗位配齐的 flow.yaml。 */
function writeReviewFlow(spec: string, roles: readonly string[] = ['maniu-pm', 'maniu-manager']): void {
  mkdirSync(spec, { recursive: true })
  writeFileSync(flowConfigPath(spec), stringifyYaml({
    nodes: [{ node: 'review', roles: [...roles], auto: true }],
  }), 'utf8')
}

/** 带 preset 署名的工具调用上下文。 */
const asRole = (role: string) => ({ agent: { session: { header: { agentPreset: role } } } })

const CONTENT = '# 佣金改造\n\n自营订单不该按下限兜底，代发订单保持现状。'

describe('需求工具', () => {
  it('提供起草、评审、改稿、需求变更提案、草稿修改提案、拆分岗位建议与 S 级轻量修补七个工具，不含过审与分配能力', () => {
    const names = createRequirementTools(makeRepo().spec).map(entry => entry.name)
    expect(names).toEqual(['requirement_draft', 'requirement_review_draft', 'requirement_revise', 'requirement_propose', 'requirement_patch_propose', 'requirement_split_plan', 'requirement_amend'])
    expect(names).not.toContain('requirement_approve')
    expect(names).not.toContain('requirement_review_decide')
    expect(names).not.toContain('task_assign')
    expect(names).not.toContain('proposal_approve')
    expect(names).not.toContain('proposal_reject')
  })

  it('首次落盘取 REQ-01：正文与 YAML 都写下，并留下 v1 快照', async () => {
    const { spec } = makeRepo()

    const result = await call(spec, { title: '支持自营与代发两种佣金', content: CONTENT })
    expect(result).toMatchObject({
      requirement_id: 'REQ-01',
      state: 'draft',
      characters: CONTENT.trim().length,
      version: 1,
    })
    expect(String(result.path)).toBe(join(spec, 'requirements', 'REQ-01.yaml'))
    expect(String(result.document_path)).toBe(join(spec, 'requirements', 'REQ-01.md'))
    expect(readFileSync(join(spec, 'requirements', 'REQ-01.md'), 'utf8')).toBe(CONTENT)
    expect(readFileSync(requirementVersionPath(spec, 'REQ-01', 1), 'utf8')).toBe(CONTENT)

    const requirement = read(spec, 'REQ-01')
    expect(requirement).toMatchObject({
      id: 'REQ-01',
      title: '支持自营与代发两种佣金',
      state: 'draft',
      options: [],
    })
    expect(requirement.versions).toHaveLength(1)
    expect(requirement.versions[0]?.n).toBe(1)
    expect(requirement.reviews).toEqual([])
    expect(requirement.recommendation).toBeUndefined()
    expect(requirement.confirmed_at).toBeUndefined()
  })

  it('候选按位置保留，代价留空即省略；推荐照写', async () => {
    const { spec } = makeRepo()

    await call(spec, {
      title: '佣金改造',
      content: CONTENT,
      options: [
        { name: '加参数', summary: '增加可选第三参数', cost: '调用点要传参' },
        { name: '拆函数', summary: '自营与代发各一个函数', cost: '   ' },
      ],
      recommendation: '推荐加参数：改动面小。',
    })

    const requirement = read(spec, 'REQ-01')
    expect(requirement.options).toEqual([
      { name: '加参数', summary: '增加可选第三参数', cost: '调用点要传参' },
      { name: '拆函数', summary: '自营与代发各一个函数' },
    ])
    expect(requirement.recommendation).toBe('推荐加参数：改动面小。')
  })

  it('标题或正文空白就拒，一个文件都不写', async () => {
    const { spec } = makeRepo()

    await expect(call(spec, { title: '   ', content: CONTENT })).rejects.toThrow(/非空的 title/)
    await expect(call(spec, { title: '佣金改造', content: '  \n\t ' })).rejects.toThrow(/非空的 content/)
    await expect(call(spec, { title: '佣金改造', content: CONTENT, options: [{ name: '', summary: '做法' }] }))
      .rejects.toThrow(/第 1 条候选缺字段/)

    expect(() => readdirSync(join(spec, 'requirements'))).toThrow()
  })

  it('编号只增不覆盖：已有 REQ-01 时下一条取 REQ-02', async () => {
    const { spec } = makeRepo()
    saveRequirement(spec, Requirement.parse({
      id: 'REQ-01',
      title: '占位需求',
      opened_at: '2026-11-13T09:00:00+08:00',
    }))

    const first = await call(spec, { title: '另一条需求', content: CONTENT })
    expect(first).toMatchObject({ requirement_id: 'REQ-02', state: 'draft' })

    const second = await call(spec, { title: '第三条需求', content: CONTENT })
    expect(second).toMatchObject({ requirement_id: 'REQ-03' })
    expect(read(spec, 'REQ-01').title).toBe('占位需求')
  })

  it('连续两次起草各占一号', async () => {
    const { spec } = makeRepo()
    await call(spec, { title: '第一条', content: CONTENT })
    await call(spec, { title: '第二条', content: CONTENT })

    expect(readdirSync(join(spec, 'requirements')).sort()).toEqual([
      'REQ-01', 'REQ-01.md', 'REQ-01.yaml', 'REQ-02', 'REQ-02.md', 'REQ-02.yaml',
    ])
  })

  it('requirements 目录缺失时自动建', async () => {
    const { spec } = makeRepo()
    mkdirSync(spec, { recursive: true })

    const result = await call(spec, { title: '新需求', content: CONTENT })
    expect(result).toMatchObject({ requirement_id: 'REQ-01' })
  })
})

describe('需求评审', () => {
  it('每轮追加一条记录与一份报告，正文与状态不变', async () => {
    const { spec } = makeRepo()
    await call(spec, { title: '佣金改造', content: CONTENT })

    const first = await callTool(spec, 'requirement_review_draft', {
      id: 'REQ-01',
      report: '# 第 1 轮评审\n\n缺口：没写代发订单的边界。',
    })
    expect(first).toMatchObject({ requirement_id: 'REQ-01', round: 1, report_path: 'requirements/REQ-01/reviews/R1.md' })
    expect(readFileSync(requirementReviewPath(spec, 'REQ-01', 1), 'utf8')).toContain('缺口')

    reviseRequirement(spec, 'REQ-01', { content: '# 佣金改造\n\n已补齐代发边界。', at: '2099-01-01T00:00:00Z' })
    const second = await callTool(spec, 'requirement_review_draft', {
      id: 'REQ-01',
      report: '# 第 2 轮评审\n\n补充后再看。',
    })
    expect(second).toMatchObject({ round: 2 })

    const requirement = read(spec, 'REQ-01')
    expect(requirement.state).toBe('draft')
    expect(requirement.reviews.map(review => review.round)).toEqual([1, 2])
    expect(requirement.reviews[1]?.report).toBe('requirements/REQ-01/reviews/R2.md')
    expect(readFileSync(join(spec, 'requirements', 'REQ-01.md'), 'utf8')).toBe('# 佣金改造\n\n已补齐代发边界。')
  })

  it('评审落盘记产出会话的 preset 署名；没有会话事实时不写 role', async () => {
    const { spec } = makeRepo()
    await call(spec, { title: '佣金改造', content: CONTENT })

    await callTool(spec, 'requirement_review_draft', { id: 'REQ-01', report: '# 署名评审' }, {
      agent: { session: { header: { id: 'session-review-1', agentPreset: 'maniu-pm' } } },
    })
    reviseRequirement(spec, 'REQ-01', { content: '# 佣金改造\n\n已改稿。', at: '2099-01-01T00:00:00Z' })
    await callTool(spec, 'requirement_review_draft', { id: 'REQ-01', report: '# 无会话来源' })

    const requirement = read(spec, 'REQ-01')
    expect(requirement.reviews[0]).toMatchObject({ round: 1, sessionId: 'session-review-1', role: 'maniu-pm' })
    expect(requirement.reviews[1]?.role).toBeUndefined()
    expect(requirement.reviews[1]?.sessionId).toBeUndefined()
  })

  it('非起草态、没有正文或空报告都拒绝，一个文件都不写', async () => {
    const { spec } = makeRepo()
    await call(spec, { title: '佣金改造', content: CONTENT })
    saveRequirement(spec, { ...read(spec, 'REQ-01'), state: 'confirmed' })
    await expect(callTool(spec, 'requirement_review_draft', { id: 'REQ-01', report: '# 评审' }))
      .rejects.toThrow(/只有起草态/)
    expect(existsSync(requirementReviewPath(spec, 'REQ-01', 1))).toBe(false)

    saveRequirement(spec, { ...read(spec, 'REQ-01'), state: 'draft' })
    rmSync(join(spec, 'requirements', 'REQ-01.md'))
    await expect(callTool(spec, 'requirement_review_draft', { id: 'REQ-01', report: '# 评审' }))
      .rejects.toThrow(/还没有正文/)
    writeFileSync(join(spec, 'requirements', 'REQ-01.md'), CONTENT, 'utf8')
    await expect(callTool(spec, 'requirement_review_draft', { id: 'REQ-01', report: '  ' }))
      .rejects.toThrow(/非空的 report/)
    expect(read(spec, 'REQ-01').reviews).toEqual([])
  })

  it('结构化评审参数按规范渲染 Markdown 并写入 R1.md（无 category 与有 category 分组）', async () => {
    const { spec } = makeRepo()
    await call(spec, { title: '佣金改造', content: CONTENT })

    const first = await callTool(spec, 'requirement_review_draft', {
      id: 'REQ-01',
      summary: '  整体边界清晰，\n但缺少代发订单的退货结算口径。  ',
      conclusion: '需要修改',
      items: [
        {
          priority: 'high',
          title: '缺少代发退货\n结算口径',
          location: '第 2 节\t退货流程',
          problem: '未说明代发订单部分退货时佣金如何冲回。',
          suggestion: '补充按退货金额比例冲回的计算公式与示例。',
        },
        {
          priority: 'low',
          title: '术语命名不统一',
          location: '全文',
          problem: '「分润」与「佣金」混用。',
          suggestion: '统一改为「佣金」。',
        },
      ],
    })
    expect(first).toMatchObject({ requirement_id: 'REQ-01', round: 1, report_path: 'requirements/REQ-01/reviews/R1.md' })
    expect(readFileSync(requirementReviewPath(spec, 'REQ-01', 1), 'utf8')).toBe([
      '## 摘要',
      '整体边界清晰，',
      '但缺少代发订单的退货结算口径。',
      '',
      '## 结论',
      '需要修改',
      '',
      '## 待改项',
      '- [高] **缺少代发退货 结算口径** —— 位置：第 2 节 退货流程。问题：未说明代发订单部分退货时佣金如何冲回。。建议：补充按退货金额比例冲回的计算公式与示例。',
      '- [低] **术语命名不统一** —— 位置：全文。问题：「分润」与「佣金」混用。。建议：统一改为「佣金」。',
    ].join('\n'))

    reviseRequirement(spec, 'REQ-01', { content: '# 佣金改造\n\n已补充口径。', at: '2099-01-01T00:00:00Z' })
    await callTool(spec, 'requirement_review_draft', {
      id: 'REQ-01',
      summary: '各维度检查发现两处小问题。',
      conclusion: '需要修改',
      items: [
        {
          priority: 'medium',
          category: '文档完备性',
          title: '缺少验收用例',
          location: '第 4 节',
          problem: '只有正向流程，没有异常分支验收条件。',
          suggestion: '增加超时与重复回调的验收条目。',
        },
        {
          priority: 'low',
          title: '补充修订记录',
          location: '文末',
          problem: '未写变更原因。',
          suggestion: '补一句变更说明。',
        },
        {
          priority: 'high',
          category: '文档完备性',
          title: '接口字段未定义',
          location: '第 3 节',
          problem: '未给出回调签名字段名。',
          suggestion: '列出签名字段及类型。',
        },
      ],
    })
    expect(readFileSync(requirementReviewPath(spec, 'REQ-01', 2), 'utf8')).toBe([
      '## 摘要',
      '各维度检查发现两处小问题。',
      '',
      '## 结论',
      '需要修改',
      '',
      '## 待改项',
      '',
      '### 文档完备性',
      '- [中] **缺少验收用例** —— 位置：第 4 节。问题：只有正向流程，没有异常分支验收条件。。建议：增加超时与重复回调的验收条目。',
      '- [高] **接口字段未定义** —— 位置：第 3 节。问题：未给出回调签名字段名。。建议：列出签名字段及类型。',
      '',
      '### 其他',
      '- [低] **补充修订记录** —— 位置：文末。问题：未写变更原因。。建议：补一句变更说明。',
    ].join('\n'))
  })

  it('结构化评审 items 为空数组时渲染「无」', async () => {
    const { spec } = makeRepo()
    await call(spec, { title: '佣金改造', content: CONTENT })

    await callTool(spec, 'requirement_review_draft', {
      id: 'REQ-01',
      summary: '需求完整、边界清晰，可直接确认。',
      conclusion: '可以确认',
      items: [],
    })
    expect(readFileSync(requirementReviewPath(spec, 'REQ-01', 1), 'utf8')).toBe([
      '## 摘要',
      '需求完整、边界清晰，可直接确认。',
      '',
      '## 结论',
      '可以确认',
      '',
      '## 待改项',
      '无',
    ].join('\n'))
  })

  it('结构化评审缺字段或空白字段时抛出清晰中文报错且不落盘', async () => {
    const { spec } = makeRepo()
    await call(spec, { title: '佣金改造', content: CONTENT })

    await expect(callTool(spec, 'requirement_review_draft', {
      id: 'REQ-01',
      summary: '   ',
      conclusion: '可以确认',
      items: [],
    })).rejects.toThrow(/非空的 summary/)

    await expect(callTool(spec, 'requirement_review_draft', {
      id: 'REQ-01',
      summary: '整体可过',
      conclusion: '通过',
      items: [],
    })).rejects.toThrow(/conclusion/)

    await expect(callTool(spec, 'requirement_review_draft', {
      id: 'REQ-01',
      summary: '整体可过',
      conclusion: '需要修改',
      items: [
        {
          priority: 'high',
          title: '  ',
          location: '第 1 节',
          problem: '缺字段',
          suggestion: '补齐',
        },
      ],
    })).rejects.toThrow(/第 1 条待改项缺字段/)

    expect(existsSync(requirementReviewPath(spec, 'REQ-01', 1))).toBe(false)
    expect(read(spec, 'REQ-01').reviews).toEqual([])
  })

  it('评审携带 dismissed 时将排除项写入 YAML 元数据且不改需求正文', async () => {
    const { spec } = makeRepo()
    await call(spec, { title: '佣金改造', content: CONTENT })

    const res = await callTool(spec, 'requirement_review_draft', {
      id: 'REQ-01',
      summary: '核心逻辑完整，部分建议用户确认非本期范围。',
      conclusion: '可以确认',
      items: [],
      dismissed: [
        { title: '支持多币种结算', reason: '非本期范围，二期再做' },
        { title: '  导出 Excel 报表  ', reason: '  用户确认保持现状  ' },
      ],
    })

    expect(res).toMatchObject({
      requirement_id: 'REQ-01',
      round: 1,
      dismissed_count: 2,
    })
    expect(readFileSync(join(spec, 'requirements', 'REQ-01.md'), 'utf8')).toBe(CONTENT)

    const saved = read(spec, 'REQ-01')
    expect(saved.dismissed_issues).toHaveLength(2)
    expect(saved.dismissed_issues[0]).toMatchObject({
      title: '支持多币种结算',
      reason: '非本期范围，二期再做',
      round: 1,
    })
    expect(Date.parse(saved.dismissed_issues[0]!.at)).not.toBeNaN()
    expect(saved.dismissed_issues[1]).toMatchObject({
      title: '导出 Excel 报表',
      reason: '用户确认保持现状',
      round: 1,
    })
  })

  it('跨轮次重复排除同一 title（忽略大小写与首尾空白）时自动去重', async () => {
    const { spec } = makeRepo()
    await call(spec, { title: '佣金改造', content: CONTENT })

    await callTool(spec, 'requirement_review_draft', {
      id: 'REQ-01',
      summary: '第 1 轮评审',
      conclusion: '需要修改',
      items: [],
      dismissed: [
        { title: 'Legacy API Compatibility', reason: '非本期范围' },
      ],
    })
    decideRequirementReview(spec, 'REQ-01', {
      round: 1,
      decision: 'rejected',
      at: new Date().toISOString(),
    })

    await callTool(spec, 'requirement_review_draft', {
      id: 'REQ-01',
      summary: '第 2 轮评审',
      conclusion: '可以确认',
      items: [],
      dismissed: [
        { title: '  legacy api compatibility  ', reason: '重复提交应被去重' },
        { title: '新增批量导入', reason: '下期规划' },
      ],
    })

    const saved = read(spec, 'REQ-01')
    expect(saved.dismissed_issues).toHaveLength(2)
    expect(saved.dismissed_issues[0]).toMatchObject({
      title: 'Legacy API Compatibility',
      reason: '非本期范围',
      round: 1,
    })
    expect(saved.dismissed_issues[1]).toMatchObject({
      title: '新增批量导入',
      reason: '下期规划',
      round: 2,
    })
  })

  it('dismissed 中 title 或 reason 为空白时抛出清晰中文报错且不落盘', async () => {
    const { spec } = makeRepo()
    await call(spec, { title: '佣金改造', content: CONTENT })

    await expect(callTool(spec, 'requirement_review_draft', {
      id: 'REQ-01',
      summary: '整体可过',
      conclusion: '可以确认',
      items: [],
      dismissed: [{ title: '   ', reason: '非本期范围' }],
    })).rejects.toThrow(/第 1 条排除项缺字段/)

    await expect(callTool(spec, 'requirement_review_draft', {
      id: 'REQ-01',
      summary: '整体可过',
      conclusion: '可以确认',
      items: [],
      dismissed: [{ title: '支持多币种', reason: '   ' }],
    })).rejects.toThrow(/第 1 条排除项缺字段/)

    expect(existsSync(requirementReviewPath(spec, 'REQ-01', 1))).toBe(false)
    expect(read(spec, 'REQ-01').dismissed_issues).toEqual([])
  })

  it('结构化评审结论为「可以确认」且无待改项时自动通过，有待改项且「需要修改」时保持未处置', async () => {
    const { spec } = makeRepo()
    await call(spec, { title: '佣金改造', content: CONTENT })

    await callTool(spec, 'requirement_review_draft', {
      id: 'REQ-01',
      summary: '文档完整，无待改项。',
      conclusion: '可以确认',
      items: [],
    })
    const acceptedReview = read(spec, 'REQ-01').reviews[0]
    expect(acceptedReview?.decision).toBe('accepted')
    expect(Date.parse(acceptedReview?.decided_at ?? '')).not.toBeNaN()
    expect(acceptedReview?.decision_note).toBe('评审结论为可以确认且无待改项，自动通过')

    const { spec: spec2 } = makeRepo()
    await call(spec2, { title: '佣金改造', content: CONTENT })
    await callTool(spec2, 'requirement_review_draft', {
      id: 'REQ-01',
      summary: '仍有细节需要补充。',
      conclusion: '需要修改',
      items: [
        {
          priority: 'medium',
          title: '补充异常流',
          location: '第 2 节 异常流程',
          problem: '未说明超时后的处理逻辑。',
          suggestion: '补充超时重试与降级策略。',
        },
      ],
    })
    const pendingReview = read(spec2, 'REQ-01').reviews[0]
    expect(pendingReview?.decision).toBeUndefined()
    expect(pendingReview?.decided_at).toBeUndefined()
    expect(pendingReview?.decision_note).toBeUndefined()
  })
})

describe('评审轮次门禁', () => {
  const VERSION_AT = '2026-11-17T10:00:00+08:00'
  const REVIEW_AT = '2026-11-17T11:00:00+08:00'

  function requirementOf(
    versions: readonly { n: number; at: string }[],
    reviews: readonly { round: number; at: string; decision?: 'pending' | 'accepted' | 'rejected' }[],
  ) {
    return {
      versions: versions.map(version => ({ ...version })),
      reviews: reviews.map(review => ({
        ...review,
        report: `requirements/REQ-01/reviews/R${String(review.round)}.md`,
      })),
    }
  }

  it('没有评审时放行首轮', () => {
    expect(reviewStaleReason(requirementOf([{ n: 1, at: VERSION_AT }], []))).toBeUndefined()
  })

  it('未决评审且正文没改过时拦截，保留旧口径字样', () => {
    const reason = reviewStaleReason(requirementOf([{ n: 1, at: VERSION_AT }], [{ round: 1, at: REVIEW_AT }]))
    expect(reason).toContain('R1')
    expect(reason).toContain('上一轮评审后正文未改稿')
    // 显式的 pending 与缺省同义
    expect(reviewStaleReason(requirementOf(
      [{ n: 1, at: VERSION_AT }],
      [{ round: 1, at: REVIEW_AT, decision: 'pending' }],
    ))).toContain('上一轮评审后正文未改稿')
    // 旧数据没有版本表可比，同样要求先处置
    expect(reviewStaleReason(requirementOf([], [{ round: 1, at: REVIEW_AT }]))).toContain('上一轮评审后正文未改稿')
  })

  it('未决轮次即便正文已改稿也无条件拦截：送审即锁定，先处置再复评', () => {
    const fresh = requirementOf([{ n: 2, at: '2026-11-17T12:00:00+08:00' }], [{ round: 1, at: REVIEW_AT }])
    expect(reviewStaleReason(fresh)).toContain('R1')
    expect(reviewStaleReason(fresh)).toContain('尚未处理')
    // 显式 pending 与缺省同义。
    const explicit = requirementOf(
      [{ n: 2, at: '2026-11-17T12:00:00+08:00' }],
      [{ round: 1, at: REVIEW_AT, decision: 'pending' }],
    )
    expect(reviewStaleReason(explicit)).toContain('尚未处理')
    // 按 n 与 round 取最新版本与最新轮；最新的未决轮次决定拒绝原因。
    const stale = requirementOf(
      [{ n: 2, at: VERSION_AT }, { n: 1, at: '2026-11-17T12:00:00+08:00' }],
      [{ round: 2, at: REVIEW_AT }, { round: 1, at: '2026-11-17T09:00:00+08:00' }],
    )
    expect(reviewStaleReason(stale)).toContain('R2')
    expect(reviewStaleReason(stale)).toContain('尚未处理')
  })

  it('放弃本轮意见后允许复评，不再看正文有没有改', () => {
    expect(reviewStaleReason(requirementOf(
      [{ n: 1, at: VERSION_AT }],
      [{ round: 1, at: REVIEW_AT, decision: 'rejected' }],
    ))).toBeUndefined()
  })

  it('采纳且已有晚于该轮的正文版本时允许复评，采纳但没改稿仍拦截', () => {
    expect(reviewStaleReason(requirementOf(
      [{ n: 2, at: '2026-11-17T12:00:00+08:00' }],
      [{ round: 1, at: REVIEW_AT, decision: 'accepted' }],
    ))).toBeUndefined()
    expect(reviewStaleReason(requirementOf(
      [{ n: 1, at: VERSION_AT }],
      [{ round: 1, at: REVIEW_AT, decision: 'accepted' }],
    ))).toContain('已采纳但正文未改稿')
  })

  it('传 options 时按多岗 flow 放行缺口岗位，单参数与缺 role 仍走严格判定', () => {
    const { spec } = makeRepo()
    writeReviewFlow(spec)
    const requirement = {
      versions: [{ n: 1, at: VERSION_AT }],
      reviews: [{ round: 1, at: REVIEW_AT, report: 'requirements/REQ-01/reviews/R1.md', role: 'maniu-pm' }],
    }

    // manager 还没署名：缺口岗位放行，已评过的 pm 与未传 role 的单参数调用仍拦截。
    expect(reviewStaleReason(requirement, { root: spec, role: 'maniu-manager' })).toBeUndefined()
    expect(reviewStaleReason(requirement, { root: spec, role: 'maniu-pm' })).toContain('上一轮评审后正文未改稿')
    expect(reviewStaleReason(requirement, { root: spec })).toContain('上一轮评审后正文未改稿')
    expect(reviewStaleReason(requirement)).toContain('上一轮评审后正文未改稿')

    // flow.yaml 读不懂时降级为严格判定，未决评审不会因配置错误被放行。
    writeFileSync(flowConfigPath(spec), 'nodes: [', 'utf8')
    expect(reviewStaleReason(requirement, { root: spec, role: 'maniu-manager' })).toContain('上一轮评审后正文未改稿')
  })

  it('没有文件流程配置时即便传了 preset 署名仍走严格判定', () => {
    const { spec } = makeRepo()
    const requirement = {
      versions: [{ n: 1, at: VERSION_AT }],
      reviews: [{ round: 1, at: REVIEW_AT, report: 'requirements/REQ-01/reviews/R1.md' }],
    }
    expect(reviewStaleReason(requirement, { root: spec, role: 'maniu-pm' })).toContain('上一轮评审后正文未改稿')
  })

  it('工具在上一轮评审后没有新版本时拒绝追加，不留报告文件', async () => {
    const { spec } = makeRepo()
    await call(spec, { title: '佣金改造', content: CONTENT })
    await callTool(spec, 'requirement_review_draft', { id: 'REQ-01', report: '# 第 1 轮' })
    // 报告落盘时把实际读到的正文绑成基线，后续 patch 才能识别报告依据。
    expect(read(spec, 'REQ-01').reviews[0]?.base_content).toBe(CONTENT)

    await expect(callTool(spec, 'requirement_review_draft', { id: 'REQ-01', report: '# 重复评审' }))
      .rejects.toThrow(/上一轮评审后正文未改稿/)
    expect(existsSync(requirementReviewPath(spec, 'REQ-01', 2))).toBe(false)
    expect(read(spec, 'REQ-01').reviews.map(review => review.round)).toEqual([1])

    reviseRequirement(spec, 'REQ-01', { content: '# 佣金改造\n\n改稿。', at: '2099-01-01T00:00:00Z' })
    expect((await callTool(spec, 'requirement_review_draft', { id: 'REQ-01', report: '# 第 2 轮' })).round).toBe(2)
    expect(read(spec, 'REQ-01').reviews[0]).toMatchObject({ decision: 'accepted', applied_version: 2 })
  })

  it('放弃本轮意见后同一份正文也能再评一轮', async () => {
    const { spec } = makeRepo()
    await call(spec, { title: '佣金改造', content: CONTENT })
    await callTool(spec, 'requirement_review_draft', { id: 'REQ-01', report: '# 第 1 轮' })
    decideRequirementReview(spec, 'REQ-01', { round: 1, decision: 'rejected', at: '2026-11-17T12:00:00+08:00' })

    expect((await callTool(spec, 'requirement_review_draft', { id: 'REQ-01', report: '# 第 2 轮' })).round).toBe(2)
    expect(read(spec, 'REQ-01').reviews.map(review => review.decision)).toEqual(['rejected', undefined])
  })

  it('旧需求没有版本表时未决评审拦住第二轮，放弃后放行', async () => {
    const { spec } = makeRepo()
    saveRequirement(spec, Requirement.parse({
      id: 'REQ-01',
      title: '旧需求',
      opened_at: '2026-11-13T09:00:00+08:00',
    }))
    writeFileSync(join(spec, 'requirements', 'REQ-01.md'), CONTENT, 'utf8')

    expect((await callTool(spec, 'requirement_review_draft', { id: 'REQ-01', report: '# 第 1 轮' })).round).toBe(1)
    await expect(callTool(spec, 'requirement_review_draft', { id: 'REQ-01', report: '# 重复评审' }))
      .rejects.toThrow(/上一轮评审后正文未改稿/)
    decideRequirementReview(spec, 'REQ-01', { round: 1, decision: 'rejected', at: '2026-11-17T12:00:00+08:00' })
    expect((await callTool(spec, 'requirement_review_draft', { id: 'REQ-01', report: '# 第 2 轮' })).round).toBe(2)
  })
})

describe('多岗会审评审门禁', () => {
  async function multiRoleRepo(): Promise<string> {
    const { spec } = makeRepo()
    await call(spec, { title: '佣金改造', content: CONTENT })
    writeReviewFlow(spec)
    return spec
  }

  it('pm 落 R1 未决后，manager 可接着落 R2', async () => {
    const spec = await multiRoleRepo()
    const first = await callTool(spec, 'requirement_review_draft', { id: 'REQ-01', report: '# pm 评审' }, asRole('maniu-pm'))
    expect(first.round).toBe(1)

    const second = await callTool(spec, 'requirement_review_draft', { id: 'REQ-01', report: '# manager 评审' }, asRole('maniu-manager'))
    expect(second.round).toBe(2)
    expect(read(spec, 'REQ-01').reviews.map(review => review.role)).toEqual(['maniu-pm', 'maniu-manager'])
  })

  it('pm 未改稿就重复落报告仍被拦', async () => {
    const spec = await multiRoleRepo()
    await callTool(spec, 'requirement_review_draft', { id: 'REQ-01', report: '# pm 评审' }, asRole('maniu-pm'))

    await expect(callTool(spec, 'requirement_review_draft', { id: 'REQ-01', report: '# pm 重复' }, asRole('maniu-pm')))
      .rejects.toThrow(/上一轮评审后正文未改稿/)
    expect(read(spec, 'REQ-01').reviews.map(review => review.round)).toEqual([1])
  })

  it('全岗评齐但未处置时，再评一轮被拦', async () => {
    const spec = await multiRoleRepo()
    await callTool(spec, 'requirement_review_draft', { id: 'REQ-01', report: '# pm 评审' }, asRole('maniu-pm'))
    await callTool(spec, 'requirement_review_draft', { id: 'REQ-01', report: '# manager 评审' }, asRole('maniu-manager'))

    await expect(callTool(spec, 'requirement_review_draft', { id: 'REQ-01', report: '# 第三轮' }, asRole('maniu-manager')))
      .rejects.toThrow(/上一轮评审后正文未改稿/)
    expect(read(spec, 'REQ-01').reviews.map(review => review.round)).toEqual([1, 2])
  })

  it('全岗评齐后改稿把两轮一并标采纳，允许下一轮评审', async () => {
    const spec = await multiRoleRepo()
    await callTool(spec, 'requirement_review_draft', { id: 'REQ-01', report: '# pm 评审' }, asRole('maniu-pm'))
    await callTool(spec, 'requirement_review_draft', { id: 'REQ-01', report: '# manager 评审' }, asRole('maniu-manager'))

    const at = '2099-01-01T00:00:00Z'
    reviseRequirement(spec, 'REQ-01', { content: '# 佣金改造\n\n两岗意见已采纳。', at })
    expect(read(spec, 'REQ-01').reviews.map(review => review.decision)).toEqual(['accepted', 'accepted'])

    const next = await callTool(spec, 'requirement_review_draft', { id: 'REQ-01', report: '# 新一轮' }, asRole('maniu-pm'))
    expect(next.round).toBe(3)
  })
})

describe('需求改稿', () => {
  const REVISED = '# 佣金改造\n\n自营免佣；代发保持原费率。'

  it('新正文覆盖同名文件，旧正文与新正文各留一份快照', async () => {
    const { spec } = makeRepo()
    await call(spec, { title: '佣金改造', content: CONTENT })

    const result = await callTool(spec, 'requirement_revise', { id: 'REQ-01', content: REVISED })
    expect(result).toMatchObject({ requirement_id: 'REQ-01', version: 2, backfilled: false })
    expect(readFileSync(join(spec, 'requirements', 'REQ-01.md'), 'utf8')).toBe(REVISED)
    expect(readFileSync(requirementVersionPath(spec, 'REQ-01', 1), 'utf8')).toBe(CONTENT)
    expect(readFileSync(requirementVersionPath(spec, 'REQ-01', 2), 'utf8')).toBe(REVISED)

    const requirement = read(spec, 'REQ-01')
    expect(requirement.state).toBe('draft')
    expect(requirement.versions.map(version => version.n)).toEqual([1, 2])
  })

  it('旧需求没有版本表时先补 v1，再写新版本', async () => {
    const { spec } = makeRepo()
    saveRequirement(spec, Requirement.parse({
      id: 'REQ-01',
      title: '旧需求',
      opened_at: '2026-11-13T09:00:00+08:00',
    }))
    writeFileSync(join(spec, 'requirements', 'REQ-01.md'), CONTENT, 'utf8')

    const result = await callTool(spec, 'requirement_revise', { id: 'REQ-01', content: REVISED })
    expect(result).toMatchObject({ version: 2, backfilled: true })
    expect(readFileSync(requirementVersionPath(spec, 'REQ-01', 1), 'utf8')).toBe(CONTENT)
    expect(readFileSync(requirementVersionPath(spec, 'REQ-01', 2), 'utf8')).toBe(REVISED)
    expect(read(spec, 'REQ-01').versions.map(version => version.n)).toEqual([1, 2])
  })

  it('元数据写失败时还原正文并删掉本次快照', async () => {
    const { spec } = makeRepo()
    await call(spec, { title: '佣金改造', content: CONTENT })

    expect(() => reviseRequirement(spec, 'REQ-01', { content: REVISED, at: '昨天' })).toThrow()
    expect(readFileSync(join(spec, 'requirements', 'REQ-01.md'), 'utf8')).toBe(CONTENT)
    expect(existsSync(requirementVersionPath(spec, 'REQ-01', 2))).toBe(false)
    expect(read(spec, 'REQ-01').versions.map(version => version.n)).toEqual([1])
  })

  it('非起草态拒绝改稿，正文不动', async () => {
    const { spec } = makeRepo()
    await call(spec, { title: '佣金改造', content: CONTENT })
    saveRequirement(spec, { ...read(spec, 'REQ-01'), state: 'confirmed' })

    await expect(callTool(spec, 'requirement_revise', { id: 'REQ-01', content: REVISED }))
      .rejects.toThrow(/只有起草态/)
    expect(readFileSync(join(spec, 'requirements', 'REQ-01.md'), 'utf8')).toBe(CONTENT)
  })

  it('edits 局部替换唯一命中时只改那一段，其余正文原样保留', async () => {
    const { spec } = makeRepo()
    await call(spec, { title: '佣金改造', content: CONTENT })

    const result = await callTool(spec, 'requirement_revise', {
      id: 'REQ-01',
      edits: [{ old_text: '代发订单保持现状。', new_text: '代发订单也按新费率结算。' }],
    })

    expect(result).toMatchObject({ requirement_id: 'REQ-01', version: 2 })
    const doc = readFileSync(join(spec, 'requirements', 'REQ-01.md'), 'utf8')
    expect(doc).toContain('# 佣金改造')
    expect(doc).toContain('自营订单不该按下限兜底，代发订单也按新费率结算。')
    expect(doc).not.toContain('代发订单保持现状。')
    expect(readFileSync(requirementVersionPath(spec, 'REQ-01', 2), 'utf8')).toBe(doc)
  })

  it('edits 未命中或多处命中都拒绝写盘，并指出第几条', async () => {
    const { spec } = makeRepo()
    await call(spec, { title: '佣金改造', content: '同一句\n\n同一句' })

    await expect(callTool(spec, 'requirement_revise', {
      id: 'REQ-01',
      edits: [{ old_text: '不存在的原文', new_text: 'x' }],
    })).rejects.toThrow('第 1 条 edits 未找到匹配原文，请先 file_read 核对')

    await expect(callTool(spec, 'requirement_revise', {
      id: 'REQ-01',
      edits: [{ old_text: '同一句', new_text: 'x' }],
    })).rejects.toThrow('第 1 条 edits 匹配到多处，请补充前后文使其唯一')

    expect(readFileSync(join(spec, 'requirements', 'REQ-01.md'), 'utf8')).toBe('同一句\n\n同一句')
  })

  it('content 与 edits 必须且只能传其一', async () => {
    const { spec } = makeRepo()
    await call(spec, { title: '佣金改造', content: CONTENT })

    await expect(callTool(spec, 'requirement_revise', { id: 'REQ-01' }))
      .rejects.toThrow(/content 与 edits 必须且只能传其一/)
    await expect(callTool(spec, 'requirement_revise', {
      id: 'REQ-01',
      content: REVISED,
      edits: [{ old_text: '佣金', new_text: '费率' }],
    })).rejects.toThrow(/content 与 edits 必须且只能传其一/)
  })

  it('全量正文缩水超过三成时拒绝写盘，confirm_shrink 才放行', async () => {
    const { spec } = makeRepo()
    const long = `# 长需求\n\n${'甲'.repeat(4000)}`
    await call(spec, { title: '长需求', content: long })
    const shrunk = `# 长需求\n\n${'乙'.repeat(1000)}`

    await expect(callTool(spec, 'requirement_revise', { id: 'REQ-01', content: shrunk }))
      .rejects.toThrow(/缩水超过 30%/)
    expect(readFileSync(join(spec, 'requirements', 'REQ-01.md'), 'utf8')).toBe(long)

    const result = await callTool(spec, 'requirement_revise', {
      id: 'REQ-01',
      content: shrunk,
      confirm_shrink: true,
    })
    expect(result).toMatchObject({ version: 2 })
    expect(readFileSync(join(spec, 'requirements', 'REQ-01.md'), 'utf8')).toBe(shrunk)
  })

  it('草稿修改提案支持 edits 局部替换，提案基线仍是当前正文', async () => {
    const { spec } = makeRepo()
    await call(spec, { title: '佣金改造', content: CONTENT })

    const result = await callTool(spec, 'requirement_patch_propose', {
      target: 'REQ-01',
      edits: [{ old_text: '代发订单保持现状。', new_text: '代发订单同步调整。' }],
      analysis: '只调整代发口径',
    })

    expect(result).toMatchObject({ mode: 'patch', target: 'REQ-01' })
    const proposal = readFileSync(join(spec, 'proposals', 'P-01.yaml'), 'utf8')
    expect(proposal).toContain('代发订单同步调整。')
    expect(proposal).toContain('代发订单保持现状。')
    expect(readFileSync(join(spec, 'requirements', 'REQ-01.md'), 'utf8')).toBe(CONTENT)
  })

  it('改稿把待处理评审标为采纳并关联新版本，已终态轮次不动', async () => {
    const { spec } = makeRepo()
    await call(spec, { title: '佣金改造', content: CONTENT })
    await callTool(spec, 'requirement_review_draft', { id: 'REQ-01', report: '# 第 1 轮' })
    decideRequirementReview(spec, 'REQ-01', {
      round: 1, decision: 'rejected', at: '2026-11-17T12:00:00+08:00', note: '不采纳',
    })
    await callTool(spec, 'requirement_review_draft', { id: 'REQ-01', report: '# 第 2 轮' })

    const at = '2026-11-18T10:00:00+08:00'
    const result = reviseRequirement(spec, 'REQ-01', { content: REVISED, at })

    const reviews = read(spec, 'REQ-01').reviews
    expect(reviews[0]).toMatchObject({ round: 1, decision: 'rejected', decision_note: '不采纳' })
    expect(reviews[0]?.applied_version).toBeUndefined()
    expect(reviews[1]).toMatchObject({
      round: 2, decision: 'accepted', decided_at: at, applied_version: result.version,
    })
    expect(reviews[1]?.report).toBe('requirements/REQ-01/reviews/R2.md')
  })
})

describe('需求落盘回滚', () => {
  it('元数据写失败时删掉刚写的正文与快照，磁盘上不留半截需求', () => {
    const { spec } = makeRepo()

    expect(() => createRequirement(spec, {
      title: '坏需求',
      content: CONTENT,
      opened_at: '昨天',
    })).toThrow()

    expect(existsSync(join(spec, 'requirements', 'REQ-01.md'))).toBe(false)
    expect(existsSync(join(spec, 'requirements', 'REQ-01.yaml'))).toBe(false)
    expect(existsSync(requirementVersionPath(spec, 'REQ-01', 1))).toBe(false)
  })
})

describe('已确认需求 S 级轻量修补（requirement_amend）', () => {
  function seedConfirmed(spec: string, options: { withNewFields?: boolean } = {}): void {
    mkdirSync(join(spec, 'requirements'), { recursive: true })
    writeFileSync(join(spec, 'requirements', 'REQ-01.md'), CONTENT, 'utf8')
    const base = {
      id: 'REQ-01',
      title: '佣金改造',
      state: 'confirmed' as const,
      opened_at: '2026-11-13T09:00:00+08:00',
      confirmed_at: '2026-11-14T10:00:00+08:00',
      approved_at: '2026-11-14T10:00:00+08:00',
      approved_version: 1,
      versions: [{ n: 1, at: '2026-11-13T09:00:00+08:00' }],
      reviews: [{
        round: 1,
        at: '2026-11-13T10:00:00+08:00',
        report: 'requirements/REQ-01/reviews/R1.md',
        decision: 'rejected' as const,
      }],
    }
    if (options.withNewFields === false) {
      // 直接写旧版 YAML，不含 amendCount 与 amendments 字段。
      writeFileSync(join(spec, 'requirements', 'REQ-01.yaml'), stringifyYaml(base), 'utf8')
      return
    }
    saveRequirement(spec, Requirement.parse(base))
  }

  it('正常 S 级修补保持 confirmed、不重走评审、不新建 REQ，更新正文并在文末追加 [S级微调] 日志', async () => {
    const { spec } = makeRepo()
    seedConfirmed(spec)

    const updatedBody = '# 佣金改造\n\n自营订单不该按下限兜底，报销表单新增发票号字段。'
    const result = await callTool(spec, 'requirement_amend', {
      id: 'REQ-01',
      summary: '报销表单新增发票号字段',
      content: updatedBody,
      affected_files: ['src/form.tsx', 'src/form.spec.ts'],
    }, asRole('maniu-intake'))

    expect(result).toMatchObject({
      ok: true,
      requirement_id: 'REQ-01',
      state: 'confirmed',
      amendCount: 1,
      consistencyThreshold: REQUIREMENT_AMEND_CONSISTENCY_THRESHOLD,
      needsConsistencyCheck: false,
    })
    expect(String(result.changelogEntry)).toMatch(/^- \[S级微调\] \d{4}-\d{2}-\d{2} 报销表单新增发票号字段$/)
    expect(readdirSync(join(spec, 'requirements')).filter(name => /^REQ-\d+\.yaml$/.test(name))).toEqual(['REQ-01.yaml'])

    const doc = readFileSync(join(spec, 'requirements', 'REQ-01.md'), 'utf8')
    expect(doc).toContain('报销表单新增发票号字段')
    expect(doc).toContain('## 变更记录')
    expect(doc).toContain(String(result.changelogEntry))
    expect(doc.endsWith('\n')).toBe(true)

    const requirement = read(spec, 'REQ-01')
    expect(requirement.state).toBe('confirmed')
    expect(requirement.approved_version).toBe(1)
    expect(requirement.versions).toHaveLength(1)
    expect(requirement.reviews).toHaveLength(1)
    expect(requirement.amendCount).toBe(1)
    expect(requirement.amendments).toHaveLength(1)
    expect(requirement.amendments?.[0]).toMatchObject({
      summary: '报销表单新增发票号字段',
      files: ['src/form.tsx', 'src/form.spec.ts'],
      actor: 'maniu-intake',
    })
  })

  it('连续多次修补不重复生成变更记录标题，且保留历史 [S级微调] 行', () => {
    const { spec } = makeRepo()
    seedConfirmed(spec)

    const first = amendRequirement(spec, 'REQ-01', {
      content: '# 佣金改造\n\n第一次微调正文。',
      summary: '新增发票号字段',
      at: '2026-11-22T10:00:00+08:00',
    })
    const docAfterFirst = readFileSync(join(spec, 'requirements', 'REQ-01.md'), 'utf8')
    expect(first.amendCount).toBe(1)

    // 场景 A：调用方带着上次已含变更记录的全文再修补。
    const second = amendRequirement(spec, 'REQ-01', {
      content: docAfterFirst.replace('第一次微调正文。', '第二次微调正文。'),
      summary: '调整提交按钮文案',
      at: '2026-11-22T11:00:00+08:00',
    })
    expect(second.amendCount).toBe(2)

    // 场景 B：调用方只给新正文（未带旧变更记录区块），历史记录仍应保留。
    const third = amendRequirement(spec, 'REQ-01', {
      content: '# 佣金改造\n\n第三次微调正文。',
      summary: '补充必填提示',
      at: '2026-11-22T12:00:00+08:00',
    })
    expect(third.amendCount).toBe(3)

    const finalDoc = readFileSync(join(spec, 'requirements', 'REQ-01.md'), 'utf8')
    expect(finalDoc.match(/^## 变更记录$/gm)).toHaveLength(1)
    expect(finalDoc).toContain('- [S级微调] 2026-11-22 新增发票号字段')
    expect(finalDoc).toContain('- [S级微调] 2026-11-22 调整提交按钮文案')
    expect(finalDoc).toContain('- [S级微调] 2026-11-22 补充必填提示')
  })

  it('旧 YAML 无 amendCount 与 amendments 字段时兼容可读且可从 1 累加', async () => {
    const { spec } = makeRepo()
    seedConfirmed(spec, { withNewFields: false })

    const legacy = read(spec, 'REQ-01')
    expect(legacy.amendCount).toBeUndefined()
    expect(legacy.amendments).toBeUndefined()

    const result = await callTool(spec, 'requirement_amend', {
      id: 'REQ-01',
      summary: '兼容旧需求微调',
      content: '# 佣金改造\n\n兼容旧 YAML 的正文更新。',
    })
    expect(result).toMatchObject({ ok: true, amendCount: 1, state: 'confirmed' })
    expect(read(spec, 'REQ-01').amendCount).toBe(1)
  })

  it('非 confirmed 状态（draft / released / closed）或需求不存在时拒绝写入，磁盘不动', async () => {
    const { spec } = makeRepo()
    await expect(callTool(spec, 'requirement_amend', {
      id: 'REQ-99',
      summary: '不存在',
      content: CONTENT,
    })).rejects.toThrow(/读不到需求 REQ-99/)

    seedConfirmed(spec)
    for (const state of ['draft', 'released', 'closed'] as const) {
      saveRequirement(spec, { ...read(spec, 'REQ-01'), state })
      await expect(callTool(spec, 'requirement_amend', {
        id: 'REQ-01',
        summary: '尝试越权微调',
        content: '# 篡改后的正文',
      })).rejects.toThrow(/只有已确认（confirmed）的需求/)
      expect(readFileSync(join(spec, 'requirements', 'REQ-01.md'), 'utf8')).toBe(CONTENT)
      expect(read(spec, 'REQ-01').amendCount).toBeUndefined()
    }
  })

  it('元数据写失败时还原正文，不留半成品', () => {
    const { spec } = makeRepo()
    seedConfirmed(spec)

    expect(() => amendRequirement(spec, 'REQ-01', {
      content: '# 佣金改造\n\n坏时间写入测试',
      summary: '坏时间',
      at: '昨天',
    })).toThrow()
    expect(readFileSync(join(spec, 'requirements', 'REQ-01.md'), 'utf8')).toBe(CONTENT)
    expect(read(spec, 'REQ-01').amendCount).toBeUndefined()
  })

  it('运行时升级护栏：触碰不可逆、超文件上限、权限/schema 破坏或新轨/架构变更时拒绝写盘并给出 M/L 级升级建议', async () => {
    const { spec } = makeRepo()
    seedConfirmed(spec)
    const beforeYaml = readFileSync(join(spec, 'requirements', 'REQ-01.yaml'), 'utf8')

    // 1. 不可逆项非空 -> 升级 M
    const irreversibleRes = await callTool(spec, 'requirement_amend', {
      id: 'REQ-01',
      summary: '删除历史账单字段',
      content: '# 改正文',
      irreversible: ['删除数据库 bill_archive 列'],
    })
    expect(irreversibleRes).toMatchObject({
      ok: false,
      rejected: true,
      requirement_id: 'REQ-01',
      escalateTo: 'M',
    })
    expect(String(irreversibleRes.reason)).toContain('不可逆')

    // 2. 影响文件数超过 S 级上限（> 3） -> 升级 M
    const tooManyFilesRes = await callTool(spec, 'requirement_amend', {
      id: 'REQ-01',
      summary: '跨多模块修改',
      content: '# 改正文',
      affected_files: ['a.ts', 'b.ts', 'c.ts', 'd.ts'],
    })
    expect(tooManyFilesRes).toMatchObject({ ok: false, rejected: true, escalateTo: 'M' })
    expect(String(tooManyFilesRes.reason)).toContain(String(S_GRADE_MAX_FILES))

    // 3. 权限模型 / 数据 schema 破坏性变更 -> 升级 M
    const schemaRes = await callTool(spec, 'requirement_amend', {
      id: 'REQ-01',
      summary: '重构角色权限模型',
      content: '# 改正文',
      schema_or_permission_change: true,
    })
    expect(schemaRes).toMatchObject({ ok: false, rejected: true, escalateTo: 'M' })

    // 4. 引入新交付轨 -> 升级 L
    const newTrackRes = await callTool(spec, 'requirement_amend', {
      id: 'REQ-01',
      summary: '新增桌面客户端',
      content: '# 改正文',
      new_track: 'desktop',
    })
    expect(newTrackRes).toMatchObject({ ok: false, rejected: true, escalateTo: 'L' })

    // 5. 架构级变更（与 M 级触发项并存时优先升级 L） -> 升级 L
    const archRes = await callTool(spec, 'requirement_amend', {
      id: 'REQ-01',
      summary: '架构重构并改多文件',
      content: '# 改正文',
      architecture_change: true,
      affected_files: ['1.ts', '2.ts', '3.ts', '4.ts'],
    })
    expect(archRes).toMatchObject({ ok: false, rejected: true, escalateTo: 'L' })
    expect((archRes.reasons as string[]).length).toBe(2)

    // 任何升级拦截都不写盘
    expect(readFileSync(join(spec, 'requirements', 'REQ-01.md'), 'utf8')).toBe(CONTENT)
    expect(readFileSync(join(spec, 'requirements', 'REQ-01.yaml'), 'utf8')).toBe(beforeYaml)

    // 边界：恰好 3 个文件且无红线时允许通过
    const boundaryOk = await callTool(spec, 'requirement_amend', {
      id: 'REQ-01',
      summary: '恰好触及 3 个文件微调',
      content: '# 佣金改造\n\n三文件边界放行。',
      affected_files: ['a.ts', 'b.ts', 'c.ts', 'a.ts'],
    })
    expect(boundaryOk).toMatchObject({ ok: true, amendCount: 1 })
  })

  it.skipIf(!HAS_GIT)('工作区实际改动 4 个文件而模型只自报 1 个：仍按 S 级上限拦截，并列出实际文件', async () => {
    const { repo, spec } = makeGitRepo()
    seedConfirmed(spec)
    for (const name of ['a.ts', 'b.ts', 'c.ts', 'd.ts']) writeFileSync(join(repo, name), 'x', 'utf8')

    const result = await callTool(spec, 'requirement_amend', {
      id: 'REQ-01',
      summary: '只改一个文件',
      content: '# 佣金改造\n\n实际改了四个文件。',
      affected_files: ['a.ts'],
    })

    expect(result).toMatchObject({ ok: false, rejected: true, escalateTo: 'M' })
    const reasons = (result.reasons as string[]).join('；')
    expect(reasons).toContain('工作区实际改动')
    for (const name of ['b.ts', 'c.ts', 'd.ts']) expect(reasons).toContain(name)
    expect([...(result.workspace_files as string[])].sort()).toEqual(['a.ts', 'b.ts', 'c.ts', 'd.ts'])
    // 拦截不写盘
    expect(readFileSync(join(spec, 'requirements', 'REQ-01.md'), 'utf8')).toBe(CONTENT)

    // 完全不自报时护栏同样生效，并明确写出「模型自报：无」。
    const undeclared = await callTool(spec, 'requirement_amend', {
      id: 'REQ-01',
      summary: '不自报任何文件',
      content: '# 佣金改造\n\n实际改了四个文件。',
    })
    expect(undeclared).toMatchObject({ ok: false, rejected: true, escalateTo: 'M' })
    expect((undeclared.reasons as string[]).join('；')).toContain('模型自报：无')
  })

  it.skipIf(!HAS_GIT)('实际改动与自报合并后不超过 3 个 → 允许，落盘 files 用同一并集', async () => {
    const { repo, spec } = makeGitRepo()
    seedConfirmed(spec)
    mkdirSync(join(repo, 'src'), { recursive: true })
    writeFileSync(join(repo, 'src', 'a.ts'), 'x', 'utf8')
    writeFileSync(join(repo, 'src', 'b.ts'), 'x', 'utf8')

    const result = await callTool(spec, 'requirement_amend', {
      id: 'REQ-01',
      summary: '三文件内微调',
      content: '# 佣金改造\n\n并集恰好三个文件。',
      affected_files: ['src/a.ts', 'src/c.ts'],
    })

    expect(result).toMatchObject({ ok: true, amendCount: 1 })
    expect(read(spec, 'REQ-01').amendments?.[0]?.files).toEqual(['src/a.ts', 'src/c.ts', 'src/b.ts'])
  })

  it.skipIf(!HAS_GIT)('只在 .spec 下改 4 个文件 + 自报 1 个 → 规格库改动不计入，允许', async () => {
    const { spec } = makeGitRepo()
    seedConfirmed(spec)
    mkdirSync(join(spec, 'tmp'), { recursive: true })
    for (const name of ['x1.yaml', 'x2.yaml', 'x3.yaml', 'x4.yaml']) {
      writeFileSync(join(spec, 'tmp', name), 'x', 'utf8')
    }

    const result = await callTool(spec, 'requirement_amend', {
      id: 'REQ-01',
      summary: '仅规格库内部改动',
      content: '# 佣金改造\n\n规格库改动不算代码范围。',
      affected_files: ['src/only.ts'],
    })

    expect(result).toMatchObject({ ok: true, amendCount: 1 })
    expect(read(spec, 'REQ-01').amendments?.[0]?.files).toEqual(['src/only.ts'])
  })

  it.skipIf(!TMP_OUTSIDE_GIT)('非 git 目录只看模型自报：磁盘上 4 个改动不影响 S 级判定', async () => {
    const { repo, spec } = makeRepo()
    seedConfirmed(spec)
    for (const name of ['a.ts', 'b.ts', 'c.ts', 'd.ts']) writeFileSync(join(repo, name), 'x', 'utf8')

    const result = await callTool(spec, 'requirement_amend', {
      id: 'REQ-01',
      summary: '非 git 目录只认自报',
      content: '# 佣金改造\n\n读不到工作区就退回自报。',
      affected_files: ['a.ts'],
    })

    expect(result).toMatchObject({ ok: true, amendCount: 1 })
    expect(read(spec, 'REQ-01').amendments?.[0]?.files).toEqual(['a.ts'])
  })

  it('累计修补达到默认阈值（5 次）时明确返回 needsConsistencyCheck: true 与核对提醒', async () => {
    const { spec } = makeRepo()
    seedConfirmed(spec)

    for (let i = 1; i < REQUIREMENT_AMEND_CONSISTENCY_THRESHOLD; i += 1) {
      const step = await callTool(spec, 'requirement_amend', {
        id: 'REQ-01',
        summary: `微调 ${String(i)}`,
        content: `# 佣金改造\n\n第 ${String(i)} 次微调正文。`,
      })
      expect(step).toMatchObject({
        ok: true,
        amendCount: i,
        needsConsistencyCheck: false,
      })
      expect(step.consistencyNote).toBeUndefined()
    }

    const fifth = await callTool(spec, 'requirement_amend', {
      id: 'REQ-01',
      summary: '微调 5',
      content: '# 佣金改造\n\n第 5 次微调正文。',
    })
    expect(fifth).toMatchObject({
      ok: true,
      amendCount: 5,
      consistencyThreshold: 5,
      needsConsistencyCheck: true,
    })
    expect(String(fifth.consistencyNote)).toContain('一致性核对')
    expect(String(fifth.note)).toContain('一致性核对')
    expect(read(spec, 'REQ-01').amendCount).toBe(5)
    expect(read(spec, 'REQ-01').amendments).toHaveLength(5)
  })
})
