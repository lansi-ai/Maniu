/** 任务详情：契约、范围、证据、交付物、附件、调度与命令动作。 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { JSX } from 'react'
import { Button, Chip } from '@heroui/react'
import { createPortal } from 'react-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Check, ChevronDown, FileText, Loader2, Pencil, Play, Trash2, X } from 'lucide-react'
import { ProjectRunnerPanel, findLaunchCommand, useProjectRunner } from '../components/project-runner.tsx'
import type { SpecProjection } from '../spec/load.ts'
import { taskTextToRow, type ContractRow, type TaskRow } from '../spec/rows.ts'
import type { ProjectScope } from '../workspace/use-workspaces.ts'
import type { SessionSummary } from '../store.ts'
import { STATE_LABELS, parseRoleIdentity, roleTitleOf, ruleTitleOf, trackLabel } from '../spec/board.ts'
import { translate, type MessageKey, type Translate } from '../locale.ts'
import { buildTaskClosePrompt, buildTaskDesignPrompt, buildTaskDevPrompt, buildTaskImplementPlanPrompt, buildTaskMergeConflictPrompt, buildTaskModifyPrompt } from '../intake/prompts.ts'
import { readLastAssistantText } from '../intake/summary.ts'
import { readTaskEvidence, type TaskEvidenceState } from '../spec/evidence.ts'
import { specFilesOf, TASKS_DIR } from '../spec/files.ts'
import { MANAGER_PRESET_ID } from '../talents/model.ts'
import { useOpLiveFeeds, type OpLiveFeed } from '../shell/op-live-feed.ts'
import {
  appendRunSteps, createTaskRun, finishTaskRun, setTaskRunModel, updateRunStep,
  type TaskRunParam, type TaskRunSessionSignal,
} from '../shell/task-runs.ts'
import { DocumentReaderDialog } from '../markdown/document-viewer.tsx'
import { renderMarkdown } from '../markdown/markdown.tsx'
import { runCommand, type CommandOutcome } from '../commands/run.ts'
import { scheduleTask } from '../flow/scheduling.ts'
import { PRESET_ROLE_KEY, presetRoot } from '../flow/config.ts'
import { createTalent, listTalents, loadBuiltinPresets, loadProjectIdentity } from '../talents/api.ts'
import type { BuiltinPresetView, TalentRow } from '../talents/model.ts'
import { DetailDrawer } from './detail-drawer.tsx'
import { TaskAttachments } from './task-attachments.tsx'
import { EnsureQueryClientProvider } from '../state/query-client.tsx'
import { queryKeys } from '../state/query-keys.ts'

const zhText: Translate = (key, params) => translate('zh', key, params)
const ARCHITECT_PRESET_ID = 'maniu-architect'
/**
 * 验收/评审 preset：与 `lcoder/desktop-profile.patch.yml` 的 `preset-maniu-review` 同 id，
 * 该 preset 以 `role: review` 挂 kernel，验证态才有 `task_close`。
 */
const REVIEW_PRESET_ID = 'maniu-review'
const GIT_PRESET_ID = 'maniu-git'
const DEV_PRESET_ID = 'maniu'

/** 后台会话启动宽限期：`session/list` 的瞬时 running=false 不算回合结束。 */
const BG_START_GRACE_MS = 3_000

/** 「继续开发」发给原开发会话的指令；模型可见文本，保持中文。 */
const DEV_CONTINUE_PROMPT = '请从上次中断处继续完成剩余实现与必跑检查，并挂载证据'

/** 失败动作的归属：决定结果条旁给出哪组恢复按钮。 */
type FlowFailureKind = 'advance' | 'design' | 'close' | 'dev'

/** 一次失败的后台动作现场：恢复动作据此续跑或退回。 */
interface FlowFailure {
  readonly kind: FlowFailureKind
  /** 原后台会话；发起阶段就失败时没有会话。 */
  readonly sessionId?: string
  /** 失败摘要或检查器违规项，可直接作为退回原因。 */
  readonly detail: string
}

/** 结果条旁的一个恢复动作。 */
interface ResultAction {
  readonly id: string
  readonly label: string
  readonly tone: 'primary' | 'secondary'
  readonly onPress: () => void
}

/** 后台动作结束后展示的回执；失败时带上会话，便于回看检查器清单。 */
type TaskActionResult = CommandOutcome & { readonly sessionId?: string }

/**
 * 后台会话是否已经产生可见活动。
 * @param feed - 该会话的实时过程快照。
 * @returns 收到正文片段、步骤进展或回合结束时为 true。
 */
function hasBgActivity(feed: OpLiveFeed | undefined): boolean {
  if (feed === undefined) return false
  return feed.snippet.trim() !== '' || feed.turnEnd !== undefined || feed.step > 0
    || (feed.phase !== 'connecting' && feed.phase !== 'idle')
}

/** 常见证据名的中文/英文人话；不认识的证据名原样显示，原名同时放在悬停提示里。 */
const EVIDENCE_LABEL_KEYS: Readonly<Record<string, MessageKey>> = {
  build: 'task.evidence.build',
  test: 'task.evidence.test',
  lint: 'task.evidence.lint',
  review: 'task.evidence.review',
  deploy: 'task.evidence.deploy',
}

/**
 * 证据名的人话标签。
 * @param name - `evidence_required` 里的原始名称。
 * @param t - 取词函数。
 * @returns 已知证据名给中文/英文标签，未知名称原样返回。
 */
function evidenceLabel(name: string, t: Translate): string {
  const key = EVIDENCE_LABEL_KEYS[name]
  return key === undefined ? name : t(key)
}

/** 读任务当前状态；读不到时返回 null，由调用方给可解释的失败。 */
async function readTaskState(scopeSessionId: string, taskId: string): Promise<string | null> {
  if (!('lcoder' in window)) return null
  const page = await specFilesOf(scopeSessionId).readPage(`${TASKS_DIR}/${taskId}.yaml`)
  if (!page.ok) return null
  return taskTextToRow(`${taskId}.yaml`, page.text)?.state ?? null
}

/** 人才库里可添人的一条岗位；talentId 只在项目级人才上有。 */
interface LibraryEntry {
  readonly key: string
  readonly title: string
  readonly inherits: string
  readonly talentId?: string
}

/** 内置 preset 的中文名；没有词典键时不把英文 id 暴露到界面。 */
function builtinTitle(presetId: string, t: Translate): string | undefined {
  const key = PRESET_ROLE_KEY[presetId]
  return roleTitleOf(key === undefined ? presetId.replace(/^maniu-/, '') : t(key))
}

/** 取一个没被名册占用的成员编号。 */
function nextRoleId(used: readonly string[]): string {
  let index = 1
  while (used.includes(`role-${String(index)}`)) index += 1
  return `role-${String(index)}`
}

/** 取展示名的首字做圆形头像；空名不给头像。 */
function initialOf(name: string): string {
  return Array.from(name.trim())[0] ?? ''
}

/**
 * 纯前端从任务验收标准与契约 `acceptance` 提取可核对条款（仅辅助人工核对，不写回 `.spec`）。
 * @param task - 当前任务行。
 * @param contract - 关联开发契约（可选）。
 * @returns 去重后的验收核对条款列表。
 */
export function extractAcceptanceChecklist(task: TaskRow, contract: ContractRow | undefined): readonly string[] {
  const seen = new Set<string>()
  const items: string[] = []
  const push = (raw: string): void => {
    const cleaned = raw.trim()
      .replace(/^[-*+]\s+/u, '')
      .replace(/^\d+[.)]\s+/u, '')
      .replace(/^\[[ xX]\]\s+/u, '')
      .trim()
    if (cleaned === '' || seen.has(cleaned)) return
    seen.add(cleaned)
    items.push(cleaned)
  }

  for (const item of contract?.acceptance ?? []) {
    push(item)
  }

  const lines = task.description.split(/\r?\n/u)
  let inAcceptance = false
  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (/^#{2,4}\s*验收(?:标准)?\s*$/u.test(trimmed)) {
      inAcceptance = true
      continue
    }
    if (/^(?:验收标准|验收)[：:]\s*(.*)$/u.test(trimmed)) {
      inAcceptance = true
      const inline = trimmed.replace(/^(?:验收标准|验收)[：:]\s*/u, '').trim()
      if (inline !== '') push(inline)
      continue
    }
    if (inAcceptance) {
      if (/^#{1,4}\s+\S/u.test(trimmed) || /^(?:范围|技术方案|技术实施|背景|目标)[：:]/u.test(trimmed)) {
        inAcceptance = false
        continue
      }
      if (/^(?:[-*+]|\d+[.)]|\[[ xX]\])\s+/u.test(trimmed)) {
        push(trimmed)
      }
    }
  }
  return items
}

/** 任务详情属性。 */
export interface TaskDetailProps {
  readonly task: TaskRow
  readonly projection: SpecProjection
  readonly project: ProjectScope
  readonly sessions: readonly SessionSummary[]
  readonly onClose: () => void
  readonly onOpenDoc: (path: string) => void
  readonly onReload: () => void
  readonly onStartSession?: ((
    prompt: string,
    agentPreset?: string,
    /** 这条会话针对的任务；给了就先认领再发提示词。 */
    taskId?: string,
    /** 会话在后台浮卡上展示的任务标题。 */
    label?: string,
  ) => Promise<{ readonly ok: boolean; readonly message: string; readonly sessionId?: string }>) | undefined
  readonly onContinueSession?: ((
    sessionId: string,
    prompt: string,
    openChat?: boolean,
    label?: string,
  ) => Promise<{ readonly ok: boolean; readonly message: string; readonly sessionId?: string }>) | undefined
  readonly onOpenSession?: ((sessionId: string) => void) | undefined
  /** 执行台账：结束一轮时读取会话模型与 Token 占用。 */
  readonly runSignals?: ((sessionId: string) => TaskRunSessionSignal) | undefined
  readonly t?: Translate | undefined
}

const TECHNICAL_SECTION_RE = /(?:^|\n)\s*(?:#{2,3}\s*(?:技术实施细节|技术细节|实施方案|技术方案)|(?:范围|技术方案|技术实施|验收标准|验收)[：:])/u

/** 详细设计二级标题；只在行首独立成行时才分段，避免正文里提到这个词被误切。 */
const DESIGN_HEADING_RE = /^##[ \t]*详细设计[ \t]*$/mu

/** 详细设计小节标题：三级/四级标题或整行加粗小标题。 */
const DESIGN_BLOCK_HEAD_RE = /^(?:#{3,4}[ \t]+(.+?)[ \t]*|\*\*(.+?)\*\*[ \t]*)$/u

const DESIGN_LIST_ITEM_RE = /^(?:[-*+][ \t]+|\d+[.)][ \t]+)/u

/** 详细设计的分块、折叠与阅读器阈值；三处判定共用同一组常量。 */
export const DESIGN_LIMITS = {
  /** 合计不超过该条数时，所有块默认展开。 */
  expandItems: 12,
  /** 合计超过该条数时，卡片只保留概述与第一块，其余进阅读器。 */
  readerItems: 30,
  /** 正文超过该字数时，同样收进阅读器。 */
  readerChars: 3000,
} as const

/** 详细设计里一个可折叠的块：小标题、正文与条目数。 */
export interface DesignBlock {
  readonly title: string
  readonly body: string
  readonly items: number
}

function cleanInternalRefs(text: string): string {
  return text.replace(/^(?:按|根据|依据)\s*P-\d+(?:\s*方案\s*[A-Za-z0-9]+)?\s*/u, '').trim()
}

/** 从正文里抽出 `## 详细设计` 到下一个二级标题之间的内容。 */
function extractDesignSection(text: string): { readonly rest: string; readonly design: string } {
  const match = DESIGN_HEADING_RE.exec(text)
  if (match === null) return { rest: text, design: '' }
  const contentStart = match.index + match[0].length
  const tail = text.slice(contentStart)
  const nextHeading = /^##(?!#)[ \t]*\S/mu.exec(tail)
  const contentEnd = nextHeading === null ? text.length : contentStart + nextHeading.index
  return {
    rest: `${text.slice(0, match.index)}\n${text.slice(contentEnd)}`.trim(),
    design: text.slice(contentStart, contentEnd).trim(),
  }
}

/**
 * 把任务说明拆成「简洁人话概述」「详细设计」与「技术实施细节」三部分。
 * 详细设计先抽出，剩余正文再按原有技术标题识别，避免设计里的「验收标准：」被误判为技术段。
 * @param raw - 原始任务描述正文。
 * @returns 概述、可选的详细设计与可选的技术实施细节。
 */
export function splitTaskDescription(raw: string): {
  readonly summary: string
  readonly design: string
  readonly technical: string
} {
  const trimmed = raw.trim()
  if (trimmed === '') return { summary: '', design: '', technical: '' }

  const { rest, design } = extractDesignSection(trimmed)
  const body = rest.trim()
  if (body === '') return { summary: '', design, technical: '' }

  const match = TECHNICAL_SECTION_RE.exec(body)
  if (match !== null) {
    const idx = match.index === 0 ? 0 : match.index + 1
    const head = cleanInternalRefs(body.slice(0, idx))
    const tail = body.slice(idx).trim()
    if (head !== '') return { summary: head, design, technical: tail }
    // 如果整段开头就是技术标题，至少抽出首行/首句作为概述。
    const lines = tail.split('\n').map(line => line.trim()).filter(line => line !== '')
    const first = cleanInternalRefs(lines[0] ?? '')
    return {
      summary: first,
      design,
      technical: lines.length > 1 ? tail : '',
    }
  }

  const cleaned = cleanInternalRefs(body)
  const paragraphs = cleaned.split(/\n{2,}/u).map(part => part.trim()).filter(part => part !== '')
  if (paragraphs.length > 1) {
    return {
      summary: paragraphs[0] ?? cleaned,
      design,
      technical: paragraphs.slice(1).join('\n\n'),
    }
  }
  return { summary: cleaned, design, technical: '' }
}

/** 数一块详细设计里的条目：优先数列项，没有列表时按自然段计。 */
function countDesignItems(body: string): number {
  let listItems = 0
  let paragraphs = 0
  let inParagraph = false
  for (const rawLine of body.split('\n')) {
    const line = rawLine.trim()
    if (line === '') {
      inParagraph = false
      continue
    }
    if (DESIGN_LIST_ITEM_RE.test(line)) {
      listItems += 1
      inParagraph = false
      continue
    }
    if (line.startsWith('|')) {
      inParagraph = false
      continue
    }
    if (!inParagraph) {
      paragraphs += 1
      inParagraph = true
    }
  }
  return listItems > 0 ? listItems : paragraphs
}

/**
 * 按 `###`/`####` 或整行加粗小标题把详细设计拆成块；没有小标题时整段算一块。
 * @param design - 详细设计正文（不含 `## 详细设计` 标题）。
 * @returns 顺序排列的设计块及各自的条目数。
 */
export function parseDesignBlocks(design: string): readonly DesignBlock[] {
  const trimmed = design.trim()
  if (trimmed === '') return []
  const blocks: { title: string; lines: string[] }[] = []
  let current: { title: string; lines: string[] } = { title: '', lines: [] }
  const flush = (): void => {
    if (current.title !== '' || current.lines.some(line => line.trim() !== '')) blocks.push(current)
  }
  for (const line of trimmed.split('\n')) {
    const match = DESIGN_BLOCK_HEAD_RE.exec(line.trim())
    if (match === null) {
      current.lines.push(line)
      continue
    }
    flush()
    current = { title: (match[1] ?? match[2] ?? '').trim(), lines: [] }
  }
  flush()
  return blocks.map((block) => {
    const body = block.lines.join('\n').trim()
    return { title: block.title, body, items: countDesignItems(body) }
  })
}

/** 详细设计的展示预算：条目合计、字数与是否超出卡片容量。 */
export interface DesignBudget {
  readonly blocks: readonly DesignBlock[]
  readonly items: number
  readonly chars: number
  readonly oversized: boolean
}

/**
 * 计算详细设计的展示预算；卡片折叠、全部展开与阅读器兜底共用这一处判定。
 * @param design - 详细设计正文（不含 `## 详细设计` 标题）。
 * @returns 分块、条目合计、字数与是否需要收进阅读器。
 */
export function measureDesign(design: string): DesignBudget {
  const blocks = parseDesignBlocks(design)
  const items = blocks.reduce((sum, block) => sum + block.items, 0)
  const chars = design.trim().length
  return {
    blocks,
    items,
    chars,
    oversized: items > DESIGN_LIMITS.readerItems || chars > DESIGN_LIMITS.readerChars,
  }
}

function contractOf(projection: SpecProjection, taskId: string): ContractRow | undefined {
  return projection.contracts.find(contract => contract.id === taskId)
}

/** 详细设计区块属性。 */
interface TaskDesignSectionProps {
  readonly design: string
  readonly taskId: string
  /** 后台正在补写详细设计：空态换成骨架行。 */
  readonly generating: boolean
  /** 上一次补写失败：给出说明与重试入口。 */
  readonly failed: boolean
  readonly canGenerate: boolean
  readonly onGenerate: () => void
  readonly t: Translate
}

/**
 * 任务说明里的详细设计：按块折叠、超长收进阅读器，空态可直接让 AI 补写。
 * @param props - 设计正文、补写状态与取词函数。
 * @returns 详细设计区块。
 */
function TaskDesignSection(props: TaskDesignSectionProps): JSX.Element {
  const t = props.t
  const budget = useMemo(() => measureDesign(props.design), [props.design])
  const [openBlocks, setOpenBlocks] = useState<readonly number[] | null>(null)
  const [readerOpen, setReaderOpen] = useState(false)

  if (props.design === '') {
    return (
      <section className="task-design is-empty" data-testid="task-design">
        <div className="task-design-head">
          <span className="task-design-title">{t('task.design.title')}</span>
        </div>
        {props.generating
          ? (
            <div className="task-design-skeleton" data-testid="task-design-skeleton" aria-hidden="true">
              <span /><span /><span />
            </div>
          )
          : props.failed
            ? (
              <>
                <p className="task-design-note" data-testid="task-design-failed">{t('task.design.failed')}</p>
                {props.canGenerate && (
                  <button type="button" className="task-design-link" data-testid="task-design-retry" onClick={props.onGenerate}>
                    {t('task.design.retry')}
                  </button>
                )}
              </>
            )
            : (
              <>
                <p className="task-design-note" data-testid="task-design-empty">{t('task.design.empty')}</p>
                {props.canGenerate && (
                  <button type="button" className="task-design-link" data-testid="task-design-generate" onClick={props.onGenerate}>
                    {t('task.design.generate')}
                  </button>
                )}
              </>
            )}
      </section>
    )
  }

  const totalItems = budget.items
  const oversized = budget.oversized
  const visible = oversized ? budget.blocks.slice(0, 1) : budget.blocks
  const defaultAllOpen = totalItems <= DESIGN_LIMITS.expandItems
  const isOpen = (index: number): boolean =>
    openBlocks === null ? defaultAllOpen || index === 0 : openBlocks.includes(index)
  const allOpen = visible.every((_, index) => isOpen(index))
  const toggleBlock = (index: number): void => {
    setOpenBlocks((current) => {
      const base = current ?? visible.flatMap((__, position) => (defaultAllOpen || position === 0 ? [position] : []))
      return base.includes(index) ? base.filter(item => item !== index) : [...base, index]
    })
  }
  const toggleAll = (): void => {
    setOpenBlocks(allOpen ? [] : visible.map((_, index) => index))
  }

  return (
    <section className="task-design" data-testid="task-design">
      <div className="task-design-head">
        <span className="task-design-title">{t('task.design.title')}</span>
        {!oversized && budget.blocks.length >= 3 && (
          <button type="button" className="task-design-all" data-testid="task-design-toggle-all" onClick={toggleAll}>
            {allOpen ? t('task.design.collapseAll') : t('task.design.expandAll')}
          </button>
        )}
      </div>
      {visible.map((block, index) => (block.title === ''
        ? (
          <div key={`block-${String(index)}`} className="task-design-prose markdown-body" data-testid="task-design-block">
            {renderMarkdown(block.body)}
          </div>
        )
        : (
          <div key={`block-${String(index)}`} className="task-design-block" data-testid="task-design-block" data-title={block.title}>
            <button
              type="button"
              className="task-design-block-head"
              data-testid="task-design-block-toggle"
              aria-expanded={isOpen(index)}
              onClick={(event) => {
                toggleBlock(index)
                const head = event.currentTarget
                if (typeof head.scrollIntoView === 'function') head.scrollIntoView({ block: 'nearest' })
              }}
            >
              <span className="task-design-block-title">{block.title}</span>
              <span className="task-design-block-count">· {t('task.design.itemsCount', { count: block.items })}</span>
              <ChevronDown size={14} className="task-design-chevron" aria-hidden="true" />
            </button>
            <div className={`task-design-body${isOpen(index) ? ' is-open' : ''}`}>
              <div className="task-design-prose markdown-body">{renderMarkdown(block.body)}</div>
            </div>
          </div>
        )))}
      {oversized && (
        <button type="button" className="task-design-link" data-testid="task-design-view-full" onClick={() => { setReaderOpen(true) }}>
          {t('task.design.viewFull', { count: totalItems })}
        </button>
      )}
      <DocumentReaderDialog
        open={readerOpen}
        text={props.design}
        title={t('task.design.title')}
        subtitle={props.taskId}
        t={t}
        testIdPrefix="task-design"
        onClose={() => { setReaderOpen(false) }}
      />
    </section>
  )
}

function textList(values: readonly string[]): JSX.Element {
  if (values.length === 0) return <p className="empty">—</p>
  return <ul className="task-clean-list">{values.map(value => <li key={value}>{value}</li>)}</ul>
}

/**
 * 画出任务详情抽屉；自带查询上下文，直接渲染本组件的单测无需自带 Provider。
 * @param props - 任务、投影与操作回调。
 * @returns 详情面板。
 */
export function TaskDetail(props: TaskDetailProps): JSX.Element {
  return <EnsureQueryClientProvider><TaskDetailBody {...props} /></EnsureQueryClientProvider>
}

/** 任务详情主体；运行时要求上层已有查询上下文。 */
function TaskDetailBody(props: TaskDetailProps): JSX.Element {
  const t = props.t ?? zhText
  const task = props.task
  const contract = contractOf(props.projection, task.id)
  const queryClient = useQueryClient()
  const [pickerOpen, setPickerOpen] = useState(false)
  const [assigneePane, setAssigneePane] = useState<'profile' | 'picker'>('picker')
  const assigneeAnchorRef = useRef<HTMLDivElement>(null)
  const [libraryLoaded, setLibraryLoaded] = useState(false)
  const [libraryError, setLibraryError] = useState<string | null>(null)
  const [projectId, setProjectId] = useState<string | null>(null)
  const [builtins, setBuiltins] = useState<readonly BuiltinPresetView[]>([])
  const [projectTalents, setProjectTalents] = useState<readonly TalentRow[]>([])
  const [showTalents, setShowTalents] = useState(false)
  const [showCreate, setShowCreate] = useState(false)
  const [newName, setNewName] = useState('')
  const [newDuty, setNewDuty] = useState('')
  const [creating, setCreating] = useState(false)
  const aliveRef = useRef(true)
  const isAlive = (): boolean => aliveRef.current
  const [techReaderOpen, setTechReaderOpen] = useState(false)
  const [advanceConfirmOpen, setAdvanceConfirmOpen] = useState(false)
  const [modifyOpen, setModifyOpen] = useState(false)
  const [modifyNote, setModifyNote] = useState('')
  const [discardConfirm, setDiscardConfirm] = useState(false)
  const [designFailed, setDesignFailed] = useState(false)
  /** 最近一次后台动作失败的现场；结果条旁的恢复按钮据此出现。 */
  const [flowFailure, setFlowFailure] = useState<FlowFailure | null>(null)
  const [bgOp, setBgOp] = useState<{
    readonly kind: 'advance' | 'modify' | 'design' | 'close' | 'merge' | 'dev'
    readonly sessionId: string
    readonly runId?: string
  } | null>(null)
  const [flowConfirm, setFlowConfirm] = useState<'start' | 'submit' | 'reopen' | 'accept' | 'merge' | null>(null)
  const [reopenReason, setReopenReason] = useState('')
  const [acceptReason, setAcceptReason] = useState('')
  const [mergeError, setMergeError] = useState<string | null>(null)
  const [manualMergeOpen, setManualMergeOpen] = useState(false)
  const [checkedVerifyItems, setCheckedVerifyItems] = useState<ReadonlySet<number>>(() => new Set())
  const [verifyRunnerOpen, setVerifyRunnerOpen] = useState(false)
  const runnerWorkspacePath = task.worktreePath ?? props.project.path
  const runner = useProjectRunner(task.state === 'verifying' ? runnerWorkspacePath : null)
  const launchCommand = findLaunchCommand(props.projection.envCommands)
  const verifyChecklist = useMemo(() => extractAcceptanceChecklist(task, contract), [contract, task])
  useEffect(() => {
    setCheckedVerifyItems(new Set())
    setVerifyRunnerOpen(false)
    setMergeError(null)
    setManualMergeOpen(false)
  }, [task.id])
  /** 当前后台会话的启动时刻；宽限期从这一刻算。 */
  const bgStartedAtRef = useRef(0)
  /** 已结束的会话：同一条会话只收口一次，避免宽限复查与 feed 回调重复处理。 */
  const finishedBgRef = useRef(new Set<string>())
  const graceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** 续跑前已经存在的实时快照；同一会话续跑时用它区分上一轮的旧输出。 */
  const bgBaselineFeedRef = useRef<OpLiveFeed | undefined>(undefined)
  /** 宽限期到点后递增，强制重新读一次当前 sessions 再决定是否收口。 */
  const [graceTick, setGraceTick] = useState(0)
  /** 认领会话仍在运行：运行态从会话列表派生，抽屉关掉再打开也不会退回空闲。 */
  const taskRunningSession = task.session === undefined
    ? undefined
    : props.sessions.find(item => item.sessionId === task.session && item.running)
  /** 后台有活：本抽屉发起的后台会话，或认领会话仍在跑。 */
  const runningWork = bgOp !== null || taskRunningSession !== undefined
  const runningSessionId = bgOp?.sessionId ?? taskRunningSession?.sessionId

  /** 新建一条任务执行台账：任务编号作为聚合键，补设计/开发/收口分开记类型。 */
  const openTaskRun = (
    kind: 'task-dev' | 'task-close',
    agentPreset: string,
    title: string,
  ): string | null => {
    const params: readonly TaskRunParam[] = [
      { label: t('taskHistory.param.taskId'), value: task.id },
      {
        label: t('taskHistory.param.taskMeta'),
        value: `${task.track ?? '—'} · ${task.grade}`,
      },
      { label: t('taskHistory.param.op'), value: t(kind === 'task-dev' ? 'taskHistory.kind.dev' : 'taskHistory.kind.close') },
    ]
    return createTaskRun({
      projectPath: props.project.path,
      kind,
      title,
      agentPreset,
      params,
      taskKey: task.id,
      taskLabel: `${task.id} ${task.title}`,
      startedAt: Date.now(),
    }).runId
  }

  /** 登记本轮唯一会话步骤；结束态由 finishBgOp 收口。 */
  const recordTaskRunStep = (
    runId: string | null,
    title: string,
    sessionId: string,
  ): void => {
    if (runId === null) return
    appendRunSteps(props.project.path, runId, [{
      stepId: 'session',
      role: 'orchestrator',
      stageLabel: title,
      label: title,
      sessionId,
      status: 'running',
      startedAt: Date.now(),
    }])
    // 会话已建好：把当前模型补写进本轮记录，历史页不再显示空模型。
    const signal = props.runSignals?.(sessionId)
    if (signal?.model !== undefined) setTaskRunModel(props.project.path, runId, signal.model)
  }
  const descriptionParts = useMemo(() => splitTaskDescription(task.description), [task.description])

  const officeEntries = useMemo(() => {
    const entries: {
      readonly id: string
      readonly displayName: string
      readonly roleTitle: string
      readonly personName?: string
    }[] = []
    for (const role of props.projection.roles) {
      const identity = parseRoleIdentity(role.id, props.projection.roles)
      if (identity.displayName === undefined || identity.roleTitle === undefined) continue
      entries.push({
        id: role.id,
        displayName: identity.displayName,
        roleTitle: identity.roleTitle,
        ...(identity.personName === undefined ? {} : { personName: identity.personName }),
      })
    }
    return entries
  }, [props.projection.roles])

  const libraryEntries = useMemo<readonly LibraryEntry[]>(() => {
    const seen = new Set<string>()
    for (const role of props.projection.roles) {
      const title = roleTitleOf(role.name)
      if (title !== undefined) seen.add(title)
    }
    const entries: LibraryEntry[] = []
    const add = (key: string, title: string | undefined, presetId: string | undefined, talentId?: string): void => {
      if (title === undefined || seen.has(title)) return
      seen.add(title)
      entries.push({ key, title, inherits: presetRoot(presetId ?? '') ?? 'dev', ...(talentId === undefined ? {} : { talentId }) })
    }
    for (const preset of builtins) add(preset.id, builtinTitle(preset.id, t), preset.id)
    for (const row of projectTalents) add(row.id, roleTitleOf(row.name), row.config.basePreset, row.id)
    return entries
  }, [builtins, projectTalents, props.projection.roles, t])

  /** 存量任务没有 role 时，用拆分计划的建议岗位兜底。 */
  const suggestedRole = useMemo(() => {
    if (task.role !== undefined && task.role.trim() !== '') return undefined
    if (task.requirement === undefined) return undefined
    const plan = props.projection.requirements.find(row => row.id === task.requirement)?.splitPlan
    return plan?.entries.find(entry => entry.task === task.id)?.role
  }, [props.projection.requirements, task.id, task.requirement, task.role])

  const assigneeRoleId = task.role ?? suggestedRole
  const assigneeIdentity = useMemo(
    () => parseRoleIdentity(assigneeRoleId, props.projection.roles),
    [assigneeRoleId, props.projection.roles],
  )
  const assigneeName = assigneeIdentity.displayName
  const displayRole = assigneeName ?? t('task.unassigned')
  const assigneeStats = useMemo(() => {
    if (assigneeRoleId === undefined) return { total: 0, active: 0, done: 0 }
    let total = 0
    let active = 0
    let done = 0
    for (const item of props.projection.tasks) {
      if (item.role !== assigneeRoleId) continue
      total += 1
      if (item.state === 'implementing') active += 1
      else if (item.state === 'closed') done += 1
    }
    return { total, active, done }
  }, [assigneeRoleId, props.projection.tasks])
  const assigneeSkills = useMemo(() => {
    const signals = assigneeIdentity.signals
    if (signals === undefined) return []
    const tags: string[] = []
    const seen = new Set<string>()
    for (const raw of [...signals.preferredPaths.slice(0, 6), ...signals.strong.slice(0, 6)]) {
      const tag = raw.trim()
      if (tag === '' || seen.has(tag)) continue
      seen.add(tag)
      tags.push(tag)
    }
    return tags
  }, [assigneeIdentity.signals])

  const ruleLabels = useMemo(() => task.rules.map((id) => {
    const rule = props.projection.rules.find(item => item.id === id)
    return rule === undefined ? id : ruleTitleOf(rule)
  }), [props.projection.rules, task.rules])

  useEffect(() => () => { aliveRef.current = false }, [])

  useEffect(() => {
    setTechReaderOpen(false)
    setAdvanceConfirmOpen(false)
    setModifyOpen(false)
    setModifyNote('')
    setDiscardConfirm(false)
    setDesignFailed(false)
    setBgOp(null)
    setPickerOpen(false)
    setFlowConfirm(null)
    setReopenReason('')
    bgStartedAtRef.current = 0
    finishedBgRef.current.clear()
    if (graceTimerRef.current !== null) {
      clearTimeout(graceTimerRef.current)
      graceTimerRef.current = null
    }
  }, [task.id, task.role])

  useEffect(() => () => {
    if (graceTimerRef.current !== null) {
      clearTimeout(graceTimerRef.current)
      graceTimerRef.current = null
    }
  }, [])

  useEffect(() => {
    if (!pickerOpen) return
    const onPointerDown = (event: Event): void => {
      const anchor = assigneeAnchorRef.current
      if (anchor !== null && event.target instanceof Node && anchor.contains(event.target)) return
      setPickerOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      setPickerOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [pickerOpen])

  useEffect(() => {
    if (!advanceConfirmOpen) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setAdvanceConfirmOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => { window.removeEventListener('keydown', onKeyDown) }
  }, [advanceConfirmOpen])

  useEffect(() => {
    if (flowConfirm === null) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setFlowConfirm(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => { window.removeEventListener('keydown', onKeyDown) }
  }, [flowConfirm])

  const evidenceKey = task.evidence.join('\u0000')
  // 只有开发中才需要「提交验收」的证据清单；其它状态不额外读盘。
  const evidenceQuery = useQuery({
    queryKey: queryKeys.taskEvidence(props.project.path, task.id),
    enabled: task.state === 'implementing' && 'lcoder' in window,
    queryFn: async (): Promise<TaskEvidenceState> => {
      const required = evidenceKey === '' ? [] : evidenceKey.split('\u0000')
      return readTaskEvidence(specFilesOf(props.project.scopeSessionId), task.id, required)
    },
  })
  const evidenceState = task.state === 'implementing' && 'lcoder' in window ? evidenceQuery.data ?? null : null

  /** 触发验收或刷新证据后让证据清单重取；未启用的查询在下次进入开发中时再取。 */
  const invalidateEvidence = (): void => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.taskEvidence(props.project.path, task.id) })
  }

  const [busy, setBusy] = useState<string | null>(null)
  const [result, setResult] = useState<TaskActionResult | null>(null)
  const liveFeedSessionId = bgOp?.sessionId ?? (task.state === 'implementing' ? taskRunningSession?.sessionId : undefined)
  const bgSessionIds = useMemo(() => (liveFeedSessionId === undefined ? [] : [liveFeedSessionId]), [liveFeedSessionId])
  const bgFeeds = useOpLiveFeeds(bgSessionIds)
  const activeBgFeed = bgOp === null ? undefined : bgFeeds[bgOp.sessionId]
  const devLiveFeed = liveFeedSessionId === undefined ? undefined : bgFeeds[liveFeedSessionId]

  const finishBgOp = useCallback(async (
    op: {
      readonly kind: 'advance' | 'modify' | 'design' | 'close' | 'merge' | 'dev'
      readonly sessionId: string
      readonly runId?: string
    },
    turnEnd?: OpLiveFeed['turnEnd'],
    feed?: OpLiveFeed,
  ): Promise<void> => {
    // 回合结束帧与列表兜底可能先后到达同一条会话，只处理第一次。
    if (finishedBgRef.current.has(op.sessionId)) return
    finishedBgRef.current.add(op.sessionId)
    if (graceTimerRef.current !== null) {
      clearTimeout(graceTimerRef.current)
      graceTimerRef.current = null
    }
    setBgOp(null)
    /** 收口本轮台账：成功只记完成，失败同时写诊断与步骤卡点。 */
    const settleRun = (outcome: 'done' | 'failed', diagnostic?: string): void => {
      if (op.runId === undefined) return
      const signal = props.runSignals?.(op.sessionId)
      updateRunStep(props.project.path, op.runId, 'session', {
        status: outcome,
        ...(signal?.usage === undefined ? {} : { usage: signal.usage }),
        ...(diagnostic === undefined ? {} : { errorSummary: diagnostic }),
      })
      finishTaskRun(props.project.path, op.runId, {
        summary: t(outcome === 'done' ? 'taskHistory.summary.done' : 'taskHistory.summary.failed'),
        diagnostic,
        artifacts: [{ path: `.spec/tasks/${task.id}.yaml` }],
        ...(signal?.model === undefined ? {} : { model: signal.model }),
      })
    }
    if (turnEnd?.kind === 'error' || turnEnd?.kind === 'max-tokens') {
      const detail = turnEnd.kind === 'error' ? turnEnd.message : t('task.turn.maxTokens')
      settleRun('failed', detail)
      if (op.kind === 'merge') {
        setResult({ ok: false, text: detail, sessionId: op.sessionId })
        return
      }
      if (op.kind === 'dev') {
        setFlowFailure({ kind: 'dev', sessionId: op.sessionId, detail })
        setResult({
          ok: false,
          text: turnEnd.kind === 'max-tokens' ? t('task.dev.interrupted', { detail }) : detail,
          sessionId: op.sessionId,
        })
        return
      }
      if (op.kind === 'design') {
        setDesignFailed(true)
        setFlowFailure({ kind: 'design', sessionId: op.sessionId, detail })
        setResult({ ok: false, text: t('task.design.failed'), sessionId: op.sessionId })
        return
      }
      if (op.kind === 'close') {
        setFlowFailure({ kind: 'close', sessionId: op.sessionId, detail })
        setResult({ ok: false, text: t('task.close.turnFailed', { detail }), sessionId: op.sessionId })
        return
      }
      setFlowFailure({ kind: 'advance', sessionId: op.sessionId, detail })
      setResult({ ok: false, text: t('task.advancePlanFailed', { detail }), sessionId: op.sessionId })
      return
    }
    if (op.kind === 'close') {
      // 评审会话可能因证据不足而没有收口：任务状态是唯一结论，助手回复给违规清单。
      const report = await readLastAssistantText(op.sessionId)
      const state = await readTaskState(props.project.scopeSessionId, task.id)
      invalidateEvidence()
      props.onReload()
      if (state === 'closed') {
        settleRun('done')
        setFlowFailure(null)
        setResult({ ok: true, text: t('task.close.done') })
        return
      }
      // 优先助手原文；读不到原文时用实时片段；仍为空才用兜底文案。
      const detail = report?.trim() ?? ''
      const text = detail !== '' ? detail : (feed?.snippet.trim() ?? '')
      const failureText = text === '' ? t('task.close.failedFallback') : text
      settleRun('failed', failureText)
      setFlowFailure({ kind: 'close', sessionId: op.sessionId, detail: failureText })
      setResult({ ok: false, text: failureText, sessionId: op.sessionId })
      return
    }
    if (op.kind === 'dev') {
      const report = await readLastAssistantText(op.sessionId)
      const detail = report?.trim() ?? feed?.snippet.trim() ?? ''
      settleRun('done')
      setFlowFailure(null)
      setResult({ ok: true, text: detail === '' ? t('task.dev.done') : detail, sessionId: op.sessionId })
      invalidateEvidence()
      props.onReload()
      return
    }
    if (op.kind === 'merge') {
      const report = await readLastAssistantText(op.sessionId)
      const detail = report?.trim() ?? feed?.snippet.trim() ?? ''
      settleRun('done')
      setResult({ ok: true, text: detail === '' ? t('task.merge.gitExpertRunning') : detail, sessionId: op.sessionId })
      props.onReload()
      return
    }
    if (op.kind === 'design') {
      settleRun('done')
      setDesignFailed(false)
      setFlowFailure(null)
      setResult({ ok: true, text: t('task.design.done') })
      props.onReload()
      return
    }
    if (op.kind === 'modify') {
      settleRun('done')
      setModifyOpen(false)
      setModifyNote('')
      setResult({ ok: true, text: t('task.modifyDone') })
      props.onReload()
      return
    }
    setBusy('ready')
    try {
      const outcome = await runCommand(props.project.scopeSessionId, `/task_split_ready ${task.id}`)
      if (outcome.ok) {
        settleRun('done')
        setFlowFailure(null)
        setResult({ ok: true, text: t('task.advancePlanDone') })
        props.onReload()
      } else {
        settleRun('failed', outcome.text)
        setFlowFailure({ kind: 'advance', sessionId: op.sessionId, detail: outcome.text })
        setResult({ ...outcome, sessionId: op.sessionId })
      }
    } finally {
      setBusy(null)
    }
  }, [props, t, task.id])

  /** 登记一条后台会话并记录启动时刻；宽限期从这一刻算。 */
  const beginBgOp = (
    op: {
      readonly kind: 'advance' | 'modify' | 'design' | 'close' | 'merge' | 'dev'
      readonly sessionId: string
      readonly runId?: string
    },
    baselineFeed?: OpLiveFeed,
  ): void => {
    if (graceTimerRef.current !== null) {
      clearTimeout(graceTimerRef.current)
      graceTimerRef.current = null
    }
    bgStartedAtRef.current = Date.now()
    bgBaselineFeedRef.current = baselineFeed
    setBgOp(op)
  }

  /** 只把续跑之后新到达的实时活动当作本轮的结束信号。 */
  const freshBgFeed = (feed: OpLiveFeed | undefined): OpLiveFeed | undefined =>
    feed === undefined || feed === bgBaselineFeedRef.current ? undefined : feed

  useEffect(() => {
    const fresh = freshBgFeed(activeBgFeed)
    if (bgOp === null || fresh?.turnEnd === undefined) return
    void finishBgOp(bgOp, fresh.turnEnd, fresh)
  }, [activeBgFeed, bgOp, finishBgOp])

  useEffect(() => {
    if (bgOp === null) return
    const session = props.sessions.find(item => item.sessionId === bgOp.sessionId)
    if (session?.running === true) {
      // 运行中：撤销待复查的宽限计时，等下一条结束信号。
      if (graceTimerRef.current !== null) {
        clearTimeout(graceTimerRef.current)
        graceTimerRef.current = null
      }
      return
    }
    const fresh = freshBgFeed(activeBgFeed)
    if (hasBgActivity(fresh)) {
      // 已经看到本轮实际输出：列表里的 false 就是回合结束，不必再等宽限期。
      void finishBgOp(bgOp, fresh?.turnEnd, fresh)
      return
    }
    const wait = Math.max(0, bgStartedAtRef.current + BG_START_GRACE_MS - Date.now())
    if (wait === 0) {
      // 宽限期已过且复查仍不在运行：按结束处理；没有原文时由结果分支给兜底文案。
      void finishBgOp(bgOp, undefined, fresh)
      return
    }
    if (graceTimerRef.current !== null) return
    graceTimerRef.current = setTimeout(() => {
      graceTimerRef.current = null
      // 到点后回到本效果重新读一次 sessions，确认仍非运行才收口。
      setGraceTick(current => current + 1)
    }, wait)
  }, [activeBgFeed, bgOp, finishBgOp, graceTick, props.sessions])

  const schedule = useMemo(() => {
    const ruleModules: Record<string, string> = {}
    for (const rule of props.projection.rules) ruleModules[rule.id] = rule.module
    return scheduleTask(task, props.projection.tasks, props.sessions, props.project.path, ruleModules)
  }, [props.project.path, props.projection.rules, props.projection.tasks, props.sessions, task])

  const execute = async (kind: string, line: string): Promise<void> => {
    if (busy !== null || runningWork) return
    setBusy(kind)
    setResult(null)
    try {
      const outcome = await runCommand(props.project.scopeSessionId, line)
      setResult(outcome)
      if (outcome.ok) {
        props.onReload()
        if (kind === 'discard') props.onClose()
      }
    } finally {
      setBusy(null)
    }
  }

  /** 执行一条改派命令，返回结果供连续动作判断是否继续。 */
  const runAssigneeCommand = async (kind: string, line: string): Promise<boolean> => {
    if (busy !== null || runningWork) return false
    setBusy(kind)
    setResult(null)
    try {
      const outcome = await runCommand(props.project.scopeSessionId, line)
      setResult(outcome)
      if (outcome.ok) props.onReload()
      return outcome.ok
    } finally {
      setBusy(null)
    }
  }

  const assign = async (roleId: string): Promise<void> => {
    if (await runAssigneeCommand('assign', `/task_assign ${task.id} ${roleId}`)) setPickerOpen(false)
  }

  /** 首次打开改派列表时加载内置岗位与当前项目级人才库。 */
  const ensureLibrary = (): void => {
    setLibraryError(null)
    if (libraryLoaded) return
    setLibraryLoaded(true)
    void (async () => {
      const identity = await loadProjectIdentity(props.project.path)
      const id = identity.ok ? identity.value.projectId : null
      if (!isAlive()) return
      setProjectId(id)
      const [presetAnswer, talentAnswer] = await Promise.all([
        loadBuiltinPresets(),
        id === null ? null : listTalents('project', id),
      ])
      if (!isAlive()) return
      setBuiltins(presetAnswer.ok ? presetAnswer.value : [])
      setProjectTalents(talentAnswer?.ok === true ? talentAnswer.value : [])
      const problems: string[] = []
      if (!presetAnswer.ok) problems.push(`${presetAnswer.code}: ${presetAnswer.message}`)
      if (talentAnswer !== null && !talentAnswer.ok) problems.push(`${talentAnswer.code}: ${talentAnswer.message}`)
      if (problems.length > 0) setLibraryError(t('task.assigneePicker.failure', { detail: problems.join('；') }))
    })()
  }

  /** 胶囊开关：已分配先进名片，未分配直接进改派列表。 */
  const toggleAssignee = (): void => {
    if (busy !== null) return
    if (pickerOpen) {
      setPickerOpen(false)
      return
    }
    const hasAssignee = assigneeName !== undefined
    setAssigneePane(hasAssignee ? 'profile' : 'picker')
    setPickerOpen(true)
    if (!hasAssignee) ensureLibrary()
  }

  const openAssigneePicker = (): void => {
    setAssigneePane('picker')
    ensureLibrary()
  }

  /** 按岗位往办公室添 1 名成员，返回新成员的岗位 id。 */
  const addMember = async (title: string, inherits: string): Promise<string | undefined> => {
    const used = props.projection.roles
    const id = nextRoleId(used.map(role => role.id))
    const count = used.filter(role => roleTitleOf(role.name) === title).length + 1
    const line = `/role_upsert ${JSON.stringify({ id, name: `${title}-成员${String(count)}`, inherits })}`
    return await runAssigneeCommand('addMember', line) ? id : undefined
  }

  const addFromTalent = async (entry: LibraryEntry): Promise<void> => {
    const memberId = await addMember(entry.title, entry.inherits)
    if (memberId !== undefined) await assign(memberId)
  }

  const createAndAssign = async (): Promise<void> => {
    if (creating) return
    if (projectId === null) {
      setLibraryError(t('task.assigneePicker.projectIdMissing'))
      return
    }
    const title = roleTitleOf(newName) ?? newName.trim()
    if (title === '') return
    setCreating(true)
    try {
      const duty = newDuty.trim()
      // 新建岗位只写项目级人才库：scope 固定为 project，并绑定当前项目 id。
      const created = await createTalent({
        scope: 'project',
        projectId,
        name: title,
        description: duty,
        config: { version: 1, basePreset: 'maniu-dev', ...(duty === '' ? {} : { persona: duty }) },
      })
      if (!isAlive()) return
      if (!created.ok) {
        setLibraryError(t('task.assigneePicker.failure', { detail: `${created.code}: ${created.message}` }))
        return
      }
      const memberId = await addMember(title, 'dev')
      if (memberId !== undefined) await assign(memberId)
    } finally {
      if (isAlive()) setCreating(false)
    }
  }

  const technicalPlan = useMemo(() => {
    if (task.proposal === undefined) return undefined
    const found = props.projection.proposals.find(item => item.id === task.proposal)
    return found === undefined
      ? undefined
      : { id: found.id, title: found.title, recommendation: found.recommendation }
  }, [props.projection.proposals, task.proposal])

  const siblingTasks = useMemo(
    () => props.projection.tasks
      .filter(item => (task.requirement !== undefined ? item.requirement === task.requirement : item.proposal === task.proposal))
      .map(item => ({ id: item.id, title: item.title, state: item.state, dependsOn: item.dependsOn })),
    [props.projection.tasks, task.proposal, task.requirement],
  )

  const confirmAndAdvance = async (): Promise<void> => {
    if (busy !== null || runningWork) return
    const targetRole = task.role?.trim() ?? ''
    if (targetRole === '' && suggestedRole === undefined) {
      setResult({ ok: false, text: t('task.roleMissingForReady') })
      return
    }
    setBusy('advance')
    setResult(null)
    setFlowFailure(null)
    try {
      const assignRole = targetRole !== '' ? targetRole : suggestedRole
      if (assignRole !== undefined && assignRole !== task.role) {
        const assigned = await runCommand(props.project.scopeSessionId, `/task_assign ${task.id} ${assignRole}`)
        if (!assigned.ok) {
          setFlowFailure({ kind: 'advance', detail: assigned.text })
          setResult(assigned)
          return
        }
        props.onReload()
      }
      if (props.onStartSession === undefined) {
        const outcome = await runCommand(props.project.scopeSessionId, `/task_split_ready ${task.id}`)
        if (outcome.ok) setFlowFailure(null)
        else setFlowFailure({ kind: 'advance', detail: outcome.text })
        setResult(outcome)
        if (outcome.ok) props.onReload()
        return
      }
      const prompt = buildTaskImplementPlanPrompt(task, siblingTasks, technicalPlan)
      const started = await props.onStartSession(prompt, ARCHITECT_PRESET_ID, task.id)
      if (!started.ok) {
        setFlowFailure({ kind: 'advance', detail: started.message })
        setResult({ ok: false, text: started.message })
        return
      }
      setFlowFailure(null)
      if (started.sessionId !== undefined) {
        const title = t('task.opTitle.advancePlan', { id: task.id })
        const runId = openTaskRun('task-dev', ARCHITECT_PRESET_ID, title)
        recordTaskRunStep(runId, title, started.sessionId)
        beginBgOp({ kind: 'advance', sessionId: started.sessionId, ...(runId === null ? {} : { runId }) })
      }
    } finally {
      setBusy(null)
    }
  }

  /** 主按钮先弹二次确认；缺负责人时沿用 confirmAndAdvance 内的缺人提示直接拦截。 */
  const requestAdvance = (): void => {
    const targetRole = task.role?.trim() ?? ''
    if (targetRole === '' && suggestedRole === undefined) {
      void confirmAndAdvance()
      return
    }
    setAdvanceConfirmOpen(true)
  }

  const uncheckedVerifyCount = verifyChecklist.length - checkedVerifyItems.size
  const verifyChecklistIncomplete = verifyChecklist.length > 0 && uncheckedVerifyCount > 0

  /** 执行一条状态推进命令；成功即刷新投影（转成简洁人话），失败保留命令回执。 */
  const runFlowCommand = async (kind: 'start' | 'submit' | 'reopen' | 'accept' | 'merge', line: string): Promise<void> => {
    if (busy !== null || runningWork) return
    setBusy(kind)
    setResult(null)
    setFlowFailure(null)
    if (kind === 'merge') {
      setMergeError(null)
      setManualMergeOpen(false)
    }
    try {
      const outcome = await runCommand(props.project.scopeSessionId, line)
      if (kind === 'merge' && !outcome.ok) {
        setMergeError(outcome.text)
      } else if (outcome.ok) {
        const doneText = kind === 'start'
          ? (willIsolateBranch ? t('task.start.doneIsolated') : t('task.start.done'))
          : kind === 'submit'
            ? t('task.submit.done')
            : kind === 'reopen'
              ? t('task.reopen.done')
              : kind === 'accept'
                ? t('task.accept.done')
                : t('task.merge.done')
        setResult({ ok: true, text: doneText })
      } else {
        setResult(outcome)
      }
      if (outcome.ok) {
        invalidateEvidence()
        props.onReload()
      }
    } finally {
      setBusy(null)
    }
  }

  const startDevelopment = async (): Promise<void> => {
    await runFlowCommand('start', `/task_start ${task.id}`)
  }

  const submitAcceptance = async (): Promise<void> => {
    await runFlowCommand('submit', `/task_submit ${task.id}`)
  }

  const reopenDevelopment = async (): Promise<void> => {
    const reason = reopenReason.trim()
    setReopenReason('')
    await runFlowCommand('reopen', reason === '' ? `/task_reopen ${task.id}` : `/task_reopen ${task.id} ${reason}`)
  }

  /** 失败卡「退回开发」：把本次失败摘要或违规项作为退回原因。 */
  const reopenAfterFailure = async (): Promise<void> => {
    if (flowFailure === null) return
    const reason = flowFailure.detail.replace(/\s+/gu, ' ').trim().slice(0, 300)
    await runFlowCommand('reopen', reason === '' ? `/task_reopen ${task.id}` : `/task_reopen ${task.id} ${reason}`)
  }

  const acceptTask = async (): Promise<void> => {
    if (verifyChecklistIncomplete) return
    const reason = acceptReason.trim()
    setAcceptReason('')
    await runFlowCommand('accept', reason === '' ? `/task_accept ${task.id}` : `/task_accept ${task.id} ${reason}`)
  }

  const mergeTask = async (): Promise<void> => {
    await runFlowCommand('merge', `/task_merge ${task.id}`)
  }

  const startDevSession = async (): Promise<void> => {
    if (busy !== null || runningWork) return
    if (props.onStartSession === undefined) {
      setResult({ ok: false, text: t('task.close.unavailable') })
      return
    }
    setBusy('dev')
    setResult(null)
    setFlowFailure(null)
    try {
      const started = await props.onStartSession(
        buildTaskDevPrompt(task, contract),
        DEV_PRESET_ID,
        task.id,
        t('task.opTitle.dev', { id: task.id }),
      )
      if (!started.ok) {
        setFlowFailure({ kind: 'dev', detail: started.message })
        setResult({ ok: false, text: started.message })
        return
      }
      if (started.sessionId !== undefined) {
        const title = t('task.opTitle.dev', { id: task.id })
        const runId = openTaskRun('task-dev', DEV_PRESET_ID, title)
        recordTaskRunStep(runId, title, started.sessionId)
        beginBgOp({ kind: 'dev', sessionId: started.sessionId, ...(runId === null ? {} : { runId }) })
      }
    } finally {
      setBusy(null)
    }
  }

  /** 「继续开发」：向原开发会话续发断点指令，并重新挂回后台判定。 */
  const continueDevelopment = async (sessionId: string): Promise<void> => {
    if (props.onContinueSession === undefined) {
      setResult({ ok: false, text: t('task.close.unavailable') })
      return
    }
    if (busy !== null || runningWork) return
    setBusy('dev')
    setResult(null)
    try {
      const sent = await props.onContinueSession(
        sessionId,
        DEV_CONTINUE_PROMPT,
        false,
        t('task.opTitle.dev', { id: task.id }),
      )
      if (!sent.ok) {
        setResult({ ok: false, text: t('task.dev.continueFailed', { detail: sent.message }), sessionId })
        return
      }
      setFlowFailure(null)
      // 同一条会话重新开跑：允许再次收口，不被上一轮的去重标记挡住。
      finishedBgRef.current.delete(sessionId)
      const title = t('task.opTitle.dev', { id: task.id })
      const runId = openTaskRun('task-dev', DEV_PRESET_ID, title)
      recordTaskRunStep(runId, title, sessionId)
      beginBgOp({ kind: 'dev', sessionId, ...(runId === null ? {} : { runId }) }, bgFeeds[sessionId])
    } finally {
      setBusy(null)
    }
  }

  const startGitConflictSession = async (): Promise<void> => {
    if (busy !== null || runningWork || mergeError === null) return
    if (props.onStartSession === undefined) {
      setResult({ ok: false, text: t('task.close.unavailable') })
      return
    }
    setBusy('merge')
    setResult(null)
    try {
      const started = await props.onStartSession(
        buildTaskMergeConflictPrompt(task, mergeError),
        GIT_PRESET_ID,
        task.id,
        t('task.opTitle.merge', { id: task.id }),
      )
      if (!started.ok) {
        setResult({ ok: false, text: started.message })
        return
      }
      if (started.sessionId !== undefined) {
        const title = t('task.opTitle.merge', { id: task.id })
        const runId = openTaskRun('task-dev', GIT_PRESET_ID, title)
        recordTaskRunStep(runId, title, started.sessionId)
        beginBgOp({ kind: 'merge', sessionId: started.sessionId, ...(runId === null ? {} : { runId }) })
      }
    } finally {
      setBusy(null)
    }
  }

  /** 二次确认里的确认键：按当前确认类型分派到对应命令。 */
  const runConfirmedFlow = async (): Promise<void> => {
    const kind = flowConfirm
    setFlowConfirm(null)
    if (kind === 'start') await startDevelopment()
    else if (kind === 'submit') await submitAcceptance()
    else if (kind === 'reopen') await reopenDevelopment()
    else if (kind === 'accept') await acceptTask()
    else if (kind === 'merge') await mergeTask()
  }

  /** 发起验收收口：先认领任务，再让评审 preset 在后台复核、挂证据并调用 task_close。 */
  const startAcceptanceCloseout = async (): Promise<void> => {
    if (busy !== null || runningWork) return
    if (props.onStartSession === undefined) {
      setResult({ ok: false, text: t('task.close.unavailable') })
      return
    }
    setBusy('close')
    setResult(null)
    setFlowFailure(null)
    try {
      const started = await props.onStartSession(
        buildTaskClosePrompt(task),
        REVIEW_PRESET_ID,
        task.id,
        t('task.opTitle.close', { id: task.id }),
      )
      if (!started.ok) {
        setFlowFailure({ kind: 'close', detail: started.message })
        setResult({ ok: false, text: started.message })
        return
      }
      if (started.sessionId !== undefined) {
        const title = t('task.opTitle.close', { id: task.id })
        const runId = openTaskRun('task-close', REVIEW_PRESET_ID, title)
        recordTaskRunStep(runId, title, started.sessionId)
        beginBgOp({ kind: 'close', sessionId: started.sessionId, ...(runId === null ? {} : { runId }) })
      }
    } finally {
      setBusy(null)
    }
  }

  const submitModify = async (): Promise<void> => {
    const note = modifyNote.trim()
    if (note === '' || busy !== null || runningWork || props.onStartSession === undefined) return
    setBusy('modify')
    setResult(null)
    try {
      const prompt = buildTaskModifyPrompt(task, note, technicalPlan)
      const started = await props.onStartSession(prompt, MANAGER_PRESET_ID, task.id)
      if (!started.ok) {
        setResult({ ok: false, text: started.message })
        return
      }
      if (started.sessionId !== undefined) {
        const title = t('task.opTitle.modify', { id: task.id })
        const runId = openTaskRun('task-dev', MANAGER_PRESET_ID, title)
        recordTaskRunStep(runId, title, started.sessionId)
        beginBgOp({ kind: 'modify', sessionId: started.sessionId, ...(runId === null ? {} : { runId }) })
      }
    } finally {
      setBusy(null)
    }
  }
  /** 待确认任务缺详细设计时，让研发经理原地补写；完成后刷新任务说明。 */
  const generateDesign = async (): Promise<void> => {
    if (busy !== null || runningWork || props.onStartSession === undefined) return
    setBusy('design')
    setResult(null)
    setDesignFailed(false)
    setFlowFailure(null)
    try {
      const requirementText = props.projection.requirements.find(row => row.id === task.requirement)?.text ?? ''
      const prompt = buildTaskDesignPrompt(task, requirementText)
      const started = await props.onStartSession(prompt, MANAGER_PRESET_ID, task.id)
      if (!started.ok) {
        setDesignFailed(true)
        setFlowFailure({ kind: 'design', detail: started.message })
        setResult({ ok: false, text: started.message })
        return
      }
      if (started.sessionId !== undefined) {
        const title = t('task.opTitle.design', { id: task.id })
        const runId = openTaskRun('task-dev', MANAGER_PRESET_ID, title)
        recordTaskRunStep(runId, title, started.sessionId)
        beginBgOp({ kind: 'design', sessionId: started.sessionId, ...(runId === null ? {} : { runId }) })
      }
    } finally {
      setBusy(null)
    }
  }
  const gradeText = task.grade === 'A'
    ? t('task.scope.gradeA')
    : task.grade === 'B'
      ? t('task.scope.gradeB')
      : task.grade === 'C'
        ? t('task.scope.gradeC')
        : undefined
  const trackText = trackLabel(task.track)
  const blockingDeps = useMemo(() => {
    if (task.dependsOn.length === 0) return []
    const byId = new Map(props.projection.tasks.map(item => [item.id, item]))
    return task.dependsOn.filter(depId => byId.get(depId)?.state !== 'closed')
  }, [props.projection.tasks, task.dependsOn])
  const showContractSection = contract !== undefined || task.state !== 'drafting'
  const missingEvidence = evidenceState !== null && evidenceState.readable ? evidenceState.missing : []
  const submitDisabled = busy !== null || runningWork || missingEvidence.length > 0
  /** 失败回执对应后台会话且页面能打开它时，错误条右侧给出「查看对话」。 */
  const openFailedSession = result !== null && !result.ok && result.sessionId !== undefined
    && props.onOpenSession !== undefined
    ? { sessionId: result.sessionId, open: props.onOpenSession }
    : undefined
  const recoveryActions = ((): readonly ResultAction[] => {
    if (result === null || result.ok || flowFailure === null) return []
    if (flowFailure.kind === 'dev') {
      const sessionId = flowFailure.sessionId
      if (sessionId === undefined || props.onContinueSession === undefined) return []
      return [{
        id: 'dev-continue',
        label: t('task.dev.continue'),
        tone: 'primary',
        onPress: () => { void continueDevelopment(sessionId) },
      }]
    }
    if (flowFailure.kind === 'close') {
      return [
        ...(task.state === 'verifying'
          ? [{
            id: 'close-reopen',
            label: t('task.reopen'),
            tone: 'secondary' as const,
            onPress: () => { void reopenAfterFailure() },
          }]
          : []),
        {
          id: 'close-recheck',
          label: t('task.close.recheck'),
          tone: 'primary' as const,
          onPress: () => { void startAcceptanceCloseout() },
        },
      ]
    }
    if (flowFailure.kind === 'design') {
      return [{
        id: 'design-retry',
        label: t('task.design.retry'),
        tone: 'primary',
        onPress: () => { void generateDesign() },
      }]
    }
    return [{
      id: 'advance-retry',
      label: t('task.design.retry'),
      tone: 'primary',
      onPress: () => { void confirmAndAdvance() },
    }]
  })()
  const startBlockedHint = blockingDeps.length === 0
    ? undefined
    : t('task.start.blocked', { deps: blockingDeps.join('、') })
  const willIsolateBranch = task.grade === 'A'
    || task.grade === 'B'
    || props.projection.tasks.some(
      other => other.id !== task.id && (other.state === 'implementing' || other.state === 'verifying'),
    )
  const flowCopy = flowConfirm === null
    ? null
    : flowConfirm === 'start'
      ? {
        title: t('task.start.confirmTitle'),
        hint: willIsolateBranch
          ? t('task.start.confirmHintIsolated', { branch: `task/${task.id}` })
          : t('task.start.confirmHint'),
        confirm: t('task.start.confirm'),
      }
      : flowConfirm === 'submit'
        ? {
          title: t('task.submit.confirmTitle'),
          hint: t('task.submit.confirmHint'),
          confirm: t('task.submit.confirm'),
        }
        : flowConfirm === 'accept'
          ? {
            title: t('task.accept.confirmTitle'),
            hint: t('task.accept.confirmHint'),
            confirm: t('task.accept.confirm'),
          }
          : flowConfirm === 'merge'
            ? {
              title: t('task.merge.confirmTitle'),
              hint: t('task.merge.confirmHint', { branch: task.worktree?.branch ?? `task/${task.id}` }),
              confirm: t('task.merge.confirm'),
            }
            : {
              title: t('task.reopen.confirmTitle'),
              hint: t('task.reopen.confirmHint'),
              confirm: t('task.reopen.confirm'),
            }

  return (
    <DetailDrawer
      testId="task-detail"
      closeTestId="task-detail-close"
      expandable={false}
      onClose={props.onClose}
      attributes={{ 'data-task-id': task.id }}
      head={(
        <div className="task-detail-head">
          <span className="mono">{task.id}</span>
          <Chip size="sm" variant="soft">{STATE_LABELS[task.state] ?? task.state}</Chip>
        </div>
      )}
    >
      <div className="task-detail-shell">
        <header className="task-detail-hero">
          <h3 className="task-detail-title" data-testid="task-detail-title">{task.title}</h3>
          <div className="task-detail-chips">
            {trackText !== undefined && (
              <span className="task-detail-pill">
                <span className="task-detail-pill-label">所属端</span>
                <strong>{trackText}</strong>
              </span>
            )}
            <div className="task-assignee-anchor" ref={assigneeAnchorRef}>
              <button
                type="button"
                className="task-detail-pill task-assignee-pill"
                data-testid="task-assignee-pill"
                aria-haspopup="dialog"
                aria-expanded={pickerOpen}
                aria-label={assigneeName === undefined
                  ? t('task.assigneeProfile.choose')
                  : t('task.assigneeProfile.open', { name: assigneeName })}
                disabled={busy !== null || task.state === 'closed'}
                onClick={toggleAssignee}
              >
                <span className="task-detail-pill-label">{t('task.assignee.label')}</span>
                <strong data-testid="task-assignee-name">{displayRole}</strong>
              </button>
              {pickerOpen && (
                <div
                  className="task-assignee-card"
                  data-testid="task-assignee-popover"
                  role="dialog"
                  aria-label={t('task.assigneeProfile.title')}
                >
                  {assigneePane === 'profile' && assigneeName !== undefined
                    ? (
                      <div className="task-assignee-profile" data-testid="task-assignee-profile">
                        <header className="task-assignee-profile-head">
                          <span className="task-assignee-avatar is-large" aria-hidden="true">{initialOf(assigneeName)}</span>
                          <span className="task-assignee-profile-identity">
                            <strong className="task-assignee-profile-name" data-testid="task-assignee-profile-name">{assigneeName}</strong>
                            <span className="task-assignee-profile-meta">
                              {assigneeIdentity.roleTitle !== undefined
                                && assigneeIdentity.roleTitle !== assigneeName
                                && (
                                  <span className="task-assignee-role-badge" data-testid="task-assignee-role-badge">
                                    {assigneeIdentity.roleTitle}
                                  </span>
                                )}
                              {assigneeIdentity.derivedFrom !== undefined && (
                                <span className="task-assignee-derived" data-testid="task-assignee-derived">
                                  {t('task.assigneeProfile.derivedFrom', { source: assigneeIdentity.derivedFrom })}
                                </span>
                              )}
                            </span>
                          </span>
                        </header>
                        {assigneeIdentity.persona !== undefined && assigneeIdentity.persona.trim() !== '' && (
                          <section className="task-assignee-section">
                            <h5>{t('task.assigneeProfile.duty')}</h5>
                            <p className="task-assignee-persona" data-testid="task-assignee-persona">{assigneeIdentity.persona}</p>
                          </section>
                        )}
                        {assigneeSkills.length > 0 && (
                          <section className="task-assignee-section">
                            <h5>{t('task.assigneeProfile.skills')}</h5>
                            <div className="task-assignee-tags" data-testid="task-assignee-skills">
                              {assigneeSkills.map(skill => (
                                <span key={skill} className="task-assignee-tag">{skill}</span>
                              ))}
                            </div>
                          </section>
                        )}
                        <p className="task-assignee-stats" data-testid="task-assignee-stats">
                          {t('task.assigneeProfile.stats', assigneeStats)}
                        </p>
                        <div className="task-assignee-actions">
                          <Button
                            variant="secondary"
                            size="sm"
                            data-testid="task-assignee-change"
                            isDisabled={busy !== null}
                            onPress={openAssigneePicker}
                          >
                            {t('task.assigneeProfile.change')}
                          </Button>
                        </div>
                      </div>
                    )
                    : (
                      <div className="task-assignee-picker" data-testid="task-assignee-picker">
                        <div className="task-assignee-card-head">
                          {assigneeName !== undefined
                            ? (
                              <button
                                type="button"
                                className="task-assignee-back"
                                data-testid="task-assignee-back"
                                aria-label={t('task.assigneeProfile.back')}
                                onClick={() => { setAssigneePane('profile') }}
                              >
                                <ArrowLeft size={14} aria-hidden="true" />
                              </button>
                            )
                            : <span className="task-assignee-card-title">{t('task.assigneePicker.title')}</span>}
                          <Button variant="ghost" size="sm" data-testid="task-assignee-close" onPress={() => { setPickerOpen(false) }}>
                            {t('task.assigneePicker.cancel')}
                          </Button>
                        </div>
                        <h5>{t('task.assigneePicker.office')}</h5>
                        {officeEntries.length === 0
                          ? <p className="empty">{t('task.assigneePicker.emptyOffice')}</p>
                          : (
                            <ul className="plain-list compact">
                              {officeEntries.map(entry => (
                                <li key={entry.id}>
                                  <button
                                    type="button"
                                    className="link-button task-assignee-option"
                                    data-testid="task-assignee-option"
                                    data-role-id={entry.id}
                                    disabled={busy !== null}
                                    onClick={() => { void assign(entry.id) }}
                                  >
                                    <span className="task-assignee-option-name">{entry.displayName}</span>
                                    {entry.personName !== undefined && (
                                      <span className="task-assignee-role-badge">{entry.roleTitle}</span>
                                    )}
                                    {entry.id === assigneeRoleId && (
                                      <span
                                        className="task-assignee-current"
                                        role="img"
                                        aria-label={t('task.assigneePicker.current')}
                                        data-testid="task-assignee-current"
                                      >
                                        <Check size={13} aria-hidden="true" />
                                      </span>
                                    )}
                                  </button>
                                </li>
                              ))}
                            </ul>
                          )}
                        <h5>{t('task.assigneePicker.withoutOffice')}</h5>
                        <Button
                          variant="secondary"
                          size="sm"
                          data-testid="task-assignee-from-talent"
                          onPress={() => { setShowTalents(current => !current) }}
                        >
                          {t('task.assigneePicker.fromTalent')}
                        </Button>
                        {showTalents && (
                          libraryEntries.length === 0
                            ? <p className="empty">{t('task.assigneePicker.emptyTalent')}</p>
                            : (
                              <ul className="plain-list compact">
                                {libraryEntries.map(entry => (
                                  <li key={entry.key}>
                                    <button
                                      type="button"
                                      className="link-button"
                                      data-testid="task-assignee-talent-option"
                                      data-role-title={entry.title}
                                      disabled={busy !== null}
                                      onClick={() => { void addFromTalent(entry) }}
                                    >
                                      {entry.title}
                                    </button>
                                  </li>
                                ))}
                              </ul>
                            )
                        )}
                        <Button
                          variant="secondary"
                          size="sm"
                          data-testid="task-assignee-create-toggle"
                          onPress={() => { setShowCreate(current => !current) }}
                        >
                          {t('task.assigneePicker.createRole')}
                        </Button>
                        {showCreate && (
                          <div className="task-assignee-create" data-testid="task-assignee-create-form">
                            <label className="field">
                              <span>{t('task.assigneePicker.roleName')}</span>
                              <input
                                className="input"
                                data-testid="task-assignee-new-name"
                                value={newName}
                                placeholder={t('task.assigneePicker.roleNamePlaceholder')}
                                onChange={(event) => { setNewName(event.target.value) }}
                              />
                            </label>
                            <label className="field">
                              <span>{t('task.assigneePicker.duty')}</span>
                              <textarea
                                className="input"
                                data-testid="task-assignee-new-duty"
                                value={newDuty}
                                placeholder={t('task.assigneePicker.dutyPlaceholder')}
                                onChange={(event) => { setNewDuty(event.target.value) }}
                              />
                            </label>
                            <div className="action-row">
                              <Button
                                variant="primary"
                                size="sm"
                                data-testid="task-assignee-create-submit"
                                isDisabled={creating || newName.trim() === ''}
                                onPress={() => { void createAndAssign() }}
                              >
                                {creating ? t('task.assigneePicker.busy') : t('task.assigneePicker.submit')}
                              </Button>
                            </div>
                          </div>
                        )}
                        {libraryError !== null && <p className="problem" data-testid="task-assignee-library-error">{libraryError}</p>}
                      </div>
                    )}
                </div>
              )}
            </div>
            <span className="task-detail-pill">
              <span className="task-detail-pill-label">执行顺序</span>
              <strong>{blockingDeps.length === 0 ? '可立即开始' : `需先完成 ${blockingDeps.join('、')}`}</strong>
            </span>
            {(task.requirement ?? task.proposal) !== undefined && (
              <span className="task-detail-pill">
                <span className="task-detail-pill-label">关联</span>
                <strong className="mono">{task.requirement ?? task.proposal}</strong>
              </span>
            )}
          </div>
        </header>

        <section className="task-detail-action-card" data-testid="task-actions">
          {task.state === 'drafting'
            ? (
              <>
                <div className="task-detail-action-row">
                  <div className="task-detail-action-buttons">
                    <Button
                      variant="primary"
                      size="sm"
                      data-testid="task-confirm-advance"
                      isDisabled={busy !== null || runningWork}
                      onPress={requestAdvance}
                    >
                      {bgOp?.kind === 'advance' && <Loader2 className="prototype-spin" size={14} aria-hidden="true" />}
                      <span>{bgOp?.kind === 'advance' ? t('task.confirmAdvancing') : t('task.confirmAdvance')}</span>
                    </Button>
                    {props.onStartSession !== undefined && (
                      <Button
                        isIconOnly
                        variant="secondary"
                        size="sm"
                        data-testid="task-modify-toggle"
                        aria-label={t('task.modify')}
                        ref={(node) => { if (node !== null) node.title = t('task.modify') }}
                        isDisabled={busy !== null || runningWork}
                        onPress={() => { setDiscardConfirm(false); setModifyOpen(current => !current) }}
                      >
                        <Pencil size={14} aria-hidden="true" />
                      </Button>
                    )}
                    <Button
                      isIconOnly
                      variant="ghost"
                      size="sm"
                      data-testid="task-discard-toggle"
                      aria-label={t('task.discard')}
                      ref={(node) => { if (node !== null) node.title = t('task.discard') }}
                      isDisabled={busy !== null || runningWork}
                      onPress={() => { setModifyOpen(false); setDiscardConfirm(current => !current) }}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                    </Button>
                  </div>
                </div>
                {modifyOpen && (
                  <div className="task-modify-box" data-testid="task-modify-box">
                    <textarea
                      className="prototype-regen-textarea"
                      data-testid="task-modify-input"
                      value={modifyNote}
                      placeholder={t('task.modifyPlaceholder')}
                      onChange={(event) => { setModifyNote(event.target.value) }}
                    />
                    <div className="action-row">
                      <Button
                        size="sm"
                        variant="primary"
                        data-testid="task-modify-submit"
                        isDisabled={busy !== null || runningWork || modifyNote.trim() === ''}
                        onPress={() => { void submitModify() }}
                      >
                        {t('task.modifySubmit')}
                      </Button>
                      <Button size="sm" variant="ghost" onPress={() => { setModifyOpen(false) }}>
                        {t('task.cancel')}
                      </Button>
                    </div>
                  </div>
                )}
                {discardConfirm && (
                  <div className="action-row" data-testid="task-discard-confirm-box">
                    <span className="detail-note">{t('task.discardConfirm')}</span>
                    <Button
                      size="sm"
                      variant="danger"
                      data-testid="task-discard-confirm"
                      isDisabled={busy !== null || runningWork}
                      onPress={() => { void execute('discard', `/task_discard ${task.id}`) }}
                    >
                      {t('task.discardConfirmAction')}
                    </Button>
                    <Button size="sm" variant="ghost" onPress={() => { setDiscardConfirm(false) }}>
                      {t('task.cancel')}
                    </Button>
                  </div>
                )}
                {contract !== undefined && (
                  <div className="task-detail-action-row">
                    <div className="task-detail-action-buttons">
                      <Button variant="secondary" size="sm" data-testid="task-sign" isDisabled={busy !== null} onPress={() => { void execute('sign', `/contract_sign ${task.id}`) }}>{t('task.signContract')}</Button>
                      <Button variant="secondary" size="sm" data-testid="task-contract" isDisabled={busy !== null} onPress={() => { void execute('contract', `/task_contract ${task.id}`) }}>{t('task.confirmContract')}</Button>
                    </div>
                  </div>
                )}
              </>
            )
            : task.state === 'contracted'
              ? (
                <div className="task-detail-action-row">
                  <div className="task-detail-action-buttons">
                    <span title={startBlockedHint} data-testid="task-start-wrap">
                      <Button
                        variant="primary"
                        size="sm"
                        data-testid="task-start"
                        isDisabled={busy !== null || runningWork || blockingDeps.length > 0}
                        {...(startBlockedHint === undefined ? {} : { 'aria-describedby': 'task-start-blocked-hint' })}
                        onPress={() => { setFlowConfirm('start') }}
                      >
                        {busy === 'start' && <Loader2 className="prototype-spin" size={14} aria-hidden="true" />}
                        <span>{busy === 'start' ? t('task.start.running') : t('task.start')}</span>
                      </Button>
                    </span>
                    <Button variant="secondary" size="sm" data-testid="task-bind" isDisabled={busy !== null} onPress={() => { void execute('bind', `/task_bind ${task.id}`) }}>{t('task.claimSession')}</Button>
                  </div>
                  {startBlockedHint !== undefined && (
                    <p className="detail-note" id="task-start-blocked-hint" data-testid="task-start-blocked">
                      {startBlockedHint}
                    </p>
                  )}
                </div>
              )
              : task.state === 'implementing'
                ? (
                  <div className="task-detail-action-row">
                    <div className="task-detail-action-buttons">
                      {props.onStartSession !== undefined && (
                        <Button
                          variant={submitDisabled && !runningWork ? 'primary' : 'secondary'}
                          size="sm"
                          data-testid="task-dev-start"
                          isDisabled={busy !== null || runningWork}
                          onPress={() => { void startDevSession() }}
                        >
                          {(busy === 'dev' || bgOp?.kind === 'dev') && <Loader2 className="prototype-spin" size={14} aria-hidden="true" />}
                          <span>{busy === 'dev' || bgOp?.kind === 'dev' ? t('task.dev.running') : t('task.dev.start')}</span>
                        </Button>
                      )}
                      <Button
                        variant={submitDisabled && !runningWork && props.onStartSession !== undefined ? 'secondary' : 'primary'}
                        size="sm"
                        data-testid="task-submit"
                        isDisabled={submitDisabled}
                        onPress={() => { setFlowConfirm('submit') }}
                      >
                        {busy === 'submit' && <Loader2 className="prototype-spin" size={14} aria-hidden="true" />}
                        <span>{busy === 'submit' ? t('task.submit.running') : t('task.submit')}</span>
                      </Button>
                      <Button variant="secondary" size="sm" data-testid="task-bind" isDisabled={busy !== null} onPress={() => { void execute('bind', `/task_bind ${task.id}`) }}>{t('task.claimSession')}</Button>
                    </div>
                    {evidenceState !== null && !evidenceState.readable && (
                      <p className="detail-note" data-testid="task-evidence-unreadable">{t('task.evidence.unreadable')}</p>
                    )}
                    {evidenceState !== null && evidenceState.readable && task.evidence.length > 0 && (
                      <div className="task-evidence-check" data-testid="task-submit-evidence">
                        <p className="task-evidence-summary" data-testid="task-submit-evidence-summary">
                          {missingEvidence.length === 0
                            ? t('task.submit.readySummary')
                            : t('task.submit.missingSummary', { count: missingEvidence.length })}
                        </p>
                        <ul className="task-evidence-list">
                          {evidenceState.required.map((name) => {
                            const satisfied = evidenceState.satisfied.includes(name)
                            return (
                              <li
                                key={name}
                                className="task-evidence-item"
                                data-testid="task-submit-evidence-item"
                                data-evidence={name}
                                data-ok={satisfied ? 'true' : 'false'}
                                title={name}
                              >
                                {satisfied
                                  ? <Check size={14} className="task-evidence-icon is-ready" aria-hidden="true" />
                                  : <X size={14} className="task-evidence-icon is-missing" aria-hidden="true" />}
                                <span className="task-evidence-name">{evidenceLabel(name, t)}</span>
                                <span className="task-evidence-state">
                                  {satisfied ? t('task.submit.evidenceReady') : t('task.submit.evidenceMissing')}
                                </span>
                              </li>
                            )
                          })}
                        </ul>
                      </div>
                    )}
                  </div>
                )
                : task.state === 'verifying'
                  ? (
                    <div className="task-detail-action-row">
                      <div className="task-detail-action-buttons">
                        <Button
                          variant="primary"
                          size="sm"
                          data-testid="task-accept"
                          isDisabled={busy !== null || runningWork || verifyChecklistIncomplete}
                          onPress={() => { setFlowConfirm('accept') }}
                        >
                          {busy === 'accept' && <Loader2 className="prototype-spin" size={14} aria-hidden="true" />}
                          <span>{busy === 'accept' ? t('task.accept.running') : t('task.accept')}</span>
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          data-testid="task-close-start"
                          isDisabled={busy !== null || runningWork}
                          onPress={() => { void startAcceptanceCloseout() }}
                        >
                          {(busy === 'close' || bgOp?.kind === 'close' || taskRunningSession !== undefined) && <Loader2 className="prototype-spin" size={14} aria-hidden="true" />}
                          <span>{busy === 'close' || bgOp?.kind === 'close'
                            ? t('task.close.running')
                            : taskRunningSession !== undefined ? t('task.runningCloseout') : t('task.close.start')}</span>
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          data-testid="task-reopen"
                          isDisabled={busy !== null || runningWork}
                          onPress={() => { setFlowConfirm('reopen') }}
                        >
                          {busy === 'reopen' && <Loader2 className="prototype-spin" size={14} aria-hidden="true" />}
                          <span>{busy === 'reopen' ? t('task.reopen.running') : t('task.reopen')}</span>
                        </Button>
                        <Button variant="ghost" size="sm" data-testid="task-bind" isDisabled={busy !== null} onPress={() => { void execute('bind', `/task_bind ${task.id}`) }}>{t('task.claimSession')}</Button>
                      </div>
                      {verifyChecklistIncomplete && (
                        <p className="detail-note" data-testid="task-accept-check-hint">
                          {t('task.accept.checkAllFirst', { count: uncheckedVerifyCount })}
                        </p>
                      )}
                    </div>
                  )
                  : task.state === 'closed'
                    ? (
                      task.worktree !== undefined && task.worktree.mergedAt === undefined
                        ? (
                          <div className="task-detail-action-row">
                            <div className="task-detail-action-buttons">
                              <Button
                                variant="primary"
                                size="sm"
                                data-testid="task-merge"
                                isDisabled={busy !== null || runningWork}
                                onPress={() => { setFlowConfirm('merge') }}
                              >
                                {(busy === 'merge' || bgOp?.kind === 'merge') && <Loader2 className="prototype-spin" size={14} aria-hidden="true" />}
                                <span>{busy === 'merge' ? t('task.merge.running') : t('task.merge')}</span>
                              </Button>
                            </div>
                          </div>
                        )
                        : null
                    )
                    : (
                      <div className="task-detail-action-row">
                        <div className="task-detail-action-buttons">
                          {contract !== undefined && (
                            <Button variant="primary" size="sm" data-testid="task-sign" isDisabled={busy !== null} onPress={() => { void execute('sign', `/contract_sign ${task.id}`) }}>{t('task.signContract')}</Button>
                          )}
                          <Button variant="secondary" size="sm" data-testid="task-bind" isDisabled={busy !== null} onPress={() => { void execute('bind', `/task_bind ${task.id}`) }}>{t('task.claimSession')}</Button>
                        </div>
                      </div>
                    )}
          {runningWork && props.onOpenSession !== undefined && runningSessionId !== undefined && (
            <div className="prototype-generating-bar" data-testid={bgOp === null ? 'task-running' : 'task-bg-running'}>
              <span className="prototype-generating-bar-main">
                <Loader2 className="prototype-spin" size={14} aria-hidden="true" />
                <span data-testid="task-running-label">
                  {bgOp === null
                    ? task.state === 'verifying' ? t('task.runningCloseout') : t('task.runningBusy')
                    : bgOp.kind === 'advance'
                      ? t('task.confirmAdvancing')
                      : bgOp.kind === 'design'
                        ? t('task.design.running')
                        : bgOp.kind === 'close'
                          ? t('task.close.running')
                          : bgOp.kind === 'merge'
                            ? t('task.merge.gitExpertRunning')
                            : bgOp.kind === 'dev'
                              ? t('task.dev.running')
                              : t('task.modifyRunning')}
                </span>
              </span>
              <Button
                size="sm"
                variant="ghost"
                data-testid={bgOp === null ? 'task-running-open-session' : 'task-bg-view-session'}
                onPress={() => { props.onOpenSession?.(runningSessionId) }}
              >
                {bgOp === null ? t('task.viewRunningSession') : t('task.viewSession')}
              </Button>
            </div>
          )}
          {mergeError !== null && (
            <div className="problem task-action-result" data-testid="task-merge-conflict" data-ok="false">
              <div>
                <strong>{t('task.merge.conflictTitle')}</strong>
                <div className="task-action-result-text" data-testid="task-merge-conflict-text">{mergeError}</div>
                <div className="task-detail-action-buttons" style={{ marginTop: 8 }}>
                  <Button
                    variant="secondary"
                    size="sm"
                    data-testid="task-merge-manual"
                    onPress={() => { setManualMergeOpen(open => !open) }}
                  >
                    {t('task.merge.manual')}
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    data-testid="task-merge-git-expert"
                    isDisabled={busy !== null || runningWork}
                    onPress={() => { void startGitConflictSession() }}
                  >
                    {t('task.merge.gitExpert')}
                  </Button>
                </div>
                {manualMergeOpen && (
                  <div className="task-detail-disclosure" style={{ marginTop: 8 }} data-testid="task-merge-manual-guide">
                    <p className="detail-line">{t('task.merge.manualHint')}</p>
                    <p className="detail-line mono">{t('task.merge.manualBranch', { branch: task.worktree?.branch ?? `task/${task.id}` })}</p>
                    {task.worktree?.path !== undefined && (
                      <p className="detail-line mono">{t('task.merge.manualPath', { path: task.worktree.path })}</p>
                    )}
                    <Button
                      variant="secondary"
                      size="sm"
                      data-testid="task-merge-retry"
                      isDisabled={busy !== null || runningWork}
                      onPress={() => { void mergeTask() }}
                    >
                      {t('task.merge.retry')}
                    </Button>
                  </div>
                )}
              </div>
            </div>
          )}
          {result !== null && (
            openFailedSession !== undefined
              ? (
                <div className="problem task-action-result" data-testid="task-action-result" data-ok="false">
                  <span data-testid="task-action-result-text">{result.text}</span>
                  <Button
                    variant="secondary"
                    size="sm"
                    data-testid="task-action-result-open-session"
                    onPress={() => { openFailedSession.open(openFailedSession.sessionId) }}
                  >
                    {t('task.resultViewSession')}
                  </Button>
                </div>
              )
              : (
                <p className={result.ok ? 'detail-line' : 'problem'} data-testid="task-action-result" data-ok={result.ok ? 'true' : 'false'}>
                  <span data-testid="task-action-result-text">{result.text}</span>
                </p>
              )
          )}
          {recoveryActions.length > 0 && (
            <div className="task-detail-action-buttons task-result-actions" data-testid="task-result-actions">
              {recoveryActions.map(action => (
                <Button
                  key={action.id}
                  size="sm"
                  variant={action.tone}
                  data-testid={`task-result-action-${action.id}`}
                  isDisabled={busy !== null || runningWork}
                  onPress={() => { action.onPress() }}
                >
                  {action.label}
                </Button>
              ))}
            </div>
          )}
        </section>

        <div className="task-detail-grid">
          <div className="task-detail-main">
            <section className="task-detail-card" data-testid="task-description" key={task.id}>
              <div className="task-detail-card-head">
                <h4 className="task-detail-card-title">任务说明</h4>
                {descriptionParts.technical !== '' && (
                  <Button
                    isIconOnly
                    className="task-detail-icon-action"
                    variant="ghost"
                    size="sm"
                    data-testid="task-tech-open"
                    aria-label={t('task.showTechnicalDetails')}
                    ref={(node) => { if (node !== null) node.title = t('task.showTechnicalDetails') }}
                    onPress={() => { setTechReaderOpen(true) }}
                  >
                    <FileText size={15} aria-hidden="true" />
                  </Button>
                )}
              </div>
              {descriptionParts.summary === ''
                ? <p className="empty">（没有描述）</p>
                : <p className="task-summary-text">{descriptionParts.summary}</p>}
              {(descriptionParts.design !== '' || task.state === 'drafting') && (
                <TaskDesignSection
                  design={descriptionParts.design}
                  taskId={task.id}
                  generating={bgOp?.kind === 'design'}
                  failed={designFailed}
                  canGenerate={props.onStartSession !== undefined && task.state === 'drafting' && !runningWork && busy === null}
                  onGenerate={() => { void generateDesign() }}
                  t={t}
                />
              )}

              <details className="task-detail-disclosure" data-testid="task-scope">
                <summary className="task-detail-disclosure-head">
                  <ChevronDown className="task-detail-disclosure-chevron" size={14} aria-hidden="true" />
                  <span>{t('task.scopeDetails')}</span>
                </summary>
                <dl className="task-scope-list">
                  {gradeText !== undefined && (
                    <div className="task-scope-item">
                      <dt>{t('task.scope.gradeLabel')}</dt>
                      <dd data-testid="task-scope-grade">{gradeText}</dd>
                    </div>
                  )}
                  <div className="task-scope-item">
                    <dt>允许修改路径</dt>
                    <dd data-testid="task-paths">
                      {task.paths.length === 0
                        ? <span className="empty">暂未限定</span>
                        : (
                          <div className="task-path-chips">
                            {task.paths.map(path => <code key={path} className="task-path-chip">{path}</code>)}
                          </div>
                        )}
                    </dd>
                  </div>
                  {task.dependsOn.length > 0 && (
                    <div className="task-scope-item">
                      <dt>前置依赖</dt>
                      <dd className="mono">{task.dependsOn.join('、')}</dd>
                    </div>
                  )}
                  {task.rules.length > 0 && (
                    <div className="task-scope-item">
                      <dt>规范约束</dt>
                      <dd data-testid="task-rules">{ruleLabels.join('、')}</dd>
                    </div>
                  )}
                  {task.evidence.length > 0 && (
                    <div className="task-scope-item">
                      <dt>验收命令</dt>
                      <dd data-testid="task-evidence">{task.evidence.join('、')}</dd>
                    </div>
                  )}
                  {task.irreversible.length > 0 && (
                    <div className="task-scope-item">
                      <dt>不可逆动作</dt>
                      <dd>{task.irreversible.join('、')}</dd>
                    </div>
                  )}
                  {task.session !== undefined && (
                    <div className="task-scope-item">
                      <dt>认领会话</dt>
                      <dd className="mono">{task.session}</dd>
                    </div>
                  )}
                </dl>
              </details>

              {showContractSection && (
                <details className="task-detail-disclosure" data-testid="task-contract-section">
                  <summary className="task-detail-disclosure-head">
                    <ChevronDown className="task-detail-disclosure-chevron" size={14} aria-hidden="true" />
                    <span>开发契约</span>
                  </summary>
                  {contract === undefined
                    ? <p className="empty" data-testid="task-contract-missing">暂未生成契约。</p>
                    : (
                      <div className="task-contract-body">
                        <p className="detail-line">
                          签署：
                          <span data-testid="task-contract-signed">
                            {contract.signedBy === null ? '未签署' : contract.signedBy === 'human' ? '人签' : `AI 自签（${contract.signedActor ?? '未知角色'}）`}
                          </span>
                          {contract.signedAt === null ? '' : ` · ${contract.signedAt}`}
                        </p>
                        <h5>要改什么</h5>
                        {textList(contract.change)}
                        <h5>不改什么</h5>
                        {textList(contract.notChange)}
                        <h5>验收标准</h5>
                        <ul className="task-clean-list" data-testid="task-acceptance">
                          {contract.acceptance.map(item => <li key={item}>{item}</li>)}
                        </ul>
                        <h5>失败条件</h5>
                        {textList(contract.failIf)}
                      </div>
                    )}
                </details>
              )}
            </section>

            {task.state === 'implementing' && (
              <section className="task-detail-card" data-testid="task-dev-progress">
                <div className="task-detail-card-head">
                  <h4 className="task-detail-card-title">{t('task.dev.progressTitle')}</h4>
                  {evidenceState !== null && evidenceState.readable && task.evidence.length > 0 && (
                    <span className="detail-line" data-testid="task-dev-checks-progress">
                      {t('task.dev.checksProgress', {
                        done: evidenceState.satisfied.length,
                        total: evidenceState.required.length,
                      })}
                    </span>
                  )}
                </div>
                {runningWork && runningSessionId !== undefined
                  ? (
                    <div className="dev-progress-live" data-testid="task-dev-progress-live">
                      <div className="dev-progress-head">
                        <span className="dev-progress-status">
                          <span className="runner-dot is-running" aria-hidden="true" />
                          <span>
                            {devLiveFeed === undefined || devLiveFeed.phase === 'connecting'
                              ? t('task.dev.phaseConnecting')
                              : devLiveFeed.phase === 'thinking'
                                ? t('task.dev.phaseThinking')
                                : devLiveFeed.phase === 'tool-streaming' || devLiveFeed.phase === 'tool-running'
                                  ? t('task.dev.phaseTool')
                                  : t('task.dev.phaseStreaming')}
                          </span>
                          {devLiveFeed !== undefined && devLiveFeed.step > 0 && (
                            <span className="runner-cmd-badge">
                              {t('task.dev.stepLabel', { step: devLiveFeed.step })}
                            </span>
                          )}
                        </span>
                        {props.onOpenSession !== undefined && (
                          <Button
                            size="sm"
                            variant="ghost"
                            data-testid="task-dev-open-session"
                            onPress={() => { props.onOpenSession?.(runningSessionId) }}
                          >
                            {t('task.dev.openSession')}
                          </Button>
                        )}
                      </div>
                      {devLiveFeed !== undefined && devLiveFeed.snippet.trim() !== '' && (
                        <pre className="dev-progress-snippet" data-testid="task-dev-snippet">
                          {devLiveFeed.snippet}
                        </pre>
                      )}
                    </div>
                  )
                  : (
                    <div className="dev-progress-live" data-testid="task-dev-progress-idle">
                      <p className="detail-line">{t('task.dev.idleHint')}</p>
                      {props.onStartSession !== undefined && (
                        <div>
                          <Button
                            size="sm"
                            variant="secondary"
                            data-testid="task-dev-start-card"
                            isDisabled={busy !== null || runningWork}
                            onPress={() => { void startDevSession() }}
                          >
                            {t('task.dev.start')}
                          </Button>
                        </div>
                      )}
                    </div>
                  )}
              </section>
            )}

            {task.state === 'verifying' && (
              <section className="task-detail-card" data-testid="task-verify-guide">
                <div className="task-detail-card-head">
                  <h4 className="task-detail-card-title">{t('task.verifyGuide.title')}</h4>
                  {verifyChecklist.length > 0 && (
                    <span className="detail-line" data-testid="task-verify-progress">
                      {t('task.verifyGuide.progress', { checked: checkedVerifyItems.size, total: verifyChecklist.length })}
                    </span>
                  )}
                </div>

                <div className="verify-guide-section">
                  <div className="verify-guide-subhead">
                    <span>{t('task.verifyGuide.checklistTitle')}</span>
                    {verifyChecklist.length > 0 && (
                      <Button
                        size="sm"
                        variant="ghost"
                        data-testid="task-verify-toggle-all"
                        onPress={() => {
                          setCheckedVerifyItems(
                            verifyChecklistIncomplete
                              ? new Set(verifyChecklist.map((_, index) => index))
                              : new Set(),
                          )
                        }}
                      >
                        {verifyChecklistIncomplete ? t('task.verifyGuide.checkAll') : t('task.verifyGuide.uncheckAll')}
                      </Button>
                    )}
                  </div>
                  {verifyChecklist.length === 0
                    ? <p className="empty" data-testid="task-verify-empty">{t('task.verifyGuide.emptyChecklist')}</p>
                    : (
                      <ul className="verify-guide-list" data-testid="task-verify-checklist">
                        {verifyChecklist.map((item, index) => {
                          const checked = checkedVerifyItems.has(index)
                          return (
                            <li
                              key={`${String(index)}-${item}`}
                              className={`verify-guide-item${checked ? ' is-checked' : ''}`}
                              data-testid="task-verify-item"
                            >
                              <label>
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => {
                                    setCheckedVerifyItems((prev) => {
                                      const next = new Set(prev)
                                      if (next.has(index)) next.delete(index)
                                      else next.add(index)
                                      return next
                                    })
                                  }}
                                />
                                <span>{item}</span>
                              </label>
                            </li>
                          )
                        })}
                      </ul>
                    )}
                </div>

                <div className="verify-guide-section">
                  <div className="verify-guide-subhead">
                    <span>{t('task.verifyGuide.runTitle')}</span>
                    <Button
                      size="sm"
                      variant="secondary"
                      data-testid="task-verify-launch"
                      isDisabled={runner.busy}
                      onPress={() => {
                        setVerifyRunnerOpen(true)
                        if (launchCommand !== undefined) {
                          void runner.start()
                        }
                      }}
                    >
                      <Play size={13} aria-hidden="true" />
                      <span>{t('task.verifyGuide.launchPreview')}</span>
                    </Button>
                  </div>
                  {(verifyRunnerOpen || runner.snapshot?.status === 'starting' || runner.snapshot?.status === 'running' || runner.snapshot?.status === 'error') && (
                    <ProjectRunnerPanel
                      t={t}
                      workspacePath={runnerWorkspacePath}
                      envCommands={props.projection.envCommands}
                      runner={runner}
                      sessions={props.sessions}
                      onReload={props.onReload}
                      onStartSession={props.onStartSession}
                      onContinueSession={props.onContinueSession}
                      onOpenSession={props.onOpenSession}
                      testId="task-verify-runner-panel"
                    />
                  )}
                </div>
              </section>
            )}

            {task.deliverable !== undefined && (
              <section className="task-detail-card" data-testid="task-deliverable">
                <h4 className="task-detail-card-title">交付物</h4>
                <p className="detail-line">{task.deliverable.summary}</p>
                <ul className="task-clean-list">
                  {task.deliverable.docs.map(doc => (
                    <li key={doc}>
                      <Button variant="ghost" size="sm" data-testid="task-doc" onPress={() => { props.onOpenDoc(doc) }}>{doc}</Button>
                    </li>
                  ))}
                  {task.deliverable.commands.map(command => <li key={command}><code>{command}</code></li>)}
                </ul>
              </section>
            )}

            {task.attachments.length > 0 && (
              <section className="task-detail-card" data-testid="task-attachments">
                <h4 className="task-detail-card-title">附件</h4>
                <ul className="task-clean-list">
                  {task.attachments.map(path => <li key={path}><code>{path}</code></li>)}
                </ul>
                <TaskAttachments scopeSessionId={props.project.scopeSessionId} paths={task.attachments} />
              </section>
            )}
          </div>

          {task.state !== 'drafting' && (
            <aside className="task-detail-aside">
              <details className="task-detail-card task-schedule-disclosure" data-testid="task-schedule">
                <summary className="task-schedule-summary">
                  <span>调度建议</span>
                  <span className="mono" data-testid="schedule-verdict" data-verdict={schedule.verdict}>
                    {schedule.verdict}{schedule.chosen === undefined ? '' : ` · ${schedule.chosen.slice(0, 8)}`}
                  </span>
                </summary>
                <div className="task-schedule-body">
                  <ul className="task-clean-list">
                    {schedule.reasons.map(reason => <li key={reason}>{reason}</li>)}
                  </ul>
                  <Button
                    variant="secondary"
                    size="sm"
                    data-testid="schedule-record"
                    isDisabled={busy !== null || task.state === 'closed'}
                    onPress={() => {
                      void execute('schedule', `/task_schedule ${task.id} ${JSON.stringify({ verdict: schedule.verdict, reasons: schedule.reasons })}`)
                    }}
                  >
                    记录调度判定
                  </Button>
                </div>
              </details>
            </aside>
          )}
        </div>
      </div>
      {advanceConfirmOpen && createPortal(
        <div
          className="pending-dialog-backdrop"
          data-testid="task-advance-confirm-backdrop"
          onClick={(event) => { if (event.target === event.currentTarget) setAdvanceConfirmOpen(false) }}
        >
          <div
            className="pending-dialog"
            style={{ width: 'min(420px, calc(100vw - 32px))' }}
            role="dialog"
            aria-modal="true"
            aria-label={t('task.advanceConfirmTitle')}
            data-testid="task-advance-confirm-dialog"
          >
            <header className="pending-dialog-head">
              <h2>{t('task.advanceConfirmTitle')}</h2>
              <button
                type="button"
                className="pending-dialog-close"
                data-testid="task-advance-confirm-dismiss"
                aria-label={t('drawer.close')}
                onClick={() => { setAdvanceConfirmOpen(false) }}
              >
                <X size={18} aria-hidden="true" />
              </button>
            </header>
            <div className="pending-dialog-body">
              <p data-testid="task-advance-confirm-hint">{t('task.advanceConfirmHint', { role: displayRole })}</p>
            </div>
            <div className="pending-dialog-actions">
              <Button size="sm" variant="secondary" data-testid="task-advance-confirm-cancel" onPress={() => { setAdvanceConfirmOpen(false) }}>
                {t('task.cancel')}
              </Button>
              <Button
                size="sm"
                variant="primary"
                data-testid="task-advance-confirm-start"
                onPress={() => { setAdvanceConfirmOpen(false); void confirmAndAdvance() }}
              >
                {t('task.advanceConfirmStart')}
              </Button>
            </div>
          </div>
        </div>,
        document.body,
      )}
      {flowConfirm !== null && flowCopy !== null && createPortal(
        <div
          className="pending-dialog-backdrop"
          data-testid="task-flow-confirm-backdrop"
          onClick={(event) => { if (event.target === event.currentTarget) setFlowConfirm(null) }}
        >
          <div
            className="pending-dialog"
            style={{ width: 'min(420px, calc(100vw - 32px))' }}
            role="dialog"
            aria-modal="true"
            aria-label={flowCopy.title}
            data-testid="task-flow-confirm-dialog"
            data-flow={flowConfirm}
          >
            <header className="pending-dialog-head">
              <h2>{flowCopy.title}</h2>
              <button
                type="button"
                className="pending-dialog-close"
                data-testid="task-flow-confirm-dismiss"
                aria-label={t('drawer.close')}
                onClick={() => { setFlowConfirm(null) }}
              >
                <X size={18} aria-hidden="true" />
              </button>
            </header>
            <div className="pending-dialog-body">
              <p data-testid="task-flow-confirm-hint">{flowCopy.hint}</p>
              {(flowConfirm === 'reopen' || flowConfirm === 'accept') && (
                <textarea
                  className="prototype-regen-textarea"
                  data-testid="task-flow-confirm-reason"
                  value={flowConfirm === 'accept' ? acceptReason : reopenReason}
                  placeholder={flowConfirm === 'accept' ? t('task.accept.reasonPlaceholder') : t('task.reopen.reasonPlaceholder')}
                  onChange={(event) => {
                    if (flowConfirm === 'accept') setAcceptReason(event.target.value)
                    else setReopenReason(event.target.value)
                  }}
                />
              )}
            </div>
            <div className="pending-dialog-actions">
              <Button size="sm" variant="secondary" data-testid="task-flow-confirm-cancel" onPress={() => { setFlowConfirm(null) }}>
                {t('task.cancel')}
              </Button>
              <Button
                size="sm"
                variant="primary"
                data-testid="task-flow-confirm-go"
                isDisabled={busy !== null}
                onPress={() => { void runConfirmedFlow() }}
              >
                {flowCopy.confirm}
              </Button>
            </div>
          </div>
        </div>,
        document.body,
      )}
      <DocumentReaderDialog
        open={techReaderOpen}
        text={descriptionParts.technical}
        title={task.title}
        subtitle={task.id}
        t={t}
        testIdPrefix="task-tech"
        onClose={() => { setTechReaderOpen(false) }}
      />
    </DetailDrawer>
  )
}
