/** 会话可见性与分组：项目归属三条件、空白壳过滤、后台流程归组与种子收起。 */
import { describe, expect, it } from 'vitest'
import type { SessionSummary } from '../src/store.ts'
import type { ProjectScope, WorkspaceRow } from '../src/workspace/use-workspaces.ts'
import {
  groupSessionsWithRuns, isFlowSession, normalizedPath, seedHiddenOf, sessionCategoryOf, UTILITY_SESSION_TITLE_PREFIX,
  visibleSessionsOf,
} from '../src/shell/session-groups.ts'
import { translate } from '../src/locale.ts'
import type { TaskRunRecord } from '../src/shell/task-runs.ts'
import { sessionLabel } from '../src/shell/chat-view.tsx'

function row(sessionId: string, extra: Partial<SessionSummary> = {}): SessionSummary {
  return { sessionId, updatedAt: 1, running: false, blank: false, ...extra }
}

const PROJECT: ProjectScope = {
  workspaceId: 'ws-1',
  path: 'E:\\Repo\\',
  title: 'Repo',
  scopeSessionId: 'scope',
}

const WORKSPACES: readonly WorkspaceRow[] = [
  { workspaceId: 'ws-1', path: PROJECT.path, title: 'Repo', sessionIds: ['by-id', 'flow-by-id'] },
  { workspaceId: 'ws-2', path: 'E:/other', title: 'Other', sessionIds: [] },
]

describe('normalizedPath', () => {
  it('忽略斜杠方向、末尾斜杠与大小写', () => {
    expect(normalizedPath('E:\\Repo\\')).toBe(normalizedPath('e:/repo'))
    expect(normalizedPath('E:/Repo///')).toBe('e:/repo')
  })
})

describe('visibleSessionsOf', () => {
  it('按工作区会话 id 与归一化 cwd 严格隔离当前项目会话', () => {
    const sessions = [
      row('by-id', { cwd: 'E:/another-project' }),
      row('by-cwd', { cwd: 'e:/REPO' }),
      row('other-active', { cwd: 'E:/elsewhere' }),
      row('no-cwd'),
    ]
    const visible = visibleSessionsOf(sessions, PROJECT, WORKSPACES, 'other-active')
    expect(visible.map(item => item.sessionId)).toEqual(['by-id', 'by-cwd'])
  })

  it('隐藏别的 cwd 的会话与非活动的空白壳', () => {
    const sessions = [
      row('other-project', { cwd: 'E:/other' }),
      row('scope', { cwd: 'E:\\Repo', blank: true }),
      row('blank-shell', { blank: true }),
      row('blank-active', { blank: true, cwd: 'E:/Repo' }),
      row('keep', { cwd: 'E:/Repo' }),
    ]
    const visible = visibleSessionsOf(sessions, PROJECT, WORKSPACES, 'blank-active')
    expect(visible.map(item => item.sessionId)).toEqual(['blank-active', 'keep'])
  })

  it('未选项目时只过滤非活动空白壳', () => {
    const sessions = [row('shell', { blank: true }), row('keep', { cwd: 'E:/any' })]
    expect(visibleSessionsOf(sessions, null, WORKSPACES, null).map(item => item.sessionId)).toEqual(['keep'])
  })

  it('后台发起成功的运行中会话已脱离空白壳，对话页不再过滤它', () => {
    const sessions = [
      row('prototype-run', { blank: false, running: true, agentPreset: 'maniu-prototype', cwd: 'E:/Repo' }),
      row('blank-run', { blank: true, running: true, cwd: 'E:/Repo' }),
    ]
    expect(visibleSessionsOf(sessions, PROJECT, WORKSPACES, null).map(item => item.sessionId)).toEqual(['prototype-run'])
  })

  it('工具任务默认不进会话列表，显式打开时保留', () => {
    const sessions = [
      row('tool', { title: `${UTILITY_SESSION_TITLE_PREFIX}沉淀素材与模板`, cwd: 'E:/Repo' }),
      row('keep', { cwd: 'E:/Repo' }),
    ]
    expect(visibleSessionsOf(sessions, PROJECT, WORKSPACES, null).map(item => item.sessionId)).toEqual(['keep'])
    expect(visibleSessionsOf(sessions, PROJECT, WORKSPACES, 'tool').map(item => item.sessionId)).toEqual(['tool', 'keep'])
    expect(visibleSessionsOf(sessions, null, WORKSPACES, null).map(item => item.sessionId)).toEqual(['keep'])
  })
})

describe('sessionCategoryOf', () => {
  const assetTitle = translate('zh', 'studio.templateSessionTitle', { name: '柔和卡片' })

  it('工具任务前缀归 utility，模板精调标题归 asset', () => {
    expect(sessionCategoryOf(row('tool', { title: `${UTILITY_SESSION_TITLE_PREFIX}沉淀素材与模板` }))).toBe('utility')
    expect(sessionCategoryOf(row('tool-en', { title: 'Utility · distill assets' }))).toBe('utility')
    expect(sessionCategoryOf(row('asset', { title: assetTitle }))).toBe('asset')
  })

  it('具体项目任务归 task，其余协作归 project', () => {
    expect(sessionCategoryOf(row('task', { title: 'T-457 资源沉淀实现' }))).toBe('task')
    expect(sessionCategoryOf(row('dev', { title: '研发实施任务：登录改造' }))).toBe('task')
    expect(sessionCategoryOf(row('chat', { title: '继续完善这个页面' }))).toBe('project')
  })
})

describe('isFlowSession', () => {
  it('有归一化角色 id 且不是工作台默认聊天时归入流程组', () => {
    expect(isFlowSession(row('pm', { agentPreset: 'maniu-pm' }))).toBe(true)
    expect(isFlowSession(row('old-intake', { agentPreset: 'lcoder-intake' }))).toBe(true)
    expect(isFlowSession(row('workbench', { agentPreset: 'maniu-workbench' }))).toBe(false)
    expect(isFlowSession(row('old-workbench', { agentPreset: 'lcoder-workbench' }))).toBe(false)
    expect(isFlowSession(row('chat'))).toBe(false)
  })
})

describe('seedHiddenOf', () => {
  it('立项、其它流程角色与模板开头指令都收起首条', () => {
    expect(seedHiddenOf(row('intake', { agentPreset: 'maniu-intake' }), '')).toBe(true)
    expect(seedHiddenOf(row('pm', { agentPreset: 'maniu-pm' }), '')).toBe(true)
    expect(seedHiddenOf(row('chat'), '需求评审：请对 REQ-01 做评审')).toBe(true)
    expect(seedHiddenOf(row('chat'), '你好，帮我看下代码')).toBe(false)
    expect(seedHiddenOf(null, '需求拆分：请把 REQ-02 拆开')).toBe(false)
  })
})

describe('sessionLabel', () => {
  it('优先使用实时标题，其次使用列表投影自带的 title，最后回退 cwd 尾段', () => {
    expect(sessionLabel(row('s1', { title: '投影标题', cwd: 'E:/seed-sandbox' }), { s1: '最新改名' })).toBe('最新改名')
    expect(sessionLabel(row('s1', { title: '投影标题', cwd: 'E:/seed-sandbox' }), {})).toBe('投影标题')
    expect(sessionLabel(row('s1', { cwd: 'E:/seed-sandbox' }), {})).toBe('seed-sandbox')
  })
})

function taskRun(overrides: Partial<TaskRunRecord> = {}): TaskRunRecord {
  return {
    runId: 'run-1',
    runSeq: 1,
    displayId: 'RUN-001',
    kind: 'prototype',
    title: '生成项目原型（双端）',
    agentPreset: 'maniu-prototype',
    requirementId: 'REQ-01',
    requirementLabel: 'REQ-01 直销系统需求整理稿',
    taskKey: 'REQ-01',
    createdAt: 10,
    startedAt: 10,
    steps: [
      {
        stepId: 'blueprint',
        role: 'orchestrator',
        stageLabel: '主执行编排',
        label: '蓝图梳理',
        status: 'done',
        sessionId: 'run-blueprint',
      },
      {
        stepId: 'portal-user',
        role: 'subtask',
        stageLabel: '用户端（1 步）',
        label: '用户端 · 整体生成',
        status: 'running',
        sessionId: 'run-user',
      },
    ],
    ...overrides,
  }
}

const TALENTS = { 'maniu-prototype': '原型设计师-若汐' }
const FALLBACKS = { role: '通用对话', person: '团队通用', task: '项目运维与日常' }

describe('groupSessionsWithRuns', () => {
  const sessions = [
    row('run-user', { agentPreset: 'maniu-prototype', title: '用户端 · 整体生成' }),
    row('plain-chat', { title: '普通对话' }),
  ]

  it('被编排收纳的会话不再平铺，三种维度都保持聚合树', () => {
    const runs = [taskRun()]
    for (const mode of ['task', 'role', 'person'] as const) {
      const buckets = groupSessionsWithRuns(sessions, runs, mode, {}, {}, [], '', FALLBACKS)
      const flat = buckets.flatMap(bucket => bucket.sessions.map(session => session.sessionId))
      expect(flat).not.toContain('run-user')
      expect(flat).toContain('plain-chat')
      expect(buckets.flatMap(bucket => bucket.runs.map(run => run.runId))).toEqual(['run-1'])
    }
  })

  it('任务维度按 requirementId 归入需求分组，无关联时归缺省任务组', () => {
    const grouped = groupSessionsWithRuns(
      sessions,
      [taskRun(), taskRun({ runId: 'run-2', requirementId: undefined, requirementLabel: undefined })],
      'task',
      {}, {}, [], '', FALLBACKS,
    )
    const requirementBucket = grouped.find(bucket => bucket.label === 'REQ-01 直销系统需求整理稿')
    expect(requirementBucket?.runs.map(run => run.runId)).toEqual(['run-1'])
    const fallbackBucket = grouped.find(bucket => bucket.label === FALLBACKS.task)
    expect(fallbackBucket?.runs.map(run => run.runId)).toEqual(['run-2'])
    expect(fallbackBucket?.sessions.map(session => session.sessionId)).toEqual(['plain-chat'])
  })

  it('岗位与人员维度按 run.agentPreset 解析，原型设计师归到若汐名下', () => {
    const asRole = groupSessionsWithRuns(sessions, [taskRun()], 'role', {}, TALENTS, [], '', FALLBACKS)
    expect(asRole.find(bucket => bucket.runs.length > 0)?.label).toBe('原型设计师')
    const asPerson = groupSessionsWithRuns(sessions, [taskRun()], 'person', {}, TALENTS, [], '', FALLBACKS)
    expect(asPerson.find(bucket => bucket.runs.length > 0)?.label).toBe('原型设计师 · 若汐')
  })

  it('搜索命中子步骤名时命中编排树，命中需求名或父标题同样保留', () => {
    const runs = [taskRun()]
    const byStep = groupSessionsWithRuns(sessions, runs, 'task', {}, TALENTS, [], '整体生成', FALLBACKS)
    expect(byStep.flatMap(bucket => bucket.runs.map(run => run.runId))).toEqual(['run-1'])
    const byRequirement = groupSessionsWithRuns(sessions, runs, 'task', {}, TALENTS, [], '直销系统', FALLBACKS)
    expect(byRequirement.flatMap(bucket => bucket.runs.map(run => run.runId))).toEqual(['run-1'])
    const byTitle = groupSessionsWithRuns(sessions, runs, 'task', {}, TALENTS, [], '双端', FALLBACKS)
    expect(byTitle.flatMap(bucket => bucket.runs.map(run => run.runId))).toEqual(['run-1'])
    const miss = groupSessionsWithRuns(sessions, runs, 'task', {}, TALENTS, [], '不存在的内容', FALLBACKS)
    expect(miss).toEqual([])
  })
})
