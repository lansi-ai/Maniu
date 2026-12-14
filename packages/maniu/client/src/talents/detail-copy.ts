/** 内置角色详情的人设摘要与工具白话说明：按预设 id 与工具名对齐中英词典。 */

import type { MessageKey } from '../locale.ts'

/** 内置角色的人设摘要；正文仍是模型唯一源，这份只用于详情展示。 */
const PERSONA_SUMMARIES: Readonly<Record<string, MessageKey>> = {
  maniu: 'talents.personaSummary.maniu',
  'maniu-intake': 'talents.personaSummary.maniu-intake',
  'maniu-architect': 'talents.personaSummary.maniu-architect',
  'maniu-review': 'talents.personaSummary.maniu-review',
  'maniu-pm': 'talents.personaSummary.maniu-pm',
  'maniu-git': 'talents.personaSummary.maniu-git',
  'maniu-ops': 'talents.personaSummary.maniu-ops',
  'maniu-scheduler': 'talents.personaSummary.maniu-scheduler',
  'maniu-flow': 'talents.personaSummary.maniu-flow',
  'maniu-manager': 'talents.personaSummary.maniu-manager',
  'maniu-prototype': 'talents.personaSummary.maniu-prototype',
}

/** 工具面的白话说明；只影响显示，工具名与 schema 不变。 */
const TOOL_COPIES: Readonly<Record<string, MessageKey>> = {
  file_read: 'talents.tool.file_read',
  file_outline: 'talents.tool.file_outline',
  file_search: 'talents.tool.file_search',
  file_list: 'talents.tool.file_list',
  file_edit: 'talents.tool.file_edit',
  cmd_run: 'talents.tool.cmd_run',
  env_command_upsert: 'talents.tool.env_command_upsert',
  ops_shell: 'talents.tool.ops_shell',
  evidence_attach: 'talents.tool.evidence_attach',
  git_status: 'talents.tool.git_status',
  git_diff: 'talents.tool.git_diff',
  git_commit: 'talents.tool.git_commit',
  project_draft: 'talents.tool.project_draft',
  proposal_draft: 'talents.tool.proposal_draft',
  requirement_draft: 'talents.tool.requirement_draft',
  requirement_revise: 'talents.tool.requirement_revise',
  requirement_propose: 'talents.tool.requirement_propose',
  requirement_patch_propose: 'talents.tool.requirement_patch_propose',
  requirement_amend: 'talents.tool.requirement_amend',
  requirement_review_draft: 'talents.tool.requirement_review_draft',
  requirement_split_plan: 'talents.tool.requirement_split_plan',
  role_draft: 'talents.tool.role_draft',
  spec_query: 'talents.tool.spec_query',
  spec_draft: 'talents.tool.spec_draft',
  spec_bind: 'talents.tool.spec_bind',
  contract_draft: 'talents.tool.contract_draft',
  task_read: 'talents.tool.task_read',
  task_draft: 'talents.tool.task_draft',
  task_close: 'talents.tool.task_close',
  deliverable_draft: 'talents.tool.deliverable_draft',
  ask_user_question: 'talents.tool.ask_user_question',
  prototype_draft: 'talents.tool.prototype_draft',
  prototype_patch: 'talents.tool.prototype_patch',
  prototype_stage: 'talents.tool.prototype_stage',
  prototype_inspect: 'talents.tool.prototype_inspect',
  prototype_blueprint: 'talents.tool.prototype_blueprint',
  prototype_stage_chunk: 'talents.tool.prototype_stage_chunk',
  subagent: 'talents.tool.subagent',
}

/** 工具面的中文白话短名；只用于能力列表，悬停仍显示完整说明。 */
const TOOL_SHORT_NAMES: Readonly<Record<string, MessageKey>> = {
  file_read: 'talents.toolShort.file_read',
  file_outline: 'talents.toolShort.file_outline',
  file_search: 'talents.toolShort.file_search',
  file_list: 'talents.toolShort.file_list',
  file_edit: 'talents.toolShort.file_edit',
  cmd_run: 'talents.toolShort.cmd_run',
  env_command_upsert: 'talents.toolShort.env_command_upsert',
  ops_shell: 'talents.toolShort.ops_shell',
  evidence_attach: 'talents.toolShort.evidence_attach',
  git_status: 'talents.toolShort.git_status',
  git_diff: 'talents.toolShort.git_diff',
  git_commit: 'talents.toolShort.git_commit',
  project_draft: 'talents.toolShort.project_draft',
  proposal_draft: 'talents.toolShort.proposal_draft',
  requirement_draft: 'talents.toolShort.requirement_draft',
  requirement_revise: 'talents.toolShort.requirement_revise',
  requirement_propose: 'talents.toolShort.requirement_propose',
  requirement_patch_propose: 'talents.toolShort.requirement_patch_propose',
  requirement_amend: 'talents.toolShort.requirement_amend',
  requirement_review_draft: 'talents.toolShort.requirement_review_draft',
  requirement_split_plan: 'talents.toolShort.requirement_split_plan',
  role_draft: 'talents.toolShort.role_draft',
  spec_query: 'talents.toolShort.spec_query',
  spec_draft: 'talents.toolShort.spec_draft',
  spec_bind: 'talents.toolShort.spec_bind',
  contract_draft: 'talents.toolShort.contract_draft',
  task_read: 'talents.toolShort.task_read',
  task_draft: 'talents.toolShort.task_draft',
  task_close: 'talents.toolShort.task_close',
  deliverable_draft: 'talents.toolShort.deliverable_draft',
  ask_user_question: 'talents.toolShort.ask_user_question',
  prototype_draft: 'talents.toolShort.prototype_draft',
  prototype_patch: 'talents.toolShort.prototype_patch',
  prototype_stage: 'talents.toolShort.prototype_stage',
  prototype_inspect: 'talents.toolShort.prototype_inspect',
  prototype_blueprint: 'talents.toolShort.prototype_blueprint',
  prototype_stage_chunk: 'talents.toolShort.prototype_stage_chunk',
  subagent: 'talents.toolShort.subagent',
}

/**
 * 内置角色人设摘要对应的词典键。
 * @param presetId - 预设 id。
 * @returns 摘要键；未收录时为 undefined，由调用方回退到预设描述。
 */
export function personaSummaryKeyOf(presetId: string): MessageKey | undefined {
  return PERSONA_SUMMARIES[presetId]
}

/**
 * 工具名的白话说明键。
 * @param toolName - 工具面里的工具名。
 * @returns 说明键；未收录时为 undefined，由调用方回退到宿主返回的描述。
 */
export function toolCopyKeyOf(toolName: string): MessageKey | undefined {
  return TOOL_COPIES[toolName]
}

/**
 * 工具名的中文白话短名键。
 * @param toolName - 工具面里的工具名。
 * @returns 短名键；未收录时为 undefined，由调用方回退到工具名本身。
 */
export function toolShortKeyOf(toolName: string): MessageKey | undefined {
  return TOOL_SHORT_NAMES[toolName]
}
