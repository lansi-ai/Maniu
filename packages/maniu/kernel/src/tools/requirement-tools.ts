/**
 * 需求工具：把一条需求落成 `.spec/requirements/REQ-xx.yaml` 与同名正文，
 * 并负责需求分析师改稿、需求变更提案、项目经理出评审报告这几条模型写入口。
 *
 * 三条刻意的限制：
 *   1. **只写 `draft`。** 批准、发布与关闭都是人机命令，模型能起草需求、能比较候选、
 *      能改稿、能出评审报告，不能替人拍板——与 `proposal_draft` 和 `/proposal_approve` 的分工同构。
 *   2. **正文与元数据一起落。** 先写正文与快照再写 YAML，任一步失败回滚，磁盘上不留半截需求。
 *   3. **评审只出报告。** `requirement_review_draft` 不改状态与正文；改稿由
 *      `requirement_revise` 单独做，两条工具分别只对项目经理与需求分析师可见。
 *
 * `requirement_propose` 是提案通道：只写 `.spec/proposals/P-xx.yaml` 的 `requirement_change`
 * 载荷，需求本体由人经 `/proposal_approve` 落盘；它只对需求分析师可见。
 *
 * 输出统一用 `{ type: 'json' }` + JSON 渲染，理由见 docs/cookbook/adding-a-tool.md。
 */
import { resolve } from 'node:path'

import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'

import type { Proposal, Requirement, RequirementChange, RequirementOption, RequirementSplitPlanEntry, Task } from '../schema/spec.js'
import {
  amendRequirement,
  assertRequirementId,
  createRequirement,
  evaluateAmendEscalation,
  loadRequirement,
  readRequirementDocument,
  recordRequirementReview,
  requirementDocPath,
  reviewStaleReason,
  requirementPath,
  requirementSplitPlanPath,
  reviseRequirement,
  saveSplitPlan,
} from '../kernel/requirement-store.js'
import { listProposals, nextProposalId, saveProposal } from '../kernel/proposal-store.js'
import { resolveRole, rolesPath } from '../kernel/role-store.js'
import { hasSpecRoot, resolveRoot } from '../kernel/spec-root.js'
import type { RootInput } from '../kernel/spec-root.js'
import { ensureStandardDocs } from '../kernel/standards-store.js'
import { listTasks } from '../kernel/task-store.js'
import { collectWorkspaceChangedFiles } from '../kernel/workspace-changes.js'

const renderJson = (_args: unknown, value: unknown): { type: 'text'; text: string }[] => [
  { type: 'text', text: JSON.stringify(value, null, 2) },
]

/** 落盘后给模型的下一步口径：正文讲给用户，状态推进等人。 */
const PENDING_NOTE = '需求已落盘，状态 draft。把正文讲给用户；确认、发布、关闭都由人机命令完成，本工具不提供。'

/** 提案落盘后给模型的下一步口径：需求本体等人对比确认后才写。 */
const PROPOSE_PENDING_NOTE = '提案已落盘，需求本体没有写。把提案正文与分析结论讲给用户，等人在界面对比确认（/proposal_approve）后才落需求本体；拒绝走 /proposal_reject。本工具不提供需求本体落盘与过审。'

/** 草稿修改提案落盘后的口径：应用也只在原地更新当前草稿，不增版本、不处置评审。 */
const PATCH_PENDING_NOTE = '修改提案已落盘，需求正文一个字都没改。把新正文与分析结论讲给用户，等人在界面对比后点「应用修改」（/proposal_approve）才会更新当前草稿；关闭或拒绝（/proposal_reject）都不改正文。应用不增加版本号、不写快照、不处置评审、不改状态。本工具不提供正文落盘与过审。'

/** 一条正文局部替换；`old_text` 必须在当前正文里唯一命中。 */
export interface RequirementTextEdit {
  readonly old_text: string
  readonly new_text: string
}

/** 缩水护栏只对达到这个去空白长度的原文生效。 */
const SHRINK_GUARD_MIN_CHARS = 3000

/** 新稿去空白长度低于原文的这个比例即视为大幅删减。 */
const SHRINK_GUARD_RATIO = 0.7

/** 去掉全部空白后的字符数：排版换行不算内容，缩水判定只看正文信息量。 */
function contentLengthOf(text: string): number {
  return text.replace(/\s+/gu, '').length
}

/**
 * 按 `old_text` 唯一命中把局部替换应用到正文。
 *
 * 先归一化 CRLF，避免同一段原文因换行风格不同而匹配不上。`old_text` 命中 0 次或
 * 多处都直接报错，不猜模型指的是哪一段。
 * @param baseContent - 当前正文。
 * @param edits - 按顺序应用的局部替换。
 * @returns 替换后的正文。
 */
export function applyRequirementTextEdits(
  baseContent: string,
  edits: readonly RequirementTextEdit[],
): string {
  let text = baseContent.replace(/\r\n/g, '\n')
  edits.forEach((edit, index) => {
    const where = `第 ${String(index + 1)} 条 edits`
    const oldText = edit.old_text.replace(/\r\n/g, '\n')
    if (oldText === '') throw new Error(`${where} 的 old_text 不能为空：请给出要替换的原文`)
    const first = text.indexOf(oldText)
    if (first === -1) throw new Error(`${where} 未找到匹配原文，请先 file_read 核对`)
    if (text.indexOf(oldText, first + oldText.length) !== -1) {
      throw new Error(`${where} 匹配到多处，请补充前后文使其唯一`)
    }
    const newText = edit.new_text.replace(/\r\n/g, '\n')
    text = `${text.slice(0, first)}${newText}${text.slice(first + oldText.length)}`
  })
  return text
}

/**
 * 全量正文模式的缩水护栏：原文够长且新稿删掉超过三成内容时拒绝写盘。
 * @param original - 当前正文。
 * @param next - 准备写入的新正文。
 * @param confirmShrink - 用户是否已明确确认大幅删减。
 * @param tool - 工具名，用于错误信息。
 * @throws 未确认的大幅删减。
 */
function assertNotShrinking(
  original: string,
  next: string,
  confirmShrink: boolean | undefined,
  tool: string,
): void {
  const before = contentLengthOf(original)
  const after = contentLengthOf(next)
  if (before < SHRINK_GUARD_MIN_CHARS || after >= before * SHRINK_GUARD_RATIO) return
  if (confirmShrink === true) return
  throw new Error(
    `检测到新正文比原文缩水超过 30%（原文 ${String(before)} 字 → 新稿 ${String(after)} 字）：${tool} 已拒绝写盘，原正文一个字都没改。请先核对本轮要删减的章节确实是用户要求；若确需大幅删减章节，请显式传 confirm_shrink: true 重试。`,
  )
}

/** 三个正文写入口共用的参数：完整正文或局部替换二选一。 */
interface RequirementContentInput {
  readonly content?: string | undefined
  readonly edits?: readonly RequirementTextEdit[] | undefined
  readonly confirm_shrink?: boolean | undefined
}

/**
 * 解析本次要写入的正文：`content` 与 `edits` 必须且只能传其一。
 * @param current - 当前正文；不存在时局部替换无法定位。
 * @param input - 工具参数。
 * @param tool - 工具名，用于错误信息。
 * @returns 准备写入的完整正文。
 */
function resolveRequirementContent(
  current: string | undefined,
  input: RequirementContentInput,
  tool: string,
): string {
  const hasContent = input.content !== undefined
  const hasEdits = input.edits !== undefined
  if (hasContent === hasEdits) {
    throw new Error(`${tool} 的 content 与 edits 必须且只能传其一：content 是完整新正文，edits 是按 old_text 唯一命中的局部替换数组`)
  }
  if (hasContent) {
    const content = input.content ?? ''
    if (content.trim() === '') throw new Error(`${tool} 需要非空的 content：新正文去空白后不能为空`)
    if (current !== undefined) assertNotShrinking(current, content, input.confirm_shrink, tool)
    return content
  }
  const edits = input.edits ?? []
  if (edits.length === 0) {
    throw new Error(`${tool} 的 edits 不能为空数组：不传 edits 就传 content 完整正文`)
  }
  if (current === undefined) {
    throw new Error(`${tool} 的 edits 模式需要已有正文；当前需求正文不存在，请先用 file_read 核对或改用 content 传完整正文`)
  }
  return applyRequirementTextEdits(current, edits)
}

/**
 * 从正文推导提案标题：取第一个 Markdown 标题，其次第一个非空行（超长截断），都取不到用兜底标题。
 * @param content - 完整新正文。
 * @param fallback - 正文推不出标题时的兜底（改稿用目标需求标题，新建用固定文案）。
 * @returns 非空标题。
 */
function proposalTitleOf(content: string, fallback: string): string {
  const heading = /^#{1,6}\s+(.+?)\s*$/m.exec(content)?.[1]?.trim()
  if (heading !== undefined && heading !== '') return heading
  const line = content.split('\n').map(entry => entry.trim()).find(entry => entry !== '')
  if (line === undefined) return fallback
  return line.length > 60 ? `${line.slice(0, 60)}…` : line
}

/**
 * 基线版本是否存在：版本表里有这一版，或旧需求没有版本表但正文存在且基线是 v1
 * （与改稿补录 v1 同一口径）。
 * @param root - 规格根。
 * @param requirement - 目标需求。
 * @param version - 提案声明的基线版本号。
 * @returns 基线存在为 true。
 */
function hasBaseVersion(root: string, requirement: Requirement, version: number): boolean {
  if (requirement.versions.some(entry => entry.n === version)) return true
  return requirement.versions.length === 0 && version === 1 && readRequirementDocument(root, requirement.id) !== undefined
}

/** 工具参数里的一条候选：三个字段都由模型直接给对象，逐项校验后落盘。 */
interface RequirementOptionArg {
  readonly name?: string
  readonly summary?: string
  readonly cost?: string
}

/**
 * 校验并归一候选做法。
 * @param raw - 模型给的候选数组；省略或空数组表示这次没有候选。
 * @returns 名字与做法非空、代价空白即省略的候选。
 */
function optionsOf(raw: readonly RequirementOptionArg[] | undefined): RequirementOption[] {
  return (raw ?? []).map((option, index) => {
    const name = (option.name ?? '').trim()
    const summary = (option.summary ?? '').trim()
    const cost = (option.cost ?? '').trim()
    if (name === '' || summary === '') {
      throw new Error(`第 ${String(index + 1)} 条候选缺字段：name 与 summary 都要写，方案才有比较价值`)
    }
    return {
      name,
      summary,
      ...(cost === '' ? {} : { cost }),
    }
  })
}

/** 工具参数里的一条岗位建议：任务编号、岗位 id 与可选理由。 */
interface SplitPlanEntryArg {
  readonly task?: string
  readonly role?: string
  readonly reason?: string
}

/**
 * 校验一条拆分计划：任务必须属于该需求且仍在起草态，岗位必须能解析。
 *
 * 计划只是建议——这里不建任务、不写 `Task.role`、不改状态；
 * 分配仍由人机命令 `/task_assign` 写。
 * @param raw - 模型给的建议数组。
 * @param root - 规格根，用于解析岗位名册。
 * @param requirementId - 本次拆分对应的需求编号。
 * @param tasks - 当前全部任务。
 * @returns 归一后的建议条目。
 */
function splitPlanEntriesOf(
  raw: readonly SplitPlanEntryArg[] | undefined,
  root: string,
  requirementId: string,
  tasks: readonly Task[],
): RequirementSplitPlanEntry[] {
  if (raw === undefined || raw.length === 0) {
    throw new Error('requirement_split_plan 需要非空的 tasks：逐条给任务编号与建议岗位')
  }
  const seen = new Set<string>()
  return raw.map((entry, index) => {
    const where = `第 ${String(index + 1)} 条建议`
    const taskId = (entry.task ?? '').trim()
    const role = (entry.role ?? '').trim()
    const reason = (entry.reason ?? '').trim()
    if (taskId === '' || role === '') {
      throw new Error(`${where}缺字段：task 与 role 都要写`)
    }
    if (seen.has(taskId)) {
      throw new Error(`${where}重复写了任务 ${taskId}；一条任务只能有一条岗位建议`)
    }
    seen.add(taskId)

    const task = tasks.find(item => item.id === taskId)
    if (task === undefined) {
      throw new Error(`${where}的任务 ${taskId} 不存在；先用 task_draft 建任务`)
    }
    if (task.requirement !== requirementId) {
      throw new Error(
        `${where}的任务 ${taskId} 没有回指需求 ${requirementId}（现在回指 ${task.requirement ?? '无'}）；拆分计划只收本需求拆出的任务`,
      )
    }
    if (task.state !== 'drafting') {
      throw new Error(`${where}的任务 ${taskId} 现在在「${task.state}」，只有起草态任务能写入岗位建议`)
    }

    let known: boolean
    try {
      known = resolveRole(root, role) !== undefined
    } catch (error: unknown) {
      throw new Error(`读 ${rolesPath(root)} 失败：${errorMessage(error)}`)
    }
    if (!known) {
      throw new Error(`${where}的岗位 ${role} 不认识：.spec/roles.yaml 里没有，也不是内置角色`)
    }

    return { task: taskId, role, ...(reason === '' ? {} : { reason }) }
  })
}

/** 单条结构化评审待改项。 */
export interface StructuredReviewItem {
  readonly priority: 'high' | 'medium' | 'low'
  readonly title: string
  readonly location: string
  readonly problem: string
  readonly suggestion: string
  readonly category?: string | undefined
}

/** 结构化评审报告输入，由内核统一渲染为标准 Markdown。 */
export interface StructuredReviewReportInput {
  readonly summary: string
  readonly conclusion: '可以确认' | '需要修改'
  readonly items: readonly StructuredReviewItem[]
}

const PRIORITY_ZH: Record<StructuredReviewItem['priority'], string> = {
  high: '高',
  medium: '中',
  low: '低',
}

function normalizeInline(value: string): string {
  return value.trim().replace(/\s+/g, ' ')
}

function formatStructuredReviewItem(item: StructuredReviewItem): string {
  const priority = PRIORITY_ZH[item.priority]
  const title = normalizeInline(item.title)
  const location = normalizeInline(item.location)
  const problem = normalizeInline(item.problem)
  const suggestion = normalizeInline(item.suggestion)
  return `- [${priority}] **${title}** —— 位置：${location}。问题：${problem}。建议：${suggestion}`
}

/**
 * 将结构化评审输入渲染为标准 Markdown 评审报告。
 * @param input - 摘要、结论与待改项列表。
 * @returns 规范化的 Markdown 评审报告文本。
 */
export function renderStructuredReviewReport(input: StructuredReviewReportInput): string {
  const sections: string[] = [
    `## 摘要\n${input.summary.trim()}`,
    `## 结论\n${input.conclusion}`,
  ]

  if (input.items.length === 0) {
    sections.push('## 待改项\n无')
    return sections.join('\n\n')
  }

  const hasCategory = input.items.some(item => (item.category ?? '').trim() !== '')
  if (!hasCategory) {
    const lines = input.items.map(formatStructuredReviewItem)
    sections.push(`## 待改项\n${lines.join('\n')}`)
    return sections.join('\n\n')
  }

  const groups = new Map<string, StructuredReviewItem[]>()
  const uncategorized: StructuredReviewItem[] = []
  for (const item of input.items) {
    const category = (item.category ?? '').trim()
    if (category === '') {
      uncategorized.push(item)
      continue
    }
    const bucket = groups.get(category)
    if (bucket !== undefined) {
      bucket.push(item)
    } else {
      groups.set(category, [item])
    }
  }
  if (uncategorized.length > 0) {
    const existingOther = groups.get('其他')
    if (existingOther !== undefined) {
      existingOther.push(...uncategorized)
    } else {
      groups.set('其他', uncategorized)
    }
  }

  const categoryBlocks: string[] = []
  for (const [category, groupItems] of groups) {
    categoryBlocks.push(`### ${category}\n${groupItems.map(formatStructuredReviewItem).join('\n')}`)
  }
  sections.push(`## 待改项\n\n${categoryBlocks.join('\n\n')}`)
  return sections.join('\n\n')
}

function parseStructuredReviewItems(raw: unknown): StructuredReviewItem[] {
  if (!Array.isArray(raw)) {
    throw new Error('requirement_review_draft 结构化提交需要 items 数组（无待改项传 []）')
  }
  return raw.map((entry: unknown, index: number) => {
    const where = `第 ${String(index + 1)} 条待改项`
    if (entry === null || typeof entry !== 'object') {
      throw new Error(`${where}必须是对象`)
    }
    const item = entry as Record<string, unknown>
    const priority = item['priority']
    if (priority !== 'high' && priority !== 'medium' && priority !== 'low') {
      throw new Error(`${where}的 priority 必须是 high、medium 或 low`)
    }
    const title = item['title']
    const location = item['location']
    const problem = item['problem']
    const suggestion = item['suggestion']
    if (
      typeof title !== 'string' || title.trim() === '' ||
      typeof location !== 'string' || location.trim() === '' ||
      typeof problem !== 'string' || problem.trim() === '' ||
      typeof suggestion !== 'string' || suggestion.trim() === ''
    ) {
      throw new Error(`${where}缺字段：title、location、problem、suggestion 都要非空`)
    }
    const category = item['category']
    if (category !== undefined && typeof category !== 'string') {
      throw new Error(`${where}的 category 必须是字符串`)
    }
    return {
      priority,
      title,
      location,
      problem,
      suggestion,
      ...(category === undefined ? {} : { category }),
    }
  })
}

function parseDismissedIssues(raw: unknown): Array<{ title: string; reason: string }> {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) {
    throw new Error('requirement_review_draft 的 dismissed 必须是数组')
  }
  return raw.map((entry: unknown, index: number) => {
    const where = `第 ${String(index + 1)} 条排除项`
    if (entry === null || typeof entry !== 'object') {
      throw new Error(`${where}必须是对象`)
    }
    const item = entry as Record<string, unknown>
    const title = item['title']
    const reason = item['reason']
    if (
      typeof title !== 'string' || title.trim() === '' ||
      typeof reason !== 'string' || reason.trim() === ''
    ) {
      throw new Error(`${where}缺字段：title 与 reason 都要非空`)
    }
    return {
      title: title.trim(),
      reason: reason.trim(),
    }
  })
}

/**
 * 建需求工具：起草、评审、改稿、需求变更提案、已确认需求 S 级修补与拆分岗位建议；可见性由角色天花板收窄。
 * @param rootInput - 规格根解析（按会话工作区）。
 * @returns `requirement_draft`、`requirement_review_draft`、`requirement_revise`、`requirement_propose`、
 * `requirement_patch_propose`、`requirement_amend` 与 `requirement_split_plan` 工具定义。
 */
export function createRequirementTools(rootInput: RootInput): ToolDefinition[] {
  return [
    defineTool({
      name: 'requirement_draft',
      description:
        '把一条需求登记成 `.spec/requirements/REQ-<编号>.yaml`，正文写到同名 `.md`。标题与完整 Markdown 正文必填；可附候选做法（options，每项 name 与 summary 必填、cost 可选）与推荐（recommendation）。编号自动取现有 REQ- 编号之后的下一个空号，不覆盖已有文件。状态固定写 draft——确认、发布与关闭是人的动作，本工具不提供。',
      parameters: {
        title: { type: 'string', required: true, description: '一句话说清这条需求要解决什么' },
        content: { type: 'string', required: true, description: '完整的需求正文，Markdown；去空白后必须非空' },
        options: {
          type: 'array',
          description: '候选做法，可选；每项要有 name 与 summary，cost 可省',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              name: { type: 'string', required: true, description: '候选的名字' },
              summary: { type: 'string', required: true, description: '这条候选怎么做' },
              cost: { type: 'string', description: '这条候选的代价' },
            },
          },
        },
        recommendation: { type: 'string', description: '推荐哪一条以及为什么，要能对着 options 读' },
      },
      output: { schema: { type: 'json' }, render: renderJson },
      // oxlint-disable-next-line typescript/require-await -- execute 的契约要求返回 Promise（ToolDefinition.execute），这里是同步实现。
      async execute(args, exec) {
        const root = resolveRoot(rootInput, exec)
        const title = args.title.trim()
        if (title === '') throw new Error('requirement_draft 需要非空的 title：一句话说清这条需求要解决什么')

        const content = args.content
        if (content.trim() === '') throw new Error('requirement_draft 需要非空的 content：正文去空白后不能为空')

        const recommendation = args.recommendation?.trim()
        if (recommendation === '') throw new Error('requirement_draft 的 recommendation 不能是空白；没有推荐就省略这个字段')

        const draft = createRequirement(root, {
          title,
          content,
          options: optionsOf(args.options),
          ...(recommendation === undefined ? {} : { recommendation }),
          opened_at: new Date().toISOString(),
        })
        // 第一条需求落盘后规格库已成型：补齐团队规范文档，提示词只引用路径。
        ensureStandardDocs(root)

        return {
          requirement_id: draft.requirement.id,
          path: draft.yamlPath,
          document_path: draft.documentPath,
          characters: draft.characters,
          state: draft.requirement.state,
          version: 1,
          note: PENDING_NOTE,
        }
      },
    }),
    defineTool({
      name: 'requirement_review_draft',
      description:
        '给一条起草态需求追加一轮评审，报告写到 `.spec/requirements/<编号>/reviews/R<轮次>.md`，并把轮次记进 YAML。优先使用结构化参数（summary + conclusion + items），由内核统一渲染为标准 Markdown 报告；report 仅用于兼容旧调用。要求需求 state 为 draft 且正文已存在。本工具只追加评审，不改需求状态与正文——改稿由需求分析师用 requirement_revise 做，过审由人完成。',
      parameters: {
        id: { type: 'string', required: true, description: '需求编号，如 REQ-01' },
        summary: { type: 'string', description: '两三句给出整体判断与最关键的问题；结构化提交时必填' },
        conclusion: { type: 'string', enum: ['可以确认', '需要修改'], description: '评审结论；结构化提交时必填' },
        items: {
          type: 'array',
          description: '待改项列表；无待改项传空数组 []',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              priority: { type: 'string', enum: ['high', 'medium', 'low'], required: true, description: '严重度：high（高）/ medium（中）/ low（低）' },
              title: { type: 'string', required: true, description: '一句话核心问题，不带优先级前缀' },
              location: { type: 'string', required: true, description: '涉及章节与条款位置' },
              problem: { type: 'string', required: true, description: '具体问题说明' },
              suggestion: { type: 'string', required: true, description: '可执行的修改建议' },
              category: { type: 'string', description: '可选评审维度（如 文档完备性 / 合理性 / 需求角度 / 技术实现角度）' },
            },
          },
        },
        report: { type: 'string', description: '兼容旧调用的完整 Markdown 评审报告；仅在未提供结构化字段时作为兜底' },
        dismissed: {
          type: 'array',
          description: '评审确认环节中用户判定为「非本期 / 刻意不做」的条目；记入 YAML 元数据（不改需求正文），后续评审自动忽略',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              title: { type: 'string', required: true, description: '被排除的问题简述' },
              reason: { type: 'string', required: true, description: '排除理由（如非本期范围、用户确认保持现状）' },
            },
          },
        },
      },
      output: { schema: { type: 'json' }, render: renderJson },
      // oxlint-disable-next-line typescript/require-await -- execute 的契约要求返回 Promise（ToolDefinition.execute），这里是同步实现。
      async execute(args, exec) {
        const root = resolveRoot(rootInput, exec)
        const id = assertRequirementId(args.id.trim())

        let reportText: string
        let autoAccepted = false
        if (args.summary !== undefined || args.conclusion !== undefined || args.items !== undefined) {
          if (typeof args.summary !== 'string' || args.summary.trim() === '') {
            throw new Error('requirement_review_draft 结构化提交需要非空的 summary')
          }
          if (args.conclusion !== '可以确认' && args.conclusion !== '需要修改') {
            throw new Error('requirement_review_draft 结构化提交的 conclusion 必须是「可以确认」或「需要修改」')
          }
          const items = parseStructuredReviewItems(args.items)
          autoAccepted = args.conclusion === '可以确认' && items.length === 0
          reportText = renderStructuredReviewReport({
            summary: args.summary,
            conclusion: args.conclusion,
            items,
          })
        } else if (typeof args.report === 'string' && args.report.trim() !== '') {
          reportText = args.report
        } else {
          throw new Error('requirement_review_draft 需要提供结构化的 summary + conclusion + items，或非空的 report')
        }
        const dismissed = parseDismissedIssues(args.dismissed)

        let requirement
        try {
          requirement = loadRequirement(root, id)
        } catch (error: unknown) {
          throw new Error(`读不到需求 ${id}（${requirementPath(root, id)}）：${errorMessage(error)}`)
        }
        if (requirement.state !== 'draft') {
          throw new Error(`${id} 现在在「${requirement.state}」，只有起草态需求能评审`)
        }
        const document = readRequirementDocument(root, id)
        if (document === undefined) {
          throw new Error(`${id} 还没有正文（${requirementDocPath(root, id)} 不存在或为空）；先补正文再评审`)
        }
        const sessionId = exec.agent?.session.header.id
        const role = exec.agent?.session.header.agentPreset
        // 把报告落盘时实际读到的正文绑到评审记录：报告依据从此可识别，不靠版本时间戳猜测。
        const stale = reviewStaleReason(requirement, { root, role, document })
        if (stale !== undefined) throw new Error(stale)

        const review = recordRequirementReview(root, id, {
          report: reportText,
          at: new Date().toISOString(),
          baseContent: document,
          ...(sessionId === undefined ? {} : { sessionId }),
          ...(role === undefined ? {} : { role }),
          ...(dismissed.length > 0 ? { dismissed } : {}),
          ...(autoAccepted ? { autoAccepted: true } : {}),
        })

        return {
          requirement_id: id,
          round: review.round,
          report_path: review.relativeReport,
          state: review.requirement.state,
          ...(dismissed.length > 0 ? { dismissed_count: dismissed.length } : {}),
          note: '评审报告已落盘，只追加评审记录；本工具不改需求状态与正文，改稿与过审都不由本工具完成。',
        }
      },
    }),
    defineTool({
      name: 'requirement_revise',
      description:
        '改写一条起草态需求的正文，并把新正文记成下一个版本；版本快照写在 `.spec/requirements/<编号>/versions/v<版本号>.md`。参数 id 是需求编号；正文用 content（完整 Markdown 新正文）或 edits（按 old_text 唯一命中的局部替换数组）二选一。要求需求 state 为 draft 且正文已存在。旧需求还没有版本表时先补录 v1，再写新版本。新正文比原文缩水超过三成时会拒绝写盘，确需大幅删减才传 confirm_shrink: true。本工具不改需求状态，过审由人完成。',
      parameters: {
        id: { type: 'string', required: true, description: '需求编号，如 REQ-01' },
        content: { type: 'string', description: '新的完整需求正文，Markdown；与 edits 二选一，去空白后必须非空' },
        edits: {
          type: 'array',
          description: '按 old_text 唯一命中的局部替换；与 content 二选一。改大文档时优先用它，避免整篇重写',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              old_text: { type: 'string', required: true, description: '要替换的原文，必须在当前正文里唯一命中；先用 file_read 核对' },
              new_text: { type: 'string', required: true, description: '替换后的文本；删除该段时传空字符串' },
            },
          },
        },
        confirm_shrink: { type: 'boolean', description: '确认允许新正文比原文删减超过三成；只在全量 content 模式生效' },
      },
      output: { schema: { type: 'json' }, render: renderJson },
      // oxlint-disable-next-line typescript/require-await -- execute 的契约要求返回 Promise（ToolDefinition.execute），这里是同步实现。
      async execute(args, exec) {
        const root = resolveRoot(rootInput, exec)
        const id = assertRequirementId(args.id.trim())

        let requirement
        try {
          requirement = loadRequirement(root, id)
        } catch (error: unknown) {
          throw new Error(`读不到需求 ${id}（${requirementPath(root, id)}）：${errorMessage(error)}`)
        }
        if (requirement.state !== 'draft') {
          throw new Error(`${id} 现在在「${requirement.state}」，只有起草态需求能改稿`)
        }
        const content = resolveRequirementContent(readRequirementDocument(root, id), args, 'requirement_revise')

        const revision = reviseRequirement(root, id, {
          content,
          at: new Date().toISOString(),
        })

        return {
          requirement_id: id,
          version: revision.version,
          path: revision.documentPath,
          snapshot_path: revision.snapshotPath,
          backfilled: revision.backfilled,
          characters: content.trim().length,
          state: revision.requirement.state,
          note: '新正文已落盘并记为新的版本；本工具不改需求状态，过审仍由人机命令完成。',
        }
      },
    }),
    defineTool({
      name: 'requirement_propose',
      description:
        '把一条需求变更写成待确认提案 `.spec/proposals/P-<编号>.yaml`（requirement_change 载荷），不写需求本体。mode new 登记新需求，target 与 base_version 可省，给出时须成对，记录作为依据的需求版本（确认态需求只能这样作为 new 的依据）；mode revise 改稿既有需求，target 与 base_version 必填，要求目标存在、state 为 draft 且基线版本存在。content 是完整新正文，analysis 是需求层分析结论（与现有需求的冲突/重复、影响面、优先级建议）。落盘后由人在界面对比确认：批准走 /proposal_approve 才落需求本体，拒绝走 /proposal_reject；本工具不能落需求本体、不能过审。',
      parameters: {
        mode: { type: 'string', enum: ['new', 'revise'], required: true, description: 'new 登记新需求；revise 改稿既有起草态需求的正文' },
        target: { type: 'string', description: '需求编号，如 REQ-01；revise 必填；new 可选，记录作为依据的需求，与 base_version 成对' },
        base_version: { type: 'integer', description: '基线版本号；revise 必填，取目标需求当前最新版本号；new 记录依据时与 target 成对给出' },
        content: { type: 'string', required: true, description: '完整的新需求正文，Markdown；去空白后必须非空' },
        analysis: { type: 'string', required: true, description: '需求层分析结论：与现有需求的冲突/重复、影响面大小、优先级建议；不写代码层判断' },
      },
      output: { schema: { type: 'json' }, render: renderJson },
      // oxlint-disable-next-line typescript/require-await -- execute 的契约要求返回 Promise（ToolDefinition.execute），这里是同步实现。
      async execute(args, exec) {
        const root = resolveRoot(rootInput, exec)
        const content = args.content
        if (content.trim() === '') throw new Error('requirement_propose 需要非空的 content：新正文去空白后不能为空')
        const analysis = args.analysis.trim()
        if (analysis === '') throw new Error('requirement_propose 需要非空的 analysis：写需求层分析结论（冲突/重复、影响面、优先级建议）')

        const target = args.target?.trim()
        const baseVersion = args.base_version
        let change: RequirementChange
        let fallbackTitle = '新需求'
        if (args.mode === 'revise') {
          if (target === undefined || target === '') throw new Error('requirement_propose revise 需要 target：指定要改稿的需求编号')
          if (baseVersion === undefined) throw new Error('requirement_propose revise 需要 base_version：取目标需求当前最新的版本号')
          const id = assertRequirementId(target)
          let requirement
          try {
            requirement = loadRequirement(root, id)
          } catch (error: unknown) {
            throw new Error(`读不到需求 ${id}（${requirementPath(root, id)}）：${errorMessage(error)}`)
          }
          if (requirement.state !== 'draft') {
            throw new Error(`${id} 现在在「${requirement.state}」，只有起草态需求能改稿；确认态需求只能基于其版本登记新需求（mode new，用 target 与 base_version 记录依据）`)
          }
          if (!hasBaseVersion(root, requirement, baseVersion)) {
            throw new Error(`${id} 没有版本 v${String(baseVersion)}；base_version 要取该需求已有的版本号`)
          }
          change = { mode: 'revise', target: id, base_version: baseVersion, content, analysis }
          fallbackTitle = requirement.title
        } else {
          if (target !== undefined && target !== '') {
            if (baseVersion === undefined) {
              throw new Error('requirement_propose new 的 target 与 base_version 要成对给出：它们记录作为依据的需求版本')
            }
            const id = assertRequirementId(target)
            let requirement
            try {
              requirement = loadRequirement(root, id)
            } catch (error: unknown) {
              throw new Error(`读不到依据需求 ${id}（${requirementPath(root, id)}）：${errorMessage(error)}`)
            }
            if (!hasBaseVersion(root, requirement, baseVersion)) {
              throw new Error(`${id} 没有版本 v${String(baseVersion)}；base_version 要取该需求已有的版本号`)
            }
            change = { mode: 'new', target: id, base_version: baseVersion, content, analysis }
          } else {
            if (baseVersion !== undefined) {
              throw new Error('requirement_propose new 的 target 与 base_version 要成对给出：它们记录作为依据的需求版本')
            }
            change = { mode: 'new', content, analysis }
          }
        }

        const title = proposalTitleOf(content, fallbackTitle)
        const existing = hasSpecRoot(root) ? listProposals(root) : []
        const proposal: Proposal = {
          id: nextProposalId(existing),
          title,
          problem: analysis,
          options: [{
            name: change.mode === 'new' ? '登记新需求' : '改稿需求正文',
            summary: title,
            cost: '需人对比确认后才写需求本体',
          }],
          recommendation: change.mode === 'new'
            ? '建议登记为新需求；由人对比确认后落盘。'
            : `建议基于 ${change.target} v${String(change.base_version)} 改稿；由人对比确认后落盘。`,
          decision: 'draft',
          decided_at: null,
          opened_at: new Date().toISOString(),
          requirement_change: change,
        }
        const path = saveProposal(root, proposal)
        return {
          proposal_id: proposal.id,
          path,
          mode: change.mode,
          target: change.target ?? null,
          base_version: change.base_version ?? null,
          decision: proposal.decision,
          note: PROPOSE_PENDING_NOTE,
        }
      },
    }),
    defineTool({
      name: 'requirement_patch_propose',
      description:
        '把一条起草态需求正文的修改写成待确认提案 `.spec/proposals/P-<编号>.yaml`（requirement_change 的 patch 载荷），不写需求本体。target 是需求编号；正文用 content（按用户说明改好的完整 Markdown 正文）或 edits（按 old_text 唯一命中的局部替换数组）二选一，analysis 是改动说明。宿主会把提案绑定到调用时实际读到的草稿正文作为基线，不接受模型给的版本号或摘要；目标必须是起草态且已有正文。新正文比原文缩水超过三成时会拒绝生成提案，确需大幅删减才传 confirm_shrink: true。落盘后由人在界面对比：只有点「应用修改」（/proposal_approve）才在原地更新当前草稿——不增版本、不写快照、不处置评审、不改状态；拒绝走 /proposal_reject。本工具不能写正文、不能过审。',
      parameters: {
        target: { type: 'string', required: true, description: '要修改的起草态需求编号，如 REQ-01' },
        content: { type: 'string', description: '按用户说明改好的完整新正文，Markdown；与 edits 二选一，去空白后必须非空' },
        edits: {
          type: 'array',
          description: '按 old_text 唯一命中的局部替换；与 content 二选一。只改局部时优先用它，避免整篇重写',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              old_text: { type: 'string', required: true, description: '要替换的原文，必须在当前正文里唯一命中；先用 file_read 核对' },
              new_text: { type: 'string', required: true, description: '替换后的文本；删除该段时传空字符串' },
            },
          },
        },
        confirm_shrink: { type: 'boolean', description: '确认允许新正文比原文删减超过三成；只在全量 content 模式生效' },
        analysis: { type: 'string', required: true, description: '这次改了什么、为什么；不写代码层判断' },
      },
      output: { schema: { type: 'json' }, render: renderJson },
      // oxlint-disable-next-line typescript/require-await -- execute 的契约要求返回 Promise（ToolDefinition.execute），这里是同步实现。
      async execute(args, exec) {
        const root = resolveRoot(rootInput, exec)
        const analysis = args.analysis.trim()
        if (analysis === '') throw new Error('requirement_patch_propose 需要非空的 analysis：说明这次改了什么与为什么')
        const target = args.target.trim()
        if (target === '') {
          throw new Error('requirement_patch_propose 需要 target：指定要修改的起草态需求编号')
        }
        const id = assertRequirementId(target)
        let requirement
        try {
          requirement = loadRequirement(root, id)
        } catch (error: unknown) {
          throw new Error(`读不到需求 ${id}（${requirementPath(root, id)}）：${errorMessage(error)}`)
        }
        if (requirement.state !== 'draft') {
          throw new Error(`${id} 现在在「${requirement.state}」，只有起草态需求能生成修改提案`)
        }
        const baseContent = readRequirementDocument(root, id)
        if (baseContent === undefined) {
          throw new Error(`${id} 还没有正文（${requirementDocPath(root, id)} 不存在或为空）；先补正文再修改`)
        }
        const content = resolveRequirementContent(baseContent, args, 'requirement_patch_propose')

        // 基线由宿主读盘绑定，不信任模型给的版本号或摘要；change 里只放宿主确认过的正文。
        const change: RequirementChange = {
          mode: 'patch',
          target: id,
          base_content: baseContent,
          content,
          analysis,
        }
        const title = proposalTitleOf(content, requirement.title)
        const existing = hasSpecRoot(root) ? listProposals(root) : []
        const proposal: Proposal = {
          id: nextProposalId(existing),
          title,
          problem: analysis,
          options: [{
            name: '修改当前草稿',
            summary: title,
            cost: '需人点「应用修改」才更新当前草稿，不生成新版本',
          }],
          recommendation: '建议按此正文更新当前草稿；由人对比确认后应用，不生成新版本。',
          decision: 'draft',
          decided_at: null,
          opened_at: new Date().toISOString(),
          requirement_change: change,
        }
        const path = saveProposal(root, proposal)
        return {
          proposal_id: proposal.id,
          path,
          mode: 'patch',
          target: id,
          decision: proposal.decision,
          note: PATCH_PENDING_NOTE,
        }
      },
    }),
    defineTool({
      name: 'requirement_split_plan',
      description:
        '把一次拆分给出的逐条岗位建议写成 `.spec/requirements/<编号>/split-plan.yaml`，覆盖上一份计划。参数 id 是需求编号，tasks 是建议数组，每项含 task（本需求拆出的任务编号）、role（岗位 id 或内置角色 id）与可选 reason。要求需求 state 为 confirmed，每个任务存在、回指该需求且 state 为 drafting，每个 role 能从 `.spec/roles.yaml` 或内置角色解析。本工具只写建议文件：不创建任务、不分配岗位、不改任务状态；分配由人逐条确认后经 `/task_assign` 写入。',
      parameters: {
        id: { type: 'string', required: true, description: '需求编号，如 REQ-01' },
        tasks: {
          type: 'array',
          required: true,
          description: '逐条岗位建议；至少一条，每条要有 task 与 role，reason 可省',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              task: { type: 'string', required: true, description: '本需求拆出的任务编号，如 T-01' },
              role: { type: 'string', required: true, description: '建议岗位：.spec/roles.yaml 的岗位 id，或内置角色 id' },
              reason: { type: 'string', description: '一句技术理由，说明为什么这条任务归这个岗位' },
            },
          },
        },
      },
      output: { schema: { type: 'json' }, render: renderJson },
      // oxlint-disable-next-line typescript/require-await -- execute 的契约要求返回 Promise（ToolDefinition.execute），这里是同步实现。
      async execute(args, exec) {
        const root = resolveRoot(rootInput, exec)
        const id = assertRequirementId(args.id.trim())

        let requirement
        try {
          requirement = loadRequirement(root, id)
        } catch (error: unknown) {
          throw new Error(`读不到需求 ${id}（${requirementPath(root, id)}）：${errorMessage(error)}`)
        }
        if (requirement.state !== 'confirmed') {
          throw new Error(`${id} 现在在「${requirement.state}」，拆分岗位建议只能写给已过审（confirmed）的需求`)
        }

        let tasks
        try {
          tasks = listTasks(root)
        } catch (error: unknown) {
          throw new Error(`读 .spec/tasks 失败：${errorMessage(error)}`)
        }
        const entries = splitPlanEntriesOf(args.tasks, root, id, tasks)
        const at = new Date().toISOString()
        saveSplitPlan(root, { requirement: id, at, tasks: entries })

        return {
          requirement_id: id,
          path: requirementSplitPlanPath(root, id),
          at,
          tasks: entries.map(entry => ({ task: entry.task, role: entry.role, reason: entry.reason ?? null })),
          note: '岗位建议已落盘。本工具不创建任务、不分配岗位、不改任务状态；请在界面上逐条确认，分配经 /task_assign 由人执行。',
        }
      },
    }),
    defineTool({
      name: 'requirement_amend',
      description:
        '对已确认（confirmed）需求执行 S 级轻量修补：保持 state 为 confirmed 不变、不重走评审、不新建 REQ-xx，直接更新 `.spec/requirements/<编号>.md` 正文并在文末 `## 变更记录` 区追加一行 `[S级微调]`（带日期与摘要），同时累加补丁计数。正文用 content（完整新正文）或 edits（按 old_text 唯一命中的局部替换数组）二选一；新正文比原文缩水超过三成时会拒绝写盘，确需大幅删减才传 confirm_shrink: true。非 confirmed 状态或缺少正文一律拒绝。运行前校验 S 级升级护栏：涉及不可逆变更（irreversible 非空）、影响文件超过 3 个、核心权限/数据 schema 破坏性变更（schema_or_permission_change）、引入新轨（new_track）或跨端架构变更（architecture_change）时，拒绝写盘并返回结构化拒绝原因与 escalateTo（M 或 L）升级建议。判断影响文件数时，affected_files 会与工作区实际改动（git status，排除 `.spec/`）取并集；读不到工作区时只看自报。累计补丁达到 5 次时返回一致性核对提醒（needsConsistencyCheck: true）。',
      parameters: {
        id: { type: 'string', required: true, description: '需求编号，如 REQ-01；必须处于 confirmed 状态' },
        summary: { type: 'string', required: true, description: '一句话摘要，说明本次 S 级微调改了什么（如：报销表单新增发票号字段）' },
        content: { type: 'string', description: '更新后的完整需求正文，Markdown；与 edits 二选一，去空白后必须非空' },
        edits: {
          type: 'array',
          description: '按 old_text 唯一命中的局部替换；与 content 二选一。只改局部时优先用它，避免整篇重写',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              old_text: { type: 'string', required: true, description: '要替换的原文，必须在当前正文里唯一命中；先用 file_read 核对' },
              new_text: { type: 'string', required: true, description: '替换后的文本；删除该段时传空字符串' },
            },
          },
        },
        confirm_shrink: { type: 'boolean', description: '确认允许新正文比原文删减超过三成；只在全量 content 模式生效' },
        affected_files: {
          type: 'array',
          description: '本次微调预计触及的文件路径列表；与工作区实际改动（排除 `.spec/`）合并后按 S 级上限 3 个文件判定，超出将触发升级 M 级护栏',
          items: { type: 'string' },
        },
        irreversible: {
          type: 'array',
          description: '涉及的不可逆变更项（如删表、破坏性迁移、外部生产变更）；S 级必须为空，非空将触发升级 M 级护栏',
          items: { type: 'string' },
        },
        new_track: {
          type: 'string',
          description: '若引入了尚未启用的新交付轨/新端（如 desktop），填写轨标识；S 级禁止引入新轨，触发将建议升级 L 级',
        },
        architecture_change: {
          type: 'boolean',
          description: '是否涉及跨端或架构级重大变更；为 true 时拒绝 S 级并建议升级 L 级',
        },
        schema_or_permission_change: {
          type: 'boolean',
          description: '是否涉及核心权限模型、主状态机或持久化数据 schema 破坏性变更；为 true 时拒绝 S 级并建议升级 M 级',
        },
      },
      output: { schema: { type: 'json' }, render: renderJson },
      // oxlint-disable-next-line typescript/require-await -- execute 的契约要求返回 Promise（ToolDefinition.execute），这里是同步实现。
      async execute(args, exec) {
        const root = resolveRoot(rootInput, exec)
        const id = assertRequirementId(args.id.trim())
        const summary = args.summary.trim()
        if (summary === '') {
          throw new Error('requirement_amend 需要非空的 summary：写明本次 S 级微调的一句话摘要')
        }

        let requirement
        try {
          requirement = loadRequirement(root, id)
        } catch (error: unknown) {
          throw new Error(`读不到需求 ${id}（${requirementPath(root, id)}）：${errorMessage(error)}`)
        }
        if (requirement.state !== 'confirmed') {
          throw new Error(`${id} 现在在「${requirement.state}」，只有已确认（confirmed）的需求才能执行 S 级轻量修补`)
        }
        const current = readRequirementDocument(root, id)
        if (current === undefined) {
          throw new Error(`${id} 还没有正文（${requirementDocPath(root, id)} 不存在或为空）；先补正文再修补`)
        }
        const content = resolveRequirementContent(current, args, 'requirement_amend')

        const declaredFiles = [...new Set(
          (args.affected_files ?? []).map(item => item.trim()).filter(item => item !== ''),
        )]
        // 模型自报只是声明；实际改了多少文件以工作区为准，读不到工作区就退回只认自报。
        const workspaceFiles = collectWorkspaceChangedFiles(resolve(root, '..'))
        const affectedFiles = [...new Set([...declaredFiles, ...workspaceFiles])]

        const escalation = evaluateAmendEscalation({
          ...(affectedFiles.length === 0 ? {} : { affectedFiles }),
          ...(args.irreversible === undefined ? {} : { irreversible: args.irreversible }),
          ...(args.new_track === undefined ? {} : { newTrack: args.new_track }),
          ...(args.architecture_change === undefined ? {} : { architectureChange: args.architecture_change }),
          ...(args.schema_or_permission_change === undefined
            ? {}
            : { schemaOrPermissionChange: args.schema_or_permission_change }),
        })
        if (!escalation.allowed) {
          const tooManyFiles = escalation.violations.some(violation => violation.code === 'too_many_files')
          // 只有在工作区确实有改动时才补来源行：自报超限时个数已足够，不必重复列。
          const fileSources = tooManyFiles && workspaceFiles.length > 0
            ? [`模型自报：${describeFiles(declaredFiles)}；工作区实际改动：${describeFiles(workspaceFiles)}`]
            : []
          const reasons = [...escalation.reasons, ...fileSources]
          return {
            ok: false,
            rejected: true,
            requirement_id: id,
            state: requirement.state,
            escalateTo: escalation.escalateTo,
            reasons,
            violations: escalation.violations.map(violation => ({
              code: violation.code,
              level: violation.level,
              message: violation.message,
            })),
            affected_files: affectedFiles,
            workspace_files: workspaceFiles,
            reason: reasons.join('；'),
            note: `触发 S 级运行时升级护栏，已拒绝按 S 级写入磁盘；请升级为 ${escalation.escalateTo} 级流程处理。${
              fileSources.length > 0 ? ` 文件来源：模型自报 ${describeFiles(declaredFiles)}；工作区实际改动 ${describeFiles(workspaceFiles)}。` : ''
            }`,
          }
        }

        const actor = exec.agent?.session.header.agentPreset
        const result = amendRequirement(root, id, {
          content,
          summary,
          at: new Date().toISOString(),
          ...(affectedFiles.length > 0 ? { files: affectedFiles } : {}),
          ...(actor === undefined ? {} : { actor }),
        })

        return {
          ok: true,
          requirement_id: id,
          path: result.documentPath,
          state: result.requirement.state,
          amendCount: result.amendCount,
          consistencyThreshold: result.consistencyThreshold,
          needsConsistencyCheck: result.needsConsistencyCheck,
          ...(result.consistencyNote === undefined ? {} : { consistencyNote: result.consistencyNote }),
          changelogEntry: result.changelogEntry,
          note: result.needsConsistencyCheck
            ? `${result.consistencyNote ?? ''} 本次 S 级轻量修补已写入正文与变更记录，状态保持 confirmed。`
            : '已按 S 级轻量修补更新需求正文并追加变更记录，状态保持 confirmed，未重走评审。',
        }
      },
    }),
  ]
}

/** 把抛出物说成人话：只取消息，不带栈。 */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 拼一段可读的文件来源摘要：个数加路径，空列表明确写「无」。 */
function describeFiles(files: readonly string[]): string {
  return files.length === 0 ? '无' : `${String(files.length)} 个（${files.join('、')}）`
}
