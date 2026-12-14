/**
 * 全栈项目模板的公共类型：模板元数据、创建/保存输入与本地预览服务状态。
 *
 * 这里只放类型，运行逻辑在 `builtin.ts`（内置模板）、`store.ts`（释放与保存）
 * 与 `dev-server.ts`（受控预览子进程）。模板释放到目标目录后，项目本身仍然是
 * 零依赖的 Node 应用，不依赖本仓库或桌面端即可启动。
 */

/** 项目模板行业分类。 */
export type ProjectTemplateCategory =
  | 'retail'
  | 'booking'
  | 'crm'
  | 'community'
  | 'kanban'
  | 'custom'

/** 模板覆盖的端形态。 */
export type ProjectTemplatePortal = 'dual' | 'mobile' | 'desktop'

/** 一套项目模板的元数据。 */
export interface ProjectTemplateMeta {
  readonly id: string
  readonly name: string
  readonly category: ProjectTemplateCategory
  readonly portal: ProjectTemplatePortal
  /** 推荐设计系统标识，沿用素材库真实 id。 */
  readonly libraryId: string
  /** 第二期原型模板 id；没有关联时为 undefined。 */
  readonly prototypeTemplateId?: string
  readonly summary: string
  /** 预置业务模块名，用于项目概览与后续任务拆解。 */
  readonly modules: readonly string[]
  readonly builtin: boolean
  readonly updatedAt?: string
}

/** 一份待释放的源码文件。 */
export interface ProjectTemplateFile {
  /** 相对项目根的 POSIX 路径。 */
  readonly path: string
  readonly content: string
}

/** 内置模板定义：元数据、源码文件与需求正文。 */
export interface ProjectTemplateDefinition extends ProjectTemplateMeta {
  readonly files: readonly ProjectTemplateFile[]
  readonly requirementText: string
}

/** 从模板创建项目的输入。 */
export interface CreateFromTemplateInput {
  readonly templateId: string
  readonly projectName: string
  /** 已存在且为空（或仅含 .git 与隐藏文件）的目标目录。 */
  readonly targetDir: string
  /** 追加到需求背景的自定义说明；可留空。 */
  readonly customNote?: string
}

/** 从现有工作区保存为项目模板的输入。 */
export interface SaveProjectTemplateInput {
  /** 要脱敏打包的工作区根目录。 */
  readonly workspacePath: string
  readonly name: string
  readonly category: ProjectTemplateCategory
  readonly summary?: string
  readonly libraryId?: string
  readonly prototypeTemplateId?: string
  readonly modules?: readonly string[]
  /** 自建模板端形态；缺省按双端保存。 */
  readonly portal?: ProjectTemplatePortal
  /** 自建模板目录标识；缺省从名称生成稳定 slug。 */
  readonly id?: string
  /** 是否打包 MVP 需求框架（`.spec/requirements/`）；缺省打包。 */
  readonly includeRequirements?: boolean
  /** 是否打包原型与设计系统（`.spec/design-system/`、`.spec/prototypes/`）；缺省打包。 */
  readonly includeDesignSystem?: boolean
  /** 是否打包示例种子脚本（`data/seed.mjs`）；缺省打包。 */
  readonly includeSeedData?: boolean
}

/** 删除自建模板的输入。 */
export interface DeleteUserProjectTemplateInput {
  readonly id: string
}

/** 本地预览服务的动作。 */
export type DevServerAction = 'start' | 'stop' | 'status'

/** 本地预览服务调用输入。 */
export interface DevServerInput {
  readonly workspacePath: string
  readonly action: DevServerAction
}

/** 本地预览服务状态。 */
export interface DevServerStatus {
  readonly running: boolean
  readonly workspacePath: string
  readonly url?: string
  readonly port?: number
  readonly pid?: number
  readonly startedAt?: string
  /** 最近一次失败或子进程 stderr 摘要；正常运行时为空。 */
  readonly error?: string
}

/** 模板列表返回值。 */
export interface ProjectTemplateListValue {
  readonly templates: readonly ProjectTemplateMeta[]
}

/** 从模板创建项目后的返回值。 */
export interface CreateProjectFromTemplateValue {
  readonly templateId: string
  readonly targetDir: string
  readonly requirementPath: string
  readonly designSystemDir: string
  /** 已写入的相对路径，按写入顺序。 */
  readonly files: readonly string[]
}

/** 保存自建模板后的返回值。 */
export interface SaveProjectTemplateValue {
  readonly template: ProjectTemplateMeta
  readonly fileCount: number
  /** 因黑名单、体积或数量限制被跳过的条目与原因。 */
  readonly skipped: readonly string[]
}

/** 删除自建模板后的返回值。 */
export interface DeleteUserProjectTemplateValue {
  readonly id: string
  readonly deleted: boolean
}

/** 从云端缓存的 project-starter 归档包释放项目。 */
export interface ReleaseCloudProjectStarterInput {
  /** 已校验并落盘的 `.tar.gz` 绝对路径。 */
  readonly archivePath: string
  /** 下载时写进缓存的 SHA-256。 */
  readonly archiveSha256: string
  readonly starterId: string
  readonly starterName: string
  readonly projectName: string
  readonly libraryId?: string
  readonly customNote?: string
  /** 已存在且为空（或仅含 .git 与隐藏文件）的目标目录。 */
  readonly targetDir: string
}
