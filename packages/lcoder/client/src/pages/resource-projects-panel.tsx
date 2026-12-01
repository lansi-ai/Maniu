/**
 * 资源库「项目」栏：本机与云端全栈项目模板共用一个选择器。
 *
 * 云端项目卡片通过 `cloudId` 走归档释放；维护动作仍由资源库顶栏的权限控制。
 */

import type { JSX } from 'react'

import type { Translate } from '../locale.ts'
import type { ProjectTemplateMeta } from '../project-templates/remote.ts'
import type { CloudResourceStatus } from '../cloud/resources.ts'
import { ProjectTemplatePicker } from './project-template-picker.tsx'
import type { TemplateCreatedProject, TemplateCreatedResult } from './project-template-picker.tsx'

/** 项目栏属性。 */
export interface ResourceProjectsPanelProps {
  readonly t: Translate
  readonly cloudProjects: readonly ProjectTemplateMeta[]
  readonly maintenance: boolean
  readonly refreshKey: number
  readonly onCreated: (created: TemplateCreatedProject) => Promise<TemplateCreatedResult>
  readonly onCloudStatus: (template: ProjectTemplateMeta, status: CloudResourceStatus) => void
  readonly onCloudDelete: (template: ProjectTemplateMeta) => void
}

/**
 * 资源库项目栏。
 * @param props - 云端项目、权限与创建回调。
 * @returns 共用项目模板选择器。
 */
export function ResourceProjectsPanel(props: ResourceProjectsPanelProps): JSX.Element {
  return (
    <ProjectTemplatePicker
      t={props.t}
      refreshKey={props.refreshKey}
      testIdPrefix="resource-project"
      mode="manage"
      cloudProjects={props.cloudProjects}
      maintenance={props.maintenance}
      onCloudStatus={props.onCloudStatus}
      onCloudDelete={props.onCloudDelete}
      onCreated={props.onCreated}
      className="resource-project-picker"
    />
  )
}
