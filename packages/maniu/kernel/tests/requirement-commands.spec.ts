/**
 * 三条需求人机命令的行为测：状态流转的每条边与它的前置条件。
 *
 * 与 `proposal_approve`、`contract_sign` 同档：模型拿不到这三条命令，
 * 所以这里只测命令面本身；工具面的缺席由 `surface.spec.ts` 钉住。
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

import { createRequirementApproveCommand } from '../src/commands/requirement-approve.js'
import { createRequirementCloseCommand } from '../src/commands/requirement-close.js'
import { createRequirementImportCommand } from '../src/commands/requirement-import.js'
import { createRequirementReleaseCommand } from '../src/commands/requirement-release.js'
import { createRequirementReviewDecideCommand } from '../src/commands/requirement-review-decide.js'
import { loadRequirement, requirementVersionPath, reviseRequirement, reviewStaleReason, saveRequirement } from '../src/kernel/requirement-store.js'
import { saveTask } from '../src/kernel/task-store.js'
import { Requirement } from '../src/schema/spec.js'
import type { RequirementState, TaskState } from '../src/schema/spec.js'

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

function makeSpec(): string {
  const repo = mkdtempSync(join(tmpdir(), 'lcoder-requirement-cmd-'))
  dirs.push(repo)
  const root = join(repo, '.spec')
  mkdirSync(join(root, 'requirements'), { recursive: true })
  mkdirSync(join(root, 'tasks'), { recursive: true })
  return root
}

function writeRequirement(root: string, state: RequirementState = 'draft', withDocument = true): Requirement {
  const requirement = Requirement.parse({
    id: 'REQ-01',
    title: '支持自营与代发两种佣金',
    state,
    options: [{ name: '加参数', summary: '增加可选第三参数' }],
    opened_at: '2026-11-13T09:00:00+08:00',
  })
  saveRequirement(root, requirement)
  if (withDocument) writeFileSync(join(root, 'requirements', 'REQ-01.md'), '# 佣金改造\n', 'utf8')
  return requirement
}

function addReview(root: string, round = 1, decision?: 'accepted' | 'rejected' | 'pending'): void {
  const requirement = loadRequirement(root, 'REQ-01')
  const relative = `requirements/REQ-01/reviews/R${String(round)}.md`
  mkdirSync(join(root, 'requirements', 'REQ-01', 'reviews'), { recursive: true })
  writeFileSync(join(root, relative), '# 评审报告\n', 'utf8')
  saveRequirement(root, {
    ...requirement,
    reviews: [...requirement.reviews, {
      round,
      at: AT,
      report: relative,
      ...(decision === undefined ? {} : { decision }),
    }],
  })
}

function writeTask(root: string, id: string, state: TaskState, requirement = 'REQ-01'): void {
  saveTask(root, {
    id,
    title: `任务 ${id}`,
    description: '',
    attachments: [],
    grade: 'B',
    state,
    rules: [],
    requirement,
    depends_on: [],
    scope: { irreversible: [], allowed_paths: [] },
    evidence_required: [],
    opened_at: '2026-11-13T10:00:00+08:00',
    closed_at: null,
  })
}

const AT = '2026-11-13T12:00:00+08:00'
const approve = (root: string, raw: string) => createRequirementApproveCommand(root, () => AT).handler({ rawInput: raw })
const release = (root: string, raw: string) => createRequirementReleaseCommand(root, () => AT).handler({ rawInput: raw })
const close = (root: string, raw: string) => createRequirementCloseCommand(root, () => AT).handler({ rawInput: raw })
const decide = (root: string, raw: string) => createRequirementReviewDecideCommand(root, () => AT).handler({ rawInput: raw })
const importDoc = (root: string, raw: string) => createRequirementImportCommand(root, () => AT).handler({ rawInput: raw })

describe('需求确认命令', () => {
  it('起草态、有正文且有一轮评审：写状态、确认时刻与批准版本，旧需求补 v1', () => {
    const root = makeSpec()
    const before = writeRequirement(root)
    addReview(root, 1, 'accepted')

    const result = approve(root, 'REQ-01')
    expect(result).toMatchObject({ kind: 'success' })
    expect(result.kind === 'success' ? result.text : '').toContain('批准版本 v1')
    const after = loadRequirement(root, 'REQ-01')
    expect(after.state).toBe('confirmed')
    expect(after.confirmed_at).toBe(AT)
    expect(after.approved_at).toBe(AT)
    expect(after.approved_version).toBe(1)
    expect(after.versions).toEqual([{ n: 1, at: AT }])
    expect(readFileSync(requirementVersionPath(root, 'REQ-01', 1), 'utf8')).toBe('# 佣金改造\n')
    expect({ ...after, state: 'draft', confirmed_at: undefined, approved_at: undefined, approved_version: undefined, versions: [], reviews: [] }).toEqual(before)
  })

  it('至少一轮评审才允许过审，没有评审时拒绝且状态不动', () => {
    const root = makeSpec()
    writeRequirement(root)

    const result = approve(root, 'REQ-01')
    expect(result).toMatchObject({ kind: 'error' })
    expect(result.kind === 'error' ? result.text : '').toContain('还没有评审记录')
    expect(loadRequirement(root, 'REQ-01').state).toBe('draft')
  })

  it('有未决评审时拒绝过审，按轮次升序列出未处理轮次', () => {
    const root = makeSpec()
    writeRequirement(root)
    addReview(root, 1)
    addReview(root, 2, 'pending')

    const result = approve(root, 'REQ-01')
    expect(result).toMatchObject({ kind: 'error' })
    const text = result.kind === 'error' ? result.text : ''
    expect(text).toContain('尚有未处理的评审（R1、R2）')
    expect(text).toContain('采纳并修改需求')
    expect(text).toContain('放弃本轮意见')
    expect(loadRequirement(root, 'REQ-01').state).toBe('draft')
  })

  it('全部评审已放弃时放行过审', () => {
    const root = makeSpec()
    writeRequirement(root)
    addReview(root, 1, 'rejected')
    addReview(root, 2, 'rejected')

    expect(approve(root, 'REQ-01')).toMatchObject({ kind: 'success' })
    expect(loadRequirement(root, 'REQ-01').state).toBe('confirmed')
  })

  it('改稿自动把未决轮次标为 accepted 后放行过审', () => {
    const root = makeSpec()
    writeRequirement(root)
    addReview(root, 1, 'pending')

    const revised = reviseRequirement(root, 'REQ-01', {
      content: '# 佣金改造\n\n已采纳意见后改稿。\n',
      at: '2026-11-13T13:00:00+08:00',
    })
    expect(revised.requirement.reviews[0]).toMatchObject({
      decision: 'accepted', applied_version: revised.version,
    })
    expect(approve(root, 'REQ-01')).toMatchObject({ kind: 'success' })
    expect(loadRequirement(root, 'REQ-01').state).toBe('confirmed')
  })

  it('已有版本时批准版本指向当前正文；正文与最新快照不一致时追加一版', () => {
    const root = makeSpec()
    writeRequirement(root)
    mkdirSync(join(root, 'requirements', 'REQ-01', 'versions'), { recursive: true })
    writeFileSync(requirementVersionPath(root, 'REQ-01', 1), '# 旧正文\n', 'utf8')
    saveRequirement(root, {
      ...loadRequirement(root, 'REQ-01'),
      versions: [{ n: 1, at: '2026-11-13T10:00:00+08:00' }],
    })
    addReview(root, 1, 'accepted')
    writeFileSync(join(root, 'requirements', 'REQ-01.md'), '# 新正文\n', 'utf8')

    const result = approve(root, 'REQ-01')
    expect(result).toMatchObject({ kind: 'success' })
    const after = loadRequirement(root, 'REQ-01')
    expect(after.approved_version).toBe(2)
    expect(after.versions.map(version => version.n)).toEqual([1, 2])
    expect(readFileSync(requirementVersionPath(root, 'REQ-01', 2), 'utf8')).toBe('# 新正文\n')
  })

  it('正文不存在时拒绝确认', () => {
    const root = makeSpec()
    writeRequirement(root, 'draft', false)

    const result = approve(root, 'REQ-01')
    expect(result).toMatchObject({ kind: 'error' })
    expect(result.kind === 'error' ? result.text : '').toContain('还没有正文')
    expect(loadRequirement(root, 'REQ-01').state).toBe('draft')
  })

  it('非起草态拒绝重复确认', () => {
    const root = makeSpec()
    writeRequirement(root, 'confirmed')

    const result = approve(root, 'REQ-01')
    expect(result).toMatchObject({ kind: 'error' })
    expect(result.kind === 'error' ? result.text : '').toContain('只有起草态')
  })

  it('编号缺失或不存在都报人话', () => {
    const root = makeSpec()
    expect(approve(root, '')).toMatchObject({ kind: 'error' })
    expect(approve(root, 'REQ-09')).toMatchObject({ kind: 'error' })
    expect(approve(root, 'P-01')).toMatchObject({ kind: 'error' })
  })
})

describe('需求发布命令', () => {
  it('已确认且关联任务全部收口：标为已上线并写发布时刻', () => {
    const root = makeSpec()
    writeRequirement(root, 'confirmed')
    writeTask(root, 'T-01', 'closed')
    writeTask(root, 'T-02', 'closed')

    const result = release(root, 'REQ-01')
    expect(result).toMatchObject({ kind: 'success' })
    const after = loadRequirement(root, 'REQ-01')
    expect(after.state).toBe('released')
    expect(after.released_at).toBe(AT)
  })

  it('没有关联任务时拒绝，并提示先拆任务', () => {
    const root = makeSpec()
    writeRequirement(root, 'confirmed')

    const result = release(root, 'REQ-01')
    expect(result).toMatchObject({ kind: 'error' })
    expect(result.kind === 'error' ? result.text : '').toContain('还没有关联任务')
    expect(loadRequirement(root, 'REQ-01').state).toBe('confirmed')
  })

  it('还有未关闭任务时拒绝，并列出任务编号与状态', () => {
    const root = makeSpec()
    writeRequirement(root, 'confirmed')
    writeTask(root, 'T-01', 'closed')
    writeTask(root, 'T-02', 'implementing')
    writeTask(root, 'T-03', 'verifying')

    const result = release(root, 'REQ-01')
    expect(result).toMatchObject({ kind: 'error' })
    const text = result.kind === 'error' ? result.text : ''
    expect(text).toContain('T-02（implementing）')
    expect(text).toContain('T-03（verifying）')
    expect(text).not.toContain('T-01')
  })

  it('未确认的需求不能发布', () => {
    const root = makeSpec()
    writeRequirement(root, 'draft')
    writeTask(root, 'T-01', 'closed')

    const result = release(root, 'REQ-01')
    expect(result).toMatchObject({ kind: 'error' })
    expect(result.kind === 'error' ? result.text : '').toContain('只有已确认')
  })
})

describe('需求关闭命令', () => {
  it('起草态可以直接关闭，写关闭时刻', () => {
    const root = makeSpec()
    writeRequirement(root, 'draft')

    const result = close(root, 'REQ-01')
    expect(result).toMatchObject({ kind: 'success' })
    expect(loadRequirement(root, 'REQ-01')).toMatchObject({ state: 'closed', closed_at: AT })
  })

  it('已确认的需求可以关闭', () => {
    const root = makeSpec()
    writeRequirement(root, 'confirmed')

    expect(close(root, 'REQ-01')).toMatchObject({ kind: 'success' })
    expect(loadRequirement(root, 'REQ-01').state).toBe('closed')
  })

  it('关联任务仍在途时拒绝关闭，列出任务编号与状态', () => {
    const root = makeSpec()
    writeRequirement(root, 'confirmed')
    writeTask(root, 'T-01', 'drafting')
    writeTask(root, 'T-02', 'closed')
    writeTask(root, 'T-03', 'implementing')

    const result = close(root, 'REQ-01')
    expect(result).toMatchObject({ kind: 'error' })
    const text = result.kind === 'error' ? result.text : ''
    expect(text).toContain('T-01（drafting）')
    expect(text).toContain('T-03（implementing）')
    expect(text).not.toContain('T-02')
    expect(text).toContain('请先处理或作废这些任务后再关闭需求')
    expect(loadRequirement(root, 'REQ-01').state).toBe('confirmed')
  })

  it('关联任务全部收口，或其它需求的任务在途时，允许关闭', () => {
    const root = makeSpec()
    writeRequirement(root, 'confirmed')
    writeTask(root, 'T-01', 'closed')

    expect(close(root, 'REQ-01')).toMatchObject({ kind: 'success' })

    const other = makeSpec()
    writeRequirement(other, 'confirmed')
    writeTask(other, 'T-09', 'implementing', 'REQ-02')

    expect(close(other, 'REQ-01')).toMatchObject({ kind: 'success' })
    expect(loadRequirement(other, 'REQ-01').state).toBe('closed')
  })

  it('已关闭的需求不再重复关闭', () => {
    const root = makeSpec()
    writeRequirement(root, 'closed')

    const result = close(root, 'REQ-01')
    expect(result).toMatchObject({ kind: 'error' })
    expect(result.kind === 'error' ? result.text : '').toContain('不需要重复关闭')
  })

  it('已上线是终态，拒绝关闭', () => {
    const root = makeSpec()
    writeRequirement(root, 'released')

    const result = close(root, 'REQ-01')
    expect(result).toMatchObject({ kind: 'error' })
    expect(result.kind === 'error' ? result.text : '').toContain('终态')
    expect(loadRequirement(root, 'REQ-01').state).toBe('released')
  })

  it('编号形态不对直接报错，不碰文件', () => {
    const root = makeSpec()
    writeRequirement(root, 'draft')

    const result = close(root, 'REQ-1')
    expect(result).toMatchObject({ kind: 'error' })
    expect(result.kind === 'error' ? result.text : '').toContain('非法的需求编号')
  })
})

describe('需求评审处置命令', () => {
  it('放弃本轮意见后正文不改也能复评，备注照写', () => {
    const root = makeSpec()
    writeRequirement(root)
    addReview(root)

    const result = decide(root, 'REQ-01 1 rejected 边界另议')
    expect(result).toMatchObject({ kind: 'success' })
    expect(result.kind === 'success' ? result.text : '').toContain('放弃')
    const review = loadRequirement(root, 'REQ-01').reviews[0]
    expect(review).toMatchObject({
      round: 1, decision: 'rejected', decided_at: AT, decision_note: '边界另议',
    })
    expect(review?.applied_version).toBeUndefined()
    expect(reviewStaleReason(loadRequirement(root, 'REQ-01'))).toBeUndefined()
  })

  it('采纳时关联晚于该轮的正文版本，写进 applied_version', () => {
    const root = makeSpec()
    writeRequirement(root)
    addReview(root)
    saveRequirement(root, {
      ...loadRequirement(root, 'REQ-01'),
      versions: [
        { n: 1, at: '2026-11-13T10:00:00+08:00' },
        { n: 2, at: '2026-11-13T13:00:00+08:00' },
      ],
    })

    const result = decide(root, 'REQ-01 1 accepted')
    expect(result).toMatchObject({ kind: 'success' })
    expect(result.kind === 'success' ? result.text : '').toContain('关联正文 v2')
    const review = loadRequirement(root, 'REQ-01').reviews[0]
    expect(review).toMatchObject({ decision: 'accepted', decided_at: AT, applied_version: 2 })
    expect(reviewStaleReason(loadRequirement(root, 'REQ-01'))).toBeUndefined()
  })

  it('采纳但没有新版本时不写 applied_version，复评仍被拦', () => {
    const root = makeSpec()
    writeRequirement(root)
    addReview(root)

    expect(decide(root, 'REQ-01 1 accepted')).toMatchObject({ kind: 'success' })
    const requirement = loadRequirement(root, 'REQ-01')
    expect(requirement.reviews[0]?.applied_version).toBeUndefined()
    expect(reviewStaleReason(requirement)).toContain('已采纳但正文未改稿')
  })

  it('需求不存在、非起草态、轮次不存在都报错且不改文件', () => {
    const root = makeSpec()
    writeRequirement(root)
    addReview(root)

    expect(decide(root, 'REQ-09 1 rejected')).toMatchObject({ kind: 'error' })
    expect(decide(root, 'REQ-01 2 rejected')).toMatchObject({ kind: 'error' })
    expect(decide(root, 'REQ-01 1 rejected')).toMatchObject({ kind: 'success' })
    expect(loadRequirement(root, 'REQ-01').reviews[0]?.decision).toBe('rejected')

    saveRequirement(root, { ...loadRequirement(root, 'REQ-01'), state: 'confirmed' })
    expect(decide(root, 'REQ-01 1 accepted')).toMatchObject({ kind: 'error' })
    expect(resultText(decide(root, 'REQ-01 1 accepted'))).toContain('只有起草态')
  })

  it('参数缺失或取值非法都报人话', () => {
    const root = makeSpec()
    writeRequirement(root)
    addReview(root)

    expect(resultText(decide(root, ''))).toContain('需要需求编号')
    expect(resultText(decide(root, 'REQ-01 1'))).toContain('需要需求编号')
    expect(resultText(decide(root, 'REQ-1 1 accepted'))).toContain('非法的需求编号')
    expect(resultText(decide(root, 'REQ-01 x accepted'))).toContain('正整数')
    expect(resultText(decide(root, 'REQ-01 0 accepted'))).toContain('正整数')
    expect(resultText(decide(root, 'REQ-01 1 maybe'))).toContain('accepted 或 rejected')
    expect(loadRequirement(root, 'REQ-01').reviews[0]?.decision).toBeUndefined()
  })
})

function resultText(result: { readonly kind: string; readonly text?: string }): string {
  return result.text ?? ''
}

describe('需求文档导入命令', () => {
  it('空仓尚无 .spec 时也能导入为 REQ-01 草稿，且必须经过一轮评审才能定稿', () => {
    const repo = mkdtempSync(join(tmpdir(), 'lcoder-requirement-import-'))
    dirs.push(repo)
    const root = join(repo, '.spec')

    const imported = importDoc(root, JSON.stringify({
      title: '团队排班助手',
      content: '# 团队排班助手\n\n支持班次维护与请假提醒。',
      sourceFile: 'prd-v1.md',
    }))
    expect(imported).toMatchObject({ kind: 'success' })
    expect(resultText(imported)).toContain('REQ-01')

    const req = loadRequirement(root, 'REQ-01')
    expect(req.state).toBe('draft')
    expect(req.title).toBe('团队排班助手')
    expect(req.reviews).toEqual([])
    expect(req.versions).toEqual([{ n: 1, at: AT, note: '从需求文档导入：prd-v1.md' }])
    expect(readFileSync(requirementVersionPath(root, 'REQ-01', 1), 'utf8')).toContain('支持班次维护与请假提醒')

    const prematureApprove = approve(root, 'REQ-01')
    expect(prematureApprove).toMatchObject({ kind: 'error' })
    expect(resultText(prematureApprove)).toContain('还没有评审记录')

    addReview(root, 1, 'accepted')
    expect(approve(root, 'REQ-01')).toMatchObject({ kind: 'success' })
    expect(loadRequirement(root, 'REQ-01').state).toBe('confirmed')
  })

  it('未传 title 时优先取一级标题，无标题时回退文件名', () => {
    const root = makeSpec()

    const first = importDoc(root, JSON.stringify({
      content: '## 订单导出需求\n\n按月导出订单明细。',
      sourceFile: 'export.md',
    }))
    expect(first).toMatchObject({ kind: 'success' })
    expect(loadRequirement(root, 'REQ-01').title).toBe('订单导出需求')

    const second = importDoc(root, JSON.stringify({
      content: '纯文本需求说明，不包含 Markdown 标题。',
      sourceFile: 'C:\\docs\\库存盘点.txt',
    }))
    expect(second).toMatchObject({ kind: 'success' })
    expect(loadRequirement(root, 'REQ-02').title).toBe('库存盘点')
  })

  it('空输入、非法 JSON 或空 content 都拒绝且不落盘', () => {
    const root = makeSpec()

    expect(importDoc(root, '')).toMatchObject({ kind: 'error' })
    expect(importDoc(root, '{not-json')).toMatchObject({ kind: 'error' })
    expect(importDoc(root, JSON.stringify({ content: '   ' }))).toMatchObject({ kind: 'error' })
  })

  it('支持多文档合并与图片附件落盘，并在正文末尾附加附件索引', () => {
    const root = makeSpec()
    const pngBase64 = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64')

    const res = importDoc(root, JSON.stringify({
      title: '多文档合并需求',
      documents: [
        { name: 'main.md', content: '# 主需求\n\n核心流程说明。' },
        { name: 'extra.md', content: '# 补充规则\n\n佣金比例说明。' },
      ],
      attachments: [
        { name: '首页参考图.png', mediaType: 'image/png', dataBase64: pngBase64 },
      ],
    }))
    expect(res).toMatchObject({ kind: 'success' })

    const req = loadRequirement(root, 'REQ-01')
    expect(req.state).toBe('draft')
    expect(req.title).toBe('多文档合并需求')

    const body = readFileSync(join(root, 'requirements', 'REQ-01.md'), 'utf8')
    expect(body).toContain('核心流程说明。')
    expect(body).toContain('佣金比例说明。')
    expect(body).toContain('## 附件与参考图')
    expect(body).toContain('![首页参考图.png](attachments/首页参考图.png)')

    const savedPng = readFileSync(join(root, 'requirements', 'REQ-01', 'attachments', '首页参考图.png'))
    expect(savedPng.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))).toBe(true)
  })
})
