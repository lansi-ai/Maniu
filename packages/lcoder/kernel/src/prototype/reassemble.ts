/**
 * 原型「永无死胡同」兜底：不经模型，纯本地把磁盘上已有的外壳、分片与端产物
 * 重新装配成可预览原型，写进暂存。
 *
 * 扫描面固定为 `.spec/prototypes/__project__/portals/`：一端的 `shell.html` 与
 * `chunks/*.js` 先内联成该端，缺外壳时回退读 `portals/<portal>.html`；两端都有
 * 产物时装配成双端单文件，只有一端时注入运行时外壳。装配后用
 * `validatePrototypeHtml` 收集缺失项：默认宽松写暂存并回传缺失项，
 * `allowPartial === false` 时有缺失项直接阻断且不写盘。
 */
import { listRequirementIds, readRequirementDocument } from '../kernel/requirement-store.js'
import { blueprintFeaturesOf, readBlueprint } from './blueprint.js'
import type { BlueprintFeature } from './blueprint.js'
import { PROJECT_SCOPE_DIR } from './paths.js'
import type { PrototypePortalSlot } from './paths.js'
import { validatePrototypeHtml } from './quality.js'
import { assembleDualPortalHtml, assemblePortalModules, injectPrototypeRuntimeShell } from './runtime-shell.js'
import { listPortalChunks, readPortalShell, readPrototypePortalHtml, writeStagedPrototype } from './store.js'
import { PrototypeError } from './summary.js'
import type { StagedPrototype } from './types.js'
import type {
  PrototypeAssemblyWarning, PrototypeReassembleValue,
} from './types.js'

/** 参与装配的端，按用户端在前的顺序。 */
const PORTALS: readonly PrototypePortalSlot[] = ['user', 'admin']

/** 一端在磁盘上的可装配材料。 */
interface PortalMaterial {
  readonly shell: string | undefined
  readonly chunks: readonly { readonly id: string; readonly content: string }[]
  /** `portals/<portal>.html`：上一轮完整装配过的单端产物。 */
  readonly bundled: string | undefined
}

/**
 * 读一端的可装配材料；三样都没有时全部为 undefined 或空数组。
 * @param specRoot - 规格根。
 * @param portal - 端。
 * @returns 外壳、分片与该端已装配产物。
 */
function materialOf(specRoot: string, portal: PrototypePortalSlot): PortalMaterial {
  return {
    shell: readPortalShell(specRoot, portal),
    chunks: listPortalChunks(specRoot, portal),
    bundled: readPrototypePortalHtml(specRoot, portal),
  }
}

/**
 * 判定本地是否还有可装配的端产物；暂存与正式版都为空时界面据此提供一键装配。
 * @param specRoot - 规格根。
 * @returns 任一端存在外壳、分片或端产物时为 true。
 */
export function hasAssemblablePortals(specRoot: string): boolean {
  return PORTALS.some((portal) => {
    const material = materialOf(specRoot, portal)
    return material.shell !== undefined || material.chunks.length > 0 || material.bundled !== undefined
  })
}

/**
 * 取装配结果的质量门槛要求：蓝图存在时要求本次参与装配的各端功能都出现。
 * 没有蓝图时不附加要求，保持历史校验项。
 * @param specRoot - 规格根。
 * @param portals - 本次参与装配的端。
 * @returns 附加质量要求。
 */
function qualityFeaturesOf(
  specRoot: string,
  portals: readonly PrototypePortalSlot[],
): readonly BlueprintFeature[] {
  const blueprint = readBlueprint(specRoot)
  if (blueprint === undefined) return []
  return portals.flatMap(portal => [...blueprintFeaturesOf(blueprint, portal)])
}

/**
 * 取项目级质量门禁用的需求正文：最近一条需求的正文；没有需求时为空串。
 * @param specRoot - 规格根。
 * @returns 需求正文。
 */
function projectRequirementText(specRoot: string): string {
  const latest = listRequirementIds(specRoot).at(-1)
  return latest === undefined ? '' : readRequirementDocument(specRoot, latest) ?? ''
}

/**
 * 本地装配一端或两端的已有产物，并可选地写入暂存。
 * @param specRoot - 规格根。
 * @param allowPartial - 为 false 时，有缺失项不写盘并返回阻断信息。
 * @returns 参与装配的端、各端分片数、缺失项与暂存结果。
 * @throws {PrototypeError} `PROTOTYPE/NOTHING_TO_ASSEMBLE`：本地没有任何可装配产物。
 */
export function reassemblePrototype(specRoot: string, allowPartial: boolean): PrototypeReassembleValue {
  const chunkCounts: Record<PrototypePortalSlot, number> = { user: 0, admin: 0 }
  const assembled: Partial<Record<PrototypePortalSlot, string>> = {}
  const assembledPortals: PrototypePortalSlot[] = []
  for (const portal of PORTALS) {
    const material = materialOf(specRoot, portal)
    chunkCounts[portal] = material.chunks.length
    if (material.shell !== undefined) {
      assembled[portal] = assemblePortalModules(material.shell, material.chunks)
      assembledPortals.push(portal)
      continue
    }
    if (material.bundled !== undefined) {
      assembled[portal] = material.bundled
      assembledPortals.push(portal)
    }
  }
  if (assembledPortals.length === 0) {
    throw new PrototypeError('本地没有可装配的原型外壳或分片文件', 'PROTOTYPE/NOTHING_TO_ASSEMBLE')
  }

  const userHtml = assembled.user
  const adminHtml = assembled.admin
  const html = userHtml !== undefined && adminHtml !== undefined
    ? assembleDualPortalHtml(userHtml, adminHtml)
    : injectPrototypeRuntimeShell(userHtml ?? adminHtml ?? '')

  const features = qualityFeaturesOf(specRoot, assembledPortals)
  const report = validatePrototypeHtml(html, projectRequirementText(specRoot), {
    ...(features.length === 0 ? {} : { requiredFeatures: features }),
  })
  const warnings: PrototypeAssemblyWarning[] = report.failed.map(issue => ({
    code: issue.code,
    message: issue.message,
  }))
  const reason = warnings.length === 0
    ? undefined
    : warnings.map(warning => `${warning.code}: ${warning.message}`).join('；')

  if (!allowPartial && warnings.length > 0) {
    return {
      assembledPortals,
      chunkCounts,
      warnings,
      staged: false,
      blocked: true,
      ...(reason === undefined ? {} : { reason }),
    }
  }

  const chunkTotal = chunkCounts.user + chunkCounts.admin
  const portalNames = assembledPortals
    .map(portal => (portal === 'user' ? '用户端' : '管理端'))
    .join(' + ')
  const staged: StagedPrototype = {
    requirementId: PROJECT_SCOPE_DIR,
    html,
    changeKind: 'visual',
    summary: [`本地一键装配：${portalNames}，共 ${String(chunkTotal)} 个分片`],
    changedDomPaths: [],
    createdAt: new Date().toISOString(),
  }
  writeStagedPrototype(specRoot, PROJECT_SCOPE_DIR, staged)
  return {
    assembledPortals,
    chunkCounts,
    warnings,
    staged: true,
    blocked: false,
    ...(reason === undefined ? {} : { reason }),
  }
}
